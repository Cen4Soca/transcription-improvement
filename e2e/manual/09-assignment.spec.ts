import { test } from '../fixtures/auth.js';
import { ManualRecorder, gotoInApp } from './manual-recorder.js';

/**
 * マニュアル・セクション「割り当て」。
 *
 * セッションの割り当てと進捗確認に関する画面を撮影する。
 * - 割り当て済みセッション一覧（/assigned, 全ロール）
 * - 参加可能セッション一覧（/joinable, 全ロール）
 * - 担当者の割り当てフォーム（SessionAssignmentControls, TEAM_LEADER / ADMIN）
 * - セッション・モニタリング（SessionMonitoringPanel, ホーム /, TEAM_LEADER / ADMIN）
 *
 * 参加・引き受け・割り当ての保存は書き込み操作のため実行しない。フォームを開いた
 * 状態までを撮影し、保存ボタンは押さない。ユーザー別の担当セッション展開も閲覧のみ。
 * 全画面を撮影できるよう Admin でログインする。クリックや待機は UI 差異で止まらない
 * よう防御的に .catch(() => {}) で握りつぶす。
 */
test('manual: 割り当て', async ({ page, loginAsAdmin }) => {
  // 待機を緩めた手順が多く、前提の要素が無い環境では合計が既定の 60 秒を超えるため延長する。
  test.setTimeout(180_000);
  const rec = new ManualRecorder(page, '割り当て', 'assignment');

  await loginAsAdmin(page);
  await page
    .getByRole('main', { name: '校閲セッション一覧' })
    .waitFor({ timeout: 30_000 })
    .catch(() => {});

  // 1. 割り当て済みセッション一覧（自分のタスク）
  await gotoInApp(page, './assigned');
  await page
    .getByRole('main', { name: '自分の割り当てセッション' })
    .waitFor({ timeout: 20_000 })
    .catch(() => {});
  await page
    .getByRole('list', { name: 'セッション一覧' })
    .waitFor({ timeout: 8_000 })
    .catch(() => {});
  await rec.capture({
    title: '割り当て済みセッション一覧（自分のタスク）',
    description:
      'メインナビゲーションの「自分のタスク」を開くと、自分に割り当てられたセッションだけが作成日時の新しい順に表示されます。ステータスフィルターで「未着手」「進行中」「完了」に絞り込め、「校閲画面を開く」から校閲を始められます。各行の担当表示には「自分が引き受け中」などの状態が出ます。前提条件: 自分に割り当てられたセッションがない場合は「校閲セッションがありません」と表示されます。',
    roles: ['REVIEWER', 'TEAM_LEADER', 'ADMIN'],
    fullPage: true,
    settleMs: 500,
  });

  // 2. 参加可能セッション一覧
  await gotoInApp(page, './joinable');
  await page
    .getByRole('main', { name: '参加可能なセッション' })
    .waitFor({ timeout: 20_000 })
    .catch(() => {});
  await page
    .getByRole('list', { name: 'セッション一覧' })
    .waitFor({ timeout: 8_000 })
    .catch(() => {});
  await rec.capture({
    title: '参加可能セッション一覧',
    description:
      'メインナビゲーションの「参加可能なセッション」には、自チームに割り当てられた未着手のセッションのうち、まだ参加していないものが表示されます。条件に合う行には「参加」ボタンが表示され、押すとそのセッションの担当に加わります（同じセッションに複数の Reviewer が参加できます）。この手順では参加操作は実行せず、一覧の見方だけを説明します。前提条件: 自チームに未着手で未参加のセッションがない場合は「校閲セッションがありません」と表示されます。Admin は未参加の未着手セッションがすべて表示されます。',
    roles: ['REVIEWER', 'TEAM_LEADER', 'ADMIN'],
    fullPage: true,
    settleMs: 500,
  });

  // 3. 担当者の割り当てフォーム（TEAM_LEADER 以上）。保存はしない。
  await gotoInApp(page, './');
  await page
    .getByRole('list', { name: 'セッション一覧' })
    .waitFor({ timeout: 20_000 })
    .catch(() => {});
  const firstSession = page
    .getByRole('list', { name: 'セッション一覧' })
    .getByRole('listitem')
    .first();
  await firstSession
    .getByRole('button', { name: '担当者を割り当て' })
    .click({ timeout: 5_000 })
    .catch(() => {});
  await firstSession
    .getByRole('radiogroup', { name: '割り当て先の種類' })
    .waitFor({ timeout: 5_000 })
    .catch(() => {});
  await firstSession.scrollIntoViewIfNeeded().catch(() => {});
  await rec.capture({
    title: 'セッションに担当者を割り当てる',
    description:
      'TeamLeader と Admin は、セッション一覧の各行にある「担当者を割り当て」ボタンで割り当てフォームを開けます。「チームに割り当て」または「ユーザーに割り当て」を選び、チーム（ユーザーの場合はさらにメンバー）を選択して「割り当てを保存」を押すと担当が設定されます。TeamLeader は自チームの範囲内、Admin は任意のチームとユーザーに割り当てできます。Reviewer にはこのボタンは表示されません。この手順ではフォームを開いた状態を示すだけで、保存は実行しません。前提条件: 一覧にセッションが 1 件以上あること。',
    roles: ['TEAM_LEADER', 'ADMIN'],
    fullPage: true,
    settleMs: 300,
  });

  // 4. セッション・モニタリング（セッション別）
  await page
    .getByRole('group', { name: '表示の切り替え' })
    .getByRole('button', { name: '割当・進捗' })
    .click({ timeout: 5_000 })
    .catch(() => {});
  await page
    .getByRole('table', { name: 'セッションの割当・進捗一覧' })
    .waitFor({ timeout: 15_000 })
    .catch(() => {});
  await rec.capture({
    title: 'セッション・モニタリング（セッション別）',
    description:
      'ホーム画面の「表示の切り替え」で「割当・進捗」を選ぶと、セッション・モニタリングが表示されます。「セッション別」では、セッションごとの割当チーム、割当ユーザー、参加人数、最終活動を一覧で確認できます。担当が決まっていないセッションには「未割当」、進行中のまま一定日数動きがないセッションには「滞留」のバッジが付きます。ステータス、チーム、Reviewer、「未割当のみ」「滞留のみ」で絞り込めます。各行の「進捗」を開くと Reviewer ごとの進捗が確認でき、「校閲」から校閲画面へ移動できます。Admin は全件、TeamLeader は自チームのみ表示されます。Reviewer にはこの切り替えは表示されません。',
    roles: ['TEAM_LEADER', 'ADMIN'],
    fullPage: true,
    settleMs: 500,
  });

  // 5. セッション・モニタリング（ユーザー別）
  await page
    .getByRole('tablist', { name: '割当・進捗の表示単位' })
    .getByRole('tab', { name: 'ユーザー別' })
    .click({ timeout: 5_000 })
    .catch(() => {});
  await page
    .getByRole('table', { name: 'ユーザー別の担当状況一覧' })
    .waitFor({ timeout: 15_000 })
    .catch(() => {});
  await rec.capture({
    title: 'セッション・モニタリング（ユーザー別）',
    description:
      '「ユーザー別」タブでは、ユーザーごとの担当数、進行中の件数、滞留の件数を一覧で確認できます。各行の「担当セッション」を開くと、そのユーザーが担当するセッションと進捗を確認できます。担当の偏りや滞留しているメンバーを見つけて、割り当ての見直しに使えます。閲覧のみの画面で、この画面から割り当てを変更することはありません。Admin は全ユーザー、TeamLeader は自チームのメンバーが対象です。',
    roles: ['TEAM_LEADER', 'ADMIN'],
    fullPage: true,
    settleMs: 500,
  });

  rec.flush();
});
