import { useEffect, useRef, useState } from 'react';

// Buttons under a message. Shown on hover and on keyboard focus; each one is a real button.
export function MessageActions({
  text,
  onRegenerate,
  onEdit,
}: {
  text: string;
  onRegenerate?: () => void;
  onEdit?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  return (
    <div className="msg-actions" role="group" aria-label="Message actions">
      <button className="ghost" onClick={() => void copy()}>
        {copied ? 'Copied' : 'Copy'}
      </button>
      {onEdit && (
        <button className="ghost" onClick={onEdit}>
          Edit
        </button>
      )}
      {onRegenerate && (
        <button className="ghost" onClick={onRegenerate}>
          Regenerate
        </button>
      )}
    </div>
  );
}

// The last question, open for editing. Save sends it again; Escape or Cancel leaves it as it was.
export function EditQuestion({
  initial,
  onSave,
  onCancel,
}: {
  initial: string;
  onSave: (text: string) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState(initial);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => box.current?.focus(), []);
  return (
    <form
      className="edit-question"
      onSubmit={(e) => (e.preventDefault(), text.trim() && onSave(text.trim()))}
      onKeyDown={(e) => e.key === 'Escape' && onCancel()}
    >
      <label className="sr-only" htmlFor="edit-question">
        Edit your message
      </label>
      <textarea
        id="edit-question"
        ref={box}
        rows={3}
        maxLength={20_000}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="edit-actions">
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="primary" disabled={!text.trim()}>
          Save and send
        </button>
      </div>
    </form>
  );
}
