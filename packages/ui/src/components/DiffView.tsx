// Shows a line diff from core ("+ added", "- removed", "  kept", "…"); marks carry the meaning, colour only helps.
export function DiffView({ diff }: { diff: string }) {
  return (
    <pre className="diff" aria-label="Proposed change">
      {diff.split('\n').map((line, i) => {
        const kind = line.startsWith('+ ')
          ? 'add'
          : line.startsWith('- ')
            ? 'del'
            : line === '…'
              ? 'gap'
              : 'ctx';
        return (
          <span key={i} className={`diff-${kind}`}>
            {line}
            {'\n'}
          </span>
        );
      })}
    </pre>
  );
}
