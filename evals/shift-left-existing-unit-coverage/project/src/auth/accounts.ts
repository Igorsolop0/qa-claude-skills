import { randomUUID } from 'node:crypto';

export type Account = { id: string; email: string };

const accounts = new Map<string, Account>();

export async function createAccount(email: string, _password: string): Promise<Account> {
  const account = { id: randomUUID(), email };
  accounts.set(email, account);
  return account;
}
