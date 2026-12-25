const PG_UNIQUE_VIOLATION_CODE = '23505';
const MAX_CAUSE_DEPTH = 6;

export function isPgUniqueViolation(err: unknown): boolean {
  let current: unknown = err;

  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth += 1) {
    if (typeof current !== 'object' || current === null) {
      return false;
    }

    if ('code' in current && current.code === PG_UNIQUE_VIOLATION_CODE) {
      return true;
    }

    if ('cause' in current) {
      current = current.cause;
      continue;
    }

    return false;
  }

  return false;
}
