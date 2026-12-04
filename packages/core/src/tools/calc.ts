import type { Tool } from './types.js';
import { need } from './util.js';

// Exact maths: a value is a reduced BigInt fraction, or a Number once the maths is irrational (shown with ≈).
type Rat = { n: bigint; d: bigint };
type Val = { ex: true; q: Rat } | { ex: false; x: number };
type R = { v: Val; pct: boolean }; // pct: the value came from a postfix %, so "of" may follow

const MAX_LEN = 300;
const MAX_DIGITS = 2000;
const MAX_EXP = 10000;
const MAX_FACT = 1000;
const TOO_LONG = 'that number is too long to work out exactly (limit 2,000 digits)';

class CalcError extends Error {}
function fail(msg: string): never {
  throw new CalcError(msg);
}

const digitsOf = (x: bigint) => (x < 0n ? -x : x).toString().length;
// log10 of |x| from its digits, so size checks use the real magnitude (2^3000 has 904 digits, not 3000).
const log10Big = (x: bigint) => {
  const s = (x < 0n ? -x : x).toString();
  return s === '0' ? 0 : s.length - 1 + Math.log10(Number(`${s[0]}.${s.slice(1, 15) || '0'}`));
};
const exact = (q: Rat): Val => ({ ex: true, q });
const ZERO = exact({ n: 0n, d: 1n });

function gcd(a: bigint, b: bigint): bigint {
  a = a < 0n ? -a : a;
  b = b < 0n ? -b : b;
  while (b !== 0n) [a, b] = [b, a % b];
  return a;
}

// Reduces the fraction and enforces the digit limit, so no value ever grows past it silently.
function rat(n: bigint, d: bigint): Rat {
  if (d === 0n) fail('division by zero');
  if (d < 0n) {
    n = -n;
    d = -d;
  }
  const g = gcd(n, d);
  n /= g;
  d /= g;
  if (digitsOf(n) > MAX_DIGITS || digitsOf(d) > MAX_DIGITS) fail(TOO_LONG);
  return { n, d };
}

function parseNumber(text: string): Rat {
  const m = /^(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(text.replace(/,/g, ''));
  if (!m) fail(`'${text}' is not a number`);
  const frac = m[2] ?? '';
  const e = Number(m[3] ?? 0);
  if (Math.abs(e) > MAX_DIGITS) fail(TOO_LONG);
  let n = BigInt((m[1] || '0') + frac);
  let d = 10n ** BigInt(frac.length);
  if (e > 0) n *= 10n ** BigInt(e);
  if (e < 0) d *= 10n ** BigInt(-e);
  return rat(n, d);
}

// n/d as 17 significant digits and a power of ten, so huge or tiny fractions keep their size.
function ratScaled(q: Rat): [bigint, number] {
  const k = 17 - (digitsOf(q.n) - digitsOf(q.d));
  return [k >= 0 ? (q.n * 10n ** BigInt(k)) / q.d : q.n / (q.d * 10n ** BigInt(-k)), -k];
}
function ratToNum(q: Rat): number {
  if (digitsOf(q.n) < 300 && digitsOf(q.d) < 300) return Number(q.n) / Number(q.d);
  const [m, e] = ratScaled(q);
  return Number(m) * 10 ** e;
}
// Scientific notation straight from the fraction, for results beyond what a JS number can hold.
function sciText(q: Rat): string {
  const [m, e] = ratScaled(q);
  const neg = m < 0n;
  const s = (neg ? -m : m).toString();
  return `${neg ? '-' : ''}${s[0]}.${s.slice(1, 12).replace(/0+$/, '') || '0'}e${s.length - 1 + e}`;
}
const toNum = (v: Val): number => (v.ex ? ratToNum(v.q) : v.x);

// Irrational results: 12 significant digits, but a result that is a whole number (sin 180, log10 1000) is exact.
function approx(x: number): Val {
  if (Number.isNaN(x)) fail('that is not a real number');
  if (!Number.isFinite(x)) fail('the result is too large to show');
  const r = Math.round(x);
  if (Math.abs(x) < 1e15 && Math.abs(x - r) <= 1e-12 * Math.max(1, Math.abs(x)))
    return exact(rat(BigInt(r), 1n));
  return { ex: false, x };
}

function compareVals(a: Val, b: Val): number {
  if (a.ex && b.ex) {
    const l = a.q.n * b.q.d;
    const r = b.q.n * a.q.d;
    return l < r ? -1 : l > r ? 1 : 0;
  }
  const x = toNum(a);
  const y = toNum(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

function binop(op: '+' | '-' | '*' | '/', a: Val, b: Val): Val {
  if (a.ex && b.ex) {
    const [p, q] = [a.q, b.q];
    switch (op) {
      case '+':
        return exact(rat(p.n * q.d + q.n * p.d, p.d * q.d));
      case '-':
        return exact(rat(p.n * q.d - q.n * p.d, p.d * q.d));
      case '*':
        return exact(rat(p.n * q.n, p.d * q.d));
      case '/':
        return exact(rat(p.n * q.d, p.d * q.n));
    }
  }
  const x = toNum(a);
  const y = toNum(b);
  if (op === '/' && y === 0) fail('division by zero');
  return approx(op === '+' ? x + y : op === '-' ? x - y : op === '*' ? x * y : x / y);
}

function pow(a: Val, b: Val): Val {
  if (a.ex && b.ex && b.q.d === 1n) {
    const k = b.q.n;
    if (k > BigInt(MAX_EXP) || k < -BigInt(MAX_EXP)) fail('exponent too large (limit 10,000)');
    if (a.q.n === 0n && k < 0n) fail('division by zero');
    const K = k < 0n ? -k : k;
    const size = Math.max(log10Big(a.q.n), log10Big(a.q.d)) * Number(K);
    if (size > MAX_DIGITS) fail(TOO_LONG);
    const n = a.q.n ** K;
    const d = a.q.d ** K;
    return exact(k < 0n ? rat(d, n) : rat(n, d));
  }
  const x = toNum(a);
  const y = toNum(b);
  if (x === 0 && y < 0) fail('division by zero');
  return approx(Math.pow(x, y));
}

function isqrt(n: bigint): bigint {
  if (n < 2n) return n;
  let x = 1n << BigInt(Math.ceil(n.toString(2).length / 2));
  for (;;) {
    const y = (x + n / x) >> 1n;
    if (y >= x) return x;
    x = y;
  }
}

function sqrt(v: Val): Val {
  const negative = v.ex ? v.q.n < 0n : v.x < 0;
  if (negative) fail("can't take the square root of a negative number");
  if (v.ex) {
    const a = isqrt(v.q.n);
    const b = isqrt(v.q.d);
    if (a * a === v.q.n && b * b === v.q.d) return exact(rat(a, b));
  }
  return approx(Math.sqrt(toNum(v)));
}

function factorial(v: Val): Val {
  const n = v.ex ? (v.q.d === 1n ? v.q.n : null) : Number.isInteger(v.x) ? BigInt(v.x) : null;
  if (n === null || n < 0n) fail('factorial needs a whole number, 0 or more');
  if (n > BigInt(MAX_FACT)) fail('factorial is limited to 1,000');
  let r = 1n;
  for (let i = 2n; i <= n; i++) r *= i;
  return exact(rat(r, 1n));
}

function roundHalfAway(q: Rat): bigint {
  const a = q.n < 0n ? -q.n : q.n;
  let k = a / q.d;
  if ((a % q.d) * 2n >= q.d) k += 1n;
  return q.n < 0n ? -k : k;
}

function integerArg(v: Val, lo: number, hi: number, name: string): number {
  const n = v.ex && v.q.d === 1n ? Number(v.q.n) : NaN;
  if (!(n >= lo && n <= hi)) fail(`${name}() needs a whole number of places from ${lo} to ${hi}`);
  return n;
}

const numFn = (f: (x: number) => number) => (v: Val) => approx(f(toNum(v)));
const RAD = Math.PI / 180;

type Fn = { min: number; max: number; run: (a: Val[]) => Val };
const FUNCS = new Map<string, Fn>([
  ['sqrt', { min: 1, max: 1, run: ([v]) => sqrt(v) }],
  [
    'abs',
    {
      min: 1,
      max: 1,
      run: ([v]) => (v.ex ? exact(rat(v.q.n < 0n ? -v.q.n : v.q.n, v.q.d)) : approx(Math.abs(v.x))),
    },
  ],
  [
    'floor',
    {
      min: 1,
      max: 1,
      run: ([v]) => {
        if (!v.ex) return approx(Math.floor(v.x));
        let fl = v.q.n / v.q.d;
        if (v.q.n < 0n && v.q.n % v.q.d !== 0n) fl -= 1n;
        return exact(rat(fl, 1n));
      },
    },
  ],
  [
    'ceil',
    {
      min: 1,
      max: 1,
      run: ([v]) => {
        if (!v.ex) return approx(Math.ceil(v.x));
        let ce = v.q.n / v.q.d;
        if (v.q.n > 0n && v.q.n % v.q.d !== 0n) ce += 1n;
        return exact(rat(ce, 1n));
      },
    },
  ],
  [
    'round',
    {
      min: 1,
      max: 2,
      run: ([v, p]) => {
        const places = p === undefined ? 0 : integerArg(p, 0, 50, 'round');
        if (!v.ex) {
          const m = 10 ** places;
          return approx((Math.sign(v.x) * Math.round(Math.abs(v.x) * m)) / m);
        }
        const m = 10n ** BigInt(places);
        return exact(rat(roundHalfAway(rat(v.q.n * m, v.q.d)), m));
      },
    },
  ],
  ['min', { min: 1, max: 99, run: (a) => a.reduce((b, v) => (compareVals(v, b) < 0 ? v : b)) }],
  ['max', { min: 1, max: 99, run: (a) => a.reduce((b, v) => (compareVals(v, b) > 0 ? v : b)) }],
  ['factorial', { min: 1, max: 1, run: ([v]) => factorial(v) }],
  ['sin', { min: 1, max: 1, run: ([v]) => numFn((x) => Math.sin(x * RAD))(v) }],
  ['cos', { min: 1, max: 1, run: ([v]) => numFn((x) => Math.cos(x * RAD))(v) }],
  [
    'tan',
    {
      min: 1,
      max: 1,
      run: ([v]) => {
        const r = toNum(v) * RAD;
        if (Math.abs(Math.cos(r)) < 1e-12) fail('tan is undefined at that angle');
        return approx(Math.tan(r));
      },
    },
  ],
  ['log10', { min: 1, max: 1, run: ([v]) => logOf(v, Math.log10) }],
  ['ln', { min: 1, max: 1, run: ([v]) => logOf(v, Math.log) }],
]);
const logOf = (v: Val, f: (x: number) => number): Val => {
  const x = toNum(v);
  if (!(x > 0)) fail('log needs a number above 0');
  return approx(f(x));
};

const CONSTS = new Map<string, Val>([
  ['pi', { ex: false, x: Math.PI }],
  ['π', { ex: false, x: Math.PI }],
  ['e', { ex: false, x: Math.E }],
]);

type Tok = { k: 'num' | 'id' | 'op'; text: string };
const OPS = new Map<string, string>([
  ['+', '+'],
  ['-', '-'],
  ['−', '-'],
  ['–', '-'],
  ['*', '*'],
  ['×', '*'],
  ['·', '*'],
  ['/', '/'],
  ['÷', '/'],
  ['^', '^'],
  ['**', '^'],
  ['!', '!'],
  ['%', '%'],
  ['(', '('],
  [')', ')'],
  [',', ','],
  ['√', '√'],
]);

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  const calls: boolean[] = []; // one entry per open bracket: was it a function's bracket?
  let i = 0;
  while (i < src.length) {
    const rest = src.slice(i);
    const ch = rest[0];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    let m = /^\d{1,3}(?:,\d{3})+(?!\d)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(rest);
    if (m && calls[calls.length - 1]) {
      fail('inside a function, write 1000 not 1,000, because commas separate function inputs');
    }
    if (!m) m = /^(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(rest);
    if (m) {
      out.push({ k: 'num', text: m[0] });
      i += m[0].length;
      continue;
    }
    m = /^(?:[a-zA-Z][a-zA-Z0-9]*|π)/.exec(rest);
    if (m) {
      out.push({ k: 'id', text: m[0].toLowerCase() });
      i += m[0].length;
      continue;
    }
    const op = rest.startsWith('**') ? '**' : ch;
    const norm = OPS.get(op);
    if (!norm) fail(`unexpected character '${ch}'`);
    if (op === '(') {
      const prev = out[out.length - 1];
      calls.push(prev?.k === 'id' && FUNCS.has(prev.text));
    }
    if (op === ')') calls.pop();
    out.push({ k: 'op', text: norm });
    i += op.length;
  }
  return out;
}

const show = (t: Tok) => t.text;

class Parser {
  private i = 0;
  constructor(private readonly toks: Tok[]) {}

  run(): Val {
    if (!this.toks.length) fail('empty expression');
    const v = this.add();
    if (this.i < this.toks.length) fail(`unexpected '${show(this.toks[this.i])}'`);
    return v;
  }

  private peek(): Tok | undefined {
    return this.toks[this.i];
  }
  private isOp(s: string): boolean {
    const t = this.peek();
    return t?.k === 'op' && t.text === s;
  }
  private eat(s: string): boolean {
    if (!this.isOp(s)) return false;
    this.i++;
    return true;
  }

  private add(): Val {
    let left = this.mul().v;
    for (;;) {
      if (this.eat('+')) left = binop('+', left, this.mul().v);
      else if (this.eat('-')) left = binop('-', left, this.mul().v);
      else return left;
    }
  }

  private mul(): R {
    let left = this.unary();
    for (;;) {
      if (this.eat('*')) left = { v: binop('*', left.v, this.unary().v), pct: false };
      else if (this.eat('/')) left = { v: binop('/', left.v, this.unary().v), pct: false };
      else if (left.pct && this.word('of'))
        left = { v: binop('*', left.v, this.unary().v), pct: false };
      else if (!left.pct && this.startsOperand())
        left = { v: binop('*', left.v, this.unary().v), pct: false };
      else return left;
    }
  }

  private word(w: string): boolean {
    const t = this.peek();
    if (t?.k !== 'id' || t.text !== w) return false;
    this.i++;
    return true;
  }

  // Lets "2pi", "2(3+4)" and "2 sqrt(9)" mean multiplication.
  private startsOperand(): boolean {
    const t = this.peek();
    if (!t) return false;
    if (t.k === 'num') return false; // "1 000" or "12 34" is a typo, not 12 × 34
    if (t.k === 'op') return t.text === '(' || t.text === '√';
    if (CONSTS.has(t.text)) return true;
    return FUNCS.has(t.text) && this.toks[this.i + 1]?.text === '(';
  }

  private unary(): R {
    if (this.eat('-')) return { v: binop('-', ZERO, this.unary().v), pct: false };
    if (this.eat('+')) return this.unary();
    return this.power();
  }

  private power(): R {
    const base = this.postfix();
    if (this.eat('^')) return { v: pow(base.v, this.unary().v), pct: false };
    return base;
  }

  private postfix(): R {
    let r: R = { v: this.primary(), pct: false };
    for (;;) {
      if (this.eat('!')) r = { v: factorial(r.v), pct: false };
      else if (this.eat('%')) r = { v: binop('/', r.v, exact(rat(100n, 1n))), pct: true };
      else return r;
    }
  }

  private primary(): Val {
    const t = this.peek();
    if (!t) fail('the expression ends too early');
    if (t.k === 'num') {
      this.i++;
      return exact(parseNumber(t.text));
    }
    if (this.eat('(')) {
      const v = this.add();
      if (!this.eat(')')) fail("missing ')'");
      return v;
    }
    if (this.eat('√')) return sqrt(this.postfix().v);
    if (t.k === 'id') {
      this.i++;
      if (this.isOp('(')) return this.call(t.text);
      const c = CONSTS.get(t.text);
      if (c) return c;
      if (FUNCS.has(t.text)) fail(`${t.text} needs brackets, like ${t.text}(4)`);
      fail(`unknown name '${t.text}'`);
    }
    fail(`unexpected '${show(t)}'`);
  }

  private call(name: string): Val {
    this.i++; // the opening bracket
    const args: Val[] = [];
    if (!this.isOp(')')) {
      do args.push(this.add());
      while (this.eat(','));
    }
    if (!this.eat(')')) fail(`missing ')' after ${name}`);
    const f = FUNCS.get(name);
    if (!f) fail(name === 'log' ? "say log10 or ln, not 'log'" : `unknown function '${name}'`);
    if (args.length < f.min || args.length > f.max) {
      const want =
        f.min === f.max ? `${f.min}` : f.max > 9 ? `${f.min} or more` : `${f.min} to ${f.max}`;
      fail(`${name}() needs ${want} input${f.min === 1 && f.max === 1 ? '' : 's'}`);
    }
    return f.run(args);
  }
}

// Plain digits with thousands commas: 1234567 -> 1,234,567.
const group = (digits: string) => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');

function approxText(x: number): string {
  const s = Number(x.toPrecision(12));
  const str = String(s);
  if (str.includes('e')) return str;
  const neg = str.startsWith('-');
  const [ip, fp] = (neg ? str.slice(1) : str).split('.');
  return `${neg ? '-' : ''}${group(ip)}${fp ? `.${fp}` : ''}`;
}

// The decimal of n/d when it stops (only 2s and 5s in the denominator); null when it repeats.
function terminatingDecimal(n: bigint, d: bigint): string | null {
  let x = d;
  let twos = 0;
  let fives = 0;
  while (x % 2n === 0n) {
    x /= 2n;
    twos++;
  }
  while (x % 5n === 0n) {
    x /= 5n;
    fives++;
  }
  if (x !== 1n || Math.max(twos, fives) > 60) return null;
  const places = Math.max(twos, fives);
  const neg = n < 0n;
  const a = neg ? -n : n;
  const s = ((a * 10n ** BigInt(places)) / d).toString().padStart(places + 1, '0');
  const ip = s.slice(0, s.length - places);
  return `${neg ? '-' : ''}${group(ip)}.${s.slice(s.length - places)}`;
}

function resultText(v: Val): string {
  if (!v.ex) return `≈${approxText(v.x)}`;
  const { n, d } = v.q;
  if (d === 1n) return n < 0n ? `-${group((-n).toString())}` : group(n.toString());
  const frac = `${n < 0n ? '-' : ''}${n < 0n ? -n : n}/${d}`;
  const dec = terminatingDecimal(n, d);
  const x = ratToNum(v.q);
  return `${frac} = ${dec ?? `≈${Number.isFinite(x) && x !== 0 ? approxText(x) : sciText(v.q)}`}`;
}

// Shows the sum with × ÷ − symbols, as the user reads it.
const normalize = (text: string) =>
  text
    .replace(/\s+/g, ' ')
    .replace(/\*\*/g, '^')
    .replace(/\*/g, '×')
    .replace(/\//g, '÷')
    .replace(/-/g, '−');

function calcLine(src: string): string {
  const text = src.trim();
  if (text.length > MAX_LEN)
    return `${text.slice(0, 40)}… → expression is too long (limit 300 characters)`;
  const shown = normalize(text);
  try {
    const v = new Parser(tokenize(text)).run();
    return `${shown} = ${resultText(v)}`;
  } catch (e) {
    const msg = e instanceof CalcError ? e.message : 'that is too big to work out';
    return `${shown || '(empty)'} → ${msg}`;
  }
}

export const calculateTool: Tool = {
  name: 'calculate',
  description:
    'Exact arithmetic. Use it for ANY arithmetic in answers, homework or forms instead of mental maths. ' +
    'Pass "expression" (one string) or "expressions" (up to 20 strings, so a whole form\'s maths is one call). ' +
    'Supports + − × ÷ (also * / -), ^ and ** (right to left), % (postfix: "10%" is 0.1; "25% of 80" is 20), ' +
    'factorial 5! or factorial(5), parentheses, sqrt() or √, abs, round(x,n), floor, ceil, min, max, pi or π, e, ' +
    "sin/cos/tan (angles in degrees), log10, ln, and thousands commas like 10,000 (inside a function's brackets write 1000, not 1,000). " +
    'Results are exact fractions and decimals; irrational results are marked ≈ with 12 significant digits. ' +
    'Errors come back in plain words, e.g. "division by zero".',
  parameters: {
    type: 'object',
    properties: {
      expression: { type: 'string', description: 'One expression, e.g. "(1200 + 350) × 0.18"' },
      expressions: {
        type: 'array',
        items: { type: 'string' },
        maxItems: 20,
        description: 'Up to 20 expressions solved in one call',
      },
    },
  },
  label: (a) =>
    `Calculating ${Array.isArray(a.expressions) ? a.expressions.length : 1} expression(s)`,
  async run(args) {
    const list: unknown[] = Array.isArray(args.expressions)
      ? args.expressions
      : args.expression !== undefined
        ? [args.expression]
        : [];
    need(list.length, 'give an "expression" string or an "expressions" list');
    need(list.length <= 20, 'at most 20 expressions per call');
    const lines = list.map((e) =>
      typeof e === 'string'
        ? calcLine(e)
        : typeof e === 'number'
          ? calcLine(String(e))
          : 'expression must be text',
    );
    return { content: lines.join('\n') };
  },
};
