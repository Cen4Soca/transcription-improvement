import * as cdk from 'aws-cdk-lib';
import { Template, Match } from 'aws-cdk-lib/assertions';
import { describe, it, beforeAll, expect } from 'vitest';
import { MonitoringStack } from '../lib/stacks/monitoring-stack';
import {
  SCREEN_TEXT_STATE_MACHINE_NAME,
  SCREEN_TEXT_START_DLQ_QUEUE_NAME,
} from '../lib/constructs/screen-text-pipeline';
import { DRAFT_DLQ_QUEUE_NAME } from '../lib/constructs/draft-suggestion-nested-stack';

describe('MonitoringStack - on-screen text pipeline alarms', () => {
  let template: Template;

  beforeAll(() => {
    const app = new cdk.App();
    const stack = new MonitoringStack(app, 'TestMonitoringStack', {
      env: { account: '123456789012', region: 'ap-northeast-1' },
      apiId: 'api-1',
      apiName: 'TranscriptionReviewApi',
      tableName: 'Table',
      lambdaFunctionNames: [],
      lambdaErrorRatePercent: 5,
      dynamoThrottleCount: 10,
      fourxxRatePercent: 10,
      fivexxRatePercent: 5,
    });
    template = Template.fromStack(stack);
  });

  it('alarms on failed or timed-out executions of the fixed-name state machine', () => {
    const alarms = Object.values(template.findResources('AWS::CloudWatch::Alarm')) as any[];
    const alarm = alarms.find((a) => a.Properties.AlarmName === 'TestMonitoringStack-ScreenTextPipelineFailures');
    expect(alarm).toBeDefined();
    expect(alarm.Properties.Threshold).toBe(0);
    expect(alarm.Properties.ComparisonOperator).toBe('GreaterThanThreshold');
    expect(alarm.Properties.TreatMissingData).toBe('notBreaching');

    const text = JSON.stringify(alarm.Properties.Metrics);
    expect(text).toContain('ExecutionsFailed');
    expect(text).toContain('ExecutionsTimedOut');
    expect(text).toContain('AWS/States');
    expect(text).toContain(`stateMachine:${SCREEN_TEXT_STATE_MACHINE_NAME}`);
    expect(alarm.Properties.Metrics.some((m: any) => m.Expression === 'failed + timedOut')).toBe(true);
  });

  it('alarms when the start-event dead-letter queue is not empty', () => {
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'TestMonitoringStack-ScreenTextStartDlq',
      Namespace: 'AWS/SQS',
      MetricName: 'ApproximateNumberOfMessagesVisible',
      Dimensions: [{ Name: 'QueueName', Value: SCREEN_TEXT_START_DLQ_QUEUE_NAME }],
      Threshold: 0,
      ComparisonOperator: 'GreaterThanThreshold',
      Statistic: 'Maximum',
      TreatMissingData: 'notBreaching',
    });
  });

  it('alarms when the draft generation dead-letter queue is not empty', () => {
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'TestMonitoringStack-DraftSuggestionsDlq',
      Namespace: 'AWS/SQS',
      MetricName: 'ApproximateNumberOfMessagesVisible',
      Dimensions: [{ Name: 'QueueName', Value: DRAFT_DLQ_QUEUE_NAME }],
      Threshold: 0,
      ComparisonOperator: 'GreaterThanThreshold',
      Statistic: 'Maximum',
      TreatMissingData: 'notBreaching',
    });
    template.hasOutput('DraftSuggestionsDlqAlarmArn', Match.anyValue());
  });

  it('keeps the existing alarms', () => {
    for (const name of ['LambdaErrorRate', 'DynamoDbThrottle', 'ApiGateway4xxRate', 'ApiGateway5xxRate']) {
      template.hasResourceProperties('AWS::CloudWatch::Alarm', {
        AlarmName: `TestMonitoringStack-${name}`,
      });
    }
    template.resourceCountIs('AWS::CloudWatch::Alarm', 7);
  });

  it('exports the new alarm ARNs', () => {
    template.hasOutput('ScreenTextPipelineFailureAlarmArn', Match.anyValue());
    template.hasOutput('ScreenTextStartDlqAlarmArn', Match.anyValue());
  });
});
