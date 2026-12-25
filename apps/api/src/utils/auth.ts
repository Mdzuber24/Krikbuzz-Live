import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { env } from '../config/env.js';

export const BCRYPT_COST = 10;
export const JWT_ALGORITHM = 'HS256' as const;
export const JWT_EXPIRES_IN = '7d' as const;

export const userRoleSchema = z.enum(['fan', 'admin']);
export type UserRole = z.infer<typeof userRoleSchema>;

export const authTokenPayloadSchema = z.object({
  sub: z.string().min(1),
  role: userRoleSchema,
  email: z.string().email(),
  name: z.string().min(1),
});

export type AuthTokenPayload = z.infer<typeof authTokenPayloadSchema>;

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_COST);
}

export async function verifyPassword(
  password: string,
  passwordHash: string,
): Promise<boolean> {
  return bcrypt.compare(password, passwordHash);
}

export function signAuthToken(payload: AuthTokenPayload): string {
  return jwt.sign(
    {
      sub: payload.sub,
      role: payload.role,
      email: payload.email,
      name: payload.name,
    },
    env.JWT_SECRET,
    {
      algorithm: JWT_ALGORITHM,
      expiresIn: JWT_EXPIRES_IN,
    },
  );
}

export function verifyAuthToken(token: string): AuthTokenPayload {
  const decoded: unknown = jwt.verify(token, env.JWT_SECRET, {
    algorithms: [JWT_ALGORITHM],
  });
  return authTokenPayloadSchema.parse(decoded);
}
