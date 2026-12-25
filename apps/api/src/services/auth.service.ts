import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.js';
import { users } from '../db/schema.js';
import { isPgUniqueViolation } from '../utils/pgError.js';
import {
  hashPassword,
  signAuthToken,
  verifyPassword,
  type AuthTokenPayload,
  type PublicUser,
  type UserRole,
} from '../utils/auth.js';

export const signupBodySchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(6),
  name: z.string().trim().min(1).max(120),
});

export const loginBodySchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
});

export type SignupInput = z.infer<typeof signupBodySchema>;
export type LoginInput = z.infer<typeof loginBodySchema>;

export interface UserWithPassword extends PublicUser {
  passwordHash: string;
}

export interface AuthResult {
  token: string;
  user: PublicUser;
}

export interface AuthRepository {
  findUserByEmail(email: string): Promise<UserWithPassword | null>;
  createUser(input: {
    email: string;
    passwordHash: string;
    name: string;
    role: UserRole;
  }): Promise<PublicUser>;
}

export class AuthError extends Error {
  readonly statusCode: 401 | 409;

  constructor(statusCode: 401 | 409, message: string) {
    super(message);
    this.name = 'AuthError';
    this.statusCode = statusCode;
  }
}

export const drizzleAuthRepository: AuthRepository = {
  async findUserByEmail(email: string): Promise<UserWithPassword | null> {
    const [row] = await db
      .select({
        id: users.id,
        email: users.email,
        passwordHash: users.passwordHash,
        name: users.name,
        role: users.role,
      })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);

    return row ?? null;
  },

  async createUser(input): Promise<PublicUser> {
    const [created] = await db
      .insert(users)
      .values({
        email: input.email,
        passwordHash: input.passwordHash,
        name: input.name,
        role: input.role,
      })
      .returning({
        id: users.id,
        email: users.email,
        name: users.name,
        role: users.role,
      });

    if (!created) {
      throw new Error('Failed to create user');
    }

    return created;
  },
};

export interface AuthService {
  signup(input: SignupInput): Promise<AuthResult>;
  login(input: LoginInput): Promise<AuthResult>;
  getCurrentUser(payload: AuthTokenPayload): PublicUser;
}

export function createAuthService(
  repo: AuthRepository = drizzleAuthRepository,
): AuthService {
  return {
    async signup(input: SignupInput): Promise<AuthResult> {
      const normalizedEmail = input.email.toLowerCase().trim();
      const normalizedName = input.name.trim();

      const existing = await repo.findUserByEmail(normalizedEmail);
      if (existing) {
        throw new AuthError(409, 'Email is already registered');
      }

      const passwordHash = await hashPassword(input.password);

      let user: PublicUser;
      try {
        // Server-enforced role: always assign 'fan' on public signup.
        user = await repo.createUser({
          email: normalizedEmail,
          passwordHash,
          name: normalizedName,
          role: 'fan',
        });
      } catch (err: unknown) {
        if (isPgUniqueViolation(err)) {
          throw new AuthError(409, 'Email is already registered');
        }
        throw err;
      }

      const token = signAuthToken({
        sub: user.id,
        role: user.role,
        email: user.email,
        name: user.name,
      });

      return { token, user };
    },

    async login(input: LoginInput): Promise<AuthResult> {
      const normalizedEmail = input.email.toLowerCase().trim();
      const user = await repo.findUserByEmail(normalizedEmail);
      if (!user) {
        throw new AuthError(401, 'Invalid email or password');
      }

      const valid = await verifyPassword(input.password, user.passwordHash);
      if (!valid) {
        throw new AuthError(401, 'Invalid email or password');
      }

      const publicUser: PublicUser = {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
      };

      const token = signAuthToken({
        sub: publicUser.id,
        role: publicUser.role,
        email: publicUser.email,
        name: publicUser.name,
      });

      return { token, user: publicUser };
    },

    getCurrentUser(payload: AuthTokenPayload): PublicUser {
      return {
        id: payload.sub,
        email: payload.email,
        name: payload.name,
        role: payload.role,
      };
    },
  };
}

export const authService: AuthService = createAuthService();
