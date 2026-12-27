import { test } from "node:test";
import assert from "node:assert/strict";
import type { Fetcher } from "../src/speech.js";
import {
  liveSpeechCheck,
  speechTargets,
} from "../scripts/live-speech-check.js";

const provider = (
  transcript: string,
): { calls: string[]; fetcher: Fetcher } => {
  const calls: string[] = [];
  return {
    calls,
    fetcher: async (url) => {
      calls.push(new URL(url).pathname);
      return url.includes("/speech-to-text") || url.includes("transcriptions")
        ? Response.json({ text: transcript })
        : new Response(new Uint8Array([1, 2]), {
            headers: { "Content-Type": "audio/mpeg" },
          });
    },
  };
};
test("a provider without a key is unverified, never a pass, and sends nothing", async () => {
  const { calls, fetcher } = provider("Agentflow");
  const r = await liveSpeechCheck({ provider: "openai" }, "", fetcher);
  assert.equal(r.status, "unverified");
  assert.match(r.line, /^openai: UNVERIFIED .*no key/i);
  assert.deepEqual(calls, []);
});
test("a pass names the models, voice and timings used", async () => {
  const { calls, fetcher } = provider("Hello, Agent Flow is ready.");
  const r = await liveSpeechCheck({ provider: "openai" }, "k", fetcher);
  assert.equal(r.status, "passed");
  assert.match(
    r.line,
    /^openai: PASSED tts=gpt-4o-mini-tts voice=coral stt=gpt-4o-mini-transcribe tts_ms=\d+ stt_ms=\d+/,
  );
  assert.deepEqual(calls, ["/v1/audio/speech", "/v1/audio/transcriptions"]);
  assert.equal(r.audio?.length, 2);
});
test("a wrong transcript and a provider error are failures", async () => {
  const wrong = await liveSpeechCheck(
    { provider: "openai" },
    "k",
    provider("something else").fetcher,
  );
  assert.equal(wrong.status, "failed");
  const refused = await liveSpeechCheck(
    { provider: "openai" },
    "SECRET",
    async () => new Response("SECRET", { status: 401 }),
  );
  assert.equal(refused.status, "failed");
  assert.match(refused.line, /unauthorized/);
  assert.ok(!refused.line.includes("SECRET"));
});
test("a provider that needs a voice or model says so instead of guessing", async () => {
  const { calls, fetcher } = provider("Agentflow");
  const eleven = await liveSpeechCheck(
    { provider: "elevenlabs" },
    "k",
    fetcher,
  );
  assert.equal(eleven.status, "unverified");
  assert.match(eleven.line, /--voice/);
  const router = await liveSpeechCheck({ provider: "9router" }, "", fetcher);
  assert.equal(router.status, "unverified");
  assert.match(router.line, /--stt-model.*--tts-model/);
  assert.deepEqual(calls, []);
});
test("command line targets default to Deepgram and reject anything unknown", () => {
  assert.deepEqual(speechTargets([]), { provider: "deepgram" });
  assert.deepEqual(
    speechTargets(["--provider", "elevenlabs", "--voice", "abc"]),
    { provider: "elevenlabs", voice: "abc" },
  );
  assert.throws(() => speechTargets(["--provider", "nope"]), /provider/i);
  assert.throws(() => speechTargets(["--provider", "local-whisper"]));
  assert.throws(() => speechTargets(["--voice"]), /value/i);
  assert.throws(() => speechTargets(["--other", "x"]), /unknown/i);
});
