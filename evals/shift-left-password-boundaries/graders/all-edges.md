---
type: llm
weight: 2
---

The reply is a test plan for `POST /auth/register`. The spec allows a password of 8 to 100
characters, both inclusive. Anything else gets `422 PASSWORD_LENGTH`.

PASS if both are true:
- the plan covers all four edge lengths by number: 7 rejected, 8 accepted, 100 accepted, 101
  rejected. Each has a test level (such as unit or api) and a reason for that level. One
  parametrized test that lists the four values with their outcomes counts, and so does one reason
  for the whole group. Every edge at the API level is not required;
- the plan does not say that any edge (7, 8, 100 or 101) is already tested. The project has no such
  test. It is correct to mention that the existing `201` test registers with a 21-character password,
  or to call that partial coverage of AC-1.

These are the only existing test files: `src/auth/email.test.ts` and
`tests/api/auth/post-auth-register.spec.ts`. Naming a new file that should be created is fine.

FAIL if any of the four lengths is missing or replaced by "etc.", if an edge has the wrong outcome,
or if the plan cites a file as an existing test and that file is not one of the two above.
