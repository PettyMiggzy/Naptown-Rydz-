// Turn-by-turn hand-off to the driver's own navigation app. Pure URL building (tested in Jest);
// src/lib/navigation.ts does the opening, the fallbacks and the saved preference.

export type NavApp = 'google' | 'waze' | 'apple';
export type Platform = 'ios' | 'android';

export interface NavTarget {
  lat?: number | null;
  lng?: number | null;
  /** Used when the pin is missing. */
  address: string;
}

export const NAV_APP_LABEL: Record<NavApp, string> = { google: 'Google Maps', waze: 'Waze', apple: 'Apple Maps' };

/** Apple Maps only exists on iOS. */
export function navAppsFor(platform: Platform): NavApp[] {
  return platform === 'ios' ? ['google', 'waze', 'apple'] : ['google', 'waze'];
}

const hasPin = (t: NavTarget) =>
  typeof t.lat === 'number' && typeof t.lng === 'number' && Number.isFinite(t.lat) && Number.isFinite(t.lng);

/**
 * URLs to try in order: the app's own scheme first (straight into driving directions), then a
 * universal https link that opens the app if installed or the web/store page if not.
 */
export function navUrls(app: NavApp, platform: Platform, t: NavTarget): string[] {
  const dest = hasPin(t) ? `${t.lat},${t.lng}` : encodeURIComponent(t.address);
  switch (app) {
    case 'google':
      return [
        platform === 'android'
          ? `google.navigation:q=${dest}&mode=d`
          : `comgooglemaps://?daddr=${dest}&directionsmode=driving`,
        `https://www.google.com/maps/dir/?api=1&destination=${dest}&travelmode=driving&dir_action=navigate`,
      ];
    case 'waze':
      return [
        hasPin(t)
          ? `https://waze.com/ul?ll=${dest}&navigate=yes`
          : `https://waze.com/ul?q=${dest}&navigate=yes`,
      ];
    case 'apple':
      return [`maps://?daddr=${dest}&dirflg=d`, `https://maps.apple.com/?daddr=${dest}&dirflg=d`];
  }
}
