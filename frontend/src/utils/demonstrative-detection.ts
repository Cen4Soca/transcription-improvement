/**
 * セグメント内の名詞的な指示語（こそあど言葉）の検出。
 *
 * バックエンドの `backend/src/utils/demonstrative-detection.ts` と同じ定義の複製
 * （共有パッケージを作らない規約のため）。変更するときは両方をそろえ、
 * `demonstrative-detection.test.ts` の共通サンプルで確認する。
 *
 * 画面では「補完の候補が出せそうなセグメント」の目印にだけ使う。
 * 実際に補完できるかどうかの判断は、バックエンド（AI）が行う。
 */

export interface DemonstrativeMatch {
  /** 一致した文字列。例: 「これ」「この資料」 */
  surface: string;
  /** 検索対象テキスト内の開始位置（UTF-16 コード単位）。 */
  index: number;
}

/** 単独の指示語。「あそこ」が「そこ」より先に一致するよう、長いものから並べる。 */
const STANDALONE = 'あそこ|こちら|そちら|あちら|ここ|そこ|これ|それ|あれ';

/** この / その / あの + 漢字・カタカナ・々・ー の短い名詞。 */
const ADNOMINAL_NOUN = '(?:この|その|あの)[\\u4E00-\\u9FFF\\u30A0-\\u30FF\\u3005\\u30FC]{1,8}';

const SURFACE_PATTERN = `${ADNOMINAL_NOUN}|${STANDALONE}`;

/** 指示語で始まるが、名詞として使われていない表現（接続詞・副詞・定型句）。 */
const EXCLUDED_PREFIX = new RegExp(
  '^(?:' +
    [
      'これから',
      'これまで',
      'これら',
      'これこれ',
      'それぞれ',
      'それから',
      'それなり',
      'それほど',
      'それとも',
      'それゆえ',
      'それでは',
      'それでも',
      'それで(?!す|し(?:た|て))',
      'それに',
      'あれこれ',
      'あれほど',
      'あれば',
      'そこそこ',
      'そこで',
      'ここまで',
      'その他',
      'その後',
      'その際',
      'その間',
      'この間',
      'この前',
      'この度',
      'この後',
      'その前',
      'その場',
      'その日',
      'その時',
      'あの時',
      'あの頃',
      'この頃',
      'その頃',
      'その上',
      'その内',
    ].join('|') +
    ')'
);

/**
 * `text` 内の名詞的な指示語を、出現順に返す。
 * すでに括弧が続いている指示語（「これ（…）」）は、補完済みとして除く。
 */
export function findDemonstratives(text: string): DemonstrativeMatch[] {
  const matches: DemonstrativeMatch[] = [];
  const pattern = new RegExp(SURFACE_PATTERN, 'g');
  let found: RegExpExecArray | null;
  while ((found = pattern.exec(text)) !== null) {
    const surface = found[0];
    const index = found.index;
    const excluded = EXCLUDED_PREFIX.exec(text.slice(index));
    if (excluded) {
      // 除外した語の残りの部分（あれこれ の これ など）を拾わないよう、語の終わりまで進める。
      pattern.lastIndex = index + Math.max(excluded[0].length, 1);
      continue;
    }
    const next = text.charAt(index + surface.length);
    if (next === '（' || next === '(') continue;
    matches.push({ surface, index });
  }
  return matches;
}
