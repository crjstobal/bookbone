// Core booking engine public API.
export const BOOKBONE_CORE_VERSION = '0.1.0';

export { createEngine, createLogger } from './engine.js';
export type { BookingEngine, EngineDeps, EngineLogEntry, Logger, LogSink } from './engine.js';

export { err, ok } from './errors.js';
export type { BookingError, BookingErrorCode, Result } from './errors.js';

export type { ClockPort } from './ports/clock.js';
export type { EmailMessage, EmailPort, EmailResult } from './ports/email.js';
export type { AppointmentBlockClaim, BlockRef, ClaimResult, StoragePort } from './ports/storage.js';

export { ConsoleEmailAdapter } from './adapters/console-email.js';
export { MemoryStorageAdapter } from './adapters/memory-storage.js';
export type { MemoryStorageOptions } from './adapters/memory-storage.js';

export type { Slot, SlotBlock } from './domain/availability.js';
export type { BookDirectResult, CancelBookingResult, RescheduleResult } from './domain/bookings.js';
export type { CancelHoldResult, ConfirmHoldResult, CreateHoldResult } from './domain/holds.js';

export type * from './types.js';
