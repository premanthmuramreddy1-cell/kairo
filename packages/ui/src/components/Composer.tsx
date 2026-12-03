import { useEffect, useRef, useState } from 'react';
import type { Voice } from '../voice';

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
  onSend: (text: string) => Promise<boolean>;
  onStop: () => void;
  running: boolean;
  focusKey: string;
  voice: Voice;
  draft: { text: string } | null;
}) {
  const [text, setText] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);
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

  const send = async () => {
    if (!text.trim() || running) return;
    if (await onSend(text)) setText('');
  };
  const busy = voice.listening || voice.transcribing;

  return (
    <div className="composer">
      <label htmlFor="composer-input" className="sr-only">
        Message Kairo
      </label>
      <textarea
        id="composer-input"
        ref={box}
        rows={1}
        value={text}
        placeholder={
          voice.listening
            ? 'Listening… let go to send'
            : voice.transcribing
              ? 'Writing down what you said…'
              : 'Ask Kairo to make, find or explain anything…'
        }
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            send();
          }
        }}
      />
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
        <button className="send" onClick={send} disabled={!text.trim() || busy} aria-label="Send">
          ↑
        </button>
      )}
      <p className="hint" aria-hidden>
        ⌘K commands · ↵ send · ⇧↵ new line · hold Space to talk
      </p>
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
