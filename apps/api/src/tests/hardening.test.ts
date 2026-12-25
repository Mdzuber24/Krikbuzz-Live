import { describe, expect, it } from 'vitest';
import { buildApp, resolveCorsOrigin } from '../app.js';
import { isPgUniqueViolation } from '../utils/pgError.js';

describe('production hardening checks', () => {
  it('detects PostgreSQL unique violation 23505 directly and inside nested Drizzle cause chains', () => {
    expect(isPgUniqueViolation({ code: '23505' })).toBe(true);
    expect(
      isPgUniqueViolation(
        Object.assign(new Error('Failed query'), {
          cause: { code: '23505', detail: 'Key already exists' },
        }),
      ),
    ).toBe(true);
    expect(
      isPgUniqueViolation({
        cause: { cause: { code: '23505' } },
      }),
    ).toBe(true);
    expect(isPgUniqueViolation({ code: '22P02' })).toBe(false);
    expect(isPgUniqueViolation(new Error('generic error'))).toBe(false);
    expect(isPgUniqueViolation(null)).toBe(false);
  });

  it('parses comma-separated CORS_ORIGIN and allows Authorization header on preflight', async () => {
    expect(resolveCorsOrigin('')).toBe(true);
    expect(
      resolveCorsOrigin('https://krikbuzz.vercel.app/, http://localhost:5173 '),
    ).toEqual(['https://krikbuzz.vercel.app', 'http://localhost:5173']);

    const app = await buildApp({
      corsOrigin: 'https://krikbuzz.vercel.app,https://preview.krikbuzz.app',
    });
    await app.ready();

    try {
      const allowed = await app.inject({
        method: 'OPTIONS',
        url: '/api/health',
        headers: {
          origin: 'https://krikbuzz.vercel.app',
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'authorization,content-type',
        },
      });
      expect(allowed.statusCode).toBe(204);
      expect(allowed.headers['access-control-allow-origin']).toBe(
        'https://krikbuzz.vercel.app',
      );
      expect(
        String(allowed.headers['access-control-allow-headers'] ?? '').toLowerCase(),
      ).toContain('authorization');

      const disallowed = await app.inject({
        method: 'OPTIONS',
        url: '/api/health',
        headers: {
          origin: 'https://evil.example.com',
          'access-control-request-method': 'GET',
        },
      });
      expect(disallowed.headers['access-control-allow-origin']).toBeUndefined();
    } finally {
      await app.close();
    }
  });
});
