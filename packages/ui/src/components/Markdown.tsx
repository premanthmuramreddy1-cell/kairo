import { memo, useEffect, useState, type ReactNode } from 'react';
import { texToHtml } from '../math';

// Small, safe markdown: paragraphs, lists, headings, quotes, tables, fenced code, **bold**, `code`,
// [label](https://…) links, [n] citation chips and TeX math ($…$, \(…\), $$…$$, \[…\]). Math is
// escaped by texToHtml, the only HTML path. Links are limited to http(s).
const LIST = /^\s*(?:[-*•]|\d+[.)])\s+/;

function inline(text: string): ReactNode[] {
  // $…$: no space after the opening $ or before the closing $, and no digit after the closing $ (so
  // "$5 and $10" stays currency). Math never spans a backtick, so code spans are not touched.
  const re =
    /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|\[(\d{1,2})\]|\$(?=\S)([^$`\n]*?\S)\$(?!\d)|\\\(([^`\n]+?)\\\)/g;
  const out: ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const k = out.length;
    if (m[1] !== undefined)
      out.push(<strong key={k}>{inline(m[1])}</strong>); // bold answers often hold math
    else if (m[2] !== undefined) out.push(<code key={k}>{m[2]}</code>);
    else if (m[3] !== undefined)
      out.push(
        <a key={k} href={m[4]} target="_blank" rel="noreferrer">
          {m[3]}
        </a>,
      );
    else if (m[6] !== undefined || m[7] !== undefined)
      out.push(
        <span
          key={k}
          className="math-inline"
          dangerouslySetInnerHTML={{ __html: texToHtml(m[6] ?? m[7]) }}
        />,
      );
    else
      out.push(
        <sup key={k} className="cite">
          {m[5]}
        </sup>,
      );
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    navigator.clipboard?.writeText(code).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => undefined,
    );
  return (
    <figure className="md-code">
      <figcaption className="md-code-head">
        <span>{lang || 'text'}</span>
        <button type="button" className="md-copy" onClick={copy} aria-live="polite">
          {copied ? 'Copied' : 'Copy'}
        </button>
      </figcaption>
      <pre>
        <code>{code}</code>
      </pre>
    </figure>
  );
}

const isTableRow = (l: string) => /^\s*\|.*\|\s*$/.test(l);
const cells = (l: string) =>
  l
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((c) => c.trim());

// Memoized: a streaming reply re-renders the thread on every event, but unchanged messages keep the same text.
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const lines = text.split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const k = blocks.length;

    const fence = line.match(/^\s*```\s*([\w+-]*)/);
    if (fence) {
      const body: string[] = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) body.push(lines[i]);
      i++; // closing fence, or end of text if the model never closed it
      blocks.push(<CodeBlock key={k} lang={fence[1]} code={body.join('\n')} />);
      continue;
    }

    // Display math: $$…$$ or \[…\], each on one line or across lines. Unclosed markers stay text.
    const disp = line.trim().match(/^(\$\$|\\\[)(.*)$/);
    if (disp) {
      const close = disp[1] === '$$' ? '$$' : '\\]';
      const at = disp[2].indexOf(close);
      let tex: string | null = null;
      if (at >= 0 && disp[2].slice(at + close.length).trim() === '') {
        tex = disp[2].slice(0, at);
        i++;
      } else if (at < 0) {
        const parts = [disp[2]];
        let j = i + 1;
        for (; j < lines.length; j++) {
          const end = lines[j].indexOf(close);
          if (end >= 0) {
            parts.push(lines[j].slice(0, end));
            break;
          }
          parts.push(lines[j]);
        }
        if (
          j < lines.length &&
          lines[j].slice(lines[j].indexOf(close) + close.length).trim() === ''
        ) {
          tex = parts.join('\n');
          i = j + 1;
        }
      }
      if (tex !== null) {
        blocks.push(
          <div
            key={k}
            className="md-math-block"
            dangerouslySetInnerHTML={{ __html: texToHtml(tex) }}
          />,
        );
        continue;
      }
    }

    if (isTableRow(line) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] ?? '')) {
      const head = cells(line);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && isTableRow(lines[i]); i++) rows.push(cells(lines[i]));
      blocks.push(
        <div key={k} className="md-table-wrap">
          <table>
            <thead>
              <tr>
                {head.map((c, j) => (
                  <th key={j}>{inline(c)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>
                  {r.map((c, j) => (
                    <td key={j}>{inline(c)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    if (/^\s*>/.test(line)) {
      const quote: string[] = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++)
        quote.push(lines[i].replace(/^\s*>\s?/, ''));
      blocks.push(<blockquote key={k}>{inline(quote.join(' '))}</blockquote>);
      continue;
    }

    if (LIST.test(line)) {
      const items: string[] = [];
      for (; i < lines.length && LIST.test(lines[i]); i++) items.push(lines[i].replace(LIST, ''));
      const lis = items.map((b, j) => <li key={j}>{inline(b)}</li>);
      // Numbered steps keep their numbers: "1." and "1)" both start an ordered list.
      const first = /^\s*(\d+)[.)]/.exec(line);
      blocks.push(
        first ? (
          <ol key={k} start={Number(first[1])}>
            {lis}
          </ol>
        ) : (
          <ul key={k}>{lis}</ul>
        ),
      );
      continue;
    }

    i++;
    if (!line.trim()) continue;
    const heading = line.match(/^(#{1,6})\s+(.*)/);
    blocks.push(
      heading ? (
        <p key={k} className={`md-h md-h${Math.min(heading[1].length, 3)}`}>
          {inline(heading[2])}
        </p>
      ) : (
        <p key={k}>{inline(line)}</p>
      ),
    );
  }
  return <div className="md">{blocks}</div>;
});

// The first `n` characters, extended to the end of the word so a reveal never shows half a word.
export function cutAt(text: string, n: number): string {
  if (n >= text.length) return text;
  const end = text.slice(n).search(/\s/);
  return end < 0 ? text : text.slice(0, n + end);
}

// A new answer writes itself in over about two seconds, whatever its length, so it reads like
// it is being typed without making anyone wait. Older answers and reduced motion show at once.
export function RevealMarkdown({ text, animate }: { text: string; animate: boolean }) {
  const [n, setN] = useState(() =>
    animate && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : text.length,
  );
  useEffect(() => {
    if (n >= text.length) return;
    const step = Math.max(3, Math.ceil(text.length / 120));
    const raf = requestAnimationFrame(() => setN((v) => v + step));
    return () => cancelAnimationFrame(raf);
  }, [n, text.length]);
  const done = n >= text.length;
  return (
    <div className={done ? undefined : 'revealing'} aria-busy={!done}>
      <Markdown text={done ? text : cutAt(text, n)} />
    </div>
  );
}
