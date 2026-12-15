import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { registrationErrorMessage } from './api';
import type { RegistrationSession } from './session';

import { AppText } from '@/components/app-text';
import { Stack } from '@/components/stack';
import { Alert, Card } from '@/components/ui';

import type { Registration } from './contracts';
import { groupRegistrationStops } from './detail-days';
import { directionLabels, formatCivilDate, serviceDirections } from './draft';
import { useRegistrationSession } from './registration-provider';
import {
  RegistrationLoadState,
  RegistrationPage,
  RegistrationStatus,
  summarizeRegistration,
} from './registration-ui';

function returnToList() {
  router.dismissTo('/registrations');
}

export function RegistrationDetailScreen() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const state = useRegistrationSession();
  if (state?.ready && typeof id === 'string')
    return <RegistrationDetail key={id} session={state.ready} id={id} />;
  return (
    <RegistrationPage title="Chi tiết đăng ký" onBack={returnToList}>
      <RegistrationLoadState error={state?.error} onRetry={state?.retry} />
    </RegistrationPage>
  );
}

function RegistrationDetail({
  session,
  id,
}: {
  session: RegistrationSession;
  id: string;
}) {
  const [result, setResult] = useState<{
    key?: string;
    data?: Registration;
    error?: string;
  }>({});
  const [attempt, setAttempt] = useState(0);
  const requestKey = id + ':' + attempt;
  useFocusEffect(
    useCallback(() => {
      let active = true;
      setResult({ key: requestKey });
      void session.get(id).then(
        (data) => {
          if (active) setResult({ key: requestKey, data });
        },
        (error) => {
          if (active)
            setResult({
              key: requestKey,
              error: registrationErrorMessage(error),
            });
        },
      );
      return () => {
        active = false;
      };
    }, [id, requestKey, session]),
  );
  const current = result.key === requestKey ? result : undefined;
  return (
    <RegistrationPage title="Chi tiết đăng ký" onBack={returnToList}>
      {current?.data ? (
        <Detail registration={current.data} />
      ) : (
        <RegistrationLoadState
          error={current?.error}
          onRetry={() => setAttempt((value) => value + 1)}
        />
      )}
    </RegistrationPage>
  );
}

function Detail({ registration }: { registration: Registration }) {
  const { dates } = summarizeRegistration(registration);

  return (
    <>
      <Card>
        <Stack gap="sm">
          <RegistrationStatus status={registration.status} />
          <AppText variant="sectionTitle">{registration.student.name}</AppText>
          <AppText variant="compact" tone="muted">
            {registration.student.code}
          </AppText>
        </Stack>
      </Card>
      {registration.reviewNote ? (
        <Alert
          severity={registration.status === 'REJECTED' ? 'danger' : 'info'}
          title="Phản hồi của trường"
        >
          {registration.reviewNote}
        </Alert>
      ) : null}
      <Stack gap="md">
        {serviceDirections.map((side) => {
          const groups = groupRegistrationStops(
            registration.days,
            side,
            dates.length,
          );
          if (!groups.length) return null;
          return (
            <Card key={side}>
              <Stack gap="md">
                <AppText variant="componentTitle" accessibilityRole="header">
                  {directionLabels[side]}
                </AppText>
                {groups.map((group) => (
                  <Stack key={group.key} gap="sm">
                    {group.displayDates.length ? (
                      <AppText variant="label" tone="muted">
                        {group.displayDates.map(formatCivilDate).join(', ')}
                      </AppText>
                    ) : null}
                    {group.approved ? (
                      <Stack gap="xs">
                        <AppText variant="label" tone="muted">
                          Điểm được duyệt
                        </AppText>
                        <AppText>{group.approved}</AppText>
                      </Stack>
                    ) : null}
                    {!group.approvedMatchesRequest ? (
                      <Stack gap="xs">
                        <AppText variant="label" tone="muted">
                          Điểm đề nghị
                        </AppText>
                        <AppText variant="compact">
                          {group.requested ?? 'Chưa có điểm đề nghị'}
                        </AppText>
                      </Stack>
                    ) : null}
                  </Stack>
                ))}
              </Stack>
            </Card>
          );
        })}
      </Stack>
      {dates.length ? (
        <Stack gap="xs">
          <AppText variant="componentTitle" accessibilityRole="header">
            Ngày đăng ký đi xe
          </AppText>
          <AppText variant="compact" tone="muted">
            {dates.map(formatCivilDate).join(', ')}
          </AppText>
        </Stack>
      ) : null}
    </>
  );
}
