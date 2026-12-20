import { useAuthStore } from '@/auth/auth-store';
import { AbsenceHistoryScreen } from '@/transport/absences/history-screen';

export default function AbsenceHistoryRoute() {
  const generation = useAuthStore((state) => state.sessionGeneration);
  return <AbsenceHistoryScreen key={generation} />;
}
