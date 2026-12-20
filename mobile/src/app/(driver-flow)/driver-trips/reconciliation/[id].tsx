import { Redirect, useLocalSearchParams } from 'expo-router';

import { useAuthStore } from '@/auth/auth-store';
import DriverTripReconciliationScreen from '@/transport/trips/driver-trip-reconciliation-screen';

export default function DriverTripReconciliationRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const generation = useAuthStore((state) => state.sessionGeneration);
  if (typeof id !== 'string' || !id) return <Redirect href="/" />;
  return <DriverTripReconciliationScreen key={generation + ':' + id} id={id} />;
}
