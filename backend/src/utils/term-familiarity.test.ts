import { describe, expect, it } from 'vitest';
import { isGeneralTerm, parseFamiliarity, type GeneralTermThresholds } from './term-familiarity.js';

const thresholds: GeneralTermThresholds = { minFamiliarity: 3, shortMinFamiliarity: 4, shortMaxChars: 5 };

describe('parseFamiliarity', () => {
  it('accepts integers 1..5, as numbers or numeric strings', () => {
    expect(parseFamiliarity(1)).toBe(1);
    expect(parseFamiliarity(5)).toBe(5);
    expect(parseFamiliarity('4')).toBe(4);
  });
  it('rejects everything else', () => {
    for (const bad of [0, 6, 2.5, -1, NaN, '', 'high', null, undefined, {}, [3]]) {
      expect(parseFamiliarity(bad)).toBeUndefined();
    }
  });
});

describe('isGeneralTerm', () => {
  it('folds a normal-length term at or above the normal threshold', () => {
    expect(isGeneralTerm({ text: 'Snowflake', familiarity: 3 }, 'LOW', thresholds)).toBe(true);
    expect(isGeneralTerm({ text: 'Snowflake', familiarity: 2 }, 'LOW', thresholds)).toBe(false);
  });
  it('asks a higher score of a short term (5 characters or fewer)', () => {
    expect(isGeneralTerm({ text: 'Slack', familiarity: 3 }, 'LOW', thresholds)).toBe(false);
    expect(isGeneralTerm({ text: 'Slack', familiarity: 4 }, 'LOW', thresholds)).toBe(true);
    expect(isGeneralTerm({ text: 'Slack5', familiarity: 3 }, 'LOW', thresholds)).toBe(true); // 6 characters
  });
  it('counts characters, not UTF-16 units', () => {
    expect(isGeneralTerm({ text: '多要素認証', familiarity: 3 }, 'LOW', thresholds)).toBe(false); // 5 characters
    expect(isGeneralTerm({ text: '𠮷野家のシステム', familiarity: 3 }, 'LOW', thresholds)).toBe(true); // 8 characters
  });
  it('never folds a term without a score', () => {
    expect(isGeneralTerm({ text: 'Snowflake' }, 'LOW', thresholds)).toBe(false);
  });
  it('never folds a likely misrecognition (HIGH priority), however well known', () => {
    expect(isGeneralTerm({ text: 'Snowflake', familiarity: 5 }, 'HIGH', thresholds)).toBe(false);
    expect(isGeneralTerm({ text: 'Snowflake', familiarity: 5 }, 'MEDIUM', thresholds)).toBe(true);
  });
  it('never folds a term the reviewer has edited', () => {
    expect(isGeneralTerm({ text: 'Snowflake', familiarity: 5, edited: true }, 'LOW', thresholds)).toBe(false);
  });
});
