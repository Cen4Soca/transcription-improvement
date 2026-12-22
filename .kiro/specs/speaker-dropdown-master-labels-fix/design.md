# Speaker Dropdown Master Labels Fix Bugfix Design

## Overview

話者管理で追加した話者ラベルが、セグメントの話者プルダウンに表示されない不具合を修正する。

原因は、プルダウンの選択肢の算出元が話者管理パネルと異なることである。

| 箇所 | 選択肢の算出 | マスタ（`speakerLabels`）を含むか |
|------|--------------|-----------------------------------|
| `SpeakerLabelManager` | `mergeSpeakerLabels(segments, masterLabels)` | 含む |
| `TranscriptionEditor` → `SegmentEditor` → プルダウン | `getUniqueSpeakerLabels(segments)` | 含まない |

`ReviewPage` は `masterSpeakerLabels` を保持して `SpeakerLabelManager` には渡しているが、`TranscriptionEditor` には渡していない。このため、どのセグメントにも割り当てられていないマスタ上のラベルはプルダウンに現れない。

修正方針は、既存の `mergeSpeakerLabels` をプルダウンでも使い、選択肢の算出を話者管理パネルと一本化することである。バックエンド、API、データモデルは変更しない。`POST /sessions/{id}/speaker-labels` はマスタを正しく保存し、セッション詳細の取得でも返している。

```mermaid
flowchart LR
  App["App.tsx<br/>masterSpeakerLabels state"] --> RP["ReviewPage"]
  RP -->|masterLabels| SLM["SpeakerLabelManager<br/>mergeSpeakerLabels"]
  RP -->|masterSpeakerLabels (追加)| TE["TranscriptionEditor<br/>mergeSpeakerLabels (修正)"]
  TE -->|availableSpeakerLabels| SE["SegmentEditor"]
  SE --> SLE["SpeakerLabelEditor<br/>プルダウン"]
```

## Glossary

- **Bug_Condition (C)**: バグを引き起こす条件。セッションの話者ラベルマスタに、どのセグメントにも割り当てられていない非空ラベルが含まれる。
- **Property (P)**: 話者プルダウンの選択肢が、マスタとセグメント由来ラベルの重複なし和集合になること。
- **Preservation**: マスタに未割り当てラベルがない場合の選択肢、話者ラベルなしセグメントの扱い、読み取り専用時の挙動など、修正で変えてはならない既存の挙動。
- **マスタ**: `ReviewSession.speakerLabels`。どのセグメントにも割り当てられていないラベルを保持するための一覧。
- **`mergeSpeakerLabels`**: `frontend/src/utils/speaker-labels.ts` の関数。セグメント由来ラベル（初出順）にマスタのみのラベルを続けた、重複なしの一覧を返す。

## Bug Details

### Bug Condition

Reviewer が話者管理でラベルを追加し、そのラベルをまだどのセグメントにも割り当てていない状態で、セグメントの話者プルダウンを開くとバグが顕在化する。`TranscriptionEditor` が選択肢をセグメント由来ラベルだけから作るため、追加したラベルが含まれない。

```pascal
FUNCTION isBugCondition(X)
  INPUT: X of type { segments: Segment[], masterLabels: string[] }
  OUTPUT: boolean

  segmentLabels ← { s.speakerLabel | s IN X.segments AND s.speakerLabel IS NOT EMPTY }
  RETURN EXISTS label IN X.masterLabels
         WHERE label IS NOT EMPTY AND label NOT IN segmentLabels
END FUNCTION
```

### Examples

- **追加直後（バグ）**: セグメントの話者が `spk_0` と `spk_1`。話者管理で `Tanaka` を追加。話者管理パネルには `spk_0`, `spk_1`, `Tanaka` が並ぶが、プルダウンには `spk_0`, `spk_1` しか出ない。
- **すべて使用済み（非バグ）**: マスタが `['spk_0', 'spk_1']` でセグメント由来ラベルと同じ。プルダウンは従来どおり `spk_0`, `spk_1`。
- **マスタ空（非バグ）**: マスタが空。プルダウンはセグメント由来ラベルだけ。

## Expected Behavior

### Preservation Requirements

**Unchanged Behaviors:**

- マスタが空、またはセグメント由来ラベルだけを含む場合、プルダウンの選択肢はセグメント由来ラベル（初出順）のままである（Req 3.1）。
- 話者ラベルを持たないセグメントには話者編集 UI を表示しない（Req 3.2）。
- 同じラベルを選び直しても Correction を生成しない（Req 3.3）。
- COMPLETED セッションでは話者編集 UI を無効化する（Req 3.4）。
- 話者管理パネルのリネーム、追加、削除の既存動作を維持する（Req 3.5）。

**Note:** 正しい期待挙動は Correctness Properties で定義する。本節は変えてはならない挙動に絞る。

## Hypothesized Root Cause

コード確認により、原因は次のとおり確定している。

1. **`TranscriptionEditor` がマスタを受け取らない**: `TranscriptionEditorProps` に話者マスタの prop がなく、`availableSpeakerLabels = getUniqueSpeakerLabels(segments)` でセグメント由来ラベルだけを算出している。
2. **`ReviewPage` がマスタを渡していない**: `masterSpeakerLabels` は `SpeakerLabelManager` にだけ渡されている。
3. **UI 側の制約ではない**: `SegmentEditor` の `speakerEditable` は `availableSpeakerLabels` をそのまま使うだけで、選択肢を絞る処理はない。
4. **保存側の問題ではない**: `App.tsx` は追加成功時に `setMasterSpeakerLabels` を更新しており、マスタは正しく保持されている。

## Correctness Properties

### Property 1: 選択肢はマスタとセグメント由来ラベルの重複なし和集合である

*For any* セグメント一覧と任意のマスタ一覧（空文字を含みうる）について、`mergeSpeakerLabels(segments, master)` は次をすべて満たす。(a) 結果に重複がない。(b) セグメント由来ラベルが初出順で先頭に並ぶ。(c) セグメント由来でない非空のマスタラベルが、マスタ内の順序で続く。(d) セグメント由来ラベルと非空のマスタラベルの全てを含み、それ以外を含まない。

**Validates: Requirements 2.1, 2.2**

### Property 2: マスタが追加情報を持たない場合は従来の選択肢と一致する

*For any* セグメント一覧と、そのセグメント由来ラベルの部分集合（空を含む）であるマスタ一覧について、`mergeSpeakerLabels(segments, master)` は `getUniqueSpeakerLabels(segments)` と等しい。

**Validates: Requirements 3.1**

## Fix Implementation

### Changes Required

**File**: `frontend/src/components/TranscriptionEditor.tsx`

1. `TranscriptionEditorProps` に任意 prop を追加する。省略時は従来どおりセグメント由来ラベルだけを使うため、既存の呼び出し元とテストに影響しない。

```typescript
/** 話者ラベルのマスタ一覧。セグメント由来ラベルとの和集合を話者プルダウンの選択肢にする */
masterSpeakerLabels?: string[];
```

2. 選択肢の算出を置き換え、`getUniqueSpeakerLabels` の import を `mergeSpeakerLabels` に替える。

```typescript
// 修正前: const availableSpeakerLabels = getUniqueSpeakerLabels(segments);
const availableSpeakerLabels = mergeSpeakerLabels(segments, masterSpeakerLabels);
```

**File**: `frontend/src/pages/ReviewPage.tsx`

3. `TranscriptionEditor` の呼び出しに `masterSpeakerLabels={masterSpeakerLabels}` を追加する。

**変更しない箇所**: `SegmentEditor`、`SpeakerLabelManager`、`utils/speaker-labels.ts`、`App.tsx`、バックエンド全体。

話者の追加・削除の成功時に `App.tsx` が `masterSpeakerLabels` を更新し、`ReviewPage` が再描画されて新しいマスタが `TranscriptionEditor` に渡るため、プルダウンは追加・削除に追従する（Req 2.4）。マスタが未取得（`undefined`）の場合は `mergeSpeakerLabels` が空として扱う。選択肢が空の場合は、`SegmentEditor` の既存条件により編集 UI は表示されない。

## Testing Strategy

### Validation Approach

まず未修正コードでバグを示す失敗テストを書き、次に修正後に通過することと、既存挙動が保たれることを確認する。フロントエンドは Vitest + React Testing Library + fast-check、アクセシビリティは `vitest-axe` を使う。

### Exploratory Bug Condition Checking

**Goal**: 未修正コードで、原因分析を確証または反証する。

**Test Plan**: `TranscriptionEditor` に、話者 `A` を持つセグメントと未割り当てのマスタ `['A', 'B']` を渡し、話者編集を開いてプルダウンを確認する。

**Test Cases**:
1. **未割り当てラベルの表示**: プルダウンに `B` が表示される（未修正コードで失敗する見込み）。
2. **ReviewPage 経由**: `masterSpeakerLabels` に未割り当てラベルを渡した `ReviewPage` で、同じ確認を行う（未修正コードで失敗する見込み）。

**Expected Counterexamples**: プルダウンに `A` しか表示されず、`B` が欠落する。

### Fix Checking

**Goal**: `isBugCondition(X)` を満たす全入力で、プルダウンがマスタとセグメント由来ラベルの和集合になることを確認する。

```pascal
FOR ALL X WHERE isBugCondition(X) DO
  options ← speakerDropdownOptions'(X.segments, X.masterLabels)
  ASSERT options = mergeSpeakerLabels(X.segments, X.masterLabels)
END FOR
```

### Preservation Checking

**Goal**: `isBugCondition(X)` を満たさない入力で、選択肢が修正前と同一であることを確認する。

```pascal
FOR ALL X WHERE NOT isBugCondition(X) DO
  ASSERT speakerDropdownOptions(X) = speakerDropdownOptions'(X)
END FOR
```

**Test Cases**:
1. **マスタ未指定**: `masterSpeakerLabels` を渡さない場合、選択肢はセグメント由来ラベルだけ。
2. **話者ラベルなしセグメント**: 話者編集 UI が表示されない。
3. **同一ラベル再選択**: `onSpeakerChange` が呼ばれない、または Correction を生成しない。
4. **読み取り専用**: COMPLETED では話者編集 UI が無効。

### Unit Tests

- `TranscriptionEditor.test.tsx`: マスタ `['A', 'B']` で `B` がプルダウンに表示され、`B` を選ぶと `onSpeakerChange(segmentId, 'A', 'B')` が呼ばれる（Req 2.1, 2.3）。マスタ未指定の挙動（Req 3.1）。`vitest-axe` で違反ゼロ。
- `ReviewPage.test.tsx`: マスタの未割り当てラベルがプルダウンに表示される（Req 2.1, 2.2）。マスタ更新で削除したラベルが消える（Req 2.4）。COMPLETED で編集 UI が出ない（Req 3.4）。

### Property-Based Tests

- Property 1 と Property 2 を `frontend/src/utils/speaker-labels.property.test.ts` に fast-check で実装する。各 `numRuns: 100`。
- 話者プルダウンの描画自体は UI のため、プロパティテストの対象にせず、上記の例ベースのテストで検証する。

### Integration Tests

- 既存の `ReviewPage` / `App` の統合テストで、話者追加後にプルダウンへ反映されることを確認する。バックエンドの変更はないため、バックエンドの統合テストは追加しない。
