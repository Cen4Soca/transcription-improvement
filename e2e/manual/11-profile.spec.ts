import { test } from '../fixtures/auth.js';
import { ManualRecorder } from './manual-recorder.js';

/**
 * マニュアル・セクション「プロフィール」。
 *
 * プロフィール画面（/profile）の開き方と、表示言語（日本語 / English）の
 * 切替手順を説明する。全ロール共通の機能。
 *
 * 表示言語の変更はアカウントへ保存される書き込みであり、元に戻す操作も
 * 環境を汚すため、本シナリオでは切替を実行しない。画面の構成を撮影し、
 * 切替手順と言語決定の優先順位は説明文で示す。
 */
test('manual: プロフィール', async ({ page, loginAsReviewer }) => {
  const rec = new ManualRecorder(page, 'プロフィール', 'profile');

  // ログインしてホームを表示
  await loginAsReviewer(page);
  await page
    .getByTestId('nav-display-name')
    .waitFor({ timeout: 30_000 })
    .catch(() => {});

  // 1. ナビゲーションの表示名リンク
  await rec.capture({
    title: 'プロフィール画面を開く',
    description:
      'プロフィール画面はメニューには表示されません。画面右上（ナビゲーション右端）の、ログアウトボタンの隣にある自分の表示名のリンクをクリックすると開きます。表示名が未設定の場合、このリンクは表示されません。',
    roles: ['REVIEWER', 'TEAM_LEADER', 'ADMIN'],
    fullPage: false,
    settleMs: 300,
  });

  // 表示名リンクから /profile へ遷移
  await page
    .getByTestId('nav-display-name')
    .click()
    .catch(() => {});
  await page
    .getByRole('main', { name: 'プロファイル編集' })
    .waitFor({ timeout: 15_000 })
    .catch(() => {});

  // 2. プロフィール画面の全体構成
  await rec.capture({
    title: 'プロフィール画面の構成',
    description:
      '「プロファイル編集」画面では、表示名（最大100文字、必須）とメールアドレス（必須）を編集できます。メールアドレスを変更すると、次回以降のログインに使用するアドレスが変わります。変更があるときだけ「保存」ボタンが押せるようになります。',
    roles: ['REVIEWER', 'TEAM_LEADER', 'ADMIN'],
    settleMs: 500,
  });

  // 3. 表示言語の切替（画面説明のみ。切替は実行しない）
  await page
    .getByRole('heading', { name: '表示言語' })
    .scrollIntoViewIfNeeded()
    .catch(() => {});
  await page
    .getByLabel('言語')
    .first()
    .waitFor({ timeout: 10_000 })
    .catch(() => {});
  await rec.capture({
    title: '表示言語を切り替える',
    description:
      '「表示言語」のセレクタから「日本語」または「English」を選ぶと、画面の表示が即座に切り替わります。選択した言語はこのアカウントに保存され、次回以降のログインにも引き継がれます。表示言語は、プロフィールに保存された言語、この端末に保存された言語、ブラウザの言語、既定（日本語）の順に優先して決まります。',
    roles: ['REVIEWER', 'TEAM_LEADER', 'ADMIN'],
    settleMs: 300,
  });

  rec.flush();
});
