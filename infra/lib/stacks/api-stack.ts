import * as cdk from 'aws-cdk-lib';
import * as apigatewayv2 from 'aws-cdk-lib/aws-apigatewayv2';
import * as apigatewayv2Authorizers from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as events from 'aws-cdk-lib/aws-events';
import * as eventsTargets from 'aws-cdk-lib/aws-events-targets';
import * as path from 'path';
import * as fs from 'fs';
import { Construct } from 'constructs';
import { LambdaFunction } from '../constructs/lambda-function';
import { BedrockComprehend } from '../constructs/bedrock-comprehend';
import { MalwareScan } from '../constructs/malware-scan';
import { resolveStalledThresholdDays } from '../constructs/stalled-threshold';
import { resolveScreenTextSettings } from '../constructs/screen-text-pipeline';
import { ScreenTextNestedStack } from '../constructs/screen-text-nested-stack';
import { SegmentDeletionNestedStack } from '../constructs/segment-deletion-nested-stack';
import { DraftSuggestionNestedStack, resolveDraftSuggestionsEnabled } from '../constructs/draft-suggestion-nested-stack';
import type { ApiLambdaContext, CreateLambdaOptions } from './api-stack-lambda-context';
import { createCloudFrontKeyPair, configureMediaUploadNotification } from './api-stack-custom-resources';
import { createReviewLambdas } from './api-stack-lambdas-review';
import { createAdminLambdas } from './api-stack-lambdas-admin';
import { createAdminSettingsLambdas } from './api-stack-lambdas-admin-settings';
import { createTranscriptionLambdas } from './api-stack-lambdas-transcription';
import { registerApiRoutes } from './api-stack-routes';

export interface ApiStackProps extends cdk.StackProps {
  /** DynamoDB table */
  table: dynamodb.ITable;
  /** Media S3 bucket */
  mediaBucket: s3.IBucket;
  /** Data S3 bucket */
  dataBucket: s3.IBucket;
  /** KMS key for encryption */
  kmsKey: kms.IKey;
  /** Cognito User Pool */
  userPool: cognito.IUserPool;
  /** Cognito User Pool Client */
  userPoolClient: cognito.IUserPoolClient;
  /** CloudFront distribution domain name (for signed URLs) */
  cloudFrontDomain?: string;
  /** CloudFront key pair ID for signed URLs (stored in SSM) */
  cloudFrontKeyPairId?: string;
  /** SSM parameter name for CloudFront private key */
  cloudFrontPrivateKeyParam?: string;
  /** Allowed IP CIDRs for WAF IP Set initialization */
  allowedIpCidrs?: string[];
  /** Transcribe data access IAM role ARN */
  transcribeDataAccessRoleArn?: string;
}

export class ApiStack extends cdk.Stack {
  public readonly httpApi: apigatewayv2.HttpApi;
  public readonly eventBus: events.EventBus;
  public readonly malwareScanRoleArn: string;

  constructor(scope: Construct, id: string, props: ApiStackProps) {
    super(scope, id, props);

    // JP cross-region inference profile for Claude Haiku 4.5.
    // ap-northeast-1 Anthropic models only support the INFERENCE_PROFILE
    // inference type, so the bare foundation-model ID cannot be invoked
    // on-demand. Claude 3/3.5 profiles are Legacy/EOL in this account, so
    // Haiku 4.5 is the current enabled default. MUST match backend
    // `suggestion-service.ts`. Override per-env via cdk.json `bedrockModelId`.
    // Only JP (jp.) and EU (eu.) geographic profiles are supported; the
    // backend derives the Bedrock source region from this prefix. For EU data
    // residency set `eu.anthropic.claude-sonnet-5-5`.
    const bedrockModelId = this.node.tryGetContext('bedrockModelId') as string
      || 'jp.anthropic.claude-haiku-4-5-20251001-v1:0';

    // PresignedURL expiry (seconds) for the UploadUrl Lambda.
    // Configurable via cdk.json context; falls back to 300 if unset/invalid; guarded >= 1.
    const presignedUrlExpirySecondsRaw = this.node.tryGetContext('presignedUrlExpirySeconds');
    const parsedPresignedUrlExpirySeconds = Number(presignedUrlExpirySecondsRaw);
    const presignedUrlExpirySeconds =
      Number.isInteger(parsedPresignedUrlExpirySeconds) && parsedPresignedUrlExpirySeconds >= 1
        ? parsedPresignedUrlExpirySeconds
        : 300;

    // Minimum reviewer count that triggers automatic consensus aggregation.
    // Configurable via cdk.json context; falls back to 3 if unset/invalid; guarded >= 1.
    const minReviewersForAutoConsensusRaw = this.node.tryGetContext('minReviewersForAutoConsensus');
    const parsedMinReviewers = Number(minReviewersForAutoConsensusRaw);
    const minReviewers =
      Number.isInteger(parsedMinReviewers) && parsedMinReviewers >= 1 ? parsedMinReviewers : 3;

    // Days without review activity before an IN_PROGRESS session is flagged as
    // "stalled" in the monitoring views. Configurable via cdk.json context
    // `stalledThresholdDays` (integer 1-90, default 7). Invalid values fail synth.
    const stalledThresholdDays = resolveStalledThresholdDays(
      this.node.tryGetContext('stalledThresholdDays')
    );

    // --- EventBridge Custom Event Bus ---
    this.eventBus = new events.EventBus(this, 'AppEventBus', {
      eventBusName: 'TranscriptionReviewAppBus',
    });

    // --- Bedrock + Comprehend permissions construct ---
    const bedrockComprehend = new BedrockComprehend(this, 'BedrockComprehend', {
      bedrockModelId,
      region: this.region,
      accountId: this.account,
    });

    // --- Common environment variables for Lambda functions ---
    const commonEnv: Record<string, string> = {
      DYNAMODB_TABLE_NAME: props.table.tableName,
      MEDIA_BUCKET_NAME: props.mediaBucket.bucketName,
      DATA_BUCKET_NAME: props.dataBucket.bucketName,
      EVENT_BUS_NAME: this.eventBus.eventBusName,
      COGNITO_USER_POOL_ID: props.userPool.userPoolId,
    };

    // --- On-screen text (slide OCR) pipeline ---
    // Settings from cdk.json context; the same values are passed to every Lambda that
    // applies them (pipeline tasks, suggestion generation, glossary APIs, ...).
    const screenTextSettings = resolveScreenTextSettings(this.node);
    const screenTextEnv: Record<string, string> = { ...commonEnv, ...screenTextSettings.env };
    const ffmpegLayerPath = path.join(__dirname, '..', '..', 'assets', 'ffmpeg-layer');
    if (process.env.SKIP_BUNDLING !== 'true' && !fs.existsSync(path.join(ffmpegLayerPath, 'bin', 'ffmpeg'))) {
      throw new Error(
        `ffmpeg layer not found at ${ffmpegLayerPath}/bin/ffmpeg. ` +
          'Run infra/scripts/fetch-ffmpeg-layer.sh before synth/deploy.'
      );
    }
    // The pipeline and the feature's API Lambdas live in a NESTED stack: this stack is
    // already close to CloudFormation's 500 resource limit.
    const screenText = new ScreenTextNestedStack(this, 'ScreenTextStack', {
      table: props.table,
      mediaBucket: props.mediaBucket,
      dataBucket: props.dataBucket,
      kmsKey: props.kmsKey,
      eventBus: this.eventBus,
      bedrockComprehend,
      bedrockModelId,
      commonEnv,
      settings: screenTextSettings,
      ffmpegLayerPath,
    });

    // Segment deletion (restore, filler detection) also lives in a nested stack for the same reason.
    const segmentDeletion = new SegmentDeletionNestedStack(this, 'SegmentDeletionStack', {
      table: props.table,
      kmsKey: props.kmsKey,
      bedrockComprehend,
      bedrockModelId,
      commonEnv,
    });

    // AI draft generation (queue, DLQ, Lambda) also lives in a nested stack. The switch comes from
    // cdk.json context `draftSuggestionsEnabled` (default true); set false to stop generation.
    const draftSuggestionsEnabled = resolveDraftSuggestionsEnabled(
      this.node.tryGetContext('draftSuggestionsEnabled')
    );
    const draftSuggestions = new DraftSuggestionNestedStack(this, 'DraftSuggestionStack', {
      table: props.table,
      kmsKey: props.kmsKey,
      bedrockComprehend,
      bedrockModelId,
      commonEnv: screenTextEnv,
      enabled: draftSuggestionsEnabled,
    });

    // --- WAF IP Set for dynamic IP allowlist management ---
    const envName = this.node.tryGetContext('env') as string || 'dev';
    const wafIpSet = new cdk.aws_wafv2.CfnIPSet(this, 'DynamicIpSet', {
      name: `TranscriptionReview-${envName}-DynamicIPAllowlist`,
      scope: 'REGIONAL',
      ipAddressVersion: 'IPV4',
      addresses: props.allowedIpCidrs ?? [],
      description: 'Dynamic IP allowlist managed by admin Lambda - max 1000 entries',
    });

    // Environment variables for IP allowlist Lambda functions
    const wafEnv: Record<string, string> = {
      WAF_IP_SET_ID: wafIpSet.attrId,
      WAF_IP_SET_NAME: wafIpSet.name!,
      WAF_SCOPE: 'REGIONAL',
    };

    // Environment variables for media URL Lambda (CloudFront signed URLs)
    // If cloudFrontKeyPairId is not provided, auto-generate a key pair via Custom Resource
    let cfKeyPairId: string;
    let cfPrivateKeyParam: string;
    const cfDomain = props.cloudFrontDomain ?? '';

    if (props.cloudFrontKeyPairId && props.cloudFrontPrivateKeyParam) {
      // Use externally managed key pair
      cfKeyPairId = props.cloudFrontKeyPairId;
      cfPrivateKeyParam = props.cloudFrontPrivateKeyParam;
    } else {
      // Auto-generate CloudFront key pair via Custom Resource
      const keyPair = createCloudFrontKeyPair(this, props.kmsKey);
      cfKeyPairId = keyPair.keyPairId;
      cfPrivateKeyParam = keyPair.privateKeyParam;
    }

    const mediaUrlEnv: Record<string, string> = {
      ...(cfDomain ? { CLOUDFRONT_DOMAIN: cfDomain } : {}),
      ...(cfKeyPairId ? { CLOUDFRONT_KEY_PAIR_ID: cfKeyPairId } : {}),
      ...(cfPrivateKeyParam ? { CLOUDFRONT_PRIVATE_KEY_PARAM: cfPrivateKeyParam } : {}),
    };

    // Environment variables for language model / transcription Lambdas
    // If transcribeDataAccessRoleArn is not provided, create one automatically
    let transcribeRoleArn: string;
    if (props.transcribeDataAccessRoleArn) {
      transcribeRoleArn = props.transcribeDataAccessRoleArn;
    } else {
      const transcribeDataAccessRole = new iam.Role(this, 'TranscribeDataAccessRole', {
        description: 'Allows Amazon Transcribe to access training data in S3',
        assumedBy: new iam.ServicePrincipal('transcribe.amazonaws.com'),
      });
      transcribeDataAccessRole.addToPolicy(
        new iam.PolicyStatement({
          effect: iam.Effect.ALLOW,
          actions: ['s3:GetObject', 's3:ListBucket'],
          resources: [
            props.dataBucket.bucketArn,
            `${props.dataBucket.bucketArn}/training-data/*`,
          ],
        })
      );
      transcribeDataAccessRole.addToPolicy(
        new iam.PolicyStatement({
          effect: iam.Effect.ALLOW,
          actions: ['kms:Decrypt', 'kms:GenerateDataKey*'],
          resources: [props.kmsKey.keyArn],
        })
      );
      transcribeRoleArn = transcribeDataAccessRole.roleArn;
    }
    const transcribeEnv: Record<string, string> = {
      TRANSCRIBE_DATA_ACCESS_ROLE_ARN: transcribeRoleArn,
    };

    // --- Lambda code path (TypeScript source — bundled by esbuild via NodejsFunction) ---
    const handlersDir = '../backend/src/handlers';

    // --- API Lambda Functions (defined per responsibility in api-stack-lambdas-*.ts) ---
    const lambdaCtx: ApiLambdaContext = {
      stack: this,
      props,
      eventBus: this.eventBus,
      handlersDir,
      commonEnv,
      createLambda: (name, options) => this.createLambda(name, options),
      grantCommonPermissions: (fn) => this.grantCommonPermissions(fn, props),
    };

    const reviewLambdas = createReviewLambdas(lambdaCtx, {
      screenTextEnv,
      bedrockModelId,
      bedrockComprehend,
      mediaUrlEnv,
      cfPrivateKeyParam,
      stalledThresholdDays,
    });
    const adminLambdas = createAdminLambdas(lambdaCtx, { wafEnv, wafIpSet });

    // --- Transcription Workflow Lambda Functions ---
    const transcriptionLambdas = createTranscriptionLambdas(lambdaCtx, {
      presignedUrlExpirySeconds,
      transcribeEnv,
      bedrockModelId,
      bedrockComprehend,
      screenTextEnv,
      draftQueue: draftSuggestions.queue,
      draftSuggestionsEnabled,
    });
    const { processUploadFn, processJobCompleteFn } = transcriptionLambdas;

    // --- DLQ for process-upload Lambda ---
    const processUploadDlq = new sqs.Queue(this, 'ProcessUploadDLQ', {
      queueName: 'transcription-review-process-upload-dlq',
      retentionPeriod: cdk.Duration.days(14),
      encryption: sqs.QueueEncryption.KMS,
      encryptionMasterKey: props.kmsKey,
    });

    // Configure DLQ on process-upload Lambda
    const cfnProcessUploadFn = processUploadFn.function.node.defaultChild as cdk.aws_lambda.CfnFunction;
    cfnProcessUploadFn.addPropertyOverride('DeadLetterConfig', {
      TargetArn: processUploadDlq.queueArn,
    });
    processUploadFn.role.addToPolicy(
      new cdk.aws_iam.PolicyStatement({
        effect: cdk.aws_iam.Effect.ALLOW,
        actions: ['sqs:SendMessage'],
        resources: [processUploadDlq.queueArn],
      })
    );

    // --- S3 Event Notification: ObjectCreated → process-upload Lambda ---
    configureMediaUploadNotification(this, { mediaBucket: props.mediaBucket, processUploadFn });

    // --- EventBridge Rule: Transcribe job completion (default bus) ---
    new events.Rule(this, 'TranscribeJobCompletedRule', {
      ruleName: 'TranscribeJobCompleted-ProcessJobComplete',
      description: 'Triggers process-job-complete when Transcribe job status changes to COMPLETED or FAILED',
      eventPattern: {
        source: ['aws.transcribe'],
        detailType: ['Transcribe Job State Change'],
        detail: {
          TranscriptionJobStatus: ['COMPLETED', 'FAILED'],
        },
      },
      targets: [new eventsTargets.LambdaFunction(processJobCompleteFn.function)],
    });

    // --- Async Processing Lambda Functions ---

    // Consensus aggregation Lambda (triggered by EventBridge)
    const consensusLambda = this.createLambda('ConsensusAggregation', {
      entry: handlersDir,
      description: 'EventBridge: CorrectionConfirmed → Consensus aggregation',
      environment: {
        ...commonEnv,
        MIN_REVIEWERS_FOR_AUTO_CONSENSUS: String(minReviewers),
      },
      timeoutSeconds: 60,
    });
    this.grantCommonPermissions(consensusLambda, props);
    consensusLambda.grantEventBridgePutEvents(this.eventBus.eventBusArn);

    // Score update Lambda (triggered by EventBridge)
    const scoreLambda = this.createLambda('ScoreUpdate', {
      entry: handlersDir,
      description: 'EventBridge: ConsensusResultConfirmed → Score update',
      environment: commonEnv,
      timeoutSeconds: 60,
    });
    this.grantCommonPermissions(scoreLambda, props);

    // --- EventBridge Rules ---

    // CorrectionConfirmed → Consensus aggregation Lambda
    new events.Rule(this, 'CorrectionConfirmedRule', {
      ruleName: 'CorrectionConfirmed-ConsensusAggregation',
      description: 'Triggers consensus aggregation when all reviewers confirm corrections',
      eventBus: this.eventBus,
      eventPattern: {
        source: ['transcription-review-app'],
        detailType: ['CorrectionConfirmed'],
      },
      targets: [new eventsTargets.LambdaFunction(consensusLambda.function)],
    });

    // ConsensusResultConfirmed → Score update Lambda
    new events.Rule(this, 'ConsensusResultConfirmedRule', {
      ruleName: 'ConsensusResultConfirmed-ScoreUpdate',
      description: 'Triggers score update when consensus result is confirmed',
      eventBus: this.eventBus,
      eventPattern: {
        source: ['transcription-review-app'],
        detailType: ['ConsensusResultConfirmed'],
      },
      targets: [new eventsTargets.LambdaFunction(scoreLambda.function)],
    });

    // --- Malware Scan Construct ---
    const malwareScan = new MalwareScan(this, 'MalwareScan', {
      mediaBucket: props.mediaBucket,
      kmsKey: props.kmsKey,
      tableArn: props.table.tableArn,
      tableName: props.table.tableName,
      eventBusName: this.eventBus.eventBusName,
      eventBusArn: this.eventBus.eventBusArn,
    });
    this.malwareScanRoleArn = malwareScan.scanRole.roleArn;

    // S3 ObjectCreated EventBridge rule → Malware Scan Lambda
    // Note: S3 events go to the default event bus when S3 Event Notifications to EventBridge is enabled
    new events.Rule(this, 'S3ObjectCreatedMalwareScanRule', {
      ruleName: 'S3ObjectCreated-MalwareScan',
      description: 'Triggers malware scan when a new object is created in the media bucket',
      eventBus: this.eventBus,
      eventPattern: {
        source: ['transcription-review-app'],
        detailType: ['S3ObjectCreated'],
      },
      targets: [new eventsTargets.LambdaFunction(malwareScan.scanFunction)],
    });

    // --- Admin Settings Lambda Functions ---
    const adminSettingsLambdas = createAdminSettingsLambdas(lambdaCtx);

    // --- API Gateway HTTP API with JWT Authorizer ---
    this.httpApi = new apigatewayv2.HttpApi(this, 'HttpApi', {
      apiName: 'TranscriptionReviewApi',
      description: 'Transcription Review App HTTP API',
      corsPreflight: {
        allowHeaders: ['Content-Type', 'Authorization'],
        allowMethods: [
          apigatewayv2.CorsHttpMethod.GET,
          apigatewayv2.CorsHttpMethod.POST,
          apigatewayv2.CorsHttpMethod.PUT,
          apigatewayv2.CorsHttpMethod.PATCH,
          apigatewayv2.CorsHttpMethod.DELETE,
          apigatewayv2.CorsHttpMethod.OPTIONS,
        ],
        allowOrigins: ['*'],
        maxAge: cdk.Duration.hours(1),
      },
    });

    // JWT Authorizer (Cognito User Pool)
    const jwtAuthorizer = new apigatewayv2Authorizers.HttpJwtAuthorizer(
      'CognitoAuthorizer',
      `https://cognito-idp.${this.region}.amazonaws.com/${props.userPool.userPoolId}`,
      {
        jwtAudience: [props.userPoolClient.userPoolClientId],
        identitySource: ['$request.header.Authorization'],
      }
    );

    // --- Route Definitions ---
    registerApiRoutes(
      this.httpApi,
      jwtAuthorizer,
      { ...reviewLambdas, ...adminLambdas, ...transcriptionLambdas, ...adminSettingsLambdas },
      { screenText, segmentDeletion }
    );

    // --- CloudFormation Outputs ---
    new cdk.CfnOutput(this, 'HttpApiUrl', {
      value: this.httpApi.apiEndpoint,
      exportName: `${id}-HttpApiUrl`,
    });

    new cdk.CfnOutput(this, 'HttpApiId', {
      value: this.httpApi.httpApiId,
      exportName: `${id}-HttpApiId`,
    });

    new cdk.CfnOutput(this, 'EventBusName', {
      value: this.eventBus.eventBusName,
      exportName: `${id}-EventBusName`,
    });

    new cdk.CfnOutput(this, 'EventBusArn', {
      value: this.eventBus.eventBusArn,
      exportName: `${id}-EventBusArn`,
    });
  }

  /**
   * Create a Lambda function using the shared construct
   */
  private createLambda(name: string, options: CreateLambdaOptions): LambdaFunction {
    const kebabName = this.toPascalToKebab(name);
    const fileName = options.fileName ?? kebabName;
    return new LambdaFunction(this, `${name}Lambda`, {
      functionName: `transcription-review-${kebabName}`,
      entry: `${options.entry}/${fileName}.ts`,
      handler: options.exportedHandler ?? 'handler',
      description: options.description,
      environment: options.environment,
      timeoutSeconds: options.timeoutSeconds,
    });
  }

  /**
   * Grant common permissions (DynamoDB read/write + KMS) to a Lambda function
   */
  private grantCommonPermissions(fn: LambdaFunction, props: ApiStackProps): void {
    fn.grantDynamoDbReadWrite(props.table.tableArn);
    fn.grantKmsAccess(props.kmsKey.keyArn);
  }

  /**
   * Convert PascalCase to kebab-case
   */
  private toPascalToKebab(str: string): string {
    return str.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
  }
}
