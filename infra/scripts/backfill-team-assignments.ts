/**
 * backfill-team-assignments.ts - Create the TeamAssignment / ReviewAssignment for sessions that
 * were assigned to a team or a user from the session list before that assignment started
 * writing them.
 *
 * Usage:
 *   npx ts-node scripts/backfill-team-assignments.ts [OPTIONS]
 *   npm run backfill:team-assignments -- [OPTIONS]
 *
 * Options:
 *   --dryrun              Show what would be created without writing (default)
 *   --execute             Actually create the missing TeamAssignment records
 *   --env ENV             Target environment label (dev|staging|prod). Default: dev
 *                         prod requires an explicit interactive confirmation.
 *   --include-session ID  Also backfill this session even without an audit record (repeatable).
 *                         Use for assignments older than the audit log retention (90 days).
 *   --help, -h            Show this help message
 *
 * Environment variables:
 *   DYNAMODB_TABLE_NAME  DynamoDB table name. Default: TranscriptionReviewApp
 *   AWS_REGION           AWS region. Default: ap-northeast-1
 *
 * Background:
 *   "Assigned to a team" now has one meaning: a TeamAssignment (PK=TEAM#{teamId},
 *   SK=ASSIGNMENT#{sessionId}) exists, so the team's members can access the session. The team
 *   management screen always wrote one; the session list's team assignment (PATCH
 *   /sessions/{id}/assignment) only set ReviewSession.assignedTeamId, so those sessions were not
 *   accessible through the team, and the glossary features did not see the team.
 *
 * Target scope (strict):
 *   - Sessions whose assignedTeamId has no TeamAssignment, AND
 *   - evidence that the team was assigned from the session list, or the session is named with
 *     --include-session.
 *   assignedTeamId alone is NOT enough: an upload also sets it (to the uploader's team) with the
 *   meaning "reviewers of this team may join". Backfilling those would give every member of that
 *   team access to every uploaded session, which nobody decided.
 *
 * Evidence of a session list assignment:
 *   The session's GSI1SK (SESSION#{timestamp}#{sessionId}) is written with the creation time when
 *   an upload sets the team, and rewritten with the current time whenever the team is assigned
 *   from the session list. So a GSI1SK timestamp different from createdAt means "assigned later".
 *   (The audit log cannot be used for the team: its metadata sanitizer keeps only a few keys and
 *   drops assignedTeamId. It is still used to find who made the assignment.)
 *
 * User assignments:
 *   ReviewSession.assignedUserId is written ONLY by the session list's user assignment (an upload
 *   registers the uploader as a participant and a ReviewAssignment instead), so every
 *   assignedUserId without a ReviewAssignment is backfilled.
 *
 * Idempotency:
 *   Writes are conditional (attribute_not_exists), so an existing TeamAssignment is never
 *   overwritten and re-running creates nothing new. New items carry source=SESSION_ASSIGNMENT,
 *   the same as the application writes.
 */
import * as readline from 'node:readline';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  PutCommand,
  QueryCommand,
  ScanCommand,
} from '@aws-sdk/lib-dynamodb';

// ============================================================
// Types (mirror the backend single-table record shapes)
// ============================================================

/** ReviewSession METADATA record. */
export interface SessionRow {
  sessionId: string;
  assignedTeamId?: string;
  assignedUserId?: string;
  createdAt?: string;
  /** SESSION#{timestamp}#{sessionId}, present when a team is set. */
  gsi1sk?: string;
}

/** TeamAssignment record (PK=TEAM#{teamId}, SK=ASSIGNMENT#{sessionId}). */
export interface TeamAssignmentRow {
  teamId: string;
  sessionId: string;
}

/** ReviewAssignment record (PK=USER#{userId}, SK=ASSIGNMENT#{sessionId}). */
export interface ReviewAssignmentRow {
  userId: string;
  sessionId: string;
}

export interface UserBackfillTarget {
  userId: string;
  sessionId: string;
  createdBy: string;
}

/** REVIEW_ASSIGNMENT_CHANGE audit log (resourceId = sessionId). Used only for the actor. */
export interface AssignmentAuditRow {
  sessionId: string;
  actorUserId: string;
  createdAt: string;
}

export interface BackfillTarget {
  teamId: string;
  sessionId: string;
  /** Who made the assignment (latest audit log of the session), or 'backfill' when unknown. */
  createdBy: string;
  reason: 'REASSIGNED' | 'INCLUDED';
}

export interface BackfillPlan {
  targets: BackfillTarget[];
  /** Sessions with assignedTeamId but no TeamAssignment and no evidence of a session list assignment. */
  skippedNoEvidence: string[];
  /** Sessions whose assignedTeamId already has a TeamAssignment. */
  alreadyAssigned: number;
  /** ReviewAssignments to create for session list user assignments. */
  userTargets: UserBackfillTarget[];
  /** Sessions whose assignedUserId already has a ReviewAssignment. */
  usersAlreadyAssigned: number;
}

// ============================================================
// Target selection (pure)
// ============================================================

/** True when the team was (re)assigned after creation, i.e. from the session list. */
export function wasAssignedAfterCreation(session: SessionRow): boolean {
  if (!session.gsi1sk || !session.createdAt) return false;
  const match = /^SESSION#(.+)#[^#]+$/.exec(session.gsi1sk);
  return match !== null && match[1] !== session.createdAt;
}

export function selectBackfillTargets(input: {
  sessions: SessionRow[];
  teamAssignments: TeamAssignmentRow[];
  reviewAssignments?: ReviewAssignmentRow[];
  auditLogs: AssignmentAuditRow[];
  includeSessionIds?: string[];
}): BackfillPlan {
  const assigned = new Set(input.teamAssignments.map((t) => `${t.teamId}|${t.sessionId}`));
  const include = new Set(input.includeSessionIds ?? []);

  // Latest assignment change per session, for createdBy.
  const latestActor = new Map<string, AssignmentAuditRow>();
  for (const log of input.auditLogs) {
    const current = latestActor.get(log.sessionId);
    if (!current || log.createdAt > current.createdAt) latestActor.set(log.sessionId, log);
  }

  const targets: BackfillTarget[] = [];
  const skippedNoEvidence: string[] = [];
  let alreadyAssigned = 0;

  for (const session of input.sessions) {
    const teamId = session.assignedTeamId;
    if (!teamId) continue;
    if (assigned.has(`${teamId}|${session.sessionId}`)) {
      alreadyAssigned += 1;
      continue;
    }
    const createdBy = latestActor.get(session.sessionId)?.actorUserId ?? 'backfill';
    if (wasAssignedAfterCreation(session)) {
      targets.push({ teamId, sessionId: session.sessionId, createdBy, reason: 'REASSIGNED' });
    } else if (include.has(session.sessionId)) {
      targets.push({ teamId, sessionId: session.sessionId, createdBy, reason: 'INCLUDED' });
    } else {
      skippedNoEvidence.push(session.sessionId);
    }
  }

  // User assignments: assignedUserId is only ever written by the session list.
  const directlyAssigned = new Set((input.reviewAssignments ?? []).map((a) => `${a.userId}|${a.sessionId}`));
  const userTargets: UserBackfillTarget[] = [];
  let usersAlreadyAssigned = 0;
  for (const session of input.sessions) {
    const userId = session.assignedUserId;
    if (!userId) continue;
    if (directlyAssigned.has(`${userId}|${session.sessionId}`)) {
      usersAlreadyAssigned += 1;
      continue;
    }
    userTargets.push({
      userId,
      sessionId: session.sessionId,
      createdBy: latestActor.get(session.sessionId)?.actorUserId ?? 'backfill',
    });
  }

  const byKey = (a: { sessionId: string }, b: { sessionId: string }) => a.sessionId.localeCompare(b.sessionId);
  return {
    targets: targets.sort(byKey),
    skippedNoEvidence: skippedNoEvidence.sort(),
    alreadyAssigned,
    userTargets: userTargets.sort(byKey),
    usersAlreadyAssigned,
  };
}

// ============================================================
// CLI argument parsing (pure)
// ============================================================

export interface CliOptions {
  execute: boolean;
  env: 'dev' | 'staging' | 'prod';
  includeSessionIds: string[];
  help: boolean;
}

export function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = { execute: false, env: 'dev', includeSessionIds: [], help: false };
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
      case '--include-session': {
        const value = argv[i + 1];
        if (!value || value.startsWith('--')) {
          throw new Error('--include-session requires a session ID.');
        }
        options.includeSessionIds.push(value);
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

const HELP_TEXT = `backfill-team-assignments.ts - Create TeamAssignments for team assignments made from the session list

Usage:
  npx ts-node scripts/backfill-team-assignments.ts [OPTIONS]

Options:
  --dryrun              Show what would be created without writing (default)
  --execute             Actually create the missing TeamAssignment records
  --env ENV             Target environment (dev|staging|prod). Default: dev
  --include-session ID  Also backfill this session without an audit record (repeatable)
  --help, -h            Show this help message

Environment variables:
  DYNAMODB_TABLE_NAME  DynamoDB table name (default: TranscriptionReviewApp)
  AWS_REGION           AWS region (default: ap-northeast-1)
`;

// ============================================================
// DynamoDB I/O
// ============================================================

const TABLE_NAME = process.env.DYNAMODB_TABLE_NAME ?? 'TranscriptionReviewApp';
const REGION = process.env.AWS_REGION ?? 'ap-northeast-1';

function createDocClient(): DynamoDBDocumentClient {
  return DynamoDBDocumentClient.from(new DynamoDBClient({ region: REGION }), {
    marshallOptions: { removeUndefinedValues: true },
  });
}

async function loadSessionsAndAssignments(
  doc: DynamoDBDocumentClient
): Promise<{ sessions: SessionRow[]; teamAssignments: TeamAssignmentRow[]; reviewAssignments: ReviewAssignmentRow[] }> {
  const sessions: SessionRow[] = [];
  const teamAssignments: TeamAssignmentRow[] = [];
  const reviewAssignments: ReviewAssignmentRow[] = [];
  let startKey: Record<string, unknown> | undefined;
  do {
    const result = await doc.send(
      new ScanCommand({
        TableName: TABLE_NAME,
        FilterExpression: 'entityType IN (:session, :assignment, :review)',
        ExpressionAttributeValues: {
          ':session': 'ReviewSession',
          ':assignment': 'TeamAssignment',
          ':review': 'ReviewAssignment',
        },
        ProjectionExpression: 'entityType, sessionId, assignedTeamId, assignedUserId, teamId, userId, createdAt, GSI1SK',
        ...(startKey ? { ExclusiveStartKey: startKey } : {}),
      })
    );
    for (const item of result.Items ?? []) {
      if (item['entityType'] === 'ReviewSession') {
        sessions.push({
          sessionId: item['sessionId'] as string,
          assignedTeamId: item['assignedTeamId'] as string | undefined,
          assignedUserId: item['assignedUserId'] as string | undefined,
          createdAt: item['createdAt'] as string | undefined,
          gsi1sk: item['GSI1SK'] as string | undefined,
        });
      } else if (item['entityType'] === 'TeamAssignment') {
        teamAssignments.push({ teamId: item['teamId'] as string, sessionId: item['sessionId'] as string });
      } else {
        reviewAssignments.push({ userId: item['userId'] as string, sessionId: item['sessionId'] as string });
      }
    }
    startKey = result.LastEvaluatedKey as Record<string, unknown> | undefined;
  } while (startKey);
  return { sessions, teamAssignments, reviewAssignments };
}

/** Audit logs of session list assignments, via GSI2 (OPERATION#REVIEW_ASSIGNMENT_CHANGE). */
async function loadAssignmentAuditLogs(doc: DynamoDBDocumentClient): Promise<AssignmentAuditRow[]> {
  const logs: AssignmentAuditRow[] = [];
  let startKey: Record<string, unknown> | undefined;
  do {
    const result = await doc.send(
      new QueryCommand({
        TableName: TABLE_NAME,
        IndexName: 'GSI2',
        KeyConditionExpression: 'GSI2PK = :pk',
        ExpressionAttributeValues: { ':pk': 'OPERATION#REVIEW_ASSIGNMENT_CHANGE' },
        ...(startKey ? { ExclusiveStartKey: startKey } : {}),
      })
    );
    for (const item of result.Items ?? []) {
      logs.push({
        sessionId: item['resourceId'] as string,
        actorUserId: item['actorUserId'] as string,
        createdAt: item['createdAt'] as string,
      });
    }
    startKey = result.LastEvaluatedKey as Record<string, unknown> | undefined;
  } while (startKey);
  return logs;
}

/** Same layout as the application's createReviewAssignmentIfAbsent. Returns false when it already existed. */
async function writeReviewAssignment(doc: DynamoDBDocumentClient, target: UserBackfillTarget): Promise<boolean> {
  try {
    await doc.send(
      new PutCommand({
        TableName: TABLE_NAME,
        Item: {
          PK: `USER#${target.userId}`,
          SK: `ASSIGNMENT#${target.sessionId}`,
          GSI1PK: `SESSION#${target.sessionId}`,
          GSI1SK: `USER#${target.userId}`,
          entityType: 'ReviewAssignment',
          userId: target.userId,
          sessionId: target.sessionId,
          createdBy: target.createdBy,
          createdAt: new Date().toISOString(),
          source: 'SESSION_ASSIGNMENT',
        },
        ConditionExpression: 'attribute_not_exists(PK)',
      })
    );
    return true;
  } catch (error: unknown) {
    if (error instanceof Error && error.name === 'ConditionalCheckFailedException') return false;
    throw error;
  }
}

/** Same layout as the application's createTeamAssignmentIfAbsent. Returns false when it already existed. */
async function writeTeamAssignment(doc: DynamoDBDocumentClient, target: BackfillTarget): Promise<boolean> {
  try {
    await doc.send(
      new PutCommand({
        TableName: TABLE_NAME,
        Item: {
          PK: `TEAM#${target.teamId}`,
          SK: `ASSIGNMENT#${target.sessionId}`,
          GSI1PK: `SESSION#${target.sessionId}`,
          GSI1SK: `TEAM#${target.teamId}`,
          entityType: 'TeamAssignment',
          teamId: target.teamId,
          sessionId: target.sessionId,
          createdBy: target.createdBy,
          createdAt: new Date().toISOString(),
          source: 'SESSION_ASSIGNMENT',
        },
        ConditionExpression: 'attribute_not_exists(PK)',
      })
    );
    return true;
  } catch (error: unknown) {
    if (error instanceof Error && error.name === 'ConditionalCheckFailedException') return false;
    throw error;
  }
}

// ============================================================
// Logging
// ============================================================

const RED = '\u001b[0;31m';
const GREEN = '\u001b[0;32m';
const YELLOW = '\u001b[1;33m';
const BLUE = '\u001b[0;34m';
const NC = '\u001b[0m';

const logInfo = (msg: string) => console.log(`${BLUE}[INFO]${NC} ${msg}`);
const logWarn = (msg: string) => console.log(`${YELLOW}[WARN]${NC} ${msg}`);
const logError = (msg: string) => console.error(`${RED}[ERROR]${NC} ${msg}`);
const logSuccess = (msg: string) => console.log(`${GREEN}[OK]${NC} ${msg}`);

function printPlan(plan: BackfillPlan): void {
  logInfo(`TeamAssignments to create: ${plan.targets.length}`);
  for (const t of plan.targets) {
    logInfo(`    TEAM#${t.teamId} -> SESSION#${t.sessionId}  (${t.reason === 'REASSIGNED' ? 'assigned from the session list' : '--include-session'})`);
  }
  logInfo(`Already have a TeamAssignment: ${plan.alreadyAssigned}`);
  logInfo(`Skipped, no record of a session list assignment (upload default team?): ${plan.skippedNoEvidence.length}`);
  for (const sessionId of plan.skippedNoEvidence) {
    logInfo(`    SESSION#${sessionId}  (add --include-session ${sessionId} to backfill it)`);
  }
  logInfo(`ReviewAssignments to create (session list user assignments): ${plan.userTargets.length}`);
  for (const t of plan.userTargets) {
    logInfo(`    USER#${t.userId} -> SESSION#${t.sessionId}`);
  }
  logInfo(`Users already directly assigned: ${plan.usersAlreadyAssigned}`);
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

  logInfo(`Environment: ${options.env}`);
  logInfo(`Table: ${TABLE_NAME}  Region: ${REGION}`);
  logInfo(options.execute ? 'Mode: EXECUTE (writes enabled)' : 'Mode: DRY-RUN (no writes)');

  const doc = createDocClient();
  const [{ sessions, teamAssignments, reviewAssignments }, auditLogs] = await Promise.all([
    loadSessionsAndAssignments(doc),
    loadAssignmentAuditLogs(doc),
  ]);
  logInfo(
    `Loaded: ${sessions.length} sessions, ${teamAssignments.length} team assignments, ` +
      `${reviewAssignments.length} review assignments, ` +
      `${auditLogs.length} assignment audit logs`
  );

  const plan = selectBackfillTargets({
    sessions,
    teamAssignments,
    reviewAssignments,
    auditLogs,
    includeSessionIds: options.includeSessionIds,
  });
  printPlan(plan);

  if (!options.execute) {
    logWarn('Dry-run only. Re-run with --execute to apply these changes.');
    return 0;
  }
  if (plan.targets.length === 0 && plan.userTargets.length === 0) {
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

  let created = 0;
  for (const target of plan.targets) {
    if (await writeTeamAssignment(doc, target)) {
      created += 1;
      logInfo(`Created TeamAssignment TEAM#${target.teamId} -> SESSION#${target.sessionId}`);
    } else {
      logInfo(`Already existed, left as is: TEAM#${target.teamId} -> SESSION#${target.sessionId}`);
    }
  }
  let createdUsers = 0;
  for (const target of plan.userTargets) {
    if (await writeReviewAssignment(doc, target)) {
      createdUsers += 1;
      logInfo(`Created ReviewAssignment USER#${target.userId} -> SESSION#${target.sessionId}`);
    } else {
      logInfo(`Already existed, left as is: USER#${target.userId} -> SESSION#${target.sessionId}`);
    }
  }
  logSuccess(`Backfill complete. Created ${created} TeamAssignment(s) and ${createdUsers} ReviewAssignment(s).`);
  return 0;
}

// Run only when invoked directly (not when imported by tests).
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
