import {
  errorCode,
  errorMessage,
  type Provider,
  type SpeechConfig,
} from "../public/contracts.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { synthesize, transcribe, type Fetcher } from "../src/speech.js";
import { Settings } from "../src/state.js";
import { createApp } from "../src/server.js";

// One behavior suite for every keyed adapter, so swapping provider never changes what a caller sees.
const key = "SENTINEL_SECRET";
const providers = ["deepgram", "openai", "elevenlabs", "9router"] as const;
const config = (provider: Provider): SpeechConfig => ({
  provider,
  model: "test-model",
  voice: "voice-1",
  baseUrl: "http://127.0.0.1:20128",
});
const calls = {
  transcription: (p: Provider, fetcher: Fetcher, signal?: AbortSignal) =>
    transcribe(
      config(p),
      key,
      Buffer.from("audio"),
      "audio/wav",
      signal,
      fetcher,
    ),
  speech: (p: Provider, fetcher: Fetcher, signal?: AbortSignal) =>
    synthesize(config(p), key, "Hello", signal, fetcher),
};
const kinds = ["transcription", "speech"] as const;
function rejectsWith(code: string) {
  return (e: unknown) => {
    assert.equal(errorCode(e), code, errorMessage(e));
    assert.ok(!errorMessage(e).includes(key));
    return true;
  };
}
/** A response whose body starts, then fails: a dropped connection halfway through. */
function broken(type: string, error: unknown = Error(`reset ${key}`)) {
  let sent = false;
  return new Response(
    new ReadableStream({
      pull(c) {
        if (sent) return c.error(error);
        sent = true;
        c.enqueue(new Uint8Array([123, 34]));
      },
    }),
    { headers: { "Content-Type": type } },
  );
}
for (const provider of providers)
  for (const kind of kinds) {
    const type = kind === "speech" ? "audio/mpeg" : "application/json";
    test(`${provider} ${kind}: HTTP failures are normalized, redacted and never retried`, async () => {
      for (const [status, code] of [
        [400, "invalid_configuration"],
        [401, "unauthorized"],
        [403, "unauthorized"],
        [429, "rate_limited"],
        [500, "provider_unavailable"],
        [503, "provider_unavailable"],
      ] as const) {
        let attempts = 0;
        await assert.rejects(
          () =>
            calls[kind](provider, async () => {
              attempts++;
              return new Response(key, { status });
            }),
          rejectsWith(code),
        );
        assert.equal(attempts, 1, `HTTP ${status} was retried`);
      }
    });
    test(`${provider} ${kind}: a timeout is reported as one, before and during the body`, async () => {
      const late = new DOMException("timed out", "TimeoutError");
      await assert.rejects(
        () =>
          calls[kind](provider, async () => {
            throw late;
          }),
        rejectsWith("timeout"),
      );
      await assert.rejects(
        () => calls[kind](provider, async () => broken(type, late)),
        rejectsWith("timeout"),
      );
    });
    test(`${provider} ${kind}: a connection lost mid-response is a provider failure`, async () => {
      await assert.rejects(
        () => calls[kind](provider, async () => broken(type)),
        rejectsWith("provider_unavailable"),
      );
    });
    test(`${provider} ${kind}: cancellation wins whenever it happens`, async () => {
      const before = new AbortController();
      before.abort();
      await assert.rejects(
        () =>
          calls[kind](
            provider,
            async () => {
              throw Error("must not be called");
            },
            before.signal,
          ),
        rejectsWith("canceled"),
      );
      const during = new AbortController();
      await assert.rejects(
        () =>
          calls[kind](
            provider,
            async () => {
              during.abort();
              return broken(type, during.signal.reason);
            },
            during.signal,
          ),
        rejectsWith("canceled"),
      );
    });
  }
test("credentials are not forwarded across a redirect", async () => {
  const seen: string[] = [];
  const other = http.createServer((req, res) => {
    seen.push(JSON.stringify(req.headers));
    res.end("{}");
  });
  await new Promise<void>((r) => other.listen(0, "127.0.0.1", r));
  const target = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
  let hits = 0;
  const provider = http.createServer((req, res) => {
    hits++;
    req.resume();
    res.writeHead(307, { Location: target + req.url }).end();
  });
  await new Promise<void>((r) => provider.listen(0, "127.0.0.1", r));
  const origin = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
  try {
    // Real fetch, with only the provider's host pointed at the local server.
    const local: Fetcher = (url, options) =>
      fetch(origin + new URL(url).pathname, options);
    for (const p of providers)
      for (const kind of kinds)
        await assert.rejects(
          () => calls[kind](p, local),
          rejectsWith("provider_unavailable"),
        );
    assert.equal(hits, providers.length * kinds.length);
    assert.deepEqual(seen, []);
  } finally {
    provider.close();
    other.close();
  }
});
test("the listening language reaches each provider in its own field, only when set", async () => {
  for (const provider of providers)
    for (const language of [undefined, "fr"]) {
      let url = "",
        body: unknown;
      await transcribe(
        { ...config(provider), ...(language ? { language } : {}) },
        key,
        Buffer.from("audio"),
        "audio/wav",
        undefined,
        async (u, o) => {
          url = u;
          body = o.body;
          return Response.json(
            provider === "deepgram"
              ? {
                  results: {
                    channels: [{ alternatives: [{ transcript: "oui" }] }],
                  },
                }
              : { text: "oui" },
          );
        },
      );
      const sent =
        provider === "deepgram"
          ? new URL(url).searchParams.get("language")
          : (body as FormData).get(
              provider === "elevenlabs" ? "language_code" : "language",
            );
      assert.equal(sent, language ?? null);
    }
});
test("listening language is validated, saved and can be cleared", async () => {
  const dir = await mkdtemp(join(tmpdir(), "af-language-"));
  const store = { get: async () => "" };
  const settings = new Settings(store, dir);
  await settings.init();
  const stt = { provider: "openai", model: "m" };
  await settings.update({ stt: { ...stt, language: " fr " } });
  const reloaded = new Settings(store, dir);
  await reloaded.init();
  assert.equal(reloaded.value.stt.language, "fr");
  for (const language of ["french", "f", "fr&model=x", 7])
    await assert.rejects(
      () => settings.update({ stt: { ...stt, language } }),
      /language/i,
    );
  await settings.update({ stt: { ...stt, language: "" } });
  assert.equal(settings.value.stt.language, undefined);
  await settings.update({ stt: { ...stt, language: "pt-BR" } });
  assert.equal(settings.value.stt.language, "pt-BR");
});
test("any listening provider works with any speaking provider through the service", async () => {
  const real = globalThis.fetch;
  const hosts: string[] = [];
  const app = await createApp({
    port: 0,
    dir: await mkdtemp(join(tmpdir(), "af-mixed-")),
    store: { get: async (p) => `key-for-${p}` },
    agents: { init: async () => {}, close() {} },
  });
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith(app.url)) return real(input, init);
    const auth = new Headers(init?.headers);
    hosts.push(
      new URL(url).host +
        " " +
        (auth.get("authorization") || auth.get("xi-api-key")),
    );
    if (/speak|speech(\?|$)|text-to-speech/.test(url) && !/to-text/.test(url))
      return new Response(new Uint8Array([1]), {
        headers: { "Content-Type": "audio/mpeg" },
      });
    return Response.json(
      url.includes("deepgram")
        ? { results: { channels: [{ alternatives: [{ transcript: "hi" }] }] } }
        : { text: "hi" },
    );
  };
  const expected = {
    deepgram: "api.deepgram.com Token key-for-deepgram",
    openai: "api.openai.com Bearer key-for-openai",
    elevenlabs: "api.elevenlabs.io key-for-elevenlabs",
    "9router": "127.0.0.1:20128 Bearer key-for-9router",
  };
  try {
    const { token } = await (await real(app.url + "/api/bootstrap")).json();
    const headers = {
      "x-agentflow-token": token,
      "Content-Type": "application/json",
    };
    for (const stt of providers)
      for (const tts of providers) {
        await app.settings.update({
          stt: { provider: stt, model: "listen" },
          tts: { provider: tts, model: "speak", voice: "v" },
        });
        hosts.length = 0;
        const heard = await real(app.url + "/api/transcribe", {
          method: "POST",
          headers: { ...headers, "Content-Type": "audio/wav" },
          body: "audio",
        });
        assert.deepEqual(await heard.json(), { text: "hi" });
        const spoken = await real(app.url + "/api/synthesize", {
          method: "POST",
          headers,
          body: JSON.stringify({ text: "Hello" }),
        });
        assert.equal(spoken.headers.get("content-type"), "audio/mpeg");
        assert.deepEqual(hosts, [expected[stt], expected[tts]]);
      }
  } finally {
    globalThis.fetch = real;
    await app.close();
  }
});
