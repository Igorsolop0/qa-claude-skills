# Lane <name>: <job> (<profile>, family <family>; runtime: <qa-skills:* skill in the coordinator's session | qa-skills:* skill in a subagent | ask_model through the qa-coordinator MCP server>)

<!-- Skill lanes read files themselves: keep the paths below.
     An ask_model lane sees only this text: paste the content of common.md, of the instruction-file
     sections and of every file it needs instead of naming paths. Review and bias lanes use
     review-brief.md and bias-brief.md instead of this template. -->

Read <run-dir>/common.md first, then the project's instruction files: <instruction_files from project_doctor>.

## Goal
<one paragraph; quote the user's words where they set the target>

## Skill to follow
<qa-skills:qa-shift-left | qa-skills:api-contract-writer | qa-skills:e2e-writer | qa-skills:pw-failure-triage | none (gate or diagnosis lane)>

## Inputs
- Requirement / scenario / issue: <link or file>
- Candidate (repair, gate and diagnosis lanes): <files> at <commit>
- Findings to fix (repair rounds): <verified findings, each with its evidence and the reviewer who raised it>
- Evidence: <run output, trace, screenshots, video frames>

## Boundaries
- May edit: <paths> (writers only). Gate, review, bias and diagnosis lanes edit nothing.
- Must not touch: other lanes' paths, `main`, CI, environments, account settings, and anything the `Boundaries` section of the instruction file lists.
- Secrets: never print values from `.env`.

## Done means
- The commands from the `Gate commands` section of the instruction file (typecheck, lint, tests), run exactly as written; the new tests green three times in a row; each new test shown to fail once.
- Evidence paths for each check.
- When the skill stops to ask the user something, write the question into the hand-over and stop; the coordinator brings it to the user.

## Delivery
- Writers: hand-over <run-dir>/handover-<lane>[-<round>].md: what changed, checks with commands and real results, evidence paths, what remains unverified. Branch <branch>, never merge.
  Last line: `<LANE>-READY <branch> <head>`
- Gate lane: <run-dir>/gate-<lane>.md with each command and its real output.
  Last line: `CHECK-READY <lane> <pass|fail>`
- Reviewers (review-brief.md, through `ask_model` with `output_path`): <run-dir>/review-<lane>-<profile>[-<group>].md.
  Last line: `REVIEW-READY <lane> <accept|reject>`
- Bias reader (bias-brief.md, through `ask_model` with `output_path`): <run-dir>/bias-<lane>.md.
  Last line: `BIAS-READY <lane> <clean|gaps-found>`
- Diagnosis (through `ask_model` with `output_path`): <run-dir>/diagnosis-<lane>.md: the likely cause, the evidence for it, and what would settle it.
  Last line: `DIAGNOSIS-READY <lane>`
- If you cannot finish: write a stop note (failed, why, what you need) and do not write a READY line.
