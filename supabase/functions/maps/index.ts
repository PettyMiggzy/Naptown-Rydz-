// Google Maps proxy: keeps the server key off the device and limits what the app can ask.
// Ops: autocomplete | place | reverse | route. Requires a signed-in user.
import { userClient } from '../_shared/clients.ts';
import { env, json } from '../_shared/env.ts';

const G = 'https://maps.googleapis.com/maps/api';

/** "Indianapolis" style short area from geocode components (neighborhood/locality). */
function areaOf(components: { long_name: string; types: string[] }[]): string {
  const pick = (t: string) => components.find((c) => c.types.includes(t))?.long_name;
  return pick('neighborhood') ?? pick('sublocality') ?? pick('locality') ?? pick('administrative_area_level_2') ?? 'Nearby';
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
      const u = new URL(`${G}/place/autocomplete/json`);
      u.searchParams.set('input', b.q.slice(0, 120));
      u.searchParams.set('components', 'country:us');
      if (Number.isFinite(b.lat) && Number.isFinite(b.lng)) {
        u.searchParams.set('location', `${b.lat},${b.lng}`);
        u.searchParams.set('radius', '60000');
      }
      u.searchParams.set('key', key);
      const r = await (await fetch(u)).json();
      return json(200, {
        predictions: (r.predictions ?? []).slice(0, 6).map((p: { place_id: string; description: string }) =>
          ({ placeId: p.place_id, text: p.description })),
      });
    }
    if (b.op === 'place' || b.op === 'reverse') {
      const u = new URL(`${G}/geocode/json`);
      if (b.op === 'place') u.searchParams.set('place_id', String(b.placeId));
      else u.searchParams.set('latlng', `${Number(b.lat)},${Number(b.lng)}`);
      u.searchParams.set('key', key);
      const r = await (await fetch(u)).json();
      const g = r.results?.[0];
      if (!g) return json(404, { error: 'PLACE_NOT_FOUND' });
      return json(200, {
        lat: g.geometry.location.lat, lng: g.geometry.location.lng,
        address: g.formatted_address, area: areaOf(g.address_components ?? []),
      });
    }
    if (b.op === 'route') {
      const u = new URL(`${G}/directions/json`);
      u.searchParams.set('origin', `${Number(b.origin?.lat)},${Number(b.origin?.lng)}`);
      u.searchParams.set('destination', `${Number(b.dest?.lat)},${Number(b.dest?.lng)}`);
      u.searchParams.set('departure_time', 'now');
      u.searchParams.set('key', key);
      const r = await (await fetch(u)).json();
      const leg = r.routes?.[0]?.legs?.[0];
      if (!leg) return json(404, { error: 'NO_ROUTE' });
      return json(200, {
        miles: Math.round((leg.distance.value / 1609.344) * 10) / 10,
        minutes: Math.max(1, Math.round((leg.duration_in_traffic ?? leg.duration).value / 60)),
        polyline: r.routes[0].overview_polyline.points,
      });
    }
    return json(400, { error: 'UNKNOWN_OP' });
  } catch (e) {
    console.error('maps', e);
    return json(502, { error: 'MAPS_UNAVAILABLE' });
  }
});
