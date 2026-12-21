# qa-coordinator

Multi-model QA coordinator plugin and zero-dependency local stdio MCP server for Claude Code.

Built to sit on top of [`qa-skills`](../../README.md), the other plugin in the `qa-claude-skills` marketplace, for Playwright API and E2E workflows. Install both and ask for the work: a `qa-skills:*` skill writes, a model of another vendor reviews through this server when your project allows one, and the project's own checks decide. Nothing about the project's documentation stops a run; the coordinator asks one question once, which vendors may read the project's code, before the first review.

## Features (v0.3.0)

- **Starts on the request:** `project_doctor` finds the test folder, the gate commands (a `Gate commands` or `Checks` section, or the lint, typecheck and test scripts of `package.json`) and who can review. Only a configuration that cannot be read stops a run.
- **Connect a model by pasting a key:** say "I have an API key" and `connect_model` opens a page on your computer. The key goes to a file only you can read, never through the chat, the provider is asked whether it accepts it, and the profile works at once with no restart. Any OpenAI-compatible provider can be added the same way.
- **CLI subscriptions:** reuse existing logins of the official CLIs (`codex`, `agy`, `gemini`, `claude`, `opencode`) in read-only or plan mode. No API keys or OAuth shims needed.
- **OpenAI-compatible, Gemini and Anthropic APIs:** DeepSeek, Z.AI / GLM, OpenRouter, xAI, OpenAI, Google AI Studio, Anthropic, and keyless local Ollama. Base URLs and env vars are in [SETUP.md](./SETUP.md).
- **Per-profile fallback chains:** e.g. `gpt` tries the `codex` CLI first and falls back to `OPENAI_API_KEY`; `gemini` tries `agy`, then the `gemini` CLI, then `GEMINI_API_KEY`.
- **Model policy per project:** `allowed_families` in the project file decides which model families may receive project code; the server refuses the others, and refuses every `ask_*` call while the project has not answered. `["*"]` allows any model you connect.
- **QA routing and governance built in:**
  - Completion lines (`<LANE>-READY`, `CHECK-READY`, `REVIEW-READY`, `BIAS-READY`, `DIAGNOSIS-READY`)
  - `frequency × severity` scoring (blocking threshold **15**)
  - Two independent reviewers on different model families for money, auth, permissions, privacy and the project's own `sensitive_terms`, returned as `reviewers` from `route_qa_task`
  - Deterministic gate: the project's own lint, typecheck and test commands, the new tests green three runs in a row, each new test shown to fail once
- **Zero external dependencies:** pure Node.js ESM using built-in `node:http`, `node:child_process`, and `node:test`.

## MCP Tools

| Tool | Purpose |
|---|---|
| `project_doctor` | Read-only look at the project. Returns the test folder and how it was found (`test_dir_source`, `test_dir_candidates`, `frameworks`), `gate_commands` (where the project's checks are), `review` (who can check the work, with the consent question when the project has not named the vendors that may read its code), `connections` (per profile: connected or not, allowed or not, and the step that connects it), the `instruction_files` it read, `run_dir`, and `ok`, `missing_required`, `missing_recommended` with a `fix` for each check. `ok` is false only when the configuration cannot be read |
| `connect_model` | Connects a model by API key through a page on this computer; the key never passes through the chat. Asks the provider whether it accepts the key, stores it in `~/.config/qa-coordinator/keys.json` (mode 600), and adds a new OpenAI-compatible provider to `models.json` when asked. `forget: true` removes a stored key |
| `coordinator_status` | Safely probes local CLI binaries, auth status, Ollama model availability, and whether each API key is present and where it comes from (`key_source`: `env` or `store`); never prints secrets. Reports each profile's model family (`null` when unknown), an `auth_note` when a login probe timed out, and the call counters against `max_calls_per_run` and `max_calls_per_process` |
| `route_qa_task` | Recommends a ready author, family-independent reviewers, and a bias reader from currently ready profiles. Lists ready profiles of unknown family under `skipped`, and explains a bias reader that shares a reviewer's family, or a missing one, in `bias_reader_note` |
| `ask_model` | Report-only call to any configured profile (`gpt`, `gemini`, `deepseek`, `glm`, `claude`, `opencode`, `ollama`, etc.) |
| `ask_gpt` | Backwards-compatible alias for `ask_model(profile: "gpt")` |
| `ask_gemini` | Backwards-compatible alias for `ask_model(profile: "gemini")` |

## What the project can provide

### Project root

The server's project root is `QA_COORDINATOR_PROJECT_DIR` when it is set, otherwise the directory the MCP server process started in. It never comes from a tool argument. A `cwd` passed to `ask_*` must resolve inside the project root or the run directory, otherwise the call fails before any model is called; without one, a CLI runs in the project root. Start Claude Code with the variable set when the tests live in another repository:

```bash
QA_COORDINATOR_PROJECT_DIR=/path/to/project claude
```

### Test folder

The test project can be the repository root or any folder in it. Name it with `test_dir` in `qa-coordinator.project.json`, or let the doctor find it. Without a `test_dir` it uses the root when the root holds a framework config, and otherwise looks up to three levels down, in this order:

1. a folder with a Playwright, Cypress or WebdriverIO config;
2. a folder whose `package.json`, `requirements.txt`, `pyproject.toml`, `Pipfile`, `pom.xml`, `build.gradle` or `Gemfile` names Playwright, Cypress, Selenium or WebdriverIO;
3. a folder called `qa`, `e2e`, `tests`, `test`, `autotests`, `automation`, `specs` or similar.

One candidate is used and reported as `test_dir_source: "detected"`. With several, the doctor reads the root, lists them in `test_dir_candidates`, and the coordinator asks you. `node_modules`, build output and dot folders are skipped. The `qa-skills` writers produce Playwright tests, so for a Cypress or Selenium folder the doctor says so in the `playwright-config` check.

### Checks

`project_doctor` looks for the instruction file (`AGENTS.md`, or `CLAUDE.md`, which may import `@AGENTS.md`) in `test_dir` or the project root, and for `qa-coordinator.project.json` in the project root. A section can sit in any of the instruction files; a heading inside an HTML comment does not count. Since v0.3.0 no missing item stops a run: every check below is **recommended**, and the coordinator works around what is absent. The only **required** state is a configuration that can be read (a project file or `models.json` that is broken fails `model-policy` and `ready-profile` as required).

| Check | Severity | Passes when |
|---|---|---|
| `instructions` | recommended | `AGENTS.md` or `CLAUDE.md` exists |
| `project-profile` | recommended | the instruction file has a `Project profile` heading |
| `gate-commands` | recommended | a `Gate commands` heading whose section holds at least one inline code span or a fenced block that is not empty. A `Checks`, `Quality checks`, `Quality gates`, `Verification` or `Self-check` heading with commands counts too. Without one, `gate_commands` falls back to the `lint`, `typecheck`, `test` and `e2e:list` scripts of the test folder's `package.json`, with the package manager its lockfile names |
| `model-policy` | recommended | `allowed_families` is a non-empty array in the project file. Until it is, work that stays in your session runs and every `ask_*` call is refused. The doctor never proposes a list: a connected model is not an allowed one, so the coordinator asks you once |
| `ready-profile` | recommended | at least one profile is ready after the allowlist |
| `test-conventions` | recommended | a `Test conventions` heading |
| `skills-table` | recommended | a `Skills` heading |
| `boundaries` | recommended | a `Boundaries` heading |
| `sensitive-terms` | recommended | `sensitive_terms` is present in the project file (an empty array counts) |
| `playwright-config` | recommended | `playwright.config.{ts,mts,js,mjs,cjs}` in `test_dir` |
| `env-example` | recommended | `.env.example` in `test_dir` |
| `api-spec` | recommended | the instruction text mentions OpenAPI or Swagger |
| `qa-skills` | recommended | the `qa-skills` plugin is installed |
| `dual-review` | recommended | at least three distinct ready model families, so that two reviewer families remain whatever the author's family is. With two, sensitive work gets one independent reviewer |

Without an instruction file, the quickest fix is the `qa-skills:pw-project-bootstrap` skill, which interviews you and writes the test project and its `AGENTS.md`.

### Example `qa-coordinator.project.json`

```json
{
  "allowed_families": ["openai", "google"],
  "sensitive_terms": ["voucher", "loyalty points"],
  "test_dir": "qa",
  "profiles": {
    "ollama": { "enabled": false }
  }
}
```

- `allowed_families`: the model families that may receive project code, or `["*"]` for any model you connect (`openai`, `anthropic`, `google`, `deepseek`, `zhipu`, `xai`, `meta`, `alibaba`, `mistral`, `local`, ...). Other profiles are reported not ready and refused, and under a list of names so is a profile whose family is unknown (`["*"]` covers it, but routing still never picks it as a reviewer). `[]` means no other vendor may read the code. A gateway (`agy`, `opencode`, OpenRouter) takes the family of the model it runs, and its operator (`google` for `agy`, `openrouter` for OpenRouter) must be listed too. The same holds for a provider you add yourself when its model belongs to another vendor: a host `acme` that serves `gpt-4o` needs both `openai` and `acme` in the list. `local` covers only a model served on this machine (`localhost`, `127.0.0.1`, `::1`).
- `sensitive_terms`: product words that make work sensitive, on top of the built-in generic money, auth and privacy words. Sensitive work gets two reviewers.
- `test_dir`: the test project's folder, relative to the project root, when it is a subfolder.
- `profiles`: enable or disable profiles and pick model IDs. A model ID changes the family only on a gateway. The file cannot set commands, args, auth probes, base URLs, or key env names.

The file must sit inside the project root: a symlink to a file outside is refused, and every tool reports that error until it is fixed.

### Example instruction-file headings

```markdown
# Tests

## Project profile
What is tested, the stack, where the tests live, the test environments, the OpenAPI description.

## Gate commands
- Typecheck: `npm run typecheck`
- Lint: `npm run lint`
- Tests: `npx playwright test`

## Test conventions
Folder layout, page objects and fixtures, tags, naming.

## Skills
| Job | Skill |
|---|---|
| API tests | `qa-skills:api-contract-writer` |
| Browser tests | `qa-skills:e2e-writer` |

## Boundaries
- Never run against production.
- Do not call endpoints that delete accounts.
- Leave tests tagged `@manual` alone.
```

Write your project's own commands under `Gate commands`, exactly as they are run. Without the section the coordinator uses the scripts of `package.json` and says so; it never invents a command.

## Connect a model

In Claude Code, say what you have: "I have a DeepSeek API key", "add my OpenAI key", "connect Mistral, the base URL is ... and the model is ...". The coordinator calls `connect_model`, a page opens in your browser, you paste the key and press Save. The page is served from `127.0.0.1` for one use and expires after five minutes.

From a terminal the same thing is one command:

```bash
node plugins/qa-coordinator/skills/qa-coordinator/scripts/connect.mjs deepseek          # opens the page
pbpaste | node plugins/qa-coordinator/skills/qa-coordinator/scripts/connect.mjs deepseek --stdin
node plugins/qa-coordinator/skills/qa-coordinator/scripts/connect.mjs --list            # where each key comes from, never the key
node plugins/qa-coordinator/skills/qa-coordinator/scripts/connect.mjs --forget deepseek
```

Keys are kept in `~/.config/qa-coordinator/keys.json`, readable by your user only (mode 600), in plain text like `~/.aws/credentials`. A key set in the environment wins over a stored one. A store that other users can read, or that is a symlink, is ignored with the reason, and a key is not written through a linked folder.

Before a key is stored the provider is asked whether it accepts it, with a request that carries no project data and follows no redirect. A rejected key is not stored. `key_check` on a backend in `models.json` turns that check off (`false`) or points it at another path (`"/key"`, as for OpenRouter, whose model list answers without a key).

Limits to know: on Windows the store relies on the permissions of your user profile, because file modes are not checked there. The page's one-time address is passed to the system's `open` command, so on a computer shared with other signed-in users prefer `connect.mjs <provider> --stdin` or an environment variable. A `*_BASE_URL` variable you set moves the key check and the calls of that provider to that host; the page shows the host next to the provider's name.

## Quick Start

See [SETUP.md](./SETUP.md) for full installation, CLI login commands, and `models.json` customization.

```bash
# Install both plugins from the qa-claude-skills marketplace
claude plugin marketplace add Igorsolop0/qa-claude-skills
claude plugin install qa-skills@qa-claude-skills
claude plugin install qa-coordinator@qa-claude-skills
```

From the root of a clone of the repository:

```bash
# Run automated test suite
node --test plugins/qa-coordinator/test/*.test.mjs

# Check which local CLIs and API providers are ready
node plugins/qa-coordinator/skills/qa-coordinator/scripts/ask-model.mjs --check
```

## License

MIT. See [LICENSE](../../LICENSE).
