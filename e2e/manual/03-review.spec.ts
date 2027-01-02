import { test } from '../fixtures/auth.js';
import { SEEDED_MEDIA_SESSION_IDS } from '../helpers/ui-helper.js';
import { ManualRecorder, gotoInApp } from './manual-recorder.js';

/**
 * マニュアル・セクション「文字起こし校閲」。
 *
 * 校閲画面の全体構成、セグメント編集、音声同期再生、AI 修正候補、
 * レイアウト切り替え、修正後 Transcription のダウンロードを撮影する。seed のメディア紐付きセッション
 * （e2e-session-001: 音声 + 5 セグメント）へ直接遷移して撮る。
 *
 * AI 修正候補は外部 API（Bedrock / Comprehend）に依存しコスト・非決定性が
 * あるため、候補取得エンドポイントを固定レスポンスに差し替えて決定論的に撮影する。
 */

/** メディア紐付きセッション id（segments + 音声あり）。 */
const MEDIA_SESSION = SEEDED_MEDIA_SESSION_IDS[0]; // e2e-session-001

/** 撮影用の固定修正候補レスポンス。suggestions エンドポイントに注入する。 */
const STUB_SUGGESTIONS = {
  suggestions: [
    { text: '本日はお集まりいただきありがとうございます。', source: 'history' },
    { text: '本日はお集まり頂き誠にありがとうございます。', source: 'bedrock' },
    { text: '本日は御集まりいただき有難うございます。', source: 'comprehend' },
  ],
  hasExternalApiError: false,
};

/** 撮影用の固定ダウンロードレスポンス（JSON）。 */
const STUB_DOWNLOAD_JSON = {
  sessionName: 'e2e-session-001',
  exportedAt: '2025-01-01T00:00:00.000Z',
  segments: [
    { startTime: 0, endTime: 4.2, text: '本日はお集まりいただきありがとうございます。' },
  ],
};

/** 撮影用の固定ダウンロードレスポンス（SRT）。 */
const STUB_DOWNLOAD_SRT =
  '1\n00:00:00,000 --> 00:00:04,200\n本日はお集まりいただきありがとうございます。\n';

test('manual: 文字起こし校閲', async ({ page, loginAsAdmin }) => {
  // 待機を緩めた手順が多く、前提の要素が無い環境では合計が既定の 60 秒を超えるため延長する。
  test.setTimeout(180_000);
  const rec = new ManualRecorder(page, '文字起こし校閲', 'review');

  // 修正候補取得 API（GET /sessions/{id}/suggestions?...）を固定レスポンスに
  // 差し替える。本番 API を呼ばず、スクショを決定論的にするため。
  await page.route(/\/sessions\/[^/]+\/suggestions(\?.*)?$/, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(STUB_SUGGESTIONS),
    });
  });

  // 修正後 Transcription ダウンロード API（GET /sessions/{id}/download?format=...）を
  // 固定レスポンスに差し替える。実データ取得を避け、確定済みセグメントの有無に
  // 依存しないようにするため。ApiClient はエンベロープ無しで JSON / テキストをそのまま読む。
  await page.route(/\/sessions\/[^/]+\/download(\?.*)?$/, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const format = new URL(route.request().url()).searchParams.get('format');
    if (format === 'srt') {
      return route.fulfill({
        status: 200,
        contentType: 'text/plain; charset=utf-8',
        body: STUB_DOWNLOAD_SRT,
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(STUB_DOWNLOAD_JSON),
    });
  });

  // ログインして校閲画面へ遷移
  await loginAsAdmin(page);
  await gotoInApp(page, `./sessions/${MEDIA_SESSION}`);
  await page
    .getByRole('main', { name: '校閲画面' })
    .waitFor({ timeout: 30_000 })
    .catch(() => {});

  // 1. 校閲画面の全体構成
  await rec.capture({
    title: '校閲画面の全体構成',
    description:
      'セッションを開くと校閲画面が表示されます。左側（または上側）に文字起こしパネル、右側（または下側）にメディアパネルが並びます。文字起こしパネルにはセグメント（発話区間）が時系列で一覧表示され、メディアパネルで音声・動画を再生しながら校閲できます。',
    roles: ['REVIEWER', 'TEAM_LEADER', 'ADMIN'],
    settleMs: 500,
  });

  // セグメント一覧の先頭を取得
  const segments = page
    .getByRole('list', { name: '文字起こしセグメント一覧' })
    .getByRole('listitem');

  // 2. セグメントを選んで編集する
  await segments.first().click().catch(() => {});
  await page
    .getByLabel('編集テキスト')
    .first()
    .waitFor({ timeout: 10_000 })
    .catch(() => {});
  await rec.capture({
    title: 'セグメントを選んで編集する',
    description:
      '編集したいセグメントをクリックすると、そのセグメントが編集モードになり、テキスト入力欄が表示されます。選択中のセグメントはハイライト表示され、該当する再生位置にジャンプします。',
    roles: ['REVIEWER', 'TEAM_LEADER', 'ADMIN'],
    settleMs: 300,
  });

  // 3. AI 下書きが入力欄の初期値になる（表示の説明のみ。確定は実行しない）
  await page
    .getByRole('img', { name: 'AI の下書きあり' })
    .first()
    .scrollIntoViewIfNeeded({ timeout: 3_000 })
    .catch(() => {});
  await rec.capture({
    title: 'AI の下書きが入力欄に入る',
    description:
      '前提: AI 下書きの自動生成が有効な環境で、文字起こしの完了後に下書きが生成されたセグメントの場合です。下書きがあり、まだ確定されておらず自分の修正もないセグメントには、行に小さな「下書き」マーカーが表示されます（マウスを合わせると「AI の下書きがあります。編集を開始すると入力欄に入ります」と表示されます）。編集を開始すると、入力欄の初期値として下書きが入り、変更前のテキストは元のテキストのままです。内容を確認し、そのまま、または直して「確定」を押すと、はじめて修正として保存されます（下書きは確定するまで修正として扱われません）。下書きがないセグメントや、下書きの生成が無効な環境では「下書き」マーカーは表示されず、従来どおり元のテキストから手入力で編集します。この手順では確定を行わず、画面の説明のみです。',
    roles: ['REVIEWER', 'TEAM_LEADER', 'ADMIN'],
    fullPage: false,
    settleMs: 300,
  });

  // 4. 編集を確定する
  const textarea = page.getByLabel('編集テキスト').first();
  await textarea.fill('本日はお集まりいただきありがとうございます。').catch(() => {});
  await page
    .getByRole('button', { name: '編集を確定' })
    .first()
    .click()
    .catch(() => {});
  // 確定後は修正前／修正後が並んで表示される
  await page
    .getByLabel('修正後のテキスト')
    .first()
    .waitFor({ timeout: 10_000 })
    .catch(() => {});
  await rec.capture({
    title: '編集を確定する',
    description:
      'テキストを修正して「編集を確定」ボタンを押すと、修正内容が保存されます。確定後のセグメントには修正前のテキスト（取り消し線）と修正後のテキストが並べて表示され、どこを直したか一目で分かります。',
    roles: ['REVIEWER', 'TEAM_LEADER', 'ADMIN'],
    settleMs: 300,
  });

  // 5. 音声と同期して再生する
  await page
    .getByRole('region', { name: 'メディアプレイヤー' })
    .scrollIntoViewIfNeeded()
    .catch(() => {});
  await rec.capture({
    title: '音声と同期して再生する',
    description:
      'メディアプレイヤーの再生ボタンで音声・動画を再生できます。シークバーで任意の位置へ移動でき、再生速度（0.5〜2.0倍）も切り替えられます。再生位置に対応するセグメントは自動でハイライトされるため、聞きながら正確に校閲できます。',
    roles: ['REVIEWER', 'TEAM_LEADER', 'ADMIN'],
    settleMs: 300,
  });

  // 6. AI 修正候補を表示する
  await segments
    .first()
    .getByRole('button', { name: '修正候補を表示' })
    .click()
    .catch(() => {});
  await page
    .getByRole('dialog', { name: '修正候補' })
    .waitFor({ timeout: 10_000 })
    .catch(() => {});
  await rec.capture({
    title: 'AI 修正候補を表示する',
    description:
      'AI 下書きとは別に、各セグメントの電球アイコン（「修正候補を表示」ボタン）からも修正候補を確認できます。押すと「修正候補」ポップアップが開き、過去の修正履歴や AI（Bedrock・Comprehend）から生成された候補が最大 5 件表示されます。動画の画面内テキストや用語集を参照した候補では、根拠として「画面内テキストと用語集を参照しています」などが表示されます。候補から選ぶと入力欄に反映され、内容を確認して確定します。下書きが入っているセグメントでも、このボタンで別の候補に切り替えられます。候補が無い場合は「候補がありません」と表示され、「直接編集する」から手入力に切り替えられます。',
    roles: ['REVIEWER', 'TEAM_LEADER', 'ADMIN'],
    settleMs: 300,
  });
  // ポップアップを閉じてレイアウト撮影に備える
  await page.getByRole('dialog', { name: '修正候補' }).getByRole('button', { name: '閉じる' }).click().catch(() => {});

  // 7. セグメントを話者ごとに分割する（ダイアログを開くだけ。分割は実行しない）
  await segments
    .first()
    .getByRole('button', { name: 'このセグメントを話者ごとに分割' })
    .click({ timeout: 5_000 })
    .catch(() => {});
  await page
    .getByText('セグメントを分割')
    .first()
    .waitFor({ timeout: 5_000 })
    .catch(() => {});
  await rec.capture({
    title: 'セグメントを話者ごとに分割する',
    description:
      '前提: 編集できる状態のセッション（完了済みの読み取り専用セッションでは表示されません）。複数の話者の発話が 1 つのセグメントに混ざっているときは、セグメント行の「分割」ボタンで 2 つに分けられます。「セグメントを分割」ダイアログで、後半が始まる位置を本文のクリックでカーソル指定すると、「前半」「後半」が表示されます。再生位置がセグメントの範囲内なら再生位置で、範囲外なら文字位置から推定した時刻で分割されます。「後半の話者」を既存のラベルから選ぶか「新しい話者ラベル…」で入力し、「分割する」を押すと確定します。この手順ではダイアログを開くだけで、分割は実行しません。',
    roles: ['REVIEWER', 'TEAM_LEADER', 'ADMIN'],
    fullPage: false,
    settleMs: 300,
  });
  await page.getByRole('button', { name: 'キャンセル' }).first().click({ timeout: 3_000 }).catch(() => {});

  // 8. 分割を取り消す（分割済みセグメントがある場合のみボタンが表示される。取り消しは実行しない）
  await page
    .getByRole('button', { name: '分割を取り消して元のセグメントに戻す' })
    .first()
    .scrollIntoViewIfNeeded({ timeout: 3_000 })
    .catch(() => {});
  await rec.capture({
    title: '分割を取り消す',
    description:
      '前提: 分割によって作られたセグメントがあるときのみ表示されます。分割で作られたセグメントには「分割を取り消す」ボタンが表示され、押すと分割前の 1 つのセグメントに戻ります。取り消しに失敗した場合は、ボタンの横にエラーメッセージが表示されます。この手順では取り消しを実行せず、画面の説明のみです。',
    roles: ['REVIEWER', 'TEAM_LEADER', 'ADMIN'],
    fullPage: false,
    settleMs: 300,
  });

  // 9. フィラーセグメントの削除を多数決で確定する（検出・削除は実行しない）
  await page
    .getByRole('button', { name: 'フィラー（えーと等）だけのセグメントを検出する' })
    .scrollIntoViewIfNeeded({ timeout: 3_000 })
    .catch(() => {});
  await rec.capture({
    title: 'フィラーセグメントの削除を多数決で確定する',
    description:
      '前提: 編集できる状態のセッション。「えーと」などのフィラーだけのセグメントは、画面上部の「フィラーを検出」ボタンで AI に検出させると「フィラー候補」パネルに一覧表示されます。「はい」などの短い相づちが含まれていないか確認し、不要な候補はチェックを外して「選択を削除」を押します。個別のセグメントは行の「削除」ボタンでも削除できます。削除は 1 人で確定せず、修正の一種としてほかの Reviewer の判断と合わせて多数決（Consensus）で確定します。集まるまでは「削除（確定待ち）」と表示され、「削除を取り消す」で取り消せます。多数決で確定すると「削除（確定）」になり、「復元」は管理者・チームリーダーのみが行えます。この手順では検出も削除も実行せず、画面の説明のみです。',
    roles: ['REVIEWER', 'TEAM_LEADER', 'ADMIN'],
    fullPage: false,
    settleMs: 300,
  });

  // 10. 指示語を画面内テキストで補完する候補（画面の説明のみ）
  await page
    .getByRole('button', { name: '指示語を含むセグメント。画面上の語で補う候補を表示' })
    .first()
    .scrollIntoViewIfNeeded({ timeout: 3_000 })
    .catch(() => {});
  await rec.capture({
    title: '指示語を画面内テキストで補完する候補',
    description:
      '前提: 動画メディアで画面内テキストの抽出が完了していて、「これ」「それ」「あれ」などの指示語を含むセグメントがある場合です。該当セグメントには「指示語」バッジが表示され、押すと修正候補が開きます。候補には「画面の語で補完」と表示され、「画面上の語: 〇〇（「これ」の補完）」のように、どの画面上の語で補ったかが示されます。採用すると「これ（〇〇）」のように括弧付きで補完されます。画面内テキストが未抽出のメディアや音声のみのメディアでは、指示語の補完候補は表示されません。この手順では候補の採用は行わず、画面の説明のみです。',
    roles: ['REVIEWER', 'TEAM_LEADER', 'ADMIN'],
    fullPage: false,
    settleMs: 300,
  });

  // 11. 画面内テキストパネル（全ロールが閲覧できる。動画メディアのみ）
  await page
    .getByRole('region', { name: '画面内テキストパネル' })
    .scrollIntoViewIfNeeded({ timeout: 3_000 })
    .catch(() => {});
  await rec.capture({
    title: '画面内テキストパネルを確認する',
    description:
      '前提: 動画メディアのセッションのみです（音声のみのセッションや、メディアが削除済みのセッションには表示されません）。「画面内テキストパネル」には、再生位置に表示されている文字が一覧表示され、各行の「コピー」で校閲の入力に使えます。抽出が未処理・実行中・失敗のときは、その状態を示すメッセージが表示されます。この手順ではコピーや抽出の開始を行わず、画面の説明のみです。',
    roles: ['REVIEWER', 'TEAM_LEADER', 'ADMIN'],
    fullPage: false,
    settleMs: 300,
  });

  // 11b. 用語候補パネル（TEAM_LEADER 以上の動画のみ。開いて表示するだけ）
  await page
    .getByText('用語候補', { exact: true })
    .first()
    .click({ timeout: 3_000 })
    .catch(() => {});
  await page
    .getByRole('region', { name: '用語候補パネル' })
    .scrollIntoViewIfNeeded({ timeout: 3_000 })
    .catch(() => {});
  await rec.capture({
    title: '用語候補パネルを確認する',
    description:
      '前提: 動画メディアのセッションを、チームリーダーまたは管理者が開いた場合のみ表示されます（一般の Reviewer には表示されません）。「用語候補」を開くと、動画の画面に出ていた用語の候補が一覧されます。「登録先のチーム」を選んで「承認」すると、そのチームの用語集に登録され、AI の修正候補で正しい表記として使われます。「却下」や「編集」もできます。この手順では承認・却下・編集を行わず、画面の説明のみです。',
    roles: ['TEAM_LEADER', 'ADMIN'],
    fullPage: false,
    settleMs: 300,
  });

  // 12. レイアウトを切り替える
  await page
    .getByRole('button', { name: 'レイアウトを上下分割に切り替え' })
    .click()
    .catch(() => {});
  await page
    .getByRole('button', { name: 'レイアウトを左右分割に切り替え' })
    .waitFor({ timeout: 10_000 })
    .catch(() => {});
  await rec.capture({
    title: 'レイアウトを切り替える',
    description:
      '文字起こしパネルとメディアパネルの配置は、左右分割と上下分割を切り替えられます。画面サイズや作業スタイルに合わせて見やすいレイアウトを選んでください。',
    roles: ['REVIEWER', 'TEAM_LEADER', 'ADMIN'],
    settleMs: 300,
  });

  // 13. 修正後 Transcription をダウンロードする
  // 手順 6 で上下分割に切り替わっているため、左右分割に戻してから撮影する
  await page
    .getByRole('button', { name: 'レイアウトを左右分割に切り替え' })
    .click({ timeout: 5_000 })
    .catch(() => {});
  const downloadSection = page.locator('div[aria-label="Transcription ダウンロード"]');
  await downloadSection
    .scrollIntoViewIfNeeded({ timeout: 5_000 })
    .catch(() => {});
  // 形式選択の UI が伝わるよう SRT を選択した状態にする（JSON / SRT 両方が写る）
  await downloadSection
    .getByLabel('SRT')
    .check({ timeout: 5_000 })
    .catch(() => {});
  await rec.capture({
    title: '修正後 Transcription をダウンロードする',
    description:
      '校閲画面下部の「修正後 Transcription ダウンロード」で、ダウンロード形式（JSON または SRT）を選んで「ダウンロード」ボタンを押すと、修正後の文字起こしをファイルとして取得できます。JSON は分析やほかのシステムでの再利用に、SRT は字幕ツールや動画編集ソフトでの利用に向いています。ファイル名は「セッション名_日付.拡張子」（例: e2e-session-001_20250101.srt）になります。確定済みのセグメントがまだ無い場合は、エラーメッセージが表示されダウンロードされません。',
    roles: ['REVIEWER', 'TEAM_LEADER', 'ADMIN'],
    fullPage: false,
    settleMs: 300,
  });

  rec.flush();
});
