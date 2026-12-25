# Burger Test Design Method

A layered approach to analysis and test design. Walk the layers in order. Never jump ahead to a
scenario list. The layers are the method; the scenario matrix is only its output.

## Layer order (mandatory)

0. Memory check
1. Feature container (framing)
2. Testing types
3. Design techniques
4. Principles and risk prioritization
5. Scenario set

## 0. Memory check

Before designing anything, look for prior knowledge:

- Similar changes already analyzed (archived change documents, past test plans)
- Known weak spots in this area (retros, post-mortems, open issues)
- Known flaky or unstable behavior in the existing test suites
- Reusable builders, schemas, fixtures, helpers, access profiles
- Prior bugs that should shape the plan

Output:

```
Memory relevant to this change:
- Similar work: ...
- Known risks/patterns: ...
- Existing coverage: ...
- Reusable assets: ...
- Nothing relevant found (when this area is new)
```

## 1. Feature container

Define the testable behavior in operational terms:

- What changes (the functional delta)
- Who is affected (access profiles, product variants)
- What the expected behavior is
- Dependencies (backend services, CMS, third-party services, feature flags, seed data)
- What is still unclear (assumptions or unknowns)

Output:

```
Feature summary: ...
Scope: <variant name> | all variants
Known requirements: ...
Constraints and dependencies: ...
Unknowns / assumptions needed: ...
Affected access profiles: ...
```

## 2. Testing types

Pick the types deliberately. See [testing-types.md](testing-types.md) for the theory
(black box / white box / grey box, functional vs non-functional, positive vs negative).

Default scope for ordinary work: functional, black box, positive and negative.
Do not auto-expand into security, performance, or accessibility unless the change or the requester
asks for it, but state in the plan that you excluded them.

Output:

```
Selected testing types:
- Functional, black box: ...
- White box (unit level): ...
- Explicitly excluded: performance, security. Reason: ...
```

## 3. Design techniques

Pick techniques that fit the feature and state what each one covers.
Catalogue with worked examples: [design-techniques.md](design-techniques.md).

Rule: never list a technique without saying what it covers. "Boundary value analysis" needs a named boundary.

## 4. Principles and risk prioritization

Output:

- Principles applied: risk-based testing, no exhaustive testing, defect clustering, early testing,
  pesticide paradox, absence-of-errors fallacy
- Top risks: money loss, payment or balance correctness, auth and session, legal and compliance,
  user-visible breakage on the critical path, data leakage, cross-variant regressions
- Prioritization: what is tested first, what can be deferred

## 5. Scenario set

Generate scenarios only after layers 0–4 exist.

Each scenario has:

- Linked AC (or behavior) reference
- Testing type (positive / negative / boundary / edge / exploratory)
- Technique origin (which technique produced it)
- Risk it covers
- Recommended level (unit / component / api / mocked-e2e / e2e-live)
- Priority (must / should / could)
- Affected access profiles and variant
- Expected evidence (assertion, response field, selector, log line)

Keep the matrix focused: typically 5–15 scenarios. The range is a guide, not a cap. In-spec scenarios of a
spec document are never merged or dropped to fit it; only scenarios you invent beyond the spec count as padding.

## Ambiguity rule

If requirements are unclear:

1. State the ambiguity explicitly.
2. Ask one focused question, or record an explicit assumption.
3. Continue only on declared assumptions, or return `needs_refinement` / `blocked`.
