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
