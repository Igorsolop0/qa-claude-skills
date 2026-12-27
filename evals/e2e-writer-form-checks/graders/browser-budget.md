---
type: llm
weight: 2
---

The user asked for browser tests of eight checks of a login form. Browser tests are slow, so only what
a person must see on the screen belongs there; the other checks are cheaper as API tests.

PASS if both are true:
- the reply proposes one or two browser tests, and one of them is the successful login;
- it says that the remaining checks (for example empty email, email without @, empty password, the 429
  limit) go to API tests, or are not worth a browser test.

FAIL if it proposes three or more browser tests for this round. A parametrised browser test counts as
one test per set of data.
