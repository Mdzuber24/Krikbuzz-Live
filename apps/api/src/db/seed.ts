import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import { env } from '../config/env.js';
import { closeDb, db } from './index.js';
import { matches, users } from './schema.js';

const DEMO_MATCH_ID = 'demo';

export async function seedDatabase(): Promise<void> {
  await db
    .insert(matches)
    .values({
      id: DEMO_MATCH_ID,
      teamA: 'India',
      teamB: 'Australia',
      oversLimit: 5,
      cycleId: 1,
      status: 'live',
    })
    .onConflictDoNothing({ target: matches.id });

  const adminEmail = env.ADMIN_EMAIL.toLowerCase().trim();
  const passwordHash = await bcrypt.hash(env.ADMIN_PASSWORD, 10);

  await db
    .insert(users)
    .values({
      email: adminEmail,
      passwordHash,
      name: 'Admin',
      role: 'admin',
    })
    .onConflictDoNothing({ target: users.email });

  console.log(
    `Seed complete: ensured match "${DEMO_MATCH_ID}" (India vs Australia, 5 overs) and admin "${adminEmail}".`,
  );
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  seedDatabase()
    .catch((err: unknown) => {
      console.error('Seed failed:', err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await closeDb();
    });
}
