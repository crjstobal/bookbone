import type { ServiceId, StaffMemberId } from '@bookbone/core';

/**
 * Display-only data for the barbershop. None of this is passed to the booking engine:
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
  /** Path relative to `examples/barbershop`. The file must exist. */
  readonly logoPath: string;
}

/** Builds a record keyed by branded identifiers from plain string keys. */
function keyed<K extends string, V>(entries: Readonly<Record<string, V>>): Readonly<Record<K, V>> {
  return entries as Readonly<Record<K, V>>;
}

export const catalogPresentation: CatalogPresentation = {
  services: keyed<ServiceId, ServicePresentation>({
    'mens-cut': {
      displayName: "Men's Cut",
      shortDescription: 'Classic scissor or clipper cut, finished with a hot towel.',
      displayPrice: { amount: 18, currency: 'EUR' },
    },
    'beard-trim': {
      displayName: 'Beard Trim',
      shortDescription: 'Shape and trim with a straight-razor neck line.',
      displayPrice: { amount: 12, currency: 'EUR' },
    },
    color: {
      displayName: 'Color',
      shortDescription: 'Full color treatment with wash and style.',
      displayPrice: { amount: 55, currency: 'EUR' },
    },
  }),
  staff: keyed<StaffMemberId, StaffPresentation>({
    marco: { displayName: 'Marco' },
    lucia: { displayName: 'Lucía' },
    diego: { displayName: 'Diego' },
  }),
};

export const branding: Branding = {
  businessName: 'Barbería Sombra',
  tagline: 'Sharp cuts in the heart of Madrid.',
  primaryColor: '#1F2933',
  secondaryColor: '#F5EFE6',
  accentColor: '#C8553D',
  logoPath: 'src/branding/logo.svg',
};
