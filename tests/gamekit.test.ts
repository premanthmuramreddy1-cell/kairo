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
    // Fractions are meant as percents; read literally they drew a black hero on a black sky.
    expect(window.Kit.hsl(200, 0.7, 0.5)).toBe('hsla(200,70%,50%,1)');
    expect(window.Kit.hsl(200, 70, 50)).toBe('hsla(200,70%,50%,1)');
    // Running along the floor keeps running; a wall stops you.
    const hero = { x: 0, y: 40, w: 10, h: 10, vx: 100, vy: 0, onGround: false };
    const solids = [{ x: -500, y: 50, w: 1000, h: 20 }, { x: 60, y: 0, w: 20, h: 50 }];
    for (let i = 0; i < 30; i++) {
      hero.vy += 1200 / 60;
      window.Kit.move(hero, solids, 1 / 60);
    }
    expect([hero.x > 30, hero.y, hero.onGround]).toEqual([true, 40, true]);
    for (let i = 0; i < 60; i++) {
      hero.vx = 100;
      window.Kit.move(hero, solids, 1 / 60);
    }
    expect(hero.x).toBe(50);
  });
});
