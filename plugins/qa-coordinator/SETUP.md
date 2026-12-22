# Setup: qa-coordinator v0.4.3

## Prerequisites
- Node.js 20+ (tested on Node 22 and 24; zero external npm dependencies).
- Claude Code. The seven QA skills the writer steps use ship inside this plugin.
- At least one independent reviewer backend: either a **signed-in CLI subscription** (recommended, no API keys needed) or an **API key** / local Ollama.

## 1. Install the plugin in Claude Code

```bash
claude plugin marketplace add Igorsolop0/qa-claude-skills
claude plugin install qa-coordinator@qa-claude-skills
```

(From a local clone instead: `claude plugin marketplace add /path/to/qa-claude-skills`.) `claude plugin list` then shows `qa-coordinator@qa-claude-skills`. If `qa-skills@qa-claude-skills` is installed too, every skill shows twice; uninstall `qa-skills`.

The plugin MCP server inherits the parent environment. Do not put API keys in `.mcp.json`. Unset `${VAR}` placeholders are treated as missing.

## 2. Connect providers (Option A: existing subscriptions via CLI, no API keys)

`qa-coordinator` wraps official local CLI binaries in a read-only or plan mode and reuses your existing subscription login:

- **ChatGPT Plus / Pro (`gpt` profile):**
  ```bash
  codex login
  codex login status
  ```
- **Google / Antigravity (`gemini` profile):**
  ```bash
  agy login
  agy login --status
  ```
- **Claude Pro / Max (`claude` profile):**
  ```bash
  claude auth login
  claude auth status
  ```
- **OpenCode (`opencode` profile):**
  ```bash
  opencode auth login
  opencode auth list
  ```
- **Gemini CLI fallback:**
  ```bash
  gemini auth login
  gemini auth status
  ```

A CLI counts as ready when the binary is on `PATH` and its auth probe does not report it signed out. A probe that gives no answer within 2.5 seconds leaves the CLI ready with `auth_checked: false` and an `auth_note`; a probe that cannot start makes it not ready. `coordinator_status` probes every time, the other tools reuse a result for up to 30 seconds, and `ask_*` skips a CLI that reports it is signed out.

The `claude` profile runs with `--strict-mcp-config --setting-sources user --disable-slash-commands`, and `agy` with `--disable-slash-commands`, so the project's MCP servers, settings and slash commands do not reach the reviewer. The system prompt goes on stdin with the prompt, never in the argument list.

## 3. Connect providers (Option B: an API key)

Tell Claude Code which key you have ("I have a DeepSeek API key") and paste it on the page that opens, or run the same from a terminal:

```bash
node plugins/qa-coordinator/skills/qa-coordinator/scripts/connect.mjs deepseek
```

The key is checked with the provider and stored in `~/.config/qa-coordinator/keys.json` (mode 600). It works on the next call; nothing has to be restarted. Providers: `openai`, `anthropic`, `gemini`, `deepseek`, `glm`, `xai`, `openrouter`. Any other OpenAI-compatible provider:

```bash
node plugins/qa-coordinator/skills/qa-coordinator/scripts/connect.mjs --name mistral --base-url https://api.mistral.ai/v1 --model <model-id>
```

Add `--gateway` when the service hosts models of other vendors, so that a project has to allow the service as well as the model's vendor. `--family <vendor>` names the vendor when the model id does not show it. A provider whose model id belongs to another vendor (a host `acme` serving `gpt-4o`) is treated the same way without the flag: a project has to allow `acme` next to `openai`.

On Windows the store relies on the permissions of your user profile; file modes are not checked there.

Environment variables work too and win over a stored key. The server reads its environment when it starts, and an `export` in `~/.zshrc` reaches only programs started from a new interactive shell, so a key added this way needs Claude Code started again from such a shell:

```bash
export DEEPSEEK_API_KEY="..."      # https://api.deepseek.com (default: deepseek-flash)
export ZAI_API_KEY="..."           # https://api.z.ai/api/paas/v4 (default: glm-5.4)
export OPENAI_API_KEY="..."        # fallback for gpt profile
export GEMINI_API_KEY="..."        # fallback for gemini profile
export OPENROUTER_API_KEY="..."    # https://openrouter.ai/api/v1
export XAI_API_KEY="..."           # https://api.x.ai/v1
export QA_ANTHROPIC_API_KEY="..."  # fallback for claude profile (default: claude-opus-5-5)
```

The Anthropic backend reads `QA_ANTHROPIC_API_KEY` and `QA_ANTHROPIC_BASE_URL`, not `ANTHROPIC_API_KEY` and `ANTHROPIC_BASE_URL`: Claude Code users often point those at a proxy or at another vendor's Anthropic-compatible endpoint, and this backend's answers must come from Anthropic to count as that family.

For **local Ollama**, no key is required (`http://127.0.0.1:11434/v1`, override with `OLLAMA_BASE_URL` / `QA_OLLAMA_MODEL`). The profile is ready only when the server answers `GET /api/tags` and the configured model is pulled. Its family is `local` only while the base URL is on this machine (`localhost`, `127.0.0.1`, `::1`); an `OLLAMA_BASE_URL` on another host makes the backend report a configuration error, so set `"family"` to the model's vendor (`alibaba` for `qwen`, `meta` for `llama`) for a remote server.

## 4. Optional custom config

The MCP server loads a full provider config from exactly one of:
1. `QA_COORDINATOR_CONFIG` (env var)
2. `~/.config/qa-coordinator/models.json`
3. Built-in defaults

If `QA_COORDINATOR_CONFIG` names a file that does not exist, every tool fails with that path; the server does not fall back to the defaults. It does **not** load `./models.json` from the project directory or the plugin root. A project file with a custom `command`, `args`, `authProbe`, or `base_url` would otherwise be able to run commands or send API keys to another server.

To customize profiles, models, fallback chains, or to set `replace_defaults: true`:

```bash
mkdir -p ~/.config/qa-coordinator
cp plugins/qa-coordinator/models.example.json ~/.config/qa-coordinator/models.json
```

Disable a built-in profile with `"enabled": false` or `"backends": []`.

Routing and `allowed_families` work on model families. A backend that always runs one vendor's models gets `"family"` (presets and well-known model IDs supply it). A backend that can run several vendors' models gets `"gateway": true` and, when a company relays the traffic, `"operator"`; its family then follows the model ID. A backend whose family stays unknown is never picked as a reviewer: `route_qa_task` lists it under `skipped`. `limits.max_calls_per_run` (default 20) is advisory, because the caller picks the `run_id`; `limits.max_calls_per_process` (default 100) caps every model call of one server process.

## 5. Prepare the test project

Nothing here is needed to start: the coordinator finds the test folder and the gate commands itself and asks once which vendors may read the project's code. What a project can state to make runs better, with examples, is in [README.md § What the project can provide](./README.md#what-the-project-can-provide). In short:

- **Project root:** `QA_COORDINATOR_PROJECT_DIR` when set, otherwise the directory the MCP server process started in; never a tool argument. Set it when you start Claude Code outside the project, or when the tests live in another repository:
  ```bash
  QA_COORDINATOR_PROJECT_DIR=/path/to/project claude
  ```
- **Instruction file:** `AGENTS.md` (or `CLAUDE.md`) in the test folder or the project root, with the sections `Project profile`, `Gate commands`, `Test conventions`, `Skills` and `Boundaries` (all recommended). The `qa-coordinator:pw-project-bootstrap` skill writes it for a new test project.
- **`qa-coordinator.project.json`** in the project root (a symlink to a file outside it is refused): `allowed_families` (which model families may receive project code; the coordinator writes it from your answer, and `["*"]` means any model you connect), `sensitive_terms` (product words that trigger two reviewers), `test_dir` (the test project's subfolder), and profile enablement and model IDs. That file cannot set `command`, `args`, `authProbe`, `base_url`, or `api_key_env`.

`ask_*` tools write `output_path` only inside `QA_COORDINATOR_RUN_DIR` (default `~/.qa-coordinator-runs`). A `cwd` and image paths must resolve inside the project root or that run directory, and an existing output file or image with more than one hard link is refused. Without a `cwd`, a CLI runs in the project root.

Every `ask_*` call leaves one JSON record in the `calls` folder of that run directory: profile, model, timeout, duration, the full prompt, and the answer or the error. The files are readable only by you and are never deleted by the plugin; remove the folder when you no longer need them.

A call waits up to `limits.timeout_seconds` (default 300). A `timeout_ms` under 120000 is raised to 120000, or to your configured default when that is shorter.

## 6. Verify readiness & run tests

```bash
node plugins/qa-coordinator/skills/qa-coordinator/scripts/ask-model.mjs --check
node --test plugins/qa-coordinator/test/*.test.mjs
```

In Claude Code, call `project_doctor` to see what the coordinator found in the project, and `coordinator_status` to verify which CLI subscriptions and API providers are ready.
