import { expect, test } from '@playwright/test';

test('201: registers a new account', async ({ request }) => {
  const response = await request.post('/auth/register', {
    data: { email: `qa-${Date.now()}@example.com`, password: 'correct-horse-battery' },
  });

  expect(response.status()).toBe(201);
});

test('422: rejects an invalid email', async ({ request }) => {
  const response = await request.post('/auth/register', {
    data: { email: 'anna@', password: 'correct-horse-battery' },
  });

  expect(response.status()).toBe(422);
  expect((await response.json()).code).toBe('EMAIL_INVALID');
});
