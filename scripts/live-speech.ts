// Opt-in and paid: one round trip through a real speech provider, played on this Mac.
//   node dist/scripts/live-speech.js --provider openai [--stt-model M] [--tts-model M] [--voice V]
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exec, KeyStore } from "../src/store.js";
import { liveSpeechCheck, speechTargets } from "./live-speech-check.js";

const target = speechTargets(process.argv.slice(2));
const result = await liveSpeechCheck(
  target,
  await new KeyStore().get(target.provider),
);
console.log(result.line);
if (result.audio) {
  const dir = await mkdtemp(join(tmpdir(), "agentflow-audio-"));
  try {
    const p = join(dir, "voice.mp3");
    await writeFile(p, result.audio, { mode: 0o600 });
    await exec("/usr/bin/afplay", [p], { timeout: 60000 });
    console.log("macOS afplay completed successfully.");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
// 1 = failed, 2 = could not be checked. Neither is a pass.
process.exitCode = { passed: 0, failed: 1, unverified: 2 }[result.status];
