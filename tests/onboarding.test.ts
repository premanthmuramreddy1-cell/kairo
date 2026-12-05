import { describe, expect, it } from 'vitest';
import { errorAction, greetingLine, showWelcome } from '../packages/ui/src/onboarding.ts';

describe('welcome card', () => {
  it('shows until dismissed, then stays hidden while a key is saved', () => {
    expect(showWelcome(null, true)).toBe(true);
    expect(showWelcome('done', true)).toBe(false);
  });
  it('comes back after dismissal when no key is saved', () => {
    expect(showWelcome('done', false)).toBe(true);
  });
  it('"Got it" hides it for the rest of the session, even with no key saved', () => {
    expect(showWelcome('done', false, true)).toBe(false);
    expect(showWelcome(null, false, true)).toBe(false);
  });
});

describe('greeting line', () => {
  it('says the time-of-day greeting once, with a ready line', () => {
    expect(greetingLine(9)).toBe('Good morning. Kairo is ready when you are.');
    expect(greetingLine(22)).toBe('Good evening. Kairo is ready when you are.');
  });
  it('has no double punctuation for the late-night greeting', () => {
    expect(greetingLine(2)).toBe('Up late. Kairo is ready when you are.');
  });
});

describe('error action buttons', () => {
  it('offers Add a key when the key is missing', () => {
    expect(errorAction('No Gemini API key set')).toEqual({ label: 'Add a key', kind: 'settings' });
  });
  it('offers Open settings on a rate limit or provider switch', () => {
    expect(errorAction('Rate limit reached (429)')).toEqual({
      label: 'Open settings',
      kind: 'settings',
    });
    expect(errorAction('Switched to Groq after a failure')).toEqual({
      label: 'Open settings',
      kind: 'settings',
    });
  });
  it('offers Retry on a network failure', () => {
    expect(errorAction('fetch failed')).toEqual({ label: 'Retry', kind: 'retry' });
    expect(errorAction('request timed out')).toEqual({ label: 'Retry', kind: 'retry' });
  });
  it('prefers Retry when a rate limit and a network failure appear together', () => {
    expect(errorAction('Every model provider failed (429; fetch failed)')).toEqual({
      label: 'Retry',
      kind: 'retry',
    });
  });
  it('does not match unrelated words that contain "key"', () => {
    expect(errorAction('The keyboard shortcut did not work')).toBeNull();
    expect(errorAction('Monkey business in the output')).toBeNull();
    expect(errorAction('No keyboard shortcut is bound to that action')).toBeNull();
  });
  it('gives no button for ordinary replies', () => {
    expect(errorAction('Here is your summary.')).toBeNull();
  });
});
