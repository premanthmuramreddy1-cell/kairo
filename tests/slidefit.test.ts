import { describe, expect, it } from 'vitest';
import { fitSize, rejoin } from '../packages/core/src/tools/presentation';

describe('words on a slide', () => {
  it('puts a sentence split across two points back together, and leaves lists alone', () => {
    expect(rejoin(['Pilot: 5% higher return', 'than the best classical method in tests.'])).toEqual(['Pilot: 5% higher return than the best classical method in tests.']);
    expect(rejoin(['apples', 'pears'])).toEqual(['apples', 'pears']);
    expect(rejoin(['Fast gates.', 'iPhone sales rose.'])).toHaveLength(2);
  });
  it('shrinks long text to fit its box and leaves short text large', () => {
    expect(fitSize('Short line', 4, 2, 17)).toBe(17);
    const long = 'A long explanation that will not fit at full size. '.repeat(6);
    expect(fitSize(long, 3.5, 2.3, 17)).toBeLessThan(16);
  });
});

describe('a slide with fuller cards', () => {
  it('stays a card slide, whole, instead of being cut into pieces or dropped', async () => {
    const { repairSlide } = await import('../packages/core/src/tools/presentation');
    const card = { heading: 'Pilot success', detail: 'A bank ran a hundred asset portfolio on a quantum annealer and reported a higher risk adjusted return than its best classical heuristic in benchmark tests over several weeks of trials, using real market data from the previous year.' };
    const slide = { layout: 'cards' as const, title: 'Global financial firms are already optimizing portfolios via annealing', cards: [card, card, card] };
    const pages = repairSlide(slide);
    expect(pages).toHaveLength(1);
    expect(pages[0]).toMatchObject({ layout: 'cards' });
    expect(pages[0].cards![0].detail).toBe(card.detail);
  });
});

describe('a deck written without pictures', () => {
  it('gets a cover picture on its subject, and no guessed pictures elsewhere', async () => {
    const { coverPicture } = await import('../packages/core/src/tools/presentation');
    const slides: any[] = [
      { layout: 'title', title: 'Quantum Leap' },
      ...['Quantum superposition', 'Quantum tunneling', 'Quantum encryption'].map((title) => ({ layout: 'bullets', title, bullets: ['one', 'two'] })),
    ];
    coverPicture(slides);
    expect(slides[0].image.query).toContain('quantum');
    expect(slides.filter((s) => s.layout === 'image')).toEqual([]);
  });
});
