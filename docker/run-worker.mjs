import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";

const SCHEDULE_INTERVAL_MS = 60_000;
const SCHEDULE_REQUEST_TIMEOUT_MS = 5 * 60_000;
const FORCE_KILL_AFTER_MS = 10_000;
const SCHEDULE_CONTEXT = "dchat-internal-scheduler-v1";
const SCHEDULE_HEADER = "x-dchat-scheduler-token";

function runtimePort() {
  const port = Number(process.env.PORT || "3000");
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error("PORT must be an integer between 1 and 65535.");
  }
  return port;
}

function scheduledEndpoint(port) {
  return new URL("/__dchat_internal_scheduled", `http://127.0.0.1:${port}`);
}

function schedulerToken() {
  const secret = process.env.DCHAT_AUTH_SECRET?.trim() ?? "";
  if (Buffer.byteLength(secret, "utf8") < 32) {
    throw new Error("DCHAT_AUTH_SECRET must contain at least 32 bytes.");
  }
  return createHmac("sha256", secret)
    .update(SCHEDULE_CONTEXT)
    .digest("base64url");
}

async function triggerScheduledEvent(endpoint, token, controller) {
  const response = await fetch(endpoint, {
    method: "POST",
    redirect: "error",
    signal: controller.signal,
    headers: {
      "cache-control": "no-store",
      "user-agent": "dchat-internal-scheduler/1",
      [SCHEDULE_HEADER]: token,
    },
  });
  await response.arrayBuffer();
  if (!response.ok) {
    throw new Error(`scheduled endpoint returned ${response.status}`);
  }
}

function startScheduler(port, token) {
  const endpoint = scheduledEndpoint(port);
  let stopped = false;
  let inFlight = null;
  let activeController = null;

  const tick = () => {
    if (stopped || inFlight) return;

    const controller = new AbortController();
    activeController = controller;
    const timeout = setTimeout(
      () => controller.abort(new Error("Scheduled request timed out.")),
      SCHEDULE_REQUEST_TIMEOUT_MS,
    );
    timeout.unref();

    inFlight = triggerScheduledEvent(endpoint, token, controller)
      .catch((error) => {
        if (!stopped) {
          console.error(
            `DChat scheduled maintenance failed: ${error instanceof Error ? error.message : "unknown error"}`,
          );
        }
      })
      .finally(() => {
        clearTimeout(timeout);
        activeController = null;
        inFlight = null;
      });
  };

  // Give Wrangler a short chance to bind its loopback listener, then recover
  // pending work immediately instead of waiting a full minute after a restart.
  const startupTimer = setTimeout(tick, 1_000);
  const interval = setInterval(tick, SCHEDULE_INTERVAL_MS);
  startupTimer.unref();
  interval.unref();

  return () => {
    stopped = true;
    clearTimeout(startupTimer);
    clearInterval(interval);
    activeController?.abort(new Error("DChat runtime is shutting down."));
  };
}

function run() {
  const [command, ...args] = process.argv.slice(2);
  if (!command) {
    throw new Error("A Wrangler command is required.");
  }

  // Validate every fail-closed prerequisite before spawning Wrangler. If the
  // scheduler secret is invalid, the container must not serve traffic without
  // its maintenance loop.
  const port = runtimePort();
  const token = schedulerToken();
  const child = spawn(command, args, {
    env: process.env,
    stdio: "inherit",
    windowsHide: true,
  });
  const stopScheduler = startScheduler(port, token);
  let shuttingDown = false;
  let forceKillTimer;

  const forwardSignal = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    stopScheduler();
    if (child.exitCode === null && child.signalCode === null) {
      child.kill(signal);
      forceKillTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGKILL");
        }
      }, FORCE_KILL_AFTER_MS);
      forceKillTimer.unref();
    }
  };

  process.once("SIGTERM", () => forwardSignal("SIGTERM"));
  process.once("SIGINT", () => forwardSignal("SIGINT"));

  child.once("error", (error) => {
    stopScheduler();
    console.error(`Unable to start the DChat Worker: ${error.message}`);
    process.exitCode = 1;
  });
  child.once("exit", (code, signal) => {
    stopScheduler();
    if (forceKillTimer) clearTimeout(forceKillTimer);
    if (!shuttingDown && signal) {
      console.error(`DChat Worker stopped unexpectedly after ${signal}.`);
    }
    process.exitCode = code ?? (shuttingDown ? 0 : 1);
  });
}

try {
  run();
} catch (error) {
  console.error(
    `Unable to start the DChat runtime: ${error instanceof Error ? error.message : "unknown error"}`,
  );
  process.exitCode = 1;
}
