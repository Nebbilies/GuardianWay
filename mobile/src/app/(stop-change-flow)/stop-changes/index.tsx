import { useAuthStore } from '@/auth/auth-store';
import { StopChangeHistory } from '@/transport/stop-changes/history';

export default function StopChangeHistoryRoute() {
  const generation = useAuthStore((state) => state.sessionGeneration);
  return <StopChangeHistory key={generation} />;
}
