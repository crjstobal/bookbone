import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MemoryStorageAdapter } from '../adapters/memory-storage.js';
import { createEngine } from '../engine.js';
import type { EmailMessage } from '../ports/email.js';
import { customerArb, ownerCredentialArb } from '../test/arbitraries/index.js';
import type { Instant } from '../types.js';
import {
  CONFIRMATION_CODE_LENGTH,
  constantTimeEquals,
  generateConfirmationCode,
  generateManagementToken,
  hashSecret,
  maskEmail,
  verifyOwnerCredential,
  verifySecret,
} from './secrets.js';

describe('secrets', () => {
  it('generates codes of the expected shape', () => {
    expect(generateConfirmationCode()).toMatch(
      new RegExp(`^[A-Z2-9]{${CONFIRMATION_CODE_LENGTH}}$`),
    );
  });

  it('generates tokens with at least 128 bits, distinct per call', () => {
    const t = generateManagementToken();
    expect(Buffer.from(t, 'base64url').length).toBeGreaterThanOrEqual(16);
    expect(generateManagementToken()).not.toBe(t);
  });

  it('hashes deterministically without exposing the secret', () => {
    const h = hashSecret('ABCD2345');
    expect(h).toBe(hashSecret('ABCD2345'));
    expect(h).not.toContain('ABCD2345');
    expect(h).not.toBe(hashSecret('ABCD2346'));
  });

  it('verifies secrets and owner credentials', () => {
    expect(verifySecret('abc', hashSecret('abc'))).toBe(true);
    expect(verifySecret('abd', hashSecret('abc'))).toBe(false);
    expect(verifyOwnerCredential('s3cret', 's3cret')).toBe(true);
    expect(verifyOwnerCredential('s3cre', 's3cret')).toBe(false);
    expect(constantTimeEquals('', '')).toBe(true);
  });

  it('masks emails', () => {
    expect(maskEmail('abcdef@example.com')).toBe('ab***@example.com');
    expect(maskEmail('a@example.com')).toBe('a***@example.com');
    expect(maskEmail('nope')).toBe('***');
  });
});

const config = {
  businessTimeZone: 'Europe/Madrid',
  staff: [
    {
      id: 'a',
      capacity: 1,
      workingHours: [{ dayOfWeek: 1, startLocalTime: '09:00', endLocalTime: '17:00' }],
      timeOff: [],
    },
  ],
  services: [{ id: 's', durationMinutes: 30, bufferMinutes: 0, eligibleStaff: ['a'] }],
  holidays: [],
  minimumLeadTimeMinutes: 0,
  holdDurationMinutes: 10,
  maxConfirmationAttempts: 5,
  idempotencyKeyRetentionMinutes: 1440,
};
const fakeClock = { now: () => Promise.resolve('2026-06-01T05:00:00Z' as Instant) };
const followUpArb = fc.array(fc.constantFrom('replayConfirm', 'retryConfirm', 'cancel'), {
  maxLength: 4,
});

describe('Feature: booking-engine-core, Property 9: Secrets and customer PII never leak outside their issuing response', () => {
  /**
   * **Validates: Requirements 7.4, 7.13, 8.8, 8.9, 8.14, 8.16, 8.17, 9.4, 14.12, 18.5, 18.7, 19.4, 19.5, 19.7**
   */
  it('keeps secrets in the issuing response and PII out of logs and notices', async () => {
    await fc.assert(
      fc.asyncProperty(
        customerArb,
        ownerCredentialArb,
        fc.boolean(),
        followUpArb,
        async (customer, owner, failNotices, followUps) => {
          const logs: unknown[] = [];
          const emails: EmailMessage[] = [];
          const email = {
            send: (m: EmailMessage) => {
              emails.push(m);
              return Promise.resolve(
                failNotices && m.subject !== 'Your confirmation code'
                  ? { delivered: false as const, reason: 'forced' }
                  : { delivered: true as const },
              );
            },
          };
          const storage = new MemoryStorageAdapter();
          const engine = createEngine({
            storage,
            clock: fakeClock,
            email,
            ownerCredential: owner,
            logSink: (r) => logs.push(r),
          });
          expect((await engine.loadConfig(config)).ok).toBe(true);
          const hold = await engine.createHold({
            serviceSequence: ['s'],
            start: '2026-06-01T07:00:00Z',
            staffAssignments: ['a'],
            customer,
            idempotencyKey: 'k-hold',
          });
          if (!hold.ok) throw new Error('hold failed');
          const holdMail = emails.find((m) => m.subject === 'Your confirmation code');
          const code = /code is ([A-Z2-9]{8})/.exec(holdMail?.body ?? '')?.[1];
          if (code === undefined) throw new Error('no code issued');

          const confirmed = await engine.confirmHold({
            holdId: hold.value.holdId,
            confirmationCode: code,
            idempotencyKey: 'k-confirm',
          });
          if (!confirmed.ok) throw new Error('confirm failed');
          const token = confirmed.value.managementToken;
          if (token === undefined) throw new Error('no token issued');

          const responses: unknown[] = [JSON.stringify(hold)];
          for (const step of followUps) {
            if (step === 'replayConfirm') {
              const r = await engine.confirmHold({
                holdId: hold.value.holdId,
                confirmationCode: code,
                idempotencyKey: 'k-confirm',
              });
              responses.push(r);
              if (r.ok) expect(r.value.managementToken).toBeUndefined();
            } else if (step === 'retryConfirm') {
              responses.push(
                await engine.confirmHold({
                  holdId: hold.value.holdId,
                  confirmationCode: code,
                  idempotencyKey: `k-retry-${responses.length}`,
                }),
              );
            } else {
              responses.push(
                await engine.cancel({
                  id: confirmed.value.bookingId,
                  managementToken: token,
                  idempotencyKey: 'k-cancel',
                }),
              );
            }
          }

          const secrets = [code, token, owner];
          const pii = [customer.name, customer.email];
          const mustBeClean = (text: string, needles: string[]): void => {
            for (const n of needles) expect(text).not.toContain(n);
          };
          // Logs and notice emails (everything except the hold email that issues the code).
          mustBeClean(JSON.stringify(logs), [...secrets, ...pii]);
          for (const m of emails.filter((e) => e !== holdMail)) {
            mustBeClean(`${m.subject}\n${m.body}`, [...secrets, customer.name, customer.email]);
          }
          // Later responses never repeat the secrets.
          mustBeClean(JSON.stringify(responses), secrets);
          // Stored representations are hash-shaped and non-reversible by equality.
          const storedHold = await storage.getHold(hold.value.holdId);
          const storedBooking = await storage.getBooking(confirmed.value.bookingId);
          const record = await storage.getIdempotencyRecord('k-confirm' as never);
          expect(storedHold?.confirmationCodeHash).not.toBe(code);
          // Cancellation clears the stored hash; otherwise it is the SHA-256 digest.
          const stored = storedBooking?.managementTokenHash;
          if (followUps.includes('cancel')) expect(['', hashSecret(token)]).toContain(stored);
          else expect(stored).toBe(hashSecret(token));
          if (stored !== '') expect(stored).toMatch(/^[0-9a-f]{64}$/);
          expect(stored).not.toBe(token);
          mustBeClean(JSON.stringify(storedHold), secrets);
          mustBeClean(JSON.stringify(storedBooking), secrets);
          mustBeClean(JSON.stringify(record ?? null), secrets);
        },
      ),
      { numRuns: 100 },
    );
  });
});
