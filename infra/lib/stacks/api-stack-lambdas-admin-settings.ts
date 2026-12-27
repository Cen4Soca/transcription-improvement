import type { LambdaFunction } from '../constructs/lambda-function';
import type { ApiLambdaContext } from './api-stack-lambda-context';

/** Admin settings Lambdas: ranking and consensus settings. */
export interface AdminSettingsLambdas {
  getRankingSettingsFn: LambdaFunction;
  patchRankingSettingsFn: LambdaFunction;
  patchConsensusSettingsFn: LambdaFunction;
}

export function createAdminSettingsLambdas(ctx: ApiLambdaContext): AdminSettingsLambdas {
  const { props, handlersDir, commonEnv, createLambda, grantCommonPermissions } = ctx;

    // Admin - Ranking Settings
    const getRankingSettingsFn = createLambda('GetRankingSettings', {
      entry: handlersDir,
      description: 'GET /admin/settings/ranking - Get ranking display settings',
      environment: commonEnv,
      fileName: 'admin-ranking-settings',
      exportedHandler: 'getHandler',
    });
    getRankingSettingsFn.grantDynamoDbRead(props.table.tableArn);
    getRankingSettingsFn.grantKmsAccess(props.kmsKey.keyArn);

    const patchRankingSettingsFn = createLambda('PatchRankingSettings', {
      entry: handlersDir,
      description: 'PATCH /admin/settings/ranking - Update ranking display settings',
      environment: commonEnv,
      fileName: 'admin-ranking-settings',
      exportedHandler: 'patchHandler',
    });
    grantCommonPermissions(patchRankingSettingsFn);

    // Admin - Consensus Settings
    const patchConsensusSettingsFn = createLambda('PatchConsensusSettings', {
      entry: handlersDir,
      description: 'PATCH /admin/settings/consensus - Update consensus settings',
      environment: commonEnv,
      fileName: 'admin-consensus-settings',
    });
    grantCommonPermissions(patchConsensusSettingsFn);

  return {
    getRankingSettingsFn,
    patchRankingSettingsFn,
    patchConsensusSettingsFn,
  };
}
