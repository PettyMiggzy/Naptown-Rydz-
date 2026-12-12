import * as Location from 'expo-location';

export interface Fix { lat: number; lng: number }

/** One foreground GPS fix, or null if permission is denied / unavailable. */
export async function currentFix(): Promise<Fix | null> {
  const perm = await Location.requestForegroundPermissionsAsync();
  if (perm.status !== 'granted') return null;
  try {
    const p = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
    return { lat: p.coords.latitude, lng: p.coords.longitude };
  } catch {
    return null;
  }
}
