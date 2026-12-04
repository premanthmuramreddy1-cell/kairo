import { describe, expect, it } from 'vitest';
import { calculateTool } from '../packages/core/src/tools/calc';

const ctx = {} as any;
const run = async (args: object) => (await calculateTool.run(args, ctx)).content as string;
// Full output line, e.g. "1÷3 + 1÷6 = 1/2 = 0.5"
const line = async (expr: string) => run({ expression: expr });
// Just the result part (after the first " = ")
const res = async (expr: string) => {
  const out = await line(expr);
  return out.slice(out.indexOf(' = ') + 3);
};

describe('calculate: precedence and associativity', () => {
  it('multiplies before adding', async () => {
    expect(await res('2+3*4')).toBe('14');
  });
  it('respects parentheses', async () => {
    expect(await res('(2+3)*4')).toBe('20');
  });
  it('powers are right-associative', async () => {
    expect(await res('2^3^2')).toBe('512');
    expect(await res('2**3**2')).toBe('512');
  });
  it('unary minus binds looser than power', async () => {
    expect(await res('-2^2')).toBe('-4');
  });
  it('handles unary minus after an operator', async () => {
    expect(await res('2*-3')).toBe('-6');
  });
  it('accepts unicode operators', async () => {
    expect(await res('50 ÷ 10 × 3 − 1')).toBe('14');
  });
  it('multiplies by juxtaposition', async () => {
    expect(await res('2(3+4)')).toBe('14');
    expect(await res('3pi')).toMatch(/^≈9\.42477796/);
  });
  it('shows the normalized expression with × ÷ − symbols', async () => {
    expect(await line('50/10*3-1')).toBe('50÷10×3−1 = 14');
  });
});

describe('calculate: exactness', () => {
  it('0.1 + 0.2 is exactly 3/10', async () => {
    expect(await res('0.1+0.2')).toBe('3/10 = 0.3');
  });
  it('1/3 + 1/6 is exactly 1/2', async () => {
    expect(await res('1/3+1/6')).toBe('1/2 = 0.5');
  });
  it('2^100 is exact with thousands separators', async () => {
    expect(await res('2^100')).toBe('1,267,650,600,228,229,401,496,703,205,376');
  });
  it('non-terminating fractions are marked approximate', async () => {
    expect(await res('7/3')).toBe('7/3 = ≈2.33333333333');
  });
  it('negative fractions keep their sign', async () => {
    expect(await res('1-3/2')).toBe('-1/2 = -0.5');
  });
  it('sqrt of a perfect square is exact', async () => {
    expect(await res('sqrt(16)')).toBe('4');
    expect(await res('sqrt(9/4)')).toBe('3/2 = 1.5');
  });
  it('sqrt of a non-square is approximate', async () => {
    expect(await res('sqrt(2)')).toBe('≈1.41421356237');
    expect(await res('√(2)')).toBe('≈1.41421356237');
  });
  it('exact squared irrational snaps back to an exact whole number', async () => {
    expect(await res('sqrt(2)*sqrt(2)')).toBe('2');
  });
  it('trig works in degrees and snaps exact zeros', async () => {
    expect(await res('sin(180)')).toBe('0');
    expect(await res('cos(0)')).toBe('1');
    expect(await res('sin(30)')).toBe('≈0.5');
  });
  it('logs snap exact powers of ten', async () => {
    expect(await res('log10(1000)')).toBe('3');
    expect(await res('ln(1)')).toBe('0');
  });
  it('approximate constants are marked', async () => {
    expect(await res('pi')).toBe('≈3.14159265359');
    expect(await res('2 × π')).toMatch(/^≈6\.28318530718$/);
  });
});

describe('calculate: numbers', () => {
  it('reads thousands commas', async () => {
    expect(await res('10,000')).toBe('10,000');
    expect(await res('1,000,000 * 3')).toBe('3,000,000');
    expect(await res('10,000 / 4')).toBe('2,500');
  });
  it('reads scientific notation', async () => {
    expect(await res('1e3 + 1')).toBe('1,001');
    expect(await res('1.5e-1')).toBe('3/20 = 0.15');
  });
  it('keeps a comma as an argument separator outside a function', async () => {
    expect(await res('min(1000, 250)')).toBe('250');
  });
  it('refuses commas inside a function rather than guessing', async () => {
    expect(await line('max(100,200)')).toContain('inside a function');
  });
});

describe('calculate: percent', () => {
  it('postfix percent divides by 100', async () => {
    expect(await res('10%')).toBe('1/10 = 0.1');
  });
  it('x% of y', async () => {
    expect(await res('25% of 80')).toBe('20');
  });
  it('percent of inside a sum', async () => {
    expect(await res('200 + 10% of 200')).toBe('220');
  });
  it('a number straight after % is refused, not read as modulo', async () => {
    expect(await line('5 % 3')).toContain("unexpected '3'");
  });
});

describe('calculate: functions', () => {
  it('factorial', async () => {
    expect(await res('5!')).toBe('120');
    expect(await res('0!')).toBe('1');
    expect(await res('factorial(6)')).toBe('720');
  });
  it('100! is exact (158 digits)', async () => {
    const out = await res('100!');
    expect(out.startsWith('93,326,215,443,944,152')).toBe(true);
    expect(out.replace(/,/g, '').length).toBe(158);
  });
  it('round, floor, ceil, abs', async () => {
    expect(await res('round(2.5,0)')).toBe('3');
    expect(await res('round(-2.5)')).toBe('-3');
    expect(await res('round(3.14159,2)')).toBe('157/50 = 3.14');
    expect(await res('round(1234.5678,2)')).toBe('123457/100 = 1,234.57');
    expect(await res('floor(-1.5)')).toBe('-2');
    expect(await res('ceil(1.2)')).toBe('2');
    expect(await res('abs(-7/2)')).toBe('7/2 = 3.5');
  });
  it('min and max take several inputs', async () => {
    expect(await res('max(3,7,5)')).toBe('7');
    expect(await res('min(3,7,5)')).toBe('3');
  });
  it('log10 and ln need a positive number', async () => {
    expect(await line('ln(0)')).toContain('log needs a number above 0');
  });
  it('tan at 90 degrees is refused', async () => {
    expect(await line('tan(90)')).toContain('tan is undefined');
  });
});

describe('calculate: errors in plain words', () => {
  it('division by zero', async () => {
    expect(await line('1/0')).toContain('division by zero');
  });
  it('unknown name', async () => {
    expect(await line('foo + 1')).toContain("unknown name 'foo'");
  });
  it('unknown function', async () => {
    expect(await line('foo(2)')).toContain("unknown function 'foo'");
  });
  it('log without base', async () => {
    expect(await line('log(10)')).toContain('log10 or ln');
  });
  it('function without brackets', async () => {
    expect(await line('sqrt 4')).toContain('needs brackets');
  });
  it('missing closing bracket', async () => {
    expect(await line('(1+2')).toContain("missing ')'");
  });
  it('ends too early', async () => {
    expect(await line('2 +')).toContain('ends too early');
  });
  it('unexpected character', async () => {
    expect(await line('2 $ 3')).toContain("unexpected character '$'");
  });
  it('negative square root', async () => {
    expect(await line('sqrt(-4)')).toContain("can't take the square root of a negative number");
  });
  it('wrong argument count', async () => {
    expect(await line('sqrt(1,2)')).toContain('sqrt() needs 1 input');
  });
  it('empty expression', async () => {
    expect(await line('   ')).toContain('empty expression');
  });
});

describe('calculate: limits', () => {
  it('refuses expressions over 300 characters', async () => {
    expect(await line('1+'.repeat(160) + '1')).toContain('expression is too long');
  });
  it('refuses exponents over 10,000', async () => {
    expect(await line('2^10001')).toContain('exponent too large (limit 10,000)');
  });
  it('refuses results over 2,000 digits, in plain words', async () => {
    expect(await line('2^10000')).toContain('too long to work out exactly');
  });
  it('refuses factorials over 1,000', async () => {
    expect(await line('1001!')).toContain('factorial is limited to 1,000');
  });
  it('refuses 1000! because it has more than 2,000 digits', async () => {
    expect(await line('1000!')).toContain('too long to work out exactly');
  });
});

describe('calculate: tool contract', () => {
  it('solves a batch of expressions, one line each, errors do not stop the rest', async () => {
    const out = await run({ expressions: ['1+1', '1/0', '3*3'] });
    const lines = out.split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('= 2');
    expect(lines[1]).toContain('division by zero');
    expect(lines[2]).toContain('= 9');
  });
  it('accepts a single number as an expression', async () => {
    expect(await run({ expression: 42 })).toBe('42 = 42');
  });
  it('rejects more than 20 expressions', async () => {
    await expect(run({ expressions: Array(21).fill('1+1') })).rejects.toThrow('at most 20');
  });
  it('rejects a call with no expression', async () => {
    await expect(run({})).rejects.toThrow('give an "expression"');
  });
  it('is named calculate and described as the arithmetic tool', () => {
    expect(calculateTool.name).toBe('calculate');
    expect(calculateTool.description).toContain('ANY arithmetic');
  });
});

describe('calculate: review fixes', () => {
  it('works out 2^3000 (904 digits) instead of calling it too long', async () => {
    expect((await res('2^3000')).replace(/,/g, '')).toBe((2n ** 3000n).toString());
  });
  it('refuses two numbers side by side instead of multiplying them', async () => {
    expect(await line('1 000 + 5')).toMatch(/unexpected/);
    expect(await line('12 34')).toMatch(/unexpected/);
    expect(await line('1.2.3')).toMatch(/unexpected/);
    expect(await res('2(3+4)')).toBe('14');
  });
  it('shows huge and tiny fractions in scientific notation, never Infinity or 0', async () => {
    expect(await res('10^400/3')).toMatch(/≈3\.33333333333e399$/);
    expect(await res('1/(3*10^400)')).toMatch(/≈3\.33333333333e-401$/);
  });
});
