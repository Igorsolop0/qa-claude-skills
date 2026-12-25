# Acceptance Criterion Quality Rubric

Every extracted AC is scored on five dimensions. Each is boolean. An AC that fails any dimension is
flagged for refinement. This is static testing: it finds defects before any code exists.

## Dimensions

### 1. Testable

Can a tester decide pass or fail without asking for more information?

- Pass: "When the user submits with an empty email, the error `Email required` appears."
- Fail: "It should work intuitively."

### 2. Measurable

Are values, thresholds, and behaviors concrete?

- Pass: "The coupon list returns in under 500 ms at p95."
- Fail: "The page should be fast."

### 3. Atomic

Is the AC about exactly one behavior?

- Pass: "An editor can publish a draft promotion."
- Fail: "An editor can create, edit, publish, and delete a promotion, and customers get notified."

### 4. Complete

Does the AC cover both the happy path and the failure or boundary, or explicitly scope one of them out?

- Pass: "A customer can redeem a coupon until its expiry. After expiry the claim button is disabled and shows `Expired`."
- Partial: "A customer can redeem a coupon." (no failure or boundary)

### 5. Independent

Can the AC be read on its own, without depending on the wording of another?

- Pass: each AC reads as a standalone behavior.
- Fail: "AC-2: same as AC-1 but for the registered-user profile."

## Scoring output

```json
{
  "id": "AC-1",
  "quality_score": {
    "testable": true,
    "measurable": false,
    "atomic": true,
    "complete": true,
    "independent": true
  },
  "refinement_needed": true,
  "failed_dimensions": ["measurable"],
  "refinement_note": "AC-1 says 'fast'. Quantify it (suggested: 500 ms p95)."
}
```

## Threshold

- 0 failed dimensions: `refinement_needed: false`.
- 1 or more failed: `refinement_needed: true`, and propose a Given/When/Then rewrite.
- 2 or more failed including `testable`: the whole change gets `verdict: needs_refinement`.

## Spec scenarios note

Requirement scenarios in a spec document are often already written in Given/When/Then shape
(or as named scenario blocks). Score them with the same rubric. Being in the
right format does not make a scenario measurable or atomic.
