const MIN_LENGTH = 8;
const MAX_LENGTH = 100;

export function checkPassword(password: string): 'PASSWORD_LENGTH' | null {
  const length = [...password].length;
  return length < MIN_LENGTH || length > MAX_LENGTH ? 'PASSWORD_LENGTH' : null;
}
