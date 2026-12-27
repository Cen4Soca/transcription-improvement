import * as cdk from 'aws-cdk-lib';
import type { LambdaFunction } from '../constructs/lambda-function';
import type { ApiLambdaContext } from './api-stack-lambda-context';

/** Admin Lambdas: users, teams, team assignments, IP allowlist, audit logs. */
export interface AdminLambdas {
  getAdminUsersFn: LambdaFunction;
  postAdminUsersFn: LambdaFunction;
  patchAdminUsersFn: LambdaFunction;
  postAdminUsersSyncFn: LambdaFunction;
  getAdminTeamsFn: LambdaFunction;
  postAdminTeamsFn: LambdaFunction;
  patchAdminTeamsFn: LambdaFunction;
  deleteAdminTeamsFn: LambdaFunction;
  getTeamMembersFn: LambdaFunction;
  postTeamMembersFn: LambdaFunction;
  deleteTeamMembersFn: LambdaFunction;
  postTeamAssignmentsFn: LambdaFunction;
  deleteTeamAssignmentsFn: LambdaFunction;
  getTeamAssignmentsFn: LambdaFunction;
  getIpAllowlistFn: LambdaFunction;
  postIpAllowlistFn: LambdaFunction;
  deleteIpAllowlistFn: LambdaFunction;
  getAuditLogsFn: LambdaFunction;
  deleteAuditLogsFn: LambdaFunction;
}

export interface AdminOptions {
  wafEnv: Record<string, string>;
  wafIpSet: cdk.aws_wafv2.CfnIPSet;
}

export function createAdminLambdas(ctx: ApiLambdaContext, options: AdminOptions): AdminLambdas {
  const { stack, props, handlersDir, commonEnv, createLambda, grantCommonPermissions } = ctx;
  const { wafEnv, wafIpSet } = options;

    // Admin - Users
    const getAdminUsersFn = createLambda('GetAdminUsers', {
      entry: handlersDir,
      description: 'GET /admin/users - User list',
      environment: commonEnv,
      fileName: 'admin-users',
      exportedHandler: 'listUsersHandler',
    });
    grantCommonPermissions(getAdminUsersFn);

    const postAdminUsersFn = createLambda('PostAdminUsers', {
      entry: handlersDir,
      description: 'POST /admin/users - Create user',
      environment: commonEnv,
      fileName: 'admin-users',
      exportedHandler: 'createUserHandler',
    });
    grantCommonPermissions(postAdminUsersFn);
    postAdminUsersFn.role.addToPolicy(
      new cdk.aws_iam.PolicyStatement({
        effect: cdk.aws_iam.Effect.ALLOW,
        actions: [
          'cognito-idp:AdminCreateUser',
          'cognito-idp:AdminSetUserPassword',
          'cognito-idp:AdminUpdateUserAttributes',
        ],
        resources: [props.userPool.userPoolArn],
      })
    );

    const patchAdminUsersFn = createLambda('PatchAdminUsers', {
      entry: handlersDir,
      description: 'PATCH /admin/users/{userId} - Update/disable/enable user',
      environment: commonEnv,
      fileName: 'admin-users',
      exportedHandler: 'updateUserHandler',
    });
    grantCommonPermissions(patchAdminUsersFn);
    patchAdminUsersFn.role.addToPolicy(
      new cdk.aws_iam.PolicyStatement({
        effect: cdk.aws_iam.Effect.ALLOW,
        actions: [
          'cognito-idp:AdminUpdateUserAttributes',
          'cognito-idp:AdminDisableUser',
          'cognito-idp:AdminEnableUser',
          'cognito-idp:AdminUserGlobalSignOut',
        ],
        resources: [props.userPool.userPoolArn],
      })
    );

    // Admin - Sync User (register existing Cognito user into app DB)
    const postAdminUsersSyncFn = createLambda('PostAdminUsersSync', {
      entry: handlersDir,
      description: 'POST /admin/users/sync - Sync existing Cognito user to DynamoDB',
      environment: commonEnv,
      fileName: 'admin-sync-user',
    });
    grantCommonPermissions(postAdminUsersSyncFn);
    postAdminUsersSyncFn.role.addToPolicy(
      new cdk.aws_iam.PolicyStatement({
        effect: cdk.aws_iam.Effect.ALLOW,
        actions: ['cognito-idp:AdminGetUser'],
        resources: [props.userPool.userPoolArn],
      })
    );

    // Admin - Teams
    const getAdminTeamsFn = createLambda('GetAdminTeams', {
      entry: handlersDir,
      description: 'GET /admin/teams - Team list',
      environment: commonEnv,
      fileName: 'admin-teams',
      exportedHandler: 'listTeamsHandler',
    });
    grantCommonPermissions(getAdminTeamsFn);

    const postAdminTeamsFn = createLambda('PostAdminTeams', {
      entry: handlersDir,
      description: 'POST /admin/teams - Create team',
      environment: commonEnv,
      fileName: 'admin-teams',
      exportedHandler: 'createTeamHandler',
    });
    grantCommonPermissions(postAdminTeamsFn);

    const patchAdminTeamsFn = createLambda('PatchAdminTeams', {
      entry: handlersDir,
      description: 'PATCH /admin/teams/{teamId} - Update team',
      environment: commonEnv,
      fileName: 'admin-teams',
      exportedHandler: 'updateTeamHandler',
    });
    grantCommonPermissions(patchAdminTeamsFn);

    const deleteAdminTeamsFn = createLambda('DeleteAdminTeams', {
      entry: handlersDir,
      description: 'DELETE /admin/teams/{teamId} - Delete team',
      environment: commonEnv,
      fileName: 'admin-teams',
      exportedHandler: 'deleteTeamHandler',
    });
    grantCommonPermissions(deleteAdminTeamsFn);

    // Admin - Team Members
    const getTeamMembersFn = createLambda('GetTeamMembers', {
      entry: handlersDir,
      description: 'GET /admin/teams/{teamId}/members - List team members',
      environment: commonEnv,
      fileName: 'admin-teams',
      exportedHandler: 'listTeamMembersHandler',
    });
    grantCommonPermissions(getTeamMembersFn);

    const postTeamMembersFn = createLambda('PostTeamMembers', {
      entry: handlersDir,
      description: 'POST /admin/teams/{teamId}/members - Add team member',
      environment: commonEnv,
      fileName: 'admin-teams',
      exportedHandler: 'addTeamMemberHandler',
    });
    grantCommonPermissions(postTeamMembersFn);

    const deleteTeamMembersFn = createLambda('DeleteTeamMembers', {
      entry: handlersDir,
      description: 'DELETE /admin/teams/{teamId}/members/{userId} - Remove team member',
      environment: commonEnv,
      fileName: 'admin-teams',
      exportedHandler: 'removeTeamMemberHandler',
    });
    grantCommonPermissions(deleteTeamMembersFn);

    // Admin - Team Assignments
    const postTeamAssignmentsFn = createLambda('PostTeamAssignments', {
      entry: handlersDir,
      description: 'POST /admin/teams/{teamId}/assignments - Create team assignment',
      environment: commonEnv,
      fileName: 'team-assignments',
      exportedHandler: 'createTeamAssignmentHandler',
    });
    grantCommonPermissions(postTeamAssignmentsFn);

    const deleteTeamAssignmentsFn = createLambda('DeleteTeamAssignments', {
      entry: handlersDir,
      description: 'DELETE /admin/teams/{teamId}/assignments/{sessionId} - Delete team assignment',
      environment: commonEnv,
      fileName: 'team-assignments',
      exportedHandler: 'deleteTeamAssignmentHandler',
    });
    grantCommonPermissions(deleteTeamAssignmentsFn);

    const getTeamAssignmentsFn = createLambda('GetTeamAssignments', {
      entry: handlersDir,
      description: 'GET /admin/teams/{teamId}/assignments - List team assignments',
      environment: commonEnv,
      fileName: 'team-assignments',
      exportedHandler: 'listTeamAssignmentsHandler',
    });
    grantCommonPermissions(getTeamAssignmentsFn);

    // Admin - IP Allowlist
    const getIpAllowlistFn = createLambda('GetIpAllowlist', {
      entry: handlersDir,
      description: 'GET /admin/ip-allowlist - Get IP allowlist',
      environment: { ...commonEnv, ...wafEnv },
      fileName: 'admin-ip-allowlist',
      exportedHandler: 'listIPAllowlistHandler',
    });
    getIpAllowlistFn.grantDynamoDbRead(props.table.tableArn);
    getIpAllowlistFn.grantKmsAccess(props.kmsKey.keyArn);

    const postIpAllowlistFn = createLambda('PostIpAllowlist', {
      entry: handlersDir,
      description: 'POST /admin/ip-allowlist - Add IP allowlist entry',
      environment: { ...commonEnv, ...wafEnv },
      fileName: 'admin-ip-allowlist',
      exportedHandler: 'addIPAllowlistHandler',
    });
    grantCommonPermissions(postIpAllowlistFn);

    const deleteIpAllowlistFn = createLambda('DeleteIpAllowlist', {
      entry: handlersDir,
      description: 'DELETE /admin/ip-allowlist/{entryId} - Delete IP allowlist entry',
      environment: { ...commonEnv, ...wafEnv },
      fileName: 'admin-ip-allowlist',
      exportedHandler: 'deleteIPAllowlistHandler',
    });
    grantCommonPermissions(deleteIpAllowlistFn);

    // Grant WAFv2 permissions to IP allowlist Lambdas
    const wafIpSetArn = `arn:aws:wafv2:${stack.region}:${stack.account}:regional/ipset/${wafIpSet.name}/${wafIpSet.attrId}`;
    const wafPolicy = new cdk.aws_iam.PolicyStatement({
      effect: cdk.aws_iam.Effect.ALLOW,
      actions: [
        'wafv2:GetIPSet',
        'wafv2:UpdateIPSet',
      ],
      resources: [wafIpSetArn],
    });
    getIpAllowlistFn.role.addToPolicy(wafPolicy);
    postIpAllowlistFn.role.addToPolicy(wafPolicy);
    deleteIpAllowlistFn.role.addToPolicy(wafPolicy);

    // Admin - Audit Logs
    const getAuditLogsFn = createLambda('GetAuditLogs', {
      entry: handlersDir,
      description: 'GET /admin/audit-logs - Search audit logs',
      environment: commonEnv,
      fileName: 'audit-logs',
      exportedHandler: 'listAuditLogsHandler',
    });
    getAuditLogsFn.grantDynamoDbRead(props.table.tableArn);
    getAuditLogsFn.grantKmsAccess(props.kmsKey.keyArn);

    const deleteAuditLogsFn = createLambda('DeleteAuditLogs', {
      entry: handlersDir,
      description: 'DELETE /admin/audit-logs - Delete audit logs',
      environment: commonEnv,
      fileName: 'audit-logs',
      exportedHandler: 'deleteAuditLogsHandler',
    });
    grantCommonPermissions(deleteAuditLogsFn);

  return {
    getAdminUsersFn,
    postAdminUsersFn,
    patchAdminUsersFn,
    postAdminUsersSyncFn,
    getAdminTeamsFn,
    postAdminTeamsFn,
    patchAdminTeamsFn,
    deleteAdminTeamsFn,
    getTeamMembersFn,
    postTeamMembersFn,
    deleteTeamMembersFn,
    postTeamAssignmentsFn,
    deleteTeamAssignmentsFn,
    getTeamAssignmentsFn,
    getIpAllowlistFn,
    postIpAllowlistFn,
    deleteIpAllowlistFn,
    getAuditLogsFn,
    deleteAuditLogsFn,
  };
}
