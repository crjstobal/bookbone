import { describe, expect, it } from 'vitest';
import { TOOL_ERROR_CODES, TOOL_REGISTRY, type ToolDefinition } from './tool-registry.js';

const customer = { name: 'Ana', email: 'ana@example.com' };
const booking = {
  serviceSequence: ['cut'],
  start: '2026-12-08T10:00:00+01:00',
  staffAssignments: ['alex'],
  customer,
  idempotencyKey: 'key-1',
};

/** A minimal valid input for each tool. */
const VALID: Readonly<Record<string, Record<string, unknown>>> = {
  list_services: {},
  get_availability: { serviceSequence: ['cut'], startDate: '2026-12-08', endDate: '2026-12-09' },
  create_booking: booking,
  confirm_booking: { holdId: 'h1', confirmationCode: '123456', idempotencyKey: 'key-2' },
  cancel_booking: { id: 'b1', managementToken: 'tok', idempotencyKey: 'key-3' },
  reschedule_booking: {
    bookingId: 'b1',
    newStart: '2026-12-09T10:00:00+01:00',
    managementToken: 'tok',
    idempotencyKey: 'key-4',
  },
  book_as_owner: { ...booking, ownerKey: 'owner' },
  confirm_hold_as_owner: { holdId: 'h1', ownerKey: 'owner', idempotencyKey: 'key-5' },
  cancel_as_owner: { id: 'b1', ownerKey: 'owner', idempotencyKey: 'key-6' },
  reschedule_as_owner: {
    bookingId: 'b1',
    newStart: '2026-12-09T10:00:00+01:00',
    ownerKey: 'owner',
    idempotencyKey: 'key-7',
  },
};

const NAMES = Object.keys(VALID);

function validFor(tool: ToolDefinition): Record<string, unknown> {
  const v = VALID[tool.name];
  if (v === undefined) throw new Error(`no fixture for ${tool.name}`);
  return v;
}

function requiredOf(tool: ToolDefinition): string[] {
  return (tool.inputSchema['required'] as string[] | undefined) ?? [];
}

function propertiesOf(tool: ToolDefinition): Record<string, unknown> {
  return (tool.inputSchema['properties'] as Record<string, unknown> | undefined) ?? {};
}

describe('Tool_Registry', () => {
  it('has exactly the ten required tool names', () => {
    expect(TOOL_REGISTRY.map((t) => t.name).sort()).toEqual([...NAMES].sort());
  });

  it.each(TOOL_REGISTRY.map((t) => [t.name, t] as const))(
    '%s has a description, schemas and a snake_case name',
    (_name, tool) => {
      expect(tool.name).toMatch(/^[a-z]+(_[a-z]+)+$/);
      expect(tool.description.trim().length).toBeGreaterThan(0);
      expect(tool.inputSchema['type']).toBe('object');
      expect(tool.outputSchema['type']).toBe('object');
      expect(tool.inputSchema['additionalProperties']).toBe(false);
    },
  );

  it('uses verb-first names', () => {
    const verbs = ['list', 'get', 'create', 'confirm', 'cancel', 'reschedule', 'book'];
    for (const t of TOOL_REGISTRY) expect(verbs).toContain(t.name.split('_')[0]);
  });

  it('accepts the minimal valid input of every tool', () => {
    for (const t of TOOL_REGISTRY) {
      expect(t.validate(validFor(t)).ok, t.name).toBe(true);
    }
  });

  it('requires idempotencyKey on every mutating tool, in schema and in validate', () => {
    const mutating = TOOL_REGISTRY.filter((t) => t.mutates);
    expect(mutating.length).toBe(8);
    for (const t of mutating) {
      expect(requiredOf(t), t.name).toContain('idempotencyKey');
      const rest = Object.fromEntries(
        Object.entries(validFor(t)).filter(([key]) => key !== 'idempotencyKey'),
      );
      const res = t.validate(rest);
      expect(res.ok, t.name).toBe(false);
      expect(res.invalidFields).toContainEqual({
        field: 'idempotencyKey',
        reason: 'MISSING_FIELD',
      });
    }
    for (const t of TOOL_REGISTRY.filter((x) => !x.mutates)) {
      expect(propertiesOf(t)).not.toHaveProperty('idempotencyKey');
    }
  });

  it('requires ownerKey on Owner_Tools and defines none on Public_Tools', () => {
    const owner = TOOL_REGISTRY.filter((t) => t.kind === 'owner');
    expect(owner.map((t) => t.name).sort()).toEqual([
      'book_as_owner',
      'cancel_as_owner',
      'confirm_hold_as_owner',
      'reschedule_as_owner',
    ]);
    for (const t of owner) {
      expect(requiredOf(t), t.name).toContain('ownerKey');
      const rest = Object.fromEntries(
        Object.entries(validFor(t)).filter(([key]) => key !== 'ownerKey'),
      );
      expect(t.validate(rest).ok, t.name).toBe(false);
    }
    for (const t of TOOL_REGISTRY.filter((x) => x.kind === 'public')) {
      expect(propertiesOf(t), t.name).not.toHaveProperty('ownerKey');
    }
  });

  it('flags alternative slots only for create_booking and book_as_owner', () => {
    expect(
      TOOL_REGISTRY.filter((t) => t.includesAlternativeSlots)
        .map((t) => t.name)
        .sort(),
    ).toEqual(['book_as_owner', 'create_booking']);
  });

  it('has the stable twelve-code error set', () => {
    expect([...TOOL_ERROR_CODES].sort()).toEqual(
      [
        'ATTEMPT_LIMIT_REACHED',
        'DEADLINE_PASSED',
        'HOLD_EXPIRED',
        'IDEMPOTENCY_KEY_CONFLICT',
        'INSUFFICIENT_LEAD_TIME',
        'INTERNAL_ERROR',
        'INVALID_INPUT',
        'LOCAL_TIME_AMBIGUOUS',
        'LOCAL_TIME_NONEXISTENT',
        'SLOT_UNAVAILABLE',
        'UNAUTHORIZED',
        'VALIDATION_ERROR',
      ].sort(),
    );
  });

  it('does not claim the Agent can see the confirmation code', () => {
    for (const name of ['create_booking', 'confirm_booking']) {
      const t = TOOL_REGISTRY.find((x) => x.name === name);
      expect(t?.description).toMatch(/cannot see|never guess/i);
    }
  });

  it('keeps schema and validate in agreement on required fields', () => {
    for (const t of TOOL_REGISTRY) {
      for (const field of requiredOf(t)) {
        const input = { ...validFor(t) };
        delete input[field];
        const res = t.validate(input);
        expect(res.ok, `${t.name} without ${field}`).toBe(false);
        expect(
          res.invalidFields?.some((f) => f.field === field),
          `${t.name}.${field}`,
        ).toBe(true);
      }
    }
  });

  it('keeps schema properties and validate in agreement on allowed fields', () => {
    for (const t of TOOL_REGISTRY) {
      for (const field of Object.keys(propertiesOf(t))) {
        const res = t.validate({ ...validFor(t), [field]: validFor(t)[field] ?? 'x' });
        const unknown = res.invalidFields?.filter((f) => f.reason === 'UNKNOWN_FIELD') ?? [];
        expect(unknown, `${t.name}.${field}`).toEqual([]);
      }
    }
  });

  it('rejects one unknown field on every tool and names it', () => {
    for (const t of TOOL_REGISTRY) {
      const res = t.validate({ ...validFor(t), bogusField: 1 });
      expect(res.ok, t.name).toBe(false);
      expect(res.invalidFields).toContainEqual({ field: 'bogusField', reason: 'UNKNOWN_FIELD' });
    }
  });

  it('rejects a non-object input', () => {
    for (const t of TOOL_REGISTRY) {
      for (const bad of [null, 'x', 5, []]) expect(t.validate(bad).ok, t.name).toBe(false);
    }
  });

  it('rejects a wrong type, naming the field', () => {
    for (const t of TOOL_REGISTRY.filter((x) => x.mutates)) {
      const res = t.validate({ ...validFor(t), idempotencyKey: 42 });
      expect(res.invalidFields).toContainEqual({ field: 'idempotencyKey', reason: 'WRONG_TYPE' });
    }
    const avail = TOOL_REGISTRY.find((t) => t.name === 'get_availability')!;
    expect(avail.validate({ ...validFor(avail), limit: 'ten' }).invalidFields).toContainEqual({
      field: 'limit',
      reason: 'WRONG_TYPE',
    });
  });

  it('rejects out-of-range values, naming the field', () => {
    const avail = TOOL_REGISTRY.find((t) => t.name === 'get_availability')!;
    for (const limit of [0, 201]) {
      expect(avail.validate({ ...validFor(avail), limit }).invalidFields).toContainEqual({
        field: 'limit',
        reason: 'OUT_OF_RANGE',
      });
    }
    expect(avail.validate({ ...validFor(avail), limit: 200 }).ok).toBe(true);
    expect(
      avail.validate({ ...validFor(avail), serviceSequence: Array(11).fill('s') }).invalidFields,
    ).toContainEqual({ field: 'serviceSequence', reason: 'OUT_OF_RANGE' });
    const create = TOOL_REGISTRY.find((t) => t.name === 'create_booking')!;
    for (const idempotencyKey of ['', 'k'.repeat(129)]) {
      expect(create.validate({ ...booking, idempotencyKey }).invalidFields).toContainEqual({
        field: 'idempotencyKey',
        reason: 'OUT_OF_RANGE',
      });
    }
    expect(create.validate({ ...booking, idempotencyKey: 'k'.repeat(128) }).ok).toBe(true);
  });

  it('rejects malformed dates and times', () => {
    const avail = TOOL_REGISTRY.find((t) => t.name === 'get_availability')!;
    expect(
      avail.validate({ ...validFor(avail), startDate: '08/12/2026' }).invalidFields,
    ).toContainEqual({ field: 'startDate', reason: 'INVALID_FORMAT' });
    const create = TOOL_REGISTRY.find((t) => t.name === 'create_booking')!;
    expect(create.validate({ ...booking, start: 'tomorrow' }).invalidFields).toContainEqual({
      field: 'start',
      reason: 'INVALID_FORMAT',
    });
  });

  it('requires exactly one proof on cancel_booking', () => {
    const cancel = TOOL_REGISTRY.find((t) => t.name === 'cancel_booking')!;
    expect(cancel.validate({ id: 'b1', idempotencyKey: 'k' }).ok).toBe(false);
    expect(cancel.validate({ id: 'b1', idempotencyKey: 'k', confirmationCode: 'c' }).ok).toBe(true);
    expect(
      cancel.validate({
        id: 'b1',
        idempotencyKey: 'k',
        managementToken: 't',
        confirmationCode: 'c',
      }).ok,
    ).toBe(false);
  });

  it('rejects mismatched staff and service counts and bad nested customer fields', () => {
    const create = TOOL_REGISTRY.find((t) => t.name === 'create_booking')!;
    expect(
      create.validate({ ...booking, staffAssignments: ['a', 'b'] }).invalidFields,
    ).toContainEqual({ field: 'staffAssignments', reason: 'LENGTH_MISMATCH' });
    expect(
      create.validate({ ...booking, customer: { ...customer, extra: 1 } }).invalidFields,
    ).toContainEqual({ field: 'customer.extra', reason: 'UNKNOWN_FIELD' });
    expect(
      create.validate({ ...booking, customer: { name: 'Ana', email: 'nope' } }).invalidFields,
    ).toContainEqual({ field: 'customer.email', reason: 'INVALID_FORMAT' });
  });
});
