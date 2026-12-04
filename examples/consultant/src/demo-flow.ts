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
import { seedDemo } from './seed.js';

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

const INTRO_CALL = 'intro-call' as ServiceId;
const STRATEGY_SESSION = 'strategy-session' as ServiceId;

/** Number of local dates listed in the availability step. */
const AVAILABILITY_DAYS = 5;
/** Slots printed per date. */
const SLOTS_PER_DATE = 3;

const INTRO_CUSTOMER = { name: 'Gale Fictional', email: 'gale.fictional@example.com' };
const STRATEGY_CUSTOMER = { name: 'Harper Imaginary', email: 'harper.imaginary@example.com' };
const RIVAL_CUSTOMER = { name: 'Indigo Supposed', email: 'indigo.supposed@example.com' };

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

function staffName(id: StaffMemberId): string {
  return catalogPresentation.staff[id]?.displayName ?? id;
}

function serviceName(id: ServiceId): string {
  return catalogPresentation.services[id]?.displayName ?? id;
}

function describeError(error: BookingError): string {
  return `${error.code}: ${error.message}`;
}

function formatSlotLine(slot: Slot, zone: string): string {
  const local = localParts(slot.start, zone);
  return `${local.date} ${local.time} ${zone} | ${slot.start} | ${staffName(slot.staffMemberId)}`;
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
  const t1 = '1. Load configuration and seed appointments';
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
    `Seeded appointments: ${seeded.value.length}`,
  ]);

  // 2. Availability for the Intro call over five local dates.
  const t2 = `2. List availability for ${serviceName(INTRO_CALL)}`;
  const nowIso = await clock.now();
  const today = localParts(nowIso, zone).date;
  const lastDate = addDays(today, AVAILABILITY_DAYS - 1);
  const listed = await getSlots(engine, INTRO_CALL, today, lastDate);
  if (!listed.ok) return fail(t2, [describeError(listed.error)]);
  const introSlots = listed.value;
  const availabilityLines: string[] = [];
  for (let i = 0; i < AVAILABILITY_DAYS; i++) {
    const date = addDays(today, i);
    const ofDate = introSlots.filter((s) => localParts(s.start, zone).date === date);
    if (ofDate.length === 0) {
      availabilityLines.push(`${date}: no slots`);
      continue;
    }
    availabilityLines.push(`${date}: ${ofDate.length} slots, first ${SLOTS_PER_DATE}:`);
    for (const slot of ofDate.slice(0, SLOTS_PER_DATE)) {
      availabilityLines.push(`  ${formatSlotLine(slot, zone)}`);
    }
  }
  pass(t2, availabilityLines);

  // Rescheduling and cancelling are refused inside the cancellation deadline. Book the first
  // slot that starts outside it, so the flow also works with the system clock.
  const changeableFrom = Date.parse(nowIso) + (config.cancellationDeadlineMinutes ?? 0) * 60_000;
  const firstSlot = introSlots.find((s) => Date.parse(s.start) >= changeableFrom);
  if (firstSlot === undefined) return fail(t2, ['No slot is available to book.']);

  // 3. Hold on the first changeable slot.
  const t3 = `3. Create a hold on an ${serviceName(INTRO_CALL)}`;
  const emailsBeforeHold = runtime.capturingEmail.messages.length;
  const hold = await engine.createHold({
    serviceSequence: [INTRO_CALL],
    start: firstSlot.start,
    staffAssignments: firstSlot.blocks.map((b) => b.staffMemberId),
    customer: INTRO_CUSTOMER,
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
    INTRO_CUSTOMER.email,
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
  const laterSlot = introSlots.find(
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
  const movedStaff = moved.value.staffAssignments[0] ?? laterSlot.staffMemberId;
  const before = localParts(firstSlot.start, zone);
  const after = localParts(moved.value.start, zone);
  pass(t5, [
    `Previous start: ${before.date} ${before.time} (${firstSlot.start})`,
    `New start: ${after.date} ${after.time} (${moved.value.start})`,
    `Consultant: ${staffName(movedStaff)}`,
  ]);

  // 6. Cancel with the Management_Token and show the released slot again.
  const t6 = '6. Cancel the booking';
  const cancelled = await engine.cancel({
    id: bookingId,
    idempotencyKey: 'demo-cancel-1',
    managementToken,
  });
  if (!cancelled.ok) return fail(t6, [describeError(cancelled.error)]);
  const movedDate = after.date;
  const relisted = await getSlots(engine, INTRO_CALL, movedDate, movedDate, movedStaff);
  if (!relisted.ok) return fail(t6, [describeError(relisted.error)]);
  const offeredAgain = relisted.value.some((s) => s.start === moved.value.start);
  const t6Lines = [
    `Booking: ${bookingId} (${cancelled.value.status})`,
    `Released slot offered again for ${staffName(movedStaff)}: ${offeredAgain ? 'yes' : 'no'}`,
  ];
  if (!offeredAgain) return fail(t6, t6Lines);
  pass(t6, t6Lines);

  // 7. Strategy session: only the consultants the catalog allows are offered.
  const t7 = `7. Book a ${serviceName(STRATEGY_SESSION)}`;
  const strategyListed = await getSlots(engine, STRATEGY_SESSION, today, lastDate);
  if (!strategyListed.ok) return fail(t7, [describeError(strategyListed.error)]);
  const strategySlot = strategyListed.value.find((s) => Date.parse(s.start) >= changeableFrom);
  if (strategySlot === undefined) return fail(t7, ['No slot is available for the session.']);
  const emailsBeforeStrategy = runtime.capturingEmail.messages.length;
  const strategyHold = await engine.createHold({
    serviceSequence: [STRATEGY_SESSION],
    start: strategySlot.start,
    staffAssignments: strategySlot.blocks.map((b) => b.staffMemberId),
    customer: STRATEGY_CUSTOMER,
    idempotencyKey: 'demo-hold-2',
  });
  if (!strategyHold.ok) return fail(t7, [describeError(strategyHold.error)]);
  const strategyCode = readConfirmationCode(
    runtime,
    emailsBeforeStrategy,
    STRATEGY_CUSTOMER.email,
    strategyHold.value.holdId,
  );
  const strategyConfirmed = await engine.confirmHold({
    holdId: strategyHold.value.holdId,
    confirmationCode: strategyCode,
    idempotencyKey: 'demo-confirm-2',
  });
  if (!strategyConfirmed.ok) return fail(t7, [describeError(strategyConfirmed.error)]);
  const strategyBlock = strategySlot.blocks[0];
  if (strategyBlock === undefined) return fail(t7, ['The engine returned no block for the slot.']);
  pass(t7, [
    `Booking: ${strategyConfirmed.value.bookingId} (${strategyConfirmed.value.status})`,
    `Slot: ${formatSlotLine(strategySlot, zone)}`,
    `Consultant: ${staffName(strategyBlock.staffMemberId)}`,
  ]);

  // 8. Double booking is rejected by the engine.
  const t8 = '8. Try to double book the same consultant';
  const rival = await engine.createHold({
    serviceSequence: [STRATEGY_SESSION],
    start: strategyBlock.start,
    staffAssignments: [strategyBlock.staffMemberId],
    customer: RIVAL_CUSTOMER,
    idempotencyKey: 'demo-hold-3',
  });
  if (rival.ok) {
    return fail(t8, [`Unexpected: the overlapping hold ${rival.value.holdId} was created.`]);
  }
  if (rival.error.code !== 'SLOT_UNAVAILABLE') {
    return fail(t8, [`Unexpected error ${describeError(rival.error)}`]);
  }
  const blockDate = localParts(strategyBlock.start, zone).date;
  const remaining = await getSlots(
    engine,
    STRATEGY_SESSION,
    blockDate,
    blockDate,
    strategyBlock.staffMemberId,
  );
  if (!remaining.ok) return fail(t8, [describeError(remaining.error)]);
  const stillOffered = remaining.value.some((s) => s.start === strategyBlock.start);
  const t8Lines = [
    `Rejected as expected: ${rival.error.code}`,
    `Existing booking unchanged, overlapping slot offered for ${staffName(strategyBlock.staffMemberId)}: ${stillOffered ? 'yes' : 'no'}`,
  ];
  if (stillOffered) return fail(t8, t8Lines);
  pass(t8, t8Lines);

  return finish();
}
