import { apiConfig } from "@/config/api.config";

export const VOICE_API_KEY_STORAGE = "mithra_voice_api_key";

export interface DecodedApiKeyDetails {
  user_id?: string;
  email?: string;
  full_name?: string;
  role?: string;
  organization_id?: string;
  organization_name?: string;
  plan_code?: string;
  scopes?: string[];
  issued_at?: string;
  expires_at?: string;
}

export interface AgentSummary {
  id: string;
  name: string;
  language: string;
  is_active?: boolean;
  stt_provider: string;
  llm_provider: string;
  tts_provider: string;
  voice_id: string;
}

export interface CapabilitiesResponse {
  stt_provider: string;
  tts_provider: string;
  llm_provider: string;
  supported_languages: string[];
}

export interface LatencyMetrics {
  stt_ms: number | null;
  llm_ttft_ms: number | null;
  tts_ttfb_ms: number | null;
  total_ms: number | null;
}

export interface TranscriptEntry {
  id: string;
  role: "user" | "assistant" | "system";
  text: string;
  timestamp: string;
}

export function getStoredApiKey(): string {
  return (
    sessionStorage.getItem(VOICE_API_KEY_STORAGE) ||
    localStorage.getItem(VOICE_API_KEY_STORAGE) ||
    ""
  );
}

export function storeApiKey(apiKey: string): void {
  sessionStorage.setItem(VOICE_API_KEY_STORAGE, apiKey);
}

export function clearStoredApiKey(): void {
  sessionStorage.removeItem(VOICE_API_KEY_STORAGE);
  localStorage.removeItem(VOICE_API_KEY_STORAGE);
}

export function decodeApiKeyDetails(apiKey: string): DecodedApiKeyDetails | null {
  const parts = apiKey.split(".");
  if (parts.length < 2 || !parts[1]) return null;
  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), "=");
    const json = atob(padded);
    return JSON.parse(json) as DecodedApiKeyDetails;
  } catch {
    return null;
  }
}

export async function loginWithCredentials(
  email: string,
  password: string
): Promise<{ api_key: string; expires_at: string }> {
  const res = await fetch(`${apiConfig.apiBaseUrl}/auth/voice-login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) {
    let message = `Login failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: { message?: string }; detail?: string };
      message = body.error?.message || body.detail || message;
    } catch {
      // ignore
    }
    throw new Error(message);
  }
  const data = (await res.json()) as { access_token?: string; api_key?: string; expires_at: string };
  const token = data.access_token || data.api_key || "";
  storeApiKey(token);
  return { api_key: token, expires_at: data.expires_at };
}

function buildAuthHeaders(credential: string): Record<string, string> {
  if (credential.split(".").length === 3) {
    return { Authorization: `Bearer ${credential}` };
  }
  return { "X-API-Key": credential };
}

async function apiFetch<T>(path: string, apiKey: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${apiConfig.apiBaseUrl}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...buildAuthHeaders(apiKey),
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: { message?: string }; detail?: string };
      message = body.error?.message || body.detail || message;
    } catch {
      // ignore json parse failure
    }
    throw new Error(message);
  }
  return (await res.json()) as T;
}

export function fetchAgents(apiKey: string): Promise<AgentSummary[]> {
  return apiFetch<AgentSummary[]>("/agents/", apiKey);
}

export function fetchCapabilities(apiKey: string): Promise<CapabilitiesResponse> {
  return apiFetch<CapabilitiesResponse>("/voice-bridge/capabilities", apiKey);
}

export async function startVoiceSession(
  apiKey: string,
  agentId: string
): Promise<{ id: string }> {
  return apiFetch<{ id: string }>("/voice/sessions", apiKey, {
    method: "POST",
    body: JSON.stringify({ agent_id: agentId, channel: "voice_fe", recording_consent: false }),
  });
}

export async function endVoiceSession(apiKey: string, sessionId: string): Promise<void> {
  await apiFetch(`/voice/sessions/${sessionId}/end`, apiKey, { method: "POST" });
}

export function buildVoiceWebSocketUrl(conversationId: string, credential?: string): string {
  const base = `${apiConfig.wsBaseUrl}/voice/ws/${conversationId}`;
  if (credential && credential.split(".").length === 3) {
    return `${base}?token=${encodeURIComponent(credential)}`;
  }
  return base;
}

export async function fetchIceServers(apiKey: string): Promise<RTCIceServer[]> {
  try {
    const res = await apiFetch<{ ice_servers?: RTCIceServer[] }>(
      "/voice/webrtc/ice-servers",
      apiKey
    );
    if (Array.isArray(res.ice_servers) && res.ice_servers.length > 0) {
      return res.ice_servers;
    }
  } catch {
    // fallback to Google STUN
  }
  return [{ urls: "stun:stun.l.google.com:19302" }];
}

export function sendWebRTCOffer(
  apiKey: string,
  payload: {
    sdp: string;
    type: string;
    session_id: string;
    pc_id?: string | null;
    language?: string;
    voice_id?: string;
  }
): Promise<{ sdp: string; type: RTCSdpType; pc_id?: string }> {
  return apiFetch("/voice/webrtc/offer", apiKey, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function sendWebRTCPatch(
  apiKey: string,
  pcId: string,
  candidates: Array<{
    candidate: string;
    sdp_mid?: string | null;
    sdp_mline_index?: number | null;
  }>
): Promise<void> {
  await apiFetch("/voice/webrtc/patch", apiKey, {
    method: "PATCH",
    body: JSON.stringify({ pc_id: pcId, candidates }),
  });
}
