import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { texToHtml } from '../packages/ui/src/math.ts';
import { Markdown } from '../packages/ui/src/components/Markdown.tsx';

const md = (text: string) => renderToStaticMarkup(createElement(Markdown, { text }));

describe('texToHtml', () => {
  it('stacks nested fractions', () => {
    const html = texToHtml('\\frac{1}{\\sqrt{2}}');
    expect(html).toContain('<span class="num">1</span>');
    expect(html).toContain('<span class="den"><span class="math-sqrt">');
    expect(html).toContain('<span class="math-rad">2</span>');
  });

  it('treats dfrac and tfrac as fractions', () => {
    expect(texToHtml('\\dfrac{a}{b}')).toContain('class="math-frac"');
    expect(texToHtml('\\tfrac{a}{b}')).toContain('class="math-frac"');
  });

  it('renders superscripts and subscripts', () => {
    expect(texToHtml('x^{2}')).toBe('x<sup>2</sup>');
    expect(texToHtml('a_1')).toBe('a<sub>1</sub>');
    expect(texToHtml('x^2_{n}')).toBe('x<sup>2</sup><sub>n</sub>');
  });

  it('renders square roots with an index and an overline radicand', () => {
    expect(texToHtml('\\sqrt{x+1}')).toBe(
      '<span class="math-sqrt">√<span class="math-rad">x+1</span></span>',
    );
    expect(texToHtml('\\sqrt[3]{x}')).toContain('<sup class="math-root">3</sup>');
    expect(texToHtml('\\sqrt[3]{x}')).toContain('<span class="math-rad">x</span>');
  });

  it('maps math symbols to characters', () => {
    expect(texToHtml('a \\times b \\div c \\le d \\ne e')).toBe('a × b ÷ c ≤ d ≠ e');
    expect(texToHtml('\\pi \\theta \\infty \\sum \\int \\to')).toBe('π θ ∞ ∑ ∫ →');
    expect(texToHtml('90^\\circ')).toBe('90°');
  });

  it('prints unknown commands as their name without the backslash', () => {
    expect(texToHtml('\\foo{x}')).toBe('foox');
  });

  it('keeps \\text content escaped', () => {
    const html = texToHtml('\\text{<script>alert(1)</script>}');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script');
  });

  it('escapes raw markup in plain characters', () => {
    expect(texToHtml('<img src=x onerror=alert(1)>')).not.toContain('<img');
  });

  it('boxes a boxed expression', () => {
    expect(texToHtml('\\boxed{42}')).toBe('<span class="math-box">42</span>');
  });
});

describe('Markdown math', () => {
  it('renders inline dollar math', () => {
    const html = md('Area is $\\frac{1}{2}bh$.');
    expect(html).toContain('class="math-inline"');
    expect(html).toContain('class="math-frac"');
  });

  it('renders inline \\( \\) math', () => {
    expect(md('Solve \\(x^2\\)')).toContain('<sup>2</sup>');
  });

  it('renders display $$ and \\[ blocks', () => {
    const multi = md('$$\nx = \\frac{-b}{2a}\n$$');
    expect(multi).toContain('md-math-block');
    expect(multi).toContain('class="math-frac"');
    expect(md('\\[ x^2 \\]')).toContain('md-math-block');
  });

  it('escapes markup inside dollar math', () => {
    const html = md('Try $<img src=x onerror=alert(1)>$ here');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img');
  });

  it('does not treat currency as math', () => {
    expect(md('I have $5 and $10 total')).not.toContain('math-inline');
    expect(md('It is $5 and$10')).not.toContain('math-inline');
  });

  it('leaves code spans and blocks untouched', () => {
    expect(md('Use `$x$` literally')).toContain('<code>$x$</code>');
    expect(md('Use `$x$` literally')).not.toContain('math-inline');
    expect(md('```\n$x$\n```')).not.toContain('math-inline');
  });
});

describe('texToHtml on hostile nesting', () => {
  it('falls back to escaped text instead of throwing', () => {
    expect(() => texToHtml('{'.repeat(20000))).not.toThrow();
    expect(() => texToHtml('\\frac{'.repeat(5000) + '1' + '}{2}'.repeat(5000))).not.toThrow();
    expect(texToHtml('<b>' + '{'.repeat(20000))).not.toContain('<b>');
  });
});

describe('Markdown math inside bold', () => {
  it('renders a bold final answer that is an equation', () => {
    const html = renderToStaticMarkup(
      createElement(Markdown, { text: '- **$\\frac{3}{8} + \\frac{5}{12} = \\frac{19}{24}$**' }),
    );
    expect(html).toContain('<strong><span class="math-inline">');
    expect(html).toContain('math-frac');
    expect(html).not.toContain('$');
  });
});

describe('markdown lists', () => {
  const html = (t: string) =>
    renderToStaticMarkup(createElement(Markdown, { text: t })).replace(/^<div class="md">|<\/div>$/g, '');
  it('keeps numbered steps numbered, in both 1. and 1) styles, and bullets as bullets', () => {
    expect(html('1. Open it\n2. Save it')).toBe('<ol start="1"><li>Open it</li><li>Save it</li></ol>');
    expect(html('3) Third\n4) Fourth')).toBe('<ol start="3"><li>Third</li><li>Fourth</li></ol>');
    expect(html('- a\n- b')).toBe('<ul><li>a</li><li>b</li></ul>');
  });
});

describe('larger maths', () => {
  it('draws matrices and cases instead of showing their source', () => {
    const m = texToHtml('A = \\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}');
    expect(m).toContain('env-pmatrix');
    expect(m.match(/<tr>/g)).toHaveLength(2);
    expect(m.match(/<td>/g)).toHaveLength(4);
    expect(m).not.toContain('begin');
    const c = texToHtml('f(x) = \\begin{cases} x & x \\ge 0 \\\\ -x & x < 0 \\end{cases}, x \\in \\mathbb{R}');
    expect(c).toContain('env-cases');
    expect(c).toContain('∈ ℝ');
    expect(c).not.toContain('mathbb');
  });
});
