import * as apigatewayv2 from 'aws-cdk-lib/aws-apigatewayv2';
import * as apigatewayv2Integrations from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as apigatewayv2Authorizers from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import type { LambdaFunction } from '../constructs/lambda-function';
import type { ReviewLambdas } from './api-stack-lambdas-review';
import type { AdminLambdas } from './api-stack-lambdas-admin';
import type { TranscriptionLambdas } from './api-stack-lambdas-transcription';
import type { AdminSettingsLambdas } from './api-stack-lambdas-admin-settings';

/** All Lambdas that are exposed through the HTTP API. */
export type ApiRouteLambdas = ReviewLambdas & AdminLambdas & TranscriptionLambdas & AdminSettingsLambdas;

/** A nested stack that registers its own routes (the parent stack is near the resource limit). */
export interface NestedRouteRegistrar {
  addRoutes(httpApi: apigatewayv2.HttpApi, authorizer: apigatewayv2Authorizers.HttpJwtAuthorizer): void;
}

/**
 * Register every HTTP API route owned by ApiStack.
 *
 * Route order is significant: static paths such as /sessions/assigned are registered
 * before the greedy /sessions/{sessionId}. Integration construct IDs are derived from
 * method and path, so changing them would replace API Gateway resources.
 */
export function registerApiRoutes(
  httpApi: apigatewayv2.HttpApi,
  jwtAuthorizer: apigatewayv2Authorizers.HttpJwtAuthorizer,
  lambdas: ApiRouteLambdas,
  nested: { screenText: NestedRouteRegistrar; segmentDeletion: NestedRouteRegistrar }
): void {
  const { screenText, segmentDeletion } = nested;
  const {
    getSessionsFn,
    getSessionDetailFn,
    patchSessionStatusFn,
    patchSessionNameFn,
    getAssignedSessionsFn,
    patchSessionAssignmentFn,
    getSessionMonitoringFn,
    getSessionProgressFn,
    getUserWorkloadFn,
    getUserSessionsFn,
    postSessionJoinFn,
    getJoinableSessionsFn,
    postSessionSelfAssignFn,
    postSpeakerLabelFn,
    deleteSpeakerLabelFn,
    postSessionAggregateFn,
    postSessionReopenFn,
    getSegmentsFn,
    postCorrectionsFn,
    getCorrectionsFn,
    getSuggestionsFn,
    getSessionNameSuggestionFn,
    getMediaUrlFn,
    getConsensusFn,
    postConsensusResolveFn,
    getRankingFn,
    getMeFn,
    getMyTeamsFn,
    patchMeFn,
    getAdminUsersFn,
    postAdminUsersFn,
    patchAdminUsersFn,
    postAdminUsersSyncFn,
    getAdminTeamsFn,
    postAdminTeamsFn,
    patchAdminTeamsFn,
    deleteAdminTeamsFn,
    getTeamMembersFn,
    postTeamMembersFn,
    deleteTeamMembersFn,
    postTeamAssignmentsFn,
    deleteTeamAssignmentsFn,
    getTeamAssignmentsFn,
    getIpAllowlistFn,
    postIpAllowlistFn,
    deleteIpAllowlistFn,
    getAuditLogsFn,
    deleteAuditLogsFn,
    uploadUrlFn,
    getMediaFilesFn,
    startTranscriptionFn,
    getJobStatusFn,
    downloadTranscriptionFn,
    createLanguageModelFn,
    listLanguageModelsFn,
    getModelStatusFn,
    patchLanguageModelNameFn,
    patchLanguageModelTeamFn,
    deleteLanguageModelFn,
    deleteMediaFn,
    deleteTranscriptionFn,
    getRankingSettingsFn,
    patchRankingSettingsFn,
    patchConsensusSettingsFn,
  } = lambdas;


    // Sessions
    addRoute(httpApi, 'GET', '/sessions', getSessionsFn, jwtAuthorizer);
    // Register the static /sessions/assigned route before the greedy
    // /sessions/{sessionId} so it is matched by its own handler.
    addRoute(httpApi, 'GET', '/sessions/assigned', getAssignedSessionsFn, jwtAuthorizer);
    // Static /sessions/joinable is also registered before the greedy
    // /sessions/{sessionId} so it is matched by its own handler.
    addRoute(httpApi, 'GET', '/sessions/joinable', getJoinableSessionsFn, jwtAuthorizer);
    // Static /sessions/monitoring must also precede the greedy /sessions/{sessionId}.
    addRoute(httpApi, 'GET', '/sessions/monitoring', getSessionMonitoringFn, jwtAuthorizer);
    addRoute(httpApi, 'GET', '/sessions/{sessionId}', getSessionDetailFn, jwtAuthorizer);
    addRoute(httpApi, 'GET', '/sessions/{sessionId}/progress', getSessionProgressFn, jwtAuthorizer);
    addRoute(httpApi, 'PATCH', '/sessions/{sessionId}/status', patchSessionStatusFn, jwtAuthorizer);
    addRoute(httpApi, 'PATCH', '/sessions/{sessionId}/name', patchSessionNameFn, jwtAuthorizer);
    addRoute(httpApi, 'PATCH', '/sessions/{sessionId}/assignment', patchSessionAssignmentFn, jwtAuthorizer);
    addRoute(httpApi, 'POST', '/sessions/{sessionId}/join', postSessionJoinFn, jwtAuthorizer);
    addRoute(httpApi, 'POST', '/sessions/{sessionId}/self-assign', postSessionSelfAssignFn, jwtAuthorizer);
    addRoute(httpApi, 'POST', '/sessions/{sessionId}/aggregate', postSessionAggregateFn, jwtAuthorizer);
    addRoute(httpApi, 'POST', '/sessions/{sessionId}/reopen', postSessionReopenFn, jwtAuthorizer);
    addRoute(httpApi, 'GET', '/sessions/{sessionId}/segments', getSegmentsFn, jwtAuthorizer);
    addRoute(httpApi, 'POST', '/sessions/{sessionId}/speaker-labels', postSpeakerLabelFn, jwtAuthorizer);
    addRoute(httpApi, 'DELETE', '/sessions/{sessionId}/speaker-labels/{label}', deleteSpeakerLabelFn, jwtAuthorizer);

    // Corrections
    addRoute(httpApi, 'POST', '/sessions/{sessionId}/corrections', postCorrectionsFn, jwtAuthorizer);
    addRoute(httpApi, 'GET', '/sessions/{sessionId}/corrections', getCorrectionsFn, jwtAuthorizer);

    // Suggestions
    addRoute(httpApi, 'GET', '/sessions/{sessionId}/suggestions', getSuggestionsFn, jwtAuthorizer);
    addRoute(httpApi, 'GET', '/sessions/{sessionId}/name-suggestion', getSessionNameSuggestionFn, jwtAuthorizer);

    // Media URL
    addRoute(httpApi, 'GET', '/sessions/{sessionId}/media-url', getMediaUrlFn, jwtAuthorizer);

    // Consensus
    addRoute(httpApi, 'GET', '/consensus/{sessionId}/segments', getConsensusFn, jwtAuthorizer);
    addRoute(httpApi, 'POST', '/consensus/{sessionId}/resolve', postConsensusResolveFn, jwtAuthorizer);

    // Ranking
    addRoute(httpApi, 'GET', '/ranking', getRankingFn, jwtAuthorizer);

    // Me (current user profile)
    addRoute(httpApi, 'GET', '/me', getMeFn, jwtAuthorizer);
    addRoute(httpApi, 'GET', '/me/teams', getMyTeamsFn, jwtAuthorizer);
    addRoute(httpApi, 'PATCH', '/me', patchMeFn, jwtAuthorizer);

    // Monitoring (ADMIN + TEAM_LEADER)
    addRoute(httpApi, 'GET', '/monitoring/users', getUserWorkloadFn, jwtAuthorizer);
    addRoute(httpApi, 'GET', '/monitoring/users/{userId}/sessions', getUserSessionsFn, jwtAuthorizer);

    // Admin - Users
    addRoute(httpApi, 'GET', '/admin/users', getAdminUsersFn, jwtAuthorizer);
    addRoute(httpApi, 'POST', '/admin/users', postAdminUsersFn, jwtAuthorizer);
    addRoute(httpApi, 'POST', '/admin/users/sync', postAdminUsersSyncFn, jwtAuthorizer);
    addRoute(httpApi, 'PATCH', '/admin/users/{userId}', patchAdminUsersFn, jwtAuthorizer);

    // Admin - Teams
    addRoute(httpApi, 'GET', '/admin/teams', getAdminTeamsFn, jwtAuthorizer);
    addRoute(httpApi, 'POST', '/admin/teams', postAdminTeamsFn, jwtAuthorizer);
    addRoute(httpApi, 'PATCH', '/admin/teams/{teamId}', patchAdminTeamsFn, jwtAuthorizer);
    addRoute(httpApi, 'DELETE', '/admin/teams/{teamId}', deleteAdminTeamsFn, jwtAuthorizer);
    addRoute(httpApi, 'GET', '/admin/teams/{teamId}/members', getTeamMembersFn, jwtAuthorizer);
    addRoute(httpApi, 'POST', '/admin/teams/{teamId}/members', postTeamMembersFn, jwtAuthorizer);
    addRoute(httpApi, 'DELETE', '/admin/teams/{teamId}/members/{userId}', deleteTeamMembersFn, jwtAuthorizer);
    addRoute(httpApi, 'GET', '/admin/teams/{teamId}/assignments', getTeamAssignmentsFn, jwtAuthorizer);
    addRoute(httpApi, 'POST', '/admin/teams/{teamId}/assignments', postTeamAssignmentsFn, jwtAuthorizer);
    addRoute(httpApi, 'DELETE', '/admin/teams/{teamId}/assignments/{sessionId}', deleteTeamAssignmentsFn, jwtAuthorizer);

    // Admin - IP Allowlist
    addRoute(httpApi, 'GET', '/admin/ip-allowlist', getIpAllowlistFn, jwtAuthorizer);
    addRoute(httpApi, 'POST', '/admin/ip-allowlist', postIpAllowlistFn, jwtAuthorizer);
    addRoute(httpApi, 'DELETE', '/admin/ip-allowlist/{entryId}', deleteIpAllowlistFn, jwtAuthorizer);

    // Admin - Audit Logs
    addRoute(httpApi, 'GET', '/admin/audit-logs', getAuditLogsFn, jwtAuthorizer);
    // Frontend (admin-api.ts deleteAuditLogs) calls POST /admin/audit-logs/delete
    // with filters in the request body. The handler is method-agnostic.
    addRoute(httpApi, 'POST', '/admin/audit-logs/delete', deleteAuditLogsFn, jwtAuthorizer);

    // Admin - Settings
    addRoute(httpApi, 'GET', '/admin/settings/ranking', getRankingSettingsFn, jwtAuthorizer);
    addRoute(httpApi, 'PATCH', '/admin/settings/ranking', patchRankingSettingsFn, jwtAuthorizer);
    addRoute(httpApi, 'PATCH', '/admin/settings/consensus', patchConsensusSettingsFn, jwtAuthorizer);

    // Media Upload
    addRoute(httpApi, 'POST', '/upload-url', uploadUrlFn, jwtAuthorizer);
    addRoute(httpApi, 'GET', '/media-files', getMediaFilesFn, jwtAuthorizer);
    addRoute(httpApi, 'DELETE', '/media-files/{mediaFileId}', deleteMediaFn, jwtAuthorizer);
    // On-screen text routes are registered by the nested stack (ApiStack has no room left
    // for more route resources).
    screenText.addRoutes(httpApi, jwtAuthorizer);
    // Segment deletion routes are registered by its nested stack for the same reason.
    segmentDeletion.addRoutes(httpApi, jwtAuthorizer);

    // Transcription Jobs
    addRoute(httpApi, 'POST', '/transcription-jobs', startTranscriptionFn, jwtAuthorizer);
    addRoute(httpApi, 'GET', '/transcription-jobs/{jobId}', getJobStatusFn, jwtAuthorizer);

    // Download
    addRoute(httpApi, 'GET', '/sessions/{sessionId}/download', downloadTranscriptionFn, jwtAuthorizer);

    // Transcription Deletion
    addRoute(httpApi, 'DELETE', '/sessions/{sessionId}/transcription', deleteTranscriptionFn, jwtAuthorizer);

    // Language Models
    addRoute(httpApi, 'GET', '/language-models', listLanguageModelsFn, jwtAuthorizer);
    addRoute(httpApi, 'POST', '/language-models', createLanguageModelFn, jwtAuthorizer);
    addRoute(httpApi, 'GET', '/language-models/{modelName}', getModelStatusFn, jwtAuthorizer);
    addRoute(httpApi, 'PATCH', '/language-models/{modelName}/name', patchLanguageModelNameFn, jwtAuthorizer);
    addRoute(httpApi, 'PATCH', '/language-models/{modelName}/team', patchLanguageModelTeamFn, jwtAuthorizer);
    addRoute(httpApi, 'DELETE', '/language-models/{modelName}', deleteLanguageModelFn, jwtAuthorizer);
}

/**
 * Add an HTTP API route with Lambda integration and JWT authorizer
 */
function addRoute(
  httpApi: apigatewayv2.HttpApi,
  method: string,
  path: string,
  lambdaFn: LambdaFunction,
  authorizer: apigatewayv2Authorizers.HttpJwtAuthorizer
): void {
  const httpMethod = toHttpMethod(method);
  httpApi.addRoutes({
    path,
    methods: [httpMethod],
    integration: new apigatewayv2Integrations.HttpLambdaIntegration(
      `${method}${path.replace(/[/{}-]/g, '')}Integration`,
      lambdaFn.function
    ),
    authorizer,
  });
}

/**
 * Convert HTTP method string to HttpMethod enum
 */
function toHttpMethod(method: string): apigatewayv2.HttpMethod {
  switch (method.toUpperCase()) {
    case 'GET': return apigatewayv2.HttpMethod.GET;
    case 'POST': return apigatewayv2.HttpMethod.POST;
    case 'PATCH': return apigatewayv2.HttpMethod.PATCH;
    case 'DELETE': return apigatewayv2.HttpMethod.DELETE;
    case 'PUT': return apigatewayv2.HttpMethod.PUT;
    default: return apigatewayv2.HttpMethod.GET;
  }
}
