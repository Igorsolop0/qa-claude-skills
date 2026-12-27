import { createAccount } from './accounts';
import { isValidEmail } from './email';

type Reply = { status: number; body: unknown };

/** POST /auth/register */
export async function register(input: { email: string; password: string }): Promise<Reply> {
  if (!isValidEmail(input.email)) {
    return { status: 422, body: { code: 'EMAIL_INVALID', message: 'Email is not valid' } };
  }

  const account = await createAccount(input.email, input.password);
  return { status: 201, body: { id: account.id, email: account.email } };
}
