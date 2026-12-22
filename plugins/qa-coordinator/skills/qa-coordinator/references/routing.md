# Model routing for QA lanes (v0.4.1)

`qa-coordinator` separates **who writes** from **who reviews** and **who reads for blind spots**.
The MCP server's `route_qa_task` picks ready profiles by model family, from what
`coordinator_status` finds on this machine at run time.

## Lanes

| Lane | Use it for | Skill |
|---|---|---|
| `shift-left` | a test plan, before or after implementation | `qa-coordinator:qa-shift-left` |
| `test-gen` | writing API or browser tests | `qa-coordinator:api-contract-writer` or `qa-coordinator:e2e-writer` |
| `api-contract-review` | reviewing API contract tests | `qa-coordinator:api-contract-reviewer` |
| `e2e-review` | reviewing browser tests | `qa-coordinator:pw-test-review` |
| `failure-triage` | a red run | `qa-coordinator:pw-failure-triage` |
| `bias-audit` | a blind read only | none |

`route_qa_task` also accepts the older lane names `test-plan`, `api-tests`, `e2e-tests`,
`test-review`, `bias-check` and `red-run`. Its `skill` field names the skill without the
`qa-coordinator:` prefix.

The order in which the server tries candidates for author, reviewer and bias reader lives in the
server, and `route_qa_task` applies it at run time to the profiles that are ready. Read the
recommendation from its result (`recommended.author`, `recommended.reviewer`, `reviewers`,
`recommended.bias_reader`); do not copy a fixed order into a run plan.

## Rules

- **Independence:** never let the author's model review its own output. Pass `author_profile` to
  `route_qa_task`; when a `qa-coordinator:*` writer runs in the coordinator's session or subagent, that is
  the coordinator's own profile.
- **Family, not just profile name:** routing compares `family`, the vendor of the model that
  answers (`openai`, `anthropic`, `google`, `deepseek`, `zhipu`, `xai`, `meta`, `alibaba`,
  `mistral`, `local`, or a family set in `models.json`). Family names are lowercased and trimmed
  when the config loads.
  - A **fixed** backend (`codex`, `claude`, `gemini` CLI, most APIs) has the family its
    configuration gives it: `family`, else the preset's, else one derived from its `model` in
    `models.json`, else the profile's `family`, else the API host name. A model id from the
    environment, the project file or a call never changes it, and a call's `model` of another
    family is ignored there.
  - A **gateway** (`gateway: true`; built in: the `agy` and `opencode` CLIs and the `openrouter`
    API) can run models of several vendors, so its family follows the model it will run (config,
    `*_MODEL` env, project file or the call's `model`). With no model it is the preset's default
    (`agy`: `google`) or unknown; with a model id the server does not recognise it is unknown.
  - **Unknown family** (`family: null`): the profile cannot be shown to differ from the author, so it
    is never a reviewer or bias reader. `route_qa_task` lists ready ones under `skipped` with a
    `reason`: set `"family"` (or, for a gateway, a recognised model id, or `"gateway": false` plus
    `"family"`) in `models.json`.
  - **`local`** means the model is served from this machine: a base URL on `localhost`,
    `127.0.0.1` or `::1`. Open-weight models on any other endpoint map to their vendor (`llama` to
    `meta`, `qwen` to `alibaba`, `mistral` to `mistral`). A backend that declares `family: "local"`
    but sends elsewhere (for example `OLLAMA_BASE_URL` on another host) reports a configuration
    error and is not used.
- **`allowed_families`:** the project lists, in `qa-coordinator.project.json`, the model families
  that may receive its code. `"policy_mode": "unrestricted"` (or `allowed_families: ["*"]`) allows
  any connected model, including one connected later. A profile of any other family is reported `ready: false` with the
  reason `family "<x>" is not allowed by qa-coordinator.project.json`, `ask_*` refuses it, and
  routing never recommends it. A gateway's `operator` sees the code too (`agy`: `google`,
  `openrouter`: `openrouter`; `opencode` has none, it calls the providers directly), so a gateway is
  allowed only when its operator and its model family are both listed; otherwise the reason names
  `gateway operator "<x>"`. Independence in routing uses the model family only. Do not reach a
  refused family another way. A provider the user added whose model belongs to another vendor
  carries its own name as operator in the same way. `"*"` in the list allows every connected
  model, and `[]` allows none. Without the key the
  server refuses every `ask_*` call: `project_doctor` returns `review.state: "needs-consent"` with
  the one question to ask the user, and work that stays in the session goes on meanwhile.
- **Dual-reviewer rule:** work is sensitive when `description` contains one of the built-in generic
  money, auth or privacy words, or one of the project's `sensitive_terms` (whole words, case
  ignored). `sensitive: true` or `sensitive: false` overrides the match. For sensitive work
  `route_qa_task` returns `reviewers: [a, b]` from two known families that both differ from the
  author. If fewer than two such families are ready, it returns `dual_review_possible: false` and a
  `reason`. The `bias-audit` lane has no review step: `reviewers` is empty and
  `recommended.reviewer` is null.
- **Prompts carry everything:** a reviewer or reader reached through `ask_model` sees only the text
  of its prompt. Paste the requirement, the criteria, the candidate files with their paths, and the
  gate evidence. Split a candidate too large for one prompt by file group, one review file each.
- **Blind bias read:** the bias reader receives the requirement, the candidate and the gate
  evidence, never the author's reasoning or another reviewer's verdict. It is never of the
  author's family and never one of the reviewers. The router prefers a family that no reviewer
  has; when only a reviewer's family is left it still picks one and says so in
  `bias_reader_note`. When nothing is left, `recommended.bias_reader` is null and
  `bias_reader_note` gives the reason.
- **Report-only:** reviewers and bias readers return findings; they never edit files. CLI presets
  run in read-only, plan or sandbox mode.
- **Graceful skip:** if no bias reader is ready, write `Bias reader skipped: <reason>` in the run
  record, with `bias_reader_note` as the reason.
- **Call budget:** `max_calls_per_run` (default 20) counts `ask_*` calls per `run_id`. The caller
  picks `run_id`, so this budget is advisory; `max_calls_per_process` (default 100) caps every call
  the server process makes. A call takes its slot before it starts and gives it back if it fails.
  `coordinator_status` reports `calls_used` and `process_calls_used`.
- **Unready authors are omitted:** routing never returns an author candidate that is not ready.

## How each provider is reached

The server runs these; the skill never calls a model CLI itself.

### Subscription CLIs (no API keys)

| Profile / preset | CLI binary | Family | Auth probe | Headless invocation |
|---|---|---|---|---|
| `gpt` (`codex`) | `codex` | `openai` | `codex login status` | `codex exec --ephemeral --sandbox read-only --skip-git-repo-check -` (prompt via stdin) |
| `gemini` (`antigravity`) | `agy` | gateway, operator `google`; `google` without a model | `agy login --status` | prompt on stdin, `--mode plan --sandbox --disable-slash-commands --output-format text` |
| `gemini` (`gemini-cli`) | `gemini` | `google` | `gemini auth status` | prompt on stdin, `--approval-mode default` (headless plan mode can exit into YOLO, so it is not used) |
| `claude` (`claude`) | `claude` | `anthropic` | `claude auth status` | `claude -p --permission-mode plan --tools "" --strict-mcp-config --setting-sources user --disable-slash-commands --output-format text` (prompt on stdin, without `--bare`, so the project's MCP servers, hooks, settings and commands stay out) |
| `opencode` (`opencode`) | `opencode` | gateway, no operator; unknown without a model | `opencode auth list --format json` | `opencode run --archived --agent plan` (prompt on stdin; images via `--file`) |

The system text of a call goes into the stdin prompt for every preset, never on the command line.
A CLI runs in the project root unless the call passes a `cwd`.

Auth probes run at the same time for every backend and take at most 2.5 s each. A probe that does
not answer in time leaves the backend ready with `auth_checked: false` and an `auth_note`; a probe
that cannot start makes it not ready, with the error code in `reason`. `coordinator_status` always
probes again; `route_qa_task`, `project_doctor` and `ask_*` reuse a result for up to 30 seconds.
`ask_*` skips a CLI whose probe says it is signed out, so the fallback chain moves on instead of
waiting for an interactive login.

A CLI backend attaches images only when it has both `supportsImages` and an `imageFlag`; any
other CLI backend fails that call so the fallback chain can reach an image-capable API.

### OpenAI-compatible and Gemini APIs

| Profile | Base URL | Env var | Default model | Family |
|---|---|---|---|---|
| `deepseek` | `https://api.deepseek.com` | `DEEPSEEK_API_KEY` | `deepseek-flash` | `deepseek` |
| `glm` | `https://api.z.ai/api/paas/v4` | `ZAI_API_KEY` | `glm-5.4` | `zhipu` |
| `gpt` fallback | `https://api.openai.com/v1` | `OPENAI_API_KEY` | `gpt-6.2-sol` | `openai` |
| `gemini` fallback | `https://generativelanguage.googleapis.com/v1beta` | `GEMINI_API_KEY` | `gemini-3.5-pro` | `google` |
| `openrouter` | `https://openrouter.ai/api/v1` | `OPENROUTER_API_KEY` | user-specified | gateway, operator `openrouter`; derived from the model |
| `xai` | `https://api.x.ai/v1` | `XAI_API_KEY` | `grok-4.7` | `xai` |
| `ollama` | `http://127.0.0.1:11434/v1` | none (`requiresKey: false`) | `qwen2.5-coder:14b` | `local` (only on a loopback base URL) |

Ollama is ready only when `GET /api/tags` succeeds and the configured model is pulled.

## Review output contract

Every review file, on any model:
1. Verdict: can be accepted / cannot be accepted, with every blocking finding (or "no blocking finding").
2. Scope actually covered: files, file group when the candidate was split, commit, checks run.
3. What was left unchecked.
4. Findings, each with frequency (1 to 10), severity (1 to 10), product, evidence (`file:line`), suggested fix.
5. Later: findings below the threshold (15).
6. Last line: `REVIEW-READY <lane> <verdict>`.

Bias reader file: blind spots found, each linked to a requirement or risk; assumptions stated as facts;
last line `BIAS-READY <lane> <verdict>`.
