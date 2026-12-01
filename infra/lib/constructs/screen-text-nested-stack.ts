import * as cdk from 'aws-cdk-lib';
import * as apigatewayv2 from 'aws-cdk-lib/aws-apigatewayv2';
import * as apigatewayv2Integrations from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as events from 'aws-cdk-lib/aws-events';
import { Construct } from 'constructs';
import { LambdaFunction } from './lambda-function';
import type { BedrockComprehend } from './bedrock-comprehend';
import {
  ScreenTextPipeline,
  grantStartScreenTextExecutions,
  type ScreenTextSettings,
} from './screen-text-pipeline';

export interface ScreenTextNestedStackProps extends cdk.NestedStackProps {
  table: dynamodb.ITable;
  mediaBucket: s3.IBucket;
  dataBucket: s3.IBucket;
  kmsKey: kms.IKey;
  eventBus: events.IEventBus;
  bedrockComprehend: BedrockComprehend;
  bedrockModelId: string;
  /** Environment shared by all application Lambdas. */
  commonEnv: Record<string, string>;
  settings: ScreenTextSettings;
  /** Directory holding `bin/ffmpeg` and `bin/ffprobe` (see infra/scripts/fetch-ffmpeg-layer.sh). */
  ffmpegLayerPath: string;
}

/**
 * Everything of the on-screen text feature that needs its own CloudFormation resources:
 * the extraction pipeline and the API Lambdas of the feature.
 *
 * It is a NESTED stack because ApiStack is already close to the 500 resource limit of a
 * single CloudFormation stack. The parent only reads the Lambda functions to register their
 * routes (parent -> nested), so there is no circular dependency; the parent grants access to
 * the state machine from its fixed name instead of referencing it.
 *
 * The routes are created HERE (see {@link addRoutes}) rather than in ApiStack: every route is
 * three resources (route, integration, permission) and ApiStack has no room left for them.
 */
export class ScreenTextNestedStack extends cdk.NestedStack {
  public readonly pipeline: ScreenTextPipeline;
  /** POST /media-files/{mediaFileId}/screen-text/extract */
  public readonly postScreenTextExtractFn: LambdaFunction;
  /** GET /sessions/{sessionId}/screen-text */
  public readonly getScreenTextFn: LambdaFunction;
  /** Candidate terms and the team glossary (TEAM_LEADER and above write; every role reads the glossary). */
  public readonly getScreenTermsFn: LambdaFunction;
  public readonly patchScreenTermFn: LambdaFunction;
  public readonly getGlossaryFn: LambdaFunction;
  public readonly postGlossaryFn: LambdaFunction;
  public readonly putGlossaryFn: LambdaFunction;
  public readonly deleteGlossaryFn: LambdaFunction;
  public readonly postGlossaryImportFn: LambdaFunction;
  public readonly getGlossaryExportFn: LambdaFunction;

  constructor(scope: Construct, id: string, props: ScreenTextNestedStackProps) {
    super(scope, id, props);

    this.pipeline = new ScreenTextPipeline(this, 'Pipeline', {
      table: props.table,
      mediaBucket: props.mediaBucket,
      dataBucket: props.dataBucket,
      kmsKey: props.kmsKey,
      eventBus: props.eventBus,
      bedrockComprehend: props.bedrockComprehend,
      bedrockModelId: props.bedrockModelId,
      commonEnv: props.commonEnv,
      settings: props.settings,
      ffmpegLayerPath: props.ffmpegLayerPath,
    });

    const apiEnv: Record<string, string> = { ...props.commonEnv, ...props.settings.env };
    const handler = (file: string) => `../backend/src/handlers/${file}.ts`;

    // Start / re-run extraction on request
    this.postScreenTextExtractFn = new LambdaFunction(this, 'PostScreenTextExtractLambda', {
      functionName: 'transcription-review-post-screen-text-extract',
      entry: handler('post-screen-text-extract'),
      description: 'POST /media-files/{mediaFileId}/screen-text/extract - Start or re-run on-screen text extraction',
      environment: {
        ...apiEnv,
        SCREEN_TEXT_STATE_MACHINE_ARN: this.pipeline.stateMachine.stateMachineArn,
      },
    });
    this.postScreenTextExtractFn.grantDynamoDbReadWrite(props.table.tableArn);
    this.postScreenTextExtractFn.grantKmsAccess(props.kmsKey.keyArn);
    this.postScreenTextExtractFn.grantS3Read(props.mediaBucket.bucketArn); // HeadObject on the media file
    grantStartScreenTextExecutions(this.postScreenTextExtractFn, this);

    // Read the extracted lines of a session's video
    this.getScreenTextFn = new LambdaFunction(this, 'GetScreenTextLambda', {
      functionName: 'transcription-review-get-screen-text',
      entry: handler('get-screen-text'),
      description: 'GET /sessions/{sessionId}/screen-text - On-screen text of the session video',
      environment: apiEnv,
    });
    this.getScreenTextFn.grantDynamoDbReadWrite(props.table.tableArn); // self-heals the session -> media link
    this.getScreenTextFn.grantKmsAccess(props.kmsKey.keyArn);

    // Candidate terms and glossary. All of them read and write the table (audit logs,
    // self-healing session -> media link, glossary items) and use the table's KMS key.
    const dataFn = (
      id: string,
      functionName: string,
      file: string,
      description: string,
      timeoutSeconds?: number
    ): LambdaFunction => {
      const fn = new LambdaFunction(this, id, {
        functionName,
        entry: handler(file),
        description,
        environment: apiEnv,
        ...(timeoutSeconds ? { timeoutSeconds } : {}),
      });
      fn.grantDynamoDbReadWrite(props.table.tableArn);
      fn.grantKmsAccess(props.kmsKey.keyArn);
      return fn;
    };
    this.getScreenTermsFn = dataFn(
      'GetScreenTermsLambda',
      'transcription-review-get-screen-terms',
      'get-screen-terms',
      'GET /sessions/{sessionId}/screen-terms - Candidate terms from on-screen text'
    );
    this.patchScreenTermFn = dataFn(
      'PatchScreenTermLambda',
      'transcription-review-patch-screen-term',
      'patch-screen-term',
      'PATCH /sessions/{sessionId}/screen-terms/{termKey} - Approve, reject or edit a candidate term'
    );
    this.getGlossaryFn = dataFn(
      'GetGlossaryLambda',
      'transcription-review-get-glossary',
      'get-glossary',
      'GET /glossary - Team glossary'
    );
    this.postGlossaryFn = dataFn(
      'PostGlossaryLambda',
      'transcription-review-post-glossary',
      'post-glossary',
      'POST /glossary - Add a glossary term'
    );
    this.putGlossaryFn = dataFn(
      'PutGlossaryLambda',
      'transcription-review-put-glossary',
      'put-glossary',
      'PUT /glossary/{termKey} - Edit a glossary term'
    );
    this.deleteGlossaryFn = dataFn(
      'DeleteGlossaryLambda',
      'transcription-review-delete-glossary',
      'delete-glossary',
      'DELETE /glossary/{termKey} - Delete a glossary term'
    );
    // Up to 5,000 rows are written in parallel batches: allow more than the default time.
    this.postGlossaryImportFn = dataFn(
      'PostGlossaryImportLambda',
      'transcription-review-post-glossary-import',
      'post-glossary-import',
      'POST /glossary/import - Bulk-add glossary terms from CSV',
      120
    );
    this.getGlossaryExportFn = dataFn(
      'GetGlossaryExportLambda',
      'transcription-review-get-glossary-export',
      'get-glossary-export',
      'GET /glossary/export - Export the glossary as CSV'
    );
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
        id: 'PostScreenTextExtract',
        method: apigatewayv2.HttpMethod.POST,
        path: '/media-files/{mediaFileId}/screen-text/extract',
        fn: this.postScreenTextExtractFn,
      },
      {
        id: 'GetScreenText',
        method: apigatewayv2.HttpMethod.GET,
        path: '/sessions/{sessionId}/screen-text',
        fn: this.getScreenTextFn,
      },
      { id: 'GetScreenTerms', method: apigatewayv2.HttpMethod.GET, path: '/sessions/{sessionId}/screen-terms', fn: this.getScreenTermsFn },
      { id: 'PatchScreenTerm', method: apigatewayv2.HttpMethod.PATCH, path: '/sessions/{sessionId}/screen-terms/{termKey}', fn: this.patchScreenTermFn },
      { id: 'GetGlossary', method: apigatewayv2.HttpMethod.GET, path: '/glossary', fn: this.getGlossaryFn },
      { id: 'PostGlossary', method: apigatewayv2.HttpMethod.POST, path: '/glossary', fn: this.postGlossaryFn },
      { id: 'PutGlossary', method: apigatewayv2.HttpMethod.PUT, path: '/glossary/{termKey}', fn: this.putGlossaryFn },
      { id: 'DeleteGlossary', method: apigatewayv2.HttpMethod.DELETE, path: '/glossary/{termKey}', fn: this.deleteGlossaryFn },
      { id: 'PostGlossaryImport', method: apigatewayv2.HttpMethod.POST, path: '/glossary/import', fn: this.postGlossaryImportFn },
      { id: 'GetGlossaryExport', method: apigatewayv2.HttpMethod.GET, path: '/glossary/export', fn: this.getGlossaryExportFn },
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
