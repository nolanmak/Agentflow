import { test } from "node:test";
import assert from "node:assert/strict";
import { sentences, SpokenText, VoiceGate } from "../public/voice.js";
test("speech chunks preserve order and retain incomplete sentences", () => {
  assert.deepEqual(sentences("Hello there. Working on it! unfinished"), {
    ready: ["Hello there.", "Working on it!"],
    rest: " unfinished",
  });
  assert.deepEqual(sentences("hello", true), { ready: ["hello"], rest: "" });
});
test("voice gate submits speech after silence, never silence alone", () => {
  const gate = new VoiceGate();
  assert.equal(gate.sample(0, 0), false);
  assert.equal(gate.sample(0, 5000), false);
  gate.sample(0.1, 5100);
  gate.sample(0.1, 5500);
  assert.equal(gate.sample(0, 5800), false);
  assert.equal(gate.sample(0, 6600), true);
});
test("bounded speech chunks preserve long replies, whitespace and Unicode in order", async () => {
  const voice = await import("../public/voice.js");
  const split = (
    voice as unknown as { speechChunks: (text: string) => string[] }
  ).speechChunks;
  assert.equal(typeof split, "function");
  for (const text of [
    "Hello.",
    "word ".repeat(6000),
    "x".repeat(25000),
    "x".repeat(11999) + "😀" + "tail".repeat(4000),
  ]) {
    const chunks = split(text);
    assert.equal(chunks.join(""), text);
    assert.ok(chunks.every((c) => c.length > 0 && c.length <= 12000));
    assert.ok(chunks.every((c) => !/[\uD800-\uDBFF]$/.test(c)));
  }
  assert.deepEqual(split(""), []);
  const words = split("word ".repeat(6000));
  assert.ok(words.slice(0, -1).every((c) => /\s$/.test(c)));
});

/** Feed a reply the way the dashboard does: sentence by sentence, as it streams in. */
function spoken(reply: string, step = reply.length) {
  const filter = new SpokenText();
  const out: string[] = [];
  let done = 0;
  for (let end = Math.min(step, reply.length); ; end += step) {
    const last = end >= reply.length;
    const chunk = sentences(reply.slice(done, end), last);
    for (const s of chunk.ready) {
      const text = filter.next(s);
      if (text) out.push(text);
    }
    done = Math.min(end, reply.length) - chunk.rest.length;
    if (last) return out;
  }
}
test("code blocks are announced once instead of read out", () => {
  const reply =
    "Here is the fix.\n\n```ts\nconst a = 1;\nif (a) run(a);\n\n// Done. Really.\n```\nIt is tested.";
  assert.deepEqual(spoken(reply), [
    "Here is the fix.",
    "There is a code block in the transcript.",
    "It is tested.",
  ]);
  // Lines arrive over many polls while the agent is still writing.
  for (const step of [40, 60, 97])
    assert.ok(!spoken(reply, step).join(" ").includes("const"));
});
test("each code block is announced; tilde fences, indented fences and unclosed blocks count", () => {
  assert.deepEqual(spoken("~~~\nls -la\n~~~\nThen:\n  ```sh\nrm x\n"), [
    "There is a code block in the transcript.",
    "Then:",
    "There is a code block in the transcript.",
  ]);
  // A different marker inside a block is code, not its end.
  assert.deepEqual(spoken("```\n~~~\nstill code\n```\nDone."), [
    "There is a code block in the transcript.",
    "Done.",
  ]);
});
test("markdown is spoken as words", () => {
  assert.deepEqual(
    spoken(
      "## Result\n- Run `npm test` **twice**.\n1. See [the guide](https://example.test/a?b=c).\nOpen https://example.test/x/y now.\n| Name | Value |\n|---|:-:|\n| speed | 2 |\n---\n",
    ),
    [
      "Result",
      "Run npm test twice.",
      "See the guide.",
      "Open a link now.",
      "Name, Value",
      "speed, 2",
    ],
  );
  // Plain prose with the same characters is left alone.
  assert.deepEqual(spoken("Use a * b, snake_case and 5 > 3."), [
    "Use a * b, snake_case and 5 > 3.",
  ]);
});
test("a silent recording is dropped at the time limit; one with speech is sent", () => {
  const silent = new VoiceGate();
  assert.equal(silent.decide(0, 0, true), "continue");
  assert.equal(silent.decide(0, 88000, true), "continue");
  assert.equal(silent.decide(0, 89001, true), "discard");
  const speaking = new VoiceGate();
  for (let now = 0; now <= 89000; now += 100)
    assert.equal(speaking.decide(0.1, now, true), "continue");
  assert.equal(speaking.decide(0.1, 89001, true), "send");
  const handsFree = new VoiceGate();
  handsFree.decide(0.1, 0, true);
  handsFree.decide(0.1, 100, true);
  assert.equal(handsFree.decide(0, 1101, true), "send");
  // Without hands-free, a pause never ends the recording; only the limit does.
  const manual = new VoiceGate();
  manual.decide(0.1, 0, false);
  manual.decide(0.1, 100, false);
  assert.equal(manual.decide(0, 5000, false), "continue");
  assert.equal(manual.decide(0, 89001, false), "send");
});
