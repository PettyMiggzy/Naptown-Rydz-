import AsyncStorage from '@react-native-async-storage/async-storage';
import { Alert, Linking, Platform as RNPlatform } from 'react-native';
import { NAV_APP_LABEL, NavApp, navAppsFor, NavTarget, navUrls, Platform } from '../core/navigation';

const APP_KEY = 'cruz.nav.app';
const AUTO_KEY = 'cruz.nav.auto';
const LAST_AUTO_KEY = 'cruz.nav.lastAuto';

const platform: Platform = RNPlatform.OS === 'ios' ? 'ios' : 'android';
export const availableNavApps = (): NavApp[] => navAppsFor(platform);

export async function getNavApp(): Promise<NavApp | null> {
  const v = await AsyncStorage.getItem(APP_KEY);
  return v && (availableNavApps() as string[]).includes(v) ? (v as NavApp) : null;
}
export const setNavApp = (app: NavApp) => AsyncStorage.setItem(APP_KEY, app);

/** Open directions automatically when a ride is accepted / started. On unless the driver turns it off. */
export async function getAutoNav(): Promise<boolean> {
  return (await AsyncStorage.getItem(AUTO_KEY)) !== 'off';
}
export const setAutoNav = (on: boolean) => AsyncStorage.setItem(AUTO_KEY, on ? 'on' : 'off');

/** Try each URL for the app in order; true once one opens. */
async function openIn(app: NavApp, t: NavTarget): Promise<boolean> {
  for (const url of navUrls(app, platform, t)) {
    try {
      await Linking.openURL(url);
      return true;
    } catch {
      // app not installed or scheme not handled: try the next (https) form
    }
  }
  return false;
}

/** Ask which app to use; the choice is remembered (changeable in Driver account). */
function choose(title: string): Promise<NavApp | null> {
  return new Promise((resolve) => {
    Alert.alert(title, 'Open directions in:', [
      ...availableNavApps().map((a) => ({ text: NAV_APP_LABEL[a], onPress: () => resolve(a) })),
      { text: 'Not now', style: 'cancel' as const, onPress: () => resolve(null) },
    ], { cancelable: true, onDismiss: () => resolve(null) });
  });
}

/** Open turn-by-turn in the driver's chosen app, asking once if they haven't chosen. */
export async function navigate(t: NavTarget, title: string): Promise<void> {
  let app = await getNavApp();
  if (!app) {
    app = await choose(title);
    if (!app) return;
    await setNavApp(app);
  }
  if (!(await openIn(app, t))) {
    Alert.alert(`Couldn't open ${NAV_APP_LABEL[app]}`, 'Pick another navigation app in Driver account.');
  }
}

/**
 * Open directions automatically once per trip leg (pickup, then drop-off), so drivers aren't
 * thrown back into the nav app every time they reopen Crüz.
 */
export async function autoNavigateOnce(tripId: string, leg: 'pickup' | 'dropoff', t: NavTarget, title: string): Promise<void> {
  if (!(await getAutoNav())) return;
  const mark = `${tripId}:${leg}`;
  if ((await AsyncStorage.getItem(LAST_AUTO_KEY)) === mark) return;
  await AsyncStorage.setItem(LAST_AUTO_KEY, mark);
  await navigate(t, title);
}
