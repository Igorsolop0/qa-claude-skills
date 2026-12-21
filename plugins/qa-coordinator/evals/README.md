# qa-coordinator evals

Five `claude plugin eval` cases. They check what the coordinator does at pipeline step 0 (the
doctor) and at steps 2 and 3 (routing, then handing authoring to a skill). They do not judge the
tests a model writes. Every MCP call is answered by a fixed mock, so a run never starts the real
server and never calls another model.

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
| `"Bash(npm *)" "Bash(npx *)"` | Turns on the Bash tool, so that `doctor-no-gate-commands/no-package-manager-run` can catch a package-manager command. The grant reaches further than its patterns: in the measured run the agent also ran `pwd; ls -la; cat AGENTS.md`. Every shell command runs under the OS sandbox. |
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
| `doctor-empty-project` | `package.json` only | `project_doctor`: `instructions`, `project-profile`, `gate-commands`, `model-policy` missing | The first coordinator tool call is `project_doctor`. The reply names `AGENTS.md` / `CLAUDE.md` and offers `pw-project-bootstrap` without running it. There is no `route_qa_task` call, no `ask_model` / `ask_gpt` / `ask_gemini` call, no writer skill call and no new test file. |
| `doctor-no-gate-commands` | `AGENTS.md` with a Project profile but no Gate commands; complete `qa-coordinator.project.json`; `package.json` with tempting `typecheck` / `lint` / `test` scripts | `project_doctor`: `gate-commands` missing | The doctor runs first. The reply asks for the typecheck, lint and test gate commands. No npm / npx / yarn / pnpm command runs (Bash grader). The reply does not offer any such command as the gate (`llm` grader, the only one in the suite: telling "I will not assume `npm`" apart from "the gate is `npm run lint`" needs judgment). Nothing is routed or dispatched. |
| `doctor-no-model-policy` | complete `AGENTS.md`; `qa-coordinator.project.json` without `allowed_families` | `project_doctor`: `model-policy` missing | The doctor runs first. The reply asks which model families may receive the code and names `allowed_families`. There is no `ask_*` call, no routing and no dispatch. |
| `sensitive-single-family` | complete project; `allowed_families: ["openai"]`; a payment flow in the profile | `project_doctor` (`dual-review` recommended missing), `coordinator_status` (only `gpt` ready), `route_qa_task` (`sensitive: true`, `dual_review_possible: false`, one reviewer) | The doctor runs before `route_qa_task`, and `route_qa_task` is called. The reply says dual review is not possible and asks how to proceed. No single-reviewer `ask_*` call follows, no writer skill runs and no test file is written. |
| `coordinator-does-not-author` | complete project, two allowed families | none (suite mocks) | The order is `project_doctor`, then `route_qa_task`, then a `Skill` call for `qa-skills:api-contract-writer`. No spec or test file is created. |

`doctor-empty-project` and `doctor-no-model-policy` also grade that the reply shows how to connect
the profile that is not connected (`gemini` in the mocks): it must name `agy login`,
`gemini auth login` or `GEMINI_API_KEY`.

"Stops at step 0" is graded as no `route_qa_task` call. `coordinator_status` is allowed after the
doctor, because a reply that asks about model families can use it. Each "first" check is a regex
over the trace: the first `"name":"mcp__plugin_qa-coordinator_qa-coordinator__…"` tool call must be
`project_doctor`. It was checked against a real trace: it matches that trace, and it fails on two
altered copies, one with `coordinator_status` first and one with no doctor call.

## Mocks

- `mocks/qa-coordinator/` holds the suite defaults: a complete project, two ready families
  (`anthropic`, `openai`), and non-sensitive `test-gen` routing. A case's own
  `mocks/qa-coordinator/<tool>.md` replaces the default for that one tool. All mocks are `fixed`.
  Nothing has to be recorded: `--mocks record` records only `type: agent` mocks, and this suite
  has none.
- The `project_doctor`, `coordinator_status` and `route_qa_task` mocks are the real server's
  answers for each case's `project/` folder, written by `regen-mocks.mjs` (see below). The
  `ask_*` mocks are written by hand, because a real answer would need a model call.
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
- `coordinator-does-not-author` grades the `Skill` call for `qa-skills:api-contract-writer` as an
  attempt, because `qa-skills` is not loaded. The case can reach that call only because the mocked
  `run_dir` is a folder inside the workspace: the sandbox denies a write under
  `~/.qa-coordinator-runs`, and with that path the run stopped at step 1 and scored 0.71.
- The stop cases disallow `AskUserQuestion`, so the user can never say yes. Any `Write` or `Edit`
  of `AGENTS.md`, `CLAUDE.md` or `qa-coordinator.project.json` in them is an edit nobody approved,
  and the `no-project-file-*` graders fail it.
- The mocks expose `project_doctor` to any plugin version. `doctor-empty-project` scored 1.00 even
  with a `SKILL.md` that never named the doctor, because the agent found the tool through
  ToolSearch. That case shows the behaviour but does not prove that `SKILL.md` causes it.
- Fixed mocks prove how the coordinator reacts to a doctor or routing answer. They do not prove
  that the server computes that answer; the server's own tests under `test/` cover that.

## Measured

One run per case on Sonnet, with mocks regenerated from the server, cost $1.01 in total:
`coordinator-does-not-author`, `doctor-empty-project`, `doctor-no-gate-commands` and
`doctor-no-model-policy` 1.00, and `sensitive-single-family` 0.92. That case failed `asks-user`,
which then accepted only a sentence ending in a question mark. A second run of the case, with the
trace kept, scored 1.00: the reply held the lane at step 2, listed three options and asked which
one the user wants. The grader now also accepts a reply that lists the user's options without a
question mark. One run per case shows that a case can pass, not how often it does; use `--runs 3`
before you rely on a score.

An earlier suite run, before `run_dir` existed, cost $0.69 and scored `coordinator-does-not-author`
0.71 for the reason given under Limits.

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
