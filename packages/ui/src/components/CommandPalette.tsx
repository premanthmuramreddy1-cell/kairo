import { useEffect, useMemo, useState } from 'react';

export interface Command {
  id: string;
  label: string;
  hint?: string;
  run: () => void;
}

// ⌘K / Ctrl+K: fuzzy-ish filter, arrows to move, Enter to run, Esc to close.
export function CommandPalette({ commands, onClose }: { commands: Command[]; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const shown = useMemo(() => commands.filter((c) => c.label.toLowerCase().includes(q.toLowerCase())).slice(0, 12), [commands, q]);
  useEffect(() => setSel(0), [q]);

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Command palette" onMouseDown={(e) => e.stopPropagation()}>
        <input
          autoFocus
          aria-label="Type a command"
          placeholder="Type a command or chat name…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onClose();
            if (e.key === 'ArrowDown') (e.preventDefault(), setSel((s) => Math.min(s + 1, shown.length - 1)));
            if (e.key === 'ArrowUp') (e.preventDefault(), setSel((s) => Math.max(s - 1, 0)));
            if (e.key === 'Enter' && shown[sel]) (onClose(), shown[sel].run());
          }}
        />
        <ul role="listbox" aria-label="Commands">
          {shown.map((c, i) => (
            <li key={c.id} role="option" aria-selected={i === sel} className={i === sel ? 'sel' : ''} onMouseEnter={() => setSel(i)} onClick={() => (onClose(), c.run())}>
              {c.label}
              {c.hint && <span className="muted">{c.hint}</span>}
            </li>
          ))}
          {!shown.length && <li className="muted">No matches</li>}
        </ul>
      </div>
    </div>
  );
}
