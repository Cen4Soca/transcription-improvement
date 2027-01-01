import * as cdk from 'aws-cdk-lib';
import type * as sqs from 'aws-cdk-lib/aws-sqs';
import type { BedrockComprehend } from '../constructs/bedrock-comprehend';
import { grantStopScreenTextExecutions } from '../constructs/screen-text-pipeline';
import type { LambdaFunction } from '../constructs/lambda-function';
import type { ApiLambdaContext } from './api-stack-lambda-context';

/** Transcription workflow Lambdas: upload, jobs, language models, media/transcription deletion, S3/Transcribe event handlers. */
export interface TranscriptionLambdas {
  uploadUrlFn: LambdaFunction;
  getMediaFilesFn: LambdaFunction;
  startTranscriptionFn: LambdaFunction;
  getJobStatusFn: LambdaFunction;
  downloadTranscriptionFn: LambdaFunction;
  createLanguageModelFn: LambdaFunction;
  listLanguageModelsFn: LambdaFunction;
  getModelStatusFn: LambdaFunction;
  patchLanguageModelNameFn: LambdaFunction;
  patchLanguageModelTeamFn: LambdaFunction;
  deleteLanguageModelFn: LambdaFunction;
  deleteMediaFn: LambdaFunction;
  deleteTranscriptionFn: LambdaFunction;
  processUploadFn: LambdaFunction;
  processJobCompleteFn: LambdaFunction;
}

export interface TranscriptionOptions {
  presignedUrlExpirySeconds: number;
  transcribeEnv: Record<string, string>;
  bedrockModelId: string;
  bedrockComprehend: BedrockComprehend;
  screenTextEnv: Record<string, string>;
  /** AI draft generation queue (process-job-complete sends one message per completed job). */
  draftQueue: sqs.IQueue;
  /** Value of DRAFT_SUGGESTIONS_ENABLED. */
  draftSuggestionsEnabled: 'true' | 'false';
}

export function createTranscriptionLambdas(ctx: ApiLambdaContext, options: TranscriptionOptions): TranscriptionLambdas {
  const { stack, props, eventBus, handlersDir, commonEnv, createLambda } = ctx;
  const { presignedUrlExpirySeconds, transcribeEnv, bedrockModelId, bedrockComprehend, screenTextEnv, draftQueue, draftSuggestionsEnabled } = options;

    // --- New Transcription Workflow Lambda Functions ---

    // Upload URL (PresignedURL generation)
    const uploadUrlFn = createLambda('UploadUrl', {
      entry: handlersDir,
      description: 'POST /upload-url - Generate S3 PresignedURL for media upload',
      environment: {
        ...commonEnv,
        PRESIGNED_URL_EXPIRY_SECONDS: String(presignedUrlExpirySeconds),
      },
    });
    uploadUrlFn.grantDynamoDbReadWrite(props.table.tableArn);
    uploadUrlFn.grantS3ReadWrite(props.mediaBucket.bucketArn);
    uploadUrlFn.grantKmsAccess(props.kmsKey.keyArn);

    // Get Media Files
    const getMediaFilesFn = createLambda('GetMediaFiles', {
      entry: handlersDir,
      description: 'GET /media-files - List media files',
      environment: screenTextEnv,
    });
    getMediaFilesFn.grantDynamoDbRead(props.table.tableArn);
    getMediaFilesFn.grantKmsAccess(props.kmsKey.keyArn);

    // Start Transcription
    const startTranscriptionFn = createLambda('StartTranscription', {
      entry: handlersDir,
      description: 'POST /transcription-jobs - Start Transcribe job',
      environment: {
        ...commonEnv,
        TRANSCRIBE_OUTPUT_BUCKET: props.dataBucket.bucketName,
      },
    });
    startTranscriptionFn.grantDynamoDbReadWrite(props.table.tableArn);
    startTranscriptionFn.grantS3Read(props.mediaBucket.bucketArn);
    startTranscriptionFn.grantS3ReadWrite(props.dataBucket.bucketArn);
    startTranscriptionFn.grantKmsAccess(props.kmsKey.keyArn);
    startTranscriptionFn.role.addToPolicy(
      new cdk.aws_iam.PolicyStatement({
        effect: cdk.aws_iam.Effect.ALLOW,
        actions: ['transcribe:StartTranscriptionJob'],
        resources: ['*'],
      })
    );

    // Get Job Status
    const getJobStatusFn = createLambda('GetJobStatus', {
      entry: handlersDir,
      description: 'GET /transcription-jobs/{jobId} - Get job status',
      environment: commonEnv,
    });
    getJobStatusFn.grantDynamoDbRead(props.table.tableArn);
    getJobStatusFn.grantKmsAccess(props.kmsKey.keyArn);

    // Download Transcription
    const downloadTranscriptionFn = createLambda('DownloadTranscription', {
      entry: handlersDir,
      description: 'GET /sessions/{sessionId}/download - Download corrected transcription',
      environment: commonEnv,
    });
    downloadTranscriptionFn.grantDynamoDbRead(props.table.tableArn);
    downloadTranscriptionFn.grantS3Read(props.dataBucket.bucketArn);
    downloadTranscriptionFn.grantKmsAccess(props.kmsKey.keyArn);

    // Create Language Model
    const createLanguageModelFn = createLambda('CreateLanguageModel', {
      entry: handlersDir,
      description: 'POST /language-models - Create custom language model',
      environment: { ...commonEnv, ...transcribeEnv },
    });
    createLanguageModelFn.grantDynamoDbReadWrite(props.table.tableArn);
    createLanguageModelFn.grantS3ReadWrite(props.dataBucket.bucketArn);
    createLanguageModelFn.grantKmsAccess(props.kmsKey.keyArn);
    createLanguageModelFn.role.addToPolicy(
      new cdk.aws_iam.PolicyStatement({
        effect: cdk.aws_iam.Effect.ALLOW,
        actions: [
          'transcribe:CreateLanguageModel',
          'transcribe:ListLanguageModels',
        ],
        resources: ['*'],
      })
    );

    // List Language Models
    const listLanguageModelsFn = createLambda('ListLanguageModels', {
      entry: handlersDir,
      description: 'GET /language-models - List custom language models',
      environment: { ...commonEnv, ...transcribeEnv },
    });
    listLanguageModelsFn.grantDynamoDbRead(props.table.tableArn);
    listLanguageModelsFn.grantKmsAccess(props.kmsKey.keyArn);
    listLanguageModelsFn.role.addToPolicy(
      new cdk.aws_iam.PolicyStatement({
        effect: cdk.aws_iam.Effect.ALLOW,
        actions: ['transcribe:ListLanguageModels'],
        resources: ['*'],
      })
    );

    // Get Model Status
    const getModelStatusFn = createLambda('GetModelStatus', {
      entry: handlersDir,
      description: 'GET /language-models/{modelName} - Get model status',
      environment: { ...commonEnv, ...transcribeEnv },
    });
    getModelStatusFn.grantDynamoDbRead(props.table.tableArn);
    getModelStatusFn.grantKmsAccess(props.kmsKey.keyArn);
    getModelStatusFn.role.addToPolicy(
      new cdk.aws_iam.PolicyStatement({
        effect: cdk.aws_iam.Effect.ALLOW,
        actions: ['transcribe:DescribeLanguageModel'],
        resources: ['*'],
      })
    );

    // Rename Language Model display name (DynamoDB + KMS only; no Transcribe)
    const patchLanguageModelNameFn = createLambda('PatchLanguageModelName', {
      entry: handlersDir,
      description: 'PATCH /language-models/{modelName}/name - Rename model display name',
      environment: commonEnv,
    });
    patchLanguageModelNameFn.grantDynamoDbReadWrite(props.table.tableArn);
    patchLanguageModelNameFn.grantKmsAccess(props.kmsKey.keyArn);

    // Change Language Model team (DynamoDB + KMS only; no Transcribe)
    const patchLanguageModelTeamFn = createLambda('PatchLanguageModelTeam', {
      entry: handlersDir,
      description: 'PATCH /language-models/{modelName}/team - Change model team',
      environment: commonEnv,
    });
    patchLanguageModelTeamFn.grantDynamoDbReadWrite(props.table.tableArn);
    patchLanguageModelTeamFn.grantKmsAccess(props.kmsKey.keyArn);

    // Delete Language Model (two-layer teardown: Transcribe + S3 training data + DynamoDB metadata)
    const deleteLanguageModelFn = createLambda('DeleteLanguageModel', {
      entry: handlersDir,
      description: 'DELETE /language-models/{modelName} - Delete custom language model',
      environment: { ...commonEnv, ...transcribeEnv },
    });
    deleteLanguageModelFn.grantDynamoDbReadWrite(props.table.tableArn);
    deleteLanguageModelFn.grantKmsAccess(props.kmsKey.keyArn);
    // Least-privilege S3: delete only training-data objects.
    deleteLanguageModelFn.role.addToPolicy(
      new cdk.aws_iam.PolicyStatement({
        effect: cdk.aws_iam.Effect.ALLOW,
        actions: ['s3:DeleteObject'],
        resources: [`${props.dataBucket.bucketArn}/training-data/*`],
      })
    );
    deleteLanguageModelFn.role.addToPolicy(
      new cdk.aws_iam.PolicyStatement({
        effect: cdk.aws_iam.Effect.ALLOW,
        actions: [
          'transcribe:DeleteLanguageModel',
          'transcribe:DescribeLanguageModel',
          'transcribe:ListTranscriptionJobs',
          'transcribe:GetTranscriptionJob',
        ],
        resources: ['*'],
      })
    );

    // Delete Media
    const deleteMediaFn = createLambda('DeleteMedia', {
      entry: handlersDir,
      description: 'DELETE /media-files/{mediaFileId} - Delete media file',
      environment: commonEnv,
    });
    deleteMediaFn.grantDynamoDbReadWrite(props.table.tableArn);
    deleteMediaFn.grantS3ReadWrite(props.mediaBucket.bucketArn);
    // Deleting a media file also removes its on-screen text data (frames / OCR output in the
    // data bucket) and stops a running extraction.
    deleteMediaFn.grantS3ReadWrite(props.dataBucket.bucketArn);
    grantStopScreenTextExecutions(deleteMediaFn, stack);
    deleteMediaFn.grantKmsAccess(props.kmsKey.keyArn);


    // Delete Transcription
    const deleteTranscriptionFn = createLambda('DeleteTranscription', {
      entry: handlersDir,
      description: 'DELETE /sessions/{sessionId}/transcription - Delete transcription',
      environment: commonEnv,
    });
    deleteTranscriptionFn.grantDynamoDbReadWrite(props.table.tableArn);
    deleteTranscriptionFn.grantS3ReadWrite(props.dataBucket.bucketArn);
    deleteTranscriptionFn.grantKmsAccess(props.kmsKey.keyArn);

    // Process Upload (S3 Event triggered)
    const processUploadFn = createLambda('ProcessUpload', {
      entry: handlersDir,
      description: 'S3 Event: ObjectCreated → Record media metadata',
      environment: commonEnv,
      timeoutSeconds: 60,
    });
    processUploadFn.grantDynamoDbReadWrite(props.table.tableArn);
    processUploadFn.grantS3Read(props.mediaBucket.bucketArn);
    processUploadFn.grantKmsAccess(props.kmsKey.keyArn);
    processUploadFn.grantEventBridgePutEvents(eventBus.eventBusArn);

    // Process Job Complete (EventBridge triggered)
    const processJobCompleteFn = createLambda('ProcessJobComplete', {
      entry: handlersDir,
      description: 'EventBridge: Transcribe job completed → Process results',
      environment: {
        ...commonEnv,
        BEDROCK_MODEL_ID: bedrockModelId,
        DRAFT_QUEUE_URL: draftQueue.queueUrl,
        DRAFT_SUGGESTIONS_ENABLED: draftSuggestionsEnabled,
      },
      timeoutSeconds: 120,
    });
    // Needed for auto session-name suggestion on job completion.
    bedrockComprehend.grantInvoke(processJobCompleteFn.role);
    processJobCompleteFn.grantDynamoDbReadWrite(props.table.tableArn);
    processJobCompleteFn.grantS3ReadWrite(props.dataBucket.bucketArn);
    processJobCompleteFn.grantKmsAccess(props.kmsKey.keyArn);
    // Enqueue AI draft generation (send only; the KMS access above covers the encrypted queue).
    processJobCompleteFn.role.addToPolicy(
      new cdk.aws_iam.PolicyStatement({
        effect: cdk.aws_iam.Effect.ALLOW,
        actions: ['sqs:SendMessage'],
        resources: [draftQueue.queueArn],
      })
    );
    processJobCompleteFn.role.addToPolicy(
      new cdk.aws_iam.PolicyStatement({
        effect: cdk.aws_iam.Effect.ALLOW,
        actions: ['transcribe:GetTranscriptionJob'],
        resources: ['*'],
      })
    );

  return {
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
    processUploadFn,
    processJobCompleteFn,
  };
}
