/**
 * Guard: a single DynamoDB Query returns at most 1 MB, so any Query that must see
 * every item has to follow LastEvaluatedKey. Production code therefore goes through
 * `queryAllItems` / `queryCountAll` (utils/dynamodb-batch.ts). A direct
 * `new QueryCommand` is only allowed for the reviewed sites below.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC_DIR = join(fileURLToPath(new URL('.', import.meta.url)), '..');

/** Files that may contain `new QueryCommand`, with the exact number of sites and why. */
const ALLOWLIST: Record<string, { count: number; reason: string }> = {
  'utils/dynamodb-batch.ts': { count: 2, reason: 'the shared pagination helpers themselves' },
  'services/access-control-service.ts': {
    count: 3,
    reason: 'full-primary-key existence checks (SK = :sk, Limit: 1)',
  },
  'repositories/correction-repository.ts': {
    count: 2,
    reason: 'existence / latest-item lookups with Limit: 1',
  },
  'repositories/team-repository.ts': {
    count: 1,
    reason: 'hasAnyTeamAssignment: "does any exist" check with Limit: 1',
  },
  'repositories/language-model-repository.ts': {
    count: 1,
    reason: 'findByDisplayName: unique GSI2 key lookup with Limit: 1',
  },
  'repositories/transcription-job-repository.ts': {
    count: 1,
    reason: 'lookup of a single job by key with Limit: 1',
  },
  'repositories/user-repository.ts': {
    count: 1,
    reason: 'lookup of a single user by unique GSI key with Limit: 1',
  },
  'repositories/consensus-repository.ts': {
    count: 2,
    reason: 'already follows LastEvaluatedKey inline; deletes/updates each page as it reads',
  },
  'handlers/consensus-aggregation.ts': {
    count: 1,
    reason: 'session METADATA point lookup (SK = :sk, Limit: 1)',
  },
  'handlers/score-update.ts': {
    count: 3,
    reason: 'point lookups (consensus result, own ranking entry, user metadata) with Limit: 1',
  },
  'handlers/get-ranking.ts': {
    count: 2,
    reason: 'top-N ranking page (caller-supplied Limit, user-visible) and own-entry lookup (Limit: 1)',
  },
};

function listSourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === '__tests__' || name === 'test-utils' || name === 'node_modules') continue;
      files.push(...listSourceFiles(full));
    } else if (name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.endsWith('.d.ts')) {
      files.push(full);
    }
  }
  return files;
}

describe('DynamoDB Query pagination guard', () => {
  const counts = new Map<string, number>();
  for (const file of listSourceFiles(SRC_DIR)) {
    const matches = readFileSync(file, 'utf8').match(/new QueryCommand\(/g);
    if (matches) counts.set(relative(SRC_DIR, file).split(sep).join('/'), matches.length);
  }

  it('has no direct QueryCommand outside the allowlist (use queryAllItems / queryCountAll)', () => {
    const unexpected = [...counts.keys()].filter((file) => !(file in ALLOWLIST));
    expect(unexpected).toEqual([]);
  });

  it('keeps the allowlist exact so stale or growing entries are noticed', () => {
    const mismatched = Object.entries(ALLOWLIST)
      .filter(([file, entry]) => (counts.get(file) ?? 0) !== entry.count)
      .map(([file, entry]) => `${file}: expected ${entry.count}, found ${counts.get(file) ?? 0}`);
    expect(mismatched).toEqual([]);
  });

  it('documents a reason for every allowlist entry', () => {
    for (const entry of Object.values(ALLOWLIST)) {
      expect(entry.reason.length).toBeGreaterThan(10);
    }
  });
});
