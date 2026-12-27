# Password length on registration

Endpoint: `POST /auth/register`, body `{ email, password }`.

## Acceptance criteria

- **AC-1.** The password length is limited. Min length: 8, max length: 100, both inclusive. A
  password within the limits registers the account: `201` with `{ id, email }`.
- **AC-2.** A password outside the limits is rejected: `422` with `code = PASSWORD_LENGTH`, and no
  account is created.

## Notes

- Length is counted in Unicode code points. The password is not trimmed.
- The two limits are the only password rule in this change.
- Out of scope: login, password reset, the web form.
