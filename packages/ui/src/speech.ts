// Pure text helpers for spoken replies (no browser APIs, so tests can import them).
// Markdown reply → plain speech: code and links are not read out character by character.
export function speechText(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, ' The code is in the reply. ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'the link')
    .replace(/^\s*\|?[-:| ]+\|[-:| ]*$/gm, '') // table rules
    .replace(/[`*_#>|~]/g, '')
    .replace(/^\s*[-+]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Sentences in reading order; tiny fragments ride with the next one so the voice doesn't stutter.
export function sentences(text: string): string[] {
  const parts = text.split(/(?<=[.!?])\s+(?=[A-Z0-9"'(])/);
  const out: string[] = [];
  for (const p of parts.map((s) => s.trim()).filter(Boolean)) {
    if (out.length && out[out.length - 1].length < 12) out[out.length - 1] += ` ${p}`;
    else out.push(p);
  }
  return out;
}

// Important WhatsApp messages are read aloud unless switched off in Settings → Connections → WhatsApp.
export const WA_SPEAK_KEY = 'kairo-wa-speak';

// "WhatsApp: Principal (+919000000001)" → "Important WhatsApp message from Principal. <why>. <text>"
// The number stays on screen; read aloud it is a long string of digits.
export function waAlertSpeech(title: string, body: string): string {
  const from = title.replace(/^WhatsApp:\s*/, '').replace(/\s*\(\+\d+\)\s*$/, '');
  return `Important WhatsApp message from ${from || 'someone'}. ${body}`;
}

// A selected passage, quoted at the top of the composer so the question that follows is about it.
export function quotePrompt(text: string): string {
  return `${text.trim().split(/\r?\n/).map((l) => `> ${l}`).join('\n')}\n\n`;
}

// Shortcut label for this computer: ⌘K on a Mac, Ctrl+K on Windows and Linux.
export const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const PALETTE_KEY = IS_MAC ? '⌘K' : 'Ctrl+K';
