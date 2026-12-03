import { describe, expect, it } from 'vitest';
import { greetingFor } from '../packages/ui/src/greeting.ts';

describe('home greeting', () => {
  it('follows the time of day', () => {
    expect([0, 4, 5, 11, 12, 16, 17, 23].map(greetingFor)).toEqual([
      'Up late?', 'Up late?', 'Good morning', 'Good morning', 'Good afternoon', 'Good afternoon', 'Good evening', 'Good evening',
    ]);
  });
});
