/**
 * Glossary Service
 *
 * Team-scoped glossary: list, manual CRUD, CSV import and export
 * (Requirements 9, 10, 11).
 *
 * Access rules (design.md §9.1):
 *  - Listing is open to every role, limited to the caller's own teams (an ADMIN
 *    names the team). Terms of other teams are never returned (Requirement 9.2, 9.7).
 *  - Writing, importing and exporting need TEAM_LEADER or above AND membership of
 *    the target team (ADMIN is exempt).
 *  - Reading, editing or deleting a team's term without membership is a 404 so the
 *    existence of the team's glossary is not revealed (Requirement 9.4); creating or
 *    importing into a foreign team is a 403 (Requirement 10.2).
 */
import { auditDetails, withResourceName } from '../utils/audit-metadata.js';
import * as glossaryRepository from '../repositories/glossary-repository.js';
import type { GlossaryFieldsUpdate } from '../repositories/glossary-repository.js';
import { getTeamById } from '../repositories/team-repository.js';
import { getUserTeamIds } from './access-control-service.js';
import { recordAuditLog } from './audit-service.js';
import {
  denyResourceAccess,
  isAdmin,
  requireRole,
  type AuthUser,
} from '../utils/auth-middleware.js';
import { AppError, forbiddenError, notFoundError, quotaExceededError, validationError } from '../utils/error-handler.js';
import { ERROR_CODES } from '../utils/error-codes.js';
import { getScreenTextConfig } from '../utils/screen-text-config.js';
import {
  cleanOptionalField,
  computeTermKey,
  GLOSSARY_LIMITS,
  validateGlossaryFields,
  type GlossaryFieldError,
} from '../utils/glossary-term.js';
import {
  buildGlossaryCsv,
  GlossaryCsvFormatError,
  parseGlossaryCsv,
  type GlossaryCsvRowErrorReason,
} from '../utils/glossary-csv.js';
import type { GlossaryTerm } from '../types/screen-text.js';

// --- Views ---

export interface GlossaryTeamView {
  teamId: string;
  name: string;
}

export interface GlossaryTermView {
  teamId: string;
  termKey: string;
  term: string;
  reading?: string;
  category?: string;
  note?: string;
  source: GlossaryTerm['source'];
  approvedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface GlossaryListView {
  /** The teams whose terms are included. */
  teams: GlossaryTeamView[];
  terms: GlossaryTermView[];
}

export interface GlossaryTermInput {
  teamId?: string;
  term: string;
  reading?: string;
  category?: string;
  note?: string;
}

/**
 * CREATED: a new term was added. UPDATED: an existing term's reading / category / note changed.
 * UNCHANGED: the term exists and already has these values. DUPLICATE: the same term appeared
 * earlier in the file (only the first row counts). FAILED: the row is invalid or was not saved.
 */
export type CsvRowStatus = 'CREATED' | 'UPDATED' | 'UNCHANGED' | 'DUPLICATE' | 'FAILED';

export interface CsvRowResult {
  /** 1-based record number in the file (the header is record 1). */
  rowNumber: number;
  /** The row's term as written in the CSV (cut to the term length limit), for the result list. */
  term: string;
  status: CsvRowStatus;
  /** Why the row was not created. */
  reason?: GlossaryCsvRowErrorReason | 'LIMIT_EXCEEDED' | 'NOT_FOUND';
}

export interface GlossaryImportResult {
  created: number;
  updated: number;
  unchanged: number;
  duplicates: number;
  failed: number;
  /** One entry per data row, in file order. */
  rows: CsvRowResult[];
}

export interface GlossaryExportResult {
  filename: string;
  /** UTF-8 CSV with a BOM and CRLF line endings. */
  csv: string;
}

// --- Helpers ---

function toView(term: GlossaryTerm): GlossaryTermView {
  return {
    teamId: term.teamId,
    termKey: term.termKey,
    term: term.term,
    reading: term.reading,
    category: term.category,
    note: term.note,
    source: term.source,
    approvedBy: term.approvedBy,
    createdAt: term.createdAt,
    updatedAt: term.updatedAt,
  };
}

function requireTeamId(teamId: string | undefined): string {
  const trimmed = teamId?.trim();
  if (!trimmed) {
    throw validationError('A team must be specified.', 'teamId is required', ERROR_CODES.GLOSSARY_TEAM_REQUIRED);
  }
  return trimmed;
}

async function requireExistingTeam(teamId: string): Promise<GlossaryTeamView> {
  const team = await getTeamById(teamId);
  if (!team) {
    throw notFoundError('Team not found', undefined, ERROR_CODES.TEAM_NOT_FOUND);
  }
  return { teamId: team.teamId, name: team.name };
}

/**
 * Check the caller may write the team's glossary.
 * `onDenied: 'hide'` answers 404 (used when the term already identifies the team),
 * `'forbid'` answers 403 (creating / importing into a team the caller is not in).
 */
async function assertTeamWriteAccess(
  user: AuthUser,
  teamId: string,
  onDenied: 'hide' | 'forbid'
): Promise<void> {
  requireRole(user, 'TEAM_LEADER');
  if (isAdmin(user)) {
    await requireExistingTeam(teamId);
    return;
  }
  const userTeamIds = await getUserTeamIds(user.userId);
  if (!userTeamIds.includes(teamId)) {
    if (onDenied === 'hide') denyResourceAccess();
    throw forbiddenError(
      'You do not belong to this team.',
      `User ${user.userId} is not a member of team ${teamId}`,
      ERROR_CODES.TEAM_ACCESS_DENIED
    );
  }
}

function invalidTerm(reason: GlossaryFieldError): never {
  throw validationError('The term fields are invalid.', reason, ERROR_CODES.GLOSSARY_TERM_INVALID);
}

function cleanInput(input: GlossaryTermInput): {
  term: string;
  reading?: string;
  category?: string;
  note?: string;
} {
  const fields = {
    term: (input.term ?? '').trim(),
    reading: cleanOptionalField(input.reading),
    category: cleanOptionalField(input.category),
    note: cleanOptionalField(input.note),
  };
  const invalid = validateGlossaryFields(fields);
  if (invalid) invalidTerm(invalid);
  return fields;
}

async function assertBelowLimit(teamId: string, additional = 1): Promise<void> {
  const max = getScreenTextConfig().glossaryMaxTermsPerTeam;
  if ((await glossaryRepository.countGlossaryTerms(teamId)) + additional > max) {
    throw quotaExceededError(
      'The glossary of this team has reached its limit.',
      `Team ${teamId} may hold at most ${max} terms`,
      ERROR_CODES.GLOSSARY_LIMIT_EXCEEDED
    );
  }
}

function duplicateError(teamId: string): AppError {
  return new AppError({
    code: 'CONFLICT',
    message: 'The same term is already registered.',
    statusCode: 409,
    details: `Team ${teamId} already has this term`,
    errorCode: ERROR_CODES.GLOSSARY_TERM_DUPLICATE,
  });
}

// --- List ---

/**
 * List glossary terms (Requirements 9.2, 9.3).
 * Non-admin: the caller's teams (or the one named, which must be theirs, else 404).
 * Admin: the named team (required).
 */
export async function listGlossary(user: AuthUser, teamId?: string): Promise<GlossaryListView> {
  let teams: GlossaryTeamView[];

  if (isAdmin(user)) {
    teams = [await requireExistingTeam(requireTeamId(teamId))];
  } else {
    const userTeamIds = await getUserTeamIds(user.userId);
    const wanted = teamId?.trim();
    if (wanted && !userTeamIds.includes(wanted)) {
      denyResourceAccess();
    }
    const ids = wanted ? [wanted] : userTeamIds;
    const found = await Promise.all(ids.map((id) => getTeamById(id)));
    teams = found
      .map((team, index) => ({ teamId: ids[index], name: team?.name ?? ids[index] }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  const lists = await Promise.all(teams.map((team) => glossaryRepository.listGlossaryTerms(team.teamId)));
  const terms = lists.flat().map(toView).sort((a, b) => a.term.localeCompare(b.term));
  return { teams, terms };
}

// --- Manual CRUD ---

export async function createTerm(user: AuthUser, input: GlossaryTermInput): Promise<GlossaryTermView> {
  requireRole(user, 'TEAM_LEADER');
  const teamId = requireTeamId(input.teamId);
  await assertTeamWriteAccess(user, teamId, 'forbid');

  const fields = cleanInput(input);
  await assertBelowLimit(teamId);

  const now = new Date().toISOString();
  const term: GlossaryTerm = {
    teamId,
    termKey: computeTermKey(fields.term),
    ...fields,
    source: 'MANUAL',
    approvedBy: user.userId,
    createdAt: now,
    updatedAt: now,
  };
  if (!(await glossaryRepository.createGlossaryTerm(term))) {
    throw duplicateError(teamId);
  }

  await recordAuditLog({
    actorUserId: user.userId,
    actorRole: user.role,
    operationType: 'GLOSSARY_TERM_CREATED',
    resourceId: term.termKey,
    resourceType: 'GlossaryTerm',
    metadata: withResourceName({ newValue: auditDetails({ teamId, source: 'MANUAL' }) }, term.term),
  });
  return toView(term);
}

export async function updateTerm(
  user: AuthUser,
  termKey: string,
  input: GlossaryTermInput
): Promise<GlossaryTermView> {
  requireRole(user, 'TEAM_LEADER');
  const teamId = requireTeamId(input.teamId);
  await assertTeamWriteAccess(user, teamId, 'hide');

  const existing = await glossaryRepository.getGlossaryTerm(teamId, termKey);
  if (!existing) {
    throw notFoundError('Glossary term not found', undefined, ERROR_CODES.GLOSSARY_TERM_NOT_FOUND);
  }

  const fields = cleanInput(input);
  const newKey = computeTermKey(fields.term);
  const now = new Date().toISOString();
  const updated: GlossaryTerm = { ...existing, ...fields, termKey: newKey, updatedAt: now };

  if (newKey === termKey) {
    const ok = await glossaryRepository.updateGlossaryTermFields(teamId, termKey, fields);
    if (!ok) {
      throw notFoundError('Glossary term not found', undefined, ERROR_CODES.GLOSSARY_TERM_NOT_FOUND);
    }
  } else {
    // The spelling changed enough to change the key: move the item atomically.
    const result = await glossaryRepository.replaceGlossaryTerm(teamId, termKey, updated);
    if (result === 'DUPLICATE') throw duplicateError(teamId);
    if (result === 'NOT_FOUND') {
      throw notFoundError('Glossary term not found', undefined, ERROR_CODES.GLOSSARY_TERM_NOT_FOUND);
    }
  }

  await recordAuditLog({
    actorUserId: user.userId,
    actorRole: user.role,
    operationType: 'GLOSSARY_TERM_UPDATED',
    resourceId: newKey,
    resourceType: 'GlossaryTerm',
    metadata: withResourceName(
      { previousValue: existing.term, newValue: auditDetails({ teamId, previousTermKey: termKey }) },
      fields.term
    ),
  });
  return toView(updated);
}

export async function deleteTerm(user: AuthUser, teamId: string | undefined, termKey: string): Promise<void> {
  requireRole(user, 'TEAM_LEADER');
  const id = requireTeamId(teamId);
  await assertTeamWriteAccess(user, id, 'hide');

  const existing = await glossaryRepository.getGlossaryTerm(id, termKey);
  if (!existing || !(await glossaryRepository.deleteGlossaryTerm(id, termKey))) {
    throw notFoundError('Glossary term not found', undefined, ERROR_CODES.GLOSSARY_TERM_NOT_FOUND);
  }

  await recordAuditLog({
    actorUserId: user.userId,
    actorRole: user.role,
    operationType: 'GLOSSARY_TERM_DELETED',
    resourceId: termKey,
    resourceType: 'GlossaryTerm',
    metadata: withResourceName({ newValue: auditDetails({ teamId: id }) }, existing.term),
  });
}

// --- CSV ---

/** Rows written to DynamoDB in parallel during an import. */
const IMPORT_PARALLELISM = 25;

/** Keep a result row's term short: a single huge cell must not bloat the response. */
function shortenForResult(term: string): string {
  const chars = Array.from(term);
  return chars.length > GLOSSARY_LIMITS.term ? `${chars.slice(0, GLOSSARY_LIMITS.term).join('')}…` : term;
}

/**
 * Import a CSV into a team's glossary (Requirement 10). Rows are validated one by one.
 *
 * - A term that is not in the glossary yet is created.
 * - A term that already exists is UPDATED: its reading, category and note are replaced by the
 *   CSV's values, and an empty cell clears the value. A column the file does not have at all is
 *   left as it is, so a CSV with only a `term` column cannot wipe out existing data. The
 *   spelling (`term`), the source and the approver are never changed.
 * - A row that would change nothing is reported as UNCHANGED and not written.
 * - Invalid rows are reported with a reason; the same term twice in a file counts once.
 *
 * Only a file that cannot be read at all (size, row count, header) fails the whole request.
 */
export async function importCsv(
  user: AuthUser,
  teamId: string | undefined,
  csv: string
): Promise<GlossaryImportResult> {
  requireRole(user, 'TEAM_LEADER');
  const id = requireTeamId(teamId);
  await assertTeamWriteAccess(user, id, 'forbid');

  const config = getScreenTextConfig();
  let parsed;
  try {
    parsed = parseGlossaryCsv(csv ?? '', {
      maxBytes: config.glossaryCsvMaxBytes,
      maxRows: config.glossaryCsvMaxRows,
    });
  } catch (error: unknown) {
    if (error instanceof GlossaryCsvFormatError) {
      const errorCode =
        error.kind === 'TOO_LARGE'
          ? ERROR_CODES.GLOSSARY_CSV_TOO_LARGE
          : error.kind === 'TOO_MANY_ROWS'
            ? ERROR_CODES.GLOSSARY_CSV_TOO_MANY_ROWS
            : ERROR_CODES.GLOSSARY_CSV_INVALID;
      throw validationError('The CSV file cannot be imported.', error.message, errorCode);
    }
    throw error;
  }

  const existingTerms = await glossaryRepository.listGlossaryTerms(id);
  const existingByKey = new Map(existingTerms.map((term) => [term.termKey, term]));
  let remaining = Math.max(0, config.glossaryMaxTermsPerTeam - existingTerms.length);

  const results = new Map<number, CsvRowResult>();
  for (const error of parsed.errors) {
    results.set(error.rowNumber, {
      rowNumber: error.rowNumber,
      term: shortenForResult(error.term),
      status: error.reason === 'DUPLICATE_IN_FILE' ? 'DUPLICATE' : 'FAILED',
      reason: error.reason,
    });
  }

  // Decide synchronously what each row needs, then write in parallel batches.
  const toCreate: typeof parsed.rows = [];
  const toUpdate: Array<{ rowNumber: number; csvTerm: string; term: GlossaryTerm; fields: GlossaryFieldsUpdate }> = [];
  for (const row of parsed.rows) {
    const existing = existingByKey.get(row.termKey);
    if (existing) {
      // A column the file lacks keeps the stored value; a present column (even empty) replaces it.
      const fields: GlossaryFieldsUpdate = {
        term: existing.term,
        reading: parsed.columns.reading ? row.reading : existing.reading,
        category: parsed.columns.category ? row.category : existing.category,
        note: parsed.columns.note ? row.note : existing.note,
      };
      if (
        fields.reading === existing.reading &&
        fields.category === existing.category &&
        fields.note === existing.note
      ) {
        results.set(row.rowNumber, { rowNumber: row.rowNumber, term: row.term, status: 'UNCHANGED' });
      } else {
        toUpdate.push({ rowNumber: row.rowNumber, csvTerm: row.term, term: existing, fields });
      }
    } else if (remaining <= 0) {
      results.set(row.rowNumber, {
        rowNumber: row.rowNumber,
        term: row.term,
        status: 'FAILED',
        reason: 'LIMIT_EXCEEDED',
      });
    } else {
      remaining -= 1;
      toCreate.push(row);
    }
  }

  const now = new Date().toISOString();
  for (let i = 0; i < toCreate.length; i += IMPORT_PARALLELISM) {
    const batch = toCreate.slice(i, i + IMPORT_PARALLELISM);
    const outcomes = await Promise.all(
      batch.map((row) =>
        glossaryRepository.createGlossaryTerm({
          teamId: id,
          termKey: row.termKey,
          term: row.term,
          reading: row.reading,
          category: row.category,
          note: row.note,
          source: 'CSV',
          approvedBy: user.userId,
          createdAt: now,
          updatedAt: now,
        })
      )
    );
    batch.forEach((row, index) => {
      // false: someone created the same term in the meantime; leave theirs as it is.
      results.set(
        row.rowNumber,
        outcomes[index]
          ? { rowNumber: row.rowNumber, term: row.term, status: 'CREATED' }
          : { rowNumber: row.rowNumber, term: row.term, status: 'UNCHANGED' }
      );
    });
  }

  for (let i = 0; i < toUpdate.length; i += IMPORT_PARALLELISM) {
    const batch = toUpdate.slice(i, i + IMPORT_PARALLELISM);
    const outcomes = await Promise.all(
      batch.map((item) => glossaryRepository.updateGlossaryTermFields(id, item.term.termKey, item.fields))
    );
    batch.forEach((item, index) => {
      // false: the term was deleted after it was read.
      results.set(
        item.rowNumber,
        outcomes[index]
          ? { rowNumber: item.rowNumber, term: item.csvTerm, status: 'UPDATED' }
          : { rowNumber: item.rowNumber, term: item.csvTerm, status: 'FAILED', reason: 'NOT_FOUND' }
      );
    });
  }

  const rows = [...results.values()].sort((a, b) => a.rowNumber - b.rowNumber);
  const countOf = (status: CsvRowStatus) => rows.filter((row) => row.status === status).length;
  const summary: GlossaryImportResult = {
    created: countOf('CREATED'),
    updated: countOf('UPDATED'),
    unchanged: countOf('UNCHANGED'),
    duplicates: countOf('DUPLICATE'),
    failed: countOf('FAILED'),
    rows,
  };

  await recordAuditLog({
    actorUserId: user.userId,
    actorRole: user.role,
    operationType: 'GLOSSARY_CSV_IMPORTED',
    resourceId: id,
    resourceType: 'Team',
    metadata: {
      // Terms actually written (created + updated).
      count: summary.created + summary.updated,
      newValue: auditDetails({
        teamId: id,
        created: summary.created,
        updated: summary.updated,
        unchanged: summary.unchanged,
        duplicates: summary.duplicates,
        failed: summary.failed,
      }),
    },
  });
  return summary;
}

/** Export a team's glossary as CSV (Requirement 10.11). */
export async function exportCsv(user: AuthUser, teamId: string | undefined): Promise<GlossaryExportResult> {
  requireRole(user, 'TEAM_LEADER');
  const id = requireTeamId(teamId);
  await assertTeamWriteAccess(user, id, 'hide');

  const terms = await glossaryRepository.listGlossaryTerms(id);
  const csv = buildGlossaryCsv(
    [...terms].sort((a, b) => a.term.localeCompare(b.term)).map((term) => ({
      term: term.term,
      reading: term.reading,
      category: term.category,
      note: term.note,
    }))
  );

  await recordAuditLog({
    actorUserId: user.userId,
    actorRole: user.role,
    operationType: 'GLOSSARY_CSV_EXPORTED',
    resourceId: id,
    resourceType: 'Team',
    metadata: { count: terms.length, newValue: auditDetails({ teamId: id }) },
  });
  return { filename: `glossary-${id}.csv`, csv };
}
