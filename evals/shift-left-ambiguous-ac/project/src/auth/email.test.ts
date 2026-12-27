import { describe, expect, it } from 'vitest';
import { isValidEmail } from './email';

describe('isValidEmail', () => {
  it('accepts a normal address', () => {
    expect(isValidEmail('anna@example.com')).toBe(true);
  });

  it('rejects an address without a domain', () => {
    expect(isValidEmail('anna@')).toBe(false);
  });
});
