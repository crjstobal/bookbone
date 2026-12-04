import type {
  BookingEngine,
  BookingError,
  Result,
  ServiceId,
  Slot,
  StaffMemberId,
} from '@bookbone/core';
import { extractConfirmationCode, type CapturedMessage } from './capturing-email.js';
import { businessName, catalogPresentation, engineConfig } from './bookbone.config.js';
import type { LocalRuntime } from './runtime.js';
import { FULL_TWO_TOP_SLOT, seedDemo } from './seed.js';

/** One numbered step of the demo. `detail` is printable, multi-line text. */
export interface DemoStepResult {
  readonly title: string;
  readonly ok: boolean;
  readonly detail: string;
  /** Emails the engine sent while this step ran, in send order. Empty for the seed step. */
  readonly emails: readonly CapturedMessage[];
}
export interface DemoReport {
  readonly steps: readonly DemoStepResult[];
  readonly allOk: boolean;
}

const PARTY_OF_2 = 'party-of-2' as ServiceId;
const PARTY_OF_4 = 'party-of-4' as ServiceId;

/** Number of local dates searched for bookable slots. */
const AVAILABILITY_DAYS = 5;
/** Slots printed in the availability step. */
const SLOTS_SHOWN = 4;

/** A lunch slot on Tuesday 2026-12-08 where every table is free in the seed. */
const FREE_TWO_TOP_SLOT = '2026-12-08T12:00';

const FIRST_CUSTOMER = { name: 'Jordan Fictional', email: 'jordan.fictional@example.com' };
const SECOND_CUSTOMER = { name: 'Kai Imaginary', email: 'kai.imaginary@example.com' };
const RIVAL_CUSTOMER = { name: 'Lane Supposed', email: 'lane.supposed@example.com' };

// ---------------------------------------------------------------------------
// Display helpers (formatting only; no booking rules)
// ---------------------------------------------------------------------------

/** Formats a UTC instant as local date and time in the given IANA zone, for display. */
function localParts(instant: string, zone: string): { date: string; time: string } {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const parts = new Map<string, string>();
  for (const part of formatter.formatToParts(new Date(instant))) {
    parts.set(part.type, part.value);
  }
  return {
    date: `${parts.get('year')}-${parts.get('month')}-${parts.get('day')}`,
    time: `${parts.get('hour')}:${parts.get('minute')}`,
  };
}

/** Calendar arithmetic on a "YYYY-MM-DD" string. */
function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

function tableName(id: StaffMemberId): string {
  return catalogPresentation.staff[id]?.displayName ?? id;
}

function partyName(id: ServiceId): string {
  return catalogPresentation.services[id]?.displayName ?? id;
}

function describeError(error: BookingError): string {
  return `${error.code}: ${error.message}`;
}

function formatSlotLine(slot: Slot, zone: string): string {
  const local = localParts(slot.start, zone);
  return `${local.date} ${local.time} ${zone} | ${slot.start} | ${tableName(slot.staffMemberId)}`;
}

async function getSlots(
  engine: BookingEngine,
  service: ServiceId,
  startDate: string,
  endDate: string,
  staffMemberId?: StaffMemberId,
): Promise<Result<readonly Slot[], BookingError>> {
  return engine.getAvailability({
    serviceSequence: [service],
    startDate,
    endDate,
    ...(staffMemberId === undefined ? {} : { staffMemberId }),
  });
}

/** Reads the Confirmation_Code from messages recorded after `fromIndex` for the customer. */
function readConfirmationCode(
  runtime: LocalRuntime,
  fromIndex: number,
  email: string,
  holdId: string,
): string {
  for (const message of runtime.capturingEmail.messages.slice(fromIndex)) {
    if (message.to !== email) continue;
    const code = extractConfirmationCode(message);
    if (code !== undefined) return code;
  }
  throw new Error(`No Confirmation_Code found for hold ${holdId}`);
}

// ---------------------------------------------------------------------------
// The flow
// ---------------------------------------------------------------------------

/**
 * Runs the whole customer journey against the given runtime and returns what happened.
 * It prints nothing and never exits the process; the caller decides how to show the report.
 * Time comes only from the runtime clock. The flow stops at the first failed step.
 */
export async function runDemoFlow(runtime: LocalRuntime): Promise<DemoReport> {
  const { engine, clock, ownerCredential } = runtime;
  const steps: DemoStepResult[] = [];

  const finish = (): DemoReport => ({ steps, allOk: steps.every((s) => s.ok) });
  // Index of the first email not yet attributed to a step.
  let emailCursor = 0;
  const takeEmails = (): readonly CapturedMessage[] => {
    const taken = runtime.capturingEmail.messages.slice(emailCursor);
    emailCursor = runtime.capturingEmail.messages.length;
    return taken;
  };
  const pass = (title: string, lines: readonly string[]): void => {
    steps.push({ title, ok: true, detail: lines.join('\n'), emails: takeEmails() });
  };
  const fail = (title: string, lines: readonly string[]): DemoReport => {
    steps.push({ title, ok: false, detail: lines.join('\n'), emails: takeEmails() });
    return finish();
  };

  // 1. Configuration and seed data.
  const t1 = '1. Load configuration and seed reservations';
  const loaded = await engine.loadConfig(engineConfig);
  if (!loaded.ok) return fail(t1, [describeError(loaded.error)]);
  const config = loaded.value;
  const zone: string = config.businessTimeZone;
  const seeded = await seedDemo(engine, ownerCredential);
  if (!seeded.ok) return fail(t1, [describeError(seeded.error)]);
  // Seed emails are captured but not attributed to any step.
  takeEmails();
  pass(t1, [
    `Business: ${businessName}`,
    `Time zone: ${zone}`,
    `Seeded reservations: ${seeded.value.length}`,
  ]);

  // 2. Availability for a party of 4 over five local dates.
  const t2 = `2. List availability for a ${partyName(PARTY_OF_4)}`;
  const nowIso = await clock.now();
  const today = localParts(nowIso, zone).date;
  const lastDate = addDays(today, AVAILABILITY_DAYS - 1);
  const listed = await getSlots(engine, PARTY_OF_4, today, lastDate);
  if (!listed.ok) return fail(t2, [describeError(listed.error)]);
  const slots = listed.value;
  const firstDate = slots[0] === undefined ? undefined : localParts(slots[0].start, zone).date;
  if (firstDate === undefined) return fail(t2, ['No slot is available to book.']);
  const onFirstDate = slots.filter((s) => localParts(s.start, zone).date === firstDate);
  const availabilityLines = [`${firstDate}: ${onFirstDate.length} slots, first ${SLOTS_SHOWN}:`];
  for (const slot of onFirstDate.slice(0, SLOTS_SHOWN)) {
    availabilityLines.push(`  ${formatSlotLine(slot, zone)}`);
  }
  pass(t2, availabilityLines);

  // Rescheduling and cancelling are refused inside the cancellation deadline. Book the first
  // slot that starts outside it, so the flow also works with the system clock.
  const changeableFrom = Date.parse(nowIso) + (config.cancellationDeadlineMinutes ?? 0) * 60_000;
  const firstSlot = slots.find((s) => Date.parse(s.start) >= changeableFrom);
  if (firstSlot === undefined) return fail(t2, ['No slot is available to book.']);

  // 3. Hold on the first changeable slot.
  const t3 = `3. Create a hold on a ${partyName(PARTY_OF_4)}`;
  const emailsBeforeHold = runtime.capturingEmail.messages.length;
  const hold = await engine.createHold({
    serviceSequence: [PARTY_OF_4],
    start: firstSlot.start,
    staffAssignments: firstSlot.blocks.map((b) => b.staffMemberId),
    customer: FIRST_CUSTOMER,
    idempotencyKey: 'demo-hold-1',
  });
  if (!hold.ok) return fail(t3, [describeError(hold.error)]);
  pass(t3, [
    `Hold: ${hold.value.holdId} (${hold.value.status})`,
    `Expires at: ${hold.value.expiresAt}`,
    `Slot: ${formatSlotLine(firstSlot, zone)}`,
  ]);

  // 4. Confirm with the code from the email.
  const t4 = '4. Confirm the hold with the emailed code';
  const code = readConfirmationCode(
    runtime,
    emailsBeforeHold,
    FIRST_CUSTOMER.email,
    hold.value.holdId,
  );
  const confirmed = await engine.confirmHold({
    holdId: hold.value.holdId,
    confirmationCode: code,
    idempotencyKey: 'demo-confirm-1',
  });
  if (!confirmed.ok) return fail(t4, [describeError(confirmed.error)]);
  const managementToken = confirmed.value.managementToken;
  if (managementToken === undefined) {
    return fail(t4, ['The engine did not return a Management_Token.']);
  }
  const bookingId = confirmed.value.bookingId;
  pass(t4, [
    `Booking: ${bookingId} (${confirmed.value.status})`,
    `Management_Token: ${managementToken} (shown for the demo only)`,
  ]);

  // 5. Reschedule to a later date, authorized by the Management_Token only.
  const t5 = '5. Reschedule the booking';
  const originalDate = localParts(firstSlot.start, zone).date;
  const laterSlot = slots.find(
    (s) => Date.parse(s.start) >= changeableFrom && localParts(s.start, zone).date > originalDate,
  );
  if (laterSlot === undefined) return fail(t5, ['No later slot is listed to move the booking to.']);
  const moved = await engine.reschedule({
    bookingId,
    newStart: laterSlot.start,
    staffAssignments: laterSlot.blocks.map((b) => b.staffMemberId),
    idempotencyKey: 'demo-reschedule-1',
    managementToken,
  });
  if (!moved.ok) return fail(t5, [describeError(moved.error)]);
  const movedTable = moved.value.staffAssignments[0] ?? laterSlot.staffMemberId;
  const before = localParts(firstSlot.start, zone);
  const after = localParts(moved.value.start, zone);
  pass(t5, [
    `Previous start: ${before.date} ${before.time} (${firstSlot.start})`,
    `New start: ${after.date} ${after.time} (${moved.value.start})`,
    `Table: ${tableName(movedTable)}`,
  ]);

  // 6. Cancel with the Management_Token and show the released slot again.
  const t6 = '6. Cancel the booking';
  const cancelled = await engine.cancel({
    id: bookingId,
    idempotencyKey: 'demo-cancel-1',
    managementToken,
  });
  if (!cancelled.ok) return fail(t6, [describeError(cancelled.error)]);
  const relisted = await getSlots(engine, PARTY_OF_4, after.date, after.date, movedTable);
  if (!relisted.ok) return fail(t6, [describeError(relisted.error)]);
  const offeredAgain = relisted.value.some((s) => s.start === moved.value.start);
  const t6Lines = [
    `Booking: ${bookingId} (${cancelled.value.status})`,
    `Released slot offered again for ${tableName(movedTable)}: ${offeredAgain ? 'yes' : 'no'}`,
  ];
  if (!offeredAgain) return fail(t6, t6Lines);
  pass(t6, t6Lines);

  // 7. A second party books the table the first party first held.
  const t7 = '7. A second party books the table freed earlier';
  const emailsBeforeSecond = runtime.capturingEmail.messages.length;
  const secondHold = await engine.createHold({
    serviceSequence: [PARTY_OF_4],
    start: firstSlot.start,
    staffAssignments: firstSlot.blocks.map((b) => b.staffMemberId),
    customer: SECOND_CUSTOMER,
    idempotencyKey: 'demo-hold-2',
  });
  if (!secondHold.ok) return fail(t7, [describeError(secondHold.error)]);
  const secondCode = readConfirmationCode(
    runtime,
    emailsBeforeSecond,
    SECOND_CUSTOMER.email,
    secondHold.value.holdId,
  );
  const secondConfirmed = await engine.confirmHold({
    holdId: secondHold.value.holdId,
    confirmationCode: secondCode,
    idempotencyKey: 'demo-confirm-2',
  });
  if (!secondConfirmed.ok) return fail(t7, [describeError(secondConfirmed.error)]);
  const secondBlock = firstSlot.blocks[0];
  if (secondBlock === undefined) return fail(t7, ['The engine returned no block for the slot.']);
  pass(t7, [
    `Booking: ${secondConfirmed.value.bookingId} (${secondConfirmed.value.status})`,
    `Slot: ${formatSlotLine(firstSlot, zone)}`,
  ]);

  // 8. A third party asks for the same table and slot: the engine rejects it.
  const t8 = '8. A rival party requests the same table and slot';
  const rival = await engine.createHold({
    serviceSequence: [PARTY_OF_4],
    start: secondBlock.start,
    staffAssignments: [secondBlock.staffMemberId],
    customer: RIVAL_CUSTOMER,
    idempotencyKey: 'demo-hold-3',
  });
  if (rival.ok) {
    return fail(t8, [`Unexpected: the overlapping hold ${rival.value.holdId} was created.`]);
  }
  if (rival.error.code !== 'SLOT_UNAVAILABLE') {
    return fail(t8, [`Unexpected error ${describeError(rival.error)}`]);
  }
  const blockDate = localParts(secondBlock.start, zone).date;
  const remaining = await getSlots(
    engine,
    PARTY_OF_4,
    blockDate,
    blockDate,
    secondBlock.staffMemberId,
  );
  if (!remaining.ok) return fail(t8, [describeError(remaining.error)]);
  const stillOffered = remaining.value.some((s) => s.start === secondBlock.start);
  const t8Lines = [
    `Rejected as expected: ${rival.error.code}`,
    `Existing booking unchanged, slot offered for ${tableName(secondBlock.staffMemberId)}: ${stillOffered ? 'yes' : 'no'}`,
  ];
  if (stillOffered) return fail(t8, t8Lines);
  pass(t8, t8Lines);

  // 9 and 10. Table fallback for a party of 2.
  const tablesOffered = async (
    start: string,
  ): Promise<Result<readonly StaffMemberId[], BookingError>> => {
    const date = start.slice(0, 10);
    const result = await getSlots(engine, PARTY_OF_2, date, date);
    if (!result.ok) return result;
    const wanted = start.slice(11);
    const ids = result.value
      .filter((s) => localParts(s.start, zone).time === wanted)
      .map((s) => s.staffMemberId);
    return { ok: true, value: ids };
  };
  const listIds = (ids: readonly StaffMemberId[]): string =>
    ids.length === 0 ? 'none' : ids.join(', ');
  const sameIds = (ids: readonly StaffMemberId[], expected: readonly string[]): boolean =>
    ids.length === expected.length && expected.every((id) => ids.some((x) => x === id));

  const t9 = `9. Party of 2 at ${FULL_TWO_TOP_SLOT} ${zone}: 2-tops are booked`;
  const full = await tablesOffered(FULL_TWO_TOP_SLOT);
  if (!full.ok) return fail(t9, [describeError(full.error)]);
  const t9Lines = [
    `Tables t1 to t4 are booked by the seed for ${partyName(PARTY_OF_2)}.`,
    `Tables offered: ${listIds(full.value)}`,
  ];
  if (!sameIds(full.value, ['t5', 't6'])) return fail(t9, t9Lines);
  pass(t9, t9Lines);

  const t10 = `10. Party of 2 at ${FREE_TWO_TOP_SLOT} ${zone}: 2-tops are free`;
  const free = await tablesOffered(FREE_TWO_TOP_SLOT);
  if (!free.ok) return fail(t10, [describeError(free.error)]);
  const t10Lines = [`Tables offered: ${listIds(free.value)}`];
  const hasAllTwoTops = ['t1', 't2', 't3', 't4'].every((id) => free.value.some((x) => x === id));
  if (!hasAllTwoTops) return fail(t10, t10Lines);
  pass(t10, t10Lines);

  return finish();
}
