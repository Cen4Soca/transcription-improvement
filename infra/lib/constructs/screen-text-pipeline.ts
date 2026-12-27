import * as cdk from 'aws-cdk-lib';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as sfn from 'aws-cdk-lib/aws-stepfunctions';
import * as tasks from 'aws-cdk-lib/aws-stepfunctions-tasks';
import * as events from 'aws-cdk-lib/aws-events';
import * as eventsTargets from 'aws-cdk-lib/aws-events-targets';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import { Construct, type IConstruct } from 'constructs';
import { LambdaFunction } from './lambda-function';
import type { BedrockComprehend } from './bedrock-comprehend';

/**
 * cdk.json context key -> Lambda environment variable.
 * The backend validates every value and falls back to its default when a value is
 * unset or out of range (backend/src/utils/screen-text-config.ts), so only the keys
 * that are actually set are passed on.
 */
const SETTING_ENV_VARS: ReadonlyArray<readonly [contextKey: string, envVar: string]> = [
  ['screenTextSceneThreshold', 'SCREEN_TEXT_SCENE_THRESHOLD'],
  ['screenTextMinGapSeconds', 'SCREEN_TEXT_MIN_GAP_SECONDS'],
  ['screenTextSafetyIntervalSeconds', 'SCREEN_TEXT_SAFETY_INTERVAL_SECONDS'],
  ['screenTextMaxFrames', 'SCREEN_TEXT_MAX_FRAMES'],
  ['screenTextMaxLines', 'SCREEN_TEXT_MAX_LINES'],
  ['screenTextMinConfidence', 'SCREEN_TEXT_MIN_CONFIDENCE'],
  ['screenTextMinChars', 'SCREEN_TEXT_MIN_CHARS'],
  ['screenTextMergeGapSeconds', 'SCREEN_TEXT_MERGE_GAP_SECONDS'],
  ['screenTextChromeWindowSeconds', 'SCREEN_TEXT_CHROME_WINDOW_SECONDS'],
  ['screenTextChromeCoverage', 'SCREEN_TEXT_CHROME_COVERAGE'],
  ['screenTextChromeMinWindows', 'SCREEN_TEXT_CHROME_MIN_WINDOWS'],
  ['screenTextChromeMinActiveWindows', 'SCREEN_TEXT_CHROME_MIN_ACTIVE_WINDOWS'],
  ['screenTextNameTileMaxAreaRatio', 'SCREEN_TEXT_NAME_TILE_MAX_AREA_RATIO'],
  ['screenTextOcrConcurrency', 'SCREEN_TEXT_OCR_CONCURRENCY'],
  ['screenTextMaxVideoSeconds', 'SCREEN_TEXT_MAX_VIDEO_SECONDS'],
  ['screenTextPipelineTimeoutSeconds', 'SCREEN_TEXT_PIPELINE_TIMEOUT_SECONDS'],
  ['glossaryMaxTermsPerTeam', 'GLOSSARY_MAX_TERMS_PER_TEAM'],
  ['glossaryCsvMaxBytes', 'GLOSSARY_CSV_MAX_BYTES'],
  ['glossaryCsvMaxRows', 'GLOSSARY_CSV_MAX_ROWS'],
  ['suggestionScreenContextMaxChars', 'SUGGESTION_SCREEN_CONTEXT_MAX_CHARS'],
  ['suggestionGlossaryMaxTerms', 'SUGGESTION_GLOSSARY_MAX_TERMS'],
  ['suggestionContextPaddingSeconds', 'SUGGESTION_CONTEXT_PADDING_SECONDS'],
];

const DEFAULT_OCR_CONCURRENCY = 2;
const DEFAULT_PIPELINE_TIMEOUT_SECONDS = 3600;

/**
 * Fixed state machine name. Other stacks build the ARN from it (instead of referencing the
 * construct), so granting `states:StartExecution` / `StopExecution` never adds a dependency
 * on the stack that owns the pipeline.
 */
export const SCREEN_TEXT_STATE_MACHINE_NAME = 'transcription-review-screen-text';

/** Fixed name of the start-event dead-letter queue (alarmed by MonitoringStack). */
export const SCREEN_TEXT_START_DLQ_QUEUE_NAME = 'transcription-review-screen-text-start-dlq';

/** ARN of the screen-text state machine, derived from its fixed name. */
export function screenTextStateMachineArn(stack: cdk.Stack): string {
  return stack.formatArn({
    service: 'states',
    resource: 'stateMachine',
    resourceName: SCREEN_TEXT_STATE_MACHINE_NAME,
    arnFormat: cdk.ArnFormat.COLON_RESOURCE_NAME,
  });
}

/** Allow `fn` to stop pipeline executions (used when a media file is deleted mid-run). */
export function grantStopScreenTextExecutions(fn: LambdaFunction, stack: cdk.Stack): void {
  fn.role.addToPolicy(
    new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ['states:StopExecution'],
      // Execution ARNs are arn:...:execution:{stateMachineName}:{executionName}
      resources: [
        stack.formatArn({
          service: 'states',
          resource: 'execution',
          resourceName: `${SCREEN_TEXT_STATE_MACHINE_NAME}:*`,
          arnFormat: cdk.ArnFormat.COLON_RESOURCE_NAME,
        }),
      ],
    })
  );
}

/** Allow `fn` to start pipeline executions. */
export function grantStartScreenTextExecutions(fn: LambdaFunction, stack: cdk.Stack): void {
  fn.role.addToPolicy(
    new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ['states:StartExecution'],
      resources: [screenTextStateMachineArn(stack)],
    })
  );
}

export interface ScreenTextSettings {
  /** Environment variables carrying every configured screen-text / glossary setting. */
  env: Record<string, string>;
  /** Maximum concurrent OCR Lambda invocations (Step Functions Map concurrency). */
  ocrConcurrency: number;
  /** Whole-pipeline time budget in seconds. */
  pipelineTimeoutSeconds: number;
}

function positiveInt(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
}

/** Read the screen-text settings from cdk.json context. Unset keys are simply omitted. */
export function resolveScreenTextSettings(node: IConstruct['node']): ScreenTextSettings {
  const env: Record<string, string> = {};
  for (const [contextKey, envVar] of SETTING_ENV_VARS) {
    const value = node.tryGetContext(contextKey);
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      env[envVar] = String(value);
    }
  }
  return {
    env,
    ocrConcurrency: positiveInt(node.tryGetContext('screenTextOcrConcurrency'), DEFAULT_OCR_CONCURRENCY, 1, 40),
    pipelineTimeoutSeconds: positiveInt(
      node.tryGetContext('screenTextPipelineTimeoutSeconds'),
      DEFAULT_PIPELINE_TIMEOUT_SECONDS,
      600,
      86400
    ),
  };
}

export interface ScreenTextPipelineProps {
  table: dynamodb.ITable;
  mediaBucket: s3.IBucket;
  dataBucket: s3.IBucket;
  kmsKey: kms.IKey;
  /** The application event bus (the pipeline starts on MediaScanCompleted). */
  eventBus: events.IEventBus;
  bedrockComprehend: BedrockComprehend;
  bedrockModelId: string;
  /** Environment shared by all application Lambdas (table, buckets, bus, ...). */
  commonEnv: Record<string, string>;
  settings: ScreenTextSettings;
  /**
   * Directory holding `bin/ffmpeg` and `bin/ffprobe` (arm64 static build), packaged as a
   * Lambda layer. Produced by `infra/scripts/fetch-ffmpeg-layer.sh`.
   */
  ffmpegLayerPath: string;
}

/** Errors Step Functions retries for the OCR step (Textract throttling / transient faults). */
const OCR_RETRYABLE_ERRORS = [
  'ThrottlingException',
  'ProvisionedThroughputExceededException',
  'InternalServerError',
  'ServiceUnavailableException',
  'Lambda.TooManyRequestsException',
  'Lambda.ServiceException',
];

/**
 * On-screen text extraction pipeline (design.md §2, §15):
 *
 *   MediaScanCompleted (EventBridge) -> start-screen-text-job -> Step Functions:
 *   ExtractFrames -> OcrFrames (Map) -> Aggregate -> ExtractTerms -> Finalize
 *
 * Every failure path ends in Finalize (FAILURE mode), which records FAILED and removes the
 * run's frames and partial output.
 */
export class ScreenTextPipeline extends Construct {
  public readonly stateMachine: sfn.StateMachine;
  public readonly startFunction: LambdaFunction;
  public readonly deadLetterQueue: sqs.Queue;
  public readonly taskFunctions: Record<
    'extractFrames' | 'ocrFrame' | 'aggregate' | 'extractTerms' | 'finalize',
    LambdaFunction
  >;

  constructor(scope: Construct, id: string, props: ScreenTextPipelineProps) {
    super(scope, id);

    const entry = (file: string) => `../backend/src/handlers/${file}.ts`;
    const baseEnv: Record<string, string> = { ...props.commonEnv, ...props.settings.env };
    const skipBundling = process.env.SKIP_BUNDLING === 'true';

    // --- ffmpeg layer (the bundled-asset check is skipped in synth-only unit tests) ---
    const ffmpegLayer = skipBundling
      ? undefined
      : new lambda.LayerVersion(this, 'FfmpegLayer', {
          code: lambda.Code.fromAsset(props.ffmpegLayerPath),
          compatibleArchitectures: [lambda.Architecture.ARM_64],
          description: 'Static ffmpeg / ffprobe (arm64) for on-screen text extraction',
        });

    // --- Task Lambdas ---
    const extractFrames = new LambdaFunction(this, 'ExtractFramesLambda', {
      functionName: 'transcription-review-screen-text-extract-frames',
      entry: entry('screen-text-extract-frames'),
      description: 'Screen text pipeline: detect screen changes with ffmpeg and upload thinned frames',
      timeoutSeconds: 900,
      memorySize: 10240,
      ephemeralStorageSizeMiB: 10240,
      architecture: lambda.Architecture.ARM_64,
      layers: ffmpegLayer ? [ffmpegLayer] : undefined,
      environment: { ...baseEnv, FFMPEG_PATH: '/opt/bin/ffmpeg', FFPROBE_PATH: '/opt/bin/ffprobe' },
    });
    extractFrames.grantDynamoDbRead(props.table.tableArn);
    extractFrames.grantS3Read(props.mediaBucket.bucketArn);
    extractFrames.grantS3ReadWrite(props.dataBucket.bucketArn);
    extractFrames.grantKmsAccess(props.kmsKey.keyArn);

    const ocrFrame = new LambdaFunction(this, 'OcrFrameLambda', {
      functionName: 'transcription-review-screen-text-ocr-frame',
      entry: entry('screen-text-ocr-frame'),
      description: 'Screen text pipeline: OCR one frame with Amazon Textract',
      timeoutSeconds: 60,
      memorySize: 512,
      environment: baseEnv,
    });
    ocrFrame.grantS3ReadWrite(props.dataBucket.bucketArn);
    ocrFrame.grantKmsAccess(props.kmsKey.keyArn);
    ocrFrame.role.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ['textract:DetectDocumentText'],
        resources: ['*'], // Textract does not support resource-level permissions
      })
    );

    const aggregate = new LambdaFunction(this, 'AggregateLambda', {
      functionName: 'transcription-review-screen-text-aggregate',
      entry: entry('screen-text-aggregate'),
      description: 'Screen text pipeline: build ScreenLine display intervals from OCR results',
      timeoutSeconds: 300,
      memorySize: 1024,
      environment: baseEnv,
    });
    aggregate.grantDynamoDbReadWrite(props.table.tableArn);
    aggregate.grantS3Read(props.dataBucket.bucketArn);
    aggregate.grantKmsAccess(props.kmsKey.keyArn);

    const extractTerms = new LambdaFunction(this, 'ExtractTermsLambda', {
      functionName: 'transcription-review-screen-text-extract-terms',
      entry: entry('screen-text-extract-terms'),
      description: 'Screen text pipeline: extract proper nouns and technical terms with Bedrock',
      // Each chunk now also returns a familiarity score and a reason per term (about 5x the output),
      // and a long video has several chunks that run one after another.
      timeoutSeconds: 600,
      memorySize: 512,
      environment: { ...baseEnv, BEDROCK_MODEL_ID: props.bedrockModelId },
    });
    extractTerms.grantDynamoDbReadWrite(props.table.tableArn);
    extractTerms.grantKmsAccess(props.kmsKey.keyArn);
    props.bedrockComprehend.grantInvoke(extractTerms.role);

    const finalize = new LambdaFunction(this, 'FinalizeLambda', {
      functionName: 'transcription-review-screen-text-finalize',
      entry: entry('screen-text-finalize'),
      description: 'Screen text pipeline: publish the result or record the failure, then clean up',
      timeoutSeconds: 300,
      memorySize: 512,
      environment: baseEnv,
    });
    finalize.grantDynamoDbReadWrite(props.table.tableArn);
    finalize.grantS3ReadWrite(props.dataBucket.bucketArn);
    finalize.grantKmsAccess(props.kmsKey.keyArn);

    this.taskFunctions = { extractFrames, ocrFrame, aggregate, extractTerms, finalize };

    // --- State machine ---
    const executionStartedAt = sfn.JsonPath.stringAt('$$.Execution.StartTime');
    const idFields = {
      mediaFileId: sfn.JsonPath.stringAt('$.mediaFileId'),
      jobId: sfn.JsonPath.stringAt('$.jobId'),
    };

    const extractFramesTask = new tasks.LambdaInvoke(this, 'ExtractFrames', {
      lambdaFunction: extractFrames.function,
      payload: sfn.TaskInput.fromObject({
        ...idFields,
        mediaBucket: sfn.JsonPath.stringAt('$.mediaBucket'),
        mediaKey: sfn.JsonPath.stringAt('$.mediaKey'),
      }),
      payloadResponseOnly: true,
      resultPath: '$.extract',
      taskTimeout: sfn.Timeout.duration(cdk.Duration.minutes(16)),
    });

    const ocrTask = new tasks.LambdaInvoke(this, 'OcrFrame', {
      lambdaFunction: ocrFrame.function,
      payload: sfn.TaskInput.fromObject({
        ...idFields,
        frame: sfn.JsonPath.objectAt('$.frame'),
      }),
      payloadResponseOnly: true,
      taskTimeout: sfn.Timeout.duration(cdk.Duration.minutes(2)),
    });
    ocrTask.addRetry({
      errors: OCR_RETRYABLE_ERRORS,
      interval: cdk.Duration.seconds(2),
      backoffRate: 2,
      maxAttempts: 8,
      maxDelay: cdk.Duration.seconds(60),
      jitterStrategy: sfn.JitterType.FULL,
    });

    // Step Functions Map states have no timeout of their own: the time spent is bounded by
    // the per-frame task timeout, the retry limit above and the state machine timeout.
    const ocrFrames = new sfn.Map(this, 'OcrFrames', {
      itemsPath: sfn.JsonPath.stringAt('$.extract.frames'),
      itemSelector: {
        mediaFileId: sfn.JsonPath.stringAt('$.mediaFileId'),
        jobId: sfn.JsonPath.stringAt('$.jobId'),
        frame: sfn.JsonPath.objectAt('$$.Map.Item.Value'),
      },
      maxConcurrency: props.settings.ocrConcurrency,
      resultPath: '$.ocr',
    });
    ocrFrames.itemProcessor(ocrTask);

    const aggregateTask = new tasks.LambdaInvoke(this, 'Aggregate', {
      lambdaFunction: aggregate.function,
      payload: sfn.TaskInput.fromObject({
        ...idFields,
        durationSec: sfn.JsonPath.numberAt('$.extract.durationSec'),
        frames: sfn.JsonPath.objectAt('$.extract.frames'),
      }),
      payloadResponseOnly: true,
      resultPath: '$.aggregate',
      taskTimeout: sfn.Timeout.duration(cdk.Duration.minutes(6)),
    });

    const extractTermsTask = new tasks.LambdaInvoke(this, 'ExtractTerms', {
      lambdaFunction: extractTerms.function,
      payload: sfn.TaskInput.fromObject(idFields),
      payloadResponseOnly: true,
      resultPath: '$.terms',
      taskTimeout: sfn.Timeout.duration(cdk.Duration.minutes(11)),
    });
    // A term-extraction failure must not fail the run (Requirement 5.7).
    const termsSkipped = new sfn.Pass(this, 'TermsSkipped', {
      result: sfn.Result.fromObject({ termCount: 0, termExtractionFailed: true }),
      resultPath: '$.terms',
    });
    extractTermsTask.addCatch(termsSkipped, { errors: ['States.ALL'], resultPath: '$.termsError' });

    const finalizeSuccess = new tasks.LambdaInvoke(this, 'FinalizeSuccess', {
      lambdaFunction: finalize.function,
      payload: sfn.TaskInput.fromObject({
        ...idFields,
        mode: 'SUCCESS',
        startedAt: executionStartedAt,
        stats: {
          candidateFrames: sfn.JsonPath.numberAt('$.extract.candidateFrames'),
          selectedFrames: sfn.JsonPath.arrayLength(sfn.JsonPath.objectAt('$.extract.frames')),
          thinned: sfn.JsonPath.objectAt('$.extract.thinned'),
          ocrFailedFrames: sfn.JsonPath.numberAt('$.aggregate.ocrFailedFrames'),
          lineCount: sfn.JsonPath.numberAt('$.aggregate.lineCount'),
          termCount: sfn.JsonPath.numberAt('$.terms.termCount'),
          termExtractionFailed: sfn.JsonPath.objectAt('$.terms.termExtractionFailed'),
        },
      }),
      payloadResponseOnly: true,
      resultPath: '$.finalized',
    });
    finalizeSuccess.addRetry({
      errors: ['States.TaskFailed'],
      interval: cdk.Duration.seconds(5),
      backoffRate: 2,
      maxAttempts: 3,
    });

    const finalizeFailure = new tasks.LambdaInvoke(this, 'FinalizeFailure', {
      lambdaFunction: finalize.function,
      payload: sfn.TaskInput.fromObject({
        ...idFields,
        mode: 'FAILURE',
        errorCode: sfn.JsonPath.stringAt('$.error.Error'),
        startedAt: executionStartedAt,
      }),
      payloadResponseOnly: true,
      resultPath: '$.finalized',
    });
    // Keep a failed execution visible to operators (ExecutionsFailed alarm) after the failure is recorded.
    const pipelineFailed = new sfn.Fail(this, 'PipelineFailed', {
      error: 'ScreenTextPipelineFailed',
      cause: 'See the FinalizeFailure state output; the failure was recorded on the media file.',
    });
    finalizeFailure.next(pipelineFailed);

    for (const state of [extractFramesTask, ocrFrames, aggregateTask, finalizeSuccess]) {
      state.addCatch(finalizeFailure, { errors: ['States.ALL'], resultPath: '$.error' });
    }

    extractTermsTask.next(finalizeSuccess);
    termsSkipped.next(finalizeSuccess);
    const definition = extractFramesTask.next(ocrFrames).next(aggregateTask).next(extractTermsTask);

    const logGroup = new logs.LogGroup(this, 'StateMachineLogs', {
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    this.stateMachine = new sfn.StateMachine(this, 'StateMachine', {
      stateMachineName: SCREEN_TEXT_STATE_MACHINE_NAME,
      definitionBody: sfn.DefinitionBody.fromChainable(definition),
      // A run that exceeds this ends as TIMED_OUT without reaching the failure state; readers
      // then treat the stale IN_PROGRESS state as FAILED (see effectiveScreenTextStatus).
      timeout: cdk.Duration.seconds(props.settings.pipelineTimeoutSeconds + 15 * 60),
      tracingEnabled: true,
      logs: { destination: logGroup, level: sfn.LogLevel.ERROR },
    });

    // --- Trigger: MediaScanCompleted -> start-screen-text-job ---
    this.startFunction = new LambdaFunction(this, 'StartJobLambda', {
      functionName: 'transcription-review-start-screen-text-job',
      entry: entry('start-screen-text-job'),
      description: 'Starts the screen text pipeline when a video passes the malware scan',
      timeoutSeconds: 30,
      environment: {
        ...baseEnv,
        SCREEN_TEXT_STATE_MACHINE_ARN: this.stateMachine.stateMachineArn,
      },
    });
    this.startFunction.grantDynamoDbReadWrite(props.table.tableArn);
    this.startFunction.grantKmsAccess(props.kmsKey.keyArn);
    this.stateMachine.grantStartExecution(this.startFunction.role);

    this.deadLetterQueue = new sqs.Queue(this, 'StartJobDlq', {
      queueName: SCREEN_TEXT_START_DLQ_QUEUE_NAME,
      retentionPeriod: cdk.Duration.days(14),
      enforceSSL: true,
    });

    new events.Rule(this, 'MediaScanCompletedRule', {
      ruleName: 'MediaScanCompleted-ScreenText',
      description: 'Starts on-screen text extraction when a media file passes the malware scan',
      eventBus: props.eventBus,
      eventPattern: {
        source: ['transcription-review-app'],
        detailType: ['MediaScanCompleted'],
      },
      targets: [
        new eventsTargets.LambdaFunction(this.startFunction.function, {
          deadLetterQueue: this.deadLetterQueue,
          retryAttempts: 2,
        }),
      ],
    });
  }
}
