import { randomUUID } from 'expo-crypto';
import { useEffect, useRef, useState } from 'react';

import { AppText } from '@/components/app-text';
import { Stack } from '@/components/stack';
import { Alert, Button, TextField } from '@/components/ui';
import { absenceInput, type AbsenceDraft } from '../absences/contracts';
import type { LinkedStudent, ServicePoint } from '../registrations/contracts';
import {
  directionLabels,
  formatCivilDate,
  serviceDirections,
} from '../registrations/draft';
import { OptionSheet, SingleDateSheet } from '../registrations/picker-sheet';
import {
  RegistrationPage,
  SelectField,
} from '../registrations/registration-ui';
import {
  stopChangeErrorMessage,
  stopChangeInput,
  submissionUncertain,
  type StopChange,
  type StopChangeSubmission,
} from './api';
import { loadPoints, loadStudents, stopChangeApi } from './client';
import {
  backToRequests,
  LoadState,
  Point,
  RequestSummary,
} from './presentation';

type Choice = 'student' | 'date' | 'direction' | 'point';
const blank: AbsenceDraft = { studentId: '', serviceDate: '', direction: '' };
type Preview = Awaited<ReturnType<typeof stopChangeApi.context>>;

export function StopChangeForm() {
  const [catalog, setCatalog] = useState<{
    students: LinkedStudent[];
    points: ServicePoint[];
  }>();
  const [catalogError, setCatalogError] = useState('');
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const [draft, setDraft] = useState(blank);
  const [pointId, setPointId] = useState('');
  const [reason, setReason] = useState('');
  const [picker, setPicker] = useState<Choice | null>(null);
  const [preview, setPreview] = useState<{ key: string; context: Preview }>();
  const [previewError, setPreviewError] = useState('');
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const [error, setError] = useState('');
  const [retryInput, setRetryInput] = useState<StopChangeSubmission>();
  const [receipt, setReceipt] = useState<StopChange>();
  const [busy, setBusy] = useState(false);
  const submitting = useRef<AbortController | null>(null);
  const { studentId, serviceDate, direction } = draft;
  const key = JSON.stringify([studentId, serviceDate, direction]);
  const trip = preview?.key === key ? preview.context : undefined;

  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([
      loadStudents(controller.signal),
      loadPoints(controller.signal),
    ])
      .then(([students, points]) => {
        if (!controller.signal.aborted)
          setCatalog({
            students: students.filter(
              (row) => row.canRequest && row.status === 'ACTIVE',
            ),
            points,
          });
      })
      .catch((cause) => {
        if (!controller.signal.aborted)
          setCatalogError(stopChangeErrorMessage(cause));
      });
    return () => controller.abort();
  }, [catalogAttempt]);

  useEffect(() => {
    const selection = absenceInput({ studentId, serviceDate, direction });
    if (!selection) return;
    const controller = new AbortController();
    void stopChangeApi
      .context(selection, controller.signal)
      .then((context) => {
        if (!controller.signal.aborted) setPreview({ key, context });
      })
      .catch((cause) => {
        if (!controller.signal.aborted)
          setPreviewError(stopChangeErrorMessage(cause));
      });
    return () => controller.abort();
  }, [studentId, serviceDate, direction, key, previewAttempt]);

  useEffect(() => () => submitting.current?.abort(), []);

  function changeDraft(change: Partial<AbsenceDraft>) {
    setDraft((previous) => ({ ...previous, ...change }));
    setPointId('');
    setPreview(undefined);
    setPreviewAttempt((value) => value + 1);
    setPreviewError('');
    setError('');
    setPicker(null);
  }

  const available =
    catalog?.points.filter(
      (point) =>
        point.id !== trip?.currentStop.id &&
        (direction === 'PICKUP' ? point.allowsPickup : point.allowsDropoff),
    ) ?? [];
  const point = available.find((row) => row.id === pointId);
  const draftInput =
    trip && point ? stopChangeInput(draft, point.id, reason) : null;
  const input = retryInput ?? draftInput;

  async function send() {
    if (!input || submitting.current) return;
    const submission = retryInput ?? { ...input, requestId: randomUUID() };
    const controller = new AbortController();
    submitting.current = controller;
    setBusy(true);
    setError('');
    try {
      const result = await stopChangeApi.submit(submission, controller.signal);
      if (!controller.signal.aborted) {
        setReceipt(result);
        setRetryInput(undefined);
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        const uncertain = submissionUncertain(cause);
        setRetryInput(uncertain ? submission : undefined);
        setError(
          uncertain
            ? 'Chưa rõ yêu cầu đã được lưu. Gửi lại cùng thông tin để kiểm tra.'
            : stopChangeErrorMessage(cause),
        );
      }
    } finally {
      submitting.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const locked = busy || !!retryInput;
  const selectedStudent = catalog?.students.find((row) => row.id === studentId);
  return (
    <RegistrationPage
      title={receipt ? 'Kết quả gửi yêu cầu' : 'Yêu cầu đổi điểm'}
      onBack={backToRequests}
      footer={
        receipt ? (
          <Button fullWidth onPress={backToRequests}>
            Về lịch sử đổi điểm
          </Button>
        ) : (
          <Button
            fullWidth
            disabled={!input}
            loading={busy}
            onPress={() => void send()}
          >
            {retryInput ? 'Gửi lại yêu cầu' : 'Gửi yêu cầu'}
          </Button>
        )
      }
    >
      {receipt ? (
        <RequestSummary request={receipt} full />
      ) : (
        <>
          {!catalog && (
            <LoadState
              error={catalogError}
              onRetry={() => {
                setCatalogError('');
                setCatalogAttempt((value) => value + 1);
              }}
            />
          )}
          {catalog && catalog.students.length === 0 && (
            <Alert
              severity="info"
              title="Chưa có học sinh có quyền gửi yêu cầu"
            >
              Liên hệ nhà trường để cập nhật liên kết.
            </Alert>
          )}
          {!!catalog?.students.length && (
            <>
              <Stack gap="md">
                <AppText accessibilityRole="header" variant="componentTitle">
                  Lượt xe cần đổi
                </AppText>
                <SelectField
                  label="Học sinh"
                  placeholder="Chọn học sinh"
                  value={selectedStudent?.name}
                  disabled={locked}
                  onPress={() => setPicker('student')}
                />
                <SelectField
                  label="Ngày phục vụ"
                  placeholder="Chọn ngày"
                  value={serviceDate ? formatCivilDate(serviceDate) : undefined}
                  disabled={locked}
                  onPress={() => setPicker('date')}
                />
                <SelectField
                  label="Chiều chuyến"
                  placeholder="Chọn chiều"
                  value={direction ? directionLabels[direction] : undefined}
                  disabled={locked}
                  onPress={() => setPicker('direction')}
                />
              </Stack>
              {studentId && serviceDate && direction && !trip && (
                <LoadState
                  error={previewError}
                  onRetry={() => {
                    setPreviewError('');
                    setPreviewAttempt((value) => value + 1);
                  }}
                />
              )}
              {trip && (
                <Stack gap="md">
                  <Point label="Điểm đang áp dụng" point={trip.currentStop} />
                  <SelectField
                    label="Điểm xin đổi"
                    placeholder="Chọn điểm xin đổi"
                    value={point?.name}
                    disabled={locked || !available.length}
                    onPress={() => setPicker('point')}
                  />
                  {point && (
                    <AppText tone="muted" variant="compact">
                      {point.address}
                    </AppText>
                  )}
                  {!available.length && (
                    <AppText tone="muted">
                      Chưa có điểm khác phục vụ chiều này.
                    </AppText>
                  )}
                  <TextField
                    label="Lý do đổi điểm"
                    optional
                    multiline
                    maxLength={1000}
                    value={reason}
                    editable={!locked}
                    onChangeText={(text) => {
                      setReason(text);
                      setError('');
                    }}
                  />
                </Stack>
              )}
            </>
          )}
          {error && (
            <Alert
              severity="warning"
              title={
                retryInput
                  ? 'Chưa xác nhận được kết quả'
                  : 'Chưa gửi được yêu cầu'
              }
            >
              {error}
            </Alert>
          )}
          {picker === 'date' && (
            <SingleDateSheet
              title="Chọn ngày phục vụ"
              value={serviceDate}
              onClose={() => setPicker(null)}
              onSelect={(value) => changeDraft({ serviceDate: value })}
            />
          )}
          {picker === 'student' && (
            <OptionSheet
              title="Chọn học sinh"
              selectedId={studentId}
              options={
                catalog?.students.map((row) => ({
                  id: row.id,
                  title: row.name,
                  description: row.code,
                })) ?? []
              }
              onClose={() => setPicker(null)}
              onSelect={(value) => changeDraft({ studentId: value })}
            />
          )}
          {picker === 'direction' && (
            <OptionSheet
              title="Chọn chiều chuyến"
              selectedId={direction}
              options={serviceDirections.map((value) => ({
                id: value,
                title: directionLabels[value],
              }))}
              onClose={() => setPicker(null)}
              onSelect={(value) => {
                if (value === 'PICKUP' || value === 'DROPOFF')
                  changeDraft({ direction: value });
              }}
            />
          )}
          {picker === 'point' && (
            <OptionSheet
              title="Chọn điểm xin đổi"
              selectedId={pointId}
              options={available.map((row) => ({
                id: row.id,
                title: row.name,
                description: row.address,
              }))}
              onClose={() => setPicker(null)}
              onSelect={(value) => {
                setPointId(value);
                setPicker(null);
                setError('');
              }}
            />
          )}
        </>
      )}
    </RegistrationPage>
  );
}
