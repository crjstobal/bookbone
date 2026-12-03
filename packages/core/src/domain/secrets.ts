// Secret generation, hashing, and constant-time comparison (Req 7.13, 8.8, 8.14-8.17, 9.4, 16.13, 18.5, 19.5).
// Plaintext secrets exist only transiently; only `hashSecret` output is ever stored.
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

/** Unambiguous uppercase alphabet (no 0/O, 1/I/L), 31 symbols. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const CONFIRMATION_CODE_LENGTH = 8;
/** 32 bytes = 256 bits, above the 128-bit minimum (Req 8.14). */
export const MANAGEMENT_TOKEN_BYTES = 32;

/** Generates a single-use Confirmation_Code from a CSPRNG (uniform, no modulo bias). */
export function generateConfirmationCode(): string {
  let code = '';
  for (let i = 0; i < CONFIRMATION_CODE_LENGTH; i++) {
    code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  }
  return code;
}

/** Generates a Management_Token (base64url), independent of any Confirmation_Code (Req 8.14). */
export function generateManagementToken(): string {
  return randomBytes(MANAGEMENT_TOKEN_BYTES).toString('base64url');
}

/** Non-reversible SHA-256 digest (hex) of a secret, safe to store. */
export function hashSecret(secret: string): string {
  return createHash('sha256').update('bookbone:secret:v1\0').update(secret, 'utf8').digest('hex');
}

/** Constant-time equality for two strings of any length. */
export function constantTimeEquals(a: string, b: string): boolean {
  // Hash both sides first so buffers have equal length and length is not leaked.
  const da = createHash('sha256').update(a, 'utf8').digest();
  const db = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(da, db);
}

/** Constant-time check of a presented secret against a stored hash. */
export function verifySecret(presented: string, storedHash: string): boolean {
  return constantTimeEquals(hashSecret(presented), storedHash);
}

/** Constant-time check of a presented Owner_Credential against the configured one. */
export function verifyOwnerCredential(presented: string, configured: string): boolean {
  return constantTimeEquals(presented, configured);
}

/** Log-safe email: at most 2 visible local-part chars plus the full domain, e.g. "ab***@example.com". */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at < 0) return '***';
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  return `${Array.from(local).slice(0, 2).join('')}***@${domain}`;
}
