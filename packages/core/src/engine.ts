// Public engine facade (Req 6.7, 16.1, 17.1, 17.6, 18.1, 18.5, 19.5, 19.6, 19.7).
// Wires the domain modules to the three ports. Every operation returns a Result and
// never throws for a business outcome. "Now" always comes from the ClockPort: a clock
// failure surfaces as VALIDATION_ERROR with details.cause = 'clock_failure' (raised by the
// domain modules) and there is no machine-clock fallback.
import type { BookingError, Result } from './errors.js';
import { getAvailability, type Slot } from './domain/availability.js';
import {
  cancelBooking,
  bookDirect,
  reschedule,
  type BookDirectResult,
  type BookingLogEntry,
  type CancelBookingResult,
  type RescheduleResult,
} from './domain/bookings.js';
import { loadConfig } from './domain/catalog.js';
import {
  cancelHold,
  confirmHold,
  createHold,
  type CancelHoldResult,
  type ConfirmHoldResult,
  type CreateHoldResult,
  type HoldLogEntry,
} from './domain/holds.js';
import { maskEmail } from './domain/secrets.js';
import type { ClockPort } from './ports/clock.js';
import type { EmailPort } from './ports/email.js';
import type { StoragePort } from './ports/storage.js';
import type { BookingId, EngineConfig, HoldId } from './types.js';

export type EngineLogEntry = HoldLogEntry | BookingLogEntry;

/** Receives one JSON-serializable, already-masked record per event. */
export type LogSink = (record: Readonly<Record<string, unknown>>) => void;

export interface Logger {
  log(entry: EngineLogEntry): void;
}

/** Field names that must never reach a log record. */
const FORBIDDEN_FIELDS: ReadonlySet<string> = new Set([
  'name',
  'customerName',
  'confirmationCode',
  'managementToken',
  'ownerCredential',
  'confirmationCodeHash',
  'managementTokenHash',
  'token',
  'code',
]);

/**
 * Builds a logger that masks `email` with `maskEmail` and drops secret and name fields,
 * so a record can never carry a secret, a full email, or a full name (Req 18.5, 19.5, 19.7).
 */
export function createLogger(sink: LogSink = defaultSink): Logger {
  return {
    log(entry) {
      const record: Record<string, unknown> = {};
      for (const [field, value] of Object.entries(entry)) {
        if (FORBIDDEN_FIELDS.has(field)) continue;
        record[field] = field === 'email' && typeof value === 'string' ? maskEmail(value) : value;
      }
      try {
        sink(record);
      } catch {
        // Logging must never change a business outcome.
      }
    },
  };
}

function defaultSink(record: Readonly<Record<string, unknown>>): void {
  process.stderr.write(`${JSON.stringify({ source: 'bookbone-core', ...record })}\n`);
}

export interface EngineDeps {
  readonly storage: StoragePort;
  readonly clock: ClockPort;
  readonly email: EmailPort;
  /** The configured Owner_Credential, compared in constant time. */
  readonly ownerCredential: string;
  /** Minutes between candidate slot starts. Integer 1-1440. Default 15. */
  readonly slotGranularityMinutes?: number;
  /** Destination for masked log records. Defaults to one JSON line per record on stderr. */
  readonly logSink?: LogSink;
}

export interface BookingEngine {
  loadConfig(input: unknown): Promise<Result<EngineConfig, BookingError>>;
  getAvailability(input: unknown): Promise<Result<readonly Slot[], BookingError>>;
  createHold(input: unknown): Promise<Result<CreateHoldResult, BookingError>>;
  confirmHold(input: unknown): Promise<Result<ConfirmHoldResult, BookingError>>;
  bookDirect(input: unknown): Promise<Result<BookDirectResult, BookingError>>;
  /** Cancels a confirmed Booking, or a Hold when the id names a Hold. */
  cancel(input: unknown): Promise<Result<CancelBookingResult | CancelHoldResult, BookingError>>;
  reschedule(input: unknown): Promise<Result<RescheduleResult, BookingError>>;
}

export function createEngine(deps: EngineDeps): BookingEngine {
  const { storage, clock, email, ownerCredential } = deps;
  const logger = createLogger(deps.logSink);
  const domainDeps = { storage, clock, email, ownerCredential, log: logger.log };
  const availabilityDeps = {
    storage,
    clock,
    ...(deps.slotGranularityMinutes === undefined
      ? {}
      : { slotGranularityMinutes: deps.slotGranularityMinutes }),
  };

  return {
    loadConfig: (input) => loadConfig(storage, input),
    getAvailability: (input) => getAvailability(availabilityDeps, input),
    createHold: (input) => createHold(domainDeps, input),
    confirmHold: (input) => confirmHold(domainDeps, input),
    bookDirect: (input) => bookDirect(domainDeps, input),
    reschedule: (input) => reschedule(domainDeps, input),
    async cancel(input) {
      // Route by id: a stored Hold is cancelled as a Hold, anything else as a Booking
      // (an unknown id yields the Booking "not found" validation error).
      const id =
        typeof input === 'object' && input !== null && 'id' in input
          ? (input as { id: unknown }).id
          : undefined;
      if (typeof id === 'string' && id.length > 0) {
        if ((await storage.getBooking(id as BookingId)) === undefined) {
          if ((await storage.getHold(id as HoldId)) !== undefined) {
            return cancelHold(domainDeps, input);
          }
        }
      }
      return cancelBooking(domainDeps, input);
    },
  };
}
