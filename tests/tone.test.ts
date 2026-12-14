import { describe, expect, it } from 'vitest';
import { readTone } from '../packages/core/src/tone';

describe('talking and asking', () => {
  it('hears conversation', () => {
    for (const s of ['i am so stressed about tomorrow', 'ugh today was the worst', 'how are you', 'i got selected!!', 'my friend stopped talking to me']) {
      expect(readTone(s), s).toBe('talk');
    }
    expect(readTone('yeah it has been like that for weeks', 'i feel really lonely lately')).toBe('talk');
  });
  it('leaves requests and questions as they are', () => {
    for (const s of ['what is photosynthesis', 'make a ppt on tides', 'how do I fix this error', 'i need a pdf of my notes', 'who wrote Hamlet?', "i'm not happy with the colours"]) {
      expect(['upset', undefined], s).toContain(readTone(s));
    }
  });
  it('does both when someone upset asks for work', () => {
    expect(readTone('i am so stressed, make me a study plan')).toBe('upset');
  });
  it('notices danger', () => {
    expect(readTone('some days i just want to die')).toBe('crisis');
  });
});
