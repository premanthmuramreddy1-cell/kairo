import { describe, expect, it } from 'vitest';
import { buildModel, suggest } from '../packages/ui/src/predict.ts';

const m = buildModel(['make a presentation on black holes', 'make a presentation on volcanoes', 'make a pdf report on', 'explain how this works step by step']);

describe('composer next-word guess', () => {
  it('finishes the word being typed, using the words before it', () => {
    expect(suggest(m, 'make a pres')).toBe('entation');
    expect(suggest(m, 'explain how this wo')).toBe('rks');
  });
  it('guesses the next word after a space from what usually follows', () => {
    expect(suggest(m, 'make a presentation ')).toBe('on');
    expect(suggest(m, 'explain how this works step by ')).toBe('step');
  });
  it('stays quiet when unsure, on empty input, one letter, or multi-line text', () => {
    for (const t of ['', '   ', 'zebra quokka ', 'm', 'make a\npres']) expect(suggest(m, t)).toBe('');
  });
});
