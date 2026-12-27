// What a speech provider offers: ElevenLabs account voices and 9Router speech models. Optional
// lookups for the settings screen; speaking and listening never depend on them.
import { errorCode, list, record, string } from "../public/contracts.js";
import type { RouterModels, SpeechVoice } from "../public/contracts.js";
import {
  authorization,
  failure,
  request,
  routerBase,
  type Fetcher,
} from "./speech.js";
const maxVoicePages = 10;
async function json(r: Response) {
  try {
    return record(await r.json());
  } catch {
    throw failure(
      "malformed_response",
      "Speech provider returned an invalid list",
      502,
    );
  }
}
/** Fails when the account's voices can't be read, so [] always means the account has none. */
export async function elevenLabsVoices(
  key: string,
  fetcher: Fetcher = fetch,
): Promise<SpeechVoice[]> {
  if (!key)
    throw failure("not_configured", "elevenlabs API key is not configured");
  const voices: SpeechVoice[] = [];
  let next: string | undefined;
  for (let page = 0; page < maxVoicePages; page++) {
    const query = new URLSearchParams({ page_size: "100" });
    if (next) query.set("next_page_token", next);
    const data = await json(
      await request(
        "https://api.elevenlabs.io/v2/voices?" + query,
        { headers: authorization("elevenlabs", key) },
        undefined,
        fetcher,
      ),
    );
    try {
      voices.push(
        ...list(data.voices, (item) => {
          const v = record(item);
          return { id: string(v.voice_id), name: string(v.name) };
        }),
      );
    } catch {
      throw failure(
        "malformed_response",
        "ElevenLabs returned an invalid voice list",
        502,
      );
    }
    if (data.has_more !== true || typeof data.next_page_token !== "string")
      break;
    next = data.next_page_token;
  }
  return voices;
}
/** Each kind has its own state: a router may offer speech input without output, or neither. */
export async function routerModels(
  url: string,
  key: string,
  fetcher: Fetcher = fetch,
): Promise<RouterModels[]> {
  const base = routerBase(url);
  return Promise.all(
    ["stt", "tts"].map(async (kind): Promise<RouterModels> => {
      let answered = false;
      try {
        const r = await request(
          `${base}/v1/models/${kind}`,
          { headers: authorization("9router", key) },
          undefined,
          async (u, o) => {
            const r = await fetcher(u, o);
            answered = true;
            return r;
          },
          8000,
        );
        const models = list((await json(r)).data, (item) => ({
          id: string(record(item).id),
        }));
        return { kind, state: models.length ? "found" : "empty", models };
      } catch (e) {
        const code = errorCode(e);
        return {
          kind,
          state: !answered
            ? "offline"
            : code === "unauthorized"
              ? "unauthorized"
              : code === "invalid_model" // HTTP 404: this router has no such list
                ? "unsupported"
                : "error",
          models: [],
        };
      }
    }),
  );
}
