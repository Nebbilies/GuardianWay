import { Redirect, useLocalSearchParams } from 'expo-router';

import { useAuthStore } from '@/auth/auth-store';
import DriverTripDetailScreen from '@/transport/trips/driver-trip-detail-screen';

export default function DriverTripRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const generation = useAuthStore((state) => state.sessionGeneration);
  if (typeof id !== 'string' || !id) return <Redirect href="/" />;
  return <DriverTripDetailScreen key={generation + ':' + id} id={id} />;
}
