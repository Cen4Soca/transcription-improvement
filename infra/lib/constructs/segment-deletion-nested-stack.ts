import * as cdk from 'aws-cdk-lib';
import * as apigatewayv2 from 'aws-cdk-lib/aws-apigatewayv2';
import * as apigatewayv2Integrations from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import { Construct } from 'constructs';
import { LambdaFunction } from './lambda-function';
import type { BedrockComprehend } from './bedrock-comprehend';

/**
 * Lambda timeout of the filler detection endpoint. API Gateway cuts an HTTP API request at
 * 30 s, so the function must finish before that; the service stops starting new Bedrock
 * calls after 24 s and aborts running ones after 27 s (see filler-detection-service.ts).
 */
export const FILLER_DETECTION_TIMEOUT_SECONDS = 29;

export interface SegmentDeletionNestedStackProps extends cdk.NestedStackProps {
  table: dynamodb.ITable;
  kmsKey: kms.IKey;
  bedrockComprehend: BedrockComprehend;
  bedrockModelId: string;
  /** Environment shared by all application Lambdas. */
  commonEnv: Record<string, string>;
}

/**
 * API Lambdas and routes of the segment deletion feature (restore a confirmed deletion,
 * detect filler segments).
 *
 * It is a NESTED stack because ApiStack is already at the 500 resource limit of a single
 * CloudFormation stack (see ScreenTextNestedStack). The routes are created HERE (see
 * {@link addRoutes}) for the same reason: each route is three resources.
 */
export class SegmentDeletionNestedStack extends cdk.NestedStack {
  /** POST /sessions/{sessionId}/segments/{segmentId}/restore */
  public readonly postSegmentRestoreFn: LambdaFunction;
  /** POST /sessions/{sessionId}/segments/{segmentId}/split */
  public readonly postSegmentSplitFn: LambdaFunction;
  /** POST /sessions/{sessionId}/segments/{segmentId}/unsplit */
  public readonly postSegmentUnsplitFn: LambdaFunction;
  /** POST /sessions/{sessionId}/filler-detection */
  public readonly postFillerDetectionFn: LambdaFunction;

  constructor(scope: Construct, id: string, props: SegmentDeletionNestedStackProps) {
    super(scope, id, props);

    const handler = (file: string) => `../backend/src/handlers/${file}.ts`;

    // Restore a segment whose deletion was confirmed by consensus (TEAM_LEADER and above).
    this.postSegmentRestoreFn = new LambdaFunction(this, 'PostSegmentRestoreLambda', {
      functionName: 'transcription-review-post-segment-restore',
      entry: handler('post-segment-restore'),
      description: 'POST /sessions/{sessionId}/segments/{segmentId}/restore - Restore a deleted segment',
      environment: props.commonEnv,
    });
    this.postSegmentRestoreFn.grantDynamoDbReadWrite(props.table.tableArn);
    this.postSegmentRestoreFn.grantKmsAccess(props.kmsKey.keyArn);

    // Split a segment into two when several speakers are mixed in it (any reviewer with access).
    this.postSegmentSplitFn = new LambdaFunction(this, 'PostSegmentSplitLambda', {
      functionName: 'transcription-review-post-segment-split',
      entry: handler('post-segment-split'),
      description: 'POST /sessions/{sessionId}/segments/{segmentId}/split - Split a segment',
      environment: props.commonEnv,
    });
    this.postSegmentSplitFn.grantDynamoDbReadWrite(props.table.tableArn);
    this.postSegmentSplitFn.grantKmsAccess(props.kmsKey.keyArn);

    // Undo a split (any reviewer with access, while neither half has been changed).
    this.postSegmentUnsplitFn = new LambdaFunction(this, 'PostSegmentUnsplitLambda', {
      functionName: 'transcription-review-post-segment-unsplit',
      entry: handler('post-segment-unsplit'),
      description: 'POST /sessions/{sessionId}/segments/{segmentId}/unsplit - Undo a segment split',
      environment: props.commonEnv,
    });
    this.postSegmentUnsplitFn.grantDynamoDbReadWrite(props.table.tableArn);
    this.postSegmentUnsplitFn.grantKmsAccess(props.kmsKey.keyArn);

    // Detect filler-only segments with Bedrock (any reviewer with access to the session).
    this.postFillerDetectionFn = new LambdaFunction(this, 'PostFillerDetectionLambda', {
      functionName: 'transcription-review-post-filler-detection',
      entry: handler('post-filler-detection'),
      description: 'POST /sessions/{sessionId}/filler-detection - Detect filler segments (Bedrock)',
      environment: {
        ...props.commonEnv,
        BEDROCK_MODEL_ID: props.bedrockModelId,
      },
      timeoutSeconds: FILLER_DETECTION_TIMEOUT_SECONDS,
    });
    this.postFillerDetectionFn.grantDynamoDbReadWrite(props.table.tableArn);
    this.postFillerDetectionFn.grantKmsAccess(props.kmsKey.keyArn);
    props.bedrockComprehend.grantInvoke(this.postFillerDetectionFn.role);
  }

  /**
   * Register the feature's routes on the shared HTTP API. The route, integration and Lambda
   * permission resources are created in THIS nested stack and reference the parent's API.
   */
  public addRoutes(
    httpApi: apigatewayv2.IHttpApi,
    authorizer: apigatewayv2.IHttpRouteAuthorizer
  ): void {
    const routes: Array<{
      id: string;
      method: apigatewayv2.HttpMethod;
      path: string;
      fn: LambdaFunction;
    }> = [
      {
        id: 'PostSegmentRestore',
        method: apigatewayv2.HttpMethod.POST,
        path: '/sessions/{sessionId}/segments/{segmentId}/restore',
        fn: this.postSegmentRestoreFn,
      },
      {
        id: 'PostSegmentSplit',
        method: apigatewayv2.HttpMethod.POST,
        path: '/sessions/{sessionId}/segments/{segmentId}/split',
        fn: this.postSegmentSplitFn,
      },
      {
        id: 'PostSegmentUnsplit',
        method: apigatewayv2.HttpMethod.POST,
        path: '/sessions/{sessionId}/segments/{segmentId}/unsplit',
        fn: this.postSegmentUnsplitFn,
      },
      {
        id: 'PostFillerDetection',
        method: apigatewayv2.HttpMethod.POST,
        path: '/sessions/{sessionId}/filler-detection',
        fn: this.postFillerDetectionFn,
      },
    ];

    for (const route of routes) {
      new apigatewayv2.HttpRoute(this, `${route.id}Route`, {
        httpApi,
        routeKey: apigatewayv2.HttpRouteKey.with(route.path, route.method),
        integration: new apigatewayv2Integrations.HttpLambdaIntegration(
          `${route.id}Integration`,
          route.fn.function
        ),
        authorizer,
      });
    }
  }
}
