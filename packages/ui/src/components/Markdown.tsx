import { useState, type ReactNode } from 'react';

// Small, safe markdown: paragraphs, lists, headings, quotes, tables, fenced code, **bold**, `code`,
// [label](https://…) links and [n] citation chips. Builds React elements only, never raw HTML, so
// model output can't inject markup. Links are limited to http(s).
function inline(text: string): ReactNode[] {
  const re = /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|\[(\d{1,2})\]/g;
  const out: ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const k = out.length;
    if (m[1] !== undefined) out.push(<strong key={k}>{m[1]}</strong>);
    else if (m[2] !== undefined) out.push(<code key={k}>{m[2]}</code>);
    else if (m[3] !== undefined)
      out.push(
        <a key={k} href={m[4]} target="_blank" rel="noreferrer">
          {m[3]}
        </a>,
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

export function Markdown({ text }: { text: string }) {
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

    if (/^\s*(?:[-*•]|\d+\.)\s+/.test(line)) {
      const items: string[] = [];
      for (; i < lines.length && /^\s*(?:[-*•]|\d+\.)\s+/.test(lines[i]); i++)
        items.push(lines[i].replace(/^\s*(?:[-*•]|\d+\.)\s+/, ''));
      blocks.push(
        <ul key={k}>
          {items.map((b, j) => (
            <li key={j}>{inline(b)}</li>
          ))}
        </ul>,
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
}
