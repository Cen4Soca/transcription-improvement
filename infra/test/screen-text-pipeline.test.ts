import * as cdk from 'aws-cdk-lib';
import { Template, Match } from 'aws-cdk-lib/assertions';
import { describe, it, beforeAll, expect } from 'vitest';
import { FoundationStack } from '../lib/stacks/foundation-stack';
import { ApiStack } from '../lib/stacks/api-stack';
import { ScreenTextNestedStack } from '../lib/constructs/screen-text-nested-stack';
import {
  SCREEN_TEXT_STATE_MACHINE_NAME,
  resolveScreenTextSettings,
} from '../lib/constructs/screen-text-pipeline';

/** Build the stacks with an optional cdk.json-style context; returns the nested stack template. */
function synth(extraContext: Record<string, unknown> = {}) {
  const app = new cdk.App({
    context: {
      kmsKeyAdminArns: ['arn:aws:iam::123456789012:root'],
      bedrockModelId: 'jp.anthropic.claude-haiku-4-5-20251001-v1:0',
      ...extraContext,
    },
  });
  const env = { account: '123456789012', region: 'ap-northeast-1' };
  const foundation = new FoundationStack(app, 'TestFoundationStack', { env });
  const api = new ApiStack(app, 'TestApiStack', {
    env,
    table: foundation.table,
    mediaBucket: foundation.mediaBucket,
    dataBucket: foundation.dataBucket,
    kmsKey: foundation.kmsKey,
    userPool: foundation.userPool,
    userPoolClient: foundation.userPoolClient,
  });
  const nested = api.node.findChild('ScreenTextStack') as ScreenTextNestedStack;
  return { api, nested, apiTemplate: Template.fromStack(api), nestedTemplate: Template.fromStack(nested) };
}

/** Parse the state machine definition (a Fn::Join of strings and intrinsic refs) into JSON. */
function definitionOf(template: Template): {
  StartAt: string;
  States: Record<string, any>;
  TimeoutSeconds?: number;
} {
  const machines = Object.values(template.findResources('AWS::StepFunctions::StateMachine'));
  expect(machines).toHaveLength(1);
  const raw = machines[0].Properties.DefinitionString;
  const text = raw['Fn::Join'][1]
    .map((part: unknown) => (typeof part === 'string' ? part : 'REF'))
    .join('');
  return JSON.parse(text);
}

describe('ScreenTextNestedStack', () => {
  let nestedTemplate: Template;
  let apiTemplate: Template;
  let definition: ReturnType<typeof definitionOf>;

  beforeAll(() => {
    ({ nestedTemplate, apiTemplate } = synth());
    definition = definitionOf(nestedTemplate);
  });

  it('is a nested stack of ApiStack (ApiStack is close to the 500 resource limit)', () => {
    // ScreenTextStack, SegmentDeletionStack and DraftSuggestionStack
    apiTemplate.resourceCountIs('AWS::CloudFormation::Stack', 3);
  });

  describe('state machine', () => {
    it('is named so other stacks can derive its ARN', () => {
      nestedTemplate.hasResourceProperties('AWS::StepFunctions::StateMachine', {
        StateMachineName: SCREEN_TEXT_STATE_MACHINE_NAME,
        TracingConfiguration: { Enabled: true },
      });
    });

    it('runs extract -> OCR (Map) -> aggregate -> terms -> finalize', () => {
      expect(definition.StartAt).toBe('ExtractFrames');
      expect(definition.States.ExtractFrames.Next).toBe('OcrFrames');
      expect(definition.States.OcrFrames.Next).toBe('Aggregate');
      expect(definition.States.Aggregate.Next).toBe('ExtractTerms');
      expect(definition.States.ExtractTerms.Next).toBe('FinalizeSuccess');
      expect(definition.States.FinalizeSuccess.End).toBe(true);
    });

    it('limits OCR concurrency to the configured value (default 6)', () => {
      const map = definition.States.OcrFrames;
      expect(map.Type).toBe('Map');
      expect(map.MaxConcurrency).toBe(2);
      expect(map.ItemsPath).toBe('$.extract.frames');
      expect(map.ResultPath).toBe('$.ocr');
    });

    it('retries Textract throttling per frame with backoff', () => {
      const processor = definition.States.OcrFrames.ItemProcessor ?? definition.States.OcrFrames.Iterator;
      const retry = processor.States.OcrFrame.Retry.find((r: any) => r.ErrorEquals.includes('ThrottlingException'));
      expect(retry).toBeDefined();
      expect(retry.ErrorEquals).toContain('ProvisionedThroughputExceededException');
      expect(retry.MaxAttempts).toBe(8);
      expect(retry.BackoffRate).toBe(2);
      expect(retry.JitterStrategy).toBe('FULL');
    });

    it('routes every failing step to FinalizeFailure, which ends the execution as failed', () => {
      for (const name of ['ExtractFrames', 'OcrFrames', 'Aggregate', 'FinalizeSuccess']) {
        const catcher = definition.States[name].Catch.find((c: any) => c.ErrorEquals.includes('States.ALL'));
        expect(catcher.Next, name).toBe('FinalizeFailure');
        expect(catcher.ResultPath, name).toBe('$.error');
      }
      expect(definition.States.FinalizeFailure.Next).toBe('PipelineFailed');
      expect(definition.States.PipelineFailed.Type).toBe('Fail');
    });

    it('lets a term-extraction failure through without failing the run (Requirement 5.7)', () => {
      const catcher = definition.States.ExtractTerms.Catch[0];
      expect(catcher.Next).toBe('TermsSkipped');
      expect(definition.States.TermsSkipped.Result).toEqual({ termCount: 0, termExtractionFailed: true });
      expect(definition.States.TermsSkipped.Next).toBe('FinalizeSuccess');
    });

    it('passes the detailed error code of a failed step to the failure handler', () => {
      const params = definition.States.FinalizeFailure.Parameters;
      const payload = params.Payload ?? params;
      expect(JSON.stringify(payload)).toContain('"errorCode.$":"$.error.Error"');
      expect(JSON.stringify(payload)).toContain('"mode":"FAILURE"');
    });

    it('has an overall timeout above the pipeline budget (default 3600s)', () => {
      expect(definition.TimeoutSeconds).toBe(3600 + 15 * 60);
    });
  });

  describe('Lambda functions', () => {
    const functionNamed = (name: string) =>
      Object.values(nestedTemplate.findResources('AWS::Lambda::Function')).find(
        (f: any) => f.Properties.FunctionName === name
      ) as any;

    it('extract-frames has the capacity ffmpeg needs: 10 GB memory and /tmp, 15 min, arm64', () => {
      const fn = functionNamed('transcription-review-screen-text-extract-frames');
      expect(fn.Properties.MemorySize).toBe(10240);
      expect(fn.Properties.EphemeralStorage).toEqual({ Size: 10240 });
      expect(fn.Properties.Timeout).toBe(900);
      expect(fn.Properties.Architectures).toEqual(['arm64']);
      expect(fn.Properties.Environment.Variables.FFMPEG_PATH).toBe('/opt/bin/ffmpeg');
    });

    it('creates one Lambda per pipeline step, the starter, and the screen-text, term and glossary APIs', () => {
      const names = Object.values(nestedTemplate.findResources('AWS::Lambda::Function')).map(
        (f: any) => f.Properties.FunctionName
      );
      expect(names.sort()).toEqual(
        [
          'transcription-review-delete-glossary',
          'transcription-review-get-glossary',
          'transcription-review-get-glossary-export',
          'transcription-review-get-screen-terms',
          'transcription-review-get-screen-text',
          'transcription-review-patch-screen-term',
          'transcription-review-post-glossary',
          'transcription-review-post-glossary-import',
          'transcription-review-post-screen-text-extract',
          'transcription-review-put-glossary',
          'transcription-review-screen-text-aggregate',
          'transcription-review-screen-text-extract-frames',
          'transcription-review-screen-text-extract-terms',
          'transcription-review-screen-text-finalize',
          'transcription-review-screen-text-ocr-frame',
          'transcription-review-start-screen-text-job',
        ].sort()
      );
    });

    it('does not give non-ffmpeg functions the large memory or storage settings', () => {
      const fn = functionNamed('transcription-review-screen-text-ocr-frame');
      expect(fn.Properties.EphemeralStorage).toBeUndefined();
      expect(fn.Properties.Architectures).toBeUndefined();
    });

    it('the extraction request Lambda knows the state machine', () => {
      const fn = functionNamed('transcription-review-post-screen-text-extract');
      expect(fn.Properties.Environment.Variables.SCREEN_TEXT_STATE_MACHINE_ARN).toBeDefined();
    });
  });

  describe('trigger', () => {
    it('starts on MediaScanCompleted from the application bus, with a dead-letter queue', () => {
      nestedTemplate.hasResourceProperties('AWS::Events::Rule', {
        Name: 'MediaScanCompleted-ScreenText',
        EventPattern: {
          source: ['transcription-review-app'],
          'detail-type': ['MediaScanCompleted'],
        },
        Targets: Match.arrayWith([
          Match.objectLike({
            DeadLetterConfig: Match.objectLike({ Arn: Match.anyValue() }),
            RetryPolicy: { MaximumRetryAttempts: 2 },
          }),
        ]),
      });
      nestedTemplate.hasResourceProperties('AWS::SQS::Queue', {
        QueueName: 'transcription-review-screen-text-start-dlq',
      });
    });
  });

  describe('IAM', () => {
    const policyStatements = () =>
      Object.values(nestedTemplate.findResources('AWS::IAM::Policy')).flatMap(
        (p: any) => p.Properties.PolicyDocument.Statement
      );

    it('only the OCR step may call Textract', () => {
      const textractPolicies = Object.entries(nestedTemplate.findResources('AWS::IAM::Policy')).filter(([, p]: [string, any]) =>
        p.Properties.PolicyDocument.Statement.some((s: any) =>
          [].concat(s.Action).some((a: string) => a.startsWith('textract:'))
        )
      );
      expect(textractPolicies).toHaveLength(1);
      expect(JSON.stringify(textractPolicies[0][1])).toContain('textract:DetectDocumentText');
      expect(JSON.stringify(textractPolicies[0][0])).toContain('OcrFrame');
    });

    it('allows StartExecution only on the state machine', () => {
      const starts = policyStatements().filter((s: any) => [].concat(s.Action).includes('states:StartExecution'));
      expect(starts.length).toBeGreaterThanOrEqual(2); // the starter and the extraction request API
      for (const statement of starts) {
        // Either a reference to the state machine itself or an ARN built from its fixed name.
        const resource = JSON.stringify(statement.Resource);
        expect(
          resource.includes('PipelineStateMachine') || resource.includes(`stateMachine:${SCREEN_TEXT_STATE_MACHINE_NAME}`),
          resource
        ).toBe(true);
        expect(resource).not.toContain('*');
      }
    });
  });

  describe('settings from cdk.json context', () => {
    it('passes configured values to the Lambdas and uses the concurrency in the Map', () => {
      const { nestedTemplate: t } = synth({
        screenTextSceneThreshold: 0.01,
        screenTextOcrConcurrency: 3,
        glossaryMaxTermsPerTeam: 100,
      });
      const def = definitionOf(t);
      expect(def.States.OcrFrames.MaxConcurrency).toBe(3);
      const aggregate = Object.values(t.findResources('AWS::Lambda::Function')).find(
        (f: any) => f.Properties.FunctionName === 'transcription-review-screen-text-aggregate'
      ) as any;
      expect(aggregate.Properties.Environment.Variables.SCREEN_TEXT_SCENE_THRESHOLD).toBe('0.01');
      expect(aggregate.Properties.Environment.Variables.GLOSSARY_MAX_TERMS_PER_TEAM).toBe('100');
    });
  });
});

describe('ApiStack integration', () => {
  let apiTemplate: Template;
  let nestedTemplate: Template;

  beforeAll(() => {
    ({ apiTemplate, nestedTemplate } = synth());
  });

  it('registers the term and glossary routes inside the nested stack', () => {
    for (const routeKey of [
      'GET /sessions/{sessionId}/screen-terms',
      'PATCH /sessions/{sessionId}/screen-terms/{termKey}',
      'GET /glossary',
      'POST /glossary',
      'PUT /glossary/{termKey}',
      'DELETE /glossary/{termKey}',
      'POST /glossary/import',
      'GET /glossary/export',
    ]) {
      nestedTemplate.hasResourceProperties('AWS::ApiGatewayV2::Route', { RouteKey: routeKey });
    }
  });

  it('gives the CSV import more time than the default, to write up to 5,000 rows', () => {
    const fn: any = Object.values(nestedTemplate.findResources('AWS::Lambda::Function')).find(
      (f: any) => f.Properties.FunctionName === 'transcription-review-post-glossary-import'
    );
    expect(fn.Properties.Timeout).toBe(120);
  });

  it('registers the on-screen text routes inside the nested stack', () => {
    nestedTemplate.hasResourceProperties('AWS::ApiGatewayV2::Route', {
      RouteKey: 'POST /media-files/{mediaFileId}/screen-text/extract',
      AuthorizationType: 'JWT',
    });
    nestedTemplate.hasResourceProperties('AWS::ApiGatewayV2::Route', {
      RouteKey: 'GET /sessions/{sessionId}/screen-text',
      AuthorizationType: 'JWT',
    });
    // None of them landed in ApiStack, which has no room left.
    const routeKeys = Object.values(apiTemplate.findResources('AWS::ApiGatewayV2::Route')).map(
      (r: any) => r.Properties.RouteKey
    );
    expect(routeKeys.some((k: string) => k.includes('screen-text'))).toBe(false);
  });

  it('keeps ApiStack within the CloudFormation resource limit', () => {
    const count = Object.keys(apiTemplate.toJSON().Resources).length;
    expect(count).toBeLessThan(500);
  });

  it('lets the media deletion Lambda stop executions and clean the data bucket', () => {
    const policies = Object.values(apiTemplate.findResources('AWS::IAM::Policy')) as any[];
    const deletePolicy = policies.find((p) => JSON.stringify(p).includes('states:StopExecution'));
    expect(deletePolicy).toBeDefined();
    expect(JSON.stringify(deletePolicy)).toContain(`execution:${SCREEN_TEXT_STATE_MACHINE_NAME}:*`);
    expect(JSON.stringify(deletePolicy)).toContain('s3:DeleteObject');
  });

  it('lets the malware scan publish MediaScanCompleted to the application bus', () => {
    apiTemplate.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'transcription-review-malware-scan',
      Environment: { Variables: Match.objectLike({ EVENT_BUS_NAME: Match.anyValue() }) },
    });
    const policies = Object.values(apiTemplate.findResources('AWS::IAM::Policy')) as any[];
    expect(policies.some((p) => JSON.stringify(p).includes('events:PutEvents') && JSON.stringify(p).includes('AppEventBus'))).toBe(true);
  });
});

describe('resolveScreenTextSettings', () => {
  const nodeWith = (context: Record<string, unknown>) =>
    new cdk.App({ context }).node;

  it('passes only the keys that are set, as environment variables', () => {
    const settings = resolveScreenTextSettings(nodeWith({ screenTextMaxFrames: 300, glossaryCsvMaxRows: 1000 }));
    expect(settings.env).toEqual({ SCREEN_TEXT_MAX_FRAMES: '300', GLOSSARY_CSV_MAX_ROWS: '1000' });
  });

  it('falls back to defaults for the values CDK itself needs', () => {
    expect(resolveScreenTextSettings(nodeWith({}))).toMatchObject({
      ocrConcurrency: 2,
      pipelineTimeoutSeconds: 3600,
      env: {},
    });
    expect(
      resolveScreenTextSettings(nodeWith({ screenTextOcrConcurrency: 'x', screenTextPipelineTimeoutSeconds: 5 }))
    ).toMatchObject({ ocrConcurrency: 2, pipelineTimeoutSeconds: 3600 });
  });

  it('accepts valid overrides', () => {
    expect(
      resolveScreenTextSettings(nodeWith({ screenTextOcrConcurrency: 10, screenTextPipelineTimeoutSeconds: 7200 }))
    ).toMatchObject({ ocrConcurrency: 10, pipelineTimeoutSeconds: 7200 });
  });
});
