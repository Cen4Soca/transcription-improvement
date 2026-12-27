import * as cdk from 'aws-cdk-lib';
import type { BedrockComprehend } from '../constructs/bedrock-comprehend';
import type { LambdaFunction } from '../constructs/lambda-function';
import type { ApiLambdaContext } from './api-stack-lambda-context';

/** Review-facing Lambdas: sessions, segments, corrections, suggestions, media URL, consensus, ranking, profile. */
export interface ReviewLambdas {
  getSessionsFn: LambdaFunction;
  getSessionDetailFn: LambdaFunction;
  patchSessionStatusFn: LambdaFunction;
  patchSessionNameFn: LambdaFunction;
  getAssignedSessionsFn: LambdaFunction;
  patchSessionAssignmentFn: LambdaFunction;
  getSessionMonitoringFn: LambdaFunction;
  getSessionProgressFn: LambdaFunction;
  getUserWorkloadFn: LambdaFunction;
  getUserSessionsFn: LambdaFunction;
  postSessionJoinFn: LambdaFunction;
  getJoinableSessionsFn: LambdaFunction;
  postSessionSelfAssignFn: LambdaFunction;
  postSpeakerLabelFn: LambdaFunction;
  deleteSpeakerLabelFn: LambdaFunction;
  postSessionAggregateFn: LambdaFunction;
  postSessionReopenFn: LambdaFunction;
  getSegmentsFn: LambdaFunction;
  postCorrectionsFn: LambdaFunction;
  getCorrectionsFn: LambdaFunction;
  getSuggestionsFn: LambdaFunction;
  getSessionNameSuggestionFn: LambdaFunction;
  getMediaUrlFn: LambdaFunction;
  getConsensusFn: LambdaFunction;
  postConsensusResolveFn: LambdaFunction;
  getRankingFn: LambdaFunction;
  getMeFn: LambdaFunction;
  getMyTeamsFn: LambdaFunction;
  patchMeFn: LambdaFunction;
}

export interface ReviewOptions {
  screenTextEnv: Record<string, string>;
  bedrockModelId: string;
  bedrockComprehend: BedrockComprehend;
  mediaUrlEnv: Record<string, string>;
  cfPrivateKeyParam: string;
  stalledThresholdDays: number;
}

export function createReviewLambdas(ctx: ApiLambdaContext, options: ReviewOptions): ReviewLambdas {
  const { stack, props, eventBus, handlersDir, commonEnv, createLambda, grantCommonPermissions } = ctx;
  const { screenTextEnv, bedrockModelId, bedrockComprehend, mediaUrlEnv, cfPrivateKeyParam, stalledThresholdDays } = options;

    // Sessions
    const getSessionsFn = createLambda('GetSessions', {
      entry: handlersDir,
      description: 'GET /sessions - ReviewSession list',
      environment: commonEnv,
    });
    grantCommonPermissions(getSessionsFn);

    const getSessionDetailFn = createLambda('GetSessionDetail', {
      entry: handlersDir,
      description: 'GET /sessions/{sessionId} - ReviewSession detail',
      environment: commonEnv,
    });
    grantCommonPermissions(getSessionDetailFn);

    const patchSessionStatusFn = createLambda('PatchSessionStatus', {
      entry: handlersDir,
      description: 'PATCH /sessions/{sessionId}/status - Update session status',
      environment: commonEnv,
    });
    grantCommonPermissions(patchSessionStatusFn);

    const patchSessionNameFn = createLambda('PatchSessionName', {
      entry: handlersDir,
      description: 'PATCH /sessions/{sessionId}/name - Rename session',
      environment: commonEnv,
    });
    grantCommonPermissions(patchSessionNameFn);

    // Session assignment
    const getAssignedSessionsFn = createLambda('GetAssignedSessions', {
      entry: handlersDir,
      description: 'GET /sessions/assigned - Sessions assigned to the caller',
      environment: commonEnv,
    });
    grantCommonPermissions(getAssignedSessionsFn);

    const patchSessionAssignmentFn = createLambda('PatchSessionAssignment', {
      entry: handlersDir,
      description: 'PATCH /sessions/{sessionId}/assignment - (Re)assign a session',
      environment: commonEnv,
    });
    grantCommonPermissions(patchSessionAssignmentFn);

    // Session assignment / progress monitoring (ADMIN + TEAM_LEADER).
    // Only these Lambdas receive STALLED_THRESHOLD_DAYS (cdk.json `stalledThresholdDays`).
    const monitoringEnv: Record<string, string> = {
      ...commonEnv,
      STALLED_THRESHOLD_DAYS: String(stalledThresholdDays),
    };

    const getSessionMonitoringFn = createLambda('GetSessionMonitoring', {
      entry: handlersDir,
      description: 'GET /sessions/monitoring - Assignment/status overview for ADMIN and TEAM_LEADER',
      environment: monitoringEnv,
      timeoutSeconds: 30,
    });
    grantCommonPermissions(getSessionMonitoringFn);

    const getSessionProgressFn = createLambda('GetSessionProgress', {
      entry: handlersDir,
      description: 'GET /sessions/{sessionId}/progress - Per-reviewer progress',
      environment: monitoringEnv,
      timeoutSeconds: 30,
    });
    grantCommonPermissions(getSessionProgressFn);

    const getUserWorkloadFn = createLambda('GetUserWorkload', {
      entry: handlersDir,
      description: 'GET /monitoring/users - Per-user assigned/in-progress/stalled counts',
      environment: monitoringEnv,
      timeoutSeconds: 30,
    });
    grantCommonPermissions(getUserWorkloadFn);

    const getUserSessionsFn = createLambda('GetUserSessions', {
      entry: handlersDir,
      description: 'GET /monitoring/users/{userId}/sessions - A user\'s sessions with progress',
      environment: monitoringEnv,
      timeoutSeconds: 30,
    });
    grantCommonPermissions(getUserSessionsFn);

    const postSessionJoinFn = createLambda('PostSessionJoin', {
      entry: handlersDir,
      description: 'POST /sessions/{sessionId}/join - Reviewer joins a shared session',
      environment: commonEnv,
    });
    grantCommonPermissions(postSessionJoinFn);

    const getJoinableSessionsFn = createLambda('GetJoinableSessions', {
      entry: handlersDir,
      description: 'GET /sessions/joinable - PENDING sessions a reviewer can self-assign to',
      environment: commonEnv,
    });
    grantCommonPermissions(getJoinableSessionsFn);

    const postSessionSelfAssignFn = createLambda('PostSessionSelfAssign', {
      entry: handlersDir,
      description: 'POST /sessions/{sessionId}/self-assign - Reviewer self-assigns to a team session',
      environment: commonEnv,
    });
    grantCommonPermissions(postSessionSelfAssignFn);

    // Speaker labels (session master list)
    const postSpeakerLabelFn = createLambda('PostSpeakerLabel', {
      entry: handlersDir,
      description: 'POST /sessions/{sessionId}/speaker-labels - Add speaker label',
      environment: commonEnv,
    });
    grantCommonPermissions(postSpeakerLabelFn);

    const deleteSpeakerLabelFn = createLambda('DeleteSpeakerLabel', {
      entry: handlersDir,
      description:
        'DELETE /sessions/{sessionId}/speaker-labels/{label} - Delete speaker label',
      environment: commonEnv,
    });
    grantCommonPermissions(deleteSpeakerLabelFn);

    const postSessionAggregateFn = createLambda('PostSessionAggregate', {
      entry: handlersDir,
      description:
        'POST /sessions/{sessionId}/aggregate - ADMIN/TEAM_LEADER manual aggregation',
      environment: commonEnv,
    });
    grantCommonPermissions(postSessionAggregateFn);

    const postSessionReopenFn = createLambda('PostSessionReopen', {
      entry: handlersDir,
      description:
        'POST /sessions/{sessionId}/reopen - ADMIN/TEAM_LEADER reopen COMPLETED → IN_PROGRESS',
      environment: commonEnv,
    });
    grantCommonPermissions(postSessionReopenFn);

    // Segments
    const getSegmentsFn = createLambda('GetSegments', {
      entry: handlersDir,
      description: 'GET /sessions/{sessionId}/segments - Segment list',
      environment: commonEnv,
    });
    grantCommonPermissions(getSegmentsFn);

    // Corrections
    const postCorrectionsFn = createLambda('PostCorrections', {
      entry: handlersDir,
      description: 'POST /sessions/{sessionId}/corrections - Create correction',
      environment: commonEnv,
    });
    grantCommonPermissions(postCorrectionsFn);
    postCorrectionsFn.grantEventBridgePutEvents(eventBus.eventBusArn);

    const getCorrectionsFn = createLambda('GetCorrections', {
      entry: handlersDir,
      description: 'GET /sessions/{sessionId}/corrections - List corrections',
      environment: commonEnv,
    });
    grantCommonPermissions(getCorrectionsFn);

    // Suggestions (Bedrock + Comprehend)
    const getSuggestionsFn = createLambda('GetSuggestions', {
      entry: handlersDir,
      description: 'GET /sessions/{sessionId}/suggestions - Get suggestion candidates',
      environment: {
        // Includes the screen-text / glossary limits used to build the prompt context.
        ...screenTextEnv,
        BEDROCK_MODEL_ID: bedrockModelId,
      },
      timeoutSeconds: 60,
    });
    grantCommonPermissions(getSuggestionsFn);
    bedrockComprehend.grantInvoke(getSuggestionsFn.role);

    const getSessionNameSuggestionFn = createLambda('GetSessionNameSuggestion', {
      entry: handlersDir,
      description: 'GET /sessions/{sessionId}/name-suggestion - Suggest session name',
      environment: {
        ...commonEnv,
        BEDROCK_MODEL_ID: bedrockModelId,
      },
      timeoutSeconds: 60,
    });
    grantCommonPermissions(getSessionNameSuggestionFn);
    bedrockComprehend.grantInvoke(getSessionNameSuggestionFn.role);

    // Media URL
    const getMediaUrlFn = createLambda('GetMediaUrl', {
      entry: handlersDir,
      description: 'GET /sessions/{sessionId}/media-url - Get CloudFront signed URL',
      environment: { ...commonEnv, ...mediaUrlEnv },
    });
    getMediaUrlFn.grantDynamoDbRead(props.table.tableArn);
    getMediaUrlFn.grantS3Read(props.mediaBucket.bucketArn);
    getMediaUrlFn.grantKmsAccess(props.kmsKey.keyArn);
    // Grant SSM read for CloudFront private key
    if (cfPrivateKeyParam) {
      getMediaUrlFn.role.addToPolicy(
        new cdk.aws_iam.PolicyStatement({
          effect: cdk.aws_iam.Effect.ALLOW,
          actions: ['ssm:GetParameter'],
          resources: [`arn:aws:ssm:${stack.region}:${stack.account}:parameter${cfPrivateKeyParam}`],
        })
      );
    }

    // Consensus
    const getConsensusFn = createLambda('GetConsensus', {
      entry: handlersDir,
      description: 'GET /consensus/{sessionId}/segments - Consensus status',
      environment: commonEnv,
    });
    grantCommonPermissions(getConsensusFn);

    const postConsensusResolveFn = createLambda('PostConsensusResolve', {
      entry: handlersDir,
      description: 'POST /consensus/{sessionId}/resolve - Manual conflict resolution',
      environment: commonEnv,
    });
    grantCommonPermissions(postConsensusResolveFn);
    postConsensusResolveFn.grantEventBridgePutEvents(eventBus.eventBusArn);

    // Ranking
    const getRankingFn = createLambda('GetRanking', {
      entry: handlersDir,
      description: 'GET /ranking - Contributor ranking',
      environment: commonEnv,
    });
    getRankingFn.grantDynamoDbRead(props.table.tableArn);
    getRankingFn.grantKmsAccess(props.kmsKey.keyArn);

    // Me (current user profile)
    const getMeFn = createLambda('GetMe', {
      entry: handlersDir,
      description: 'GET /me - Current user profile',
      environment: commonEnv,
    });
    getMeFn.grantDynamoDbRead(props.table.tableArn);
    getMeFn.grantKmsAccess(props.kmsKey.keyArn);

    // Me teams (teams available to the caller for the language-model create form)
    const getMyTeamsFn = createLambda('GetMyTeams', {
      entry: handlersDir,
      description: 'GET /me/teams - Teams available to the caller (ADMIN all / others own)',
      environment: commonEnv,
    });
    getMyTeamsFn.grantDynamoDbRead(props.table.tableArn);
    getMyTeamsFn.grantKmsAccess(props.kmsKey.keyArn);

    // Me (update own profile: displayName/email)
    const patchMeFn = createLambda('PatchMe', {
      entry: handlersDir,
      description: 'PATCH /me - Update current user profile (displayName/email)',
      environment: commonEnv,
      fileName: 'update-me',
    });
    grantCommonPermissions(patchMeFn);
    patchMeFn.role.addToPolicy(
      new cdk.aws_iam.PolicyStatement({
        effect: cdk.aws_iam.Effect.ALLOW,
        actions: ['cognito-idp:AdminUpdateUserAttributes'],
        resources: [props.userPool.userPoolArn],
      })
    );

  return {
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
  };
}
