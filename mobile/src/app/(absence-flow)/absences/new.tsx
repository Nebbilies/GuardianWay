import { useAuthStore } from '@/auth/auth-store';
import { AbsenceFormScreen } from '@/transport/absences/form-screen';

export default function AbsenceFormRoute() {
  const generation = useAuthStore((state) => state.sessionGeneration);
  return <AbsenceFormScreen key={generation} />;
}
