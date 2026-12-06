import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import { sentences, speechText } from './speech';

const MIN_HOLD_MS = 350; // shorter presses are taps, not speech
const MAX_HOLD_MS = 120_000;

// Kairo's voice: soft, warm and calm. The browser can only use voices the OS already has, so this picks
// the gentlest natural one (macOS Ava/Samantha/Zoe, Windows Aria/Jenny, Chrome's UK female) and then
// speaks a touch higher and slower than normal.
export const VOICE_STYLE = { rate: 0.92, pitch: 1.15 };
// Gentlest first.
const SOFT_VOICES = [
  'ava',
  'zoe',
  'samantha',
  'allison',
  'susan',
  'serena',
  'aria',
  'jenny',
  'sonia',
  'libby',
  'kate',
  'fiona',
  'victoria',
  'karen',
  'tessa',
  'moira',
  'natasha',
  'zira',
  'uk english female',
  'us english',
];
const NOVELTY =
  /\b(albert|bad news|bahh|bells|boing|bubbles|cellos|good news|jester|organ|superstar|trinoids|whisper|wobble|zarvox|fred|junior|ralph|grandpa|grandma|rocko|eddy|reed|shelley|sandy|flo)\b/i;
export function pickVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | undefined {
  const en = voices.filter((v) => v.lang.toLowerCase().startsWith('en') && !NOVELTY.test(v.name));
  const score = (v: SpeechSynthesisVoice) => {
    const i = SOFT_VOICES.findIndex((n) => new RegExp(`\\b${n}\\b`, 'i').test(v.name));
    const natural = /premium|enhanced|natural|neural|siri/i.test(v.name) ? 1 : 0;
    return (i < 0 ? 0 : (SOFT_VOICES.length - i) * 2) + natural;
  };
  return [...en].sort((a, b) => score(b) - score(a))[0];
}

// The mic prompt can take seconds. If the key was let go or the attempt cancelled meanwhile, drop the stream: nothing records or gets sent.
export async function acquireMic(
  keep: () => boolean,
  request: () => Promise<MediaStream>,
): Promise<MediaStream | null> {
  const stream = await request();
  if (keep()) return stream;
  stream.getTracks().forEach((t) => t.stop());
  return null;
}

// Turns an acquired mic stream into a running recorder and analyser. Any throw stops the tracks and closes the context.
export function startCapture(
  stream: MediaStream,
  mk: { recorder: () => MediaRecorder; context: () => AudioContext },
) {
  let ctx: AudioContext | undefined;
  try {
    const recorder = mk.recorder();
    ctx = mk.context();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    ctx.createMediaStreamSource(stream).connect(analyser);
    recorder.start();
    return { recorder, ctx, analyser };
  } catch (e) {
    stream.getTracks().forEach((t) => t.stop());
    void ctx?.close().catch(() => {});
    throw e;
  }
}

// Push-to-talk press/release state, free of React and the mic so the races can be tested directly.
// Each fresh press gets an attempt id; a release only stops the attempt it belongs to.
export function createPressMachine() {
  const held = { current: false }; // true while the key or button is down
  let attempt = 0;
  let phase: 'idle' | 'starting' | 'recording' = 'idle';
  return {
    held,
    /** True when this press starts a new attempt. A press during an attempt just keeps holding it. */
    press(): boolean {
      held.current = true;
      if (phase !== 'idle') return false;
      phase = 'starting';
      attempt++;
      return true;
    },
    /** The attempt this release belongs to, or null when nothing is active. */
    letGo(): number | null {
      held.current = false;
      return phase === 'idle' ? null : attempt;
    },
    /** A release may stop its attempt only while the key is still up and no newer press took over. */
    shouldStop: (id: number) => id === attempt && !held.current,
    recording: () => void (phase = 'recording'),
    done: () => void (phase = 'idle'),
    /** The id of the latest attempt. A stale mic prompt compares against it and drops its stream. */
    current: () => attempt,
    /** Window blur or unmount: the key is no longer down. Ends any attempt, even one still waiting on the mic prompt. Returns true when a live recording must be discarded. */
    cancel(): boolean {
      held.current = false;
      if (phase === 'idle') return false;
      const wasRecording = phase === 'recording';
      attempt++;
      phase = 'idle';
      return wasRecording;
    },
  };
}
export type PressMachine = ReturnType<typeof createPressMachine>;

// Push-to-talk and spoken replies. level() feeds the orb: mic loudness while listening, a word pulse while speaking.
export function useVoice({
  onText,
  onError,
}: {
  onText: (text: string) => void;
  onError: (message: string) => void;
}) {
  const [listening, setListening] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const level = useRef(0);
  const rec = useRef<{
    recorder: MediaRecorder;
    stream: MediaStream;
    ctx: AudioContext;
    started: number;
    raf: number;
    timer: ReturnType<typeof setTimeout>;
  } | null>(null);
  const [machine] = useState(createPressMachine);
  const cb = useRef({ onText, onError });
  cb.current = { onText, onError };

  // Browsers sometimes drop the last "end" event; then "speaking" would stay on and voice mode stay deaf.
  const watchdog = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const stopSpeaking = useCallback(() => {
    clearInterval(watchdog.current);
    if ('speechSynthesis' in window) speechSynthesis.cancel();
    setSpeaking(false);
  }, []);

  const speak = useCallback((markdown: string) => {
    if (!('speechSynthesis' in window)) return;
    speechSynthesis.cancel();
    const voice = pickVoice(speechSynthesis.getVoices());
    const parts = sentences(speechText(markdown));
    if (!parts.length) return;
    // Queue every sentence now: the first starts speaking at once instead of after the whole reply is processed.
    parts.forEach((s, i) => {
      const u = new SpeechSynthesisUtterance(s);
      if (voice) u.voice = voice;
      u.lang = voice?.lang ?? 'en-US';
      u.rate = VOICE_STYLE.rate;
      u.pitch = VOICE_STYLE.pitch;
      u.onstart = () => i === 0 && setSpeaking(true);
      u.onboundary = () => (level.current = 1);
      u.onend = u.onerror = () => i === parts.length - 1 && setSpeaking(false);
      speechSynthesis.speak(u);
    });
    clearInterval(watchdog.current);
    watchdog.current = setInterval(() => {
      if (speechSynthesis.speaking || speechSynthesis.pending) return;
      clearInterval(watchdog.current);
      setSpeaking(false);
    }, 1_500);
  }, []);

  const release = () => {
    const r = rec.current;
    rec.current = null;
    if (!r) return;
    cancelAnimationFrame(r.raf);
    clearTimeout(r.timer);
    r.stream.getTracks().forEach((t) => t.stop());
    void r.ctx.close();
    level.current = 0;
    setListening(false);
  };

  const endTalk = useCallback(
    async (quiet = false) => {
      const id = machine.letGo();
      if (id === null) return;
      // No waiting on a mic prompt that may never answer: if recording hasn't started, the startup sees the
      // key was let go when the prompt settles and drops the stream itself (acquireMic's keep check).
      if (!machine.shouldStop(id)) return; // held again: the same attempt keeps recording
      const r = rec.current;
      if (!r) return;
      const held = Date.now() - r.started;
      const done = new Promise<Blob>((res) => {
        const chunks: Blob[] = [];
        r.recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
        r.recorder.onstop = () => res(new Blob(chunks, { type: r.recorder.mimeType }));
      });
      r.recorder.stop();
      release();
      machine.done();
      if (held < MIN_HOLD_MS) {
        if (!quiet)
          cb.current.onError('Hold the mic button (or Space) while you talk, then let go.');
        return;
      }
      const blob = await done;
      setTranscribing(true);
      try {
        cb.current.onText(
          await api.transcribe(await blob.arrayBuffer(), blob.type || 'audio/webm'),
        );
      } catch (e) {
        cb.current.onError((e as Error).message);
      } finally {
        setTranscribing(false);
      }
    },
    [machine],
  );

  // Blur or unmount: discard any recording without transcribing it.
  const cancelTalk = useCallback(() => {
    if (!machine.cancel()) return;
    const r = rec.current;
    if (!r) return;
    r.recorder.onstop = null;
    r.recorder.ondataavailable = null;
    r.recorder.stop();
    release();
  }, [machine]);

  // Returns true when this press started an attempt (the Space key uses it to own its release).
  const startTalk = useCallback((): boolean => {
    if (!machine.press()) return false;
    const id = machine.current();
    const mine = () => machine.current() === id && machine.held.current;
    stopSpeaking();
    void (async () => {
      let stream: MediaStream | null;
      try {
        stream = await acquireMic(mine, () =>
          navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true },
          }),
        );
      } catch {
        if (machine.current() !== id) return; // cancelled meanwhile: stay quiet
        machine.done();
        // Permission refused after the key was let go: nothing to tell the user about.
        if (machine.held.current) {
          cb.current.onError(
            "Kairo can't use the microphone. Allow mic access for Kairo in your computer's privacy options (or the browser's site permissions), then try again.",
          );
        }
        return;
      }
      if (!stream) {
        if (machine.current() === id) machine.done(); // released while permission was pending
        return;
      }
      let cap: ReturnType<typeof startCapture>;
      try {
        cap = startCapture(stream, {
          recorder: () => {
            const mimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((m) =>
              MediaRecorder.isTypeSupported(m),
            );
            return new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
          },
          context: () => new AudioContext(),
        });
      } catch {
        machine.done();
        cb.current.onError(
          "Kairo couldn't start recording from the microphone. Check that another app isn't using it, then try again.",
        );
        return;
      }
      const { recorder, ctx, analyser } = cap;
      const buf = new Float32Array(analyser.fftSize);
      const meter = () => {
        analyser.getFloatTimeDomainData(buf);
        const rms = Math.sqrt(buf.reduce((s, v) => s + v * v, 0) / buf.length);
        level.current = Math.min(1, rms * 6);
        if (rec.current) rec.current.raf = requestAnimationFrame(meter);
      };
      machine.recording();
      // A forgotten held key must not record forever.
      rec.current = {
        recorder,
        stream,
        ctx,
        started: Date.now(),
        raf: 0,
        timer: setTimeout(() => void endTalk(), MAX_HOLD_MS),
      };
      setListening(true);
      meter();
    })();
    return true;
  }, [machine, stopSpeaking, endTalk]);

  // Word pulses fade between speech boundaries.
  useEffect(() => {
    if (!speaking) return;
    const t = setInterval(() => (level.current *= 0.85), 50);
    return () => clearInterval(t);
  }, [speaking]);
  useEffect(() => {
    addEventListener('blur', cancelTalk);
    return () => removeEventListener('blur', cancelTalk);
  }, [cancelTalk]);
  useEffect(() => () => (cancelTalk(), stopSpeaking()), [cancelTalk, stopSpeaking]);

  return {
    listening,
    transcribing,
    speaking,
    level: () => level.current,
    startTalk,
    endTalk,
    cancelTalk,
    speak,
    stopSpeaking,
  };
}
export type Voice = ReturnType<typeof useVoice>;
