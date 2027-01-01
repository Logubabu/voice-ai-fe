const DEFAULT_API_BASE = "http://localhost:8000/api/v1";

export const apiConfig = {
  apiBaseUrl: (import.meta.env.VITE_API_BASE_URL as string | undefined) || DEFAULT_API_BASE,
  wsBaseUrl:
    (import.meta.env.VITE_WS_BASE_URL as string | undefined) ||
    DEFAULT_API_BASE.replace(/^http/, "ws"),
} as const;
