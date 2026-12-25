# Bug Mode

Applies when the input is a bug: an issue of type bug, or a defect reported in the session.
The feature already exists, so switch from AC-first to codebase-first analysis.

## 1. Codebase analysis (before AC extraction)

Extract code signals from the report: component or service names, function names, file paths, error
messages, endpoint paths, status codes, content block names, variant and access profile.

Locate the implementation. Use the graph first, then search:

```bash
rg -n "<functionName>|<endpoint-path>" <source dirs> --glob '!**/node_modules/**'
rg -l "<ComponentName>" --glob '*.test.ts*' --glob '*.spec.ts'
```

Read the specific function or component being fixed, not the whole file. Then read the existing tests
around it:

- What is already covered? Do not duplicate it in the plan.
- What is missing near the defect? Those are the gaps.
- Does a failing test already exist? If yes, reference it instead of designing a new RED case.

Record in `feature_framing`:

- `what_changes`: the exact function, component, or handler being modified
- `dependencies`: what else that code touches
- Whether the fix is isolated or cross-cutting (several packages, several variants)
- Every entry point where the user meets the defect. The report names one path; the code that
  causes the defect usually serves several (a second login page, the page after login, a deep
  link). Reproduce the defect on each path you find and keep only the paths where it shows. A plan
  that covers the reported path alone misses the rest of the bug.

## 2. AC extraction for bugs

Bugs rarely have formal ACs. Priority order:

1. An explicit acceptance-criteria section, if present.
2. Expected vs actual behavior: expected becomes `AC-BUG-1`, actual is what the RED case reproduces.
3. Steps to reproduce: that is the test path; normalize it directly into a scenario.
4. Nothing structured: derive from the title plus comments and mark it as derived.

```
id: "AC-BUG-1"
text: "Given <repro context>, <expected behavior>"
source: "implicit, derived from the Expected behavior section"
```

Apply the same quality rubric. Bugs often fail `measurable` ("it should work properly"). Propose a
concrete rewrite.

Write the expected behavior as what the user sees, not as how the fix works. "The page shows the
school's colors without a manual reload" lets the developer choose the fix. "The page loads exactly
once" decides the fix for them, and a correct fix that reloads once will fail it.

## 3. Scenario pattern: RED / GREEN / REGRESSION

**RED**: proves the defect exists; fails before the fix.
Reproduces the exact condition; priority `must`; level wherever the defect manifests.

**GREEN**: verifies the fix; passes after it.
Same path, correct expected outcome; priority `must`; usually 1:1 with each AC.

**REGRESSION**: guards adjacent behavior that must not change.
Same function with other inputs, other callers of the changed code, other access profiles or variants;
priority `should`; taken from the codebase analysis in section 1, not invented.

**FIX-RISK**: guards against what a likely fix breaks. Ask how a developer would probably fix the
defect, and what that fix does to the user's path. A fix that reloads the page, retries a request or
redirects can repeat an action that must happen once: a one-time code sent twice, a form submitted
twice, a payment charged twice. Assert the side effect a user or the backend would notice ("the code
is sent once"), not the mechanism. Priority `must` when the repeated action cannot be undone.

```json
{ "id": "RED-1", "scenario": "...", "type": "negative", "level": "unit" },
{ "id": "GREEN-1", "scenario": "...", "type": "positive", "level": "unit" },
{ "id": "REG-1", "scenario": "...", "type": "positive", "level": "api" },
{ "id": "FIX-RISK-1", "scenario": "...", "type": "negative", "level": "e2e-live" }
```

## 4. Level and budget rules

- No ratio enforcement; the levels follow the defect's nature.
- Rule of thumb: `unit` if the defect is in pure logic, `component` if in rendering, `api` if in a
  contract or persisted state, live only when the defect is user-visible and not catchable lower.
- Set `test_budget.within_limits: true` with the note "Bug mode: levels follow the fix scope".
- Say explicitly when an existing test must be **changed**, not only when a new one must be added:
  a test that passed while the defect existed encoded the wrong expectation.

## 5. Profiles and variants

Identify which access profile and variant reproduce the defect. Add a profile-specific regression
scenario only when the fix can plausibly affect that profile differently. Do not enumerate every
profile for a defect that is specific to one.

## 6. Completeness flag

Do not flag `complete: false` for missing negative cases inherited from code that the fix does not
touch. Flag it only when the AC itself is vague about what counts as fixed.
