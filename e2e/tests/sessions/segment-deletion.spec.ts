import { test, expect } from '../../fixtures/auth.js';
import { SEEDED_MEDIA_SESSION_IDS } from '../../helpers/ui-helper.js';

/**
 * セグメント削除（フィラー対応）の校閲画面テスト。
 *
 * 1 人の Reviewer（Admin）で確認できる範囲を対象にする:
 *  - 削除は自分の画面で即座に非表示になり、再読み込みしても保たれる（Correction の再生）
 *  - 「削除済みを表示」で確定待ちとして確認し、取り消せる
 *  - 複数選択して一括削除できる
 *
 * 3 名の Reviewer が削除に投票して Consensus が確定する流れ（ダウンロードからの除外、
 * TeamLeader による復元）は、非同期の EventBridge 集約に依存するためバックエンドの
 * 単体・プロパティテストで検証している。
 *
 * 各テストは終了時に自分の削除を取り消して、seed データを元の見え方に戻す。
 */
const MEDIA_SESSION = SEEDED_MEDIA_SESSION_IDS[0]; // e2e-session-001: mp3 + 5 segments

type Page = import('@playwright/test').Page;

const SEGMENT_LIST = '文字起こしセグメント一覧';
const SHOW_DELETED = '削除済みのセグメントを表示する';

async function openReview(page: Page, login: (p: Page) => Promise<void>) {
  await login(page);
  await page.goto(`./sessions/${MEDIA_SESSION}`);
  await expect(page.getByRole('main', { name: '校閲画面' })).toBeVisible();
  await expect(
    page.getByRole('list', { name: SEGMENT_LIST }).getByRole('listitem').first()
  ).toBeVisible();
}

/** 削除済みを表示し、確定待ちの行をすべて取り消す（後始末）。 */
async function undoAllPendingDeletes(page: Page) {
  const toggle = page.getByRole('checkbox', { name: SHOW_DELETED });
  if (!(await toggle.isVisible())) return;
  await toggle.check();
  const undo = page.getByRole('button', { name: '削除を取り消す' });
  while ((await undo.count()) > 0) {
    await undo.first().click();
    await page.waitForTimeout(300);
  }
}

test.describe('セグメント削除', () => {
  test.beforeEach(async ({ page, loginAsAdmin }) => {
    await openReview(page, loginAsAdmin);
  });

  test.afterEach(async ({ page }) => {
    await undoAllPendingDeletes(page);
  });

  test('削除すると一覧から消え、再読み込みしても非表示のまま', async ({ page }) => {
    const items = page.getByRole('list', { name: SEGMENT_LIST }).getByRole('listitem');
    const before = await items.count();
    const target = items.first();
    const targetId = await target.getAttribute('data-segment-id');
    expect(targetId).toBeTruthy();

    await target.getByRole('button', { name: 'このセグメントを削除' }).click();

    await expect(items).toHaveCount(before - 1);
    await expect(page.locator(`[data-segment-id="${targetId}"]`)).toHaveCount(0);

    // 自分の削除は Correction として保存されており、再読み込み後も反映される
    await page.reload();
    await expect(page.getByRole('main', { name: '校閲画面' })).toBeVisible();
    await expect(items).toHaveCount(before - 1);
    await expect(page.locator(`[data-segment-id="${targetId}"]`)).toHaveCount(0);
  });

  test('「削除済みを表示」で確定待ちとして確認し、削除を取り消せる', async ({ page }) => {
    const items = page.getByRole('list', { name: SEGMENT_LIST }).getByRole('listitem');
    const before = await items.count();
    const targetId = await items.first().getAttribute('data-segment-id');

    await items.first().getByRole('button', { name: 'このセグメントを削除' }).click();
    await expect(items).toHaveCount(before - 1);

    await page.getByRole('checkbox', { name: SHOW_DELETED }).check();
    const row = page.locator(`[data-segment-id="${targetId}"]`);
    await expect(row).toContainText('削除（確定待ち）');
    // 削除済みの行からは再度の削除・編集を始められない
    await expect(row.getByRole('button', { name: 'このセグメントを削除' })).toHaveCount(0);

    await row.getByRole('button', { name: '削除を取り消す' }).click();

    // 削除済みが無くなるとトグルも消え、元の行数に戻る
    await expect(page.getByRole('checkbox', { name: SHOW_DELETED })).toHaveCount(0);
    await expect(items).toHaveCount(before);
    await expect(page.locator(`[data-segment-id="${targetId}"]`)).toBeVisible();
  });

  test('複数選択して一括削除できる', async ({ page }) => {
    const items = page.getByRole('list', { name: SEGMENT_LIST }).getByRole('listitem');
    const before = await items.count();

    const boxes = page.getByRole('checkbox', { name: 'このセグメントを選択' });
    await boxes.nth(0).check();
    await boxes.nth(1).check();
    await expect(page.getByText('2 件選択中')).toBeVisible();

    await page.getByRole('button', { name: '選択したセグメントを削除' }).click();

    await expect(items).toHaveCount(before - 2);
    // 削除が済むと選択は空になり、一括操作バーは消える
    await expect(page.getByRole('toolbar', { name: 'セグメントの一括操作' })).toHaveCount(0);
  });

  test('Shift+クリックで範囲選択し、選択を解除できる', async ({ page }) => {
    const boxes = page.getByRole('checkbox', { name: 'このセグメントを選択' });
    test.skip((await boxes.count()) < 3, 'seed のセグメントが 3 件未満');

    await boxes.nth(0).click();
    await boxes.nth(2).click({ modifiers: ['Shift'] });
    await expect(page.getByText('3 件選択中')).toBeVisible();

    await page.getByRole('button', { name: '選択を解除' }).click();
    await expect(page.getByRole('toolbar', { name: 'セグメントの一括操作' })).toHaveCount(0);
  });

  test('フィラー検出ボタンが表示される（Admin）', async ({ page }) => {
    await expect(
      page.getByRole('button', { name: 'フィラー（えーと等）だけのセグメントを検出する' })
    ).toBeVisible();
  });
});
