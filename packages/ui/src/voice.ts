import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import { sentences, speechText } from './speech';

const MIN_HOLD_MS = 350; // shorter presses are taps, not speech
const MAX_HOLD_MS = 120_000;

// Best natural English voice the OS offers (macOS Premium/Enhanced, Windows Natural, Siri).
function pickVoice(): SpeechSynthesisVoice | undefined {
  const en = speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().startsWith('en'));
  return (
    en.find((v) => /premium|enhanced|natural|neural|siri/i.test(v.name)) ??
    en.find((v) => v.default) ??
    en.find((v) => v.localService) ??
    en[0]
  );
}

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
  const starting = useRef<Promise<void> | null>(null);
  const cb = useRef({ onText, onError });
  cb.current = { onText, onError };

  const stopSpeaking = useCallback(() => {
    if ('speechSynthesis' in window) speechSynthesis.cancel();
    setSpeaking(false);
  }, []);

  const speak = useCallback((markdown: string) => {
    if (!('speechSynthesis' in window)) return;
    speechSynthesis.cancel();
    const voice = pickVoice();
    const parts = sentences(speechText(markdown));
    if (!parts.length) return;
    // Queue every sentence now: the first starts speaking at once instead of after the whole reply is processed.
    parts.forEach((s, i) => {
      const u = new SpeechSynthesisUtterance(s);
      if (voice) u.voice = voice;
      u.lang = voice?.lang ?? 'en-US';
      u.onstart = () => i === 0 && setSpeaking(true);
      u.onboundary = () => (level.current = 1);
      u.onend = u.onerror = () => i === parts.length - 1 && setSpeaking(false);
      speechSynthesis.speak(u);
    });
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

  const endTalk = useCallback(async (quiet = false) => {
    await starting.current;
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
    if (held < MIN_HOLD_MS) {
      if (!quiet) cb.current.onError('Hold the mic button (or Space) while you talk, then let go.');
      return;
    }
    const blob = await done;
    setTranscribing(true);
    try {
      cb.current.onText(await api.transcribe(await blob.arrayBuffer(), blob.type || 'audio/webm'));
    } catch (e) {
      cb.current.onError((e as Error).message);
    } finally {
      setTranscribing(false);
    }
  }, []);

  const startTalk = useCallback(() => {
    if (rec.current || starting.current) return;
    stopSpeaking();
    starting.current = (async () => {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true },
        });
      } catch {
        cb.current.onError(
          "Kairo can't use the microphone. Allow mic access for Kairo in your computer's privacy options (or the browser's site permissions), then try again.",
        );
        return;
      }
      const mimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((m) =>
        MediaRecorder.isTypeSupported(m),
      );
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      const ctx = new AudioContext();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      ctx.createMediaStreamSource(stream).connect(analyser);
      const buf = new Float32Array(analyser.fftSize);
      const meter = () => {
        analyser.getFloatTimeDomainData(buf);
        const rms = Math.sqrt(buf.reduce((s, v) => s + v * v, 0) / buf.length);
        level.current = Math.min(1, rms * 6);
        if (rec.current) rec.current.raf = requestAnimationFrame(meter);
      };
      recorder.start();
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
    })().finally(() => (starting.current = null));
  }, [stopSpeaking, endTalk]);

  // Word pulses fade between speech boundaries.
  useEffect(() => {
    if (!speaking) return;
    const t = setInterval(() => (level.current *= 0.85), 50);
    return () => clearInterval(t);
  }, [speaking]);
  useEffect(() => () => (release(), stopSpeaking()), [stopSpeaking]);

  return {
    listening,
    transcribing,
    speaking,
    level: () => level.current,
    startTalk,
    endTalk,
    speak,
    stopSpeaking,
  };
}
export type Voice = ReturnType<typeof useVoice>;
