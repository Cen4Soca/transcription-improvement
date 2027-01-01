/**
 * backfill-draft-suggestions.ts - Manual re-send of AI draft generation requests
 *
 * Usage:
 *   npx ts-node scripts/backfill-draft-suggestions.ts [OPTIONS]
 *   npm run backfill:draft-suggestions -- [OPTIONS]
 *
 * Options:
 *   --dryrun            Show the targets and the estimated ungenerated segments (default)
 *   --execute           Actually send generation messages to the SQS queue
 *   --env ENV           Target environment label (dev|staging|prod). Default: dev
 *                       prod requires an explicit interactive confirmation.
 *   --session-id ID     Restrict the run to a single session
 *   --limit N           Maximum number of sessions to enqueue in one run
 *   --help, -h          Show this help message
 *
 * Environment variables:
 *   DYNAMODB_TABLE_NAME        DynamoDB table name. Default: TranscriptionReviewApp
 *   AWS_REGION                 AWS region. Default: ap-northeast-1
 *   DRAFT_QUEUE_URL            Draft generation queue URL (CDK output). Required for --execute.
 *   DRAFT_FEATURE_START_AT     ISO 8601 time the feature was deployed. Required to target
 *                              sessions that have no DRAFTJOB record (see below).
 *   (AWS credentials are resolved by the default AWS SDK provider chain.)
 *
 * Target scope (design.md 3.4):
 *   - The transcription job is COMPLETED and has a session, AND
 *   - the session's DRAFTJOB is FAILED or PARTIAL, OR the DRAFTJOB does not exist
 *     and the job was completed at or after DRAFT_FEATURE_START_AT (the event was
 *     lost before the generator ran).
 *   - Media completed before the feature was deployed is NOT a target (decision 6).
 *     There is no --include-legacy option. When DRAFT_FEATURE_START_AT is unset,
 *     sessions without a DRAFTJOB are not targeted at all.
 *
 * Safety:
 *   - dry-run is the default; the Lambda is never invoked directly. Messages go
 *     to the queue, so segments that already have a draft are skipped by the
 *     generator and Bedrock is charged only for the ungenerated ones.
 *   - Only ids are logged, never secrets.
 */
import * as readline from 'node:readline';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';
// ============================================================
// Types (mirror the backend single-table record shapes)
// ============================================================
export type DraftJobStatus = 'RUNNING' | 'COMPLETED' | 'PARTIAL' | 'FAILED';
/** TranscriptionJob METADATA record. */
export interface JobRow {
  jobId: string;
  status: string;
  sessionId?: string;
  startedBy: string;
  updatedAt: string;
}
/** DRAFTJOB record (PK=SESSION#{id}, SK=DRAFTJOB). */
export interface DraftJobRow {
  sessionId: string;
  status: DraftJobStatus;
}
/** Segment record (only the fields needed for the estimate). */
export interface SegmentRow {
  sessionId: string;
  originalText: string;
  deleted: boolean;
  split: boolean;
  hasDraft: boolean;
}
/** Message body of the queue (same shape as backend DraftGenerationMessage). */
export interface DraftGenerationMessage {
  sessionId: string;
  startedBy: string;
}
export interface BackfillTarget extends DraftGenerationMessage {
  reason: 'NO_DRAFTJOB' | 'FAILED' | 'PARTIAL';
  /** Estimated segments without a draft (ignores the prompt hash/version). */
  pendingSegments: number;
}
export interface BackfillPlan {
  targets: BackfillTarget[];
  skippedNotCompleted: number;
  skippedNoSession: number;
  /** DRAFTJOB is COMPLETED, or RUNNING (a run is in progress). */
  skippedDraftJobActiveOrDone: number;
  /** No DRAFTJOB and the job predates the feature (or the start time is unset). */
  skippedLegacy: number;
  /** Targets dropped by --limit. */
  skippedByLimit: number;
}
// ============================================================
// Pure core logic (no I/O)
// ============================================================
export function selectBackfillTargets(input: {
  jobs: JobRow[];
  draftJobs: DraftJobRow[];
  segments: SegmentRow[];
  featureStartAt?: string;
  sessionId?: string;
  limit?: number;
}): BackfillPlan {
  const draftJobBySession = new Map(input.draftJobs.map((d) => [d.sessionId, d.status]));
  const pendingBySession = new Map<string, number>();
  for (const s of input.segments) {
    if (s.deleted || s.split || s.originalText.trim() === '' || s.hasDraft) continue;
    pendingBySession.set(s.sessionId, (pendingBySession.get(s.sessionId) ?? 0) + 1);
  }
  const plan: BackfillPlan = {
    targets: [],
    skippedNotCompleted: 0,
    skippedNoSession: 0,
    skippedDraftJobActiveOrDone: 0,
    skippedLegacy: 0,
    skippedByLimit: 0,
  };
  const seen = new Set<string>();
  const candidates: BackfillTarget[] = [];
  for (const job of input.jobs) {
    if (job.status !== 'COMPLETED') {
      plan.skippedNotCompleted += 1;
      continue;
    }
    if (!job.sessionId) {
      plan.skippedNoSession += 1;
      continue;
    }
    if (input.sessionId !== undefined && job.sessionId !== input.sessionId) continue;
    if (seen.has(job.sessionId)) continue;
    seen.add(job.sessionId);
    const draftStatus = draftJobBySession.get(job.sessionId);
    let reason: BackfillTarget['reason'];
    if (draftStatus === 'FAILED' || draftStatus === 'PARTIAL') {
      reason = draftStatus;
    } else if (draftStatus === undefined) {
      if (input.featureStartAt === undefined || job.updatedAt < input.featureStartAt) {
        plan.skippedLegacy += 1;
        continue;
      }
      reason = 'NO_DRAFTJOB';
    } else {
      plan.skippedDraftJobActiveOrDone += 1;
      continue;
    }
    candidates.push({
      sessionId: job.sessionId,
      startedBy: job.startedBy,
      reason,
      pendingSegments: pendingBySession.get(job.sessionId) ?? 0,
    });
  }
  candidates.sort((a, b) => a.sessionId.localeCompare(b.sessionId));
  const limit = input.limit;
  plan.targets = limit === undefined ? candidates : candidates.slice(0, limit);
  plan.skippedByLimit = candidates.length - plan.targets.length;
  return plan;
}
// ============================================================
// CLI argument parsing (pure)
// ============================================================
export interface CliOptions {
  execute: boolean;
  env: 'dev' | 'staging' | 'prod';
  sessionId?: string;
  limit?: number;
  help: boolean;
}
export function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = { execute: false, env: 'dev', help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    switch (arg) {
      case '--dryrun':
        options.execute = false;
        break;
      case '--execute':
        options.execute = true;
        break;
      case '--env': {
        const value = argv[i + 1];
        if (value === 'dev' || value === 'staging' || value === 'prod') {
          options.env = value;
        } else {
          throw new Error(`Invalid --env value: ${String(value)}. Expected dev|staging|prod.`);
        }
        i += 1;
        break;
      }
      case '--session-id': {
        const value = argv[i + 1];
        if (value === undefined || value.startsWith('--') || value === '') {
          throw new Error('--session-id requires a value.');
        }
        options.sessionId = value;
        i += 1;
        break;
      }
      case '--limit': {
        const value = argv[i + 1];
        const n = value === undefined ? NaN : Number(value);
        if (!Number.isInteger(n) || n < 1) {
          throw new Error(`Invalid --limit value: ${String(value)}. Expected a positive integer.`);
        }
        options.limit = n;
        i += 1;
        break;
      }
      case '--help':
      case '-h':
        options.help = true;
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return options;
}
const HELP_TEXT = `backfill-draft-suggestions.ts - Re-send AI draft generation requests
Usage:
  npx ts-node scripts/backfill-draft-suggestions.ts [OPTIONS]
Options:
  --dryrun          Show targets without sending (default)
  --execute         Send generation messages to the queue
  --env ENV         Target environment (dev|staging|prod). Default: dev
  --session-id ID   Restrict to a single session
  --limit N         Maximum number of sessions to enqueue
  --help, -h        Show this help message
Environment variables:
  DYNAMODB_TABLE_NAME     DynamoDB table name (default: TranscriptionReviewApp)
  AWS_REGION              AWS region (default: ap-northeast-1)
  DRAFT_QUEUE_URL         Draft generation queue URL (required for --execute)
  DRAFT_FEATURE_START_AT  ISO 8601 deploy time; needed to target sessions without a DRAFTJOB
`;
// ============================================================
// AWS I/O
// ============================================================
const TABLE_NAME = process.env.DYNAMODB_TABLE_NAME ?? 'TranscriptionReviewApp';
const REGION = process.env.AWS_REGION ?? 'ap-northeast-1';
function createDocClient(): DynamoDBDocumentClient {
  return DynamoDBDocumentClient.from(new DynamoDBClient({ region: REGION }), {
    marshallOptions: { removeUndefinedValues: true },
  });
}
async function loadTable(doc: DynamoDBDocumentClient): Promise<{
  jobs: JobRow[];
  draftJobs: DraftJobRow[];
  segments: SegmentRow[];
}> {
  const jobs: JobRow[] = [];
  const draftJobs: DraftJobRow[] = [];
  const segments: SegmentRow[] = [];
  let lastEvaluatedKey: Record<string, unknown> | undefined;
  do {
    const result = await doc.send(
      new ScanCommand({
        TableName: TABLE_NAME,
        ...(lastEvaluatedKey ? { ExclusiveStartKey: lastEvaluatedKey } : {}),
      })
    );
    for (const item of result.Items ?? []) {
      switch (item['entityType'] as string | undefined) {
        case 'TranscriptionJob':
          jobs.push({
            jobId: item['jobId'] as string,
            status: item['status'] as string,
            sessionId: item['sessionId'] as string | undefined,
            startedBy: (item['startedBy'] as string | undefined) ?? '',
            updatedAt: (item['updatedAt'] as string | undefined) ?? '',
          });
          break;
        case 'DraftJob':
          draftJobs.push({
            sessionId: item['sessionId'] as string,
            status: item['status'] as DraftJobStatus,
          });
          break;
        case 'Segment':
          segments.push({
            sessionId: item['sessionId'] as string,
            originalText: (item['originalText'] as string | undefined) ?? '',
            deleted: item['deleted'] === true,
            split: Boolean(item['splitInto']),
            hasDraft: typeof item['draftText'] === 'string' && item['draftText'] !== '',
          });
          break;
        default:
          break;
      }
    }
    lastEvaluatedKey = result.LastEvaluatedKey as Record<string, unknown> | undefined;
  } while (lastEvaluatedKey);
  return { jobs, draftJobs, segments };
}
// ============================================================
// Logging helpers
// ============================================================
const RED = '\u001b[0;31m';
const GREEN = '\u001b[0;32m';
const YELLOW = '\u001b[1;33m';
const BLUE = '\u001b[0;34m';
const NC = '\u001b[0m';
function logInfo(msg: string): void {
  console.log(`${BLUE}[INFO]${NC} ${msg}`);
}
function logWarn(msg: string): void {
  console.log(`${YELLOW}[WARN]${NC} ${msg}`);
}
function logError(msg: string): void {
  console.error(`${RED}[ERROR]${NC} ${msg}`);
}
function logSuccess(msg: string): void {
  console.log(`${GREEN}[OK]${NC} ${msg}`);
}
function printPlanSummary(plan: BackfillPlan): void {
  const pending = plan.targets.reduce((sum, t) => sum + t.pendingSegments, 0);
  logInfo(`Sessions to enqueue: ${plan.targets.length} (estimated ungenerated segments: ${pending})`);
  logInfo(`  Skipped (job not COMPLETED):         ${plan.skippedNotCompleted}`);
  logInfo(`  Skipped (no session):                ${plan.skippedNoSession}`);
  logInfo(`  Skipped (DRAFTJOB running/done):     ${plan.skippedDraftJobActiveOrDone}`);
  logInfo(`  Skipped (legacy, no DRAFTJOB):       ${plan.skippedLegacy}`);
  logInfo(`  Skipped (--limit):                   ${plan.skippedByLimit}`);
  for (const t of plan.targets) {
    logInfo(`    SESSION#${t.sessionId} [${t.reason}] pending~${t.pendingSegments}`);
  }
}
async function confirmProd(): Promise<boolean> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise<boolean>((resolve) => {
    rl.question("Type 'BACKFILL PRODUCTION' to confirm: ", (answer: string) => {
      rl.close();
      resolve(answer === 'BACKFILL PRODUCTION');
    });
  });
}
// ============================================================
// Main
// ============================================================
export async function main(argv: string[]): Promise<number> {
  let options: CliOptions;
  try {
    options = parseArgs(argv);
  } catch (error: unknown) {
    logError(error instanceof Error ? error.message : String(error));
    console.log('');
    console.log(HELP_TEXT);
    return 1;
  }
  if (options.help) {
    console.log(HELP_TEXT);
    return 0;
  }
  const queueUrl = process.env.DRAFT_QUEUE_URL;
  if (options.execute && !queueUrl) {
    logError('DRAFT_QUEUE_URL is required for --execute.');
    return 1;
  }
  const featureStartAt = process.env.DRAFT_FEATURE_START_AT || undefined;
  logInfo(`Environment: ${options.env}`);
  logInfo(`Table: ${TABLE_NAME}  Region: ${REGION}`);
  logInfo(options.execute ? 'Mode: EXECUTE (messages will be sent)' : 'Mode: DRY-RUN (nothing is sent)');
  if (featureStartAt === undefined) {
    logWarn('DRAFT_FEATURE_START_AT is not set: sessions without a DRAFTJOB are not targeted.');
  }
  const doc = createDocClient();
  logInfo('Scanning table...');
  const data = await loadTable(doc);
  const plan = selectBackfillTargets({
    ...data,
    featureStartAt,
    sessionId: options.sessionId,
    limit: options.limit,
  });
  printPlanSummary(plan);
  if (!options.execute) {
    logWarn('Dry-run only. Re-run with --execute to send these messages.');
    return 0;
  }
  if (plan.targets.length === 0) {
    logSuccess('Nothing to backfill.');
    return 0;
  }
  if (options.env === 'prod') {
    logWarn('Production backfill requires explicit confirmation.');
    if (!(await confirmProd())) {
      logInfo('Backfill cancelled.');
      return 0;
    }
  }
  const sqs = new SQSClient({ region: REGION });
  let sent = 0;
  for (const t of plan.targets) {
    const body: DraftGenerationMessage = { sessionId: t.sessionId, startedBy: t.startedBy };
    await sqs.send(new SendMessageCommand({ QueueUrl: queueUrl, MessageBody: JSON.stringify(body) }));
    sent += 1;
    logInfo(`Enqueued SESSION#${t.sessionId}`);
  }
  logSuccess(`Backfill complete. Enqueued ${sent} session(s).`);
  return 0;
}
if (require.main === module) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      logError(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
