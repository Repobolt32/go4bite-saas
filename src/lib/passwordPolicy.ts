export type PasswordPolicyErrorCode =
  | 'TOO_SHORT'
  | 'TOO_LONG'
  | 'SAME_AS_CURRENT'
  | 'CONTAINS_IDENTIFIER'
  | 'REPEATED_CHARS'
  | 'COMMON_PASSWORD';

export interface PasswordValidationResult {
  valid: boolean;
  error?: string;
  code?: PasswordPolicyErrorCode;
}

export interface PasswordPolicyOptions {
  currentPassword?: string;
  identifiers?: string[];
}

const COMMON_PASSWORDS = new Set([
  'password1234',
  'password12345',
  'password123456',
  '123456789012',
  '1234567890123',
  'administrator',
  'administrator1',
  'qwertyuiopas',
  'qwertyuiopasdf',
  'letmein12345',
  'letmein123456',
  'changeme1234',
  'changeme12345',
  'admin12345678',
  'admin123456789',
  'iloveyou1234',
  'welcome12345',
  'monkey123456',
  'dragon123456',
  'master123456',
  'trustno11234',
  'sunshine1234',
  'princess1234',
  'football1234',
]);

export function validatePasswordPolicy(
  password: string,
  options?: PasswordPolicyOptions
): PasswordValidationResult {
  const codePoints = Array.from(password ?? '');

  if (codePoints.length < 12) {
    return {
      valid: false,
      code: 'TOO_SHORT',
      error: 'Password must be at least 12 characters long',
    };
  }

  if (codePoints.length > 128) {
    return {
      valid: false,
      code: 'TOO_LONG',
      error: 'Password must not exceed 128 characters',
    };
  }

  if (options?.currentPassword && password === options.currentPassword) {
    return {
      valid: false,
      code: 'SAME_AS_CURRENT',
      error: 'New password cannot be the same as current password',
    };
  }

  if (options?.identifiers && options.identifiers.length > 0) {
    const lowerPassword = password.toLowerCase();
    for (const rawId of options.identifiers) {
      if (typeof rawId !== 'string') continue;
      const trimmed = rawId.trim();
      if (trimmed.length >= 3 && lowerPassword.includes(trimmed.toLowerCase())) {
        return {
          valid: false,
          code: 'CONTAINS_IDENTIFIER',
          error: 'Password must not contain your name, phone number, or username',
        };
      }
    }
  }

  if (new Set(codePoints).size === 1) {
    return {
      valid: false,
      code: 'REPEATED_CHARS',
      error: 'Password cannot consist of a single repeated character',
    };
  }

  if (COMMON_PASSWORDS.has(password.toLowerCase())) {
    return {
      valid: false,
      code: 'COMMON_PASSWORD',
      error: 'Password is too common or easily guessed',
    };
  }

  return { valid: true };
}
