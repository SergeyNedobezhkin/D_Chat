const port = Number(process.env.PORT || 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) process.exit(1);
try {
  const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
    redirect: "error",
    signal: AbortSignal.timeout(4000),
  });
  const body = await response.json();
  if (!response.ok || body.status !== "ok") process.exit(1);
} catch {
  process.exit(1);
}
