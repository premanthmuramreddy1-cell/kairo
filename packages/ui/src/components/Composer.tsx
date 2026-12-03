import { useEffect, useRef, useState } from 'react';

// Floating composer: Enter sends, Shift+Enter adds a line, grows with the text.
export function Composer({ onSend, onStop, running, focusKey }: { onSend: (text: string) => Promise<boolean>; onStop: () => void; running: boolean; focusKey: string }) {
  const [text, setText] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    box.current?.focus();
  }, [focusKey]);
  useEffect(() => {
    const el = box.current!;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [text]);

  const send = async () => {
    if (!text.trim() || running) return;
    if (await onSend(text)) setText('');
  };

  return (
    <div className="composer">
      <label htmlFor="composer-input" className="sr-only">Message Kairo</label>
      <textarea
        id="composer-input"
        ref={box}
        rows={1}
        value={text}
        placeholder="Ask Kairo to make, find or explain anything…"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            send();
          }
        }}
      />
      {running ? (
        <button className="send stop" onClick={onStop} aria-label="Stop">■</button>
      ) : (
        <button className="send" onClick={send} disabled={!text.trim()} aria-label="Send">↑</button>
      )}
      <p className="hint" aria-hidden>⌘K commands · ↵ send · ⇧↵ new line</p>
    </div>
  );
}
