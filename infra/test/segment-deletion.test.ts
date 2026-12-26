import * as cdk from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, it, expect, beforeAll } from 'vitest';
import { FoundationStack } from '../lib/stacks/foundation-stack';
import { ApiStack } from '../lib/stacks/api-stack';
import {
  SegmentDeletionNestedStack,
  FILLER_DETECTION_TIMEOUT_SECONDS,
} from '../lib/constructs/segment-deletion-nested-stack';

/**
 * Segment deletion feature: restore endpoint (and, later, filler detection).
 * The Lambdas and routes live in a nested stack because ApiStack is at the
 * 500 resource limit. Synthesising is slow, so a single template is shared.
 */
describe('SegmentDeletionNestedStack', () => {
  let template: Template;

  beforeAll(() => {
    const app = new cdk.App({
      context: {
        kmsKeyAdminArns: ['arn:aws:iam::123456789012:root'],
        bedrockModelId: 'jp.anthropic.claude-haiku-4-5-20251001-v1:0',
      },
    });

    const foundationStack = new FoundationStack(app, 'TestFoundationStack', {
      env: { account: '123456789012', region: 'ap-northeast-1' },
    });

    const apiStack = new ApiStack(app, 'TestApiStack', {
      env: { account: '123456789012', region: 'ap-northeast-1' },
      table: foundationStack.table,
      mediaBucket: foundationStack.mediaBucket,
      dataBucket: foundationStack.dataBucket,
      kmsKey: foundationStack.kmsKey,
      userPool: foundationStack.userPool,
      userPoolClient: foundationStack.userPoolClient,
    });

    const nested = apiStack.node.findChild('SegmentDeletionStack') as SegmentDeletionNestedStack;
    template = Template.fromStack(nested);
  }, 120_000);

  describe('Filler detection', () => {
    it('creates the filler detection route', () => {
      template.hasResourceProperties('AWS::ApiGatewayV2::Route', {
        RouteKey: 'POST /sessions/{sessionId}/filler-detection',
      });
    });

    it('creates the Lambda with a timeout below the 30 s API Gateway limit and the Bedrock model', () => {
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: 'transcription-review-post-filler-detection',
        Timeout: FILLER_DETECTION_TIMEOUT_SECONDS,
        Environment: {
          Variables: Match.objectLike({
            BEDROCK_MODEL_ID: 'jp.anthropic.claude-haiku-4-5-20251001-v1:0',
          }),
        },
      });
      expect(FILLER_DETECTION_TIMEOUT_SECONDS).toBeLessThan(30);
    });

    it('is allowed to invoke Bedrock models', () => {
      template.hasResourceProperties('AWS::IAM::Policy', {
        PolicyDocument: {
          Statement: Match.arrayWith([
            Match.objectLike({
              Action: Match.arrayWith(['bedrock:InvokeModel']),
              Effect: 'Allow',
            }),
          ]),
        },
      });
    });
  });

  describe('Segment restore', () => {
    it('creates the restore route', () => {
      template.hasResourceProperties('AWS::ApiGatewayV2::Route', {
        RouteKey: 'POST /sessions/{sessionId}/segments/{segmentId}/restore',
      });
    });

    it('creates the restore Lambda function', () => {
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: 'transcription-review-post-segment-restore',
        Description: Match.stringLikeRegexp('.*restore.*'),
      });
    });
  });
  describe('split segment', () => {
    it('creates the split route', () => {
      template.hasResourceProperties('AWS::ApiGatewayV2::Route', {
        RouteKey: 'POST /sessions/{sessionId}/segments/{segmentId}/split',
      });
    });
    it('creates the unsplit route and Lambda function', () => {
      template.hasResourceProperties('AWS::ApiGatewayV2::Route', {
        RouteKey: 'POST /sessions/{sessionId}/segments/{segmentId}/unsplit',
      });
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: 'transcription-review-post-segment-unsplit',
      });
    });
    it('creates the split Lambda function', () => {
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: 'transcription-review-post-segment-split',
      });
    });
  });
});
