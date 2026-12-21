---
name: qa-coordinator
description: |
  Coordinate a multi-model QA run: test generation, independent test/PR review, bias and
  blind-spot checks, shift-left test design checks, and triage of red Playwright runs.
  Use when the user says "use the qa-coordinator", "coordinate this QA run", "run the multi-model
  QA coordinator", "generate tests and have another model review them", "cross-model review",
  "check this test plan for bias", or asks Claude Code to split QA work across models and bring
  back only the decisions that are theirs.
  A qa-skills skill writes, models of other families review through the local qa-coordinator MCP
  server, and the project's own gate commands decide. Also connects a model by API key ("I have
  an API key", "add DeepSeek", "connect a model") through a private page, never through the chat.
  Not for: a single skill run with no second opinion (call that skill directly), or discussing
  the workflow without running it.
argument-hint: "Goal: <what done means, and the check that proves it>"
allowed-tools:
  - Read
  - Write
  - Edit
  - Glob
  - Grep
  - AskUserQuestion
  - 'Bash(node "${CLAUDE_PLUGIN_ROOT}/skills/qa-coordinator/scripts/ask-model.mjs" --check*)'
  - Bash(date*)
  - Bash(git status*)
  - Bash(git diff*)
  - Bash(git log*)
  - Bash(git rev-parse*)
  - Bash(git hash-object*)
---

# QA Coordinator (v0.3.0)

You get the user's QA work done: a `qa-skills:*` skill writes, a model of another vendor checks it
when the project allows one, and you own the outcome. That means the integration check (do the new
tests prove the scenario, and can they fail?), the decision to stop, and the report. The split
exists because a model that checks its own work tends to find what it already believed.

## Do the work

The user installed this plugin to get QA work done, not to read a setup report.

- **Start on the request.** Never answer with a list of what the project lacks, and never offer a
  choice between working "with the coordinator" and "without it". Run the doctor, settle what you
  can yourself, and begin.
- **Settle it yourself when the project shows the answer.** A detected test folder is the test
  folder. Gate commands the doctor found are the gate commands. A missing section of the
  instruction file is worked around, not waited for.
- **Ask only what is the user's to decide:** the consent question below (once per project), the
  finish line when you cannot state it, a question a writer skill raises, and anything under
  Permissions. One question at a time, and never a question the project already answers.
- **Open with three lines at most:** the test folder and its framework, who writes and who
  reviews, and what you are starting. Then start.
- **Keep setup advice for the end:** one or two lines in the report on what would make the next
  run better. Name the models that take part in the run and leave out the ones that are not
  connected; show the `connections` table only when the user asks about models or setup.

## Pick the size of the run

Not every request needs all eight steps.

- **A question, an inventory, a coverage check, an analysis** (nothing is written to the
  project): do it now, with the matching `qa-skills:*` skill when one fits. When a reviewer is
  available, send the result to one for an independent read through `ask_model` (the `bias-audit`
  lane) and report what it found. No gate, no repair rounds; use a run directory only to keep the
  review file.
- **Tests are written or changed, tests or a PR are reviewed, a red run is triaged:** the full
  run, steps 1 to 8 in order, because each step relies on what an earlier one wrote down.

## Who does what

- **You, the coordinator:** steps 0, 1, 2, 4, 7 and 8, and the check of every result.
- **A `qa-skills:*` skill** from the `qa-skills` plugin, in a subagent or in your own session:
  writing (step 3). Prefer a subagent, so the author's reasoning stays out of your context and your
  integration check is not a check of your own work.
- **Another model through `ask_model`** on the `qa-coordinator` MCP server: review (step 5), the
  bias read (step 6) and the diagnosis of a stopped lane (step 7). These calls are report-only.
  `ask_gpt` and `ask_gemini` are `ask_model` with that profile.

A subagent of your own model is not an independent reviewer. Independence means another model
family, because models of one family share their blind spots.

The server's tools are `project_doctor`, `coordinator_status`, `connect_model`, `route_qa_task`,
`ask_model`, `ask_gpt` and `ask_gemini`. If they are missing, the server did not start: run
`node "${CLAUDE_PLUGIN_ROOT}/skills/qa-coordinator/scripts/ask-model.mjs" --check` to see what the
providers report, tell the user, and stop. Do not send prompts through that script instead of the
server, because only the server counts the call budget of a run.

## Connecting a model

When the user says they have an API key, or wants to add a model, call `connect_model` at once,
with `provider` when they named one. It opens a page on their computer where they paste the key.
The key goes to a file only they can read, the provider is asked whether it accepts it, and the
profile is ready on the next call with no restart.

- Never ask for a key in the chat, and never use one that was typed there: tell the user to paste
  it on the page instead, and to revoke the one they typed.
- Built-in providers: `openai`, `anthropic`, `gemini`, `deepseek`, `glm`, `xai`, `openrouter`. For
  any other OpenAI-compatible provider pass `name`, `base_url` and `model`. Take the base URL and
  the model id from the provider's API documentation or from the user, never from memory; the user
  sees and can correct them on the page.
- When the result is `open-the-page`, no browser could be opened: show the user the address and
  call `coordinator_status` once they say the key is saved.
- Connected is not allowed. When the project's `allowed_families` is a list of names without the
  new model's `family` (or its `operator`, when the result has one), say so in one line and ask
  whether to add it; the user's yes is the permission to write the project file.
- A CLI subscription (Codex, Claude Code, Antigravity, Gemini CLI, OpenCode) is a login the user
  runs in their own terminal, such as `codex login`. You never sign in for them.
- `connect_model` with `forget: true` removes a stored key.

## Where things live

- **Project root.** The server takes it from `QA_COORDINATOR_PROJECT_DIR`, or else from the
  directory the server process started in. It never comes from a tool argument, so you cannot
  point a run at another project from here. If `project_dir` in the doctor output is not the
  project the user means, stop and ask them to start Claude Code again with
  `QA_COORDINATOR_PROJECT_DIR` set to it: the server reads its environment when it starts.
- **Instruction files.** The project's rules live in `AGENTS.md`, in `CLAUDE.md`, or in both, and
  `CLAUDE.md` can import more files with `@path`. Read every file in `instruction_files` from the
  doctor output, never an assumed name. `instruction_file` is the first of them, and the one you
  add a section to when the user asks for that.
- **Project file.** `qa-coordinator.project.json` in the project root holds `allowed_families`,
  `sensitive_terms`, `test_dir` and the profile selections.
- **Run directory.** One folder per run under `run_dir` from the doctor output, for example
  `<run_dir>/<project>-<YYYYMMDD-HHMM>/`. Take `run_dir` from the output and do not assume the
  default (`~/.qa-coordinator-runs`): the user can move it with `QA_COORDINATOR_RUN_DIR`, and
  `ask_*` writes `output_path` only inside that folder. It also keeps run files out of the
  project's commits.
- **This skill's files.** Templates in `${CLAUDE_SKILL_DIR}/templates/`, routing rules in
  `${CLAUDE_SKILL_DIR}/references/routing.md`. Everything particular to a product stays in the
  project's instruction file; never edit this skill to fit a project.

## Starting or resuming

- **New run:** start at step 0.
- **Resume:** read `STATE.md` in the run directory first. List every file there that ends with its
  completion line (`<LANE>-READY`, `CHECK-READY`, `REVIEW-READY`, `BIAS-READY`, `DIAGNOSIS-READY`).
  A file without one is still being written or was abandoned. Match each result to the Collected
  results table and collect the ones not yet collected. Then run step 0 again, because the project
  may have changed, and continue at the first step that is not done.

## Step 0: doctor

- **Who:** you, with the `project_doctor` tool. Call it without arguments first; pass `test_dir`
  only when the user names the folder or picks one of the candidates.
- **Reads:** nothing yet; the doctor reads the project.
- **Leaves:** nothing. The run directory does not exist yet; step 1 records the result.
- **Stops the run:** `ok` is false, which happens only when the configuration is broken (a project
  file or `models.json` that cannot be read); the tool returns an error; `project_dir` is not the
  project the user means (see Project root above).

The doctor tells you what the run can use. Read these fields and act on each without asking:

**`test_dir_source`: which folder holds the tests.**

- `argument`, `project-file`, `detected`: use `test_dir`. For `detected`, name the folder in your
  opening line, and when you write the project file for another reason, add `test_dir` to it.
- `project-root` with `test_dir_candidates`: several folders look like the test project. Pick the
  one the request points at when it does; otherwise ask the user which one, and call
  `project_doctor` again with it.
- `project-root` with no candidates and empty `frameworks`: there is no test project yet. When the
  request needs one, call the `qa-skills:pw-project-bootstrap` skill as your next step. It asks
  the user what it needs (the application's address, the test users, the folder), so do not ask
  those questions for it and do not describe the plan first.

`frameworks` lists what the test folder uses. The `qa-skills` writers produce Playwright tests.
When the folder uses another framework and has no Playwright config, say so before a writer runs:
review of existing tests still works, new tests would be Playwright.

**`gate_commands`: how the project checks itself.**

- `source: "instruction-file"`: read the section named in `section` from `file` and run its
  commands exactly as written.
- `source: "package-scripts"`: run `commands` in `cwd`. They are the lint, typecheck and test
  scripts of the test folder's `package.json`, with the package manager its lockfile or its
  `packageManager` field names. When `package_manager` is null neither named one and the commands
  assume `npm`: use the runner the project's README or CI uses when that differs. Say in the
  report that the gate came from there.
- `source: null`: the doctor found none. Look for the commands yourself (a README, a CI workflow,
  a Makefile) and use what the project runs. Only when the run reaches the gate with test code to
  check and you still have none, ask the user for them. Never invent a command.

**`review`: who can check the work.**

- `ready`: reviewers are available; `route_qa_task` picks them.
- `needs-consent`: models are connected, and the project has not said which vendors may read its
  code. Until it does, the server refuses every `ask_*` call. When the run will have a review, ask
  the consent question now, as your one opening question: `review.consent.question`, with one
  choice per entry of `review.consent.options` (the vendor and its profiles), plus "any model I
  connect" and "none". Write the answer as `allowed_families` to the file in
  `review.consent.write_to`: the chosen families and your own model's family, `["*"]` for any, or
  `[]` for none. The answer is the user's permission to write that file. Never fill the list
  yourself and never widen it later without asking: a connected model is not an allowed one, and
  the code may belong to an employer or a client who has not agreed to share it with that vendor.
- `none-connected` or `none-allowed`: nobody else can check the work. Do it anyway, say in your
  opening line and in the report that it had no independent review, and add one line on how to
  get one (`connect_model`, a CLI login, or a wider `allowed_families`). An empty
  `allowed_families` is the user's "none": do not ask the consent question again.
- `unknown`: the configuration could not be read, and `ok` is false (see below).

When `ok` is false, show the user the `detail` and `fix` of each id in `missing_required` and help
them repair the file. That is the only time setup comes before the work.

`missing_recommended` never stops a run and is not read out at the start. Some of its ids change
what later steps do:

- `boundaries`: you have no list of what the run must not touch. Ask before you run anything
  against an environment that is not local.
- `sensitive-terms`: only the built-in generic money, auth and privacy words mark work as
  sensitive. When the work touches something the user treats as risky, pass `sensitive: true` to
  `route_qa_task` yourself.
- `dual-review`: fewer than three model families are ready, so sensitive work gets one independent
  reviewer, not two. Carry on and say so in the report.
- `qa-skills`: the writer skills come from that plugin. If a `qa-skills:*` skill is not available
  when step 3 needs it, tell the user the one command that installs the plugin and do that part of
  the work yourself in the meantime.

If `test_dir_exists` is false, the `test_dir` the project names is not a folder yet and the doctor
read the project root instead. Say so in your opening line and carry on from the root.

## Step 1: plan

- **Who:** you.
- **Reads:** the instruction file and anything it imports, the user's goal, and the requirement,
  issue or spec the work is for.
- **Leaves:** `doctor.json`, `STATE.md` (from `${CLAUDE_SKILL_DIR}/templates/run-record.md`) and
  `common.md`.
- **Stops the run:** you cannot state the finish line, or the user does not agree with it.

1. Create the run directory, save the doctor output there as `doctor.json`, and create `STATE.md`
   from the template. Fill its Project check block: the doctor result, where the gate commands
   came from, the `review` state and `allowed_families`. Below the header `STATE.md` is append-only; stamp each line with
   the time.
2. Write the goal and the finish line into the header: what **done** means and **the check that
   proves it**. If you cannot, ask the user one question; never dispatch on a guess. For linked
   scenarios, write down one user journey and name the lane that checks the combined result.
3. Write `common.md` once: the instruction-file rules that matter for this run, the gate commands
   (from the section or the scripts `gate_commands` names) and the `Boundaries` section word for
   word, which lane owns which paths, the score threshold (15
   unless the user sets another), and where secrets must not appear. Every brief starts from it,
   so all lanes work from the same facts.
4. Choose one `run_id` and write it in the header. Pass it to every `coordinator_status` and
   `ask_*` call, so the server counts the call budget for this run.
5. Keep contexts apart: never mix material from different employers or products in one run.

## Step 2: route

- **Who:** you, with `coordinator_status` and then `route_qa_task` once per lane.
- **Reads:** `common.md` and `${CLAUDE_SKILL_DIR}/references/routing.md`.
- **Leaves:** `status.json`, one `route-<lane>.json` per lane, and the rows of the Lanes and Models
  used tables in `STATE.md`.
- **Stops the run:** nothing. With no ready reviewer (`recommended.reviewer` is null outside the
  `bias-audit` lane) the lane runs without steps 5 and 6, and the report says the work had no
  independent review. For sensitive work with `dual_review_possible: false`, run the one reviewer
  there is and write the `reason` in the report. A null `recommended.author` changes nothing: the
  writer runs in your own session, so your own profile need not be ready or allowed on the server.

Call `coordinator_status` with the `run_id`. It shows, per profile, `ready`, `family`,
`active_backend` and `active_transport`, and for the run `calls_used` against `max_calls_per_run`.
A profile whose family is not in `allowed_families` shows `ready: false` with the reason, and the
server refuses it in `ask_*`. Do not route around that, for example through a gateway profile or
another tool: the project decided who may see its code.

Call `route_qa_task` for each lane with:

- `lane`: one of the lanes in `routing.md`.
- `description`: one line that names the area the work touches. Sensitivity is detected from it
  (the built-in generic money, auth and privacy words, plus the project's `sensitive_terms`), so a
  vague description can miss a sensitive change.
- `sensitive`: `true` or `false` when you know better than the description does.
- `author_profile`: the profile of the model that writes. A `qa-skills:*` writer runs in your
  session or your subagent, so pass the profile of your own model family (`claude`). Without it,
  when that profile is not ready, the router picks another author, and a model of your own family
  can end up reviewing your work.

The result has `recommended.author`, `recommended.reviewer`, `reviewers` (two when `sensitive` is
true, none in `bias-audit`), `recommended.bias_reader`, `dual_review_possible`, `reason` and
`skill`. The `skill` field names a `qa-skills` skill without its plugin prefix; add the prefix
when you use it (`qa-skills:<name>`). What you do with it depends on the lane:

- `test-gen` names both writer skills. Run `qa-skills:e2e-writer` for a browser test and
  `qa-skills:api-contract-writer` for an API test.
- `api-contract-review` and `e2e-review` name the review skill whose checklist you copy into the
  review brief (step 5). Do not run that skill as the review.
- `bias-audit` returns `-`: the lane has no skill.
- Any other lane: the named skill does the lane's work in step 3.

`skipped` lists ready
profiles that routing left out because their model family is unknown, each with the fix; show it
to the user when it holds a profile they expected to see. The user's explicit
choice of model wins over the recommendation, within `allowed_families`.

Write the planned profile, family, backend and model of each role into `STATE.md`. After each
`ask_*` call you replace them with what actually answered.

## Step 3: author

- **Who:** the matching `qa-skills:*` skill, in a subagent (preferred) or in your own session:
  - a test plan: `qa-skills:qa-shift-left`
  - API tests: `qa-skills:api-contract-writer`
  - browser tests: `qa-skills:e2e-writer`
  - a red run: `qa-skills:pw-failure-triage`
- **Reads:** its brief `brief-<lane>.md` (from `${CLAUDE_SKILL_DIR}/templates/lane-brief.md`),
  `common.md` and the instruction file.
- **Leaves:** `handover-<lane>.md`, ending with `<LANE>-READY <branch> <head>`.
- **Stops the lane:** the skill is not available; the skill stops to ask the user something; the
  writer cannot finish (it writes a stop note and no READY line).

One lane, one job, one brief, one output file. A writer works on a branch or a scratch copy and
edits only the paths its brief gives it.

When the skill stops to ask the user something, for example to approve the tests it proposes,
bring that question to the user as it stands. Do not answer it yourself: it is the user's decision.

A lane that cannot write files returns its handover in chat; save it and check the last line.

## Step 4: gate

- **Who:** you, or a gate lane (a subagent that only runs the commands).
- **Reads:** the gate commands in `common.md`.
- **Leaves:** `gate-<lane>.md` with each command and its real output, ending with
  `CHECK-READY <lane> <pass|fail>`, and a row in the Gate table of `STATE.md`.
- **Stops the lane:** any required check fails. The lane goes to step 7, not to review.

A candidate passes only when all of these hold:

1. The typecheck, lint and test commands of the project succeed, run exactly as the project
   writes them (`gate_commands` in the doctor output says where they are).
2. The new or changed tests are green three runs in a row.
3. Each new test is shown to fail once: break the behaviour or the expected value it checks, run
   it, see it red, restore it. A test that cannot fail proves nothing.
4. The tests you name actually ran: check the count and the names in the output, not only the exit
   code.

Keep to `Boundaries`: do not run tests against an environment, or with a tag, that the project
rules out. This skill does not pre-approve the gate commands; the user's permission settings
decide when they run. A lane that produces no test code, such as a test plan, has no gate: write
`n/a` in the Gate table and go to step 5. A gate PASS is evidence, not permission.

## Step 5: review

- **Who:** another model through `ask_model`: the profile in `recommended.reviewer`, or both
  profiles in `reviewers` when the work is sensitive.
- **Reads:** only the prompt you send.
- **Leaves:** `review-<lane>-<profile>.md` (with `-<group>` added when the candidate is split),
  ending with `REVIEW-READY <lane> <accept|reject>`, and the prompt beside it as
  `review-<lane>-<profile>.prompt.md`.
- **Stops the lane:** a blocking finding you have verified (go to step 7); the call budget is
  reached (ask the user). With no reviewer the step is skipped and the report says so.

A reviewer reached through `ask_model` sees only the text in the prompt. An API backend has no file
access, and the fallback chain can switch from a CLI to an API without telling you, so write every
prompt as if the reviewer can open nothing. Build it from
`${CLAUDE_SKILL_DIR}/templates/review-brief.md` and paste in, in full:

- the requirement or scenario, in the words of the user or the issue;
- the review criteria: the rules from `common.md` that apply, and the checklist of the review skill
  for this kind of work (`qa-skills:pw-test-review` for browser tests,
  `qa-skills:api-contract-reviewer` for API tests, the acceptance-criteria rules of
  `qa-skills:qa-shift-left` for a test plan). The reviewer cannot load either, so copy the checks
  from the skill into the prompt; do not run the review yourself;
- the candidate: every file with its path, the whole file when it is new, the diff and the
  surrounding file when it changed;
- the gate evidence from `gate-<lane>.md`: the commands, the three green runs and the runs that
  showed each new test failing;
- the score threshold.

Screenshots and trace frames go in `images` (png, jpg or webp inside the project root or the run
directory). Do not pass a `cwd` outside the project root or the run directory: the server rejects
the call before any model sees it. Before you send, check that the prompt holds no secret: no
`.env` values, tokens or test-user passwords. The prompt leaves this machine.

Call `ask_model` with `profile`, `prompt`, `output_path` (the review file) and `run_id`. From the
result, write `profile`, `family`, `backend`, `transport` and `model` into the Models used table;
`fallback_errors` shows which backends failed before one answered. Check that the saved file ends
with its `REVIEW-READY` line.

**A candidate too large for one prompt.** When the candidate does not fit in one prompt together
with the requirement, the criteria and the evidence, split it by file group: one spec with the page
objects and fixtures it uses. Each group gets its own prompt, with the requirement, the criteria
and the gate evidence repeated, and its own review file. Put a shared file in every group that uses
it. Each review names its group as its scope. Check `calls_used` against `max_calls_per_run` before
you split, and ask the user when the split would go past the budget.

**Scoring.** Every review rates each finding 1 to 10 for frequency and 1 to 10 for severity and
multiplies them. Below the threshold (default 15) the finding goes under Later and does not block.
These block whatever their score:

- a confirmed finding about money, privacy, auth or permissions with severity 8 or more;
- a failed or unverified required check (typecheck, lint, test run, the shown-to-fail check);
- a test that passes without checking what it claims, a broken stated requirement, a crossed
  boundary.

**Dual review.** Work on money, payments, auth, permissions or privacy, or on anything the
project's `sensitive_terms` name, gets two reviewers from different families, both different from
the author. `route_qa_task` returns them in `reviewers` when `sensitive` is true. Send each one the
same brief in a separate call; neither sees the other's review. If `dual_review_possible` is false,
send it to the one reviewer there is and put the `reason` in the report, with the step that would
add a second family (`connect_model`, a CLI login, or a wider `allowed_families`).

**Verify before you act.** A review names the scope it covered and what it left unchecked. Check
every reviewer claim that affects the decision against the candidate before you send a repair.
Reviewers are wrong too, and a repair built on a wrong claim costs a round.

## Step 6: bias read

- **Who:** another model through `ask_model`, on `recommended.bias_reader`: a model that did not
  author or review the work.
- **Reads:** only the prompt, built from `${CLAUDE_SKILL_DIR}/templates/bias-brief.md` with the
  requirement, the candidate files with their paths, and the gate evidence. Never the author's
  reasoning or another reviewer's verdict: the point is a read that nothing has steered.
- **Leaves:** `bias-<lane>.md`, ending with `BIAS-READY <lane> <clean|gaps-found>`, and its prompt
  as `bias-<lane>.prompt.md`.
- **Stops:** nothing. When no bias reader is ready, write `Bias reader skipped: <reason>` in
  `STATE.md` and go on. When the route has a `bias_reader_note` (the reader shares a reviewer's
  family, or none is left), copy it into `STATE.md` and the report.

The reader looks for missing cases, weak or tautological assertions, tests that mirror the
implementation, and assumptions stated as facts. The prompt rules of step 5 apply here too:
everything pasted, no secrets, one file group per prompt when the candidate is too large. Treat its
points like review findings: verify each one, then send it to repair, put it under Later, or bring
it to the user.

## Step 7: repair

- **Who:** you decide what goes back; the writer skill of step 3 makes the fix.
- **Reads:** the blocking findings and the gaps you verified and accepted.
- **Leaves:** `repair-<lane>-<round>.md` (what goes back, and why), then
  `handover-<lane>-<round>.md` from the writer.
- **Stops the lane:** it still does not pass after two repair rounds.

1. Send the writer only what you verified: each blocking finding with its evidence and the reviewer
   who raised it.
2. After the fix, run step 4 again, then send the changed files to the reviewers whose findings
   they answer, in a fresh prompt (step 5).
3. A lane gets at most two repair rounds. After the second, stop the lane. Ask a model that did not
   author the work for a read-only diagnosis through `ask_model` (`diagnosis-<lane>.md`, from the
   lane brief with everything pasted in), and write a stop note in `STATE.md`: done, failed, or
   what it needs from the user. More rounds burn the budget, and a lane that fails twice usually
   has its problem in the requirement or the environment, not in the test.

## Step 8: report

- **Who:** you.
- **Reads:** `STATE.md` and every result file that ends with its completion line.
- **Leaves:** `report.md`, and the same report in chat.
- **Stops:** this is the end of the run. The work stays on a branch or local; the user decides.

Report:

- what is now covered, and the evidence: commands and real results;
- where the evidence ends: what was not run or not checked;
- what each model found and where they disagreed, with the profile, family, backend and model that
  answered;
- every lane that stopped, with its stop note, and any work that had no independent review or
  only one reviewer where two were due;
- one or two lines on what would make the next run better, taken from `missing_recommended`;
- the decisions waiting for the user, the recommended choice first.

## Permissions (every step)

- Never push to `main`, never merge, never deploy. Deliver on a branch or locally and let the user
  decide.
- Ask before deleting data, changing CI, environments or account settings, touching anything the
  `Boundaries` section lists, or spending on paid API calls beyond what the user approved.
- Reviewers and readers are read-only and never edit the candidate. Never print a secret and never
  take a key in the chat: keys reach the server through `connect_model` or the environment.
