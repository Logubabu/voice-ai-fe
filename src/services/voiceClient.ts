import { apiConfig } from "@/config/api.config";

export interface AgentSummary {
  id: string;
  name: string;
  language: string;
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

async function apiFetch<T>(path: string, apiKey: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${apiConfig.apiBaseUrl}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      "X-API-Key": apiKey,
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
): Promise<{ conversation_id: string }> {
  return apiFetch<{ conversation_id: string }>("/voice/sessions", apiKey, {
    method: "POST",
    body: JSON.stringify({ agent_id: agentId, channel: "voice_fe", recording_consent: false }),
  });
}

export function buildVoiceWebSocketUrl(conversationId: string): string {
  return `${apiConfig.wsBaseUrl}/voice/ws/${conversationId}`;
}
