/**
 * Screen Term Service
 *
 * Review of the terms extracted from a session video's on-screen text
 * (Requirement 8): list (created lazily from the extraction output), approve into a
 * team glossary, reject and edit.
 *
 * Authorization: TEAM_LEADER or above AND access to the session. A term can only
 * be approved into a team of the session's EligibleTeams (Requirements 8.4, 8.5).
 *
 * See `.kiro/specs/slide-ocr-glossary/design.md` §3, §9 and §13.
 */
import { auditDetails, withResourceName } from '../utils/audit-metadata.js';
import * as mediaFileRepository from '../repositories/media-file-repository.js';
import * as screenTextRepository from '../repositories/screen-text-repository.js';
import * as screenTermRepository from '../repositories/screen-term-repository.js';
import * as glossaryRepository from '../repositories/glossary-repository.js';
import { getSessionSegments } from '../repositories/segment-repository.js';
import { getTeamById, getTeamIdsForSession } from '../repositories/team-repository.js';
import { checkSessionAccess, getUserTeamIds } from './access-control-service.js';
import { recordAuditLog } from './audit-service.js';
import { resolveMediaFileIdForSession } from './screen-text-service.js';
import { isAdmin, requireRole, type AuthUser } from '../utils/auth-middleware.js';
import {
  forbiddenError,
  notFoundError,
  quotaExceededError,
  validationError,
} from '../utils/error-handler.js';
import { ERROR_CODES } from '../utils/error-codes.js';
import { computeEligibleTeams } from '../utils/eligible-teams.js';
import { rankTerms, type TermPriority } from '../utils/term-ranking.js';
import { isGeneralTerm } from '../utils/term-familiarity.js';
import { getScreenTextConfig } from '../utils/screen-text-config.js';
import {
  cleanOptionalField,
  computeTermKey,
  validateGlossaryFields,
} from '../utils/glossary-term.js';
import type { ScreenTerm, ScreenTermStatus, TermInterval } from '../types/screen-text.js';

// --- Views ---

export interface EligibleTeamView {
  teamId: string;
  name: string;
}

export interface ScreenTermView {
  termKey: string;
  /** The extracted spelling. */
  term: string;
  /** Spelling edited before approval (shown and used instead of `term`). */
  editedTerm?: string;
  reading?: string;
  category?: string;
  status: ScreenTermStatus;
  priority: TermPriority;
  /** The model's rating of how well it knows the term (1..5); absent when not rated. */
  familiarity?: number;
  /**
   * True for a candidate the model already knows well (see `isGeneralTerm`). The screen folds
   * these away; approving one is still possible.
   */
  isGeneral: boolean;
  lineCount: number;
  intervals: TermInterval[];
  /** Teams (among the caller's eligible teams) that already approved the term. */
  approvedTeamIds: string[];
}

export interface ScreenTermListView {
  /** Teams the caller may approve terms into (Requirement 8.4). */
  eligibleTeams: EligibleTeamView[];
  terms: ScreenTermView[];
}

export type ScreenTermAction = 'approve' | 'reject' | 'edit';

export interface ScreenTermActionInput {
  action: ScreenTermAction;
  teamId?: string;
  term?: string;
  reading?: string;
  category?: string;
}

export interface ScreenTermActionResult {
  term: ScreenTermView;
  /** For `approve`: false when the team already had the term (existing one kept, Requirement 8.7). */
  glossaryTermCreated?: boolean;
}

// --- Helpers ---

/** Teams of the session the caller may use (session teams ∩ user teams; all for ADMIN). */
async function resolveEligibleTeamIds(user: AuthUser, sessionId: string): Promise<string[]> {
  const admin = isAdmin(user);
  const [sessionTeamIds, userTeamIds] = await Promise.all([
    getTeamIdsForSession(sessionId),
    admin ? Promise.resolve([] as string[]) : getUserTeamIds(user.userId),
  ]);
  return computeEligibleTeams(sessionTeamIds, userTeamIds, admin);
}

async function toEligibleTeamViews(teamIds: string[]): Promise<EligibleTeamView[]> {
  const teams = await Promise.all(teamIds.map((teamId) => getTeamById(teamId)));
  return teams
    .map((team, index) => ({ teamId: teamIds[index], name: team?.name ?? teamIds[index] }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function toView(
  term: ScreenTerm,
  { priority, similarSpelling }: { priority: TermPriority; similarSpelling: boolean },
  eligibleTeamIds: ReadonlySet<string>,
  familiarity?: number
): ScreenTermView {
  const config = getScreenTextConfig();
  return {
    termKey: term.termKey,
    term: term.term,
    editedTerm: term.editedTerm,
    reading: term.reading,
    category: term.category,
    status: term.status,
    priority,
    ...(familiarity !== undefined ? { familiarity } : {}),
    // Only open candidates are folded away; a term already approved or rejected stays where it is.
    isGeneral:
      term.status === 'CANDIDATE' &&
      isGeneralTerm(
        {
          text: term.term,
          familiarity,
          edited: term.editedTerm !== undefined && term.editedTerm !== term.term,
          similarSpelling,
        },
        {
          minFamiliarity: config.generalTermMinFamiliarity,
          shortMinFamiliarity: config.generalShortTermMinFamiliarity,
          shortMaxChars: config.generalShortTermMaxChars,
        }
      ),
    lineCount: term.lineCount,
    intervals: term.intervals,
    // Do not reveal which teams outside the caller's eligible teams approved the term.
    approvedTeamIds: term.approvedTeamIds.filter((teamId) => eligibleTeamIds.has(teamId)),
  };
}

const STATUS_ORDER: Record<ScreenTermStatus, number> = { CANDIDATE: 0, APPROVED: 1, REJECTED: 2 };

/** The spelling shown to the user: the edited one, when present. */
function effectiveTerm(term: ScreenTerm): string {
  return term.editedTerm ?? term.term;
}

/** Transcript text of a session, used to rank candidates against what was actually said. */
async function loadTranscriptText(sessionId: string): Promise<string> {
  const segments = await getSessionSegments(sessionId);
  return segments.map((segment) => segment.originalText).join('\n');
}

interface EnsuredScreenTerms {
  terms: ScreenTerm[];
  /** termKey -> the model's familiarity score (1..5) from the published extraction. */
  familiarity: Map<string, number>;
}

/**
 * Create the session's ScreenTerms from the published extraction output.
 * Idempotent: terms that already exist (any status) are left alone.
 */
async function ensureScreenTerms(sessionId: string): Promise<EnsuredScreenTerms> {
  const existing = await screenTermRepository.listScreenTerms(sessionId);

  const mediaFileId = await resolveMediaFileIdForSession(sessionId, { allowScan: true });
  const media = mediaFileId ? await mediaFileRepository.getById(mediaFileId) : null;
  if (!media?.screenTextActiveJobId) return { terms: existing, familiarity: new Map() };

  const sources = await screenTextRepository.listScreenTermSources(
    media.mediaFileId,
    media.screenTextActiveJobId
  );
  const known = new Set(existing.map((term) => term.termKey));
  const now = new Date().toISOString();
  const created: ScreenTerm[] = [];

  for (const source of sources) {
    if (known.has(source.termKey)) continue;
    const term: ScreenTerm = {
      sessionId,
      mediaFileId: media.mediaFileId,
      termKey: source.termKey,
      term: source.term,
      status: 'CANDIDATE',
      approvedTeamIds: [],
      intervals: source.intervals,
      lineCount: source.lineCount,
      createdAt: now,
      updatedAt: now,
    };
    // A concurrent request may have created it first; either way it exists afterwards.
    if (await screenTermRepository.createScreenTerm(term)) created.push(term);
  }
  // The score comes from the published extraction, not from the session copy, so a re-extraction
  // (or a session created before the score existed) is picked up without touching the copies.
  const familiarity = new Map<string, number>();
  for (const source of sources) {
    if (source.familiarity !== undefined) familiarity.set(source.termKey, source.familiarity);
  }
  return { terms: [...existing, ...created], familiarity };
}

function requireTermsReviewer(user: AuthUser): void {
  requireRole(user, 'TEAM_LEADER');
}

// --- List ---

/**
 * Candidate terms of a session with their priority and the teams the caller may
 * approve into (Requirements 8.1, 8.3, 8.12, 9.7).
 */
export async function listScreenTermsForSession(
  user: AuthUser,
  sessionId: string
): Promise<ScreenTermListView> {
  requireTermsReviewer(user);
  await checkSessionAccess(user, sessionId);

  const [{ terms, familiarity }, eligibleTeamIds, transcriptText] = await Promise.all([
    ensureScreenTerms(sessionId),
    resolveEligibleTeamIds(user, sessionId),
    loadTranscriptText(sessionId),
  ]);

  const eligibleSet = new Set(eligibleTeamIds);
  const ranked = rankTerms(
    terms.map((term) => ({ term: effectiveTerm(term), intervalCount: term.intervals.length, screenTerm: term })),
    transcriptText
  );
  const views = ranked
    .map((entry) =>
      toView(entry.item.screenTerm, entry, eligibleSet, familiarity.get(entry.item.screenTerm.termKey))
    )
    // rankTerms already orders by priority; keep that order within each status.
    .sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status]);

  return { eligibleTeams: await toEligibleTeamViews(eligibleTeamIds), terms: views };
}

// --- Actions ---

function invalidAction(message: string, details?: string): never {
  throw validationError(message, details, ERROR_CODES.SCREEN_TERM_ACTION_INVALID);
}

function invalidTerm(reason: string): never {
  throw validationError('The term fields are invalid.', reason, ERROR_CODES.GLOSSARY_TERM_INVALID);
}

/** Apply approve / reject / edit to one candidate (Requirements 8.4-8.11). */
export async function updateScreenTerm(
  user: AuthUser,
  sessionId: string,
  termKey: string,
  input: ScreenTermActionInput
): Promise<ScreenTermActionResult> {
  requireTermsReviewer(user);
  await checkSessionAccess(user, sessionId);

  if (!['approve', 'reject', 'edit'].includes(input.action)) {
    invalidAction('Unsupported action.', `action=${String(input.action)}`);
  }

  // Make sure the session's candidates exist (a term can be acted on right after extraction).
  const { familiarity } = await ensureScreenTerms(sessionId);
  const current = await screenTermRepository.getScreenTerm(sessionId, termKey);
  if (!current) {
    throw notFoundError('Screen term not found', undefined, ERROR_CODES.SCREEN_TERM_NOT_FOUND);
  }

  const eligibleTeamIds = await resolveEligibleTeamIds(user, sessionId);
  const eligibleSet = new Set(eligibleTeamIds);

  let glossaryTermCreated: boolean | undefined;

  switch (input.action) {
    case 'approve':
      glossaryTermCreated = await approve(user, sessionId, current, input, eligibleSet);
      break;
    case 'reject':
      await reject(user, sessionId, current);
      break;
    case 'edit':
      await edit(user, sessionId, current, input);
      break;
  }

  const updated = await screenTermRepository.getScreenTerm(sessionId, termKey);
  if (!updated) {
    throw notFoundError('Screen term not found', undefined, ERROR_CODES.SCREEN_TERM_NOT_FOUND);
  }
  const [ranked] = rankTerms(
    [{ term: effectiveTerm(updated), intervalCount: updated.intervals.length }],
    await loadTranscriptText(sessionId)
  );
  return {
    term: toView(updated, ranked, eligibleSet, familiarity.get(updated.termKey)),
    ...(glossaryTermCreated !== undefined ? { glossaryTermCreated } : {}),
  };
}

async function approve(
  user: AuthUser,
  sessionId: string,
  current: ScreenTerm,
  input: ScreenTermActionInput,
  eligibleSet: ReadonlySet<string>
): Promise<boolean> {
  const teamId = input.teamId?.trim();
  if (!teamId) {
    invalidAction('A team must be specified to approve a term.', 'teamId is required');
  }
  // 403 (not 404): the caller has access to the session, the team is just not usable (Requirement 8.5).
  if (!eligibleSet.has(teamId)) {
    throw forbiddenError(
      'The term cannot be approved into this team.',
      `Team ${teamId} is not an eligible team of session ${sessionId}`,
      ERROR_CODES.SCREEN_TERM_TEAM_NOT_ELIGIBLE
    );
  }

  // Values given with the approval win over earlier edits, which win over the extracted ones.
  const term = (input.term ?? current.editedTerm ?? current.term).trim();
  const reading = cleanOptionalField(input.reading ?? current.reading);
  const category = cleanOptionalField(input.category ?? current.category);
  const invalid = validateGlossaryFields({ term, reading, category });
  if (invalid) invalidTerm(invalid);

  const glossaryKey = computeTermKey(term);
  const config = getScreenTextConfig();
  const alreadyInGlossary = (await glossaryRepository.getGlossaryTerm(teamId, glossaryKey)) !== null;

  let created = false;
  if (!alreadyInGlossary) {
    if ((await glossaryRepository.countGlossaryTerms(teamId)) >= config.glossaryMaxTermsPerTeam) {
      throw quotaExceededError(
        'The glossary of this team has reached its limit.',
        `Team ${teamId} has ${config.glossaryMaxTermsPerTeam} terms`,
        ERROR_CODES.GLOSSARY_LIMIT_EXCEEDED
      );
    }
    const now = new Date().toISOString();
    // false => someone else added the same term in the meantime: keep theirs (Requirement 8.7).
    created = await glossaryRepository.createGlossaryTerm({
      teamId,
      termKey: glossaryKey,
      term,
      reading,
      category,
      source: 'SCREEN',
      approvedBy: user.userId,
      createdAt: now,
      updatedAt: now,
    });
  }

  await screenTermRepository.approveScreenTermForTeam(sessionId, current.termKey, teamId, user.userId);

  await recordAuditLog({
    actorUserId: user.userId,
    actorRole: user.role,
    operationType: 'SCREEN_TERM_APPROVED',
    resourceId: current.termKey,
    resourceType: 'ScreenTerm',
    metadata: withResourceName(
      {
        newValue: auditDetails({ sessionId, teamId }),
        reason: created ? 'GLOSSARY_TERM_CREATED' : 'GLOSSARY_TERM_EXISTED',
      },
      term
    ),
  });
  return created;
}

async function reject(user: AuthUser, sessionId: string, current: ScreenTerm): Promise<void> {
  // An approved term already lives in a glossary; rejecting it here would contradict that state.
  if (current.status === 'APPROVED') {
    invalidAction('An approved term cannot be rejected.', `Term ${current.termKey} is approved`);
  }
  await screenTermRepository.setScreenTermStatus(sessionId, current.termKey, 'REJECTED', user.userId);
  await recordAuditLog({
    actorUserId: user.userId,
    actorRole: user.role,
    operationType: 'SCREEN_TERM_REJECTED',
    resourceId: current.termKey,
    resourceType: 'ScreenTerm',
    metadata: withResourceName({ newValue: auditDetails({ sessionId }) }, effectiveTerm(current)),
  });
}

async function edit(
  user: AuthUser,
  sessionId: string,
  current: ScreenTerm,
  input: ScreenTermActionInput
): Promise<void> {
  const editedTerm = input.term === undefined ? undefined : input.term.trim();
  const reading = input.reading === undefined ? undefined : cleanOptionalField(input.reading) ?? '';
  const category = input.category === undefined ? undefined : cleanOptionalField(input.category) ?? '';
  if (editedTerm === undefined && reading === undefined && category === undefined) {
    invalidAction('Nothing to edit.', 'term, reading or category is required');
  }

  const invalid = validateGlossaryFields({
    term: editedTerm ?? effectiveTerm(current),
    reading: reading || undefined,
    category: category || undefined,
  });
  if (invalid) invalidTerm(invalid);

  await screenTermRepository.editScreenTerm(
    sessionId,
    current.termKey,
    { editedTerm, reading, category },
    user.userId
  );
  await recordAuditLog({
    actorUserId: user.userId,
    actorRole: user.role,
    operationType: 'SCREEN_TERM_EDITED',
    resourceId: current.termKey,
    resourceType: 'ScreenTerm',
    metadata: withResourceName(
      { previousValue: effectiveTerm(current), newValue: auditDetails({ sessionId }) },
      editedTerm ?? effectiveTerm(current)
    ),
  });
}
