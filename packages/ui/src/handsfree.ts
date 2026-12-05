import { useEffect, useRef, useState } from 'react';
import { api } from './api';

// Voice mode: the mic stays open and Kairo hears each sentence on its own, no button to hold.
// A loudness gate (not a wake word) finds where speech starts and ends; each stretch is sent for transcription.

// "activate voice mode", "start voice mode", "turn on voice mode", typed or said.
export const VOICE_ON =
  /^\W*(hey kairo\W*)?(please\W+)?(activate|start|enable|open|turn on|switch on|go to|enter)\s+(the\s+)?voice[\s-]*(only\s+)?mode\W*$/i;
// Only the whole sentence turns it off: "how do I turn off voice mode on my phone?" is a question for Kairo.
export const VOICE_OFF =
  /^\W*((ok|okay|hey kairo|kairo)\W+)?(please\W+)?(exit|stop|end|close|leave|quit|deactivate|turn off|switch off)\s+(the\s+)?voice[\s-]*(only\s+)?mode(\W+(please|now|thanks|thank you))?\W*$/i;
// "Kairo" at the start of what was heard while Kairo is talking. Speech-to-text sometimes writes "Cairo" or
// "Kyro"; those count only as a call (followed by a pause or nothing), so "Cairo's weather…" does not.
const WAKE = /^\W*(?:(?:hey|hi|ok(?:ay)?)\W+)?(?:kairo\b|(?:cairo|kyro)(?=\s*(?:[,.!?]|$)))[\s,.!?-]*/i;
// What follows the wake word ('' for just "Kairo"), or null when the speech did not start with it.
export function wakeFollowUp(text: string): string | null {
  const m = WAKE.exec(text);
  return m ? text.slice(m[0].length).trim() : null;
}
// "Kairo, stop" and friends only silence it; they are not a question for the model.
export const HUSH = /^\W*(stop|wait|quiet|shush|hush|pause|cancel|enough|ok(ay)?|hold on|be quiet|shut up)\W*$/i;
// True when a heard clip is mostly words Kairo is saying right now: its own voice through the speakers.
export function isEcho(heard: string, spoken: string): boolean {
  const words = (t: string) => t.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];
  const said = new Set(words(spoken));
  const h = words(heard).filter((w) => !/^(kairo|cairo|kyro)$/.test(w));
  return h.length > 0 && h.filter((w) => said.has(w)).length / h.length >= 0.7;
}
const TRANSCRIBE_MS = 30_000; // a stalled upload must not leave the mic deaf
const MIC_MS = 20_000; // time to answer the computer's microphone prompt

export type VadEvent = 'start' | 'end' | 'short' | null;
// Speech is louder than `start` for 60 ms; it ends after `silenceMs` below `stop` (or at `maxMs`).
// A stretch shorter than `minSpeechMs` (a cough, a door) is 'short' and dropped.
export function createVad(
  o = { start: 0.14, stop: 0.07, silenceMs: 1100, minSpeechMs: 350, maxMs: 30_000 },
) {
  let speaking = false;
  let above = 0;
  let since = 0;
  let lastLoud = 0;
  return {
    step(level: number, now: number): VadEvent {
      if (!speaking) {
        if (level < o.start) {
          above = 0;
          return null;
        }
        above ||= now;
        if (now - above < 60) return null;
        speaking = true;
        since = above;
        lastLoud = now;
        above = 0;
        return 'start';
      }
      if (level >= o.stop) lastLoud = now;
      if (now - lastLoud < o.silenceMs && now - since < o.maxMs) return null;
      speaking = false;
      return lastLoud - since >= o.minSpeechMs ? 'end' : 'short';
    },
    reset() {
      speaking = false;
      above = 0;
    },
  };
}

export type HandsFreePhase = 'off' | 'waiting' | 'hearing' | 'transcribing';

// While `paused` (Kairo is thinking or talking) nothing is sent as a message, so Kairo never answers itself.
// With `wake` on (Kairo is talking), only louder speech is recorded, and it counts only if it starts with "Kairo".
export function useHandsFree(o: {
  active: boolean;
  attempt?: number; // bump to ask for the microphone again after it failed
  paused: boolean;
  wake?: boolean;
  spoken?: () => string; // what Kairo is saying now, so its own voice is never taken for the user
  onWake?: (followUp: string) => void;
  onText: (text: string) => void;
  onError: (message: string) => void;
}) {
  const [phase, setPhase] = useState<HandsFreePhase>('off');
  const level = useRef(0);
  const cb = useRef(o);
  cb.current = o;

  useEffect(() => {
    if (!o.active) return;
    let stopped = false;
    let stream: MediaStream | undefined;
    let ctx: AudioContext | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    let rec: MediaRecorder | null = null;
    let busy = false; // the user's own message is being transcribed
    let wakeClips = 0; // "Kairo?" checks on their way; they never block listening
    let quietUntil = 0; // the tail of Kairo's own voice after it stops
    const vad = createVad();
    // Over Kairo's own voice: louder to start, so the speakers' echo does not set it off.
    const wakeVad = createVad({ start: 0.3, stop: 0.12, silenceMs: 900, minSpeechMs: 300, maxMs: 12_000 });
    let recMode: 'talk' | 'wake' = 'talk';
    const drop = () => {
      if (!rec) return;
      rec.onstop = null;
      rec.ondataavailable = null;
      if (rec.state !== 'inactive') rec.stop();
      rec = null;
    };
    void (async () => {
      try {
        // An unanswered or hidden permission prompt must not leave voice mode "starting" forever.
        const asking = navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        stream = await Promise.race([
          asking,
          new Promise<never>((_, no) => setTimeout(() => no(new Error('timeout')), MIC_MS)),
        ]).catch((e) => {
          void asking.then((s) => s.getTracks().forEach((t) => t.stop()), () => {}); // a late yes is released
          throw e;
        });
      } catch (e) {
        if (!stopped)
          cb.current.onError(
            (e as Error).message === 'timeout'
              ? 'Kairo is still waiting for microphone permission. Answer the system prompt, then try again.'
              : "Kairo can't use the microphone. Allow Kairo in System Settings → Privacy & Security → Microphone (on Windows: Settings → Privacy → Microphone), then try again.",
          );
        return;
      }
      if (stopped) return stream.getTracks().forEach((t) => t.stop());
      ctx = new AudioContext();
      void ctx.resume().catch(() => {}); // a context that starts suspended hears nothing
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      ctx.createMediaStreamSource(stream).connect(analyser);
      const buf = new Float32Array(analyser.fftSize);
      const mimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((m) =>
        MediaRecorder.isTypeSupported(m),
      );
      setPhase('waiting');
      // A timer, not animation frames: listening goes on while the window is behind another app.
      timer = setInterval(() => {
        analyser.getFloatTimeDomainData(buf);
        const l = Math.min(1, Math.sqrt(buf.reduce((s, v) => s + v * v, 0) / buf.length) * 6);
        level.current = l;
        const now = performance.now();
        if (cb.current.paused) quietUntil = now + 600;
        const wanted = !cb.current.paused ? 'talk' : cb.current.wake ? 'wake' : null;
        // A clip already recording finishes in the mode it started in, so a switch never cuts it off.
        const mode = rec ? recMode : wanted;
        if (!mode || (mode === 'talk' && busy) || (mode === 'wake' && !rec && wakeClips >= 2)) {
          if (rec) {
            drop();
            setPhase('waiting');
          }
          vad.reset();
          wakeVad.reset();
          return;
        }
        if (mode === 'talk' && now < quietUntil) return;
        const ev = (mode === 'wake' ? wakeVad : vad).step(l, now);
        if (ev === 'start') {
          recMode = mode;
          const chunks: Blob[] = [];
          const r = new MediaRecorder(stream!, mimeType ? { mimeType } : undefined);
          rec = r;
          r.ondataavailable = (e) => void (e.data.size && chunks.push(e.data));
          r.onstop = async () => {
            const blob = new Blob(chunks, { type: r.mimeType || mimeType || 'audio/webm' });
            try {
              const text = (
                await Promise.race([
                  api.transcribe(await blob.arrayBuffer(), blob.type || 'audio/webm'),
                  new Promise<never>((_, no) =>
                    setTimeout(() => no(new Error('Hearing that took too long. Say it again.')), TRANSCRIBE_MS),
                  ),
                ])
              ).trim();
              const follow = mode === 'wake' ? wakeFollowUp(text) : null;
              if (stopped || !text) return;
              if (mode === 'talk') cb.current.onText(text);
              // Anything else, or its own words coming back through the speakers, was Kairo hearing itself.
              else if (follow !== null && !isEcho(text, cb.current.spoken?.() ?? '')) cb.current.onWake?.(follow);
            } catch (e) {
              if (!stopped && mode === 'talk') cb.current.onError((e as Error).message); // a missed "Kairo" is not an error
            } finally {
              if (mode === 'talk') busy = false;
              else wakeClips--;
              if (!stopped) setPhase('waiting');
            }
          };
          r.start();
          if (mode === 'talk') setPhase('hearing');
        } else if (ev === 'short') {
          drop();
          setPhase('waiting');
        } else if (ev === 'end' && rec) {
          if (recMode === 'talk') {
            busy = true;
            setPhase('transcribing');
          } else wakeClips++;
          const r = rec;
          rec = null;
          r.stop();
        }
      }, 40);
    })();
    return () => {
      stopped = true;
      clearInterval(timer);
      drop();
      stream?.getTracks().forEach((t) => t.stop());
      void ctx?.close().catch(() => {});
      level.current = 0;
      setPhase('off');
    };
  }, [o.active, o.attempt]);

  return { phase, level: () => level.current };
}

// Soft two-note cues: rising when voice mode starts, falling when it ends.
export function chime(up: boolean) {
  try {
    const ctx = new AudioContext();
    const t = ctx.currentTime;
    (up ? [660, 880] : [880, 660]).forEach((f, i) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = f;
      g.gain.setValueAtTime(0, t + i * 0.09);
      g.gain.linearRampToValueAtTime(0.06, t + i * 0.09 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.09 + 0.18);
      osc.connect(g).connect(ctx.destination);
      osc.start(t + i * 0.09);
      osc.stop(t + i * 0.09 + 0.2);
    });
    setTimeout(() => void ctx.close().catch(() => {}), 600);
  } catch {
    // no audio output: the cue is only a nicety
  }
}
