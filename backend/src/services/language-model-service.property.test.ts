import { describe, it, expect, vi, beforeEach } from 'vitest';
import fc from 'fast-check';
import type { AuthUser } from '../utils/auth-middleware.js';

vi.mock('./audit-service.js', () => ({
  recordAuditLog: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../repositories/team-repository.js', () => ({
  getTeamById: vi.fn(),
}));

vi.mock('./access-control-service.js', () => ({
  checkSessionAccess: vi.fn(),
  checkLanguageModelAccess: vi.fn(),
  isTeamMember: vi.fn(),
  getUserTeamIds: vi.fn().mockResolvedValue([]),
  hasTeamAssignment: vi.fn(),
}));

vi.mock('../repositories/language-model-repository.js', () => ({
  putModel: vi.fn().mockResolvedValue(undefined),
  getModel: vi.fn().mockResolvedValue(null),
  findByDisplayName: vi.fn().mockResolvedValue(null),
  updateDisplayName: vi.fn().mockResolvedValue(undefined),
  setDeletionStatus: vi.fn().mockResolvedValue(undefined),
  hardDelete: vi.fn().mockResolvedValue(undefined),
  queryByTeam: vi.fn().mockResolvedValue([]),
  queryAll: vi.fn().mockResolvedValue([]),
}));

import {
  createModel,
  listModels,
  renameModelDisplayName,
  deleteModel,
  setTranscribeClient,
  setS3Client,
  setDeleteBackoffBaseMs,
  type CreateModelParams,
} from './language-model-service.js';
import { AppError, notFoundError } from '../utils/error-handler.js';
import { recordAuditLog } from './audit-service.js';
import { getTeamById } from '../repositories/team-repository.js';
import {
  checkSessionAccess,
  checkLanguageModelAccess,
  isTeamMember,
  getUserTeamIds,
  hasTeamAssignment,
} from './access-control-service.js';
import {
  putModel,
  getModel,
  findByDisplayName,
  updateDisplayName,
  setDeletionStatus,
  hardDelete,
  queryByTeam,
  queryAll,
} from '../repositories/language-model-repository.js';
import type { LanguageModelMetadata } from '../types/index.js';

const mockedGetTeamById = vi.mocked(getTeamById);
const mockedCheckSessionAccess = vi.mocked(checkSessionAccess);
const mockedCheckLanguageModelAccess = vi.mocked(checkLanguageModelAccess);
const mockedIsTeamMember = vi.mocked(isTeamMember);
const mockedGetUserTeamIds = vi.mocked(getUserTeamIds);
const mockedHasTeamAssignment = vi.mocked(hasTeamAssignment);
const mockedPutModel = vi.mocked(putModel);
const mockedFindByDisplayName = vi.mocked(findByDisplayName);
const mockedUpdateDisplayName = vi.mocked(updateDisplayName);
const mockedQueryByTeam = vi.mocked(queryByTeam);
const mockedQueryAll = vi.mocked(queryAll);
const mockedGetModel = vi.mocked(getModel);
const mockedSetDeletionStatus = vi.mocked(setDeletionStatus);
const mockedHardDelete = vi.mocked(hardDelete);
const mockedRecordAuditLog = vi.mocked(recordAuditLog);

const adminUser: AuthUser = {
  userId: 'admin-001',
  email: 'admin@example.com',
  displayName: 'Admin',
  role: 'ADMIN',
};

const mockTranscribeSend = vi.fn();
const mockS3Send = vi.fn();

/**
 * Reset mocks + clients to a baseline "happy path": team exists, caller is a
 * member, every session is accessible, no displayName collision, Transcribe
 * calls succeed.
 */
function resetHappyPath(): void {
  vi.clearAllMocks();
  vi.stubEnv('DATA_BUCKET_NAME', 'test-data-bucket');
  vi.stubEnv(
    'TRANSCRIBE_DATA_ACCESS_ROLE_ARN',
    'arn:aws:iam::123456789012:role/TranscribeDataAccess'
  );
  setTranscribeClient({ send: mockTranscribeSend } as any);
  setS3Client({ send: mockS3Send } as any);
  mockTranscribeSend.mockResolvedValue({ Models: [] });
  mockS3Send.mockResolvedValue({});
  mockedGetTeamById.mockResolvedValue({
    teamId: 'team-001',
    name: 'Team 1',
    createdBy: 'admin-001',
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
  });
  mockedCheckSessionAccess.mockResolvedValue(undefined);
  mockedIsTeamMember.mockResolvedValue(true);
  // Baseline: every source session is assigned to the target team so the new
  // TeamAssignment gate (createModel) passes. Property-specific tests override
  // this per-session as needed.
  mockedHasTeamAssignment.mockResolvedValue(true);
  mockedFindByDisplayName.mockResolvedValue(null);
  mockedPutModel.mockResolvedValue(undefined);
}

function buildParams(overrides: Partial<CreateModelParams> = {}): CreateModelParams {
  return {
    modelName: 'model-001',
    baseModelName: 'WideBand',
    displayName: '会議モデル',
    teamId: 'team-001',
    segments: [{ text: 'テスト文章', confirmed: true }],
    sessionIds: ['session-001'],
    user: adminUser,
    ...overrides,
  };
}

const sessionIdArb = fc.stringMatching(/^session-[a-z0-9]{1,8}$/);
const sessionIdsArb = fc.uniqueArray(sessionIdArb, { minLength: 1, maxLength: 6 });

describe('Feature: language-model-team-isolation, Property 1: session ownership on create', () => {
  /**
   * **Validates: Requirements 20 (作成時のセッション所有チェック)**
   * createModel must verify the caller can access every source session. If any
   * provided sessionId is inaccessible (checkSessionAccess throws 404), creation
   * is rejected and no Transcribe model / metadata is written. Only when every
   * session is accessible does creation proceed.
   */
  beforeEach(() => {
    resetHappyPath();
  });

  it('rejects when any sessionId is not accessible to the caller', async () => {
    await fc.assert(
      fc.asyncProperty(
        sessionIdsArb,
        fc.nat(),
        async (sessionIds, pickSeed) => {
          resetHappyPath();
          const inaccessibleIndex = pickSeed % sessionIds.length;
          const inaccessibleId = sessionIds[inaccessibleIndex];

          mockedCheckSessionAccess.mockImplementation(async (_user, sessionId) => {
            if (sessionId === inaccessibleId) {
              // denyResourceAccess() returns a 404 AppError; throw it to deny access
              throw notFoundError('Resource not found');
            }
            return undefined;
          });

          await expect(
            createModel(buildParams({ sessionIds }))
          ).rejects.toMatchObject({ code: 'NOT_FOUND', statusCode: 404 });

          // No model should have been created or persisted
          expect(mockedPutModel).not.toHaveBeenCalled();
        }
      ),
      { numRuns: 100 }
    );
  });

  it('proceeds only when every sessionId is accessible', async () => {
    await fc.assert(
      fc.asyncProperty(sessionIdsArb, async (sessionIds) => {
        resetHappyPath();
        mockedCheckSessionAccess.mockResolvedValue(undefined);

        const result = await createModel(buildParams({ sessionIds }));

        expect(result.status).toBe('IN_PROGRESS');
        expect(mockedCheckSessionAccess).toHaveBeenCalledTimes(sessionIds.length);
        expect(mockedPutModel).toHaveBeenCalledTimes(1);
      }),
      { numRuns: 100 }
    );
  });
});

describe('Feature: language-model-team-isolation, Property 2: within-team displayName uniqueness on create', () => {
  /**
   * **Validates: Requirements 20 (displayName チーム内一意)**
   * If another model in the same team already uses the given displayName
   * (case-insensitive), creation is rejected with VALIDATION_ERROR. When no
   * collision exists, creation proceeds and persists metadata.
   */
  const displayNameArb = fc.string({ minLength: 1, maxLength: 100 }).map((s) => s.trim())
    .filter((s) => s.length >= 1 && s.length <= 100);

  beforeEach(() => {
    resetHappyPath();
  });

  it('rejects when a model with the same displayName exists in the team', async () => {
    await fc.assert(
      fc.asyncProperty(displayNameArb, async (displayName) => {
        resetHappyPath();
        mockedFindByDisplayName.mockResolvedValue({
          modelName: 'existing',
          teamId: 'team-001',
          displayName,
          displayNameLower: displayName.toLowerCase(),
          baseModelName: 'WideBand',
          createdBy: 'user-002',
          createdAt: '2024-01-01T00:00:00.000Z',
          sessionIds: [],
          s3Key: 'training-data/existing/training.txt',
          deletionStatus: 'ACTIVE',
        });

        await expect(
          createModel(buildParams({ displayName }))
        ).rejects.toMatchObject({ code: 'VALIDATION_ERROR', statusCode: 400 });

        expect(mockedPutModel).not.toHaveBeenCalled();
      }),
      { numRuns: 100 }
    );
  });

  it('proceeds and persists metadata when displayName is unique in the team', async () => {
    await fc.assert(
      fc.asyncProperty(displayNameArb, async (displayName) => {
        resetHappyPath();
        mockedFindByDisplayName.mockResolvedValue(null);

        const result = await createModel(buildParams({ displayName }));

        expect(result.displayName).toBe(displayName);
        expect(mockedFindByDisplayName).toHaveBeenCalledWith(
          'team-001',
          displayName.toLowerCase()
        );
        expect(mockedPutModel).toHaveBeenCalledTimes(1);
      }),
      { numRuns: 100 }
    );
  });
});

describe('Feature: language-model-team-isolation, Property 3: quota-exceeded handling on create', () => {
  /**
   * **Validates: Requirements 20 (モデル数上限クォータ超過エラー)**
   * When Transcribe CreateLanguageModel fails with a quota / LimitExceeded
   * condition (SDK LimitExceededException or HTTP 429), createModel surfaces it
   * as an AppError with code QUOTA_EXCEEDED and statusCode 429.
   */
  const quotaErrorArb = fc.oneof(
    fc.constant(Object.assign(new Error('limit exceeded'), { name: 'LimitExceededException' })),
    fc.constant(Object.assign(new Error('throttled'), { name: 'ThrottlingException' })),
    fc.constant(Object.assign(new Error('too many'), { name: 'TooManyRequestsException' })),
    fc.constant(Object.assign(new Error('http 429'), { $metadata: { httpStatusCode: 429 } })),
    fc.constant(Object.assign(new Error('status 429'), { statusCode: 429 }))
  );

  beforeEach(() => {
    resetHappyPath();
  });

  it('maps Transcribe quota/LimitExceeded errors to QUOTA_EXCEEDED 429', async () => {
    await fc.assert(
      fc.asyncProperty(quotaErrorArb, async (quotaError) => {
        resetHappyPath();
        // 1st send: ListLanguageModels (duplicate check) -> ok
        // 2nd send: CreateLanguageModel -> quota error
        mockTranscribeSend
          .mockResolvedValueOnce({ Models: [] })
          .mockRejectedValueOnce(quotaError);

        await expect(
          createModel(buildParams())
        ).rejects.toMatchObject({ code: 'QUOTA_EXCEEDED', statusCode: 429 });

        // Quota failure happens before metadata persistence
        expect(mockedPutModel).not.toHaveBeenCalled();
      }),
      { numRuns: 100 }
    );
  });
});

describe('Feature: language-model-team-isolation, Property 4: team-scoped list filtering', () => {
  /**
   * **Validates: Requirements 18.4**
   * listModels returns exactly the intersection of the caller-visible metadata
   * set and the Transcribe COMPLETED set:
   * - A non-ADMIN sees only models whose teamId is one of the caller's teams
   *   AND which are COMPLETED in Transcribe, and never a PENDING (soft-deleted)
   *   model.
   * - An ADMIN sees every COMPLETED model that has metadata, regardless of team.
   */

  const mockTranscribeSendLocal = vi.fn();

  type ModelFixture = {
    modelName: string;
    teamId: string;
    deletionStatus: 'ACTIVE' | 'PENDING';
    transcribeStatus: 'COMPLETED' | 'IN_PROGRESS' | 'FAILED';
  };

  const modelFixtureArb = fc.record({
    modelName: fc.stringMatching(/^model-[a-z0-9]{1,8}$/),
    teamId: fc.constantFrom('team-A', 'team-B', 'team-C'),
    deletionStatus: fc.constantFrom('ACTIVE' as const, 'PENDING' as const),
    transcribeStatus: fc.constantFrom(
      'COMPLETED' as const,
      'IN_PROGRESS' as const,
      'FAILED' as const
    ),
  });

  const modelsArb = fc.uniqueArray(modelFixtureArb, {
    minLength: 0,
    maxLength: 12,
    selector: (m) => m.modelName,
  });

  const callerTeamsArb = fc.subarray(['team-A', 'team-B', 'team-C'], {
    minLength: 0,
    maxLength: 3,
  });

  function metadataFor(models: ModelFixture[]): LanguageModelMetadata[] {
    return models.map((m) => ({
      modelName: m.modelName,
      teamId: m.teamId,
      displayName: m.modelName,
      displayNameLower: m.modelName.toLowerCase(),
      baseModelName: 'WideBand',
      createdBy: 'user-001',
      createdAt: '2024-01-01T00:00:00.000Z',
      sessionIds: [],
      s3Key: `training-data/${m.modelName}/training.txt`,
      deletionStatus: m.deletionStatus,
    }));
  }

  function transcribeResponseFor(models: ModelFixture[]): {
    Models: { ModelName: string; ModelStatus: string; BaseModelName: string }[];
  } {
    return {
      Models: models.map((m) => ({
        ModelName: m.modelName,
        ModelStatus: m.transcribeStatus,
        BaseModelName: 'WideBand',
      })),
    };
  }

  function setup(): void {
    vi.clearAllMocks();
    setTranscribeClient({ send: mockTranscribeSendLocal } as any);
    mockedGetUserTeamIds.mockResolvedValue([]);
    mockedQueryAll.mockResolvedValue([]);
    mockedQueryByTeam.mockResolvedValue([]);
  }

  beforeEach(() => {
    setup();
  });

  const reviewer: AuthUser = {
    userId: 'reviewer-001',
    email: 'reviewer@example.com',
    displayName: 'Reviewer',
    role: 'REVIEWER',
  };

  it('non-ADMIN sees exactly (teamId in caller teams) ∩ COMPLETED and never a PENDING model', async () => {
    await fc.assert(
      fc.asyncProperty(modelsArb, callerTeamsArb, async (models, callerTeams) => {
        setup();

        const metadata = metadataFor(models);
        const callerTeamSet = new Set(callerTeams);

        // Non-ADMIN: queryByTeam returns the metadata for each caller team.
        mockedGetUserTeamIds.mockResolvedValue(callerTeams);
        mockedQueryByTeam.mockImplementation(async (teamId: string) =>
          metadata.filter((m) => m.teamId === teamId)
        );
        mockTranscribeSendLocal.mockResolvedValue(transcribeResponseFor(models));

        const result = await listModels(reviewer);
        const resultNames = new Set(result.map((r) => r.modelName));

        const expected = models.filter(
          (m) =>
            callerTeamSet.has(m.teamId) &&
            m.deletionStatus === 'ACTIVE' &&
            m.transcribeStatus === 'COMPLETED'
        );
        const expectedNames = new Set(expected.map((m) => m.modelName));

        expect(resultNames).toEqual(expectedNames);
        // Never a PENDING model.
        for (const r of result) {
          const fixture = models.find((m) => m.modelName === r.modelName)!;
          expect(fixture.deletionStatus).toBe('ACTIVE');
          expect(fixture.transcribeStatus).toBe('COMPLETED');
          expect(callerTeamSet.has(fixture.teamId)).toBe(true);
        }
      }),
      { numRuns: 100 }
    );
  });

  it('ADMIN sees exactly the ACTIVE metadata models that are COMPLETED in Transcribe', async () => {
    await fc.assert(
      fc.asyncProperty(modelsArb, async (models) => {
        setup();

        mockedQueryAll.mockResolvedValue(metadataFor(models));
        mockTranscribeSendLocal.mockResolvedValue(transcribeResponseFor(models));

        const result = await listModels(adminUser);
        const resultNames = new Set(result.map((r) => r.modelName));

        const expectedNames = new Set(
          models
            .filter(
              (m) =>
                m.deletionStatus === 'ACTIVE' &&
                m.transcribeStatus === 'COMPLETED'
            )
            .map((m) => m.modelName)
        );

        expect(resultNames).toEqual(expectedNames);
      }),
      { numRuns: 100 }
    );
  });
});

describe('Feature: language-model-team-isolation, Property 5: within-team displayName uniqueness on rename', () => {
  /**
   * **Validates: 新規要件 — カスタム言語モデルの表示名編集**
   * (design.md「表示名編集: ADMIN / 自チーム TEAM_LEADER。trim 後 1〜100 文字。
   *  displayName 一意性: チーム内一意」)
   *
   * renameModelDisplayName must preserve within-team displayName uniqueness:
   * - Reject (VALIDATION_ERROR 400) when a DIFFERENT model in the same team
   *   already uses the requested name (case-insensitive), and never persist.
   * - Allow renaming to the model's OWN current name (self is excluded from the
   *   uniqueness check) and persist via updateDisplayName.
   * - Allow a name that is used only in OTHER teams: the uniqueness lookup is
   *   scoped to the model's own team (findByDisplayName(model.teamId, ...)), so a
   *   collision in a different team never blocks the rename.
   */

  const adminActor: AuthUser = {
    userId: 'admin-002',
    email: 'admin2@example.com',
    displayName: 'Admin 2',
    role: 'ADMIN',
  };

  function baseModel(
    overrides: Partial<LanguageModelMetadata> = {}
  ): LanguageModelMetadata {
    return {
      modelName: 'model-self',
      teamId: 'team-001',
      displayName: '現在の名前',
      displayNameLower: '現在の名前',
      baseModelName: 'WideBand',
      createdBy: 'user-001',
      createdAt: '2024-01-01T00:00:00.000Z',
      sessionIds: [],
      s3Key: 'training-data/model-self/training.txt',
      deletionStatus: 'ACTIVE',
      ...overrides,
    };
  }

  // Trimmed, in-range display names.
  const displayNameArb = fc
    .string({ minLength: 1, maxLength: 100 })
    .map((s) => s.trim())
    .filter((s) => s.length >= 1 && s.length <= 100);

  function setup(): void {
    vi.clearAllMocks();
    mockedUpdateDisplayName.mockResolvedValue(undefined);
  }

  beforeEach(() => {
    setup();
  });

  it('rejects a rename to a name used by ANOTHER model in the same team', async () => {
    await fc.assert(
      fc.asyncProperty(displayNameArb, async (newName) => {
        setup();
        const model = baseModel();
        mockedCheckLanguageModelAccess.mockResolvedValue(model);
        // A DIFFERENT model in the same team already holds the requested name.
        mockedFindByDisplayName.mockResolvedValue(
          baseModel({
            modelName: 'other-model',
            displayName: newName,
            displayNameLower: newName.toLowerCase(),
          })
        );

        await expect(
          renameModelDisplayName(adminActor, model.modelName, newName)
        ).rejects.toMatchObject({ code: 'VALIDATION_ERROR', statusCode: 400 });

        // The uniqueness lookup is scoped to the model's own team.
        expect(mockedFindByDisplayName).toHaveBeenCalledWith(
          model.teamId,
          newName.toLowerCase()
        );
        expect(mockedUpdateDisplayName).not.toHaveBeenCalled();
      }),
      { numRuns: 100 }
    );
  });

  it('allows renaming to the model OWN current name (self excluded)', async () => {
    await fc.assert(
      fc.asyncProperty(displayNameArb, async (name) => {
        setup();
        const model = baseModel({
          displayName: name,
          displayNameLower: name.toLowerCase(),
        });
        mockedCheckLanguageModelAccess.mockResolvedValue(model);
        // The only match for the name is the model itself.
        mockedFindByDisplayName.mockResolvedValue(model);

        const result = await renameModelDisplayName(
          adminActor,
          model.modelName,
          name
        );

        expect(result.displayName).toBe(name);
        expect(mockedUpdateDisplayName).toHaveBeenCalledWith(
          model.modelName,
          name,
          name.toLowerCase()
        );
      }),
      { numRuns: 100 }
    );
  });

  it('allows a name that is used only in OTHER teams (no collision in own team)', async () => {
    await fc.assert(
      fc.asyncProperty(displayNameArb, async (newName) => {
        setup();
        const model = baseModel({ teamId: 'team-001' });
        mockedCheckLanguageModelAccess.mockResolvedValue(model);
        // Scoped lookup for the model's own team finds nothing, even though the
        // name may be in use within some other team.
        mockedFindByDisplayName.mockResolvedValue(null);

        const result = await renameModelDisplayName(
          adminActor,
          model.modelName,
          newName
        );

        expect(result.displayName).toBe(newName);
        expect(mockedFindByDisplayName).toHaveBeenCalledWith(
          'team-001',
          newName.toLowerCase()
        );
        expect(mockedUpdateDisplayName).toHaveBeenCalledTimes(1);
      }),
      { numRuns: 100 }
    );
  });
});

describe('Feature: language-model-team-isolation, Property 6: delete order and idempotency', () => {
  /**
   * **Validates: 新規要件 — カスタム言語モデルの削除**
   * (design.md「削除順序: ソフト削除(PENDING) → Transcribe → S3 → メタデータ物理削除。
   *  各ステップ冪等・失敗時リトライ・再実行で復旧」)
   *
   * deleteModel must enforce a strict teardown order and be idempotent/re-runnable:
   * - On a single successful run the steps always occur in the order
   *   soft-delete (PENDING) -> Transcribe DeleteLanguageModel -> S3 DeleteObject
   *   -> hard-delete, with the soft-delete FIRST.
   * - When a later step fails partway, the record is left PENDING (never
   *   hard-deleted, no audit) and the error is rethrown; re-invoking the same
   *   DELETE never performs the Transcribe/S3/hard-delete steps before the
   *   soft-delete, and (once the previously-failing steps succeed or report the
   *   resource already-absent) converges to a hard-deleted model without error.
   */

  const adminActor: AuthUser = {
    userId: 'admin-del',
    email: 'admin-del@example.com',
    displayName: 'Admin Del',
    role: 'ADMIN',
  };

  function baseModel(
    overrides: Partial<LanguageModelMetadata> = {}
  ): LanguageModelMetadata {
    return {
      modelName: 'model-del',
      teamId: 'team-001',
      displayName: 'Del Model',
      displayNameLower: 'del model',
      baseModelName: 'WideBand',
      createdBy: 'user-001',
      createdAt: '2024-01-01T00:00:00.000Z',
      sessionIds: [],
      s3Key: 'training-data/model-del/training.txt',
      deletionStatus: 'ACTIVE',
      ...overrides,
    };
  }

  const mockTranscribeSendLocal = vi.fn();
  const mockS3SendLocal = vi.fn();

  // Fail-point generator: 0 = never fail (clean run), 1..3 = fail the Transcribe
  // delete / S3 delete / hard-delete on the FIRST attempt only, then succeed.
  const failPointArb = fc.integer({ min: 0, max: 3 });
  // Whether a given teardown step encounters an already-absent resource.
  const absenceArb = fc.record({
    transcribeAbsent: fc.boolean(),
    s3Absent: fc.boolean(),
  });

  function setup(): void {
    vi.clearAllMocks();
    setDeleteBackoffBaseMs(0);
    vi.stubEnv('DATA_BUCKET_NAME', 'test-data-bucket');
    setTranscribeClient({ send: mockTranscribeSendLocal } as any);
    setS3Client({ send: mockS3SendLocal } as any);
    mockedGetUserTeamIds.mockResolvedValue(['team-001']);
    mockedSetDeletionStatus.mockResolvedValue(undefined);
    mockedHardDelete.mockResolvedValue(undefined);
  }

  beforeEach(() => {
    setup();
  });

  it('always soft-deletes first, keeps the ordered teardown, and converges idempotently on re-run', async () => {
    await fc.assert(
      fc.asyncProperty(failPointArb, absenceArb, async (failPoint, absence) => {
        setup();

        const order: string[] = [];
        mockedSetDeletionStatus.mockImplementation(async () => {
          order.push('soft-delete');
        });
        mockedHardDelete.mockImplementation(async () => {
          order.push('hard-delete');
        });

        // First invocation starts from an ACTIVE record.
        mockedGetModel.mockResolvedValue(baseModel({ deletionStatus: 'ACTIVE' }));

        const notFound = (): never => {
          throw Object.assign(new Error('absent'), { name: 'BadRequestException' });
        };
        const s3NotFound = (): never => {
          throw Object.assign(new Error('no such key'), { name: 'NoSuchKey' });
        };

        // Transcribe dispatcher: eligibility is COMPLETED + no in-progress jobs.
        // DeleteLanguageModel fails once if failPoint===1, else absent/ok.
        let transcribeDeleteFailed = false;
        mockTranscribeSendLocal.mockImplementation(async (command: any) => {
          const name = command?.constructor?.name as string;
          if (name === 'DescribeLanguageModelCommand') {
            return { LanguageModel: { ModelStatus: 'COMPLETED' } };
          }
          if (name === 'ListTranscriptionJobsCommand') {
            return { TranscriptionJobSummaries: [] };
          }
          if (name === 'DeleteLanguageModelCommand') {
            order.push('transcribe-delete');
            if (failPoint === 1 && !transcribeDeleteFailed) {
              transcribeDeleteFailed = true;
              throw new Error('transient transcribe failure');
            }
            if (absence.transcribeAbsent) {
              return notFound();
            }
            return {};
          }
          return {};
        });

        let s3DeleteFailed = false;
        mockS3SendLocal.mockImplementation(async () => {
          order.push('s3-delete');
          if (failPoint === 2 && !s3DeleteFailed) {
            s3DeleteFailed = true;
            throw new Error('transient s3 failure');
          }
          if (absence.s3Absent) {
            return s3NotFound();
          }
          return {};
        });

        let hardDeleteFailed = false;
        mockedHardDelete.mockImplementation(async () => {
          order.push('hard-delete');
          if (failPoint === 3 && !hardDeleteFailed) {
            hardDeleteFailed = true;
            throw new Error('transient hard-delete failure');
          }
        });

        // withRetry retries each step up to 3 times, so a single transient
        // failure (failPoint 1/2/3) is absorbed within one invocation. When
        // failPoint===0 there is no failure at all. Either way the invocation
        // succeeds; failPoint drives the retry path.
        await deleteModel(adminActor, 'model-del');

        // Soft-delete is always the FIRST teardown action.
        expect(order[0]).toBe('soft-delete');

        // The ordered milestones (deduped) must respect the sequence.
        const milestones = order.filter(
          (step, idx) => order.indexOf(step) === idx
        );
        expect(milestones).toEqual([
          'soft-delete',
          'transcribe-delete',
          's3-delete',
          'hard-delete',
        ]);

        // No teardown action ever precedes the soft-delete.
        const firstSoft = order.indexOf('soft-delete');
        const firstTranscribe = order.indexOf('transcribe-delete');
        const firstS3 = order.indexOf('s3-delete');
        const firstHard = order.indexOf('hard-delete');
        expect(firstSoft).toBeLessThan(firstTranscribe);
        expect(firstTranscribe).toBeLessThan(firstS3);
        expect(firstS3).toBeLessThan(firstHard);

        // Converged: hard-delete executed and the success audit was recorded.
        expect(mockedHardDelete).toHaveBeenCalledWith('model-del');
        expect(mockedRecordAuditLog).toHaveBeenCalledWith(
          expect.objectContaining({ operationType: 'LANGUAGE_MODEL_DELETED' })
        );
      }),
      { numRuns: 100 }
    );
  });

  it('re-invocation after a mid-sequence failure resumes from a PENDING record and converges without re-running before soft-delete', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom('transcribe' as const, 's3' as const, 'hard' as const),
        async (failStep) => {
          setup();

          // --- Invocation 1: starts ACTIVE, fails hard (exhausts retries). ---
          mockedGetModel.mockResolvedValue(baseModel({ deletionStatus: 'ACTIVE' }));

          const order1: string[] = [];
          mockedSetDeletionStatus.mockImplementation(async () => {
            order1.push('soft-delete');
          });
          mockedHardDelete.mockImplementation(async () => {
            order1.push('hard-delete');
            if (failStep === 'hard') {
              throw new Error('persistent hard-delete failure');
            }
          });
          mockTranscribeSendLocal.mockImplementation(async (command: any) => {
            const name = command?.constructor?.name as string;
            if (name === 'DescribeLanguageModelCommand') {
              return { LanguageModel: { ModelStatus: 'COMPLETED' } };
            }
            if (name === 'ListTranscriptionJobsCommand') {
              return { TranscriptionJobSummaries: [] };
            }
            if (name === 'DeleteLanguageModelCommand') {
              order1.push('transcribe-delete');
              if (failStep === 'transcribe') {
                throw new Error('persistent transcribe failure');
              }
              return {};
            }
            return {};
          });
          mockS3SendLocal.mockImplementation(async () => {
            order1.push('s3-delete');
            if (failStep === 's3') {
              throw new Error('persistent s3 failure');
            }
            return {};
          });

          await expect(deleteModel(adminActor, 'model-del')).rejects.toThrow();

          // Soft-delete happened first; the run never hard-deleted / audited
          // (unless the failing step itself is hard-delete, in which case
          // hard-delete was attempted but the metadata record remains).
          expect(order1[0]).toBe('soft-delete');
          expect(mockedRecordAuditLog).not.toHaveBeenCalled();

          // --- Invocation 2: record is now PENDING; steps succeed. ---
          mockedGetModel.mockResolvedValue(
            baseModel({ deletionStatus: 'PENDING' })
          );

          const order2: string[] = [];
          let describeCalled = false;
          let listCalled = false;
          mockedSetDeletionStatus.mockImplementation(async () => {
            order2.push('soft-delete');
          });
          mockedHardDelete.mockImplementation(async () => {
            order2.push('hard-delete');
          });
          mockTranscribeSendLocal.mockImplementation(async (command: any) => {
            const name = command?.constructor?.name as string;
            if (name === 'DescribeLanguageModelCommand') {
              describeCalled = true;
              return { LanguageModel: { ModelStatus: 'COMPLETED' } };
            }
            if (name === 'ListTranscriptionJobsCommand') {
              listCalled = true;
              return { TranscriptionJobSummaries: [] };
            }
            if (name === 'DeleteLanguageModelCommand') {
              order2.push('transcribe-delete');
              return {};
            }
            return {};
          });
          mockS3SendLocal.mockImplementation(async () => {
            order2.push('s3-delete');
            return {};
          });
          mockedRecordAuditLog.mockClear();

          await deleteModel(adminActor, 'model-del');

          // A PENDING resume skips the eligibility gates entirely.
          expect(describeCalled).toBe(false);
          expect(listCalled).toBe(false);

          // Nothing ran before the (idempotent) soft-delete on resume.
          expect(order2[0]).toBe('soft-delete');
          const milestones2 = order2.filter(
            (step, idx) => order2.indexOf(step) === idx
          );
          expect(milestones2).toEqual([
            'soft-delete',
            'transcribe-delete',
            's3-delete',
            'hard-delete',
          ]);

          // Converged to hard-deleted with a success audit.
          expect(mockedHardDelete).toHaveBeenCalledWith('model-del');
          expect(mockedRecordAuditLog).toHaveBeenCalledWith(
            expect.objectContaining({ operationType: 'LANGUAGE_MODEL_DELETED' })
          );
        }
      ),
      { numRuns: 100 }
    );
  });
});

describe('Feature: language-model-source-session-team-match, Property 1: TeamAssignment 一致ゲートは「全セッション割り当て済み」と同値（ロール非依存・エラー形状つき）', () => {
  /**
   * **Validates: Requirements 1.1, 1.2, 1.5, 1.6, 4.1**
   *
   * For any caller role (ADMIN or TEAM_LEADER), any set of source sessionIds,
   * and any subset of "sessions assigned to the target team", createModel passes
   * the TeamAssignment gate and proceeds to putModel IFF every sessionId is in
   * the assigned subset. If at least one session is unassigned, createModel must
   * throw a 400 VALIDATION_ERROR whose message is the fixed Japanese string and
   * whose details carry the offending sessionId and the teamId, and NONE of the
   * downstream side effects (S3 PutObject, Transcribe CreateLanguageModel,
   * putModel) occur. ADMIN behaves identically to TEAM_LEADER because the gate
   * lives outside the isAdmin branch.
   */

  const EXPECTED_MESSAGE =
    'Some of the selected review sessions are not assigned to the specified team. Select only review sessions assigned to the team.';
  const TEAM_ID = 'team-001';

  const propertyInputArb = sessionIdsArb.chain((sessionIds) =>
    fc.record({
      role: fc.constantFrom('ADMIN' as const, 'TEAM_LEADER' as const),
      sessionIds: fc.constant(sessionIds),
      // Any subset of the provided sessionIds is "assigned to the team".
      assignedSubset: fc.subarray(sessionIds),
    })
  );

  beforeEach(() => {
    resetHappyPath();
  });

  it('proceeds to putModel iff all sessions are assigned, else throws a well-shaped 400 with no downstream side effects (role-independent)', async () => {
    await fc.assert(
      fc.asyncProperty(propertyInputArb, async ({ role, sessionIds, assignedSubset }) => {
        resetHappyPath();

        const assignedSet = new Set(assignedSubset);
        // hasTeamAssignment(teamId, sessionId) is true exactly for assigned ids.
        mockedHasTeamAssignment.mockImplementation(async (_teamId, sessionId) =>
          assignedSet.has(sessionId)
        );

        const user: AuthUser = {
          userId: role === 'ADMIN' ? 'admin-001' : 'leader-001',
          email: role === 'ADMIN' ? 'admin@example.com' : 'leader@example.com',
          displayName: role === 'ADMIN' ? 'Admin' : 'Leader',
          role,
        };

        const allAssigned = sessionIds.every((id) => assignedSet.has(id));

        if (allAssigned) {
          const result = await createModel(
            buildParams({ sessionIds, teamId: TEAM_ID, user })
          );

          expect(result.status).toBe('IN_PROGRESS');
          // The gate passed: downstream persistence reached.
          expect(mockedPutModel).toHaveBeenCalledTimes(1);
        } else {
          const firstUnassigned = sessionIds.find((id) => !assignedSet.has(id))!;

          let thrown: unknown;
          try {
            await createModel(buildParams({ sessionIds, teamId: TEAM_ID, user }));
          } catch (error) {
            thrown = error;
          }

          expect(thrown).toBeInstanceOf(AppError);
          const appError = thrown as AppError;
          expect(appError.statusCode).toBe(400);
          expect(appError.code).toBe('VALIDATION_ERROR');
          // Fixed Japanese message (Req 4.1).
          expect(appError.message).toBe(EXPECTED_MESSAGE);
          // English details carry the offending sessionId and the teamId (Req 4.1).
          expect(typeof appError.details).toBe('string');
          expect(appError.details).toContain(firstUnassigned);
          expect(appError.details).toContain(TEAM_ID);

          // No downstream side effects on rejection (Req 1.2).
          expect(mockS3Send).not.toHaveBeenCalled();
          expect(mockTranscribeSend).not.toHaveBeenCalled();
          expect(mockedPutModel).not.toHaveBeenCalled();
        }
      }),
      { numRuns: 100 }
    );
  });
});

describe('Feature: language-model-source-session-team-match, Property 2: 未割り当て検出時のフェイルファスト（短絡）', () => {
  /**
   * **Validates: Requirements 1.3**
   *
   * For any ordered sessionIds list in which at least one session is NOT
   * assigned to the target team, createModel stops validation the moment it
   * encounters the first unassigned sessionId. Concretely, hasTeamAssignment is
   * queried only up to (and including) the first failing sessionId: every
   * sessionId positioned AFTER the first unassigned one is never passed to
   * hasTeamAssignment. The call is rejected with a 400 VALIDATION_ERROR.
   */

  const TEAM_ID = 'team-001';

  // Generate ordered sessionIds (length >= 1) together with the index of the
  // first session that is unassigned. Everything before that index is assigned;
  // the element at the index is unassigned; elements after it are left
  // unconstrained (assigned or not) to prove they are never queried.
  const propertyInputArb = sessionIdsArb.chain((sessionIds) =>
    fc.record({
      sessionIds: fc.constant(sessionIds),
      firstFailIndex: fc.integer({ min: 0, max: sessionIds.length - 1 }),
      // Assignment flag for sessions positioned AFTER the first failure. These
      // must never be consulted regardless of value.
      tailAssignment: fc.array(fc.boolean(), {
        minLength: sessionIds.length,
        maxLength: sessionIds.length,
      }),
    })
  );

  beforeEach(() => {
    resetHappyPath();
  });

  it('queries hasTeamAssignment only up to the first unassigned session and never beyond it', async () => {
    await fc.assert(
      fc.asyncProperty(
        propertyInputArb,
        async ({ sessionIds, firstFailIndex, tailAssignment }) => {
          resetHappyPath();

          const firstUnassigned = sessionIds[firstFailIndex];

          // Assigned for every session BEFORE firstFailIndex, unassigned at
          // firstFailIndex, and arbitrary (per tailAssignment) afterwards. The
          // sessions after firstFailIndex must never be queried, so their flags
          // are irrelevant to the outcome.
          mockedHasTeamAssignment.mockImplementation(async (_teamId, sessionId) => {
            const index = sessionIds.indexOf(sessionId);
            if (index < firstFailIndex) return true;
            if (index === firstFailIndex) return false;
            return tailAssignment[index];
          });

          await expect(
            createModel(buildParams({ sessionIds, teamId: TEAM_ID }))
          ).rejects.toMatchObject({ code: 'VALIDATION_ERROR', statusCode: 400 });

          // Reconstruct the ordered list of sessionIds that were actually
          // queried via hasTeamAssignment (2nd positional arg: (teamId, sessionId)).
          const queriedSessionIds = mockedHasTeamAssignment.mock.calls.map(
            (call) => call[1]
          );

          // Fail-fast: the LAST session queried is the first unassigned one.
          expect(queriedSessionIds.at(-1)).toBe(firstUnassigned);

          // Every session positioned AFTER the first unassigned one is never
          // passed to hasTeamAssignment.
          const tailSessionIds = sessionIds.slice(firstFailIndex + 1);
          for (const tailId of tailSessionIds) {
            expect(queriedSessionIds).not.toContain(tailId);
          }

          // Exactly firstFailIndex + 1 sessions are queried (prefix + the
          // failing one), confirming the loop short-circuits.
          expect(queriedSessionIds).toEqual(
            sessionIds.slice(0, firstFailIndex + 1)
          );

          // Rejection happens before any persistence side effect.
          expect(mockedPutModel).not.toHaveBeenCalled();
        }
      ),
      { numRuns: 100 }
    );
  });
});

describe('Feature: slide-ocr-glossary, Property 10: 学習データは確定済みセグメントと画面内テキストの行のみ', () => {
  /**
   * **Validates: Requirements 12.1, 12.2, 12.3**
   *
   * The training data consists only of the confirmed segment texts and the on-screen text
   * lines (each distinct line once). Unconfirmed segments and anything else (for example
   * glossary terms, which are never passed in) do not appear as their own lines.
   */
  it('contains exactly the confirmed texts and the distinct screen lines', async () => {
    const { generateTrainingData } = await import('./language-model-service.js');
    const { uniqueTrainingLines } = await import('../utils/training-text.js');
    // Lines that survive cleaning unchanged and cannot collide with each other.
    const word = fc.stringMatching(/^[A-Za-z0-9ぁ-んァ-ヶ一-龥]{1,12}$/);
    await fc.assert(
      fc.property(
        fc.array(fc.record({ text: word.map((w) => `seg-${w}`), confirmed: fc.boolean() }), { maxLength: 15 }),
        fc.array(word.map((w) => `scr-${w}`), { maxLength: 15 }),
        (segments, screenLines) => {
          const data = generateTrainingData(segments, screenLines);
          const lines = data === '' ? [] : data.split('\n');

          const confirmed = segments.filter((s) => s.confirmed).map((s) => s.text);
          const distinctScreen = uniqueTrainingLines(screenLines);
          // exactly: confirmed segments (in order) followed by the distinct screen lines
          expect(lines).toEqual([...confirmed, ...distinctScreen]);
          // unconfirmed segment texts never appear
          for (const segment of segments.filter((s) => !s.confirmed)) {
            if (!confirmed.includes(segment.text)) expect(lines).not.toContain(segment.text);
          }
          // each distinct screen line appears once among the screen lines
          expect(new Set(distinctScreen).size).toBe(distinctScreen.length);
        }
      ),
      { numRuns: 100 }
    );
  });
});
