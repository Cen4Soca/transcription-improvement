/**
 * Detection of nominal demonstratives (こそあど言葉) in a transcript segment.
 * See `.kiro/specs/demonstrative-resolution/design.md` §4.
 *
 * This is a cheap pre-filter: it decides whether it is worth asking Bedrock to resolve
 * anything. It is deliberately a little generous; the final judgement (is this really used
 * as a noun, and what does it refer to) belongs to the model, and a low confidence drops
 * the candidate. Adnominal / adverbial uses (こんな, そう, ...) are not detected.
 *
 * The frontend has a copy of this logic (`frontend/src/utils/demonstrative-detection.ts`);
 * keep the two in sync.
 *
 * Pure functions — no I/O.
 */

export interface DemonstrativeMatch {
  /** The matched text, e.g. "これ" or "この資料". */
  surface: string;
  /** Start offset (UTF-16 code units) in the searched text. */
  index: number;
}

/** Standalone demonstratives, longest first so that あそこ wins over そこ. */
const STANDALONE = 'あそこ|こちら|そちら|あちら|ここ|そこ|これ|それ|あれ';

/** この / その / あの followed by a short noun made of kanji, katakana, 々 or ー. */
const ADNOMINAL_NOUN = '(?:この|その|あの)[\\u4E00-\\u9FFF\\u30A0-\\u30FF\\u3005\\u30FC]{1,8}';

/**
 * Regex source for "a demonstrative surface" (standalone or this/that + noun).
 * Shared with the CLM annotation stripper (`training-text.ts`).
 */
export const DEMONSTRATIVE_SURFACE_PATTERN = `${ADNOMINAL_NOUN}|${STANDALONE}`;

/**
 * Expressions that start with a demonstrative but are not used as a noun
 * (conjunctions, adverbs, fixed phrases). Tested against the text from the match on.
 */
const EXCLUDED_PREFIX = new RegExp(
  '^(?:' +
    [
      // standalone-based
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
      // adnominal-based fixed expressions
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
 * Find nominal demonstratives in `text`, in order of appearance.
 *
 * A demonstrative that is already followed by a bracket ("これ（…）") is skipped: it is
 * either already annotated or a spoken aside, and annotating it again would not be
 * idempotent.
 */
export function findDemonstratives(text: string): DemonstrativeMatch[] {
  const matches: DemonstrativeMatch[] = [];
  const pattern = new RegExp(DEMONSTRATIVE_SURFACE_PATTERN, 'g');
  let found: RegExpExecArray | null;
  while ((found = pattern.exec(text)) !== null) {
    const surface = found[0];
    const index = found.index;
    const excluded = EXCLUDED_PREFIX.exec(text.slice(index));
    if (excluded) {
      // Skip the whole excluded word so that its tail (e.g. これ in あれこれ) is not matched.
      pattern.lastIndex = index + Math.max(excluded[0].length, 1);
      continue;
    }
    const next = text.charAt(index + surface.length);
    if (next === '（' || next === '(') continue;
    matches.push({ surface, index });
  }
  return matches;
}
