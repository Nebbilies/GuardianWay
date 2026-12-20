import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { AppHeader } from '@/components/app-header';
import { AppText } from '@/components/app-text';
import { Screen } from '@/components/screen';
import { Stack } from '@/components/stack';
import { Alert, Button } from '@/components/ui';
import { MaterialIcon } from '@/components/ui/material-icon';
import { colors } from '@/constants/theme';
import { registrationErrorMessage } from '../registrations/api';
import type { LinkedStudent } from '../registrations/contracts';
import {
  directionLabels,
  formatCivilDate,
  serviceDirections,
} from '../registrations/draft';
import { OptionSheet, SingleDateSheet } from '../registrations/picker-sheet';
import { absenceErrorMessage, absenceSubmissionUncertain } from './api';
import { absenceApi, loadAbsenceStudents } from './client';
import {
  absenceInput,
  type AbsenceDetail,
  type AbsenceDraft,
  type AbsenceInput,
  type AbsenceReceipt,
} from './contracts';
import { AbsenceOutcome } from './outcome';

const emptyDraft: AbsenceDraft = {
  studentId: '',
  serviceDate: '',
  direction: '',
};

function backToHistory() {
  if (router.canGoBack()) router.back();
  else router.replace('/absences');
}

export function AbsenceFormScreen() {
  const [students, setStudents] = useState<LinkedStudent[] | null>(null);
  const [studentsError, setStudentsError] = useState<string | null>(null);
  const [studentAttempt, setStudentAttempt] = useState(0);
  const [draft, setDraft] = useState(emptyDraft);
  const [picker, setPicker] = useState<'student' | 'date' | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [retryInput, setRetryInput] = useState<AbsenceInput | null>(null);
  const [receipt, setReceipt] = useState<AbsenceReceipt | null>(null);
  const [detail, setDetail] = useState<AbsenceDetail | undefined>();
  const [detailError, setDetailError] = useState<string | null>(null);
  const action = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void loadAbsenceStudents(controller.signal)
      .then((linked) => {
        if (!controller.signal.aborted)
          setStudents(
            linked.filter((row) => row.canRequest && row.status === 'ACTIVE'),
          );
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setStudentsError(registrationErrorMessage(error));
      });
    return () => controller.abort();
  }, [studentAttempt]);
  useEffect(() => () => action.current?.abort(), []);

  const student = students?.find((row) => row.id === draft.studentId);
  const validated = student ? absenceInput(draft) : null;

  async function readDetails(id: string, controller: AbortController) {
    setDetailError(null);
    try {
      const details = await absenceApi.get(id, controller.signal);
      if (!controller.signal.aborted) setDetail(details);
    } catch (error) {
      if (!controller.signal.aborted)
        setDetailError(absenceErrorMessage(error));
    }
  }

  async function submit() {
    const input = retryInput ?? validated;
    if (!input || action.current) return;
    const controller = new AbortController();
    action.current = controller;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const saved = await absenceApi.submit(input, controller.signal);
      if (controller.signal.aborted) return;
      setRetryInput(null);
      setReceipt(saved);
      await readDetails(saved.id, controller);
    } catch (error) {
      if (controller.signal.aborted) return;
      const uncertain = absenceSubmissionUncertain(error);
      setRetryInput(uncertain ? input : null);
      setSubmitError(
        uncertain
          ? 'Chưa rõ yêu cầu đã được lưu. Gửi lại cùng thông tin để kiểm tra kết quả.'
          : absenceErrorMessage(error),
      );
    } finally {
      action.current = null;
      if (!controller.signal.aborted) setSubmitting(false);
    }
  }

  async function retryDetail(id: string) {
    if (action.current) return;
    const controller = new AbortController();
    action.current = controller;
    try {
      await readDetails(id, controller);
    } finally {
      action.current = null;
    }
  }

  function updateDraft(change: Partial<AbsenceDraft>) {
    setDraft((previous) => ({ ...previous, ...change }));
    setSubmitError(null);
    setPicker(null);
  }

  return (
    <View style={styles.page}>
      <AppHeader
        title={receipt ? 'Kết quả báo nghỉ' : 'Báo nghỉ xe'}
        onBack={backToHistory}
      />
      <Screen scroll edges={['left', 'right', 'bottom']}>
        {receipt ? (
          <Stack gap="lg" accessibilityLiveRegion="polite">
            <AbsenceOutcome
              result={detail ?? receipt}
              detail={detail}
              studentName={student?.name ?? 'Học sinh đã chọn'}
              heading
            />
            {detailError ? (
              <Alert
                severity="warning"
                title="Chưa tải được thời điểm gửi và thông tin chuyến"
                action={
                  <Button
                    variant="secondary"
                    onPress={() => void retryDetail(receipt.id)}
                  >
                    Tải lại chi tiết
                  </Button>
                }
              >
                {detailError}
              </Alert>
            ) : !detail ? (
              <AppText tone="muted">
                Đang kiểm tra thời điểm gửi và thông tin chuyến…
              </AppText>
            ) : null}
            <Button fullWidth onPress={backToHistory}>
              Về lịch sử báo nghỉ
            </Button>
          </Stack>
        ) : (
          <Stack gap="xl">
            {!students && !studentsError && (
              <ActivityIndicator
                accessibilityLabel="Đang tải danh sách học sinh"
                color={colors.primary}
              />
            )}
            {studentsError && (
              <Alert
                severity="warning"
                title="Chưa tải được danh sách học sinh"
                action={
                  <Button
                    variant="secondary"
                    onPress={() => {
                      setStudentsError(null);
                      setStudentAttempt((count) => count + 1);
                    }}
                  >
                    Thử tải lại
                  </Button>
                }
              >
                {studentsError}
              </Alert>
            )}
            {students?.length === 0 && (
              <AppText tone="muted">
                Hiện không có học sinh bạn được phép báo nghỉ. Liên hệ nhà
                trường nếu cần hỗ trợ.
              </AppText>
            )}
            {!!students?.length && (
              <>
                <Stack gap="sm">
                  <AppText variant="compact" accessibilityRole="header">
                    Học sinh
                  </AppText>
                  <Button
                    variant="secondary"
                    fullWidth
                    leftIcon={<MaterialIcon name="chevron_right" />}
                    disabled={submitting || !!retryInput}
                    onPress={() => setPicker('student')}
                    accessibilityLabel={
                      student ? `Học sinh, ${student.name}` : 'Chọn học sinh'
                    }
                  >
                    {student?.name ?? 'Chọn học sinh'}
                  </Button>
                </Stack>
                <Stack gap="sm">
                  <AppText variant="compact" accessibilityRole="header">
                    Ngày nghỉ
                  </AppText>
                  <Button
                    variant="secondary"
                    fullWidth
                    leftIcon={<MaterialIcon name="schedule" />}
                    disabled={submitting || !!retryInput}
                    onPress={() => setPicker('date')}
                    accessibilityLabel={
                      draft.serviceDate
                        ? `Ngày nghỉ, ${formatCivilDate(draft.serviceDate)}`
                        : 'Chọn ngày nghỉ'
                    }
                  >
                    {draft.serviceDate
                      ? formatCivilDate(draft.serviceDate)
                      : 'Chọn ngày nghỉ'}
                  </Button>
                </Stack>
                <Stack gap="sm">
                  <AppText variant="compact" accessibilityRole="header">
                    Chiều nghỉ
                  </AppText>
                  <Stack
                    direction="row"
                    gap="sm"
                    style={styles.directions}
                    accessibilityRole="radiogroup"
                    accessibilityLabel="Chiều nghỉ"
                  >
                    {serviceDirections.map((direction) => (
                      <Button
                        key={direction}
                        style={styles.direction}
                        variant="secondary"
                        tone={
                          draft.direction === direction ? 'info' : undefined
                        }
                        accessibilityRole="radio"
                        aria-checked={draft.direction === direction}
                        disabled={submitting || !!retryInput}
                        onPress={() => updateDraft({ direction })}
                      >
                        {directionLabels[direction]}
                      </Button>
                    ))}
                  </Stack>
                </Stack>
                {submitError && (
                  <Alert
                    severity="warning"
                    title={
                      retryInput
                        ? 'Chưa xác nhận được kết quả'
                        : 'Chưa gửi được báo nghỉ'
                    }
                  >
                    {submitError}
                  </Alert>
                )}
                <Stack gap="sm">
                  <Button
                    fullWidth
                    loading={submitting}
                    disabled={!validated && !retryInput}
                    onPress={() => void submit()}
                  >
                    {retryInput ? 'Gửi lại yêu cầu' : 'Gửi báo nghỉ'}
                  </Button>
                  {retryInput && (
                    <Button
                      fullWidth
                      variant="secondary"
                      disabled={submitting}
                      onPress={() => {
                        setRetryInput(null);
                        setSubmitError(null);
                      }}
                    >
                      Sửa thông tin
                    </Button>
                  )}
                </Stack>
              </>
            )}
          </Stack>
        )}
      </Screen>
      {picker === 'student' && students && (
        <OptionSheet
          title="Chọn học sinh"
          options={students.map((row) => ({
            id: row.id,
            title: row.name,
            description: row.classLabel ?? undefined,
          }))}
          selectedId={draft.studentId}
          onSelect={(studentId) => updateDraft({ studentId })}
          onClose={() => setPicker(null)}
        />
      )}
      {picker === 'date' && (
        <SingleDateSheet
          value={draft.serviceDate}
          onSelect={(serviceDate) => updateDraft({ serviceDate })}
          onClose={() => setPicker(null)}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  directions: { flexWrap: 'wrap' },
  direction: { flexGrow: 1 },
});
