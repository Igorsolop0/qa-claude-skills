# Run record: <project> <run name>

Append-only below the header. Stamp each line with the time; take it from `date +%H:%M`, not from memory.

## Header

- Goal and finish line: <what is covered> proved by <check>.
- Journey for linked scenarios (before dispatch): <start> → <actions> → <expected result>. Integration owner: <lane>.
- Test project: <test_dir> · instruction files <instruction_files> read at <time> · base <branch> @ <sha>
- Run dir: <path> · run_id: <id> · score threshold: <15>
- Budget: <paid calls allowed? max calls> · server limit `max_calls_per_run`: <n>

## Project check

- Doctor (`project_doctor`, saved as `doctor.json`): ok <true | false> at <time>. Earlier runs this session: <none | time, missing ids, how each was fixed>
- Project root: <project_dir> (from `QA_COORDINATOR_PROJECT_DIR` or the server's start directory)
- Gate commands: <instruction-file section | package scripts | found elsewhere: where> · Review: <ready | needs-consent, asked at <time> | none-connected | none-allowed>
- Missing recommended checks: <ids, or none>
- `allowed_families`: <list from qa-coordinator.project.json>
- `sensitive_terms`: <list | empty | not set>

## Models used

One row per profile the run used. Planned values come from `coordinator_status` and `route_qa_task`; replace them with the `profile`, `family`, `backend`, `transport` and `model` of each `ask_*` result.

| Profile | Family | Backend (transport) | Model | Role (author / reviewer / bias reader / diagnosis) | Lanes | Fallback errors |
|---|---|---|---|---|---|---|

## Approvals (the user's words)

| When | User's exact words | What it covers | Limits |
|---|---|---|---|

## Holds

| Item | Why held | Releases when |
|---|---|---|

## Lanes

| Lane | Job / skill | Profile requested → answered | Runtime (session / subagent / ask_model) | Brief | Output | State |
|---|---|---|---|---|---|---|

## Collected results

| Result file | Lane | Revision or fingerprint | Completion line | Decision (accepted / sent back / held) | Follow-up |
|---|---|---|---|---|---|

## Gate

| Candidate | typecheck | lint | three green runs | shown to fail | Verdict |
|---|---|---|---|---|---|

## Log
