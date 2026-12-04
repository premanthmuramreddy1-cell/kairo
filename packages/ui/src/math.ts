// Converts a small TeX subset to HTML. Every input character is escaped, and the only tags emitted
// are the ones built here, so the output is safe to place in innerHTML.
const ESC: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ESC[c]);

const SYMBOLS = new Map<string, string>(
  Object.entries({
    times: '×',
    div: '÷',
    cdot: '·',
    pm: '±',
    mp: '∓',
    le: '≤',
    leq: '≤',
    ge: '≥',
    geq: '≥',
    ne: '≠',
    neq: '≠',
    approx: '≈',
    infty: '∞',
    pi: 'π',
    theta: 'θ',
    alpha: 'α',
    beta: 'β',
    gamma: 'γ',
    delta: 'δ',
    Delta: 'Δ',
    lambda: 'λ',
    mu: 'μ',
    sigma: 'σ',
    Sigma: 'Σ',
    omega: 'ω',
    Omega: 'Ω',
    phi: 'φ',
    epsilon: 'ε',
    sum: '∑',
    int: '∫',
    to: '→',
    rightarrow: '→',
    Rightarrow: '⇒',
    implies: '⇒',
    circ: '°',
    degree: '°',
    quad: ' ',
    qquad: '  ',
    ',': ' ',
    ';': ' ',
    '!': '',
    ' ': ' ',
    '\\': ' ',
    '%': '%',
    $: '$',
    '&': '&',
    '#': '#',
    '{': '{',
    '}': '}',
    _: '_',
    '^': '^',
    lt: '<',
    gt: '>',
  }),
);

type Arg = { html: string; raw: string; next: number };

function readCmd(s: string, i: number): { name: string; next: number } | null {
  const re = /\\([a-zA-Z]+|[\s\S])/y;
  re.lastIndex = i;
  const m = re.exec(s);
  return m ? { name: m[1], next: re.lastIndex } : null;
}

// s[i] is '{'. Returns the text inside the matching brace (or the rest of the input if unclosed).
function group(s: string, i: number): { inner: string; next: number } {
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    if (s[j] === '{') depth++;
    else if (s[j] === '}' && --depth === 0) return { inner: s.slice(i + 1, j), next: j + 1 };
  }
  return { inner: s.slice(i + 1), next: s.length };
}

const skipSpace = (s: string, i: number) => {
  while (i < s.length && /\s/.test(s[i])) i++;
  return i;
};

function arg(s: string, i: number): Arg {
  i = skipSpace(s, i);
  if (i >= s.length) return { html: '', raw: '', next: i };
  if (s[i] === '{') {
    const g = group(s, i);
    return { html: render(g.inner), raw: g.inner, next: g.next };
  }
  const c = s[i] === '\\' ? readCmd(s, i) : null;
  if (c) return { html: render('\\' + c.name), raw: s.slice(i, c.next), next: c.next };
  return { html: esc(s[i]), raw: s[i], next: i + 1 };
}

function render(s: string): string {
  let out = '';
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '{') {
      const g = group(s, i);
      out += render(g.inner);
      i = g.next;
    } else if (ch === '}') {
      i++;
    } else if (ch === '^' || ch === '_') {
      const a = arg(s, i + 1);
      i = a.next;
      if (ch === '^' && (a.raw === '\\circ' || a.raw === '\\degree')) out += '°';
      else if (a.html) out += ch === '^' ? `<sup>${a.html}</sup>` : `<sub>${a.html}</sub>`;
    } else if (ch !== '\\') {
      out += esc(ch);
      i++;
    } else {
      const c = readCmd(s, i);
      if (!c) {
        i++;
        continue;
      }
      i = c.next;
      switch (c.name) {
        case 'frac':
        case 'dfrac':
        case 'tfrac': {
          const num = arg(s, i);
          const den = arg(s, num.next);
          i = den.next;
          out += `<span class="math-frac"><span class="num">${num.html}</span><span class="den">${den.html}</span></span>`;
          break;
        }
        case 'sqrt': {
          let root = '';
          i = skipSpace(s, i);
          if (s[i] === '[') {
            const close = s.indexOf(']', i);
            if (close > i) {
              root = `<sup class="math-root">${render(s.slice(i + 1, close))}</sup>`;
              i = close + 1;
            }
          }
          const x = arg(s, i);
          i = x.next;
          out += `<span class="math-sqrt">${root}√<span class="math-rad">${x.html}</span></span>`;
          break;
        }
        case 'text':
        case 'textrm': {
          const x = arg(s, i);
          i = x.next;
          out += esc(x.raw);
          break;
        }
        case 'mathrm':
        case 'mathit':
        case 'operatorname': {
          const x = arg(s, i);
          i = x.next;
          out += x.html;
          break;
        }
        case 'boxed': {
          const x = arg(s, i);
          i = x.next;
          out += `<span class="math-box">${x.html}</span>`;
          break;
        }
        case 'left':
        case 'right':
          i = skipSpace(s, i);
          if (s[i] === '.') i++;
          break;
        default:
          out += esc(SYMBOLS.get(c.name) ?? c.name);
      }
    }
  }
  return out;
}

// Thousands of nested braces would overflow the stack mid-render and blank the chat: show such input as plain text.
export function texToHtml(src: string): string {
  if (src.length > 5000) return esc(src);
  try {
    return render(src);
  } catch {
    return esc(src);
  }
}
