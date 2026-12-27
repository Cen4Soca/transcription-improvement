import type * as cdk from 'aws-cdk-lib';
import type * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import type * as s3 from 'aws-cdk-lib/aws-s3';
import type * as kms from 'aws-cdk-lib/aws-kms';
import type * as cognito from 'aws-cdk-lib/aws-cognito';
import type * as events from 'aws-cdk-lib/aws-events';
import type { LambdaFunction } from '../constructs/lambda-function';

/** The subset of ApiStackProps that the Lambda definition helpers read. */
interface ApiLambdaProps {
  table: dynamodb.ITable;
  mediaBucket: s3.IBucket;
  dataBucket: s3.IBucket;
  kmsKey: kms.IKey;
  userPool: cognito.IUserPool;
}

export interface CreateLambdaOptions {
  entry: string;
  description: string;
  environment: Record<string, string>;
  timeoutSeconds?: number;
  /** Override handler file name (without .ts extension). Defaults to kebab-case of name. */
  fileName?: string;
  /** Override exported function name. Defaults to 'handler'. */
  exportedHandler?: string;
}

/**
 * Shared inputs for the Lambda definition helpers (api-stack-lambdas-*.ts).
 *
 * `stack` is the ApiStack itself: Lambdas must be created directly under it (not under a
 * child Construct) so that CloudFormation logical IDs stay unchanged.
 */
export interface ApiLambdaContext {
  stack: cdk.Stack;
  props: ApiLambdaProps;
  eventBus: events.IEventBus;
  /** Relative path to the backend handlers directory. */
  handlersDir: string;
  commonEnv: Record<string, string>;
  /** Create a Lambda with the shared construct (ID `${name}Lambda`, function name from kebab-case). */
  createLambda: (name: string, options: CreateLambdaOptions) => LambdaFunction;
  /** Grant DynamoDB read/write + KMS access. */
  grantCommonPermissions: (fn: LambdaFunction) => void;
}
