import { describe, expect, it } from 'vitest';
import { checkPassword } from '../password';

describe('checkPassword', () => {
  it('validates the password length', () => {
    expect(checkPassword('a'.repeat(7))).toBe('PASSWORD_LENGTH');
  });
});
