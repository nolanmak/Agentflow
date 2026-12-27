import { homedir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  access,
  constants,
  mkdir,
  open,
  readFile,
  stat,
  truncate,
  unlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import type { AgentKind, Provider, RouterModels } from "../public/contracts.js";
import { agentBinaries, exec } from "./store.js";
const label = "com.agentflow.local";
const port = 4317;
const xml = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
/** The service's whole PATH: launchd runs no shell startup files. */
function servicePath(node: string, home = homedir()) {
  return `${dirname(node)}:${home}/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`;
}
export function plist(node: string, entry: string, logDir: string) {
  return `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>Label</key><string>${label}</string><key>ProgramArguments</key><array><string>${xml(node)}</string><string>${xml(entry)}</string></array><key>WorkingDirectory</key><string>${xml(resolve(dirname(entry), ".."))}</string><key>EnvironmentVariables</key><dict><key>PATH</key><string>${xml(servicePath(node))}</string><key>AGENTFLOW_LOG_DIR</key><string>${xml(logDir)}</string></dict><key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>10</integer><key>StandardOutPath</key><string>${xml(logDir + "/service.log")}</string><key>StandardErrorPath</key><string>${xml(logDir + "/error.log")}</string></dict></plist>`;
}
/** Everything the service commands touch outside this file, so tests never reach launchd. */
export interface ServiceEnv {
  home: string;
  uid: number;
  node: string;
  entry: string;
  /** Runs launchctl and returns its output; rejects when it fails. */
  launchctl(...args: string[]): Promise<string>;
  portFree(): Promise<boolean>;
}
export function macServiceEnv(): ServiceEnv {
  return {
    home: homedir(),
    uid: process.getuid!(),
    node: process.execPath,
    entry: join(dirname(fileURLToPath(import.meta.url)), "server.js"),
    launchctl: async (...args) =>
      (await exec("/bin/launchctl", args)).stdout.toString(),
    portFree: () =>
      new Promise((done) => {
        const probe = createServer();
        probe.once("error", () => done(false));
        probe.listen(port, "127.0.0.1", () => probe.close(() => done(true)));
      }),
  };
}
const actions = [
  "install",
  "start",
  "status",
  "restart",
  "stop",
  "uninstall",
] as const;
export async function service(
  action: string,
  env: ServiceEnv = macServiceEnv(),
): Promise<string> {
  const domain = "gui/" + env.uid,
    job = `${domain}/${label}`,
    file = join(env.home, "Library/LaunchAgents", label + ".plist"),
    logs = join(env.home, "Library/Logs/Agentflow");
  if (!actions.some((a) => a === action))
    throw Error("Use agentflow service " + actions.join("|"));
  const installed = await readFile(file, "utf8").catch(() => undefined);
  const info = await env.launchctl("print", job).catch(() => undefined);
  const loaded = info !== undefined;
  const bootstrap = async () => {
    // Without this, launchd would start a service that exits every 10 seconds.
    if (!(await env.portFree()))
      throw Error(
        `Port ${port} is already in use by another program, so Agentflow was not started. Find it with: lsof -nP -iTCP:${port} -sTCP:LISTEN`,
      );
    await env.launchctl("bootstrap", domain, file);
  };
  if (action === "install") {
    const wanted = plist(env.node, env.entry, logs);
    if (loaded && installed === wanted)
      return "Agentflow is already installed and running.";
    await mkdir(dirname(file), { recursive: true });
    await mkdir(logs, { recursive: true, mode: 0o700 });
    await writeFile(file, wanted, { mode: 0o600 });
    // Restarting would end the native sessions this service owns, so that stays a separate choice.
    if (loaded)
      return "Agentflow's login entry was updated. The running service keeps its old configuration until you run agentflow service stop, then agentflow service start. Stopping ends the native sessions it owns.";
    await bootstrap();
    return `Agentflow starts automatically at macOS login. http://127.0.0.1:${port}`;
  }
  if (action === "start") {
    if (installed === undefined)
      throw Error("Agentflow is not installed. Run agentflow service install.");
    if (loaded) return "Agentflow is already running.";
    await bootstrap();
    return `Agentflow started. http://127.0.0.1:${port}`;
  }
  if (action === "restart") {
    if (!loaded)
      throw Error(
        `Agentflow is not running. Run agentflow service ${installed === undefined ? "install" : "start"}.`,
      );
    await env.launchctl("kickstart", "-k", job);
    return "Agentflow restarted.";
  }
  if (action === "stop") {
    if (!loaded) return "Agentflow is not running.";
    await env.launchctl("bootout", job);
    return "Agentflow service stopped until the next login. Use agentflow service start to start it now.";
  }
  if (action === "uninstall") {
    if (loaded) await env.launchctl("bootout", job);
    if (installed !== undefined) await unlink(file);
    return "Agentflow login service removed. Sessions, settings and keys preserved.";
  }
  if (!loaded)
    return installed === undefined
      ? "Agentflow's login service is not installed. Run agentflow service install."
      : "Agentflow is installed but stopped. Run agentflow service start.";
  const field = (name: string) =>
    new RegExp(`^\\s*${name} = (.+)$`, "m").exec(info)?.[1].trim();
  const exit = Number(field("last exit code")?.match(/^-?\d+/)?.[0] ?? 0);
  if (field("state") === "running")
    return (
      `Running (pid ${field("pid") ?? "unknown"}).` +
      (exit ? ` It restarted after exiting with code ${exit}.` : "")
    );
  return exit
    ? `Agentflow keeps exiting (last exit code ${exit}); macOS retries every 10 seconds. See ${join(logs, "error.log")}`
    : `Agentflow is loaded but not running (${field("state") ?? "unknown state"}).`;
}

export interface StatusFacts {
  /** The local service answered. */
  reachable: boolean;
  agents: { codex: boolean; claude: boolean };
  stt?: StatusSpeech;
  tts?: StatusSpeech;
}
export interface StatusSpeech {
  provider: Provider;
  configured: boolean;
  router?: RouterModels["state"];
}
/** One line for each thing that would stop a conversation. Names settings, never their values. */
export function explainStatus(facts: StatusFacts): string[] {
  const lines: string[] = [];
  if (!facts.reachable)
    lines.push("The dashboard is not answering, so speech was not checked.");
  for (const agent of ["codex", "claude"] as const)
    if (!facts.agents[agent])
      lines.push(
        `${agent} was not found at ~/.local/bin/${agent}. If you use it, link it there: ln -s "$(command -v ${agent})" ~/.local/bin/${agent}`,
      );
  for (const [name, side] of [
    ["Listening", facts.stt],
    ["Speaking", facts.tts],
  ] as const) {
    if (!side) continue;
    if (side.provider !== "9router") {
      if (!side.configured)
        lines.push(
          `${name}: ${side.provider} has no API key. Add one in Speech & settings.`,
        );
      continue;
    }
    const problem = {
      offline: "is offline",
      unauthorized: "refused the key",
      empty: "lists no models",
      error: "returned an error",
      found: "",
      unsupported: "",
    }[side.router ?? "found"];
    if (problem) lines.push(`${name}: 9Router ${problem}.`);
  }
  return lines;
}
/** Whether each agent CLI is where Agentflow runs it from. */
export async function installedAgents(
  paths: Record<AgentKind, string> = agentBinaries,
): Promise<StatusFacts["agents"]> {
  const runs = (path: string) =>
    access(path, constants.X_OK).then(
      () => true,
      () => false,
    );
  return { codex: await runs(paths.codex), claude: await runs(paths.claude) };
}
/**
 * launchd appends to these files forever and keeps them open, so a large one is copied and emptied in
 * place. One previous part is kept: at most 2 × max per log.
 */
export async function trimLogs(dir: string, max = 2 * 1024 * 1024) {
  for (const name of ["service.log", "error.log"]) {
    const file = join(dir, name);
    try {
      const { size } = await stat(file);
      if (size <= max) continue;
      const tail = Buffer.alloc(max);
      const handle = await open(file, "r");
      try {
        await handle.read(tail, 0, max, size - max);
      } finally {
        await handle.close();
      }
      await writeFile(file + ".old", tail, { mode: 0o600 });
      await truncate(file, 0);
    } catch {
      // Missing or unreadable: logging must never stop the service.
    }
  }
}
