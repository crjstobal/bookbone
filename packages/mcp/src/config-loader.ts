import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { err, ok } from '@bookbone/core';
import type {
  BookingEngine,
  BookingError,
  EngineConfig,
  Result,
  ServiceId,
  StaffMemberId,
} from '@bookbone/core';

/**
 * Display-only data for one service. Structurally the same as the example's
 * `ServicePresentation`; declared here so this package never imports the example.
 */
export interface ServicePresentation {
  readonly displayName: string;
  readonly shortDescription: string;
  /** Optional: a business with no prices (the restaurant) leaves it out. */
  readonly displayPrice?: { readonly amount: number; readonly currency: string };
}

export interface StaffPresentation {
  readonly displayName: string;
}

export interface CatalogPresentation {
  readonly services: Readonly<Record<ServiceId, ServicePresentation>>;
  readonly staff: Readonly<Record<StaffMemberId, StaffPresentation>>;
}

export interface LoadedConfig {
  readonly engineConfig: EngineConfig;
  readonly catalogPresentation?: CatalogPresentation;
}

export type SeedDemo = (
  engine: BookingEngine,
  ownerCredential: string,
) => Promise<Result<unknown, BookingError>>;

async function importByPath(path: string): Promise<Result<Record<string, unknown>, string>> {
  const absolute = resolve(process.cwd(), path);
  try {
    // The specifier is a runtime file:// URL, never a static package import.
    const loaded: unknown = await import(pathToFileURL(absolute).href);
    if (typeof loaded !== 'object' || loaded === null) {
      return err(`cannot import module at ${absolute}: not a module`);
    }
    return ok(loaded as Record<string, unknown>);
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    return err(`cannot import module at ${absolute}: ${reason}`);
  }
}

function isObject(value: unknown): value is object {
  return typeof value === 'object' && value !== null;
}

/** Imports a Config_Module by path and returns its `engineConfig` (and `catalogPresentation` if exported). */
export async function loadConfigModule(path: string): Promise<Result<LoadedConfig, string>> {
  const imported = await importByPath(path);
  if (!imported.ok) return imported;
  const mod = imported.value;
  if (!isObject(mod['engineConfig'])) {
    return err(`config module at ${resolve(process.cwd(), path)} has no export "engineConfig"`);
  }
  // Shape is validated by engine.loadConfig at startup; this only checks presence.
  const engineConfig = mod['engineConfig'] as EngineConfig;
  const presentation = mod['catalogPresentation'];
  if (isObject(presentation)) {
    return ok({ engineConfig, catalogPresentation: presentation as CatalogPresentation });
  }
  return ok({ engineConfig });
}

/** Imports a Seed_Module by path and returns its `seedDemo` function. */
export async function loadSeedModule(path: string): Promise<Result<SeedDemo, string>> {
  const imported = await importByPath(path);
  if (!imported.ok) return imported;
  const seedDemo = imported.value['seedDemo'];
  if (typeof seedDemo !== 'function') {
    return err(`seed module at ${resolve(process.cwd(), path)} has no export "seedDemo"`);
  }
  return ok(seedDemo as SeedDemo);
}
