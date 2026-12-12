import type { ExpoConfig } from 'expo/config';
import { BRAND } from './src/brand';

const BUNDLE_ID = BRAND.bundleId; // placeholder: confirm before first store build
const ALWAYS_LOCATION_TEXT =
  'Drivers: your location is recorded while you are online and during trips, even when the app is in the background, to match you with riders, show riders your arrival, and report insured mileage as required by state law.';
const MAPS_KEY = process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY ?? '';

const config: ExpoConfig = {
  name: BRAND.name,
  slug: BRAND.slug,
  scheme: BRAND.scheme,
  version: '0.1.0',
  orientation: 'portrait',
  icon: './assets/icon.png', // Crüz mark (generated with Venice); same mark as the website favicon
  userInterfaceStyle: 'automatic',
  ios: {
    bundleIdentifier: BUNDLE_ID,
    supportsTablet: false,
    config: { googleMapsApiKey: MAPS_KEY },
    infoPlist: {
      UIBackgroundModes: ['location'],
      NSLocationWhenInUseUsageDescription:
        `${BRAND.name} uses your location to set your pickup point and show nearby drivers.`,
    },
  },
  android: {
    package: BUNDLE_ID,
    config: { googleMaps: { apiKey: MAPS_KEY } },
    permissions: [
      'ACCESS_COARSE_LOCATION',
      'ACCESS_FINE_LOCATION',
      'ACCESS_BACKGROUND_LOCATION',
      'FOREGROUND_SERVICE',
      'FOREGROUND_SERVICE_LOCATION',
    ],
    // Added transitively by expo-image-picker; we never record audio.
    blockedPermissions: ['android.permission.RECORD_AUDIO'],
  },
  plugins: [
    'expo-router',
    'expo-secure-store',
    'expo-dev-client',
    [
      'expo-location',
      {
        isIosBackgroundLocationEnabled: true,
        isAndroidBackgroundLocationEnabled: true,
        isAndroidForegroundServiceEnabled: true,
        locationAlwaysAndWhenInUsePermission: ALWAYS_LOCATION_TEXT,
        locationAlwaysPermission: ALWAYS_LOCATION_TEXT,
      },
    ],
    [
      'expo-image-picker',
      {
        photosPermission: 'Drivers upload photos of their license, insurance card and registration for verification.',
        cameraPermission: 'Drivers take photos of their license, insurance card and registration for verification.',
        microphonePermission: false,
      },
    ],
    ['@stripe/stripe-react-native', { merchantIdentifier: BRAND.merchantId, enableGooglePay: true }],
  ],
  experiments: { typedRoutes: true },
};

export default config;
