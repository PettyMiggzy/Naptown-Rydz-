// The ONE place the product name and look live. Renaming the app = editing this file
// (plus the native identifiers read by app.config.ts).
export const BRAND = {
  name: 'Crüz', // display name; identifiers below must stay plain ASCII
  slug: 'gocruz',
  scheme: 'gocruz',
  bundleId: 'app.gocruz', // reverse of gocruz.app; iOS bundle ID and Android package
  merchantId: 'merchant.app.gocruz',
  tagline: 'Name your price. Get a ride.',
  website: 'https://gocruz.app',
  supportEmail: 'support@gocruz.app',
} as const;

export const colors = {
  bg: '#F6F7F9',
  card: '#FFFFFF',
  ink: '#101418',
  sub: '#5B6670',
  line: '#E3E7EB',
  brand: '#0B6E4F',
  brandInk: '#FFFFFF',
  accent: '#FFB703',
  danger: '#C62828',
  warn: '#B26A00',
  ok: '#1B7F3B',
} as const;

/** Night palette, matching gocruz.app. Used by the driver ride board (drivers work at night). */
export const night = {
  bg: '#0A0B0D',
  card: '#15181D',
  card2: '#1B1F25',
  line: 'rgba(255,255,255,0.08)',
  line2: 'rgba(255,255,255,0.14)',
  ink: '#F4F1EA',
  sub: '#A7ABB3',
  mute: '#6F747D',
  amber: '#FFB703',
  amberInk: '#1A1200',
  amberSoft: 'rgba(255,183,3,0.12)',
  teal: '#3CCF9E',
  danger: '#FF6B5E',
} as const;
