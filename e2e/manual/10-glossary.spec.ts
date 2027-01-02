import { test } from '../fixtures/auth.js';
import type { Page, Route } from '@playwright/test';
import { ManualRecorder } from './manual-recorder.js';
/**
 * マニュアル・セクション「用語集」。
 *
 * 用語集画面（/glossary）の閲覧は全ロール共通。用語の追加・編集・削除、CSV の取り込みと
 * 書き出しは TEAM_LEADER / ADMIN のみ（GlossaryPage の canManage）。
 *
 * 前提: Admin でログインして撮影する（画面は TEAM_LEADER と共通）。
 * 読み取り系 API（GET /me/teams、GET /glossary）を page.route で固定し、用語の一覧と
 * 各ボタンを決定論的に表示する。書き込み操作（用語の追加・削除、CSV の取り込み）と
 * CSV の書き出しは実行せず、画面の説明だけを記録する。
 * 全操作は防御的に .catch で握りつぶし、撮影が止まらないようにする。
 */
const MOCK_TEAM_ID = 'e2e-mock-team-001';
/** 用語集画面の読み取り系 API を固定する。 */
async function stubGlossaryApis(page: Page): Promise<void> {
  await page.route(/\/me\/teams$/, (route: Route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: [{ teamId: MOCK_TEAM_ID, name: 'E2E モックチーム' }] }),
    })
  );
  await page.route(/\/glossary(\?.*)?$/, (route: Route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const now = '2024-01-01T00:00:00.000Z';
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        data: {
          teams: [{ teamId: MOCK_TEAM_ID, name: 'E2E モックチーム' }],
          terms: [
            {
              teamId: MOCK_TEAM_ID,
              termKey: 'term-1',
              term: 'Amazon Transcribe',
              reading: 'アマゾン トランスクライブ',
              category: 'サービス名',
              note: '音声認識サービス',
              source: 'MANUAL',
              approvedBy: 'x',
              createdAt: now,
              updatedAt: now,
            },
            {
              teamId: MOCK_TEAM_ID,
              termKey: 'term-2',
              term: 'CloudFront',
              reading: 'クラウドフロント',
              category: 'サービス名',
              source: 'CSV',
              approvedBy: 'x',
              createdAt: now,
              updatedAt: now,
            },
            {
              teamId: MOCK_TEAM_ID,
              termKey: 'term-3',
              term: '署名付き URL',
              source: 'SCREEN',
              approvedBy: 'x',
              createdAt: now,
              updatedAt: now,
            },
          ],
        },
      }),
    });
  });
}
test('manual: 用語集', async ({ page, loginAsAdmin }) => {
  const rec = new ManualRecorder(page, '用語集', 'glossary');
  await stubGlossaryApis(page);
  await loginAsAdmin(page);
  // ナビゲーションの「用語集」メニューから画面へ遷移する。
  await page
    .getByRole('menuitem', { name: '用語集' })
    .click()
    .catch(() => {});
  await page.waitForURL(/\/glossary/, { timeout: 30_000 }).catch(() => {});
  // 1. 用語集の一覧
  await page
    .getByRole('table', { name: '用語の一覧' })
    .waitFor({ timeout: 10_000 })
    .catch(() => {});
  await rec.capture({
    title: '用語集の一覧を見る',
    description:
      'ナビゲーションの「用語集」メニューから、チームごとの用語集を開きます。チームを選ぶと、そのチームの用語が「用語」「読み」「カテゴリ」「メモ」「出典」の列で一覧表示され、件数も確認できます。出典は「画面内テキスト」「CSV」「手動」のいずれかです。用語集は AI が修正候補を作るときに正しい表記として使われます。この画面の閲覧は全ロールが利用できます。Reviewer には用語の追加・編集・削除と CSV の操作が表示されず、「チームリーダー以上のみ行えます」という注記が出ます。この手順は、所属チームがあり、用語が登録されている状態を前提としています。',
    roles: ['REVIEWER', 'TEAM_LEADER', 'ADMIN'],
    settleMs: 500,
  });
  // 2. CSV の取り込み（説明のみ。ファイル選択・取り込みは実行しない）
  await page
    .getByRole('heading', { name: 'CSV で一括登録' })
    .scrollIntoViewIfNeeded()
    .catch(() => {});
  await page
    .getByRole('button', { name: '取り込む' })
    .waitFor({ timeout: 10_000 })
    .catch(() => {});
  await rec.capture({
    title: 'CSV で用語を一括登録する',
    description:
      '「CSV で一括登録」では、CSV ファイルから用語をまとめて登録できます。列は term（必須）、reading、category、note で、1行目はヘッダーにして UTF-8 で保存してください。「CSV ファイルを選択」でファイルを選び、「取り込む」を押すと取り込みます。すでにある用語は、読み・カテゴリ・メモが CSV の値で置き換わります。取り込み後は「登録 ◯ 件、更新 ◯ 件、変更なし ◯ 件、重複 ◯ 件、失敗 ◯ 件」の集計と、行ごとの結果が表示されます。「登録・更新されなかった行だけを表示する」で、重複や失敗の行と理由だけに絞れます。この機能は TeamLeader と Admin のみ利用できます。マニュアルの撮影では、取り込みは実行せず画面の説明だけを記録しています。',
    roles: ['TEAM_LEADER', 'ADMIN'],
    settleMs: 300,
  });
  // 3. CSV の書き出し（説明のみ。ボタンは押さない）
  await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
  await page
    .getByRole('button', { name: 'CSV を書き出す' })
    .waitFor({ timeout: 10_000 })
    .catch(() => {});
  await rec.capture({
    title: '用語集を CSV で書き出す',
    description:
      '画面右上の「CSV を書き出す」を押すと、選択中のチームの用語集を CSV ファイルとしてダウンロードできます。バックアップや、他のチームへ用語を移すときに使えます。書き出した CSV は、取り込みと同じ列の形式です。その隣の「用語を追加」では、1件ずつ手入力で用語を登録できます。これらは TeamLeader と Admin のみ利用できます。マニュアルの撮影では、書き出しと用語の追加・削除は実行せず画面の説明だけを記録しています。',
    roles: ['TEAM_LEADER', 'ADMIN'],
    fullPage: false,
    settleMs: 300,
  });
  rec.flush();
});
