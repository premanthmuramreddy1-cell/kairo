import { describe, expect, it } from 'vitest';
import { needsWorking } from '../packages/core/src/reasoning';
import { NEEDS_LOGIN, webKind } from '../packages/core/src/web/build';

describe('asked for a login', () => {
  it('is noticed, so the shipped one is used', () => {
    for (const s of ['build a website with login', 'make an app with sign up and log in', 'create a login page']) expect(NEEDS_LOGIN.test(s), s).toBe(true);
    expect(webKind('create a login page')).toBe('app');
    expect(NEEDS_LOGIN.test('build a portfolio website')).toBe(false);
  });
});

describe('a proof question with a trap in it', () => {
  it('is routed to careful working with code', () => {
    const lamps = 'There are 2026 lamps in a circle, all OFF. A move toggles a block containing an ON lamp. What is the minimum number of moves to turn all 2026 ON? Give a rigorous proof. ' + 'x'.repeat(1500);
    expect(needsWorking(lamps)).toBe('calculate');
  });
});
