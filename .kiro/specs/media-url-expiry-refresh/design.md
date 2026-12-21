# Bugfix Design: 署名付きメディアURLの有効期限切れによる読み込み失敗

## Overview

校閲画面のメディアURL（S3 presigned、有効期限300秒）は、画面を開いたときに1回しか取得されない。5分を過ぎるとセグメントクリックによるシーク（Range リクエスト）が403になり、`MediaPlayer` がエラー状態に固定される。

修正方針は次の3点である。

1. **先回り取得**: 現在のURLの残り有効期間が60秒以下になった時点で新しいURLを取得して保持する。取得だけを早めに行い、差し替えは行わない。
2. **差し替えの時機を限定**: 差し替えは「一時停止中」「シーク直前」に限る。再生中はシークを伴わない限り差し替えない（`src` の変更は再読み込みを伴い、再生が途切れるため）。
3. **エラー時再取得（実装済み）**: 読み込みエラーが起きたら、再生位置・状態・速度を保存してURLを1回再取得し、復元する。失敗が続く場合はエラーを表示して止まる。

有効期限（300秒）とバックエンドは変更しない。

### 主要な判断

| 判断 | 選択 | 理由 |
|------|------|------|
| 有効期限を延ばす | しない | URL漏えい時の影響が増える |
| 先回り取得の時機 | 残り60秒 | 取得（API + Lambda コールドスタート）とバックグラウンドタブのタイマー遅延を吸収する。10秒では短い |
| シーク直前の安全マージン | 残り10秒 | 保持URLがない場合に、シーク前に同期取得へ切り替える閾値 |
| 差し替え後のURLの保持場所 | `MediaPlayer` 内部の `activeUrl` | 先回り取得したURLを `App` の state に入れると、再生中でも即座に `src` が変わってしまう |
| 判定ロジック | 純粋関数に分離 | DOM とタイマーなしで性質を検証できる |
| 期限の基準 | サーバーが返す `expiresAt` | クライアント時計のずれはマージンとエラー時再取得で吸収する |

## Glossary

| 用語 | 意味 |
|------|------|
| 署名付きURL | `GET /sessions/{sessionId}/media-url` が返す S3 presigned URL。有効期限は300秒 |
| 先回り取得 | 有効期限前に新しいURLを取得して保持すること。プレイヤーへの適用（差し替え）とは別の操作 |
| 差し替え | プレイヤーの `src` を新しいURLに置き換えること。再読み込みを伴い、再生が途切れる |
| エラー時再取得 | 読み込みエラー発生後にURLを1回だけ再取得して復旧する処理（実装済み） |
| 残り有効期間 | `expiresAt` から現在時刻を引いた秒数 |

## Bug Details

### Bug Condition

校閲画面を開いてから署名付きURLの有効期限（300秒）を過ぎ、その後にプレイヤーが新しい Range リクエストを送ると発生する。セグメントクリックによるシークが典型だが、再生中のバッファ再取得でも起こり得る。

```
FUNCTION isBugCondition(X)
  INPUT: X = { 画面を開いてからの経過秒数, 操作 }
  RETURN X.経過秒数 > 300
         AND X.操作 が新しい Range リクエストを発生させる（シーク、バッファ再取得）
END FUNCTION
```

### Examples

- 校閲画面を開き、6分間セグメントを修正した後にセグメントをクリックする。シークが403になり、「メディアの読み込みに失敗しました」と表示されて固定される。
- 校閲画面を開いたまま5分以上離席して戻り、セグメントをクリックする。同じエラーになる。
- 画面を開いて2分後にセグメントをクリックする。URLが有効なので正常に再生される（欠陥に当たらない）。

## Expected Behavior

[bugfix.md](bugfix.md) の 2.1〜2.10 に従う。要点は次のとおり。

- 残り60秒以下で新URLを取得して保持する。
- 差し替えは一時停止中またはシーク直前に行い、位置と再生速度を保つ。
- 先回りが間に合わなかった場合、または取得に失敗した場合は、エラー時再取得で1回だけ復旧する。それでも失敗するときはエラーを表示する。

## Hypothesized Root Cause

調査（`App.tsx`、`MediaPlayer.tsx`、`media-service.ts`）で確認した原因は次のとおり。

1. `ReviewPageWrapper` が `getMediaUrl` を画面表示時に1回だけ呼び、以後URLを更新しない。
2. バックエンドは有効期限300秒のURLを返す（`SIGNED_URL_EXPIRATION_SECONDS = 300`）。
3. `MediaPlayer` は `preload: 'metadata'` のため、メタデータ取得後のシーク時に新しい Range リクエストが発生し、失効URLでは403になる。
4. `MediaPlayer` は `error` イベントで `hasError` を立てるだけで、復旧手段がなかった（エラー時再取得の追加前）。

## Fix Implementation

### Changes Required

1. `frontend/src/utils/media-url-expiry.ts`（新規）: 時機の判定と復旧状態遷移を純粋関数として実装する。
2. `frontend/src/components/MediaPlayer.tsx`: `activeUrl` の内部保持、先回り取得、差し替え、`visibilitychange` 対応、再生速度の復元を追加する。エラー時再取得を `recoveryReducer` に置き換える。
3. `frontend/src/App.tsx`: `handleRefreshMediaUrl` を state 更新なしで `{ url, expiresAt }` を返すようにし、初回の `expiresAt` を保持して渡す。
4. `frontend/src/pages/ReviewPage.tsx`: `mediaUrlExpiresAt` を追加し、`onRefreshMediaUrl` の型を変更する。

### 既存実装の不足（今回あわせて修正）

エラー時再取得は実装済みだが、次の点が不足している。

- 再読み込み後に**再生速度が復元されない**。HTML 仕様では `load()` / `src` 変更で `playbackRate` が `defaultPlaybackRate` に戻る。
- URL の更新を `App` の `mediaUrl` state 経由で行っているため、先回り取得にそのまま流用すると再生中でも `src` が変わる。

## Architecture

```mermaid
flowchart TD
    A[校閲画面を開く: media-url 取得] --> B[MediaPlayer: activeUrl と expiresAt を保持]
    B --> C{タイマー: 残り60秒以下?}
    C -- いいえ --> C
    C -- はい --> D[onRefreshUrl で新URL取得 → pendingUrl に保持]
    D -- 失敗 --> E[30秒後に再試行]
    E --> D
    D -- 成功 --> F{一時停止中?}
    F -- はい --> G[位置・速度を保って activeUrl を差し替え]
    F -- 再生中 --> H[保持して待機]
    H --> I{pause または seekTo}
    I -- pause --> G
    I -- seekTo --> J[decideSeekAction]
    J -- swap-pending --> K[差し替え後にシーク先へ位置合わせ]
    J -- refresh-then-swap --> L[取得してから差し替え、シーク先へ位置合わせ]
    J -- seek-only --> M[そのままシーク]
    N[error イベント] --> O[recoveryReducer]
    O -- refresh --> P[位置・状態・速度を保存して1回再取得 → 復元]
    O -- show-error --> Q[エラー表示]
```

`visibilitychange`（タブ復帰、スリープ復帰を含む）でも残り有効期間を再評価し、条件を満たせば先回り取得を開始する。

## Components and Interfaces

### 1. 純粋関数: `frontend/src/utils/media-url-expiry.ts`（新規）

```typescript
export const PREFETCH_LEAD_SECONDS = 60;      // 先回り取得を開始する残り秒数
export const SEEK_SAFETY_MARGIN_SECONDS = 10; // シーク直前に同期取得へ切り替える残り秒数
export const PREFETCH_RETRY_INTERVAL_MS = 30_000;

/** 有効期限までの残り秒数（負値あり） */
export function remainingSeconds(expiresAt: string, nowMs: number): number;

/** 先回り取得を開始するまでの待ち時間（ms）。残り60秒以下なら 0 */
export function prefetchDelayMs(remainingSec: number): number;

export type IdleAction = 'swap' | 'none';
/** 一時停止/保持URL取得時の差し替え判定。再生中は常に 'none' */
export function decideIdleAction(input: { isPlaying: boolean; hasPending: boolean }): IdleAction;

export type SeekAction = 'swap-pending' | 'refresh-then-swap' | 'seek-only';
/** シーク要求時の判定 */
export function decideSeekAction(input: { remainingSec: number; hasPending: boolean }): SeekAction;

export type RecoveryState = { attempted: boolean };
export type RecoveryEvent = 'load-error' | 'refresh-failed' | 'metadata-loaded';
export type RecoveryEffect = 'refresh' | 'show-error' | 'none';
/** 読み込みエラー時の復旧状態遷移。再取得は metadata-loaded の間に高々1回 */
export function recoveryReducer(
  state: RecoveryState,
  event: RecoveryEvent,
): { state: RecoveryState; effect: RecoveryEffect };
```

判定規則:

- `prefetchDelayMs(r) = max(0, r - 60) * 1000`
- `decideIdleAction`: `!isPlaying && hasPending` のとき `'swap'`、それ以外は `'none'`
- `decideSeekAction`: `hasPending` なら `'swap-pending'`。保持なしで `remainingSec <= 10` なら `'refresh-then-swap'`。それ以外は `'seek-only'`
- `recoveryReducer`:
  - `load-error` かつ `attempted=false` → `attempted=true`、effect `refresh`
  - `load-error` かつ `attempted=true` → effect `show-error`
  - `refresh-failed` → effect `show-error`
  - `metadata-loaded` → `attempted=false`、effect `none`

### 2. `MediaPlayer.tsx`（変更）

props の変更:

```typescript
export interface MediaPlayerProps {
  mediaUrl: string | null;                 // 初期URL（変更時は activeUrl を置き換える）
  mediaUrlExpiresAt?: string | null;       // 追加: 初期URLの有効期限（ISO 8601）
  onRefreshUrl?: () => Promise<{ url: string; expiresAt: string } | null>; // 戻り値を変更
  // 以下は既存のまま
}
```

内部状態:

| 名前 | 種類 | 内容 |
|------|------|------|
| `activeUrl` / `activeExpiresAt` | state | `<audio>` / `<video>` の `src` に使うURLと期限 |
| `pendingRef` | ref | 先回り取得済みで未適用の `{ url, expiresAt }` |
| `resumeRef` | ref | 差し替え後に復元する `{ time, wasPlaying, playbackRate }` |
| `recoveryRef` | ref | `RecoveryState` |
| `prefetchTimerRef` | ref | 先回り取得のタイマー |

処理:

- **先回り取得**: `activeExpiresAt` が変わるたびにタイマーを張り直す。待ち時間は `prefetchDelayMs`。実行時に `onRefreshUrl` を呼び、成功なら `pendingRef` に保持して `decideIdleAction` を評価する。失敗なら `PREFETCH_RETRY_INTERVAL_MS` 後に再試行し、期限を過ぎたら再試行をやめる（以降はエラー時再取得に任せる）。エラーは表示しない。
- **差し替え `applyUrl(next, resume)`**: `resumeRef` に位置・再生状態・再生速度を保存し、`activeUrl` / `activeExpiresAt` を更新して `pendingRef` を空にする。URL文字列が同一なら `load()` を明示的に呼ぶ。`loadedmetadata` で `currentTime`、`playbackRate`、再生状態を復元する。
- **一時停止時**: `pause` イベントと先回り取得の完了時に `decideIdleAction` を評価し、`'swap'` なら現在位置を保って差し替える。
- **シーク時**（`seekTo` の変化）: `decideSeekAction` を評価する。
  - `swap-pending`: シーク先を位置として `applyUrl`（再生中だったなら再生を再開する）
  - `refresh-then-swap`: `onRefreshUrl` を `await` し、成功なら `applyUrl`。失敗なら通常のシークにフォールバックし、読み込みエラーが出れば復旧処理に入る
  - `seek-only`: 従来どおり `currentTime` を設定
- **読み込みエラー**: `recoveryReducer('load-error')` の effect に従う。`refresh` なら位置・状態・速度を保存して `onRefreshUrl` を呼び、成功なら `applyUrl`。失敗なら `recoveryReducer('refresh-failed')` により `show-error`。
- **`visibilitychange`**: 可視になったとき、`remainingSeconds` を再評価して先回り取得のタイマーを張り直す（残り60秒以下なら即時）。

### 3. `App.tsx`（変更）

`handleRefreshMediaUrl` は `setMediaUrl` を呼ばず、`{ url, expiresAt }` を返すだけにする。初回取得時は `mediaUrlExpiresAt` も state に保持して `ReviewPage` → `MediaPlayer` に渡す。

### 4. `ReviewPage.tsx`（変更）

`mediaUrlExpiresAt` を props に追加して `MediaPlayer` に渡す。`onRefreshMediaUrl` の型を `() => Promise<{ url: string; expiresAt: string } | null>` に変更する。

## Data Models

```typescript
interface MediaUrlInfo {
  url: string;
  expiresAt: string; // ISO 8601。バックエンドの GET /sessions/{sessionId}/media-url の data.expiresAt
}

interface ResumeState {
  time: number;        // 秒
  wasPlaying: boolean;
  playbackRate: number;
}
```

API（`GET /sessions/{sessionId}/media-url`）の変更はない。

## Error Handling

| 状況 | 挙動 |
|------|------|
| 先回り取得の失敗 | 現URLを使い続け、エラー非表示。30秒間隔で期限まで再試行 |
| 期限超過後に読み込みエラー | `recoveryReducer` により1回再取得、位置・状態・速度を復元 |
| 再取得の失敗（403/404 等） | 読み込みエラーを表示。以降の再取得はしない |
| 再取得したURLでも読み込みエラー | 読み込みエラーを表示。ループしない |
| シーク時の同期取得に失敗 | 通常のシークにフォールバック。読み込みエラーが出れば復旧処理に入る |
| 差し替え後の自動再生がブロックされた | 一時停止状態のままにする（エラーにはしない） |
| クライアントとサーバーの時計のずれ | 60秒/10秒のマージンで吸収。吸収できない場合はエラー時再取得が受ける |
| 再生を継続したまま期限を超過（シークなし） | 既に確立した接続の再生は続く。新しい Range リクエストが失敗した場合は、エラー時再取得で復旧する |

## Testing Strategy

プロパティベーステストは、DOM に依存しない純粋関数（`media-url-expiry.ts`）に適用する。プレイヤーの統合挙動はタイマーと DOM のイベントを使う example テストで確認する。

### Fix Checking と Preservation Checking

- **Fix Checking**: 失効条件（`isBugCondition`）を満たす入力で、修正後に復旧することを確認する。具体的には、失効後のシーク（保持URLなし）、先回りの失敗、エラー時再取得の成功/失敗である。修正前のコードで失敗する探索テストを最初に書く。
- **Preservation Checking**: 失効条件を満たさない入力（有効期間が十分、通常の再生操作、初回取得失敗、メディア削除済み）の挙動が変わらないことを確認する。修正前のコードで通る回帰テストを先に書く。

### プロパティベーステスト（fast-check、各 `numRuns: 100`）

`frontend/src/utils/media-url-expiry.property.test.ts` に配置する。

### 単体テスト（Vitest + React Testing Library + vitest-axe）

`MediaPlayer.test.tsx` に追加する。`HTMLMediaElement.prototype.load` / `play` はスタブし、`vi.useFakeTimers()` で時刻を制御する。

- 残り60秒でタイマーが発火し、`onRefreshUrl` が1回呼ばれ、`src` は変わらない（2.1、3.5）
- 一時停止中に新URLを取得すると `src` が差し替わり、位置と再生速度が復元される（2.2）
- 再生中は取得後も `src` が変わらず、`pause` で差し替わる（2.5）
- 再生中にシークすると、保持URLがあれば差し替えてシーク先に合わせ、再生を再開する（2.3、2.5）
- 保持なし・残り10秒以下のシークで、取得してから差し替える（2.4）
- `visibilitychange` で再評価され、期限が近ければ取得する（2.6）
- 先回り取得の失敗でエラーが表示されず、30秒後に再試行される（2.7）
- エラー時再取得で位置・状態・速度が復元される（2.8）
- 再取得失敗、再取得後の再失敗でエラーが表示され、再取得は繰り返されない（2.9）
- メタデータ読み込み後に再び1回再取得できる（2.10）
- 有効期間が十分なときは `onRefreshUrl` が呼ばれない（3.5）
- 既存テスト（再生、シーク、速度、Space、アクセシビリティ）が通る（3.3）
- 初回取得失敗の理由表示とメディア削除済みの表示が従来どおり（3.2、3.4）
- 全テストで `expect(container).toHaveNoViolations()`

### 回帰テスト

バックエンドは変更しないため、既存のバックエンドテストを実行して通ることを確認する（3.1）。

## Correctness Properties

### Property 1: 先回り取得の待ち時間

*For any* 残り秒数 `r`、`prefetchDelayMs(r)` は `r <= 60` のとき 0、`r > 60` のとき `(r - 60) * 1000` に等しい。また `r` が大きいほど待ち時間は短くならない（単調非減少）。

**Validates: Requirements 2.1, 3.5**

### Property 2: 再生中は差し替えない

*For any* `isPlaying` と `hasPending` の組合せ、`decideIdleAction` は `isPlaying=true` のとき常に `'none'` を返し、`isPlaying=false` かつ `hasPending=true` のときに限り `'swap'` を返す。

**Validates: Requirements 2.2, 2.5**

### Property 3: シーク時の判定の網羅性

*For any* 残り秒数と保持有無、`decideSeekAction` は次のとおり一意に決まる。保持ありなら `'swap-pending'`。保持なしで残り10秒以下なら `'refresh-then-swap'`。保持なしで残り10秒超なら `'seek-only'`。

**Validates: Requirements 2.3, 2.4**

### Property 4: エラー時再取得は成功ロードの間に高々1回

*For any* `load-error` / `refresh-failed` / `metadata-loaded` のイベント列、`recoveryReducer` が `'refresh'` を返す回数は、連続する `metadata-loaded` の間で高々1回である。また、`metadata-loaded` の後の最初の `load-error` は常に `'refresh'` を返す。

**Validates: Requirements 2.8, 2.9, 2.10**
