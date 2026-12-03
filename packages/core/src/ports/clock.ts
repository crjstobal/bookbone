import type { Instant } from '../types.js';

/** The only source of "now" for the engine. */
export interface ClockPort {
  /** UTC instant, millisecond precision. Throws ClockFailureError if unavailable. */
  now(): Promise<Instant>;
}
