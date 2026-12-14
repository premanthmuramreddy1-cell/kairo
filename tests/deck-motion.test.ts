import { describe, expect, it } from 'vitest';
import { animate } from '../packages/core/src/tools/deck-motion';

const shape = (id: number, x: number, y: number, cx: number, cy: number) =>
  `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="s${id}"/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm></p:spPr></p:sp>`;
const xml = `<p:sld><p:cSld><p:spTree>${shape(2, 0, 0, 1000, 500)}${shape(3, 50, 20, 800, 60)}${shape(4, 50, 150, 300, 200)}${shape(5, 70, 170, 260, 60)}${shape(6, 500, 150, 300, 200)}</p:spTree></p:cSld><p:transition><p:fade/></p:transition></p:sld>`;

describe('slide animations', () => {
  it('bring in every shape but the background, a card with its words, after the transition', () => {
    const out = animate(xml, 1000, 500);
    const effects = [...out.matchAll(/presetClass="entr".*?<p:cond delay="(\d+)"\/>.*?spid="(\d+)"/g)].map((m) => [m[2], Number(m[1])]);
    expect(effects).toEqual([['3', 0], ['4', 140], ['5', 140], ['6', 280]]);
    expect(out).toContain('</p:transition><p:timing>');
    const ids = [...out.matchAll(/<p:cTn id="(\d+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
