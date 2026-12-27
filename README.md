# Agentflow

[![Checks](https://github.com/nolanmak/Agentflow/actions/workflows/ci.yml/badge.svg)](https://github.com/nolanmak/Agentflow/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**A voice interface for your coding agents. Built at Ship Systems, shared as open source.**

Speak to native Codex and Claude Code sessions on your Mac. The local service provides speech input/output, a session dashboard, and terminal/MCP speech tools.

[Dashboard](http://127.0.0.1:4317) · [Repository](https://github.com/nolanmak/Agentflow) · [Issues](https://github.com/nolanmak/Agentflow/issues) · [Validation and limitations](docs/VALIDATION.md)

## Status

An open-source developer preview for macOS, installed from source. Deepgram speech
and native Codex continuity have live validation; other provider and session limits
are described below. See [validation and known limitations](docs/VALIDATION.md)
before relying on an unverified workflow. No packaged release is available yet.

## Run

Requires macOS, Git, Node 22.18 or newer, and an installed/authenticated native
`codex` or `claude` CLI for the agent you want to use. Tested locally with Node 26.5.1.
Bring your own speech-provider API key; speech usage and the native agent's account
requirements are separate. Provider charges apply.

```sh
git clone https://github.com/nolanmak/Agentflow.git
cd Agentflow
npm ci
npm run build
mkdir -p "$HOME/.local/bin"
ln -sf "$PWD/dist/src/cli.js" "$HOME/.local/bin/agentflow"
node dist/src/cli.js service install
node dist/src/cli.js open
```

Add `~/.local/bin` to your shell PATH to use `agentflow`. The install command enables login startup. The microphone remains off until explicitly started.

In the dashboard, open **Speech & settings**, add your provider key, select speech
input/output providers, and save your preferences. Deepgram is the currently
live-tested speech option. Start a managed session with one of the commands below;
approve native agent trust and permission prompts in its terminal. Keep this
checkout in place: the CLI symlink and login service reference its built files.

```sh
agentflow run codex             # native terminal shared with the dashboard
agentflow run claude
agentflow run codex --resume NATIVE_SESSION_UUID
agentflow speak --text "The tests passed."
agentflow speak --speed 2 --text "Say this twice as fast."
printf 'The tests passed.\n' | agentflow speak
agentflow service status
agentflow service start         # after a stop
agentflow service stop
agentflow service restart
agentflow service uninstall
```

`agentflow status` says whether the login service is installed, stopped, running or crash-looping, and names anything that would stop a conversation: a missing `codex` or `claude`, a selected speech provider with no key, or a 9Router that is offline, refuses the key or lists no models. The service runs the agent CLIs from `~/.local/bin`, so link them there if they live elsewhere. If port 4317 is taken, install and start say so and leave the other program alone. Logs are in `~/Library/Logs/Agentflow`; each is emptied when it passes 2 MB, keeping one previous part. Uninstall removes only the login entry.

`Ctrl+]` detaches an Agentflow terminal view and leaves its native process running. Service restart/stop terminates processes that service owns, so detach does not mean restarting the service is safe for an active turn.

## Same native conversation

Agentflow-managed sessions have one native CLI process with terminal and browser views. User transcripts go unchanged into that process; no separate inference model or voice persona is inserted. Native tools, settings, cwd, and approvals remain in the native CLI. Approve native permission/trust prompts in its terminal panel.

Already-running external **Codex** sessions accept voice through native `codex queue`; the existing terminal stays open. This was tested live. Raw screen mirroring is available for Agentflow-managed terminals; external sessions synchronize conversation history.

Already-running external **Claude** sessions do not yet have a verified equivalent user-input attachment. Claude's private peer inbox adds a peer envelope, so it is deliberately excluded from production voice input. It does not satisfy exact user-message parity. The existing process is never silently stopped or forked. Claude launched with `agentflow run claude` uses its actual native terminal input. Claude's local weekly usage limit prevented a successful model-response test.

The transcript preview shows the last 40 readable native messages with original timestamps. It is not fed back as a replacement for native context. Native compaction/context limits still apply.

### What each kind of session supports

| Session                                          | Voice and typed input                                                    | Live terminal in the dashboard | Spoken replies            | Checked live                     |
| ------------------------------------------------ | ------------------------------------------------------------------------ | ------------------------------ | ------------------------- | -------------------------------- |
| Codex, started with `agentflow run codex`        | yes                                                                      | yes                            | yes                       | yes                              |
| Claude Code, started with `agentflow run claude` | yes                                                                      | yes                            | yes                       | normal use, by the project owner |
| Codex, already running elsewhere                 | yes, through `codex queue`                                               | history only                   | yes                       | yes                              |
| Claude Code, already running elsewhere           | no; reopen it with `agentflow run claude --resume ID` after you close it | history only                   | replies you ask to replay | not applicable                   |

## Speech providers

With a Deepgram key configured, Speech & settings provides 41 named Aura-2 English voices, a Preview voice button, and playback-speed choices from 0.75× through 2×. Select a voice and speed, preview them without saving, then Save preferences. Helena is the default for new configurations; saved preferences are retained. For ElevenLabs, **Load my ElevenLabs voices** lists the voices your account can use, or enter a voice ID by hand.

Speech & settings selects STT and TTS independently: Deepgram, OpenAI, ElevenLabs, or 9Router. **Language** under Listening is optional: leave it empty for automatic detection or enter a code such as `en` or `pt-BR`. Keys are stored in macOS Keychain (`com.agentflow.speech`); the browser receives configured/not-configured status only. Keys may also be supplied through explicitly configured server environment variables. No keys belong in this repository.

Deepgram STT/TTS were tested live using the authorized local key. OpenAI, ElevenLabs, and 9Router pass mocked request/response tests; working live credentials/routes were not established. 9Router's inspected speech catalogs were empty. **Discover 9Router models** reports listening and speaking separately: found, not configured (empty), refused key, offline, or no list. A router model ID already names its voice (for example `openai/tts-1/alloy`), so the voice field is optional. The router URL must be HTTPS or loopback HTTP, so its key never crosses the network in the clear. Agentflow does not start its Docker container automatically.

Hands-free browser mode records an utterance, transcribes it, sends it to the native agent, plays the reply, then listens again. It is half-duplex; use Interrupt to stop speech. Physical microphone/echo acceptance remains outstanding.

- **Code is not read out.** A code block is announced once and stays in the transcript. Links, headings and tables are reduced to their words.
- **A failed transcription keeps your recording** in the page's memory. Fix the provider in settings if needed, then **Retry my recording** sends it once. Starting a new recording, changing session or reloading drops it.
- **Silence is not sent.** Hands-free turns the microphone off after 89 seconds in which it heard nothing.
- **Interrupt** stops audio at once, then says whether the agent's turn was canceled or did not confirm.
- **Disconnected** means the local service stopped answering. A turn already sent is picked up when it returns, never sent twice.

## Speak directly from an agent

The MCP server provides `speak`, `current_time`, and `session_history`. Register it with each native CLI using absolute executable/file paths:

```sh
codex mcp add agentflow -- /absolute/path/to/node /absolute/path/to/Agentflow/dist/src/cli.js mcp
claude mcp add --scope user agentflow -- /absolute/path/to/node /absolute/path/to/Agentflow/dist/src/cli.js mcp
```

[Official Codex MCP configuration](https://developers.openai.com/codex/mcp). Refresh tools using the native client's supported flow when adding tools to an already-running session; Agentflow never closes it automatically.

Ask: **“Use Agentflow to read your answer aloud at 2× speed.”** The `speak` tool plays through the Mac's audio device even with the dashboard closed. Its optional `speed` argument applies to that response only; use `2` for twice normal playback. No skill is required. Keep using your existing dictation for input. If the running agent has not loaded the MCP tool yet, ask it to run `agentflow speak --speed 2` using its shell tool. [Issue #17](https://github.com/nolanmak/Agentflow/issues/17) scopes this minimal CLI/tool path with objective tests; custom terminal microphone capture and automatic speech modes are deferred.

## Verification

```sh
npm test
npm run typecheck
npm run test:e2e               # starts isolated test server; mocked speech/agent API, plus accessibility checks
node dist/scripts/live-pipeline.js # opt-in paid Deepgram + disposable native Codex
npm run test:live             # opt-in real speech and native Codex queue checks
node dist/scripts/live-speech.js --provider openai # opt-in, paid: one provider round trip
```

The provider check prints `PASSED`, `FAILED` or `UNVERIFIED` with the models and voice it used. A missing key, model or voice is `UNVERIFIED` (exit 2), never a pass. ElevenLabs needs `--voice`; 9Router needs `--stt-model` and `--tts-model`.

`npx playwright install chromium` installs the browser test runtime. Live checks use synthetic prompts and disposable sessions, not personal conversations. See [the plan](docs/PLAN.md), [architecture](docs/ARCHITECTURE.md), [TDD policy](docs/TESTING.md), and [backlog](docs/ISSUES.md).

Handwritten application, browser, scripts, and tests are strict TypeScript. `npm run build` emits JavaScript and source maps under ignored `dist/`; Node runs those compiled files without TypeScript tooling. `npm run dev` builds and starts the service. CI uses Node 26.5.1 and runs typecheck, compiled unit/integration tests, and Playwright.

For existing installations, see [the compiled-entrypoint migration](docs/TYPESCRIPT.md). Agentflow is released under the [MIT License](LICENSE). The public-release privacy review and the owner-accepted historical identity metadata are documented in [PRIVACY.md](docs/PRIVACY.md).

## Troubleshooting

Start with `agentflow status`. It names most of what can be wrong.

| You see                                                  | Do this                                                                                                                                                    |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Port 4317 is already in use**                          | Another program, or a second Agentflow, has it. `lsof -nP -iTCP:4317 -sTCP:LISTEN` shows which. Agentflow never stops it for you.                          |
| **Disconnected** in the dashboard                        | The local service stopped answering. `agentflow service start`, or see `~/Library/Logs/Agentflow/error.log`. The page picks up a turn already sent.        |
| **Microphone access was denied**                         | Allow the microphone for `127.0.0.1` in the browser's site settings, and for the browser in System Settings → Privacy & Security → Microphone.             |
| **unauthorized**, **quota exceeded** or **rate limited** | The provider refused the request. Check the key or plan in Speech & settings, then **Retry my recording** or **Replay**. The agent turn is not sent again. |
| **invalid voice** or **invalid model**                   | Choose another in Speech & settings. For ElevenLabs, **Load my ElevenLabs voices** lists yours.                                                            |
| A selected 9Router is offline or lists no models         | Start or configure the router, or choose a direct provider. Direct providers never depend on it.                                                           |
| Nothing is heard                                         | Click **Test voice** once: browsers block audio until you interact with the page.                                                                          |
| The agent waits and nothing happens                      | It may be asking for permission. Open its live terminal and answer there.                                                                                  |

To stop Agentflow starting at login, run `agentflow service uninstall`. Your sessions, settings and keys stay. Delete keys in Speech & settings, and settings by removing `~/.config/agentflow`.

## Contributing and support

Bug reports, documentation improvements, and pull requests are welcome. Start with
[CONTRIBUTING.md](CONTRIBUTING.md) and the [issue tracker](https://github.com/nolanmak/Agentflow/issues).
Use synthetic sessions in reproductions and remove private data from logs and
screenshots. For sensitive reports, follow [SECURITY.md](SECURITY.md).

## License

Agentflow is licensed under the [MIT License](LICENSE).

## Fully local transcription

Select **Local Whisper** under Speech & settings → Listening. It runs speech recognition on your Mac with no API key or 9Router. Speaking still uses the independently selected TTS provider, and Codex/Claude retain their own model routing; local transcription does not make an agent conversation fully offline.

Install `ffmpeg`, Python 3, and the pinned `whisper-server` runtime described in [local runtime setup](docs/local-whisper-runtime.md). Then explicitly prepare and start the engine:

```sh
agentflow local-whisper setup
agentflow local-whisper start
agentflow local-whisper status
```

The default URL is `http://127.0.0.1:17864`. To use an existing engine, enter its loopback HTTP origin in **Local Whisper URL**. The model setting is a label for the server's loaded model; changing it does not load a different model. Models are never downloaded while recording or during login. `agentflow local-whisper stop` only stops the engine owned by Agentflow. The helper accepts `import-model PATH --sha256 HASH` for an explicitly trusted local model; use `--help` for options. Agentflow's helper state lives beneath `$AGENTFLOW_HOME/local-whisper` (default `~/.config/agentflow/local-whisper`).

Browser WebM/MP4/WAV recordings are converted in memory by ffmpeg to 16 kHz mono PCM WAV, with a 90-second duration limit, 20 MB input limit and 15-second conversion deadline. Set `AGENTFLOW_FFMPEG` to an absolute executable path if needed. No conversion files are retained. The local endpoint cannot contain remote hosts, credentials, paths, queries or redirects, and its transport bypasses global HTTP proxies. Silent/near-silent recordings do not reach Whisper. Very quiet speech may need a closer microphone.

Each recording captures its listening settings before microphone permission is requested. Canceling or changing sessions discards late transcription and cannot submit it to the agent. Canceling closes local transport and terminates conversion, but whisper-server may continue inference internally; this is not a claim that HTTP disconnect preempts GPU computation. Inference has a 60-second timeout; check `agentflow local-whisper status`, the server's loaded model and the configured URL after engine errors.

Tests and TDD evidence: [local transcription validation](docs/local-whisper-validation.md). Real microphone permission, audible playback and sleep/wake still require device acceptance.

### Local spoken replies

Use [Local Kokoro](docs/local-kokoro.md) for keyless, offline voice output, independently of local Whisper input. Explicit setup installs the verified model and CPU runtime; select Local Kokoro in Speaking settings. Native agent reasoning remains independently configured.
