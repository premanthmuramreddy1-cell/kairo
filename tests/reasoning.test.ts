import { describe, expect, it } from 'vitest';
import { needsWorking } from '../packages/core/src/reasoning';

describe('questions that need the working done', () => {
  it('spots sums and word problems, which are checked by running code', () => {
    for (const q of [
      'what is 17 * 24',
      'what is 15% of 80',
      'a train covers 60 km in 45 minutes, what is its speed?',
      'Ravi is 12 and his sister is twice his age. How old will she be in 5 years?',
      'find the probability of two heads in 3 tosses',
    ]) expect(needsWorking(q), q).toBe('calculate');
  });
  it('spots logic puzzles', () => {
    expect(needsWorking('solve this riddle: who is lying, A or B')).toBe('reason');
    expect(needsWorking('If all bloops are razzies and all razzies are lazzies, are all bloops lazzies?')).toBe('reason');
  });
  it('leaves ordinary questions and requests to make things alone', () => {
    for (const q of ['how many moons does Mars have', 'explain photosynthesis', 'make a ppt about probability in 10 slides', 'hi', 'who wrote Hamlet?']) {
      expect(needsWorking(q), q).toBeUndefined();
    }
  });
});
