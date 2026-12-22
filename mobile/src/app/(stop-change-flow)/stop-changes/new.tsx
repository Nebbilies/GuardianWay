import { useAuthStore } from '@/auth/auth-store';
import { StopChangeForm } from '@/transport/stop-changes/form';

export default function StopChangeFormRoute() {
  const generation = useAuthStore((state) => state.sessionGeneration);
  return <StopChangeForm key={generation} />;
}
