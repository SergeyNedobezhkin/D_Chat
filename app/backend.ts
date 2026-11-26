export type UiBackend = "edge" | "nestjs";
export type BackendAuthMethod = "sites" | "session";

export type BackendViewer = {
  id?: string;
  displayName: string;
  email: string;
  role?: string;
};

export type BackendProviders = Partial<{
  local: boolean;
  github: boolean;
  google: boolean;
}>;

export type BackendSession = {
  viewer: BackendViewer;
  method: BackendAuthMethod;
  providers?: BackendProviders;
};

export interface BackendAdapter {
  getSession(): Promise<BackendSession | null>;
}

type EdgeSessionResponse = {
  viewer?: {
    id?: string;
    displayName?: string;
    email?: string;
    role?: string;
  };
  auth?: { method?: BackendAuthMethod };
  providers?: BackendProviders;
};

const edgeAdapter: BackendAdapter = {
  async getSession() {
    const response = await fetch("/api/auth/me", {
      credentials: "same-origin",
      cache: "no-store",
    });
    const payload = (await response.json().catch(() => ({}))) as EdgeSessionResponse;
    const viewer = payload.viewer;
    if (!response.ok || !viewer?.displayName || !viewer.email) return null;
    return {
      viewer: {
        id: viewer.id,
        displayName: viewer.displayName,
        email: viewer.email,
        role: viewer.role,
      },
      method: payload.auth?.method === "sites" ? "sites" : "session",
      providers: payload.providers,
    };
  },
};

export function readUiBackend(value: unknown): UiBackend {
  return value === "nestjs" ? "nestjs" : "edge";
}

export function createBackendAdapter(value: unknown): BackendAdapter {
  const backend = readUiBackend(value);
  // Until the NestJS auth and workspace slices land together, every selection
  // keeps the working Edge path instead of leaving the UI half-switched.
  switch (backend) {
    case "nestjs":
    case "edge":
      return edgeAdapter;
  }
}
