import {
  errorCode,
  errorMessage,
  type KeyStorage,
} from "../public/contracts.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { elevenLabsVoices, routerModels } from "../src/speech-catalog.js";
import { synthesize, type Fetcher } from "../src/speech.js";
import { Settings } from "../src/state.js";
import { createApp } from "../src/server.js";

const key = "SENTINEL_SECRET";
const code = (expected: string) => (e: unknown) => {
  assert.equal(errorCode(e), expected, errorMessage(e));
  assert.ok(!errorMessage(e).includes(key));
  return true;
};
const router = "http://127.0.0.1:20128";

test("ElevenLabs voices come from every page of the account, with the key in xi-api-key", async () => {
  const seen: string[] = [];
  const voices = await elevenLabsVoices(key, async (url, o) => {
    seen.push(url);
    assert.equal(new Headers(o.headers).get("xi-api-key"), key);
    assert.equal(new Headers(o.headers).get("authorization"), null);
    assert.equal(o.redirect, "error");
    return Response.json(
      new URL(url).searchParams.get("next_page_token") === "p2"
        ? { voices: [{ voice_id: "b2", name: "Second" }], has_more: false }
        : {
            voices: [{ voice_id: "a1", name: "First" }],
            has_more: true,
            next_page_token: "p2",
          },
    );
  });
  assert.deepEqual(voices, [
    { id: "a1", name: "First" },
    { id: "b2", name: "Second" },
  ]);
  assert.equal(seen.length, 2);
  assert.ok(seen.every((u) => u.startsWith("https://api.elevenlabs.io/")));
  assert.ok(seen.every((u) => !u.includes(key)));
});
test("a denied, offline or malformed voice list is an error, never an empty list", async () => {
  const cases: [Fetcher, string][] = [
    [async () => new Response(key, { status: 401 }), "unauthorized"],
    [async () => new Response(key, { status: 403 }), "unauthorized"],
    [async () => new Response(key, { status: 429 }), "rate_limited"],
    [
      async () => {
        throw Error(key);
      },
      "provider_unavailable",
    ],
    [async () => Response.json({}), "malformed_response"],
    [
      async () => Response.json({ voices: [{ name: "no id" }] }),
      "malformed_response",
    ],
  ];
  for (const [fetcher, expected] of cases)
    await assert.rejects(() => elevenLabsVoices(key, fetcher), code(expected));
  await assert.rejects(
    () =>
      elevenLabsVoices("", async () => {
        throw Error("must not be called");
      }),
    code("not_configured"),
  );
  assert.deepEqual(
    await elevenLabsVoices(key, async () => Response.json({ voices: [] })),
    [],
  );
});
test("a voice list that never ends stops after a bounded number of pages", async () => {
  let pages = 0;
  const voices = await elevenLabsVoices(key, async () => {
    pages++;
    return Response.json({
      voices: [{ voice_id: "v" + pages, name: "V" }],
      has_more: true,
      next_page_token: "again",
    });
  });
  assert.equal(pages, 10);
  assert.equal(voices.length, 10);
});
test("ElevenLabs errors name the setting to fix", async () => {
  for (const [status, reason, expected] of [
    [401, "quota_exceeded", "quota_exceeded"],
    [401, "invalid_api_key", "unauthorized"],
    [404, "voice_not_found", "invalid_voice"],
    [400, "invalid_uid", "invalid_voice"],
    [400, "model_not_found", "invalid_model"],
    [400, key, "invalid_configuration"],
  ] as const)
    await assert.rejects(
      () =>
        synthesize(
          { provider: "elevenlabs", model: "m", voice: "v1" },
          key,
          "Hi",
          undefined,
          async () =>
            Response.json(
              { detail: { status: reason, message: key } },
              { status },
            ),
        ),
      code(expected),
    );
});
test("a voice ID that is not an ID never reaches the request path", async () => {
  for (const voice of ["", " ", "..", "a/b", "a?b", "a b"])
    await assert.rejects(
      () =>
        synthesize(
          { provider: "elevenlabs", model: "m", voice },
          key,
          "Hi",
          undefined,
          async () => {
            throw Error("must not be called");
          },
        ),
      code("invalid_voice"),
    );
});
test("router discovery reports each kind's state on its own", async () => {
  const respond: Record<string, () => Promise<Response>> = {
    found: async () => Response.json({ data: [{ id: "openai/whisper-1" }] }),
    empty: async () => Response.json({ data: [] }),
    unsupported: async () => new Response("", { status: 404 }),
    unauthorized: async () => new Response(key, { status: 401 }),
    offline: async () => {
      throw Error("ECONNREFUSED " + key);
    },
    error: async () => new Response("<html>", { status: 200 }),
  };
  for (const [stt, sttReply] of Object.entries(respond))
    for (const [tts, ttsReply] of Object.entries(respond)) {
      const found = await routerModels(router, key, (url, o) => {
        assert.equal(
          new Headers(o.headers).get("authorization"),
          "Bearer " + key,
        );
        return url.endsWith("/v1/models/stt") ? sttReply() : ttsReply();
      });
      assert.deepEqual(
        found.map((x) => [x.kind, x.state]),
        [
          ["stt", stt],
          ["tts", tts],
        ],
      );
      assert.deepEqual(
        found[0].models,
        stt === "found" ? [{ id: "openai/whisper-1" }] : [],
      );
      assert.ok(!JSON.stringify(found).includes(key));
    }
});
test("router base paths are normalized and the key is optional", async () => {
  for (const base of [
    "https://router.test/speech",
    "https://router.test/speech/",
    "https://router.test/speech/v1",
    "https://router.test/speech/v1/",
  ]) {
    const urls: string[] = [];
    await routerModels(base, "", async (url, o) => {
      urls.push(url);
      assert.equal(new Headers(o.headers).get("authorization"), null);
      return Response.json({ data: [] });
    });
    assert.deepEqual(urls, [
      "https://router.test/speech/v1/models/stt",
      "https://router.test/speech/v1/models/tts",
    ]);
  }
});
test("a router key is never sent over plain HTTP to another machine", async () => {
  const never: Fetcher = async () => {
    throw Error("must not be called");
  };
  for (const url of [
    "http://192.168.1.20:20128",
    "http://router.test",
    "ftp://127.0.0.1",
    "https://user:pass@router.test",
    "not a url",
  ])
    await assert.rejects(
      () => routerModels(url, key, never),
      code("invalid_url"),
    );
  const settings = new Settings(
    { get: async () => "" },
    await mkdtemp(join(tmpdir(), "af-router-")),
  );
  await settings.init();
  await assert.rejects(
    () => settings.update({ routerUrl: "http://192.168.1.20:20128" }),
    code("invalid_url"),
  );
  assert.equal(settings.value.routerUrl, router);
  await settings.update({ routerUrl: "https://router.test/" });
  assert.equal(settings.value.routerUrl, "https://router.test");
});
test("router speech sends only the router's model ID, plus a voice when one is set", async () => {
  const bodies: Record<string, unknown>[] = [];
  const fetcher: Fetcher = async (_u, o) => {
    bodies.push(JSON.parse(String(o.body)));
    return new Response(new Uint8Array([1]), {
      headers: { "Content-Type": "audio/mp3" },
    });
  };
  const c = {
    provider: "9router",
    model: "openai/tts-1/alloy",
    baseUrl: router,
  } as const;
  await synthesize(c, key, "Hi", undefined, fetcher);
  await synthesize({ ...c, voice: "nova" }, key, "Hi", undefined, fetcher);
  assert.deepEqual(bodies, [
    { model: "openai/tts-1/alloy", input: "Hi" },
    { model: "openai/tts-1/alloy", input: "Hi", voice: "nova" },
  ]);
});
test("with the router down, direct providers still work and no agent turn is sent", async () => {
  const real = globalThis.fetch;
  let turns = 0;
  const store: KeyStorage = { get: async () => key };
  const app = await createApp({
    port: 0,
    dir: await mkdtemp(join(tmpdir(), "af-router-down-")),
    store,
    agents: {
      init: async () => {},
      close() {},
      run: async () => {
        turns++;
      },
    },
  });
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith(app.url)) return real(input, init);
    if (url.startsWith(router)) throw Error("ECONNREFUSED");
    return url.includes("elevenlabs.io/v2/voices")
      ? Response.json({ voices: [{ voice_id: "a1", name: "First" }] })
      : Response.json({ text: "hi" });
  };
  try {
    const { token } = await (await real(app.url + "/api/bootstrap")).json();
    const headers = { "x-agentflow-token": token };
    const models = await real(app.url + "/api/router/models", { headers });
    assert.equal(models.status, 200);
    assert.deepEqual(
      (await models.json()).map((x: { state: string }) => x.state),
      ["offline", "offline"],
    );
    const voices = await real(app.url + "/api/elevenlabs/voices", { headers });
    assert.deepEqual(await voices.json(), [{ id: "a1", name: "First" }]);
    const listen = () =>
      real(app.url + "/api/transcribe", {
        method: "POST",
        headers: { ...headers, "Content-Type": "audio/wav" },
        body: "audio",
      });
    await app.settings.update({ stt: { provider: "9router", model: "m" } });
    assert.equal((await listen()).status, 502);
    await app.settings.update({ stt: { provider: "openai", model: "m" } });
    assert.deepEqual(await (await listen()).json(), { text: "hi" });
    assert.equal(turns, 0);
  } finally {
    globalThis.fetch = real;
    await app.close();
  }
});
