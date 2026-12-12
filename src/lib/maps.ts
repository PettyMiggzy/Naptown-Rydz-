import { fn } from './api';

export interface Place { placeId: string; text: string }
export interface PlaceDetail { lat: number; lng: number; address: string; area: string }
export interface Route { miles: number; minutes: number; polyline: string }

/** All Google calls go through our `maps` Edge Function so the key never ships in the app. */
export const autocomplete = (q: string, lat?: number, lng?: number) =>
  fn<{ predictions: Place[] }>('maps', { op: 'autocomplete', q, lat, lng }).then((r) => r.predictions);
export const placeDetail = (placeId: string) => fn<PlaceDetail>('maps', { op: 'place', placeId });
export const reverseGeocode = (lat: number, lng: number) => fn<PlaceDetail>('maps', { op: 'reverse', lat, lng });
export const route = (o: { lat: number; lng: number }, d: { lat: number; lng: number }) =>
  fn<Route>('maps', { op: 'route', origin: o, dest: d });
