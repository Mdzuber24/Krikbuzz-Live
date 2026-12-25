import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import {
  createAuthService,
  type AuthRepository,
  type UserWithPassword,
} from '../services/auth.service.js';
import {
  hashPassword,
  signAuthToken,
  verifyAuthToken,
  verifyPassword,
} from '../utils/auth.js';

function createInMemoryAuthRepo(): {
  repo: AuthRepository;
  usersByEmail: Map<string, UserWithPassword>;
  seedAdmin: (email: string, password: string, name: string) => Promise<UserWithPassword>;
} {
  const usersByEmail = new Map<string, UserWithPassword>();

  const repo: AuthRepository = {
    async findUserByEmail(email) {
      return usersByEmail.get(email) ?? null;
    },

    async createUser(input) {
      if (usersByEmail.has(input.email)) {
        const dupError = Object.assign(new Error('duplicate key value'), {
          code: '23505',
        });
        throw dupError;
      }

      const record: UserWithPassword = {
        id: randomUUID(),
        email: input.email,
        passwordHash: input.passwordHash,
        name: input.name,
        role: input.role,
      };
      usersByEmail.set(record.email, record);

      return {
        id: record.id,
        email: record.email,
        name: record.name,
        role: record.role,
      };
    },
  };

  async function seedAdmin(
    email: string,
    password: string,
    name: string,
  ): Promise<UserWithPassword> {
    const normalizedEmail = email.toLowerCase().trim();
    const record: UserWithPassword = {
      id: randomUUID(),
      email: normalizedEmail,
      passwordHash: await hashPassword(password),
      name,
      role: 'admin',
    };
    usersByEmail.set(normalizedEmail, record);
    return record;
  }

  return { repo, usersByEmail, seedAdmin };
}

describe('auth utils', () => {
  it('hashes passwords with bcrypt cost 10 and verifies matches', async () => {
    const hash = await hashPassword('Secret123!');
    expect(hash).toMatch(/^\$2[ab]\$10\$/);
    await expect(verifyPassword('Secret123!', hash)).resolves.toBe(true);
    await expect(verifyPassword('WrongPass!', hash)).resolves.toBe(false);
  });

  it('signs HS256 JWTs with 7d expiry and verifies payload', () => {
    const token = signAuthToken({
      sub: 'user-1',
      role: 'fan',
      email: 'fan@krikbuzz.live',
      name: 'Cricket Fan',
    });

    const decodedHeader = jwt.decode(token, { complete: true });
    expect(decodedHeader?.header.alg).toBe('HS256');

    const rawPayload = decodedHeader?.payload;
    expect(typeof rawPayload).toBe('object');
    if (typeof rawPayload === 'object' && rawPayload !== null) {
      expect(rawPayload.exp && rawPayload.iat ? rawPayload.exp - rawPayload.iat : 0).toBe(
        7 * 24 * 60 * 60,
      );
    }

    const verified = verifyAuthToken(token);
    expect(verified).toEqual({
      sub: 'user-1',
      role: 'fan',
      email: 'fan@krikbuzz.live',
      name: 'Cricket Fan',
    });

    expect(() => verifyAuthToken(`${token}tampered`)).toThrow();
  });
});

describe('auth routes & role enforcement', () => {
  let app: FastifyInstance;
  let store: ReturnType<typeof createInMemoryAuthRepo>;

  beforeAll(async () => {
    store = createInMemoryAuthRepo();
    const service = createAuthService(store.repo);
    app = await buildApp({ authService: service });

    app.get(
      '/api/test/admin-only',
      { preHandler: [requireAuth, requireRole('admin')] },
      async (_request, reply) => reply.code(200).send({ ok: true }),
    );

    await app.ready();
  });

  beforeEach(() => {
    store.usersByEmail.clear();
  });

  afterAll(async () => {
    await app.close();
  });

  it('signs up a user as fan even when payload includes role: "admin" and never leaks passwordHash', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: {
        email: 'Virat@Example.com',
        password: 'Password123!',
        name: 'Virat Fan',
        role: 'admin',
      },
    });

    expect(res.statusCode).toBe(201);
    const body = res.json<{
      token: string;
      user: { id: string; email: string; name: string; role: string; passwordHash?: string };
    }>();

    expect(typeof body.token).toBe('string');
    expect(body.user.email).toBe('virat@example.com');
    expect(body.user.name).toBe('Virat Fan');
    expect(body.user.role).toBe('fan');
    expect('passwordHash' in body.user).toBe(false);

    const claims = verifyAuthToken(body.token);
    expect(claims.role).toBe('fan');
    expect(claims.sub).toBe(body.user.id);

    const stored = store.usersByEmail.get('virat@example.com');
    expect(stored?.role).toBe('fan');
    expect(stored?.passwordHash).toMatch(/^\$2[ab]\$10\$/);
  });

  it('rejects duplicate email signup with 409 and invalid payload with 400', async () => {
    const first = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: {
        email: 'dup@example.com',
        password: 'Password123!',
        name: 'First',
      },
    });
    expect(first.statusCode).toBe(201);

    const duplicate = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: {
        email: 'DUP@example.com',
        password: 'Password123!',
        name: 'Second',
      },
    });
    expect(duplicate.statusCode).toBe(409);

    const invalid = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: {
        email: 'not-an-email',
        password: '123',
        name: '',
      },
    });
    expect(invalid.statusCode).toBe(400);
  });

  it('logs in with valid credentials and returns a Bearer token; rejects bad credentials with 401', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: {
        email: 'rohit@example.com',
        password: 'StrongPassword1',
        name: 'Rohit Fan',
      },
    });

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: {
        email: 'rohit@example.com',
        password: 'StrongPassword1',
      },
    });

    expect(loginRes.statusCode).toBe(200);
    const body = loginRes.json<{
      token: string;
      user: { id: string; email: string; name: string; role: string };
    }>();
    expect('passwordHash' in body.user).toBe(false);
    expect(body.user.role).toBe('fan');

    const meRes = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: {
        authorization: `Bearer ${body.token}`,
      },
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json()).toEqual({ user: body.user });

    const badPass = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: {
        email: 'rohit@example.com',
        password: 'WrongPassword',
      },
    });
    expect(badPass.statusCode).toBe(401);

    const unknownUser = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: {
        email: 'nobody@example.com',
        password: 'WrongPassword',
      },
    });
    expect(unknownUser.statusCode).toBe(401);
  });

  it('returns 401 without a valid token and 403 when a fan accesses an admin-only route', async () => {
    const meNoToken = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
    });
    expect(meNoToken.statusCode).toBe(401);

    const meBadToken = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: 'Bearer invalid.jwt.token' },
    });
    expect(meBadToken.statusCode).toBe(401);

    const adminNoToken = await app.inject({
      method: 'GET',
      url: '/api/test/admin-only',
    });
    expect(adminNoToken.statusCode).toBe(401);

    const signupRes = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: {
        email: 'fan@example.com',
        password: 'FanPassword1',
        name: 'Regular Fan',
      },
    });
    const fanToken = signupRes.json<{ token: string }>().token;

    const fanOnAdmin = await app.inject({
      method: 'GET',
      url: '/api/test/admin-only',
      headers: { authorization: `Bearer ${fanToken}` },
    });
    expect(fanOnAdmin.statusCode).toBe(403);

    await store.seedAdmin('admin@krikbuzz.live', 'AdminPass123!', 'Admin');
    const adminLoginRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: {
        email: 'admin@krikbuzz.live',
        password: 'AdminPass123!',
      },
    });
    expect(adminLoginRes.statusCode).toBe(200);
    const adminToken = adminLoginRes.json<{ token: string }>().token;

    const adminOnAdmin = await app.inject({
      method: 'GET',
      url: '/api/test/admin-only',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(adminOnAdmin.statusCode).toBe(200);
    expect(adminOnAdmin.json()).toEqual({ ok: true });
  });
});
