import type { ServiceId, StaffMemberId } from '@bookbone/core';

/**
 * Display-only data for Nori Dining. None of this is passed to the booking engine:
 * `loadConfig` silently drops fields it does not know, so display data lives beside
 * `engineConfig`, never inside it. Tables are modelled as staff entries.
 */

export interface ServicePresentation {
  readonly displayName: string;
  /** Party-size label, for example "Party of 4". */
  readonly partySizeLabel: string;
  readonly shortDescription: string;
}

export interface StaffPresentation {
  /** Table display name, for example "Table 3 (window, seats 2)". */
  readonly displayName: string;
  /** Number of seats at the table. Informational only, never read by the engine. */
  readonly seats: number;
}

export interface CatalogPresentation {
  readonly services: Readonly<Record<ServiceId, ServicePresentation>>;
  readonly staff: Readonly<Record<StaffMemberId, StaffPresentation>>;
}

export interface Branding {
  readonly businessName: string;
  readonly tagline: string;
  /** "#RRGGBB" */
  readonly primaryColor: string;
  /** "#RRGGBB" */
  readonly secondaryColor: string;
  /** "#RRGGBB" */
  readonly accentColor: string;
  /** Path relative to `examples/restaurant`. The file must exist. */
  readonly logoPath: string;
}

/** Builds a record keyed by branded identifiers from plain string keys. */
function keyed<K extends string, V>(entries: Readonly<Record<string, V>>): Readonly<Record<K, V>> {
  return entries as Readonly<Record<K, V>>;
}

export const catalogPresentation: CatalogPresentation = {
  services: keyed<ServiceId, ServicePresentation>({
    'party-of-2': {
      displayName: 'Table for 2',
      partySizeLabel: 'Party of 2',
      shortDescription: 'A 90-minute seating for two, at a 2-top or, if those are taken, a 4-top.',
    },
    'party-of-4': {
      displayName: 'Table for 4',
      partySizeLabel: 'Party of 4',
      shortDescription: 'A 105-minute seating for up to four, at a 4-top or the 6-top.',
    },
    'party-of-6': {
      displayName: 'Table for 6',
      partySizeLabel: 'Party of 6',
      shortDescription: 'A 2-hour seating for up to six, at the 6-top or the 8-top.',
    },
  }),
  staff: keyed<StaffMemberId, StaffPresentation>({
    t1: { displayName: 'Table 1 (window, seats 2)', seats: 2 },
    t2: { displayName: 'Table 2 (window, seats 2)', seats: 2 },
    t3: { displayName: 'Table 3 (window, seats 2)', seats: 2 },
    t4: { displayName: 'Table 4 (counter, seats 2)', seats: 2 },
    t5: { displayName: 'Table 5 (garden view, seats 4)', seats: 4 },
    t6: { displayName: 'Table 6 (garden view, seats 4)', seats: 4 },
    t7: { displayName: 'Table 7 (booth, seats 6)', seats: 6 },
    t8: { displayName: 'Table 8 (private room, seats 8)', seats: 8 },
  }),
};

export const branding: Branding = {
  businessName: 'Nori Dining',
  tagline: 'Seasonal Japanese dining in the heart of Tokyo.',
  primaryColor: '#1B2A24',
  secondaryColor: '#F4EBD9',
  accentColor: '#C8412B',
  logoPath: 'src/branding/logo.svg',
};
