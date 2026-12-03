const CONTEXT = 2;
const MAX_CELLS = 4_000_000; // LCS table limit (~2000 x 2000 lines)

// Unified-style line diff ("+ added", "- removed", "  kept", "…" between hunks) for the approval preview.
export function lineDiff(before: string, after: string): string {
  const a = before.split('\n');
  const b = after.split('\n');
  if (a.length * b.length > MAX_CELLS) {
    return `Large change: ${a.length} lines before, ${b.length} lines after (too big to show line by line).`;
  }
  // Longest common subsequence, filled from the end so the walk below goes forward.
  const lcs = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);

  const ops: { tag: ' ' | '-' | '+'; text: string }[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) (ops.push({ tag: ' ', text: a[i++] }), j++);
    // On a tie show the removal first, the way people read a change.
    else if (i < a.length && (j === b.length || lcs[i + 1][j] >= lcs[i][j + 1]))
      ops.push({ tag: '-', text: a[i++] });
    else ops.push({ tag: '+', text: b[j++] });
  }
  if (!ops.some((o) => o.tag !== ' ')) return 'No changes.';

  // Keep changed lines plus a little context around them.
  const keep = ops.map((o, k) =>
    ops.slice(Math.max(0, k - CONTEXT), k + CONTEXT + 1).some((n) => n.tag !== ' '),
  );
  const out: string[] = [];
  ops.forEach((o, k) => {
    if (keep[k]) out.push(`${o.tag} ${o.text}`);
    else if (keep[k - 1]) out.push('…');
  });
  return out.join('\n');
}
