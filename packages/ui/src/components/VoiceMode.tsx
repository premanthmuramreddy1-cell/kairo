import { useEffect, useRef, useState } from 'react';
import type { HandsFreePhase } from '../handsfree';
import { speechText } from '../speech';
import { NanoOrb } from './NanoOrb';
import type { OrbState } from './Orb';

// The reply in short phrases the particles can spell out one at a time.
export function phrases(reply: string, max = 42): string[] {
  const out: string[] = [];
  for (const sentence of speechText(reply).split(/(?<=[.!?])\s+/)) {
    let line = '';
    for (const w of sentence.split(/\s+/).filter(Boolean)) {
      if (line && (line + ' ' + w).length > max) {
        out.push(line);
        line = w;
      } else line = line ? `${line} ${w}` : w;
    }
    if (line) out.push(line);
  }
  return out;
}

const orbSize = () => Math.round(Math.min(560, Math.min(window.innerWidth, window.innerHeight) * 0.78));

// Voice mode: the whole window is the orb. Kairo listens, answers aloud, and listens again.
// Esc (or the button) goes back to the chat; everything said is in that chat too.
export function VoiceMode(p: {
  phase: HandsFreePhase;
  thinking: boolean;
  speaking: boolean;
  level: () => number;
  heard: string;
  reply: string;
  error: string;
  onExit: () => void;
  onInterrupt: () => void; // stops Kairo talking, so it listens again
  onRetry: () => void; // asks for the microphone again
  failed?: string; // what was said but could not be sent
  onResend: () => void;
}) {
  const exitRef = useRef<HTMLButtonElement>(null);
  const [size, setSize] = useState(orbSize);
  useEffect(() => {
    const resize = () => setSize(orbSize());
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  // The answer, phrase by phrase, at about the pace it is spoken; then the particles go back to the orb.
  const [shown, setShown] = useState('');
  useEffect(() => {
    const list = phrases(p.reply);
    let i = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const next = () => {
      setShown(list[i] ?? '');
      if (i >= list.length) return;
      timer = setTimeout(next, Math.max(1600, list[i].length * 75));
      i++;
    };
    next();
    return () => clearTimeout(timer);
  }, [p.reply]);
  const onExit = useRef(p.onExit);
  onExit.current = p.onExit;
  useEffect(() => {
    exitRef.current?.focus();
    const keys = (e: KeyboardEvent) => {
      // Space would press the focused "Back to chat" button; in voice mode it does nothing.
      if (e.code === 'Space') {
        e.preventDefault();
        return;
      }
      if (e.key !== 'Escape' || e.type !== 'keydown') return;
      // Another window on top (command palette, an approval): its own Esc closes it first.
      if (document.querySelectorAll('[role="dialog"][aria-modal="true"]').length > 1) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onExit.current();
    };
    window.addEventListener('keydown', keys, true); // before the app's own Esc handlers
    window.addEventListener('keyup', keys, true);
    return () => {
      window.removeEventListener('keydown', keys, true);
      window.removeEventListener('keyup', keys, true);
    };
  }, []);

  const state: OrbState = p.speaking
    ? 'speaking'
    : p.thinking || p.phase === 'transcribing'
      ? 'thinking'
      : p.phase === 'hearing' || p.phase === 'waiting'
        ? 'listening'
        : 'idle';
  const status = p.speaking
    ? 'Speaking'
    : p.thinking
      ? 'Thinking'
      : p.phase === 'transcribing'
        ? 'Got it'
        : p.phase === 'hearing'
          ? 'Hearing you'
          : p.phase === 'waiting'
            ? 'Listening'
            : p.error
              ? "Kairo can't hear you"
              : 'Starting the microphone';
  return (
    <div
      className={`voice-mode vm-${state}`}
      role="dialog"
      aria-modal="true"
      aria-label="Voice mode"
    >
      <button
        className="vm-orb"
        onClick={p.speaking ? p.onInterrupt : undefined}
        aria-label={p.speaking ? 'Stop talking and listen' : status}
        tabIndex={p.speaking ? 0 : -1}
      >
        <NanoOrb size={size} state={state} level={p.level} text={shown} />
      </button>
      <p className="vm-status" aria-live="polite">
        {status}
      </p>
      {/* What was heard and said, for screen readers; on screen the particles spell it out. */}
      <div className="sr-only" aria-live="polite">
        {p.heard && <p>You said: {p.heard}</p>}
        {p.reply && <p>{speechText(p.reply)}</p>}
      </div>
      <div className="vm-captions">
        {p.error && <p className="vm-error" role="alert">{p.error}</p>}
        {p.failed && (
          <button className="vm-retry" onClick={p.onResend}>
            Send it again
          </button>
        )}
        {p.error && p.phase === 'off' && (
          <button className="vm-retry" onClick={p.onRetry}>
            Try the microphone again
          </button>
        )}
      </div>
      <footer className="vm-foot">
        <span className="muted small">
          Just talk. Say “Kairo” to cut in while it speaks, or “exit voice mode” or press <kbd>Esc</kbd> to go back to the chat.
        </span>
        <button ref={exitRef} className="ghost vm-exit" onClick={p.onExit}>
          Back to chat
        </button>
      </footer>
    </div>
  );
}
