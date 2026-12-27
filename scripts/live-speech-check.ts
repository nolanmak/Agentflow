import {
  errorMessage,
  isProvider,
  type Provider,
} from "../public/contracts.js";
import {
  defaults,
  synthesize,
  transcribe,
  type Fetcher,
} from "../src/speech.js";

export interface SpeechTarget {
  provider: Provider;
  sttModel?: string;
  ttsModel?: string;
  voice?: string;
  baseUrl?: string;
}
export interface SpeechCheck {
  status: "passed" | "failed" | "unverified";
  line: string;
  audio?: Buffer;
}
const phrase = "Hello. Agentflow can speak now.";
const options = {
  "--provider": "provider",
  "--stt-model": "sttModel",
  "--tts-model": "ttsModel",
  "--voice": "voice",
  "--router-url": "baseUrl",
} as const;

export function speechTargets(args: string[]): SpeechTarget {
  const target: SpeechTarget = { provider: "deepgram" };
  for (let i = 0; i < args.length; i += 2) {
    const name = options[args[i] as keyof typeof options];
    if (!name) throw Error("Unknown option " + args[i]);
    const value = args[i + 1];
    if (!value) throw Error(args[i] + " needs a value");
    if (name === "provider") {
      if (!isProvider(value) || value.startsWith("local-"))
        throw Error("Choose provider deepgram, openai, elevenlabs or 9router");
      target.provider = value;
    } else target[name] = value;
  }
  return target;
}

/**
 * One paid text-to-speech → speech-to-text round trip. Anything that stopped the check from running
 * is "unverified", so a missing key can never read as a pass.
 */
export async function liveSpeechCheck(
  target: SpeechTarget,
  key: string,
  fetcher?: Fetcher,
): Promise<SpeechCheck> {
  const { provider, baseUrl } = target;
  const stt = target.sttModel || defaults[provider].stt;
  const tts = target.ttsModel || defaults[provider].tts;
  const voice = target.voice || defaults[provider].voice;
  const unverified = (why: string): SpeechCheck => ({
    status: "unverified",
    line: `${provider}: UNVERIFIED (${why})`,
  });
  if (!key && provider !== "9router") return unverified("no key configured");
  if (!stt || !tts)
    return unverified("pass --stt-model and --tts-model from the router");
  if (provider === "elevenlabs" && !voice)
    return unverified("pass --voice with a voice ID from your account");
  const used = `tts=${tts}${voice ? ` voice=${voice}` : ""} stt=${stt}`;
  try {
    const start = Date.now();
    const speech = await synthesize(
      { provider, model: tts, voice, baseUrl },
      key,
      phrase,
      undefined,
      fetcher,
    );
    const spoken = Date.now();
    const { text } = await transcribe(
      { provider, model: stt, baseUrl },
      key,
      speech.audio,
      speech.mime,
      undefined,
      fetcher,
    );
    const times = `tts_ms=${spoken - start} stt_ms=${Date.now() - spoken}`;
    // Recognition may write the product name as "Agent Flow".
    const heard = text
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "")
      .includes("agentflow");
    return {
      status: heard ? "passed" : "failed",
      line: `${provider}: ${heard ? "PASSED" : "FAILED (transcript did not match)"} ${used} ${times}`,
      audio: speech.audio,
    };
  } catch (e) {
    return {
      status: "failed",
      line: `${provider}: FAILED ${used} ${errorMessage(e)}`,
    };
  }
}
