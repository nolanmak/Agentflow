import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  explainStatus,
  installedAgents,
  plist,
  service,
  trimLogs,
  type ServiceEnv,
  type StatusFacts,
} from "../src/service.js";

test("launchd config uses absolute paths safely and starts no microphone", () => {
  const xml = plist(
    "/path with spaces/node",
    "/Users/Me/A&B/Agentflow/src/server.js",
    "/Users/Me/Library/Logs/Agentflow",
  );
  assert.ok(xml.includes("/path with spaces/node"));
  assert.ok(xml.includes("A&amp;B"));
  assert.ok(xml.includes("<key>RunAtLoad</key><true/>"));
  assert.ok(!xml.includes("microphone"));
  assert.ok(!xml.includes("0.0.0.0"));
});

/** launchd as the service sees it: one job, loaded or not. */
async function fake(o: { loaded?: boolean; print?: string } = {}) {
  const home = await mkdtemp(join(tmpdir(), "af service "));
  const calls: string[] = [];
  const state = { loaded: o.loaded ?? false, portFree: true };
  const env: ServiceEnv = {
    home,
    uid: 501,
    node: "/opt/node/bin/node",
    entry: "/Users/you/Agent flow/dist/src/server.js",
    portFree: async () => state.portFree,
    launchctl: async (...args) => {
      calls.push(args.join(" "));
      if (args[0] === "print") {
        if (!state.loaded) throw Error("Could not find service");
        return o.print ?? "\tstate = running\n\tpid = 42\n";
      }
      if (args[0] === "bootstrap") {
        if (state.loaded) throw Error("Bootstrap failed: 5");
        state.loaded = true;
      }
      if (args[0] === "bootout") {
        if (!state.loaded) throw Error("No such process");
        state.loaded = false;
      }
      return "";
    },
  };
  const file = join(home, "Library/LaunchAgents/com.agentflow.local.plist");
  const changes = () => calls.filter((c) => !c.startsWith("print"));
  return { env, file, state, changes, home };
}
const exists = (p: string) =>
  stat(p).then(
    () => true,
    () => false,
  );

test("install writes a private plist and starts one service; repeating it changes nothing", async () => {
  const { env, file, changes } = await fake();
  assert.match(await service("install", env), /starts automatically/);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.ok((await readFile(file, "utf8")).includes("Agent flow/dist"));
  assert.match(await service("install", env), /already installed/);
  assert.deepEqual(changes(), [`bootstrap gui/501 ${file}`]);
});
test("installing from a new location never restarts a running service by itself", async () => {
  const { env, file, changes } = await fake();
  await service("install", env);
  const moved = { ...env, entry: "/Users/you/new/dist/src/server.js" };
  const said = await service("install", moved);
  assert.match(said, /service stop.*service start/s);
  assert.ok((await readFile(file, "utf8")).includes("/Users/you/new/"));
  assert.equal(changes().length, 1);
});
test("an occupied port is reported before anything is started, and nothing is killed", async () => {
  const { env, state, changes } = await fake();
  state.portFree = false;
  for (const action of ["install", "start"])
    await assert.rejects(() => service(action, env), /4317.*in use/);
  assert.deepEqual(changes(), []);
});
test("start and stop can be repeated; start needs an install", async () => {
  const { env, changes, file } = await fake();
  await assert.rejects(() => service("start", env), /service install/);
  await service("install", env);
  assert.match(await service("start", env), /already running/);
  assert.match(await service("stop", env), /stopped/);
  assert.match(await service("stop", env), /not running/);
  assert.ok(await exists(file));
  assert.match(await service("start", env), /started/i);
  assert.deepEqual(
    changes().map((c) => c.split(" ")[0]),
    ["bootstrap", "bootout", "bootstrap"],
  );
});
test("restart needs a running service", async () => {
  const { env, changes } = await fake();
  await assert.rejects(() => service("restart", env), /service start|install/);
  await service("install", env);
  await service("restart", env);
  assert.equal(changes().at(-1), "kickstart -k gui/501/com.agentflow.local");
});
test("uninstall removes only the login entry", async () => {
  const { env, file, home } = await fake();
  const kept = [
    join(home, ".config/agentflow/settings.json"),
    join(home, ".codex/sessions/s.jsonl"),
    join(home, "Library/LaunchAgents/com.other.plist"),
  ];
  for (const p of kept) {
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, "keep");
  }
  await service("install", env);
  await service("uninstall", env);
  assert.equal(await exists(file), false);
  for (const p of kept) assert.equal(await readFile(p, "utf8"), "keep");
  assert.match(await service("uninstall", env), /removed/);
});
test("a failed stop is reported, not called a success", async () => {
  const { env } = await fake();
  await service("install", env);
  const stuck: ServiceEnv = {
    ...env,
    launchctl: async (...args) => {
      if (args[0] === "bootout") throw Error("Operation not permitted");
      return env.launchctl(...args);
    },
  };
  await assert.rejects(() => service("stop", stuck), /not permitted/);
  await assert.rejects(() => service("uninstall", stuck), /not permitted/);
});
test("unknown actions are refused", async () => {
  const { env, changes } = await fake();
  await assert.rejects(() => service("instal", env), /install\|start/);
  assert.deepEqual(changes(), []);
});
test("status tells not installed, stopped, running and crash-looping apart", async () => {
  const none = await fake();
  assert.match(await service("status", none.env), /not installed/);
  await service("install", none.env);
  assert.match(await service("status", none.env), /Running \(pid 42\)/);
  await service("stop", none.env);
  assert.match(await service("status", none.env), /stopped.*service start/s);
  const crashing = await fake({
    loaded: true,
    print: "\tstate = spawn scheduled\n\truns = 7\n\tlast exit code = 1\n",
  });
  const said = await service("status", crashing.env);
  assert.match(said, /keeps exiting.*code 1/s);
  assert.match(said, /error\.log/);
});

const healthy: StatusFacts = {
  reachable: true,
  agents: { codex: true, claude: true },
  stt: { provider: "deepgram", configured: true },
  tts: { provider: "openai", configured: true },
};
test("status names each thing that would stop a conversation, and nothing when all is well", () => {
  assert.deepEqual(explainStatus(healthy), []);
  const say = (x: Partial<StatusFacts>) =>
    explainStatus({ ...healthy, ...x }).join("\n");
  assert.match(
    say({ agents: { codex: true, claude: false } }),
    /claude.*\.local\/bin/,
  );
  assert.match(
    say({ agents: { codex: false, claude: false } }),
    /codex[^]*claude/,
  );
  assert.match(
    say({ stt: { provider: "elevenlabs", configured: false } }),
    /Listening.*elevenlabs.*key/,
  );
  assert.match(
    say({ tts: { provider: "openai", configured: false } }),
    /Speaking.*openai.*key/,
  );
  for (const [state, text] of [
    ["offline", /9Router.*offline/],
    ["unauthorized", /9Router.*key/],
    ["empty", /9Router.*no models/],
  ] as const)
    assert.match(
      say({
        tts: { provider: "9router", configured: false, router: state },
      }),
      text,
    );
  // A router needs no key, and one that can't list models may still work.
  for (const router of ["found", "unsupported"] as const)
    assert.equal(
      say({ stt: { provider: "9router", configured: false, router } }),
      "",
    );
  // Without the service, only what the CLI can see for itself is claimed.
  assert.match(
    say({ reachable: false, stt: undefined, tts: undefined }),
    /not answering/,
  );
});
test("an agent counts as installed only if its file can be run", async () => {
  const dir = await mkdtemp(join(tmpdir(), "af-bin-"));
  const codex = join(dir, "codex");
  await writeFile(codex, "#!/bin/sh\n", { mode: 0o755 });
  const claude = join(dir, "claude");
  assert.deepEqual(await installedAgents({ codex, claude }), {
    codex: true,
    claude: false,
  });
  await writeFile(claude, "not executable", { mode: 0o644 });
  assert.equal((await installedAgents({ codex, claude })).claude, false);
});
test("logs stay bounded: a large one keeps its last part in .old and the live file is emptied in place", async () => {
  const dir = await mkdtemp(join(tmpdir(), "af-logs-"));
  const log = join(dir, "service.log");
  await writeFile(log, "a".repeat(50) + "b".repeat(100));
  await writeFile(join(dir, "error.log"), "small");
  const { ino } = await stat(log);
  await trimLogs(dir, 100);
  assert.equal(await readFile(log + ".old", "utf8"), "b".repeat(100));
  assert.equal(await readFile(log, "utf8"), "");
  // launchd keeps the file open, so it must stay the same file.
  assert.equal((await stat(log)).ino, ino);
  assert.equal(await readFile(join(dir, "error.log"), "utf8"), "small");
  assert.equal(await exists(join(dir, "error.log.old")), false);
  await trimLogs(join(dir, "missing"), 100);
});

test("the service starts from a path with spaces and a bare environment, on loopback, once", async (t) => {
  const project = join(await mkdtemp(join(tmpdir(), "af-min-")), "Agent flow");
  await mkdir(project);
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  await cp(join(root, "dist"), join(project, "dist"), { recursive: true });
  await cp(join(root, "package.json"), join(project, "package.json"));
  await symlink(join(root, "node_modules"), join(project, "node_modules"));
  const probe = createServer().listen(0, "127.0.0.1");
  await new Promise((r) => probe.once("listening", r));
  const port = (probe.address() as AddressInfo).port;
  await new Promise((r) => probe.close(r));
  const children: ChildProcess[] = [];
  t.after(() => children.forEach((c) => c.kill("SIGKILL")));
  const start = () => {
    const c = spawn(process.execPath, [join(project, "dist/src/server.js")], {
      cwd: "/",
      env: {
        HOME: project,
        PATH: "/usr/bin:/bin",
        AGENTFLOW_HOME: join(project, "state"),
        AGENTFLOW_PORT: String(port),
      },
    });
    children.push(c);
    return new Promise<{ out: string; code: number | null }>((done) => {
      let out = "";
      const add = (x: Buffer) => {
        out += x;
        if (out.includes("listening at")) done({ out, code: null });
      };
      c.stdout!.on("data", add);
      c.stderr!.on("data", add);
      c.on("exit", (code) => done({ out, code }));
    });
  };
  const first = await start();
  assert.ok(first.out.includes(`http://127.0.0.1:${port}`), first.out);
  assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 200);
  const second = await start();
  assert.equal(second.code, 1);
  assert.match(second.out, /already in use/);
  assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 200);
});
