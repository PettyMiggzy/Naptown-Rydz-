// The ONE place the product name and look live. Renaming the app = editing this file
// (plus the native identifiers read by app.config.ts).
export const BRAND = {
  name: 'SlideThru', // working name — not final
  slug: 'slidethru',
  scheme: 'slidethru',
  bundleId: 'com.slidethru.app',
  merchantId: 'merchant.com.slidethru',
  tagline: 'Name your price. Get a ride.',
  supportEmail: 'support@example.com', // placeholder until a domain is bought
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
