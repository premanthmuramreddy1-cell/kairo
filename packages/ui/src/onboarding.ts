// First-run and error helpers (pure, no browser APIs, so tests can import them).
import { greetingFor } from './greeting';

export const WELCOME_KEY = 'kairo-welcome';
export const GREETED_KEY = 'kairo-greeted';

export const WELCOME_CLOSED_KEY = 'kairo-welcome-closed'; // sessionStorage: closed until the app restarts

// The card stays until dismissed, and comes back (next launch) while no key is saved so the missing-key path
// always has guidance. "Got it" always hides it now, or the button would look broken.
export const showWelcome = (stored: string | null, hasKey: boolean, closedThisSession = false) =>
  !closedThisSession && (stored !== 'done' || !hasKey);

export const greetingLine = (hour: number) =>
  `${greetingFor(hour).replace(/[.?!]$/, '')}. Kairo is ready when you are.`;

export interface ErrorAction {
  label: string;
  kind: 'settings' | 'retry';
}

// Maps an error message from a chat reply to the one button that fixes it, or null.
// Order matters: a network failure wins over a 429 in the same message, since retrying is the fix.
export function errorAction(text: string): ErrorAction | null {
  if (/api key|\bno key\b|missing key|add a key|\bkey (is )?(not set|missing)\b/i.test(text))
    return { label: 'Add a key', kind: 'settings' };
  if (/network|fetch failed|offline|timed out|timeout|econn|enotfound/i.test(text))
    return { label: 'Retry', kind: 'retry' };
  if (/rate limit|too many requests|quota|429|switched/i.test(text))
    return { label: 'Open settings', kind: 'settings' };
  if (/\bkey\b|\bsettings\b/i.test(text)) return { label: 'Open settings', kind: 'settings' };
  return null;
}
