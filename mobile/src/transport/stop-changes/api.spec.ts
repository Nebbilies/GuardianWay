import { expect, it, vi } from 'vitest';
import {
  createStopChangeApi,
  stopChangeInput,
  submissionUncertain,
} from './api';

const studentId = '00000000-0000-4000-8000-000000000001';
const requestedStopId = '00000000-0000-4000-8000-000000000002';

it('gets the selected trip context and preserves civil dates in the payload', async () => {
  const selection = {
    studentId,
    serviceDate: '2026-09-08',
    direction: 'PICKUP' as const,
  };
  const transport = vi.fn(async () =>
    Response.json({
      tripId: studentId,
      plannedStartAt: '2026-09-07T23:55:00.000Z',
      currentStop: {
        id: requestedStopId,
        code: 'A',
        name: 'Điểm A',
        address: 'Ngã tư A',
      },
    }),
  );
  const context = await createStopChangeApi(transport).context(selection);
  expect(context.currentStop.id).toBe(requestedStopId);
  expect(transport.mock.calls[0]).toEqual([
    `/api/stop-change-requests/context?studentId=${studentId}&serviceDate=2026-09-08&direction=PICKUP`,
    { signal: expect.any(AbortSignal) },
  ]);
  expect(stopChangeInput(selection, requestedStopId, '  ')).toEqual({
    ...selection,
    requestedStopId,
  });
  expect(
    stopChangeInput(
      { ...selection, serviceDate: '2026-02-30' },
      requestedStopId,
      '',
    ),
  ).toBeNull();
});

it.each(['deadline', 'caller cancellation'])(
  'ends a stalled response body on %s',
  async (cause) => {
    vi.useFakeTimers();
    try {
      const response = new Response();
      const json = vi
        .spyOn(response, 'json')
        .mockReturnValue(new Promise(() => {}));
      const transport = vi.fn(
        async (_path: string, _init?: RequestInit) => response,
      );
      const controller = new AbortController();
      const result = createStopChangeApi(transport)
        .submit(
          {
            requestId: '00000000-0000-4000-8000-000000000003',
            studentId,
            requestedStopId,
            serviceDate: '2026-09-08',
            direction: 'PICKUP',
          },
          controller.signal,
        )
        .catch((error: unknown) => error);

      await vi.advanceTimersByTimeAsync(0);
      expect(json).toHaveBeenCalledOnce();
      if (cause === 'deadline') await vi.advanceTimersByTimeAsync(15_000);
      else controller.abort();
      expect(transport.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
      expect(submissionUncertain(await result)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  },
);
