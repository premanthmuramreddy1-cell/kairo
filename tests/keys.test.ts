import { describe, expect, it } from 'vitest';
import { sortKeys } from '../packages/ui/src/keys';

describe('one box for any key', () => {
  it('knows whose key each one is', () => {
    const groq = `gsk_${'a'.repeat(40)}`;
    const gemini = `AIza${'b'.repeat(35)}`;
    expect(sortKeys(`GROQ_API_KEY="${groq}"\n${gemini}`)).toEqual({ found: { groq, gemini }, unknown: 0 });
    expect(sortKeys('this-is-not-a-key-of-any-kind').unknown).toBe(1);
    expect(sortKeys('hello').found).toEqual({});
  });
});
