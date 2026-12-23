import { apiRequest } from '@/auth/api-client';
import { createRegistrationApi } from '../registrations/api';
import { createStopChangeApi, withDeadline } from './api';

const registrations = createRegistrationApi(apiRequest);
export const stopChangeApi = createStopChangeApi(apiRequest);
export const loadStudents = (signal: AbortSignal) =>
  withDeadline(registrations.students, signal);
export const loadPoints = (signal: AbortSignal) =>
  withDeadline(
    (requestSignal) =>
      createRegistrationApi((path, init) =>
        apiRequest(path, { ...init, signal: requestSignal }),
      ).servicePoints(),
    signal,
  );
