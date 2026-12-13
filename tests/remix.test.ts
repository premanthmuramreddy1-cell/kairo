import { describe, expect, it } from 'vitest';
import { isChange, webKind } from '@kairo/core';
import { REMIXES, SURPRISES } from '../packages/ui/src/remix';

describe('one-tap next steps', () => {
  it.each(Object.values(REMIXES).flat())('"%s" updates what was made, not something new', (idea) => expect(isChange(idea)).toBe(true));
  it.each(SURPRISES)('"%s" starts something new', (idea) => {
    expect(isChange(idea)).toBe(false);
    expect(/\b(ppt|deck|pdf)\b/i.test(idea) || webKind(idea) !== undefined).toBe(true);
  });
});
