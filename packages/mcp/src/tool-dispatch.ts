// Tool dispatcher: validates a tool call, calls the public BookingEngine facade, maps the
// Result to a tool output or a ToolError. SDK-independent: no MCP SDK import. It never reads
// storage, never synthesizes an idempotencyKey and never compares an Owner_Key itself.
import type { AppointmentBlock, BookingEngine, BookingError, Result, Slot } from '@bookbone/core';
import type { LoadedConfig } from './config-loader.js';
import {
  internalError,
  invalidInputError,
  mapEngineError,
  type AlternativeSlot,
  type ToolError,
} from './error-mapping.js';
import { logToolCall } from './logging.js';
import {
  TOOL_REGISTRY,
  type BookAsOwnerInput,
  type CancelAsOwnerInput,
  type CancelBookingInput,
  type ConfirmBookingInput,
  type ConfirmHoldAsOwnerInput,
  type CreateBookingInput,
  type GetAvailabilityInput,
  type RescheduleAsOwnerInput,
  type RescheduleBookingInput,
} from './tool-registry.js';

export type ToolOutput = Readonly<Record<string, unknown>>;

export type ToolOutcome =
  | { readonly ok: true; readonly value: ToolOutput }
  | { readonly ok: false; readonly error: ToolError };

export interface DispatchContext {
  readonly engine: BookingEngine;
  /** Kept at startup; `list_services` is built from it. */
  readonly config: LoadedConfig;
}

const DEFAULT_LIMIT = 50;
const MAX_ALTERNATIVES = 5;
const ALTERNATIVE_WINDOW_DAYS = 6;

// ---------------------------------------------------------------------------
// Time helpers (Intl only; the engine has already validated the local time)
// ---------------------------------------------------------------------------

const OFFSET_RE = /(?:Z|[+-]\d{2}(?::?\d{2})?)$/i;
const LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/;

function hasOffset(start: string): boolean {
  // Only look after the time part so the date's own hyphens never match.
  const t = start.search(/[T ]/);
  return t >= 0 && OFFSET_RE.test(start.slice(t));
}

function zoneOffsetMs(epochMs: number, zone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(new Date(epochMs));
  const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  );
  return asUtc - Math.floor(epochMs / 1000) * 1000;
}

/** Epoch ms for a start string: exact when it has an offset, else business-local. */
function resolveStartMs(start: string, zone: string): number | undefined {
  if (hasOffset(start)) {
    const ms = Date.parse(start);
    return Number.isNaN(ms) ? undefined : ms;
  }
  const m = LOCAL_RE.exec(start);
  if (!m) return undefined;
  const asUtc = Date.UTC(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6] ?? 0),
  );
  // Two passes settle the offset around a DST change for any time that exists.
  const first = asUtc - zoneOffsetMs(asUtc, zone);
  return asUtc - zoneOffsetMs(first, zone);
}

function localDate(epochMs: number, zone: string): string {
  const shifted = new Date(epochMs + zoneOffsetMs(epochMs, zone));
  return shifted.toISOString().slice(0, 10);
}

function addDaysIso(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const iso = (ms: number): string => new Date(ms).toISOString();

// ---------------------------------------------------------------------------
// Output builders
// ---------------------------------------------------------------------------

function slotOut(slot: Slot): ToolOutput {
  return {
    start: slot.start,
    end: slot.end,
    businessTimeZone: slot.businessTimeZone,
    staffAssignments: slot.blocks.map((b) => b.staffMemberId),
  };
}

/**
 * End of the last service Duration, without its trailing Buffer, as `get_availability` reports it.
 * The engine returns blocks whose end includes the Buffer and does not name the services, so the
 * last service is matched by block length and eligible staff. When no service matches, the block end is returned.
 */
function unbufferedEnd(
  ctx: DispatchContext,
  blocks: readonly AppointmentBlock[],
): string | undefined {
  const last = blocks[blocks.length - 1];
  if (last === undefined) return undefined;
  const lengthMinutes = (Date.parse(last.end) - Date.parse(last.start)) / 60_000;
  const match = ctx.config.engineConfig.services.find(
    (svc) =>
      svc.durationMinutes + svc.bufferMinutes === lengthMinutes &&
      svc.eligibleStaff.includes(last.staffMemberId),
  );
  // Same format as the engine instants (no milliseconds), so it equals the slot end.
  return iso(Date.parse(last.end) - (match?.bufferMinutes ?? 0) * 60_000).replace('.000Z', 'Z');
}
function listServices(config: LoadedConfig): ToolOutput {
  const { engineConfig, catalogPresentation } = config;
  return {
    businessTimeZone: engineConfig.businessTimeZone,
    services: engineConfig.services.map((s) => {
      const p = catalogPresentation?.services[s.id];
      return {
        id: s.id,
        durationMinutes: s.durationMinutes,
        bufferMinutes: s.bufferMinutes,
        staffMemberIds: [...s.eligibleStaff],
        ...(p === undefined
          ? {}
          : {
              displayName: p.displayName,
              description: p.shortDescription,
              // Not every business shows a price (the restaurant example has none).
              ...(p.displayPrice === undefined
                ? {}
                : { displayPrice: `${p.displayPrice.amount} ${p.displayPrice.currency}` }),
            }),
      };
    }),
    staff: engineConfig.staff.map((m) => {
      const p = catalogPresentation?.staff[m.id];
      return { id: m.id, ...(p === undefined ? {} : { displayName: p.displayName }) };
    }),
  };
}

function confirmOut(r: {
  bookingId: string;
  status: 'confirmed';
  managementToken?: string;
  managementTokenAlreadyIssued?: true;
}): ToolOutput {
  const base = { bookingId: r.bookingId, status: r.status };
  if (r.managementToken !== undefined) {
    return {
      ...base,
      managementToken: r.managementToken,
      nextStep:
        'Give the management token to the Customer now and tell them it is needed to cancel or reschedule and cannot be shown again.',
    };
  }
  if (r.managementTokenAlreadyIssued === true) {
    return {
      ...base,
      managementTokenAlreadyIssued: true,
      nextStep:
        'This booking was already confirmed and its management token was shown earlier. It cannot be shown again.',
    };
  }
  return base;
}

// ---------------------------------------------------------------------------
// Alternatives (best effort, only after SLOT_UNAVAILABLE on create/book-as-owner)
// ---------------------------------------------------------------------------

async function findAlternatives(
  ctx: DispatchContext,
  input: CreateBookingInput,
): Promise<readonly AlternativeSlot[] | undefined> {
  try {
    const zone = ctx.config.engineConfig.businessTimeZone;
    const requested = resolveStartMs(input.start, zone);
    if (requested === undefined) return undefined;
    const startDate = localDate(requested, zone);
    const result = await ctx.engine.getAvailability({
      serviceSequence: input.serviceSequence,
      startDate,
      endDate: addDaysIso(startDate, ALTERNATIVE_WINDOW_DAYS),
    });
    if (!result.ok) return undefined;
    return [...result.value]
      .sort(
        (a, b) =>
          Math.abs(Date.parse(a.start) - requested) - Math.abs(Date.parse(b.start) - requested),
      )
      .slice(0, MAX_ALTERNATIVES)
      .map((s) => ({
        start: s.start,
        end: s.end,
        staffMemberId: s.staffMemberId,
        businessTimeZone: s.businessTimeZone,
      }));
  } catch {
    return undefined;
  }
}

async function bookingFailure(
  ctx: DispatchContext,
  error: BookingError,
  input: CreateBookingInput,
): Promise<ToolOutcome> {
  const mapped = mapEngineError(error);
  if (error.code !== 'SLOT_UNAVAILABLE') return { ok: false, error: mapped };
  const alternatives = await findAlternatives(ctx, input);
  return {
    ok: false,
    error:
      alternatives === undefined || alternatives.length === 0
        ? mapped
        : { ...mapped, alternatives },
  };
}

function fail<T>(r: Result<T, BookingError>): ToolOutcome | undefined {
  return r.ok ? undefined : { ok: false, error: mapEngineError(r.error) };
}

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------

async function execute(ctx: DispatchContext, name: string, value: unknown): Promise<ToolOutcome> {
  const { engine } = ctx;
  const zone = ctx.config.engineConfig.businessTimeZone;
  switch (name) {
    case 'list_services':
      return { ok: true, value: listServices(ctx.config) };

    case 'get_availability': {
      const v = value as GetAvailabilityInput;
      const r = await engine.getAvailability({
        serviceSequence: v.serviceSequence,
        startDate: v.startDate,
        endDate: v.endDate,
        ...(v.staffMemberId !== undefined ? { staffMemberId: v.staffMemberId } : {}),
      });
      if (!r.ok) return fail(r) as ToolOutcome;
      const sorted = [...r.value].sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
      const limit = v.limit ?? DEFAULT_LIMIT;
      return {
        ok: true,
        value: {
          slots: sorted.slice(0, limit).map(slotOut),
          total: sorted.length,
          truncated: sorted.length > limit,
          businessTimeZone: zone,
        },
      };
    }

    case 'create_booking': {
      const v = value as CreateBookingInput;
      const r = await engine.createHold({
        serviceSequence: v.serviceSequence,
        start: v.start,
        staffAssignments: v.staffAssignments,
        customer: v.customer,
        idempotencyKey: v.idempotencyKey,
      });
      if (!r.ok) return bookingFailure(ctx, r.error, v);
      return {
        ok: true,
        value: {
          holdId: r.value.holdId,
          status: 'held',
          expiresAt: r.value.expiresAt,
          businessTimeZone: zone,
          nextStep:
            'This is a hold, not a confirmed booking. Tell the Customer to check their email for the confirmation code, ask them for it, and call confirm_booking before the hold expires. Never guess the code.',
        },
      };
    }

    case 'confirm_booking': {
      const v = value as ConfirmBookingInput;
      const r = await engine.confirmHold({
        holdId: v.holdId,
        confirmationCode: v.confirmationCode,
        idempotencyKey: v.idempotencyKey,
      });
      return r.ok ? { ok: true, value: confirmOut(r.value) } : (fail(r) as ToolOutcome);
    }

    case 'cancel_booking': {
      const v = value as CancelBookingInput;
      const r = await engine.cancel({
        id: v.id,
        idempotencyKey: v.idempotencyKey,
        ...(v.managementToken !== undefined ? { managementToken: v.managementToken } : {}),
        ...(v.confirmationCode !== undefined ? { confirmationCode: v.confirmationCode } : {}),
      });
      return r.ok
        ? { ok: true, value: { id: v.id, status: 'cancelled' } }
        : (fail(r) as ToolOutcome);
    }

    case 'reschedule_booking':
    case 'reschedule_as_owner': {
      const owner = name === 'reschedule_as_owner';
      const v = value as RescheduleBookingInput & RescheduleAsOwnerInput;
      const r = await engine.reschedule({
        bookingId: v.bookingId,
        newStart: v.newStart,
        idempotencyKey: v.idempotencyKey,
        ...(v.staffAssignments !== undefined ? { staffAssignments: v.staffAssignments } : {}),
        ...(owner ? { ownerCredential: v.ownerKey } : { managementToken: v.managementToken }),
      });
      if (!r.ok) return fail(r) as ToolOutcome;
      const end = unbufferedEnd(ctx, r.value.blocks);
      return {
        ok: true,
        value: {
          bookingId: r.value.bookingId,
          status: 'confirmed',
          start: r.value.start,
          end: end ?? r.value.start,
          businessTimeZone: zone,
          staffAssignments: [...r.value.staffAssignments],
        },
      };
    }

    case 'book_as_owner': {
      const v = value as BookAsOwnerInput;
      const r = await engine.bookDirect({
        ownerCredential: v.ownerKey,
        serviceSequence: v.serviceSequence,
        start: v.start,
        staffAssignments: v.staffAssignments,
        customer: v.customer,
        idempotencyKey: v.idempotencyKey,
      });
      if (!r.ok) return bookingFailure(ctx, r.error, v);
      const startMs = resolveStartMs(v.start, zone);
      const minutes = v.serviceSequence.reduce(
        (sum, id) =>
          sum + (ctx.config.engineConfig.services.find((s) => s.id === id)?.durationMinutes ?? 0),
        0,
      );
      return {
        ok: true,
        value: {
          bookingId: r.value.bookingId,
          status: 'confirmed',
          start: iso(startMs ?? 0),
          end: iso((startMs ?? 0) + minutes * 60_000),
          businessTimeZone: zone,
          staffAssignments: [...v.staffAssignments],
          ...(r.value.managementToken !== undefined
            ? { managementToken: r.value.managementToken }
            : {}),
          ...(r.value.managementTokenAlreadyIssued === true
            ? { managementTokenAlreadyIssued: true }
            : {}),
        },
      };
    }

    case 'confirm_hold_as_owner': {
      const v = value as ConfirmHoldAsOwnerInput;
      const r = await engine.confirmHold({
        holdId: v.holdId,
        ownerCredential: v.ownerKey,
        idempotencyKey: v.idempotencyKey,
      });
      return r.ok ? { ok: true, value: confirmOut(r.value) } : (fail(r) as ToolOutcome);
    }

    case 'cancel_as_owner': {
      const v = value as CancelAsOwnerInput;
      const r = await engine.cancel({
        id: v.id,
        ownerCredential: v.ownerKey,
        idempotencyKey: v.idempotencyKey,
      });
      return r.ok
        ? { ok: true, value: { id: v.id, status: 'cancelled' } }
        : (fail(r) as ToolOutcome);
    }

    default:
      return { ok: false, error: invalidInputError([{ field: 'tool', reason: 'UNKNOWN_TOOL' }]) };
  }
}

/** Runs one tool call end to end. Never throws; always logs tool, outcome and duration. */
export async function dispatchTool(
  ctx: DispatchContext,
  name: string,
  input: unknown,
): Promise<ToolOutcome> {
  const started = performance.now();
  let outcome: ToolOutcome;
  try {
    const def = TOOL_REGISTRY.find((t) => t.name === name);
    if (def === undefined) {
      outcome = await execute(ctx, name, input);
    } else {
      const validated = def.validate(input);
      outcome =
        !validated.ok || validated.value === undefined
          ? { ok: false, error: invalidInputError([...(validated.invalidFields ?? [])]) }
          : await execute(ctx, name, validated.value);
    }
  } catch {
    outcome = { ok: false, error: internalError() };
  }
  logToolCall({
    tool: name,
    outcome: outcome.ok ? 'ok' : outcome.error.code,
    durationMs: Math.round(performance.now() - started),
  });
  return outcome;
}
