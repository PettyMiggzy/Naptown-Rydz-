import { fn } from './api';

export interface Place { placeId: string; text: string }
export interface PlaceDetail { lat: number; lng: number; address: string; area: string }
export interface Route { miles: number; minutes: number; polyline: string }

/**
 * One Google "autocomplete session": every keystroke search plus the final pick share a token,
 * so Google bills only the pick (one Place Details call) and the searches are free.
 * Start a new one each time the rider begins a new search.
 */
export function newSearchSession(): string {
  // RFC 4122 v4 shape; Math.random is fine here (a billing grouping id, not a secret).
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/** All Google calls go through our `maps` Edge Function so the key never ships in the app. */
export const autocomplete = (q: string, lat?: number, lng?: number, sessionToken?: string) =>
  fn<{ predictions: Place[] }>('maps', { op: 'autocomplete', q, lat, lng, sessionToken }).then((r) => r.predictions);
export const placeDetail = (placeId: string, sessionToken?: string) =>
  fn<PlaceDetail>('maps', { op: 'place', placeId, sessionToken });
export const reverseGeocode = (lat: number, lng: number) => fn<PlaceDetail>('maps', { op: 'reverse', lat, lng });
export const route = (o: { lat: number; lng: number }, d: { lat: number; lng: number }) =>
  fn<Route>('maps', { op: 'route', origin: o, dest: d });
