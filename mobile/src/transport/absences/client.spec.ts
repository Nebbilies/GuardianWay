import { afterEach, expect, it, vi } from 'vitest';
import { loadAbsenceStudents } from './client';

const { transport } = vi.hoisted(() => ({
  transport: vi.fn<(path: string, init: RequestInit) => Promise<Response>>(),
}));

vi.mock('@/auth/api-client', () => ({ apiRequest: transport }));

afterEach(() => {
  vi.useRealTimers();
});

it.each(['deadline', 'caller'] as const)(
  'cancels a stalled linked-student body when aborted by the %s',
  async (reason) => {
    vi.useFakeTimers();
    const response = new Response();
    const readBody = vi
      .spyOn(response, 'json')
      .mockReturnValue(new Promise(() => {}));
    transport.mockResolvedValueOnce(response);
    const caller = new AbortController();
    const settled = vi.fn();
    void loadAbsenceStudents(caller.signal).then(settled, settled);

    await vi.advanceTimersByTimeAsync(14_999);
    expect(readBody).toHaveBeenCalledOnce();
    expect(settled).not.toHaveBeenCalled();
    if (reason === 'caller') caller.abort();
    await vi.advanceTimersByTimeAsync(reason === 'deadline' ? 1 : 0);

    expect(settled).toHaveBeenCalledWith(expect.any(Error));
    expect(transport.mock.calls[0][1].signal?.aborted).toBe(true);
  },
);
