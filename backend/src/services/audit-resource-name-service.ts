/**
 * Audit Resource Name Service
 *
 * Best-effort lookups of human-readable resource names that are stored in
 * audit log metadata as `resourceName`. Failures never propagate: the caller
 * omits `resourceName` and continues the original operation.
 */

import { getSessionById } from '../repositories/session-repository.js';
import { getTeamById } from '../repositories/team-repository.js';
import { getUserById } from '../repositories/user-repository.js';
import { getModel } from '../repositories/language-model-repository.js';

export interface ResourceNameContext {
  operationType: string;
  resourceType: string;
  resourceId: string;
}

/** Return the string when it contains a non-blank character, otherwise undefined. */
function nonBlank(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

/**
 * Run a best-effort name lookup. Any thrown error is logged (English, without
 * names or e-mail addresses) and converted to undefined.
 */
export async function resolveResourceName(
  context: ResourceNameContext,
  lookup: () => Promise<string | undefined>
): Promise<string | undefined> {
  try {
    return await lookup();
  } catch (error: unknown) {
    let message: string;
    try {
      message = error instanceof Error ? error.message : String(error);
    } catch {
      // String() can throw for objects without a primitive conversion
      message = 'Unprintable error value';
    }
    console.error('Failed to resolve audit resource name', {
      operationType: context.operationType,
      resourceType: context.resourceType,
      resourceId: context.resourceId,
      message,
    });
    return undefined;
  }
}

/** Session name, or undefined when the session does not exist. */
export async function getSessionNameForAudit(
  sessionId: string
): Promise<string | undefined> {
  const session = await getSessionById(sessionId);
  return nonBlank(session?.name);
}

/** Team name, or undefined when the team does not exist. */
export async function getTeamNameForAudit(
  teamId: string
): Promise<string | undefined> {
  const team = await getTeamById(teamId);
  return nonBlank(team?.name);
}

/** User label (displayName, falling back to email), or undefined when not found. */
export async function getUserLabelForAudit(
  userId: string
): Promise<string | undefined> {
  const user = await getUserById(userId);
  return nonBlank(user?.displayName) ?? nonBlank(user?.email);
}

/** Language model label (displayName, falling back to modelName), or undefined when not found. */
export async function getLanguageModelNameForAudit(
  modelName: string
): Promise<string | undefined> {
  const model = await getModel(modelName);
  if (!model) return undefined;
  return nonBlank(model.displayName) ?? nonBlank(model.modelName);
}
