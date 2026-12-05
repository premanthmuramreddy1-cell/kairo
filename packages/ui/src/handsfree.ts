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
const TRANSCRIBE_MS = 30_000; // a stalled upload must not leave the mic deaf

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

// While `paused` (Kairo is thinking or talking) nothing is recorded, so Kairo never hears itself.
export function useHandsFree(o: {
  active: boolean;
  attempt?: number; // bump to ask for the microphone again after it failed
  paused: boolean;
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
    let busy = false; // a transcription is on its way
    let quietUntil = 0; // the tail of Kairo's own voice after it stops
    const vad = createVad();
    const drop = () => {
      if (!rec) return;
      rec.onstop = null;
      rec.ondataavailable = null;
      if (rec.state !== 'inactive') rec.stop();
      rec = null;
    };
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
      } catch {
        if (!stopped)
          cb.current.onError(
            "Kairo can't use the microphone. Allow mic access for Kairo in your computer's privacy options, then try again.",
          );
        return;
      }
      if (stopped) return stream.getTracks().forEach((t) => t.stop());
      ctx = new AudioContext();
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
        if (cb.current.paused || busy) {
          if (cb.current.paused) quietUntil = now + 600;
          if (rec) {
            drop();
            setPhase('waiting');
          }
          vad.reset();
          return;
        }
        if (now < quietUntil) return;
        const ev = vad.step(l, now);
        if (ev === 'start') {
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
              if (!stopped && text) cb.current.onText(text);
            } catch (e) {
              if (!stopped) cb.current.onError((e as Error).message);
            } finally {
              busy = false;
              if (!stopped) setPhase('waiting');
            }
          };
          r.start();
          setPhase('hearing');
        } else if (ev === 'short') {
          drop();
          setPhase('waiting');
        } else if (ev === 'end' && rec) {
          busy = true;
          setPhase('transcribing');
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
