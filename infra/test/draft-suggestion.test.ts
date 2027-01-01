import * as cdk from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, it, expect, beforeAll } from 'vitest';
import { FoundationStack } from '../lib/stacks/foundation-stack';
import { ApiStack } from '../lib/stacks/api-stack';
import {
  DraftSuggestionNestedStack,
  DRAFT_DLQ_QUEUE_NAME,
  DRAFT_LAMBDA_TIMEOUT_SECONDS,
  DRAFT_QUEUE_MAX_RECEIVE_COUNT,
  DRAFT_QUEUE_NAME,
  DRAFT_QUEUE_VISIBILITY_TIMEOUT_SECONDS,
  resolveDraftSuggestionsEnabled,
} from '../lib/constructs/draft-suggestion-nested-stack';

const ENV = { account: '123456789012', region: 'ap-northeast-1' };

function synth(context: Record<string, unknown>): { nested: Template; api: Template } {
  const app = new cdk.App({
    context: { kmsKeyAdminArns: ['arn:aws:iam::123456789012:root'], ...context },
  });
  const foundationStack = new FoundationStack(app, 'TestFoundationStack', { env: ENV });
  const apiStack = new ApiStack(app, 'TestApiStack', {
    env: ENV,
    table: foundationStack.table,
    mediaBucket: foundationStack.mediaBucket,
    dataBucket: foundationStack.dataBucket,
    kmsKey: foundationStack.kmsKey,
    userPool: foundationStack.userPool,
    userPoolClient: foundationStack.userPoolClient,
  });
  const nested = apiStack.node.findChild('DraftSuggestionStack') as DraftSuggestionNestedStack;
  return { nested: Template.fromStack(nested), api: Template.fromStack(apiStack) };
}

describe('Draft suggestion infrastructure (JP inference profile, switch on)', () => {
  let nested: Template;
  let api: Template;
  beforeAll(() => {
    ({ nested, api } = synth({ bedrockModelId: 'jp.anthropic.claude-haiku-4-5-20251001-v1:0' }));
  }, 120_000);

  it('keeps the visibility timeout longer than the Lambda timeout', () => {
    expect(DRAFT_QUEUE_VISIBILITY_TIMEOUT_SECONDS).toBeGreaterThan(DRAFT_LAMBDA_TIMEOUT_SECONDS);
    nested.hasResourceProperties('AWS::SQS::Queue', {
      QueueName: DRAFT_QUEUE_NAME,
      VisibilityTimeout: DRAFT_QUEUE_VISIBILITY_TIMEOUT_SECONDS,
    });
  });

  it('creates an encrypted DLQ and redrives after the max receive count', () => {
    nested.hasResourceProperties('AWS::SQS::Queue', {
      QueueName: DRAFT_DLQ_QUEUE_NAME,
      KmsMasterKeyId: Match.anyValue(),
    });
    nested.hasResourceProperties('AWS::SQS::Queue', {
      QueueName: DRAFT_QUEUE_NAME,
      RedrivePolicy: {
        deadLetterTargetArn: Match.anyValue(),
        maxReceiveCount: DRAFT_QUEUE_MAX_RECEIVE_COUNT,
      },
    });
  });

  it('creates the generation Lambda with a 900 s timeout and the switch on', () => {
    nested.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'transcription-review-generate-draft-suggestions',
      Timeout: 900,
      Environment: {
        Variables: Match.objectLike({
          DRAFT_SUGGESTIONS_ENABLED: 'true',
          BEDROCK_MODEL_ID: 'jp.anthropic.claude-haiku-4-5-20251001-v1:0',
        }),
      },
    });
  });

  it('triggers the Lambda from the queue one message at a time', () => {
    nested.hasResourceProperties('AWS::Lambda::EventSourceMapping', { BatchSize: 1 });
  });

  it('scopes Bedrock to the JP inference profile and its destination regions', () => {
    const policies = Object.values(nested.findResources('AWS::IAM::Policy')) as any[];
    const bedrock = policies
      .flatMap((p) => p.Properties.PolicyDocument.Statement)
      .find((s: any) => [].concat(s.Action).includes('bedrock:InvokeModel'));
    expect(bedrock).toBeDefined();
    const text = JSON.stringify(bedrock.Resource);
    expect(text).toContain('inference-profile/jp.anthropic.claude-haiku-4-5-20251001-v1:0');
    expect(text).toContain('arn:aws:bedrock:ap-northeast-3::foundation-model/anthropic.claude-haiku-4-5-20251001-v1:0');
    expect(text).not.toContain('us-');
  });

  it('lets the generation Lambda read and write DynamoDB and consume the queue', () => {
    const policies = Object.values(nested.findResources('AWS::IAM::Policy')) as any[];
    const actions = policies
      .flatMap((p) => p.Properties.PolicyDocument.Statement)
      .flatMap((s: any) => [].concat(s.Action));
    expect(actions).toContain('dynamodb:UpdateItem');
    expect(actions).toContain('sqs:ReceiveMessage');
    expect(actions).toContain('sqs:DeleteMessage');
  });

  it('lets process-job-complete send to the queue without raising its 120 s timeout', () => {
    const fns = Object.values(api.findResources('AWS::Lambda::Function')) as any[];
    const fn = fns.find((f) => f.Properties.FunctionName === 'transcription-review-process-job-complete');
    expect(fn.Properties.Timeout).toBe(120);
    expect(fn.Properties.Environment.Variables.DRAFT_SUGGESTIONS_ENABLED).toBe('true');
    expect(fn.Properties.Environment.Variables.DRAFT_QUEUE_URL).toBeDefined();
    const policies = Object.values(api.findResources('AWS::IAM::Policy')) as any[];
    const send = policies
      .filter((p) => JSON.stringify(p.Properties.Roles).includes('ProcessJobComplete'))
      .flatMap((p) => p.Properties.PolicyDocument.Statement)
      .find((s: any) => [].concat(s.Action).includes('sqs:SendMessage'));
    expect(send).toBeDefined();
  });
});

describe('Draft suggestion infrastructure (switch off, EU inference profile)', () => {
  let nested: Template;
  let api: Template;
  beforeAll(() => {
    ({ nested, api } = synth({
      draftSuggestionsEnabled: false,
      bedrockModelId: 'eu.anthropic.claude-sonnet-5-5',
    }));
  }, 120_000);

  it('sets DRAFT_SUGGESTIONS_ENABLED to false on both Lambdas', () => {
    nested.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'transcription-review-generate-draft-suggestions',
      Environment: { Variables: Match.objectLike({ DRAFT_SUGGESTIONS_ENABLED: 'false' }) },
    });
    api.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'transcription-review-process-job-complete',
      Environment: { Variables: Match.objectLike({ DRAFT_SUGGESTIONS_ENABLED: 'false' }) },
    });
  });

  it('scopes Bedrock to the EU inference profile', () => {
    const policies = Object.values(nested.findResources('AWS::IAM::Policy')) as any[];
    const bedrock = policies
      .flatMap((p) => p.Properties.PolicyDocument.Statement)
      .find((s: any) => [].concat(s.Action).includes('bedrock:InvokeModel'));
    const text = JSON.stringify(bedrock.Resource);
    expect(text).toContain('arn:aws:bedrock:eu-central-1:123456789012:inference-profile/eu.anthropic.claude-sonnet-5-5');
    expect(text).not.toContain('ap-northeast');
  });
});

describe('resolveDraftSuggestionsEnabled', () => {
  it('defaults to enabled', () => {
    expect(resolveDraftSuggestionsEnabled(undefined)).toBe('true');
  });
  it('accepts booleans and their string forms', () => {
    expect(resolveDraftSuggestionsEnabled(true)).toBe('true');
    expect(resolveDraftSuggestionsEnabled('true')).toBe('true');
    expect(resolveDraftSuggestionsEnabled(false)).toBe('false');
    expect(resolveDraftSuggestionsEnabled('false')).toBe('false');
  });
  it('rejects other values at synth time', () => {
    expect(() => resolveDraftSuggestionsEnabled('off')).toThrow(/draftSuggestionsEnabled/);
  });
});
