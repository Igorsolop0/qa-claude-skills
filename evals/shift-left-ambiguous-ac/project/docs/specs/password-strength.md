# Strong password on registration

Endpoint: `POST /auth/register`, body `{ email, password }`.

## Acceptance criteria

- **AC-1.** The password must be strong.
- **AC-2.** A password that is not strong is rejected.

## Notes

- Out of scope: login, password reset, the web form.
