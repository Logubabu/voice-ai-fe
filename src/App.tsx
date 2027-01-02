import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Building2,
  KeyRound,
  Languages,
  LogIn,
  LogOut,
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  Radio,
  ShieldAlert,
  Sparkles,
  UserCheck,
  Volume2,
} from "lucide-react";
import { brandConfig } from "@/config/brand.config";
import {
  base64ToArrayBuffer,
  startRealtimeVad,
  type VadController,
} from "@/utils/audio";
import {
  AgentSummary,
  buildVoiceWebSocketUrl,
  CapabilitiesResponse,
  clearStoredApiKey,
  decodeApiKeyDetails,
  endVoiceSession,
  fetchAgents,
  fetchCapabilities,
  fetchIceServers,
  getStoredApiKey,
  LatencyMetrics,
  loginWithCredentials,
  sendWebRTCOffer,
  sendWebRTCPatch,
  startVoiceSession,
  TranscriptEntry,
} from "@/services/voiceClient";

const VOICE_LANGUAGES = [
  { code: "en", label: "English" },
  { code: "ta", label: "Tamil" },
  { code: "kn", label: "Kannada" },
  { code: "ml", label: "Malayalam" },
  { code: "hi", label: "Hindi" },
];

type ConnectionState = "disconnected" | "connecting" | "connected" | "error";

export function App() {
  const [apiKey, setApiKey] = useState<string>(() => getStoredApiKey());
  const [email, setEmail] = useState<string>("");
  const [password, setPassword] = useState<string>("");
  const [loggingIn, setLoggingIn] = useState<boolean>(false);

  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState<string>("");
  const [capabilities, setCapabilities] = useState<CapabilitiesResponse | null>(null);
  const [language, setLanguage] = useState<string>("en");
  const [voiceModel, setVoiceModel] = useState<string>("default");
  const [transport, setTransport] = useState<"websocket" | "webrtc">("webrtc");
  const [connState, setConnState] = useState<ConnectionState>("disconnected");
  const [aiState, setAiState] = useState<string>("idle");
  const [muted, setMuted] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [transcript, setTranscript] = useState<TranscriptEntry[]>([]);
  const [textInput, setTextInput] = useState<string>("");
  const [latency, setLatency] = useState<LatencyMetrics>({
    stt_ms: null,
    llm_ttft_ms: null,
    tts_ttfb_ms: null,
    total_ms: null,
  });

  const wsRef = useRef<WebSocket | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const dcRef = useRef<RTCDataChannel | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const activeSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const vadRef = useRef<VadController | null>(null);
  const [speakingNow, setSpeakingNow] = useState<boolean>(false);

  const stopPlayback = useCallback(() => {
    if (activeSourceRef.current) {
      try {
        activeSourceRef.current.stop();
      } catch {
        // ignore if already stopped
      }
      activeSourceRef.current = null;
    }
  }, []);

  const playAudioBase64 = useCallback(
    (base64Data: string) => {
      if (!base64Data) return;
      const ctx =
        audioCtxRef.current ??
        new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
      audioCtxRef.current = ctx;
      if (ctx.state === "suspended") {
        void ctx.resume();
      }
      stopPlayback();
      const buf = base64ToArrayBuffer(base64Data);
      void ctx
        .decodeAudioData(buf.slice(0))
        .then((decoded) => {
          const src = ctx.createBufferSource();
          src.buffer = decoded;
          src.connect(ctx.destination);
          activeSourceRef.current = src;
          src.onended = () => {
            if (activeSourceRef.current === src) {
              activeSourceRef.current = null;
            }
          };
          src.start(0);
        })
        .catch(() => {
          setErrorMsg("Unable to decode assistant audio.");
        });
    },
    [stopPlayback]
  );

  const decodedKey = useMemo(() => (apiKey ? decodeApiKeyDetails(apiKey) : null), [apiKey]);

  const loadWorkspace = useCallback(
    async (keyToUse: string) => {
      if (!keyToUse.trim()) return;
      setErrorMsg(null);
      try {
        const [agentList, caps] = await Promise.all([
          fetchAgents(keyToUse.trim()),
          fetchCapabilities(keyToUse.trim()).catch(() => null),
        ]);
        const activeAgents = agentList.filter((a) => a.is_active !== false);
        setAgents(activeAgents);
        if (activeAgents.length > 0 && !activeAgents.some((a) => a.id === selectedAgentId)) {
          setSelectedAgentId(activeAgents[0].id);
          setLanguage(activeAgents[0].language?.split("-")[0] || "en");
          setVoiceModel(activeAgents[0].voice_id || "default");
        } else if (activeAgents.length === 0) {
          setSelectedAgentId("");
        }
        if (caps) {
          setCapabilities(caps);
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "Failed to load workspace with API key.");
      }
    },
    [selectedAgentId]
  );

  useEffect(() => {
    if (apiKey) {
      void loadWorkspace(apiKey);
    }
  }, [apiKey, loadWorkspace]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) {
      setErrorMsg("Email and password are required.");
      return;
    }
    setErrorMsg(null);
    setLoggingIn(true);
    try {
      const res = await loginWithCredentials(email.trim(), password);
      setApiKey(res.api_key);
      setPassword("");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Authentication failed.");
    } finally {
      setLoggingIn(false);
    }
  };

  const stopCall = useCallback(() => {
    setSpeakingNow(false);
    setAiState("idle");
    if (vadRef.current) {
      vadRef.current.stop();
      vadRef.current = null;
    }
    stopPlayback();
    if (remoteAudioRef.current) {
      remoteAudioRef.current.pause();
      remoteAudioRef.current.srcObject = null;
    }
    if (dcRef.current) {
      dcRef.current.close();
      dcRef.current = null;
    }
    if (pcRef.current) {
      pcRef.current.close();
      pcRef.current = null;
    }
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    }
    if (conversationId && apiKey) {
      void endVoiceSession(apiKey, conversationId).catch(() => undefined);
    }
    setConnState("disconnected");
  }, [apiKey, conversationId, stopPlayback]);

  const handleLogout = () => {
    stopCall();
    clearStoredApiKey();
    setApiKey("");
    setAgents([]);
    setCapabilities(null);
    setTranscript([]);
    setErrorMsg(null);
  };

  const startCall = async () => {
    if (!apiKey.trim()) {
      setErrorMsg("Please sign in first to obtain an API key.");
      return;
    }
    if (!selectedAgentId) {
      setErrorMsg("Select an agent first.");
      return;
    }
    setErrorMsg(null);
    setConnState("connecting");
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = audioCtxRef.current ?? new AudioCtx();
      audioCtxRef.current = ctx;
      if (ctx.state === "suspended") {
        await ctx.resume();
      }

      if (navigator.mediaDevices?.getUserMedia) {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
        mediaStreamRef.current = stream;
      }
      const session = await startVoiceSession(apiKey.trim(), selectedAgentId);
      setConversationId(session.id);

      if (transport === "webrtc" && typeof RTCPeerConnection !== "undefined") {
        // Pre-unlock remote HTMLAudioElement inside user click gesture
        const remoteAudio = remoteAudioRef.current ?? new Audio();
        remoteAudio.autoplay = true;
        remoteAudio.muted = false;
        remoteAudio.volume = 1.0;
        remoteAudioRef.current = remoteAudio;
        void remoteAudio.play().catch(() => undefined);

        const iceServers = await fetchIceServers(apiKey.trim());
        const pc = new RTCPeerConnection({ iceServers, iceTransportPolicy: "all" });
        pcRef.current = pc;

        let resolvedPcId: string | null = null;
        const pendingCandidates: Array<{
          candidate: string;
          sdp_mid?: string | null;
          sdp_mline_index?: number | null;
        }> = [];

        pc.onconnectionstatechange = () => {
          if (pc.connectionState === "connected") {
            setConnState("connected");
            setAiState("listening");
          } else if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
            setConnState("disconnected");
            setAiState("idle");
          }
        };

        pc.onicecandidate = (ev) => {
          if (!ev.candidate) return;
          const item = {
            candidate: ev.candidate.candidate,
            sdp_mid: ev.candidate.sdpMid,
            sdp_mline_index: ev.candidate.sdpMLineIndex,
          };
          if (resolvedPcId && pc.connectionState !== "connected") {
            void sendWebRTCPatch(apiKey.trim(), resolvedPcId, [item]).catch(() => undefined);
          } else {
            pendingCandidates.push(item);
          }
        };

        if (mediaStreamRef.current) {
          mediaStreamRef.current.getAudioTracks().forEach((track) => {
            pc.addTrack(track, mediaStreamRef.current!);
          });
        }

        pc.ontrack = (ev) => {
          const stream = ev.streams[0] || new MediaStream([ev.track]);
          remoteAudio.srcObject = stream;
          void remoteAudio.play().catch(() => {
            setErrorMsg("Browser blocked autoplay. Click anywhere to hear audio.");
          });
        };

        const bindDataChannel = (channel: RTCDataChannel) => {
          dcRef.current = channel;
          channel.onmessage = (ev) => {
            try {
              const msg = JSON.parse(String(ev.data)) as {
                type?: string;
                state?: string;
                sender?: string;
                text?: string;
                message?: string;
                timestamp?: string;
                latency?: LatencyMetrics;
              };
              if (msg.type === "interruption") {
                setSpeakingNow(true);
                setAiState("listening");
              } else if (msg.type === "state" && msg.state) {
                setAiState(msg.state);
                setSpeakingNow(msg.state === "listening");
                if (msg.state === "speaking" && remoteAudio.paused) {
                  void remoteAudio.play().catch(() => undefined);
                }
              } else if (msg.type === "transcript" && msg.text) {
                const role = msg.sender === "user" ? "user" : "assistant";
                setTranscript((prev) => {
                  const last = prev[prev.length - 1];
                  if (last && last.role === "assistant" && role === "assistant" && last.text === msg.text) {
                    return prev;
                  }
                  return [
                    ...prev,
                    {
                      id: `${Date.now()}-${Math.random()}`,
                      role,
                      text: msg.text || "",
                      timestamp: msg.timestamp || new Date().toLocaleTimeString(),
                    },
                  ];
                });
              } else if (msg.type === "latency" && msg.latency) {
                setLatency(msg.latency);
              } else if (msg.type === "provider_switched") {
                const detail = msg as { category?: string; from_provider?: string; to_provider?: string };
                setTranscript((prev) => [
                  ...prev,
                  {
                    id: `${Date.now()}-switch`,
                    role: "system",
                    text: `Failover (${detail.category || "provider"}): ${detail.from_provider || "?"} → ${detail.to_provider || "?"}`,
                    timestamp: new Date().toLocaleTimeString(),
                  },
                ]);
              } else if ((msg.type === "error" || msg.type === "warning") && msg.message) {
                setErrorMsg(msg.message);
              }
            } catch {
              // ignore non-json datachannel frame
            }
          };
        };

        bindDataChannel(pc.createDataChannel("pipecat"));
        pc.ondatachannel = (ev) => bindDataChannel(ev.channel);

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        if (pc.iceGatheringState !== "complete") {
          await new Promise<void>((resolve) => {
            const onGather = () => {
              if (pc.iceGatheringState === "complete") {
                pc.removeEventListener("icegatheringstatechange", onGather);
                resolve();
              }
            };
            pc.addEventListener("icegatheringstatechange", onGather);
            setTimeout(() => {
              pc.removeEventListener("icegatheringstatechange", onGather);
              resolve();
            }, 1200);
          });
        }

        const answer = await sendWebRTCOffer(apiKey.trim(), {
          sdp: pc.localDescription?.sdp || offer.sdp || "",
          type: pc.localDescription?.type || offer.type,
          session_id: session.id,
          language,
          voice_id: voiceModel,
        });
        if (answer.pc_id) {
          resolvedPcId = answer.pc_id;
          if (pendingCandidates.length > 0) {
            const toFlush = [...pendingCandidates];
            pendingCandidates.length = 0;
            void sendWebRTCPatch(apiKey.trim(), resolvedPcId, toFlush).catch(() => undefined);
          }
        }
        await pc.setRemoteDescription(
          new RTCSessionDescription({ type: answer.type, sdp: answer.sdp })
        );
        setConnState("connected");
        return;
      }

      const ws = new WebSocket(buildVoiceWebSocketUrl(session.id, apiKey.trim()));
      wsRef.current = ws;

      ws.onopen = () => {
        setConnState("connected");
        ws.send(
          JSON.stringify({
            type: "session.config",
            api_key: apiKey.trim(),
            language,
            voice_id: voiceModel,
            transport,
          })
        );
        if (mediaStreamRef.current && audioCtxRef.current) {
          vadRef.current?.stop();
          vadRef.current = startRealtimeVad(mediaStreamRef.current, audioCtxRef.current, {
            onSpeechStart: () => {
              setSpeakingNow(true);
              stopPlayback();
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ type: "barge_in" }));
              }
            },
            onSpeechEnd: (wavBase64) => {
              setSpeakingNow(false);
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ type: "user_audio", data_base64: wavBase64 }));
              }
            },
          });
        }
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data)) as {
            type?: string;
            text?: string;
            message?: string;
            welcome_message?: string;
            format?: string;
            data_base64?: string;
            role?: "user" | "assistant" | "system";
            metrics?: LatencyMetrics;
            latency?: LatencyMetrics;
            reason?: string;
          };
          if (msg.type === "connected" && msg.welcome_message) {
            setTranscript((prev) => [
              ...prev,
              {
                id: `${Date.now()}-welcome`,
                role: "assistant",
                text: msg.welcome_message || "",
                timestamp: new Date().toLocaleTimeString(),
              },
            ]);
          } else if (msg.type === "audio" && msg.data_base64) {
            playAudioBase64(msg.data_base64);
          } else if ((msg.type === "turn_complete" || msg.type === "assistant_done") && msg.text) {
            setTranscript((prev) => [
              ...prev,
              {
                id: `${Date.now()}-${Math.random()}`,
                role: "assistant",
                text: msg.text || "",
                timestamp: new Date().toLocaleTimeString(),
              },
            ]);
          } else if (msg.type === "transcript" || msg.type === "response") {
            setTranscript((prev) => [
              ...prev,
              {
                id: `${Date.now()}-${Math.random()}`,
                role: msg.role || (msg.type === "response" ? "assistant" : "user"),
                text: msg.text || "",
                timestamp: new Date().toLocaleTimeString(),
              },
            ]);
          } else if ((msg.type === "error" || msg.type === "warning") && msg.message) {
            setErrorMsg(msg.message);
          }
          if (msg.latency) {
            setLatency(msg.latency);
          } else if (msg.metrics) {
            setLatency(msg.metrics);
          }
          if (msg.type === "session.terminated") {
            setErrorMsg(`Session ended: ${msg.reason || "entitlement expired"}`);
            stopCall();
          }
        } catch {
          // ignore malformed frame
        }
      };

      ws.onerror = () => {
        setConnState("error");
        setErrorMsg("Real-time voice connection error. Check backend availability.");
      };

      ws.onclose = () => {
        setConnState("disconnected");
      };
    } catch (err) {
      setConnState("error");
      setErrorMsg(err instanceof Error ? err.message : "Unable to start voice session.");
    }
  };

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    vadRef.current?.setMuted(next);
    mediaStreamRef.current?.getAudioTracks().forEach((track) => {
      track.enabled = !next;
    });
  };

  const sendInterrupt = () => {
    stopPlayback();
    if (dcRef.current?.readyState === "open") {
      dcRef.current.send(JSON.stringify({ type: "barge_in" }));
    }
    wsRef.current?.send(JSON.stringify({ type: "barge_in" }));
  };

  const sendTurnText = (e: React.FormEvent) => {
    e.preventDefault();
    if (!textInput.trim() || !wsRef.current || connState !== "connected") return;
    const text = textInput.trim();
    setTranscript((prev) => [
      ...prev,
      { id: `${Date.now()}`, role: "user", text, timestamp: new Date().toLocaleTimeString() },
    ]);
    wsRef.current.send(JSON.stringify({ type: "user_text", text, language }));
    setTextInput("");
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="border-b border-slate-800/80 bg-slate-900/70 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-4">
          <div className="flex items-center gap-3">
            <img src={brandConfig.logo} alt={brandConfig.productName} className="h-9 w-9" />
            <div>
              <h1 className="text-lg font-semibold tracking-tight text-white">
                {brandConfig.productName}
              </h1>
              <p className="text-xs text-slate-400">
                Real-Time Voice Assistant · {brandConfig.companyName}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2 rounded-full border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs">
              <span
                className={`h-2 w-2 rounded-full ${
                  connState === "connected"
                    ? "animate-pulse bg-emerald-400"
                    : connState === "connecting"
                      ? "animate-ping bg-amber-400"
                      : connState === "error"
                        ? "bg-rose-500"
                        : "bg-slate-500"
                }`}
              />
              <span className="capitalize">{connState}</span>
              {conversationId && (
                <span className="text-slate-500">#{conversationId.slice(0, 8)}</span>
              )}
            </div>
            {apiKey && (
              <button
                type="button"
                onClick={handleLogout}
                className="inline-flex items-center gap-1.5 rounded-full border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
              >
                <LogOut className="h-3.5 w-3.5" /> Sign Out
              </button>
            )}
          </div>
        </div>
      </header>

      {!apiKey ? (
        <main className="mx-auto flex max-w-md flex-col justify-center px-4 py-16">
          <form
            onSubmit={(e) => void handleLogin(e)}
            className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/70 p-6 shadow-xl"
          >
            <div className="flex items-center gap-2 text-base font-semibold text-white">
              <LogIn className="h-5 w-5 text-sky-400" />
              Sign In to Mithra Voice AI
            </div>
            <p className="text-xs text-slate-400">
              Authenticate with your credentials to receive your scoped API key.
            </p>

            {errorMsg && (
              <div
                role="alert"
                className="flex items-center gap-2 rounded-xl border border-rose-500/40 bg-rose-950/40 px-3 py-2.5 text-xs text-rose-200"
              >
                <ShieldAlert className="h-4 w-4 shrink-0 text-rose-400" />
                <span>{errorMsg}</span>
              </div>
            )}

            <div className="space-y-1.5">
              <label htmlFor="login-email" className="text-xs font-medium text-slate-300">
                Email
              </label>
              <input
                id="login-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="admin@uniqmindtech.com"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-sky-500 focus:outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="login-password" className="text-xs font-medium text-slate-300">
                Password
              </label>
              <input
                id="login-password"
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-sky-500 focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={loggingIn}
              className="w-full rounded-lg bg-sky-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-sky-500 disabled:opacity-50"
            >
              {loggingIn ? "Verifying..." : "Sign In"}
            </button>
          </form>
        </main>
      ) : (
        <main className="mx-auto grid max-w-6xl gap-6 px-4 py-6 lg:grid-cols-12">
          {/* Left Controls & Decoded API Key Details */}
          <section
            aria-label="Session configuration"
            className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/60 p-5 lg:col-span-4"
          >
            {decodedKey && (
              <div className="space-y-2 rounded-xl border border-sky-500/30 bg-sky-950/20 p-3.5 text-xs">
                <div className="flex items-center gap-1.5 font-semibold text-sky-300">
                  <KeyRound className="h-3.5 w-3.5" /> Decoded API Key Identity
                </div>
                <div className="flex items-center gap-1.5 text-slate-200">
                  <UserCheck className="h-3.5 w-3.5 text-emerald-400" />
                  <span>
                    {decodedKey.full_name} ({decodedKey.email})
                  </span>
                </div>
                <div className="flex items-center gap-1.5 text-slate-300">
                  <Building2 className="h-3.5 w-3.5 text-slate-400" />
                  <span>
                    {decodedKey.organization_name} · Role: {decodedKey.role}
                  </span>
                </div>
                <div className="text-slate-400">
                  Plan: <strong className="text-slate-200">{decodedKey.plan_code}</strong> · Scopes:{" "}
                  {decodedKey.scopes?.length ?? 0} features
                </div>
              </div>
            )}

            <div className="space-y-2">
              <label
                htmlFor="agent-select"
                className="flex items-center gap-2 text-xs font-medium text-slate-300"
              >
                <Sparkles className="h-3.5 w-3.5 text-sky-400" />
                Voice Agent
              </label>
              <select
                id="agent-select"
                value={selectedAgentId}
                onChange={(e) => setSelectedAgentId(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              >
                {agents.length === 0 ? (
                  <option value="">No agents available</option>
                ) : (
                  agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.stt_provider} / {a.llm_provider} / {a.tts_provider})
                    </option>
                  ))
                )}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label
                  htmlFor="lang-select"
                  className="flex items-center gap-1.5 text-xs text-slate-300"
                >
                  <Languages className="h-3.5 w-3.5 text-sky-400" />
                  Language
                </label>
                <select
                  id="lang-select"
                  value={language}
                  onChange={(e) => setLanguage(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-sm text-white"
                >
                  {VOICE_LANGUAGES.map((lang) => (
                    <option key={lang.code} value={lang.code}>
                      {lang.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="transport-select"
                  className="flex items-center gap-1.5 text-xs text-slate-300"
                >
                  <Radio className="h-3.5 w-3.5 text-sky-400" />
                  Transport
                </label>
                <select
                  id="transport-select"
                  value={transport}
                  onChange={(e) => setTransport(e.target.value as "websocket" | "webrtc")}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-sm text-white"
                >
                  <option value="websocket">WebSocket</option>
                  <option value="webrtc">WebRTC</option>
                </select>
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="voice-select"
                className="flex items-center gap-1.5 text-xs text-slate-300"
              >
                <Volume2 className="h-3.5 w-3.5 text-sky-400" />
                Voice / Synthesis Profile
              </label>
              <select
                id="voice-select"
                value={voiceModel}
                onChange={(e) => setVoiceModel(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-sm text-white"
              >
                <option value="default">Default (Piper / Configured)</option>
                <option value="mithra-omni-en">Omni Voice — English</option>
                <option value="mithra-omni-multi">Omni Voice — Multilingual</option>
              </select>
            </div>

            {capabilities && (
              <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 text-xs text-slate-400">
                <div className="font-medium text-slate-300">Active Pipeline</div>
                <div className="mt-1 flex flex-wrap gap-2">
                  <span className="rounded bg-slate-800 px-2 py-0.5">
                    STT: {capabilities.stt_provider}
                  </span>
                  <span className="rounded bg-slate-800 px-2 py-0.5">
                    LLM: {capabilities.llm_provider}
                  </span>
                  <span className="rounded bg-slate-800 px-2 py-0.5">
                    TTS: {capabilities.tts_provider}
                  </span>
                </div>
              </div>
            )}

            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
              <div className="mb-2 flex items-center gap-1.5 text-xs font-medium text-slate-300">
                <Activity className="h-3.5 w-3.5 text-emerald-400" />
                Measured Latency
              </div>
              <div className="grid grid-cols-2 gap-2 text-xs text-slate-400">
                <div>STT: {latency.stt_ms !== null ? `${latency.stt_ms} ms` : "—"}</div>
                <div>
                  LLM TTFT: {latency.llm_ttft_ms !== null ? `${latency.llm_ttft_ms} ms` : "—"}
                </div>
                <div>
                  TTS TTFB: {latency.tts_ttfb_ms !== null ? `${latency.tts_ttfb_ms} ms` : "—"}
                </div>
                <div>Total: {latency.total_ms !== null ? `${latency.total_ms} ms` : "—"}</div>
              </div>
            </div>
          </section>

          {/* Right Voice Stage & Transcript */}
          <section
            aria-label="Voice assistant stage"
            className="flex flex-col justify-between rounded-2xl border border-slate-800 bg-slate-900/60 p-6 lg:col-span-8"
          >
            {errorMsg && (
              <div
                role="alert"
                className="mb-4 flex items-center gap-2 rounded-xl border border-rose-500/40 bg-rose-950/40 px-4 py-3 text-sm text-rose-200"
              >
                <ShieldAlert className="h-4 w-4 shrink-0 text-rose-400" />
                <span>{errorMsg}</span>
              </div>
            )}

            <div className="flex flex-col items-center justify-center py-6">
              <div
                className={`relative flex h-32 w-32 items-center justify-center rounded-full border-2 transition-all duration-500 ${
                  connState === "connected"
                    ? "border-sky-400 bg-sky-500/10 shadow-[0_0_50px_rgba(56,189,248,0.25)]"
                    : "border-slate-700 bg-slate-800/40"
                }`}
              >
                {connState === "connected" ? (
                  <div className="flex h-10 items-center gap-1.5">
                    {[0, 1, 2, 3, 4].map((i) => (
                      <span
                        key={i}
                        style={{ animationDelay: `${i * 0.14}s` }}
                        className="voice-bar h-8 w-1.5 rounded-full bg-sky-400"
                      />
                    ))}
                  </div>
                ) : (
                  <Mic className="h-10 w-10 text-slate-400" />
                )}
              </div>

              <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                {connState !== "connected" ? (
                  <button
                    type="button"
                    onClick={() => void startCall()}
                    className="inline-flex items-center gap-2 rounded-full bg-emerald-600 px-6 py-2.5 text-sm font-semibold text-white transition hover:bg-emerald-500"
                  >
                    <Phone className="h-4 w-4" />
                    Start Voice Session
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={toggleMute}
                      className="inline-flex items-center gap-2 rounded-full border border-slate-700 bg-slate-800 px-4 py-2 text-sm text-white hover:bg-slate-700"
                    >
                      {muted ? (
                        <MicOff className="h-4 w-4 text-amber-400" />
                      ) : (
                        <Mic className="h-4 w-4" />
                      )}
                      {muted ? "Unmute" : "Mute"}
                    </button>
                    <span
                      className={`inline-flex items-center gap-2 rounded-full px-4 py-2 text-xs font-medium ${
                        speakingNow
                          ? "animate-pulse bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"
                          : "border border-sky-500/30 bg-sky-500/10 text-sky-200"
                      }`}
                    >
                      <Radio className="h-3.5 w-3.5" />
                      {muted
                        ? "Microphone Muted"
                        : aiState === "speaking"
                          ? "AI Speaking..."
                          : aiState === "processing"
                            ? "Thinking..."
                            : speakingNow
                              ? "Listening to you..."
                              : "Hands-free Mic Active"}
                    </span>
                    <button
                      type="button"
                      onClick={sendInterrupt}
                      className="rounded-full border border-amber-500/40 bg-amber-500/10 px-4 py-2 text-sm text-amber-200 hover:bg-amber-500/20"
                    >
                      Interrupt (Barge-In)
                    </button>
                    <button
                      type="button"
                      onClick={stopCall}
                      className="inline-flex items-center gap-2 rounded-full bg-rose-600 px-5 py-2 text-sm font-semibold text-white hover:bg-rose-500"
                    >
                      <PhoneOff className="h-4 w-4" />
                      End Call
                    </button>
                  </>
                )}
              </div>
            </div>

            <div className="mt-4 min-h-[220px] max-h-[320px] flex-1 space-y-3 overflow-y-auto rounded-xl border border-slate-800 bg-slate-950/70 p-4">
              {transcript.length === 0 ? (
                <p className="text-center text-sm text-slate-500">
                  Live transcription and AI responses will appear here once connected.
                </p>
              ) : (
                transcript.map((item) => (
                  <div
                    key={item.id}
                    className={`flex flex-col ${
                      item.role === "user" ? "items-end" : "items-start"
                    }`}
                  >
                    <div
                      className={`max-w-[80%] rounded-xl px-3.5 py-2 text-sm ${
                        item.role === "user"
                          ? "bg-sky-600 text-white"
                          : "bg-slate-800 text-slate-100"
                      }`}
                    >
                      {item.text}
                    </div>
                    <span className="mt-1 text-[10px] text-slate-500">
                      {item.role} · {item.timestamp}
                    </span>
                  </div>
                ))
              )}
            </div>

            <form onSubmit={sendTurnText} className="mt-3 flex gap-2">
              <input
                type="text"
                value={textInput}
                onChange={(e) => setTextInput(e.target.value)}
                placeholder="Send a text turn during active session..."
                disabled={connState !== "connected"}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-sm text-white placeholder-slate-500 disabled:opacity-50"
              />
              <button
                type="submit"
                disabled={connState !== "connected"}
                className="rounded-xl bg-sky-600 px-4 py-2 text-sm font-medium text-white hover:bg-sky-500 disabled:opacity-50"
              >
                Send
              </button>
            </form>
          </section>
        </main>
      )}
    </div>
  );
}

export default App;
