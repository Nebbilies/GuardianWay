import { apiRequest } from '@/auth/api-client';
import { loadAbsenceStudents } from '../absences/client';
import { createTripResultsApi } from './api';

export const loadStudents = loadAbsenceStudents;
export const tripResultsApi = createTripResultsApi(apiRequest);
