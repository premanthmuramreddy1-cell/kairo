import { describe, expect, it } from 'vitest';
import { describeMade, isChange, refersBack } from '../packages/core/src/revise';

describe('follow-ups', () => {
  it('takes plain instructions right after a file was made as changes to it', () => {
    for (const s of ['the background should be dark', 'the text is too small', 'put more about tides', 'make it blue', 'can you add a quiz slide?']) {
      expect(isChange(s, true), s).toBe(true);
    }
    expect(isChange('dark background please', true)).toBe(true);
  });
  it('leaves questions, thanks, new requests and other errands alone', () => {
    for (const s of ['thanks', 'what is on slide 3', 'is that figure right?', 'make a ppt about volcanoes', 'remind me tomorrow at 5']) {
      expect(isChange(s, true), s).toBe(false);
    }
  });
  it('knows when a request points back, and what was made', () => {
    expect(refersBack('now make a pdf about it')).toBe(true);
    expect(refersBack('make a pdf about volcanoes')).toBe(false);
    const text = describeMade({ kind: 'deck', args: { title: 'Tides', slides: [{ title: 'Moon pull', url: 'https://x/y.jpg' }] } });
    expect(text).toContain('Moon pull');
    expect(text).not.toContain('y.jpg');
  });
});

describe('a new thing asked for right after a file', () => {
  it('is made new, never written over the old one', () => {
    for (const s of ['make a super mario game', 'make me a snake game', 'create a website for my coffee shop', 'build an app to track water', 'now a pdf on tides', 'i want a ppt on volcanoes', 'make a super mario game.']) {
      expect(isChange(s, true), s).toBe(false);
    }
    for (const s of ['make it blue', 'make the game harder', 'add a slide on tides', 'make a better ppt', 'make the title bigger']) {
      expect(isChange(s, true), s).toBe(true);
    }
  });
});
