## QA Test Plan: {REF}

**Verdict:** {verdict}. {one-line rationale}
**QA-owned:** api {api_n} / live {e2e_n} (limit {e2e_limit}) | **Delegated:** unit {unit_n} / component {component_n} / mocked {mock_n}
**Coverage:** {ac_covered}/{ac_total} ACs | Budget: {within_limits}
**Scope:** {variant name | all variants}

---

{only if any AC needs refinement:}
### AC rewrites

**{AC.id}** _{one-line reason}_
> Given {given}
> When {when}
> Then {then}

_Please confirm the rewrite or provide an alternative._

### Risks

{at most 3, highest impact first:}
- **{category}**: {description}

### Test scenarios

{`must` priority, plus every boundary value whatever its priority:}
| ID | Level | Scenario | Expected | Covers | Rationale for level | Destination |
| --- | --- | --- | --- | --- | --- | --- |
| {id} | {level} | {scenario, with the exact values} | {expected_evidence} | {covers_ac} | {rationale_for_level} | {destination} |

### Traceability

{one row per condition of each AC. A range gives one row per edge: min-1, min, max, max+1:}
| AC | Condition | Value | Scenario | Existing test |
| --- | --- | --- | --- | --- |
| {AC.id} | {condition} | {value, or `<min>` / `<max>` when the source gives no number} | {scenario ids or "none"} | {`path:line`, only if the assertion was read, or "none"} |

{a row with "none" in both last columns is a gap: add a scenario before the verdict}

### Handoff

- Mocked cases: `{case location}`: {ids}
- Live specs in `{tests dir}`: {ids or "none, nothing on the critical path"}
- Deferred (mock-only today): {ids or "none"}

### Full plan

`{artifact-path}.json`: all scenarios including `should` and `could`, coverage ladder, budget check, profile matrix.

---
*qa-shift-left*
