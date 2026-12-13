import { useEffect, useRef, useState } from 'react';
import { PALETTE_KEY } from '../speech';
import { api } from '../api';
import type { Voice } from '../voice';
import { learn, model, suggest } from '../predict';

const MAX_FILES = 5;
const MAX_BYTES = 20 * 1024 * 1024;
type Chip = { id: string; name: string; size: number };
const toBase64 = async (file: File) => {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};

const typing = (el: EventTarget | null) =>
  el instanceof HTMLElement &&
  (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT|BUTTON|A)$/.test(el.tagName));

// Floating composer: Enter sends, Shift+Enter adds a line, grows with the text. Hold the mic (or Space) to talk.
export function Composer({
  onSend,
  onStop,
  running,
  focusKey,
  voice,
  draft,
}: {
  onSend: (text: string, attachments?: string[]) => Promise<boolean>;
  onStop: () => void;
  running: boolean;
  focusKey: string;
  voice: Voice;
  draft: { text: string } | null;
}) {
  const [text, setText] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [chips, setChips] = useState<Chip[]>([]); // files staged for the next message
  const [dragging, setDragging] = useState(false);
  const [notice, setNotice] = useState('');
  // Chips plus uploads in flight. A ref, so two drops in a row cannot both see the same free room.
  const held = useRef(0);
  const addFiles = async (list: FileList | File[]) => {
    const files = Array.from(list);
    const room = MAX_FILES - held.current;
    if (files.length > room) setNotice(`You can attach up to ${MAX_FILES} files to one message.`);
    const picked = files.slice(0, Math.max(room, 0));
    held.current += picked.length;
    for (const file of picked) {
      if (file.size > MAX_BYTES) {
        setNotice(`${file.name} is over 20 MB. Attach a smaller file.`);
        held.current--;
        continue;
      }
      try {
        const up = await api.addAttachment(file.name, await toBase64(file));
        setChips((c) => [...c, { id: up.id, name: up.name, size: up.size }]);
        setNotice('');
      } catch (e) {
        setNotice((e as Error).message);
        held.current--;
      }
    }
  };
  // Drop files anywhere in the window; the overlay shows while files are dragged over it.
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      setDragging(true);
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) setDragging(false);
    };
    const over = (e: DragEvent) => hasFiles(e) && e.preventDefault();
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      void addFiles(e.dataTransfer!.files);
    };
    addEventListener('dragenter', enter);
    addEventListener('dragleave', leave);
    addEventListener('dragover', over);
    addEventListener('drop', drop);
    return () => {
      removeEventListener('dragenter', enter);
      removeEventListener('dragleave', leave);
      removeEventListener('dragover', over);
      removeEventListener('drop', drop);
    };
  }, []);
  useEffect(() => {
    box.current?.focus();
  }, [focusKey]);
  useEffect(() => {
    if (draft) setText(draft.text); // a dictated message that could not be sent stays editable
  }, [draft]);
  useEffect(() => {
    const el = box.current!;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [text]);

  // Switching chats unmounts the composer: a key still down must not keep recording.
  useEffect(() => () => voice.cancelTalk(), [voice.cancelTalk]);

  // Hold Space to talk when not typing (or when the message box is empty).
  const textRef = useRef(text);
  textRef.current = text;
  // Set only when Space starts an attempt, so a stray Space keyup cannot end a pointer-started hold.
  const spaceHeld = useRef(false);
  useEffect(() => {
    const ok = (e: KeyboardEvent) =>
      e.code === 'Space' &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !document.querySelector('.voice-mode') && // voice mode already listens
      (!typing(e.target) || (e.target === box.current && !textRef.current));
    const down = (e: KeyboardEvent) => {
      if (!ok(e)) return;
      e.preventDefault();
      if (e.repeat) return;
      spaceHeld.current = voice.startTalk();
    };
    const up = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || !spaceHeld.current) return;
      e.preventDefault();
      spaceHeld.current = false;
      void voice.endTalk(true);
    };
    // Window blur means the Space keyup may never arrive: forget the hold.
    const lost = () => (spaceHeld.current = false);
    addEventListener('keydown', down);
    addEventListener('keyup', up);
    addEventListener('blur', lost);
    return () => (
      removeEventListener('keydown', down),
      removeEventListener('keyup', up),
      removeEventListener('blur', lost)
    );
  }, [voice]);

  const [queued, setQueued] = useState<string>();
  useEffect(() => {
    if (queued === undefined || running) return;
    setQueued(undefined);
    if (queued === focusKey) void send();
  }, [running, queued, focusKey]);
  const send = async () => {
    if (!text.trim() && !chips.length) return;
    // Pressed Enter while a reply is coming: sent when it finishes, to this chat only.
    if (running) return setNotice('Will send when this reply finishes.'), setQueued(focusKey);
    setNotice('');
    const sent = chips.map((c) => c.id);
    if (await onSend(text, sent)) {
      learn(text);
      setText('');
      held.current -= sent.length;
      setChips((all) => all.filter((x) => !sent.includes(x.id)));
    }
  };
  const busy = voice.listening || voice.transcribing;
  // While typing: get connections ready and show what Kairo has understood so far.
  const [understood, setUnderstood] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    const t = setTimeout(() => {
      if (!text.trim()) return setUnderstood(null);
      api.prime(text).then(
        (u) => current && setUnderstood(u),
        () => current && setUnderstood(null), // a hint only: sending works without it
      );
    }, 200);
    return () => ((current = false), clearTimeout(t));
  }, [text]);
  // Next-word guess shown faintly after the caret; Tab or → (at the end) takes it.
  const [caretAtEnd, setCaretAtEnd] = useState(true);
  const ghost = caretAtEnd && !busy ? suggest(model(), text) : '';

  return (
    <div className="composer">
      {dragging && (
        <div className="drop-overlay" role="status">
          Drop files to attach them to your message
        </div>
      )}
      <label htmlFor="composer-input" className="sr-only">
        Message Kairo
      </label>
      {chips.length > 0 && (
        <ul className="attach-chips" aria-label="Attached files">
          {chips.map((c) => (
            <li key={c.id}>
              <span>{c.name}</span>
              <span className="muted">{Math.max(1, Math.round(c.size / 1024))} KB</span>
              <button
                className="chip-x"
                aria-label={`Remove ${c.name}`}
                onClick={() => {
                  held.current--;
                  setChips((all) => all.filter((x) => x.id !== c.id));
                }}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <button
        className="attach"
        aria-label="Attach files"
        disabled={chips.length >= MAX_FILES}
        onClick={() => fileInput.current?.click()}
      >
        <svg viewBox="0 0 24 24" aria-hidden width="20" height="20">
          <path
            d="M16.5 6.5 8.7 14.3a2 2 0 0 0 2.8 2.8l7.1-7.1a4 4 0 0 0-5.7-5.7L5.7 11.4a6 6 0 0 0 8.5 8.5l6.4-6.4"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      </button>
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          void addFiles(e.target.files ?? []);
          e.target.value = '';
        }}
      />
      <div className="ghost-wrap">
      {ghost && (
        <div className="ghost-text" aria-hidden>
          <span className="ghost-typed">{text}</span>
          <span className="ghost-hint">{ghost}</span>
        </div>
      )}
      <textarea
        id="composer-input"
        aria-describedby={ghost ? 'ghost-help' : undefined}
        onSelect={(e) => setCaretAtEnd(e.currentTarget.selectionStart === e.currentTarget.value.length)}
        ref={box}
        rows={1}
        value={text}
        onPaste={(e) => {
          if (!e.clipboardData.files.length) return;
          e.preventDefault(); // pasted files attach; pasted text still pastes as text
          void addFiles(e.clipboardData.files);
        }}
        placeholder={
          voice.listening
            ? 'Listening… let go to send'
            : voice.transcribing
              ? 'Writing down what you said…'
              : 'Ask Kairo to make, find or explain anything…'
        }
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (ghost && (e.key === 'Tab' || e.key === 'ArrowRight') && !e.shiftKey && caretAtEnd) {
            e.preventDefault();
            setText(text + ghost);
            return;
          }
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            send();
          }
        }}
      />
      {ghost && (
        <span id="ghost-help" className="sr-only">
          Suggestion: {ghost}. Press Tab to accept.
        </span>
      )}
      </div>
      <button
        className={`mic ${voice.listening ? 'on' : ''}`}
        aria-label={voice.listening ? 'Listening, release to send' : 'Hold to talk'}
        aria-pressed={voice.listening}
        disabled={voice.transcribing}
        onPointerDown={(e) => (e.currentTarget.setPointerCapture(e.pointerId), voice.startTalk())}
        onPointerUp={() => void voice.endTalk()}
        onPointerCancel={() => void voice.endTalk(true)}
        onKeyDown={(e) =>
          (e.key === ' ' || e.key === 'Enter') &&
          (e.preventDefault(), e.stopPropagation(), !e.repeat && voice.startTalk())
        }
        onKeyUp={(e) =>
          (e.key === ' ' || e.key === 'Enter') && (e.stopPropagation(), void voice.endTalk())
        }
      >
        <svg viewBox="0 0 24 24" aria-hidden width="20" height="20">
          <path
            d="M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-2.08A7 7 0 0 0 19 12h-2Z"
            fill="currentColor"
          />
        </svg>
      </button>
      {running ? (
        <button className="send stop" onClick={onStop} aria-label="Stop">
          ■
        </button>
      ) : (
        <button
          className="send"
          onClick={send}
          disabled={(!text.trim() && !chips.length) || busy}
          aria-label="Send"
        >
          ↑
        </button>
      )}
      {understood && text.trim() && (
        <p className="understood" role="status">
          Ready to {understood}
        </p>
      )}
      <p className="hint" aria-hidden>
        <span className="hint-wide">{PALETTE_KEY} commands · </span>↵ send · ⇧↵ new line<span className="hint-wide"> · hold Space to talk</span>
      </p>
      {notice && (
        <p className="error attach-notice" role="alert">
          {notice}
        </p>
      )}
      <span className="sr-only" role="status">
        {voice.listening
          ? 'Listening'
          : voice.transcribing
            ? 'Transcribing your voice message'
            : ''}
      </span>
    </div>
  );
}
