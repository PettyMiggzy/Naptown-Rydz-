import { useLocalSearchParams } from 'expo-router';
import { Text } from 'react-native';
import MapView, { Marker } from 'react-native-maps';
import { colors } from '../../src/brand';
import { TRIP_STATUS_LABEL } from '../../src/core';
import { rpc } from '../../src/lib/api';
import { usePoll } from '../../src/lib/hooks';
import { Banner, Card, H1, P, Screen, Spinner } from '../../src/ui';

interface Shared { status: string; driver_first_name: string; vehicle: string; plate: string; pickup_area: string; dropoff_area: string; driver_location: { lat: number; lng: number } | null }

// Opened from a "follow my ride" link; needs no account.
export default function SharedTrip() {
  const { token } = useLocalSearchParams<{ token: string }>();
  const { data, error } = usePoll<Shared | null>(() => rpc<Shared | null>('get_shared_trip', { p_share_token: token }), 5000);
  if (!data && !error) return <Screen><Spinner /></Screen>;
  if (!data) return <Screen><H1>Link expired</H1><P dim>This ride is no longer being shared.</P></Screen>;
  const l = data.driver_location;
  return (
    <Screen>
      <H1>{TRIP_STATUS_LABEL[data.status] ?? data.status}</H1>
      <Banner tone="ok" text="You are following a friend's ride." />
      {l && (
        <MapView style={{ height: 260, borderRadius: 14 }} region={{ latitude: l.lat, longitude: l.lng, latitudeDelta: 0.04, longitudeDelta: 0.04 }}>
          <Marker coordinate={{ latitude: l.lat, longitude: l.lng }} pinColor={colors.brand} />
        </MapView>
      )}
      <Card>
        <Text style={{ fontSize: 18, fontWeight: '700' }}>{data.driver_first_name}</Text>
        <P>{data.vehicle}</P>
        <Text style={{ fontSize: 22, fontWeight: '800' }}>{data.plate}</Text>
        <P dim>{data.pickup_area} → {data.dropoff_area}</P>
      </Card>
    </Screen>
  );
}
