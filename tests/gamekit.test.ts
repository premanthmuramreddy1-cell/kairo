import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { GAME_KIT } from '@kairo/core';

// Anything the engine touches in a page: every property and call answers with the same stand-in.
const page: any = new Proxy(function () {}, { get: (_t, p) => (p === Symbol.toPrimitive ? () => 0 : page), apply: () => page, construct: () => page, set: () => true });

describe('the game engine', () => {
  it('accepts Kit.sound(), Kit.key() and the like, which models write for what lives on g', () => {
    const window: any = {};
    const context = { window, document: page, localStorage: { getItem: () => null, setItem: () => {} }, addEventListener: page, requestAnimationFrame: () => 0, matchMedia: page, AudioContext: page, performance: { now: () => 0 }, devicePixelRatio: 1, innerWidth: 960, innerHeight: 540 };
    Object.assign(window, context);
    runInNewContext(GAME_KIT, Object.assign(context, { get Kit() { return window.Kit; } }));
    const g = window.Kit.game({ title: 'T', setup() {}, update() {}, draw() {} });
    g.score = 0;
    window.Kit.add(5);
    expect(g.score).toBe(5);
    for (const name of ['key', 'pressed', 'sound', 'burst', 'float', 'shake', 'add', 'hurt', 'over', 'win']) expect(typeof window.Kit[name], name).toBe('function');
    expect(window.Kit.key('left')).toBe(false);
    expect(window.Kit.lerp(0, 10, 0.5)).toBe(5); // what was there before stays
  });
});
