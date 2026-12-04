import type { ServiceId, StaffMemberId } from '@bookbone/core';

/**
 * Display-only data for Atlas Strategy Studio. None of this is passed to the booking engine:
 * `loadConfig` silently drops fields it does not know, so display data lives beside
 * `engineConfig`, never inside it.
 */

export interface ServicePresentation {
  readonly displayName: string;
  readonly shortDescription: string;
  /** Informational only. Never read by any booking calculation. */
  readonly displayPrice: { readonly amount: number; readonly currency: string };
}

export interface StaffPresentation {
  readonly displayName: string;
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
  /** Path relative to `examples/consultant`. The file must exist. */
  readonly logoPath: string;
}

/** Builds a record keyed by branded identifiers from plain string keys. */
function keyed<K extends string, V>(entries: Readonly<Record<string, V>>): Readonly<Record<K, V>> {
  return entries as Readonly<Record<K, V>>;
}

export const catalogPresentation: CatalogPresentation = {
  services: keyed<ServiceId, ServicePresentation>({
    'intro-call': {
      displayName: 'Intro Call',
      shortDescription: 'A 30-minute video call to scope your challenge and find the right fit.',
      displayPrice: { amount: 0, currency: 'USD' },
    },
    'strategy-session': {
      displayName: 'Strategy Session',
      shortDescription: 'One-on-one working session with a written action plan afterwards.',
      displayPrice: { amount: 240, currency: 'USD' },
    },
    workshop: {
      displayName: 'Workshop',
      shortDescription: 'A focused 90-minute team workshop on roadmap and priorities.',
      displayPrice: { amount: 480, currency: 'USD' },
    },
  }),
  staff: keyed<StaffMemberId, StaffPresentation>({
    priya: { displayName: 'Priya' },
    tom: { displayName: 'Tom' },
  }),
};

export const branding: Branding = {
  businessName: 'Atlas Strategy Studio',
  tagline: 'Clear strategy for growing teams.',
  primaryColor: '#0B3C5D',
  secondaryColor: '#E8F4F8',
  accentColor: '#1CA3A3',
  logoPath: 'src/branding/logo.svg',
};
