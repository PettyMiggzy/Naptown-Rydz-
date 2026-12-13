// Google Maps proxy: keeps the server key off the device and limits what the app can ask.
// Ops: autocomplete | place | reverse | route. Requires a signed-in user.
//
// Uses the APIs a new Google Cloud project can enable (Places API (New), Routes API, Geocoding
// API); the legacy Places and Directions APIs can't be enabled on projects created after
// March 2025. Kept to Essentials-tier fields so usage stays inside the free monthly caps:
// - autocomplete + place share a session token, which makes the autocomplete calls free and
//   bills one Place Details Essentials call per chosen place;
// - route is TRAFFIC_UNAWARE (Compute Routes Essentials). Fares use miles, not minutes.
import { userClient } from '../_shared/clients.ts';
import { env, json } from '../_shared/env.ts';

const GEOCODE = 'https://maps.googleapis.com/maps/api/geocode/json';
const PLACES = 'https://places.googleapis.com/v1';
const ROUTES = 'https://routes.googleapis.com/directions/v2:computeRoutes';

type Component = { name: string; types: string[] };

/** "Broad Ripple" style short area from address components (neighborhood/locality). */
function areaOf(components: Component[]): string {
  const pick = (t: string) => components.find((c) => c.types.includes(t))?.name;
  return pick('neighborhood') ?? pick('sublocality') ?? pick('locality') ?? pick('administrative_area_level_2') ?? 'Nearby';
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
/** Session tokens come from the app; accept only a plain UUID-ish string. */
const token = (v: unknown) => (typeof v === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(v) ? v : undefined);

async function google(url: string, init: RequestInit): Promise<Record<string, unknown>> {
  const res = await fetch(url, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`google ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
  return body;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json(405, { error: 'METHOD_NOT_ALLOWED' });
  const { data: auth } = await userClient(req).auth.getUser();
  if (!auth?.user) return json(401, { error: 'NOT_AUTHENTICATED' });
  const key = env('GOOGLE_MAPS_SERVER_KEY');
  const b = await req.json().catch(() => ({}));

  try {
    if (b.op === 'autocomplete') {
      if (typeof b.q !== 'string' || b.q.trim().length < 3) return json(200, { predictions: [] });
      const lat = num(b.lat), lng = num(b.lng);
      const r = await google(`${PLACES}/places:autocomplete`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': key,
          'X-Goog-FieldMask': 'suggestions.placePrediction.placeId,suggestions.placePrediction.text.text',
        },
        body: JSON.stringify({
          input: b.q.slice(0, 120),
          includedRegionCodes: ['us'],
          sessionToken: token(b.sessionToken),
          ...(lat != null && lng != null
            ? { locationBias: { circle: { center: { latitude: lat, longitude: lng }, radius: 50000 } } }
            : {}),
        }),
      });
      const suggestions = (r.suggestions ?? []) as { placePrediction?: { placeId: string; text?: { text: string } } }[];
      return json(200, {
        predictions: suggestions
          .map((s) => s.placePrediction)
          .filter((p): p is { placeId: string; text?: { text: string } } => !!p?.placeId)
          .slice(0, 6)
          .map((p) => ({ placeId: p.placeId, text: p.text?.text ?? '' })),
      });
    }

    if (b.op === 'place') {
      if (typeof b.placeId !== 'string' || !/^[A-Za-z0-9_-]{10,300}$/.test(b.placeId)) {
        return json(400, { error: 'BAD_PLACE_ID' });
      }
      const u = new URL(`${PLACES}/places/${b.placeId}`);
      const st = token(b.sessionToken);
      if (st) u.searchParams.set('sessionToken', st);
      const g = await google(u.toString(), {
        headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'location,formattedAddress,addressComponents' },
      }) as {
        location?: { latitude: number; longitude: number };
        formattedAddress?: string;
        addressComponents?: { longText: string; types: string[] }[];
      };
      if (!g.location) return json(404, { error: 'PLACE_NOT_FOUND' });
      return json(200, {
        lat: g.location.latitude, lng: g.location.longitude,
        address: g.formattedAddress ?? '',
        area: areaOf((g.addressComponents ?? []).map((c) => ({ name: c.longText, types: c.types }))),
      });
    }

    if (b.op === 'reverse') {
      const lat = num(b.lat), lng = num(b.lng);
      if (lat == null || lng == null) return json(400, { error: 'BAD_COORDINATES' });
      const u = new URL(GEOCODE);
      u.searchParams.set('latlng', `${lat},${lng}`);
      u.searchParams.set('key', key);
      const r = await google(u.toString(), {}) as {
        results?: { geometry: { location: { lat: number; lng: number } }; formatted_address: string;
          address_components?: { long_name: string; types: string[] }[] }[];
      };
      const g = r.results?.[0];
      if (!g) return json(404, { error: 'PLACE_NOT_FOUND' });
      return json(200, {
        lat: g.geometry.location.lat, lng: g.geometry.location.lng,
        address: g.formatted_address,
        area: areaOf((g.address_components ?? []).map((c) => ({ name: c.long_name, types: c.types }))),
      });
    }

    if (b.op === 'route') {
      const o = { lat: num(b.origin?.lat), lng: num(b.origin?.lng) };
      const d = { lat: num(b.dest?.lat), lng: num(b.dest?.lng) };
      if (o.lat == null || o.lng == null || d.lat == null || d.lng == null) return json(400, { error: 'BAD_COORDINATES' });
      const r = await google(ROUTES, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': key,
          'X-Goog-FieldMask': 'routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline',
        },
        body: JSON.stringify({
          origin: { location: { latLng: { latitude: o.lat, longitude: o.lng } } },
          destination: { location: { latLng: { latitude: d.lat, longitude: d.lng } } },
          travelMode: 'DRIVE',
          routingPreference: 'TRAFFIC_UNAWARE',
        }),
      }) as { routes?: { distanceMeters?: number; duration?: string; polyline?: { encodedPolyline?: string } }[] };
      const rt = r.routes?.[0];
      if (!rt || rt.distanceMeters == null) return json(404, { error: 'NO_ROUTE' });
      const seconds = parseInt(rt.duration ?? '0', 10) || 0;
      return json(200, {
        miles: Math.round((rt.distanceMeters / 1609.344) * 10) / 10,
        minutes: Math.max(1, Math.round(seconds / 60)),
        polyline: rt.polyline?.encodedPolyline ?? '',
      });
    }

    return json(400, { error: 'UNKNOWN_OP' });
  } catch (e) {
    console.error('maps', e);
    return json(502, { error: 'MAPS_UNAVAILABLE' });
  }
});
