import { BRAND } from '../brand';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { supabase } from './supabase';

export const DRIVER_LOCATION_TASK = 'naptown-driver-location';
const QUEUE_KEY = 'naptown.locationQueue';
const MAX_QUEUE = 2000; // ~3 hours at 5 s; oldest dropped beyond this
const MAX_BATCH = 200; // server limit per ingest_location call

type QueuedPoint = {
  lat: number;
  lng: number;
  heading: number | null;
  speed: number | null;
  accuracy: number | null;
  recorded_at: string;
};

async function readQueue(): Promise<QueuedPoint[]> {
  const raw = await AsyncStorage.getItem(QUEUE_KEY);
  return raw ? (JSON.parse(raw) as QueuedPoint[]) : [];
}

/**
 * Send queued points to the server. Points stay queued while offline so Period 1-3 mileage
 * survives dead zones. The server assigns the insurance period, never the client.
 * Note: the server drops points older than 15 minutes, so long outages still lose data.
 */
export async function flushLocationQueue(): Promise<void> {
  let queue = await readQueue();
  while (queue.length > 0) {
    const batch = queue.slice(0, MAX_BATCH);
    const { error } = await supabase.rpc('ingest_location', { p_points: batch });
    if (error) {
      // NOT_ONLINE: the session ended server-side; these points can't be attributed.
      if (error.message === 'NOT_ONLINE') queue = [];
      break;
    }
    queue = queue.slice(batch.length);
  }
  await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
}

TaskManager.defineTask<{ locations: Location.LocationObject[] }>(DRIVER_LOCATION_TASK, async ({ data, error }) => {
  if (error || !data) return;
  const points: QueuedPoint[] = data.locations.map((l) => ({
    lat: l.coords.latitude,
    lng: l.coords.longitude,
    heading: l.coords.heading ?? null,
    speed: l.coords.speed ?? null,
    accuracy: l.coords.accuracy ?? null,
    recorded_at: new Date(l.timestamp).toISOString(),
  }));
  const queue = [...(await readQueue()), ...points].slice(-MAX_QUEUE);
  await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
  await flushLocationQueue();
});

/** Ask for foreground then background ("Always") permission. Returns true if both granted. */
export async function requestDriverLocationPermissions(): Promise<boolean> {
  const fg = await Location.requestForegroundPermissionsAsync();
  if (fg.status !== 'granted') return false;
  const bg = await Location.requestBackgroundPermissionsAsync();
  return bg.status === 'granted';
}

export async function startDriverTracking(): Promise<void> {
  if (await Location.hasStartedLocationUpdatesAsync(DRIVER_LOCATION_TASK)) return;
  await Location.startLocationUpdatesAsync(DRIVER_LOCATION_TASK, {
    accuracy: Location.Accuracy.High,
    timeInterval: 5000,
    distanceInterval: 15,
    deferredUpdatesInterval: 5000,
    pausesUpdatesAutomatically: false,
    activityType: Location.ActivityType.AutomotiveNavigation,
    showsBackgroundLocationIndicator: true,
    foregroundService: {
      notificationTitle: `${BRAND.name}: you are online`,
      notificationBody: 'Location is shared for ride matching and insured-mileage reporting.',
    },
  });
}

export async function stopDriverTracking(): Promise<void> {
  if (await Location.hasStartedLocationUpdatesAsync(DRIVER_LOCATION_TASK)) {
    await Location.stopLocationUpdatesAsync(DRIVER_LOCATION_TASK);
  }
  await flushLocationQueue();
}
