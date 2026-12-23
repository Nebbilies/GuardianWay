import { useLocalSearchParams } from 'expo-router';
import { useAuthStore } from '@/auth/auth-store';
import { StopChangeResult } from '@/transport/stop-changes/history';

export default function StopChangeResultRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const generation = useAuthStore((state) => state.sessionGeneration);
  return <StopChangeResult key={generation + '/' + id} id={id} />;
}
