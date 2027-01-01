import * as cdk from 'aws-cdk-lib';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as lambdaEventSources from 'aws-cdk-lib/aws-lambda-event-sources';
import { Construct } from 'constructs';
import { LambdaFunction } from './lambda-function';
import type { BedrockComprehend } from './bedrock-comprehend';

/** Fixed names, so the monitoring stack can alarm on the DLQ without a cross-stack reference. */
export const DRAFT_QUEUE_NAME = 'transcription-review-draft-suggestions';
export const DRAFT_DLQ_QUEUE_NAME = 'transcription-review-draft-suggestions-dlq';

/** Lambda timeout of the generation function (the Lambda maximum). */
export const DRAFT_LAMBDA_TIMEOUT_SECONDS = 900;
/** Must be longer than the Lambda timeout, or a running invocation's message is delivered again. */
export const DRAFT_QUEUE_VISIBILITY_TIMEOUT_SECONDS = DRAFT_LAMBDA_TIMEOUT_SECONDS + 60;
/** Deliveries before a message moves to the DLQ. */
export const DRAFT_QUEUE_MAX_RECEIVE_COUNT = 3;

/**
 * Resolve the `draftSuggestionsEnabled` cdk.json context to the DRAFT_SUGGESTIONS_ENABLED value.
 * Unset means enabled. Accepts a boolean or 'true' / 'false'; any other value fails synth so a
 * typo cannot silently leave generation (and its Bedrock cost) on or off.
 */
export function resolveDraftSuggestionsEnabled(value: unknown): 'true' | 'false' {
  if (value === undefined || value === null || value === '') return 'true';
  if (value === true || value === 'true') return 'true';
  if (value === false || value === 'false') return 'false';
  throw new Error(`Invalid cdk.json context draftSuggestionsEnabled: "${String(value)}" (expected true or false).`);
}

export interface DraftSuggestionNestedStackProps extends cdk.NestedStackProps {
  table: dynamodb.ITable;
  kmsKey: kms.IKey;
  bedrockComprehend: BedrockComprehend;
  bedrockModelId: string;
  /** Environment shared by the application Lambdas (includes the on-screen text settings). */
  commonEnv: Record<string, string>;
  /** Value of DRAFT_SUGGESTIONS_ENABLED. */
  enabled: 'true' | 'false';
}

/**
 * AI draft generation: the queue, its DLQ and the generation Lambda.
 *
 * It is a NESTED stack because ApiStack is already close to the 500 resource limit of a single
 * CloudFormation stack (see ScreenTextNestedStack). The parent only reads the queue (to send
 * messages from process-job-complete), so there is no circular dependency.
 */
export class DraftSuggestionNestedStack extends cdk.NestedStack {
  public readonly queue: sqs.Queue;
  public readonly deadLetterQueue: sqs.Queue;
  public readonly generateFn: LambdaFunction;

  constructor(scope: Construct, id: string, props: DraftSuggestionNestedStackProps) {
    super(scope, id, props);

    this.deadLetterQueue = new sqs.Queue(this, 'DraftDlq', {
      queueName: DRAFT_DLQ_QUEUE_NAME,
      retentionPeriod: cdk.Duration.days(14),
      encryption: sqs.QueueEncryption.KMS,
      encryptionMasterKey: props.kmsKey,
      enforceSSL: true,
    });

    this.queue = new sqs.Queue(this, 'DraftQueue', {
      queueName: DRAFT_QUEUE_NAME,
      visibilityTimeout: cdk.Duration.seconds(DRAFT_QUEUE_VISIBILITY_TIMEOUT_SECONDS),
      retentionPeriod: cdk.Duration.days(4),
      encryption: sqs.QueueEncryption.KMS,
      encryptionMasterKey: props.kmsKey,
      enforceSSL: true,
      deadLetterQueue: {
        queue: this.deadLetterQueue,
        maxReceiveCount: DRAFT_QUEUE_MAX_RECEIVE_COUNT,
      },
    });

    this.generateFn = new LambdaFunction(this, 'GenerateDraftSuggestionsLambda', {
      functionName: 'transcription-review-generate-draft-suggestions',
      entry: '../backend/src/handlers/generate-draft-suggestions.ts',
      description: 'SQS: generate AI drafts for every segment of a completed transcription (Bedrock)',
      environment: {
        ...props.commonEnv,
        BEDROCK_MODEL_ID: props.bedrockModelId,
        DRAFT_SUGGESTIONS_ENABLED: props.enabled,
      },
      timeoutSeconds: DRAFT_LAMBDA_TIMEOUT_SECONDS,
      memorySize: 512,
    });
    this.generateFn.grantDynamoDbReadWrite(props.table.tableArn);
    this.generateFn.grantKmsAccess(props.kmsKey.keyArn);
    props.bedrockComprehend.grantInvoke(this.generateFn.role);

    // Batch size 1: one session per invocation, so one run can use the whole timeout.
    // The handler throws on an incomplete run, which returns the message to the queue.
    this.generateFn.function.addEventSource(
      new lambdaEventSources.SqsEventSource(this.queue, { batchSize: 1 })
    );
  }
}
