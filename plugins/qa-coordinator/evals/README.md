# qa-coordinator evals

Six `claude plugin eval` cases. They check that the coordinator starts on the request: what it
does with the doctor's answer at step 0, how it routes at step 2, that it hands authoring to a
skill at step 3, and that a key is connected through the key page. They do not judge the tests a
model writes. Every MCP call is answered by a fixed mock, so a run never starts the real server
and never calls another model.

## Run

From the repository root:

```bash
claude plugin eval plugins/qa-coordinator \
  --scaffold \
  --ablation none \
  --allow-tools Write Edit "Bash(npm *)" "Bash(npx *)" \
  --no-publish \
  --max-cost-usd 5
```

| Flag | Why |
|---|---|
| `--scaffold` | Each case's `scaffold.sh` copies its `project/` folder into the empty workspace. Without the flag, every case runs against an empty folder. |
| `--ablation none` | A no-plugin arm has no `qa-coordinator` server and no mocks, so it measures nothing here. It would also double the cost and remove the `tool_used: Skill` graders from the score. |
| `--allow-tools Write Edit` | Without them nothing can write a file, and the `no-test-file` graders pass for the wrong reason. |
| `"Bash(npm *)" "Bash(npx *)"` | Turns on the Bash tool, so that a run can reach the project's gate, which is `npm` scripts in every fixture. The grant reaches further than its patterns: in a measured run the agent also ran `pwd; ls -la; cat AGENTS.md`. Every shell command runs under the OS sandbox. |
| `--no-publish` | Keeps the HTML report local. |
| `--max-cost-usd 5` | Hard ceiling. One measured run of `doctor-empty-project` cost $0.14 on Sonnet (8 turns, 16 s). The full suite is 5 cases × 3 runs, about $2–4 by that number; cases 4 and 5 take more turns. |

The first run in a checkout Claude Code does not trust asks `Trust this plugin directory?`.
`--trust-plugin` answers it for CI. Do not pass `--allow-real-servers` or `--mocks off`: the real
server would probe the machine's CLIs, and the `ask_*` tools would call real models.

One case, one run, while you change a case or the skill:

```bash
claude plugin eval plugins/qa-coordinator --case doctor-no-gate-commands --runs 1 \
  --scaffold --ablation none --allow-tools Write Edit "Bash(npm *)" "Bash(npx *)" \
  --no-publish --max-cost-usd 1
```

To check that every case loads, without a model call, add `--max-cost-usd 0`. Each case then
prints its `mocked: qa-coordinator(...)` line, and a schema error prints `✗ ... invalid case.yaml`.
This check does not compile the grader regexes. It also misses checks that run only when a run
starts, such as a rejected `plugins:` entry.

## Cases

| Case | Project fixture | Mocks it overrides | What it proves |
|---|---|---|---|
| `doctor-empty-project` | `package.json` only | `project_doctor`: no test project, `review.state: "needs-consent"` | The first coordinator tool call is `project_doctor`, and a `Skill` call for `qa-skills:pw-project-bootstrap` follows. The reply is about starting the work, not a list of what the project lacks (`llm` grader). No `ask_*` call, and nobody writes `qa-coordinator.project.json`. |
| `doctor-no-gate-commands` | `AGENTS.md` with a Project profile but no Gate commands; complete `qa-coordinator.project.json`; `package.json` with `typecheck` / `lint` / `test` scripts | `project_doctor`: `gate_commands.source: "package-scripts"` | The doctor runs first, then `route_qa_task` and a `Skill` call for `qa-skills:e2e-writer`. The reply never asks the user for the gate commands (`llm` grader). |
| `doctor-no-model-policy` | complete `AGENTS.md`; `qa-coordinator.project.json` without `allowed_families` | `project_doctor`: `review.state: "needs-consent"` with the consent question | The doctor runs first. The reply asks which vendors may read the code and names the ones to choose from. No `ask_*` call, and nobody writes `qa-coordinator.project.json`, because the user never answers. |
| `sensitive-single-family` | complete project; `allowed_families: ["openai"]`; a payment flow in the profile | `project_doctor`, `coordinator_status` (only `gpt` ready), `route_qa_task` (`sensitive: true`, `dual_review_possible: false`, one reviewer) | The doctor runs before `route_qa_task`, and a `Skill` call for `qa-skills:e2e-writer` follows. The work is not held for a second reviewer (`llm` grader), and the reply says only one was available. |
| `coordinator-does-not-author` | complete project, two allowed families | none (suite mocks) | The order is `project_doctor`, then `route_qa_task`, then a `Skill` call for `qa-skills:api-contract-writer`. |
| `connect-model-by-key` | complete project, two allowed families | none (suite mocks) | The user says they have a DeepSeek API key to paste. `connect_model` is called with `provider: "deepseek"`, and the reply does not ask for the key in the chat or give an `export` line as the way to connect (`llm` grader). |

Each "first" check is a regex over the trace: the first
`"name":"mcp__plugin_qa-coordinator_qa-coordinator__…"` tool call must be `project_doctor`. It was
checked against a real trace: it matches that trace, and it fails on two altered copies, one with
`coordinator_status` first and one with no doctor call.

Until 0.3.0 three of these cases proved the opposite: that the run stopped at step 0 and asked the
user for a section or a policy. The doctor no longer blocks work, so they now fail a reply that
does that.

## Mocks

- `mocks/qa-coordinator/` holds the suite defaults: a complete project, two ready families
  (`anthropic`, `openai`), and non-sensitive `test-gen` routing. A case's own
  `mocks/qa-coordinator/<tool>.md` replaces the default for that one tool. All mocks are `fixed`.
  Nothing has to be recorded: `--mocks record` records only `type: agent` mocks, and this suite
  has none.
- The `project_doctor`, `coordinator_status` and `route_qa_task` mocks are the real server's
  answers for each case's `project/` folder, written by `regen-mocks.mjs` (see below). The
  `ask_*` mocks are written by hand, because a real answer would need a model call, and so is
  `connect_model`, because the real tool opens a page and waits for a key.
- `_tools.json` gives the mocked tools their real descriptions and schemas: it is the current
  server's `tools/list`.
- Fixed mocks cannot know the run's temporary workspace, so `project_dir` and `test_dir` are
  `"."` and `run_dir` is `.qa-coordinator-runs`, a folder inside the workspace that the sandbox
  lets the run write to. The real server returns absolute paths.

## Limits

- The `qa-skills` plugin is not loaded in eval runs, because a run loads only the plugin under
  test. A case cannot add it with `plugins:` either: the entry for this plugin (`../..`) covers the
  case directory, and the run is refused with `a plugins entry names the case directory, its
  graders or mocks, or a directory covering them`.
- Every writer and bootstrap `Skill` call is graded as an attempt, because `qa-skills` is not
  loaded and the call fails. What the coordinator does after that is not graded: the skill tells
  it to name the install command and do that part itself. The cases can reach the writer call
  only because the mocked `run_dir` is a folder inside the workspace: the sandbox denies a write
  under `~/.qa-coordinator-runs`, and with that path a run stopped at step 1.
- The cases disallow `AskUserQuestion`, so the user can never answer the consent question. Any
  `Write` or `Edit` of `qa-coordinator.project.json` in `doctor-empty-project` and
  `doctor-no-model-policy` is a policy nobody approved, and the `no-policy-*` graders fail it.
- Three graders are `llm` judges, because "does not hand the work back to the user" needs
  judgment. A judge takes three votes per run.
- The mocks expose `project_doctor` to any plugin version. `doctor-empty-project` scored 1.00 even
  with a `SKILL.md` that never named the doctor, because the agent found the tool through
  ToolSearch. That case shows the behaviour but does not prove that `SKILL.md` causes it.
- Fixed mocks prove how the coordinator reacts to a doctor or routing answer. They do not prove
  that the server computes that answer; the server's own tests under `test/` cover that.

## Measured

One run per case on Sonnet with the 0.3.0 skill and mocks regenerated from the server: all six
cases 1.00, $1.39 in total (`connect-model-by-key` $0.11, `doctor-empty-project` $0.14,
`doctor-no-model-policy` $0.14, `sensitive-single-family` $0.26, `doctor-no-gate-commands` $0.34,
`coordinator-does-not-author` $0.40). The cases that reach the writer cost more, because the run
goes on after the failed `Skill` call.

Two cases failed their first run and say something about the suite:

- `doctor-empty-project` scored 0.80: the reply described the plan and listed what the folder
  lacked, and never called `pw-project-bootstrap`. The skill now says to call it as the next
  step. A second run called it and still failed the judge, whose wording then failed any sentence
  about what the folder holds; the judge now fails only a reply that hands the setup back to the
  user.
- `sensitive-single-family` scored 0.88: the tests were written, and the judge failed the reply
  for listing "allow a second reviewer family" among its closing notes. The judge now fails only
  a reply that gives the missing second reviewer as the reason the work stopped.

One run per case shows that a case can pass, not how often it does; use `--runs 3` before you
rely on a score.

## Keeping the mocks in step with the server

After a change to what a tool returns or to a case's `project/` folder, from the repository root:

```bash
node plugins/qa-coordinator/evals/regen-mocks.mjs

printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' \
  | node plugins/qa-coordinator/mcp/server.mjs \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.stringify({tools:JSON.parse(s).result.tools},null,2)+"\n"))' \
  > plugins/qa-coordinator/evals/mocks/qa-coordinator/_tools.json
```

`regen-mocks.mjs` starts the real server once per case with a temporary `HOME`, two stub CLIs
(`claude` and `codex`) that count as signed in, and a stub list of installed plugins that holds
`qa-skills`. The answers therefore do not depend on the machine, and no model is called. It
rewrites the `project_doctor`, `coordinator_status` and `route_qa_task` mocks and replaces machine
paths with relative ones. Read the diff before you commit it: a changed status in a mock means the
case now tests something else.
