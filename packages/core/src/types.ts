// Branded primitives keep ids/instants from being mixed up at compile time.
type Brand<T, B extends string> = T & { readonly __brand: B };

/** ISO 8601 with explicit UTC offset, e.g. "2026-03-29T01:30:00Z". */
export type Instant = Brand<string, 'Instant'>;
/** IANA time zone name, e.g. "Europe/Madrid". */
export type IanaZone = Brand<string, 'IanaZone'>;
export type ServiceId = Brand<string, 'ServiceId'>;
export type StaffMemberId = Brand<string, 'StaffMemberId'>;
export type HoldId = Brand<string, 'HoldId'>;
export type BookingId = Brand<string, 'BookingId'>;
export type IdempotencyKey = Brand<string, 'IdempotencyKey'>;

export interface Service {
  /** 1-64 chars, unique. */
  readonly id: ServiceId;
  /** Integer, 1-1440. */
  readonly durationMinutes: number;
  /** Integer, 0-1440. */
  readonly bufferMinutes: number;
  /** 1-100 entries, no duplicates. */
  readonly eligibleStaff: readonly StaffMemberId[];
}

export interface WorkingHoursRule {
  readonly dayOfWeek: 0 | 1 | 2 | 3 | 4 | 5 | 6;
  /** "HH:mm", interpreted in the business time zone. */
  readonly startLocalTime: string;
  /** "HH:mm", strictly after startLocalTime. */
  readonly endLocalTime: string;
}

/** Local dates, inclusive. */
export interface TimeOffRange {
  readonly startDate: string;
  readonly endDate: string;
}

export interface StaffMember {
  /** 1-64 chars, unique. */
  readonly id: StaffMemberId;
  /** Always 1 (ADR 0002). */
  readonly capacity: 1;
  readonly workingHours: readonly WorkingHoursRule[];
  readonly timeOff: readonly TimeOffRange[];
}

export interface Holiday {
  /** Local date. */
  readonly date: string;
}

export interface EngineConfig {
  readonly businessTimeZone: IanaZone;
  readonly services: readonly Service[];
  readonly staff: readonly StaffMember[];
  readonly holidays: readonly Holiday[];
  /** 0-525600. */
  readonly minimumLeadTimeMinutes: number;
  /** 1-1440. */
  readonly holdDurationMinutes: number;
  /** 1-100, default 5. */
  readonly maxConfirmationAttempts: number;
  /** 0-525600, optional. */
  readonly cancellationDeadlineMinutes?: number;
  /** 1-10080. */
  readonly idempotencyKeyRetentionMinutes: number;
}

export type BookingStatus = 'held' | 'confirmed' | 'cancelled' | 'expired';

export interface AppointmentBlock {
  readonly staffMemberId: StaffMemberId;
  readonly start: Instant;
  readonly end: Instant;
}

export interface Customer {
  /** 1-100 chars. */
  readonly name: string;
  /** 3-254 chars. */
  readonly email: string;
}

export interface Hold {
  readonly id: HoldId;
  readonly serviceSequence: readonly ServiceId[];
  readonly blocks: readonly AppointmentBlock[];
  readonly customer: Customer;
  readonly status: BookingStatus;
  readonly createdAt: Instant;
  readonly expiresAt: Instant;
  /** Non-reversible derived value. */
  readonly confirmationCodeHash: string;
  readonly failedAttempts: number;
}

export interface Booking {
  readonly id: BookingId;
  readonly serviceSequence: readonly ServiceId[];
  readonly blocks: readonly AppointmentBlock[];
  readonly customer: Customer;
  /** 'confirmed' | 'cancelled'. */
  readonly status: BookingStatus;
  /** Non-reversible derived value. */
  readonly managementTokenHash: string;
}

export interface IdempotencyRecord {
  readonly key: IdempotencyKey;
  /** Hash of the normalized request payload. */
  readonly payloadDigest: string;
  /** Stored success or BookingError, secrets stripped. */
  readonly result: unknown;
  readonly tokenAlreadyIssued: boolean;
  readonly storedAt: Instant;
}
