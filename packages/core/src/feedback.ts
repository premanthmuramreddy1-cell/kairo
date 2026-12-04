import { homedir } from 'node:os';

export interface ReportEvent {
  type: string;
  at: number;
}

// Order matters: the home folder first, so a path inside it never looks like anything else.
const SECRET_PATTERNS: [RegExp, string][] = [
  [/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [token]'],
  [/\b(sk|gsk|nvapi)[-_][A-Za-z0-9_-]{8,}/g, '[key]'], // OpenAI/Anthropic, Groq, NVIDIA
  [/AIza[0-9A-Za-z_-]{20,}/g, '[key]'], // Google
  [/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[email]'],
  [/(?<!\d)(\+\d{1,3}[\s-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)/g, '[phone]'],
  [/\d{9,}/g, '[number]'],
];

// Strips secret-looking text and home-folder paths. Used on every report before it leaves the app's memory.
export function redact(text: string, home = homedir()): string {
  let out = home ? text.split(home).join('~') : text;
  for (const [pattern, replacement] of SECRET_PATTERNS) out = out.replace(pattern, replacement);
  return out;
}

export function buildReport(input: {
  version: string;
  platform: string;
  events: ReportEvent[];
  lastError?: string;
  now?: number;
}): string {
  const lines = [
    'Kairo problem report',
    `Version: ${input.version}`,
    `Platform: ${input.platform}`,
    `Made: ${new Date(input.now ?? Date.now()).toISOString()}`,
    `Last error: ${input.lastError ?? 'none'}`,
    'Last 50 events (oldest first):',
    ...input.events.slice(-50).map((e) => `${new Date(e.at).toISOString()} ${e.type}`),
  ];
  return redact(lines.join('\n'));
}
