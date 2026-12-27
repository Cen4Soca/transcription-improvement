import * as cdk from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import { APP_LAMBDA_RUNTIME } from '../constructs/lambda-runtime';
import type { LambdaFunction } from '../constructs/lambda-function';

/*
 * Inline Custom Resources used by ApiStack.
 *
 * These helpers take the stack as `scope` and create resources directly under it,
 * NOT under a new Construct. CloudFormation logical IDs are derived from the construct
 * path, so wrapping them in a child Construct would replace the resources.
 * Do not change the construct IDs or the inline handler source (the `Code.fromInline`
 * strings, including their trailing whitespace, are part of the template).
 */

export interface CloudFrontKeyPair {
  /** CloudFront public key ID (token resolved at deploy time). */
  keyPairId: string;
  /** SSM parameter name that holds the private key. */
  privateKeyParam: string;
}

/**
 * Auto-generate a CloudFront signing key pair (public key + key group + SSM SecureString
 * private key) via a Custom Resource. Used when no external key pair is supplied.
 */
export function createCloudFrontKeyPair(stack: cdk.Stack, kmsKey: kms.IKey): CloudFrontKeyPair {
  // Auto-generate CloudFront key pair via Custom Resource
  const envName = stack.node.tryGetContext('env') as string || 'dev';
  const ssmParamName = `/transcription-review/${envName}/cloudfront-private-key`;

  const keyPairRole = new iam.Role(stack, 'CloudFrontKeyPairRole', {
    assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
    managedPolicies: [
      iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaBasicExecutionRole'),
    ],
  });
  keyPairRole.addToPolicy(new iam.PolicyStatement({
    effect: iam.Effect.ALLOW,
    actions: [
      'cloudfront:CreatePublicKey',
      'cloudfront:DeletePublicKey',
      'cloudfront:GetPublicKey',
      'cloudfront:CreateKeyGroup',
      'cloudfront:UpdateKeyGroup',
      'cloudfront:DeleteKeyGroup',
      'cloudfront:GetKeyGroup',
    ],
    resources: ['*'],
  }));
  keyPairRole.addToPolicy(new iam.PolicyStatement({
    effect: iam.Effect.ALLOW,
    actions: [
      'ssm:PutParameter',
      'ssm:DeleteParameter',
      'ssm:GetParameter',
    ],
    resources: [`arn:aws:ssm:${stack.region}:${stack.account}:parameter${ssmParamName}`],
  }));
  keyPairRole.addToPolicy(new iam.PolicyStatement({
    effect: iam.Effect.ALLOW,
    actions: ['kms:Encrypt', 'kms:Decrypt', 'kms:GenerateDataKey*'],
    resources: [kmsKey.keyArn],
  }));

  const keyPairHandler = new cdk.aws_lambda.Function(stack, 'CloudFrontKeyPairHandler', {
    runtime: APP_LAMBDA_RUNTIME,
    handler: 'index.handler',
    role: keyPairRole,
    timeout: cdk.Duration.seconds(60),
    code: cdk.aws_lambda.Code.fromInline(`
const { CloudFrontClient, CreatePublicKeyCommand, DeletePublicKeyCommand, GetPublicKeyCommand, CreateKeyGroupCommand, UpdateKeyGroupCommand, DeleteKeyGroupCommand, GetKeyGroupCommand } = require('@aws-sdk/client-cloudfront');
const { SSMClient, PutParameterCommand, DeleteParameterCommand, GetParameterCommand } = require('@aws-sdk/client-ssm');
const crypto = require('crypto');
const response = require('cfn-response');

exports.handler = async (event, context) => {
  const props = event.ResourceProperties;
  const { SsmParamName, KmsKeyId, EnvName } = props;
  const cf = new CloudFrontClient({});
  const ssm = new SSMClient({});
  const publicKeyName = 'TranscriptionReview-' + EnvName + '-SigningKey';
  const keyGroupName = 'TranscriptionReview-' + EnvName + '-KeyGroup';

  try {
    if (event.RequestType === 'Delete') {
      // Clean up: delete key group, public key, SSM param
      const oldData = event.PhysicalResourceId ? JSON.parse(event.PhysicalResourceId) : {};
      try {
        if (oldData.keyGroupId) {
          const kg = await cf.send(new GetKeyGroupCommand({ Id: oldData.keyGroupId }));
          await cf.send(new DeleteKeyGroupCommand({ Id: oldData.keyGroupId, IfMatch: kg.ETag }));
        }
      } catch (e) { console.log('KeyGroup delete skip:', e.name); }
      try {
        if (oldData.publicKeyId) {
          const pk = await cf.send(new GetPublicKeyCommand({ Id: oldData.publicKeyId }));
          await cf.send(new DeletePublicKeyCommand({ Id: oldData.publicKeyId, IfMatch: pk.ETag }));
        }
      } catch (e) { console.log('PublicKey delete skip:', e.name); }
      try {
        await ssm.send(new DeleteParameterCommand({ Name: SsmParamName }));
      } catch (e) { console.log('SSM delete skip:', e.name); }
      await response.send(event, context, response.SUCCESS, {}, event.PhysicalResourceId);
      return;
    }

    if (event.RequestType === 'Create') {
      // Generate RSA 2048 key pair
      const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
        modulusLength: 2048,
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
      });

      // Store private key in SSM Parameter Store (SecureString with KMS)
      await ssm.send(new PutParameterCommand({
        Name: SsmParamName,
        Value: privateKey,
        Type: 'SecureString',
        KeyId: KmsKeyId,
        Overwrite: true,
        Description: 'CloudFront signing private key for Transcription Review App',
      }));

      // Register public key with CloudFront
      const callerRef = 'tr-' + EnvName + '-' + Date.now();
      const pkResult = await cf.send(new CreatePublicKeyCommand({
        PublicKeyConfig: {
          CallerReference: callerRef,
          Name: publicKeyName,
          EncodedKey: publicKey,
          Comment: 'Auto-generated by Transcription Review CDK',
        },
      }));
      const publicKeyId = pkResult.PublicKey.Id;

      // Create Key Group
      const kgResult = await cf.send(new CreateKeyGroupCommand({
        KeyGroupConfig: {
          Name: keyGroupName,
          Items: [publicKeyId],
          Comment: 'Auto-generated key group for Transcription Review signed URLs',
        },
      }));
      const keyGroupId = kgResult.KeyGroup.Id;

      const physicalId = JSON.stringify({ publicKeyId, keyGroupId });
      await response.send(event, context, response.SUCCESS, {
        PublicKeyId: publicKeyId,
        KeyGroupId: keyGroupId,
        SsmParamName: SsmParamName,
      }, physicalId);
      return;
    }

    // Update: check if key already exists (idempotent)
    let publicKeyId, keyGroupId;
    const oldData = event.PhysicalResourceId ? JSON.parse(event.PhysicalResourceId) : {};
    if (oldData.publicKeyId) {
      try {
        await cf.send(new GetPublicKeyCommand({ Id: oldData.publicKeyId }));
        publicKeyId = oldData.publicKeyId;
        keyGroupId = oldData.keyGroupId;
      } catch (e) { /* key was deleted externally, recreate */ }
    }

    if (!publicKeyId) {
      // Recreate
      const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
        modulusLength: 2048,
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
      });
      await ssm.send(new PutParameterCommand({
        Name: SsmParamName, Value: privateKey, Type: 'SecureString', KeyId: KmsKeyId, Overwrite: true,
      }));
      const callerRef = 'tr-' + EnvName + '-' + Date.now();
      const pkResult = await cf.send(new CreatePublicKeyCommand({
        PublicKeyConfig: { CallerReference: callerRef, Name: publicKeyName, EncodedKey: publicKey, Comment: 'Auto-generated by CDK' },
      }));
      publicKeyId = pkResult.PublicKey.Id;
      const kgResult = await cf.send(new CreateKeyGroupCommand({
        KeyGroupConfig: { Name: keyGroupName, Items: [publicKeyId], Comment: 'Auto-generated key group' },
      }));
      keyGroupId = kgResult.KeyGroup.Id;
    }

    const physicalId = JSON.stringify({ publicKeyId, keyGroupId });
    await response.send(event, context, response.SUCCESS, {
      PublicKeyId: publicKeyId,
      KeyGroupId: keyGroupId,
      SsmParamName: SsmParamName,
    }, physicalId);
  } catch (err) {
    console.error('Error:', err);
    await response.send(event, context, response.FAILED, { Error: err.message });
  }
};
        `),
  });

  const keyPairCr = new cdk.CustomResource(stack, 'CloudFrontKeyPair', {
    serviceToken: keyPairHandler.functionArn,
    properties: {
      SsmParamName: ssmParamName,
      KmsKeyId: kmsKey.keyId,
      EnvName: envName,
    },
  });
  return {
    keyPairId: keyPairCr.getAttString('PublicKeyId'),
    privateKeyParam: ssmParamName,
  };
}

/**
 * Configure the media bucket's S3 ObjectCreated notification to invoke the process-upload
 * Lambda. Uses a Custom Resource to avoid a cross-stack cyclic dependency.
 */
export function configureMediaUploadNotification(
  stack: cdk.Stack,
  options: { mediaBucket: { bucketArn: string; bucketName: string }; processUploadFn: LambdaFunction }
): void {
  const { mediaBucket, processUploadFn } = options;

  // --- S3 Event Notification: ObjectCreated → process-upload Lambda ---
  // Grant S3 permission to invoke the Lambda
  processUploadFn.function.addPermission('S3InvokePermission', {
    principal: new cdk.aws_iam.ServicePrincipal('s3.amazonaws.com'),
    sourceArn: mediaBucket.bucketArn,
    sourceAccount: stack.account,
  });

  // Configure S3 bucket notification using CfnCustomResource to avoid cross-stack cyclic dependency
  const notificationRole = new cdk.aws_iam.Role(stack, 'S3NotificationRole', {
    assumedBy: new cdk.aws_iam.ServicePrincipal('lambda.amazonaws.com'),
    managedPolicies: [
      cdk.aws_iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaBasicExecutionRole'),
    ],
  });
  notificationRole.addToPolicy(
    new cdk.aws_iam.PolicyStatement({
      effect: cdk.aws_iam.Effect.ALLOW,
      actions: ['s3:PutBucketNotification', 's3:GetBucketNotification'],
      resources: [mediaBucket.bucketArn],
    })
  );

  const notificationHandler = new cdk.aws_lambda.Function(stack, 'S3NotificationHandler', {
    runtime: APP_LAMBDA_RUNTIME,
    handler: 'index.handler',
    role: notificationRole,
    code: cdk.aws_lambda.Code.fromInline(`
const { S3Client, PutBucketNotificationConfigurationCommand, GetBucketNotificationConfigurationCommand } = require('@aws-sdk/client-s3');
const response = require('cfn-response');
exports.handler = async (event, context) => {
  const s3 = new S3Client({});
  try {
    if (event.RequestType === 'Delete') {
      // Remove the notification configuration on delete
      const current = await s3.send(new GetBucketNotificationConfigurationCommand({ Bucket: event.ResourceProperties.BucketName }));
      const configs = (current.LambdaFunctionConfigurations || []).filter(c => c.LambdaFunctionArn !== event.ResourceProperties.LambdaArn);
      await s3.send(new PutBucketNotificationConfigurationCommand({
        Bucket: event.ResourceProperties.BucketName,
        NotificationConfiguration: {
          ...current,
          LambdaFunctionConfigurations: configs,
        },
      }));
      await response.send(event, context, response.SUCCESS);
      return;
    }
    const current = await s3.send(new GetBucketNotificationConfigurationCommand({ Bucket: event.ResourceProperties.BucketName }));
    const existing = current.LambdaFunctionConfigurations || [];
    const alreadyExists = existing.some(c => c.LambdaFunctionArn === event.ResourceProperties.LambdaArn);
    if (!alreadyExists) {
      existing.push({
        LambdaFunctionArn: event.ResourceProperties.LambdaArn,
        Events: ['s3:ObjectCreated:*'],
        Filter: { Key: { FilterRules: [{ Name: 'prefix', Value: 'media/' }] } },
      });
    }
    await s3.send(new PutBucketNotificationConfigurationCommand({
      Bucket: event.ResourceProperties.BucketName,
      NotificationConfiguration: {
        ...current,
        LambdaFunctionConfigurations: existing,
      },
    }));
    await response.send(event, context, response.SUCCESS);
  } catch (e) {
    console.error(e);
    await response.send(event, context, response.FAILED);
  }
};
      `),
    timeout: cdk.Duration.seconds(60),
  });

  new cdk.CustomResource(stack, 'S3MediaBucketNotification', {
    serviceToken: notificationHandler.functionArn,
    properties: {
      BucketName: mediaBucket.bucketName,
      LambdaArn: processUploadFn.function.functionArn,
    },
  });
}
