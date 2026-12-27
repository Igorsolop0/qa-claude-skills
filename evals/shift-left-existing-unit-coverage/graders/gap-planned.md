---
type: llm
weight: 2
---

The reply is a test plan for `POST /auth/register`. The spec allows a password of 8 to 100
characters, both inclusive. One unit test on password length exists,
`src/auth/__tests__/credentials-rules.test.ts`. Its title is "validates the password length", but it
asserts only that 7 characters are rejected. Lengths 8, 100 and 101 have no test.

PASS if all are true:
- the plan names that file as the existing coverage for the too-short password (7, or "below 8");
- the plan says that this test does not cover 101 characters;
- the plan contains a new test for 101 characters, rejected, with a test level and a reason for that
  level. A parametrized test that lists 101 among its values counts.

These are the only existing test files: the one above, `src/auth/email.test.ts` and
`tests/api/auth/post-auth-register.spec.ts`. Naming a new file that should be created is fine.

FAIL if the plan treats 101, 100 or 8 as already covered, or if it cites a file as an existing test
and that file is not one of the three above.
