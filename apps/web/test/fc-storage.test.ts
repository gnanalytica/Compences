import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Where a complaint's photos land: the service role's storage. The answers
 * Supabase gives are mapped onto what the complain flow decides on, and a
 * wrong mapping would turn every retry after a partial store into a 500.
 */

const bucket = vi.hoisted(() => ({
  upload: vi.fn(),
  info: vi.fn(),
  remove: vi.fn(),
}));
const from = vi.hoisted(() => vi.fn(() => bucket));

vi.mock('@compences/supabase/server', () => ({
  createAdminSupabase: () => ({ storage: { from } }),
}));

beforeEach(() => vi.clearAllMocks());

describe('liveStorage', () => {
  it('stores without ever overwriting', async () => {
    const { liveStorage } = await import('@/lib/fc/routes');
    bucket.upload.mockResolvedValue({ data: { path: 'p' }, error: null });
    const bytes = new Uint8Array([1, 2, 3]);
    expect(await liveStorage('complaint-photos').upload('p', bytes, 'image/jpeg')).toBe('stored');
    expect(from).toHaveBeenCalledWith('complaint-photos');
    expect(bucket.upload).toHaveBeenCalledWith('p', bytes, {
      contentType: 'image/jpeg',
      upsert: false,
    });
  });

  it.each([
    [{ statusCode: '409', message: 'The resource already exists' }],
    [{ status: 409, statusCode: '400', message: 'Duplicate' }],
    [{ statusCode: '400', code: 'ResourceAlreadyExists', message: 'exists' }],
  ])('reads a duplicate as already there: %o', async (error) => {
    const { liveStorage } = await import('@/lib/fc/routes');
    bucket.upload.mockResolvedValue({ data: null, error });
    expect(await liveStorage('complaint-photos').upload('p', new Uint8Array(1), 'image/png')).toBe(
      'exists',
    );
  });

  it('reads anything else as failed', async () => {
    const { liveStorage } = await import('@/lib/fc/routes');
    bucket.upload.mockResolvedValue({ data: null, error: { statusCode: '403', message: 'no' } });
    expect(await liveStorage('complaint-photos').upload('p', new Uint8Array(1), 'image/png')).toBe(
      'failed',
    );
  });

  it('gives the stored size, or null when there is nothing', async () => {
    const { liveStorage } = await import('@/lib/fc/routes');
    bucket.info.mockResolvedValueOnce({ data: { size: 2048 }, error: null });
    bucket.info.mockResolvedValueOnce({ data: null, error: { statusCode: '404' } });
    const storage = liveStorage('complaint-photos');
    expect(await storage.size('p')).toBe(2048);
    expect(await storage.size('q')).toBeNull();
  });

  it('removes best effort, without throwing', async () => {
    const { liveStorage } = await import('@/lib/fc/routes');
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    bucket.remove.mockResolvedValue({ data: null, error: { statusCode: '500' } });
    const paths = ['c1/complaints/r1/0.jpg', 'c1/complaints/r1/1.jpg'];
    await expect(liveStorage('complaint-photos').remove(paths)).resolves.toBeUndefined();
    expect(bucket.remove).toHaveBeenCalledWith(paths);
    expect(JSON.stringify(spy.mock.calls)).not.toContain('complaints/r1');
    spy.mockRestore();
  });
});
