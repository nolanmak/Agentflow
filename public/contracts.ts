export type AgentKind = "codex" | "claude";
export type Provider =
  | "deepgram"
  | "openai"
  | "elevenlabs"
  | "9router"
  | "local-whisper"
  | "local-kokoro";
export type SpeechSide = "stt" | "tts";
export interface SpeechConfig {
  provider: Provider;
  model: string;
  voice?: string;
  baseUrl?: string;
  speed?: number;
  /** Spoken language for transcription, such as "en" or "pt-BR". Unset means automatic. */
  language?: string;
}
export interface SettingsValue {
  stt: SpeechConfig;
  tts: SpeechConfig;
  routerUrl: string;
}
export interface PublicSettings extends SettingsValue {
  configured: Record<Provider, boolean>;
  defaults: Record<Provider, { stt: string; tts: string; voice: string }>;
}
export interface SessionSummary {
  agent: AgentKind;
  id: string;
  cwd: string;
  title: string;
  updatedAt: number;
  managed?: boolean;
  live?: boolean;
  busy?: boolean;
  pid?: number;
  pending?: boolean;
  path?: string;
}
export interface HistoryMessage {
  role: "user" | "assistant";
  text: string;
  timestamp?: string;
  id?: string;
}
export type AgentEvent =
  | { type: "session"; id: string }
  | { type: "text" | "replace" | "notice"; text: string };
export type Emit = (event: AgentEvent) => void;
export type Ask = (description: string) => Promise<boolean>;
export interface TurnInput {
  id: string;
  agent: AgentKind;
  sessionId: string;
  cwd: string;
  text: string;
  voice?: boolean;
}
export type RunInput = Omit<TurnInput, "id"> & { id?: string };
export type JobStatus =
  "running" | "approval" | "complete" | "error" | "canceled" | "uncertain";
export interface Job extends TurnInput {
  requestSessionId?: string;
  status: JobStatus;
  reply: string;
  events: AgentEvent[];
  createdAt: string;
  error?: string;
  approval?: { id: string; description: string };
}
export type Runner = (
  job: Job,
  emit: Emit,
  signal: AbortSignal,
  ask: Ask,
) => Promise<void>;
export type TerminalEvent =
  | { type: "output"; data: string }
  | { type: "session"; id: string; previousId: string }
  | { type: "exit"; exitCode: number; signal?: number };
export type TerminalClientMessage =
  | { type: "attach"; token: string; agent: AgentKind; id: string }
  | { type: "input"; data: string }
  | { type: "resize"; cols: number; rows: number };
export type TerminalServerMessage =
  | TerminalEvent
  | ({ type: "attached" } & SessionSummary)
  | { type: "error"; error: string };
export interface KeyStorage {
  get(provider: Provider): Promise<string>;
  set?(provider: Provider, key: string): Promise<void>;
  delete?(provider: Provider): Promise<void>;
}
export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("Expected an object");
  return value as Record<string, unknown>;
}
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unexpected error";
}
export function errorCode(error: unknown): string | number | undefined {
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    (typeof error.code === "string" || typeof error.code === "number")
  )
    return error.code;
  return undefined;
}
export function isProvider(value: unknown): value is Provider {
  return (
    typeof value === "string" &&
    [
      "deepgram",
      "openai",
      "elevenlabs",
      "9router",
      "local-whisper",
      "local-kokoro",
    ].includes(value)
  );
}
export function isAgent(value: unknown): value is AgentKind {
  return value === "codex" || value === "claude";
}
export function string(value: unknown, label = "value"): string {
  if (typeof value !== "string") throw Error("Expected text for " + label);
  return value;
}
export const playbackSpeeds = [0.75, 1, 1.25, 1.5, 1.75, 2] as const;
export function playbackSpeed(value: unknown): number {
  if (value === undefined) return 1;
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    !playbackSpeeds.includes(value as (typeof playbackSpeeds)[number])
  )
    throw Object.assign(Error("Invalid playback speed"), {
      code: "invalid_speed",
      status: 400,
    });
  return value;
}
/** Empty means automatic detection. */
export function speechLanguage(value: unknown): string | undefined {
  const code = typeof value === "string" ? value.trim() : value;
  if (code === undefined || code === "") return undefined;
  if (
    typeof code !== "string" ||
    !/^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})?$/.test(code)
  )
    throw Object.assign(
      Error("Use a language code such as en, fr or pt-BR, or leave it empty"),
      { code: "invalid_configuration", status: 400 },
    );
  return code;
}
export function parseSettings(value: unknown): SettingsValue {
  const r = record(value);
  function side(value: unknown): SpeechConfig {
    const c = record(value);
    if (!isProvider(c.provider)) throw Error("Invalid provider");
    const language = speechLanguage(c.language);
    return {
      provider: c.provider,
      model: string(c.model),
      ...(c.provider === "local-whisper"
        ? { baseUrl: localWhisperUrl(c.baseUrl) }
        : c.provider === "local-kokoro"
          ? { baseUrl: localKokoroUrl(c.baseUrl) }
          : {}),
      ...(typeof c.voice === "string" ? { voice: c.voice } : {}),
      ...(language ? { language } : {}),
    };
  }
  if (record(r.tts).provider === "local-whisper")
    throw Error("Local Whisper supports transcription only");
  if (record(r.stt).provider === "local-kokoro")
    throw Error("Local Kokoro supports speech output only");
  return {
    stt: side(r.stt),
    tts: { ...side(r.tts), speed: playbackSpeed(record(r.tts).speed) },
    routerUrl: string(r.routerUrl),
  };
}
export function parseTurn(value: unknown): TurnInput {
  const r = record(value);
  if (!isAgent(r.agent)) throw Error("Invalid agent");
  return {
    id: string(r.id),
    agent: r.agent,
    sessionId: string(r.sessionId),
    cwd: string(r.cwd),
    text: string(r.text),
    voice: r.voice === true,
  };
}
export function parseTerminalMessage(value: unknown): TerminalClientMessage {
  const r = record(value);
  if (r.type === "attach" && isAgent(r.agent))
    return {
      type: "attach",
      token: string(r.token),
      agent: r.agent,
      id: string(r.id),
    };
  if (r.type === "input") return { type: "input", data: string(r.data) };
  if (
    r.type === "resize" &&
    typeof r.cols === "number" &&
    Number.isFinite(r.cols) &&
    typeof r.rows === "number" &&
    Number.isFinite(r.rows)
  )
    return { type: "resize", cols: r.cols, rows: r.rows };
  throw Error("Invalid terminal message");
}

export function list<T>(value: unknown, decode: (item: unknown) => T): T[] {
  if (!Array.isArray(value)) throw Error("Expected an array");
  return value.map(decode);
}
function number(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value))
    throw Error("Expected a finite number");
  return value;
}
function boolean(value: unknown): boolean {
  if (typeof value !== "boolean") throw Error("Expected a boolean");
  return value;
}
export function parseSession(value: unknown): SessionSummary {
  const r = record(value);
  if (!isAgent(r.agent)) throw Error("Invalid agent");
  const result: SessionSummary = {
    agent: r.agent,
    id: string(r.id),
    cwd: string(r.cwd),
    title: string(r.title),
    updatedAt: number(r.updatedAt),
  };
  for (const key of ["managed", "live", "busy", "pending"] as const)
    if (r[key] !== undefined) result[key] = boolean(r[key]);
  if (r.pid !== undefined) result.pid = number(r.pid);
  if (r.path !== undefined) result.path = string(r.path);
  return result;
}
export function parseSessionList(value: unknown) {
  const r = record(value);
  return {
    sessions: list(r.sessions, parseSession),
    errors: list(r.errors, string),
  };
}
export function parseHistory(value: unknown): { messages: HistoryMessage[] } {
  const r = record(value);
  return {
    messages: list(r.messages, (item) => {
      const m = record(item);
      if (m.role !== "user" && m.role !== "assistant")
        throw Error("Invalid message role");
      return {
        role: m.role,
        text: string(m.text),
        ...(m.timestamp !== undefined
          ? { timestamp: string(m.timestamp) }
          : {}),
        ...(m.id !== undefined ? { id: string(m.id) } : {}),
      };
    }),
  };
}
export function parseAgentEvent(value: unknown): AgentEvent {
  const r = record(value);
  if (r.type === "session") return { type: r.type, id: string(r.id) };
  if (r.type === "text" || r.type === "replace" || r.type === "notice")
    return { type: r.type, text: string(r.text) };
  throw Error("Invalid agent event");
}
export function parseJob(value: unknown): Job {
  const r = record(value),
    status = r.status;
  if (
    status !== "running" &&
    status !== "approval" &&
    status !== "complete" &&
    status !== "error" &&
    status !== "canceled" &&
    status !== "uncertain"
  )
    throw Error("Invalid job status");
  const result: Job = {
    ...parseTurn(r),
    status,
    reply: string(r.reply),
    createdAt: string(r.createdAt),
    events: list(r.events, parseAgentEvent),
  };
  if (r.requestSessionId !== undefined)
    result.requestSessionId = string(r.requestSessionId);
  if (r.error !== undefined) result.error = string(r.error);
  if (r.approval !== undefined) {
    const a = record(r.approval);
    result.approval = { id: string(a.id), description: string(a.description) };
  }
  return result;
}
export function parsePublicSettings(value: unknown): PublicSettings {
  const r = record(value),
    cfg = record(r.configured),
    defs = record(r.defaults);
  function defaults(p: Provider) {
    const d = record(defs[p]);
    return { stt: string(d.stt), tts: string(d.tts), voice: string(d.voice) };
  }
  return {
    ...parseSettings(r),
    configured: {
      deepgram: boolean(cfg.deepgram),
      openai: boolean(cfg.openai),
      elevenlabs: boolean(cfg.elevenlabs),
      "9router": boolean(cfg["9router"]),
      "local-whisper": true,
      "local-kokoro": true,
    },
    defaults: {
      deepgram: defaults("deepgram"),
      openai: defaults("openai"),
      elevenlabs: defaults("elevenlabs"),
      "9router": defaults("9router"),
      "local-whisper": { stt: "base.en", tts: "", voice: "" },
      "local-kokoro": { stt: "", tts: "kokoro", voice: "af_heart" },
    },
  };
}
export function parseTerminalServerMessage(
  value: unknown,
): TerminalServerMessage {
  const r = record(value);
  if (r.type === "output") return { type: r.type, data: string(r.data) };
  if (r.type === "session")
    return { type: r.type, id: string(r.id), previousId: string(r.previousId) };
  if (r.type === "exit")
    return {
      type: r.type,
      exitCode: number(r.exitCode),
      ...(r.signal !== undefined ? { signal: number(r.signal) } : {}),
    };
  if (r.type === "error") return { type: r.type, error: string(r.error) };
  if (r.type === "attached") return { ...parseSession(r), type: r.type };
  throw Error("Invalid terminal event");
}
export function parseAudio(value: unknown): Blob {
  if (!(value instanceof Blob)) throw Error("Expected audio");
  return value;
}
export function parseTranscript(value: unknown) {
  return { text: string(record(value).text) };
}
export interface SpeechVoice {
  id: string;
  name: string;
}
export const routerStates = [
  "found",
  "empty",
  "unsupported",
  "unauthorized",
  "offline",
  "error",
] as const;
export interface RouterModels {
  kind: string;
  state: (typeof routerStates)[number];
  models: { id: string }[];
}
export function parseRouterModels(value: unknown): RouterModels[] {
  return list(value, (item) => {
    const r = record(item);
    const state = routerStates.find((x) => x === r.state);
    if (!state) throw Error("Invalid router state");
    return {
      kind: string(r.kind),
      state,
      models: list(r.models, (m) => ({ id: string(record(m).id) })),
    };
  });
}
export function parseVoices(value: unknown): SpeechVoice[] {
  return list(value, (item) => {
    const v = record(item);
    return { id: string(v.id), name: string(v.name) };
  });
}

export function localWhisperUrl(
  value: unknown = "http://127.0.0.1:17864",
): string {
  const message =
    "Local Whisper requires a loopback HTTP URL without credentials, paths or queries";
  let u: URL;
  try {
    u = new URL(String(value));
  } catch {
    throw Error(message);
  }
  if (
    u.protocol !== "http:" ||
    !["127.0.0.1", "[::1]", "localhost"].includes(u.hostname) ||
    u.username ||
    u.password ||
    u.pathname !== "/" ||
    u.search ||
    u.hash
  )
    throw Error(message);
  // Avoid DNS resolution even for localhost.
  if (u.hostname === "localhost") u.hostname = "127.0.0.1";
  return u.origin;
}

export function localKokoroUrl(
  value: unknown = "http://127.0.0.1:17865",
): string {
  try {
    return localWhisperUrl(value);
  } catch {
    throw Error(
      "Local Kokoro requires a loopback HTTP URL without credentials, paths or queries",
    );
  }
}
