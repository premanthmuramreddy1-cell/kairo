// Step 1 of the form engine: is this a site we should type the user's details into?
export interface SiteCheck {
  risk: 'ok' | 'warn' | 'high';
  reasons: string[];
  local: boolean; // Kairo's own test portal on this machine
}

const TRUSTED_SUFFIXES = ['.gov.in', '.nic.in', '.ac.in', '.edu', '.gov'];
const KNOWN_FORMS = [
  'forms.office.com',
  'forms.microsoft.com',
  'forms.cloud.microsoft',
  'docs.google.com',
  'forms.gle',
];
const OFFICIAL_WORDS =
  /(gov|govt|ministry|university|univ|college|exam|board|admission|scholarship|aadhaar|uidai|passport|nta|ugc|cbse|result)/i;
const IP = /^(\d{1,3}\.){3}\d{1,3}$|^\[[0-9a-f:]+\]$/i;

export function checkSite(raw: string): SiteCheck {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { risk: 'high', reasons: ['That is not a valid web address.'], local: false };
  }
  const host = url.hostname.toLowerCase();
  const local = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
  if (local) return { risk: 'ok', reasons: [], local };

  const high: string[] = [];
  const warn: string[] = [];
  if (url.protocol !== 'https:')
    high.push('The site is not secure (no https), so what you type could be read by others.');
  if (IP.test(host)) high.push('The address is a bare IP number, not a named site.');
  if (host.split('.').some((p) => p.startsWith('xn--')))
    high.push('The name uses look-alike letters (punycode), a common phishing trick.');
  const trusted =
    TRUSTED_SUFFIXES.some((s) => host.endsWith(s)) ||
    KNOWN_FORMS.some((k) => host === k || host.endsWith(`.${k}`));
  if (!trusted && OFFICIAL_WORDS.test(host))
    warn.push(
      `"${host}" sounds official but is not a .gov.in, .nic.in, .ac.in or .edu site. Check it is the real one.`,
    );

  if (high.length) return { risk: 'high', reasons: [...high, ...warn], local };
  return { risk: warn.length ? 'warn' : 'ok', reasons: warn, local };
}

export const formKind = (raw: string): 'google' | 'microsoft' | 'web' => {
  try {
    const u = new URL(raw);
    if (
      u.hostname === 'forms.gle' ||
      (u.hostname === 'docs.google.com' && u.pathname.startsWith('/forms'))
    )
      return 'google';
    if (['forms.office.com', 'forms.microsoft.com', 'forms.cloud.microsoft'].includes(u.hostname))
      return 'microsoft';
  } catch {
    // not a URL: treated as a plain web form
  }
  return 'web';
};
