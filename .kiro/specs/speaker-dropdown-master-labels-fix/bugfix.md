# Bugfix Requirements Document

## Introduction

校閲画面（ReviewPage）の「話者管理」パネルで話者ラベルを追加すると、追加したラベルはセッションの話者ラベルマスタ（`ReviewSession.speakerLabels`）に保存され、話者管理パネルの一覧には表示される。しかし、各セグメントの話者ラベルを変更するプルダウンリストには、追加したラベルが表示されない。

プルダウンの選択肢は、`TranscriptionEditor` が現在のセグメントに割り当て済みのラベルだけから生成している。どのセグメントにも割り当てられていないマスタ上のラベルは選択肢に含まれないため、新しく追加した話者をセグメントに割り当てられない。話者管理パネルの一覧（マスタとセグメント由来ラベルの和集合）とプルダウンの選択肢が一致していないことが原因である。

この修正の目的は、プルダウンの選択肢を話者管理パネルと同じ和集合にし、追加した話者をセグメントに割り当てられるようにすることである。話者の保存処理、リネーム、削除、話者ラベルを持たないセグメントの扱いは変更しない。

バグ条件・不変条件の定義で使用する記号:

- **C(X)**: バグ条件。バグを引き起こす入力を識別する述語。
- **P(result)**: プロパティ。C(X) を満たす入力に対して期待される正しい挙動。
- **¬C(X)**: バグを引き起こさない入力。
- **F**: 修正前のコード。
- **F'**: 修正後のコード。

## Bug Analysis

### Current Behavior (Defect)

1.1 WHEN Reviewer が話者管理で新しい話者ラベルを追加し、そのラベルがどのセグメントにも割り当てられていない THEN the system はセグメントの話者プルダウンの選択肢に、追加したラベルを表示しない

1.2 WHEN セッションの話者ラベルマスタが、セグメント由来のラベルに含まれないラベルを持つ THEN the system は話者管理パネルにはそのラベルを表示するが、セグメントの話者プルダウンには表示しない（両者の一覧が一致しない）

1.3 WHEN Reviewer が話者を追加した直後にセグメントの話者プルダウンを開く THEN the system は追加した話者を選択肢に含めないため、Reviewer は追加した話者をセグメントに割り当てられない

### Expected Behavior (Correct)

2.1 WHEN Reviewer が話者管理で新しい話者ラベルを追加し、そのラベルがどのセグメントにも割り当てられていない THEN the system SHALL セグメントの話者プルダウンの選択肢に、追加したラベルを表示する

2.2 WHEN セッションの話者ラベルマスタが、セグメント由来のラベルに含まれないラベルを持つ THEN the system SHALL 話者プルダウンの選択肢を、マスタとセグメント由来ラベルの和集合（重複なし、セグメント由来ラベルが先、続いてマスタのみのラベル）にし、話者管理パネルの一覧と同じ内容にする

2.3 WHEN Reviewer が話者プルダウンから、追加した話者ラベルを選択する THEN the system SHALL 既存の話者変更処理（`SPEAKER` Correction の保存）により、そのセグメントの話者ラベルを選択したラベルに変更する

2.4 WHEN Reviewer が話者管理でラベルを削除し、マスタが更新される THEN the system SHALL 削除したラベルを、どのセグメントにも使われていない限り、話者プルダウンの選択肢から取り除く

### Unchanged Behavior (Regression Prevention)

3.1 WHEN セッションの話者ラベルマスタが空である、またはセグメント由来ラベルだけを含む THEN the system SHALL CONTINUE TO 話者プルダウンの選択肢をセグメント由来ラベル（初出順）にする

3.2 WHEN セグメントに話者ラベルが設定されていない THEN the system SHALL CONTINUE TO そのセグメントに話者編集 UI を表示しない

3.3 WHEN Reviewer がセグメントの話者ラベルを変更前と同じ値に選び直す THEN the system SHALL CONTINUE TO Correction を生成しない

3.4 WHEN ReviewSession ステータスが COMPLETED（読み取り専用）である THEN the system SHALL CONTINUE TO 話者編集 UI を無効化する

3.5 WHEN Reviewer が話者ラベルの一括変更（リネーム）または追加・削除を行う THEN the system SHALL CONTINUE TO 話者管理パネルの既存の動作（リネーム確認、重複・空文字の拒否、使用中ラベルの削除拒否）を維持する

## Deriving the Bug Condition

### Bug Condition Function

```pascal
FUNCTION isBugCondition(X)
  INPUT: X of type { segments: Segment[], masterLabels: string[] }
  OUTPUT: boolean

  // マスタに、どのセグメントにも割り当てられていないラベルが含まれる
  segmentLabels ← { s.speakerLabel | s IN X.segments AND s.speakerLabel IS NOT EMPTY }
  RETURN EXISTS label IN X.masterLabels
         WHERE label IS NOT EMPTY AND label NOT IN segmentLabels
END FUNCTION
```

### Property Specification (Fix Checking)

```pascal
// Property: Fix Checking - プルダウンの選択肢はマスタとセグメント由来ラベルの和集合
FOR ALL X WHERE isBugCondition(X) DO
  options ← speakerDropdownOptions'(X.segments, X.masterLabels)
  ASSERT options = mergeSpeakerLabels(X.segments, X.masterLabels)
         AND ALL label IN X.masterLabels WHERE label IS NOT EMPTY : label IN options
END FOR
```

### Preservation Goal (Preservation Checking)

```pascal
// Property: Preservation Checking - マスタに未使用ラベルがない入力では挙動不変
FOR ALL X WHERE NOT isBugCondition(X) DO
  ASSERT speakerDropdownOptions(X.segments, X.masterLabels)
       = speakerDropdownOptions'(X.segments, X.masterLabels)
END FOR
```
