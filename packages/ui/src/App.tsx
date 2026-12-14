import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { APP_NAME } from '@kairo/core/config';
import type {
  AccessInfo,
  FileCard as File,
  KairoEvent, LiveItem,
  Skill,
  Thread,
  ThreadMessage,
  ThreadSummary,
} from '@kairo/core';
import { isTask, type Shot } from './timeline';
import { api } from './api';
import { WA_SPEAK_KEY, waAlertSpeech } from './speech';
import { ActivityPanel, useActivity } from './components/ActivityPanel';
import { AskCard } from './components/AskCard';
import { CommandPalette, type Command } from './components/CommandPalette';
import { Composer } from './components/Composer';
import { EditQuestion, MessageActions } from './components/MessageActions';
import { FileCard } from './components/FileCard';
import { Home } from './components/Home';
import { Markdown } from './components/Markdown';
import { LiveBoard, stepCards } from './components/LiveBoard';
import { Confetti } from './components/Confetti';
import { savedAccent } from './components/Swatches';
import { REMIXES } from './remix';
import { Mark, Orb } from './components/Orb';
import { PreviewPane } from './components/PreviewPane';
import { LockScreen } from './components/LockScreen';
import { LoginScreen } from './components/LoginScreen';
import { Settings } from './components/Settings';
import { TaskPanel } from './components/TaskPanel';
import { Deadlines } from './components/Deadlines';
import { WaitCard } from './components/WaitCard';
import { ThoughtStream } from './components/ThoughtStream';
import { useVoice } from './voice';
import { chime, HUSH, useHandsFree, VOICE_OFF, VOICE_ON } from './handsfree';

// What Kairo is reading aloud now, so voice mode never mistakes its own voice for the user's.
const spokenNow = { current: '' };
import { PALETTE_KEY, quotePrompt, speechText } from './speech';
import { VoiceMode } from './components/VoiceMode';
import { checkChatName, groupChats } from './chats';
import { errorAction, GREETED_KEY, greetingLine } from './onboarding';
import { createIdleLock, idleLimitMs, readLockPrefs, writeLockPrefs, type LockPrefs } from './lock';

const LOGIN_SKIPPED_KEY = 'kairo-login-skipped';
const THEME_KEY = 'kairo-theme-v3'; // v3: the redesign starts everyone on the new dark look

interface Live {
  runId: string;
  threadId: string;
  steps: KairoEvent[];
  startedAt: number;
  draft?: string; // the answer as it streams in
  thought?: string; // the model's reasoning, shown until the answer starts
  board?: { title: string; items: LiveItem[]; code?: string }; // a file being written, piece by piece
}

export function App() {
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [thread, setThread] = useState<Thread | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [live, setLive] = useState<Record<string, Live>>({});
  const [error, setError] = useState('');
  const [previewing, setPreviewing] = useState<File | null>(null);
  const [party, setParty] = useState(0); // a creation just finished: celebrate it
  const [overlay, setOverlay] = useState<'none' | 'palette' | 'settings' | 'activity'>('none');
  const activity = useActivity();
  const [settingsFocus, setSettingsFocus] = useState<string | undefined>();
  // Dark is the default; the key was renamed so everyone moves to the redesign once, and a later choice sticks.
  const [theme, setTheme] = useState(() => localStorage.getItem(THEME_KEY) ?? 'dark');
  const [motion, setMotion] = useState(() => localStorage.getItem('kairo-motion') !== 'off');
  const [sidebarOpen, setSidebarOpen] = useState(() => innerWidth > 720); // overlay on phones, so start closed
  const [search, setSearch] = useState('');
  const [menuFor, setMenuFor] = useState<string | null>(null); // chat whose ⋯ menu is open
  const [renaming, setRenaming] = useState<{ id: string; value: string; error?: string } | null>(
    null,
  );
  const [confirmDelete, setConfirmDelete] = useState<{ id: string; title: string } | null>(null);
  const [undo, setUndo] = useState<{ id: string } | null>(null); // the last delete, undoable until the toast is dismissed or replaced
  const [editingAt, setEditingAt] = useState<number | null>(null); // the last question being edited
  const [taskHidden, setTaskHidden] = useState('');
  const [speakReplies, setSpeakReplies] = useState(
    () => localStorage.getItem('kairo-speak') === 'on',
  );
  const [alerts, setAlerts] = useState(() => localStorage.getItem('kairo-alerts') === 'on');
  const [secondOpinion, setSecondOpinion] = useState(
    () => localStorage.getItem('kairo-second-opinion') !== 'off',
  );
  const [draft, setDraft] = useState<{ text: string } | null>(null);
  // Text selected in an answer: a small "Ask about this" button floats above it.
  const [picked, setPicked] = useState<{ text: string; x: number; y: number } | null>(null);
  useEffect(() => {
    const check = () => {
      const s = window.getSelection();
      const text = s?.toString().trim() ?? '';
      const node = s?.rangeCount ? s.getRangeAt(0).commonAncestorContainer : null;
      const inReply = (node instanceof Element ? node : node?.parentElement)?.closest('.reply');
      if (!inReply || text.length < 2) return setPicked(null);
      const r = s!.getRangeAt(0).getBoundingClientRect();
      setPicked({ text: text.slice(0, 2000), x: r.left + r.width / 2, y: r.top });
    };
    document.addEventListener('selectionchange', check);
    return () => document.removeEventListener('selectionchange', check);
  }, []);
  const askAbout = () => {
    if (!picked) return;
    setDraft({ text: quotePrompt(picked.text) });
    window.getSelection()?.removeAllRanges();
    setPicked(null);
    requestAnimationFrame(() => document.getElementById('composer-input')?.focus());
  };
  const [lockPrefs, setLockPrefs] = useState<LockPrefs>(() => readLockPrefs(localStorage));
  const [locked, setLocked] = useState(() => readLockPrefs(localStorage).onOpen);
  // Sign-in page on launch while no key is saved, unless "Paste a key myself" was chosen this session.
  const [needLogin, setNeedLogin] = useState(false);
  useEffect(() => {
    if (sessionStorage.getItem(LOGIN_SKIPPED_KEY) !== '1')
      api.listKeys().then(
        (ks) => setNeedLogin(!ks.some((k) => k.set)),
        () => {},
      );
  }, []);
  const lockedRef = useRef(locked); // read by event handlers so a locked Kairo never speaks chat content
  lockedRef.current = locked;
  // "Coming up" on the right: a drawer on narrow windows; refreshed when a WhatsApp alert or reminder lands.
  const [railOpen, setRailOpen] = useState(false);
  const [railCount, setRailCount] = useState(0);
  const [railKey, setRailKey] = useState(0);
  const [toasts, setToasts] = useState<
    (Extract<KairoEvent, { type: 'alert' }> & { key: number })[]
  >([]);
  const prefs = useRef({ speakReplies, alerts, secondOpinion });
  prefs.current = { speakReplies, alerts, secondOpinion };
  // Time-Travel Log pictures: browser views per run, in memory only (they can show personal details).
  const shots = useRef(new Map<string, Shot[]>());
  const [skills, setSkills] = useState<Skill[]>([]);
  const runThread = useRef(new Map<string, string>()); // runId → threadId, for events that carry only the run
  const spokenAsk = useRef(false); // the last message was dictated, so the answer is spoken too
  // Voice mode: hands-free, full screen; "activate voice mode" turns it on, Esc goes back to the chat.
  const [voiceMode, setVoiceMode] = useState(false);
  // The owner's control server can put this copy on hold (waiting for approval) or turn it off.
  const [access, setAccess] = useState<AccessInfo>();
  useEffect(() => {
    let live = true;
    const load = () =>
      api.access().then(
        (a) => live && setAccess(a),
        () => {},
      );
    void load();
    const t = setInterval(load, 5 * 60_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, []);
  const voiceModeRef = useRef(false);
  voiceModeRef.current = voiceMode;
  const [vm, setVm] = useState({ heard: '', reply: '', error: '', failed: '' });
  const [micTry, setMicTry] = useState(0);
  const voice = useVoice({
    onText: async (text) => {
      spokenAsk.current = true;
      if (!(await send(text))) setDraft({ text });
    },
    onError: (m) => fail(m),
  });
  const { speak, stopSpeaking } = voice;
  // What failed last, so the error banner's Retry repeats exactly that (a send, or a load).
  const retryRef = useRef<(() => void) | null>(null);
  const fail = (msg: string, retry?: () => void) => {
    setError(msg);
    if (voiceModeRef.current) setVm((v) => ({ ...v, error: msg }));
    retryRef.current = retry ?? null;
  };
  const openSettings = (focusKey?: string) => {
    setSettingsFocus(focusKey);
    setOverlay('settings');
  };
  // One spoken greeting on the first open, only when reading replies aloud is on.
  useEffect(() => {
    if (
      localStorage.getItem(GREETED_KEY) ||
      !prefs.current.speakReplies ||
      !('speechSynthesis' in window)
    )
      return;
    localStorage.setItem(GREETED_KEY, 'yes');
    speak(greetingLine(new Date().getHours()));
  }, [speak]);
  const activeRef = useRef(activeId);
  activeRef.current = activeId;
  const endRef = useRef<HTMLDivElement>(null);

  const refreshThreads = useCallback(
    (): Promise<void> =>
      api.listThreads().then(setThreads, (e) => fail(e.message, () => void refreshThreads())),
    [],
  );
  const loadThread = useCallback(async (id: string): Promise<void> => {
    const t = await api
      .getThread(id)
      .catch((e) => (fail(e.message, () => void loadThread(id)), null));
    if (activeRef.current === id) setThread(t);
  }, []);

  useEffect(() => void refreshThreads(), [refreshThreads]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.accent = savedAccent();
    localStorage.setItem(THEME_KEY, theme);
  }, [theme]);
  useEffect(() => {
    document.documentElement.dataset.motion = motion ? 'on' : 'off';
    localStorage.setItem('kairo-motion', motion ? 'on' : 'off');
  }, [motion]);
  useEffect(() => {
    localStorage.setItem('kairo-speak', speakReplies ? 'on' : 'off');
    localStorage.setItem('kairo-alerts', alerts ? 'on' : 'off');
    localStorage.setItem('kairo-second-opinion', secondOpinion ? 'on' : 'off');
  }, [speakReplies, alerts, secondOpinion]);
  useEffect(() => writeLockPrefs(localStorage, lockPrefs), [lockPrefs]);
  const idleMs = idleLimitMs(lockPrefs.idle);
  useEffect(() => {
    if (locked) stopSpeaking();
  }, [locked, stopSpeaking]);
  useEffect(() => {
    if (locked || idleMs === null) return;
    const idle = createIdleLock(idleMs, () => setLocked(true));
    const events = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const;
    const onActivity = () => idle.activity();
    for (const ev of events) window.addEventListener(ev, onActivity, { passive: true });
    return () => {
      idle.dispose();
      for (const ev of events) window.removeEventListener(ev, onActivity);
    };
  }, [locked, idleMs]);
  useEffect(() => {
    setError('');
    if (activeId) loadThread(activeId);
    else setThread(null);
  }, [activeId, loadThread]);

  // One event stream for every run; events are routed to their thread by runId.
  useEffect(
    () =>
      api.onEvent((e) => {
        if (e.type === 'alert') {
          if (e.kind === 'whatsapp' || e.kind === 'reminder' || e.kind === 'watch') setRailKey((k) => k + 1);
          // Deadline Radar: toast in the app, desktop notification, and a spoken line if alerts are on.
          const key = Date.now() + Math.random();
          setToasts((t) => [...t.slice(-3), { ...e, key }]);
          setTimeout(() => setToasts((t) => t.filter((x) => x.key !== key)), 15_000);
          if ('Notification' in window && !e.notified) {
            if (Notification.permission === 'granted') new Notification(e.title, { body: e.body });
            else if (Notification.permission === 'default') void Notification.requestPermission();
          }
          // Never read aloud while the app is locked: WhatsApp messages are private.
          const wa = e.kind === 'whatsapp';
          if (
            !lockedRef.current &&
            (wa ? localStorage.getItem(WA_SPEAK_KEY) !== 'off' : prefs.current.alerts)
          )
            speak(wa ? waAlertSpeech(e.title, e.body) : `${e.title}. ${e.body}`);
          return;
        }
        if (e.type === 'snapshot') {
          // (Re)connected: the service's list of running tasks replaces whatever this page thought.
          runThread.current = new Map(e.runs.map((r) => [r.runId, r.threadId]));
          setLive(
            Object.fromEntries(
              e.runs.map((r) => [
                r.runId,
                { runId: r.runId, threadId: r.threadId, steps: r.steps, startedAt: Date.now() },
              ]),
            ),
          );
          refreshThreads();
          if (activeRef.current) loadThread(activeRef.current);
        } else if (e.type === 'start') {
          runThread.current.set(e.runId, e.threadId);
          setLive((l) => ({
            ...l,
            [e.runId]: { runId: e.runId, threadId: e.threadId, steps: [], startedAt: Date.now() },
          }));
          refreshThreads();
        } else if (e.type === 'done') {
          setRailKey((k) => k + 1); // a reminder or calendar event may have been added in this chat
          runThread.current.delete(e.runId);
          // Voice + desktop alert for a task that finished while Kairo was in the background.
          if (prefs.current.alerts && (document.hidden || !document.hasFocus())) {
            if ('Notification' in window && Notification.permission === 'granted')
              new Notification(APP_NAME, { body: 'Your task is done.' });
            if (!prefs.current.speakReplies && !lockedRef.current) speak('Your task is done.');
          }
          const drop = () => setLive(({ [e.runId]: _, ...rest }) => rest);
          if (e.threadId === activeRef.current) loadThread(e.threadId).finally(drop);
          else drop();
          refreshThreads();
        } else {
          // export_file asked for a save dialog (desktop) or download (web); the dialog is the approval.
          // The answer shows the moment it streams in (draft) or lands whole (final); drafts are never kept as steps.
          if (e.type === 'live') {
            const board = { title: e.title, items: e.items, code: e.code };
            setLive((l) => (l[e.runId] ? { ...l, [e.runId]: { ...l[e.runId], board } } : l));
            return;
          }
          if (e.type === 'thought') {
            const thought = e.text;
            setLive((l) => (l[e.runId] ? { ...l, [e.runId]: { ...l[e.runId], thought } } : l));
            return;
          }
          if (e.type === 'draft' || e.type === 'final') {
            const text = e.text;
            setLive((l) => (l[e.runId] ? { ...l, [e.runId]: { ...l[e.runId], draft: text } } : l));
            if (e.type === 'draft') return;
          }
          if (e.type === 'export') api.exportFile(e.path).catch((err) => setError(err.message));
          // Something was made in the chat on screen: celebrate, and open it where there is room beside the chat.
          if (e.type === 'file' && e.file.kind !== 'edit' && runThread.current.get(e.runId) === activeRef.current && !lockedRef.current) {
            setParty(Date.now());
            chime(true);
            if (window.innerWidth >= 1100 && (e.file.preview || e.file.kind === 'pdf')) setPreviewing(e.file);
          }
          // Spoken replies start with the first sentence the moment the answer arrives.
          if (
            e.type === 'final' &&
            runThread.current.get(e.runId) === activeRef.current &&
            (prefs.current.speakReplies || spokenAsk.current || voiceModeRef.current)
          ) {
            spokenAsk.current = false;
            if (voiceModeRef.current)
              setVm((v) => ({ ...v, reply: speechText(e.text).slice(0, 400) }));
            spokenNow.current = speechText(e.text);
            if (!lockedRef.current) speak(e.text);
          }
          if (e.type === 'screenshot') {
            const runs = shots.current;
            runs.set(
              e.runId,
              [...(runs.get(e.runId) ?? []), { at: e.at ?? Date.now(), image: e.image }].slice(-30),
            );
            if (runs.size > 20) runs.delete(runs.keys().next().value!);
          }
          // Keep only the newest live screenshot; they are large and never saved.
          const add = (steps: KairoEvent[]) =>
            e.type === 'screenshot'
              ? [...steps.filter((s) => s.type !== 'screenshot'), e]
              : [...steps, e];
          setLive((l) =>
            l[e.runId] ? { ...l, [e.runId]: { ...l[e.runId], steps: add(l[e.runId].steps) } } : l,
          );
        }
      }),
    [loadThread, refreshThreads, speak],
  );

  const activeLive = Object.values(live).find((l) => l.threadId === activeId);
  const running = Boolean(activeLive);
  const messages = thread?.messages ?? [];
  const empty = !messages.length && !pending;

  // Braces matter: newer browsers return a Promise from scrollIntoView, which React would treat as a cleanup.
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: motion ? 'smooth' : 'auto', block: 'end' });
  }, [messages.length, pending, activeLive?.steps.length, activeLive?.board?.items.filter((i) => i.done).length, motion]);

  const send = async (text: string, attachments: string[] = []): Promise<boolean> => {
    // "activate voice mode" (typed, dictated or said) opens voice mode instead of going to the model.
    if (!attachments.length && VOICE_ON.test(text)) return (enterVoice(), true);
    if (voiceModeRef.current && VOICE_OFF.test(text) && text.length < 60)
      return (exitVoice(), true);
    stopSpeaking();
    setError('');
    setPending(text);
    try {
      const { threadId } = await api.send(activeId, text, prefs.current.secondOpinion, attachments);
      activeRef.current = threadId; // so loadThread accepts the new chat before React re-renders
      setActiveId(threadId);
      await loadThread(threadId);
      return true;
    } catch (e) {
      fail((e as Error).message, () => void send(text, attachments));
      return false;
    } finally {
      setPending(null);
    }
  };
  const newChat = () => setActiveId(null);
  const enterVoice = () => {
    stopSpeaking();
    voice.cancelTalk();
    setVm({ heard: '', reply: '', error: '', failed: '' });
    setVoiceMode(true);
    chime(true);
    // Hearing needs the free Groq key: say so now, not after the first sentence is lost.
    void api
      .listKeys()
      .then((keys) => {
        if (!keys.some((k) => k.provider === 'groq' && k.set))
          setVm((v) => ({
            ...v,
            error:
              'Voice needs a free Groq key to hear you. Add one in Settings → API keys, then come back.',
          }));
      })
      .catch(() => {});
  };
  const exitVoice = () => {
    if (!voiceModeRef.current) return;
    stopSpeaking();
    setVoiceMode(false);
    chime(false);
  };

  // Chat actions, shared by the sidebar menu, the message buttons and the command palette.
  const openChat = async (threadId: string) => {
    activeRef.current = threadId;
    setActiveId(threadId);
    await loadThread(threadId);
  };
  // Moves focus to a control after React has swapped out the one that had it (a menu item, a dialog button).
  const focusSoon = (id: string) =>
    setTimeout(() => (document.getElementById(id) ?? document.getElementById('new-chat'))?.focus());
  const closeConfirm = () => {
    if (confirmDelete) focusSoon(`more-${confirmDelete.id}`);
    setConfirmDelete(null);
  };
  const deleteChat = async (id: string) => {
    setConfirmDelete(null);
    try {
      await api.deleteChat(id);
      if (activeRef.current === id) newChat();
      setUndo({ id });
      focusSoon('new-chat'); // the row is gone, so focus moves to New chat
    } catch (e) {
      fail((e as Error).message);
      focusSoon(`more-${id}`);
    }
    void refreshThreads();
  };
  const undoDelete = async () => {
    if (!undo) return;
    const { id } = undo;
    setUndo(null);
    try {
      await api.restoreChat(id);
    } catch (e) {
      fail((e as Error).message);
    }
    void refreshThreads();
  };
  const saveRename = async () => {
    if (!renaming) return;
    const problem = checkChatName(renaming.value);
    if (problem) return setRenaming({ ...renaming, error: problem });
    const { id, value } = renaming;
    setRenaming(null);
    focusSoon(`more-${id}`);
    try {
      await api.renameChat(id, value.trim());
      if (activeRef.current === id) await loadThread(id);
    } catch (e) {
      fail((e as Error).message);
    }
    void refreshThreads();
  };
  const startRename = (t: ThreadSummary) => {
    setMenuFor(null);
    setSidebarOpen(true);
    setRenaming({ id: t.id, value: t.title });
  };
  const togglePin = async (t: ThreadSummary) => {
    setMenuFor(null);
    try {
      await api.setChatPinned(t.id, !t.pinned);
    } catch (e) {
      fail((e as Error).message);
    }
    await refreshThreads(); // a pin moves the row to another group, so focus after it is back
    focusSoon(`more-${t.id}`);
  };
  const exportChat = async (id: string) => {
    setMenuFor(null);
    focusSoon(`more-${id}`);
    try {
      await api.exportFile(await api.exportChat(id));
    } catch (e) {
      fail((e as Error).message);
    }
  };
  // Regenerate and edit both re-run the last question; the run shows up live, like any send.
  const rerun = async (id: string | null, start: (id: string) => Promise<{ threadId: string }>) => {
    if (!id) return;
    setError('');
    try {
      await openChat((await start(id)).threadId);
    } catch (e) {
      fail((e as Error).message, () => void rerun(id, start));
    }
    void refreshThreads();
  };
  useEffect(() => {
    if (!menuFor) return;
    const onDown = (e: MouseEvent) => {
      if (!(e.target as Element).closest?.('.thread-row')) setMenuFor(null);
    };
    addEventListener('mousedown', onDown);
    return () => removeEventListener('mousedown', onDown);
  }, [menuFor]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOverlay((o) => (o === 'palette' ? 'none' : 'palette'));
      }
      if (e.key === 'Escape') (setOverlay('none'), stopSpeaking(), setMenuFor(null));
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [stopSpeaking]);

  // Skill Forge: fresh list each time the palette opens, for "Run skill" commands.
  useEffect(() => {
    if (overlay === 'palette') api.listSkills().then(setSkills, () => {});
  }, [overlay]);

  const activeSummary = threads.find((t) => t.id === activeId);
  const commands = useMemo<Command[]>(
    () => [
      { id: 'new', label: 'New chat', run: newChat },
      {
        id: 'theme',
        label: `Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`,
        run: () => setTheme((t) => (t === 'dark' ? 'light' : 'dark')),
      },
      {
        id: 'activity',
        label: 'Show activity',
        hint: 'background tasks',
        run: () => setOverlay('activity'),
      },
      {
        id: 'stop-all',
        label: 'Stop all activity',
        hint: 'runs, programs, servers',
        run: () => void api.stopAll().then(activity.refresh, (e) => fail(e.message)),
      },
      {
        id: 'settings',
        label: 'Open settings',
        hint: 'API keys',
        run: () => setOverlay('settings'),
      },
      {
        id: 'voice',
        label: speakReplies ? 'Stop reading replies aloud' : 'Read replies aloud',
        run: () => setSpeakReplies((v) => !v),
      },
      {
        id: 'voicemode',
        label: 'Voice mode',
        hint: 'or say "activate voice mode"',
        run: enterVoice,
      },
      {
        id: 'motion',
        label: motion ? 'Turn animations off' : 'Turn animations on',
        run: () => setMotion((m) => !m),
      },
      {
        id: 'sidebar',
        label: sidebarOpen ? 'Hide sidebar' : 'Show sidebar',
        run: () => setSidebarOpen((s) => !s),
      },
      ...(activeSummary
        ? [
            {
              id: 'chat-rename',
              label: 'Rename this chat',
              hint: 'chat',
              run: () => startRename(activeSummary),
            },
            {
              id: 'chat-pin',
              label: activeSummary.pinned ? 'Unpin this chat' : 'Pin this chat',
              hint: 'chat',
              run: () => void togglePin(activeSummary),
            },
            {
              id: 'chat-export',
              label: 'Export this chat',
              hint: 'Markdown',
              run: () => void exportChat(activeSummary.id),
            },
            {
              id: 'chat-delete',
              label: 'Delete this chat',
              hint: 'undo after delete',
              run: () => setConfirmDelete({ id: activeSummary.id, title: activeSummary.title }),
            },
          ]
        : []),
      ...skills.map((s) => ({
        id: `skill:${s.id}`,
        label: `Run skill: ${s.name}`,
        hint: s.description || 'skill',
        run: () => void send(`Use my skill "${s.name}".`),
      })),
      ...threads.map((t) => ({
        id: t.id,
        label: t.title,
        hint: 'chat',
        run: () => setActiveId(t.id),
      })),
    ],
    [theme, motion, sidebarOpen, threads, speakReplies, skills, activeSummary],
  );

  const bannerAction = error ? errorAction(error) : null;
  const retryFailed = () => (retryRef.current ? retryRef.current() : void refreshThreads());
  const shownThreads = threads.filter((t) => t.title.toLowerCase().includes(search.toLowerCase()));
  const grouped = groupChats(shownThreads);
  const rowFor = (t: ThreadSummary) => (
    <li key={t.id} className="thread-row">
      {renaming?.id === t.id ? (
        <form
          className="rename"
          onSubmit={(e) => (e.preventDefault(), void saveRename())}
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return;
            setRenaming(null);
            focusSoon(`more-${t.id}`);
          }}
        >
          <label className="sr-only" htmlFor={`rename-${t.id}`}>
            Chat name
          </label>
          <input
            id={`rename-${t.id}`}
            autoFocus
            maxLength={80}
            value={renaming.value}
            aria-invalid={Boolean(renaming.error)}
            onChange={(e) => setRenaming({ ...renaming, value: e.target.value, error: undefined })}
          />
          {renaming.error && (
            <span role="alert" className="error small">
              {renaming.error}
            </span>
          )}
        </form>
      ) : (
        <>
          <button
            className={t.id === activeId ? 'thread-open active' : 'thread-open'}
            aria-current={t.id === activeId}
            onClick={() => setActiveId(t.id)}
          >
            {Object.values(live).some((l) => l.threadId === t.id) && (
              <span className="live-dot" aria-label="working" />
            )}
            {t.title}
          </button>
          <button
            id={`more-${t.id}`}
            className="ghost thread-more"
            aria-label={`More actions for ${t.title}`}
            aria-expanded={menuFor === t.id}
            aria-controls={`menu-${t.id}`}
            onClick={() => setMenuFor(menuFor === t.id ? null : t.id)}
          >
            ⋯
          </button>
          {menuFor === t.id && (
            <div
              id={`menu-${t.id}`}
              className="thread-menu"
              role="group"
              aria-label={`Actions for ${t.title}`}
              onKeyDown={(e) => {
                if (e.key !== 'Escape') return;
                setMenuFor(null);
                document.getElementById(`more-${t.id}`)?.focus();
              }}
            >
              <button onClick={() => startRename(t)}>Rename</button>
              <button onClick={() => void togglePin(t)}>{t.pinned ? 'Unpin' : 'Pin'}</button>
              <button onClick={() => void exportChat(t.id)}>Export as Markdown</button>
              <button
                className="danger"
                onClick={() => (setMenuFor(null), setConfirmDelete({ id: t.id, title: t.title }))}
              >
                Delete
              </button>
            </div>
          )}
        </>
      )}
    </li>
  );
  const section = (label: string, items: ThreadSummary[]) => (
    <section key={label} className="thread-group" aria-label={label}>
      <div className="group-head">{label}</div>
      <ul className="thread-list">{items.map(rowFor)}</ul>
    </section>
  );
  const lastUserIdx = messages.map((m) => m.role).lastIndexOf('user');
  const last = messages.at(-1);
  const askEvent =
    !running && last?.role === 'assistant'
      ? (last.steps?.find((s) => s.type === 'ask') as
          Extract<KairoEvent, { type: 'ask' }> | undefined)
      : undefined;
  const cards: CardActions = {
    onPreview: setPreviewing,
    onChanged: () => activeId && loadThread(activeId),
    threadId: activeId ?? undefined,
  };
  const liveFiles = (activeLive?.steps.filter((s) => s.type === 'file') ?? []).map(
    (s) => (s as Extract<KairoEvent, { type: 'file' }>).file,
  );
  // Form runs: the latest field chips (live, or saved with the last reply) and any wait on the user.
  const formSteps = activeLive?.steps ?? last?.steps ?? [];
  const formEvent = [...formSteps]
    .reverse()
    .find((s): s is Extract<KairoEvent, { type: 'form' }> => s.type === 'form');
  const screenshot = [...(activeLive?.steps ?? [])]
    .reverse()
    .find((s): s is Extract<KairoEvent, { type: 'screenshot' }> => s.type === 'screenshot')?.image;
  const answered = new Set(
    (activeLive?.steps ?? []).filter((s) => s.type === 'wait:end').map((s: any) => s.id),
  );
  const waiting = (activeLive?.steps ?? [])
    .filter(
      (s): s is Extract<KairoEvent, { type: 'wait' }> => s.type === 'wait' && !answered.has(s.id),
    )
    .at(-1);
  const taskKey = formEvent ? `${activeId}:${formEvent.url}` : '';
  const showTask = Boolean(formEvent && !previewing && taskHidden !== taskKey);
  // The drawer belongs to the layout it was opened in: a preview opening or the window crossing a breakpoint closes it.
  useEffect(() => setRailOpen(false), [Boolean(previewing || showTask)]);
  useEffect(() => {
    const wide = [matchMedia('(min-width: 1100px)'), matchMedia('(min-width: 1440px)')];
    const close = () => setRailOpen(false);
    wide.forEach((m) => m.addEventListener('change', close));
    return () => wide.forEach((m) => m.removeEventListener('change', close));
  }, []);
  const orbState = voice.listening
    ? 'listening'
    : voice.speaking
      ? 'speaking'
      : running
        ? 'thinking'
        : 'idle';

  // Nothing from the chats is rendered while locked.
  const handsFree = useHandsFree({
    active: voiceMode && !locked,
    attempt: micTry,
    paused: running || voice.speaking || pending !== null,
    // While Kairo thinks or talks, "Kairo" stops it; whatever follows the name is the next question.
    wake: (voice.speaking || running) && pending === null,
    spoken: () => spokenNow.current,
    onWake: (followUp) => {
      stopSpeaking();
      if (activeLive) void api.stop(activeLive.runId).catch(() => {});
      if (followUp.length > 1 && !HUSH.test(followUp)) void handsFreeSend(followUp);
      else setVm({ heard: '', reply: '', error: '', failed: '' }); // just quiet: back to listening
    },
    onText: (text) => void handsFreeSend(text),
    onError: (m) => setVm((v) => ({ ...v, error: m })),
  });
  async function handsFreeSend(text: string) {
    setVm({ heard: text, reply: '', error: '', failed: '' });
    spokenAsk.current = true;
    if (!(await send(text))) setVm((v) => ({ ...v, failed: text })); // kept, with "Send it again"
  }
  if (locked) return <LockScreen onUnlock={() => setLocked(false)} />;
  if (access?.enabled && (access.status === 'banned' || access.status === 'pending'))
    return (
      <main className="held" role="alert">
        <h1>{access.status === 'banned' ? 'Kairo is turned off' : 'Waiting for approval'}</h1>
        <p>
          {access.message ||
            (access.status === 'banned'
              ? 'The owner of this copy of Kairo has turned it off.'
              : 'The owner of this copy of Kairo needs to approve it before you can use it.')}
        </p>
        <p className="muted small">
          Device id {access.id.slice(0, 8)}. Your chats and files stay on this computer.
        </p>
        <button onClick={() => void api.access().then(setAccess, () => {})}>Check again</button>
      </main>
    );
  if (needLogin)
    return (
      <LoginScreen
        onDone={() => setNeedLogin(false)}
        onSkip={() => {
          sessionStorage.setItem(LOGIN_SKIPPED_KEY, '1');
          setNeedLogin(false);
          openSettings('gemini');
        }}
      />
    );

  return (
    <div
      className={`app ${sidebarOpen ? '' : 'no-sidebar'} ${previewing || showTask ? 'with-preview' : ''}`}
    >
      <div className="ambient" aria-hidden />
      {sidebarOpen && (
        <nav className="sidebar" aria-label="Chats" inert={confirmDelete ? true : undefined}>
          <div className="side-head">
            <span className="logo">
              <Mark />
              {APP_NAME}
            </span>
            <button
              className="ghost"
              onClick={() => setSidebarOpen(false)}
              aria-label="Hide sidebar"
            >
              ⟨
            </button>
          </div>
          <button id="new-chat" className="new-chat" onClick={newChat}>
            + New chat
          </button>
          <label htmlFor="thread-search" className="sr-only">
            Search chats
          </label>
          <input
            id="thread-search"
            className="search"
            placeholder="Search chats"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <div className="threads">
            {grouped.pinned.length > 0 && section('Pinned', grouped.pinned)}
            {grouped.groups.map((g) => section(g.label, g.items))}
            {!shownThreads.length && (
              <p className="muted small">
                {threads.length ? 'No matching chats' : 'Your chats appear here'}
              </p>
            )}
          </div>
          <button className="ghost side-foot" onClick={() => openSettings()}>
            ⚙ Settings
          </button>
        </nav>
      )}

      <main className="main" inert={confirmDelete ? true : undefined}>
        <header className="chat-head">
          {!sidebarOpen && (
            <button
              className="ghost"
              onClick={() => setSidebarOpen(true)}
              aria-label="Show sidebar"
            >
              ☰
            </button>
          )}
          {!empty && <Orb size={28} state={orbState} level={voice.level} />}
          <span className="chat-title">
            {empty ? '' : (thread?.title ?? pending?.slice(0, 48))}
          </span>
          <button
            className="ghost activity-btn"
            onClick={() => setOverlay('activity')}
            aria-label={`Activity, ${activity.items?.length ?? 0} running`}
          >
            Activity
            {!!activity.items?.length && <span className="activity-badge">{activity.items.length}</span>}
          </button>
          <button
            className="ghost rail-toggle"
            onClick={() => setRailOpen(true)}
            aria-label={`Coming up${railCount ? `, ${railCount} items` : ''}`}
          >
            Coming up{railCount > 0 && <span className="rail-count">{railCount}</span>}
          </button>
          <button
            className="ghost"
            onClick={() => setOverlay('palette')}
            aria-label="Command palette"
          >
            {PALETTE_KEY}
          </button>
        </header>

        {empty ? (
          <Home state={orbState} level={voice.level} onSend={send} onSettings={openSettings} />
        ) : (
          <section className="messages" aria-live="polite" aria-busy={running}>
            {messages.map((m, i) => {
              const editing = i === lastUserIdx && editingAt === m.at;
              return (
                <div className="msg-wrap" key={i}>
                  {editing ? (
                    <EditQuestion
                      initial={m.text}
                      onCancel={() => setEditingAt(null)}
                      onSave={(text) => (
                        setEditingAt(null),
                        void rerun(activeId, (id) => api.editLast(id, text))
                      )}
                    />
                  ) : (
                    <Message
                      m={m}
                      onSettings={() => openSettings()}
                      onRetry={(text) => void send(text)}
                      retry={
                        [...messages.slice(0, i)].reverse().find((x) => x.role === 'user')?.text
                      }
                      cards={cards}
                      shots={shots.current}
                      remix={i === messages.length - 1 && !running ? (text) => void send(text) : undefined}
                    />
                  )}
                  {!editing && (
                    <MessageActions
                      text={m.text}
                      onRegenerate={
                        i === messages.length - 1 && m.role === 'assistant' && !running
                          ? () => void rerun(activeId, (id) => api.regenerate(id))
                          : undefined
                      }
                      onEdit={i === lastUserIdx && !running ? () => setEditingAt(m.at) : undefined}
                    />
                  )}
                </div>
              );
            })}
            {pending &&
              !messages.some(
                (m) => m.role === 'user' && m.text === pending && m === messages.at(-1),
              ) && <div className="bubble user">{pending}</div>}
            {activeLive && (
              <div className="reply">
                <ThoughtStream
                  steps={activeLive.steps}
                  running
                  startedAt={activeLive.startedAt}
                  shots={shots.current.get(activeLive.runId)}
                />
                {(activeLive.board || isTask(activeLive.steps)) && (
                  <LiveBoard {...(activeLive.board ?? stepCards(activeLive.steps, Boolean(activeLive.thought || activeLive.draft)))} />
                )}
                {activeLive.thought && !activeLive.draft && (
                  <p className="live-thought">
                    <span>Thinking</span> {activeLive.thought}
                  </p>
                )}
                {activeLive.draft && (
                  <div className="streaming" aria-live="polite" aria-busy="true">
                    <Markdown text={activeLive.draft} />
                  </div>
                )}
                <Files files={liveFiles} {...cards} />
              </div>
            )}
            {waiting && <WaitCard key={waiting.id} wait={waiting} />}
            {askEvent && <AskCard key={last!.at} questions={askEvent.questions} onAnswer={send} />}
            <div ref={endRef} />
          </section>
        )}

        {error && (
          <p className="error banner" role="alert">
            {error}{' '}
            {bannerAction && (
              <button onClick={bannerAction.kind === 'retry' ? retryFailed : () => openSettings()}>
                {bannerAction.label}
              </button>
            )}
          </p>
        )}
        <Composer
          onSend={send}
          onStop={() => activeLive && api.stop(activeLive.runId)}
          running={running}
          focusKey={activeId ?? 'new'}
          voice={voice}
          draft={draft}
        />
        {picked && (
          <button
            className="ask-selection"
            style={{ left: picked.x, top: Math.max(8, picked.y - 44) }}
            onMouseDown={(e) => e.preventDefault()} // keep the selection while clicking
            onClick={askAbout}
          >
            Ask about this
          </button>
        )}
      </main>

      {previewing && <PreviewPane key={previewing.path} project={previewing} onClose={() => setPreviewing(null)} />}
      {party > 0 && <Confetti seed={party} />}
      {showTask && formEvent && (
        <TaskPanel
          form={formEvent}
          screenshot={screenshot}
          running={running}
          steps={formSteps}
          shots={shots.current.get(formSteps[0]?.runId ?? '')}
          onClose={() => setTaskHidden(taskKey)}
        />
      )}
      <Deadlines
        open={railOpen}
        refreshKey={railKey}
        onClose={() => setRailOpen(false)}
        onCount={setRailCount}
        onConnect={(what) => {
          setRailOpen(false);
          openSettings(what);
        }}
        onPlan={(prompt) => {
          setRailOpen(false);
          void send(prompt);
        }}
      />
      {railOpen && <div className="rail-scrim" onClick={() => setRailOpen(false)} />}
      {voiceMode && (
        <VoiceMode
          phase={handsFree.phase}
          thinking={running || pending !== null}
          speaking={voice.speaking}
          level={voice.speaking ? voice.level : handsFree.level}
          heard={vm.heard}
          reply={vm.reply}
          error={vm.error}
          onExit={exitVoice}
          onInterrupt={stopSpeaking}
          failed={vm.failed}
          onResend={() => {
            const text = vm.failed;
            setVm((v) => ({ ...v, failed: '', error: '' }));
            spokenAsk.current = true;
            void send(text).then((ok) => !ok && setVm((v) => ({ ...v, failed: text })));
          }}
          onRetry={() => {
            setVm((v) => ({ ...v, error: '' }));
            setMicTry((n) => n + 1);
          }}
        />
      )}
      {(toasts.length > 0 || undo) && (
        <div className="toasts" role="status" aria-live="polite">
          {undo && (
            <div className="toast undo-toast">
              <span>Chat deleted.</span>
              <button onClick={() => void undoDelete()}>Undo</button>
              <button className="ghost" aria-label="Dismiss" onClick={() => setUndo(null)}>
                ✕
              </button>
            </div>
          )}
          {toasts.map((t) => (
            <div key={t.key} className="toast">
              <strong>{t.title}</strong>
              <span>{t.body}</span>
              {t.url && (
                <a href={t.url} target="_blank" rel="noreferrer">
                  Open page ↗
                </a>
              )}
              <button
                className="ghost"
                aria-label="Dismiss"
                onClick={() => setToasts((x) => x.filter((y) => y.key !== t.key))}
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}
      {confirmDelete && (
        <div className="scrim">
          <div
            className="confirm"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="confirm-title"
            aria-describedby="confirm-body"
            onKeyDown={(e) => {
              if (e.key === 'Escape') return closeConfirm();
              if (e.key !== 'Tab') return; // keep Tab inside the two buttons
              const buttons = e.currentTarget.querySelectorAll<HTMLElement>('button');
              const first = buttons[0];
              const last = buttons[buttons.length - 1];
              if (e.shiftKey && document.activeElement === first)
                (e.preventDefault(), last.focus());
              else if (!e.shiftKey && document.activeElement === last)
                (e.preventDefault(), first.focus());
            }}
          >
            <h2 id="confirm-title">Delete this chat?</h2>
            <p id="confirm-body" className="muted">
              Its files go too. You can undo right after.
            </p>
            <div className="confirm-actions">
              <button autoFocus onClick={closeConfirm}>
                Cancel
              </button>
              <button className="danger" onClick={() => void deleteChat(confirmDelete.id)}>
                Delete chat
              </button>
            </div>
          </div>
        </div>
      )}
      {overlay === 'palette' && (
        <CommandPalette commands={commands} onClose={() => setOverlay('none')} />
      )}
      {overlay === 'activity' && (
        <ActivityPanel state={activity} onClose={() => setOverlay('none')} />
      )}
      {overlay === 'settings' && (
        <Settings
          focusKey={settingsFocus}
          theme={theme}
          setTheme={setTheme}
          motion={motion}
          setMotion={setMotion}
          speak={speakReplies}
          setSpeak={setSpeakReplies}
          alerts={alerts}
          setAlerts={setAlerts}
          lock={lockPrefs}
          setLock={setLockPrefs}
          secondOpinion={secondOpinion}
          setSecondOpinion={setSecondOpinion}
          onClose={() => setOverlay('none')}
        />
      )}
    </div>
  );
}

function Message({
  remix,
  m,
  onSettings,
  onRetry,
  retry,
  cards,
  shots,
}: {
  m: ThreadMessage;
  onSettings: () => void;
  onRetry: (text: string) => void;
  retry?: string;
  cards: CardActions;
  shots: Map<string, Shot[]>;
  remix?: (text: string) => void; // only the newest reply offers to change what it made
}) {
  if (m.role === 'user')
    return (
      <div className="bubble user">
        {m.text}
        {m.attachments && m.attachments.length > 0 && (
          <ul className="attach-chips sent" aria-label="Attached files">
            {m.attachments.map((a, i) => (
              <li key={i}>
                <span>{a.name}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  const failed = m.steps?.some((s) => s.type === 'error');
  const action = failed ? errorAction(m.text) : null;
  const review = m.steps?.find(
    (s): s is Extract<KairoEvent, { type: 'review' }> => s.type === 'review',
  );
  return (
    <div className="reply">
      {m.steps && (
        <ThoughtStream
          steps={m.steps}
          running={false}
          durationMs={m.durationMs}
          shots={shots.get(m.steps[0]?.runId ?? '')}
        />
      )}
      <div className={failed ? 'error-reply' : ''}>
        <Markdown text={m.text} />
        {action && (
          <button onClick={action.kind === 'retry' ? () => retry && onRetry(retry) : onSettings}>
            {action.label}
          </button>
        )}
      </div>
      {review && (
        <div className={`review-badge ${review.verdict}`} role="status">
          {review.verdict === 'checked'
            ? `Double-checked by ${review.model}`
            : `Second opinion disagrees: ${review.note}`}
        </div>
      )}
      <Files files={m.files ?? []} {...cards} />
      {remix && m.files?.length ? (
        <div className="remixes" aria-label="Change what was made">
          {(REMIXES[m.files.at(-1)!.kind] ?? []).map((idea, i) => (
            <button type="button" key={idea} style={{ animationDelay: `${i * 70 + 200}ms` }} onClick={() => remix(idea)}>
              ✨ {idea}
            </button>
          ))}
        </div>
      ) : null}
      {cards.threadId && <FeedbackBar threadId={cards.threadId} m={m} />}
    </div>
  );
}

// Thumbs on a reply. A thumbs down can take one optional line saying what went wrong.
function FeedbackBar({ threadId, m }: { threadId: string; m: ThreadMessage }) {
  const [rating, setRating] = useState(m.feedback?.rating);
  const [note, setNote] = useState(m.feedback?.comment ?? '');
  const [error, setError] = useState('');
  const send = (r: 'up' | 'down', comment?: string) =>
    api.setFeedback(threadId, m.at, r, comment).then(
      () => (setRating(r), setError('')),
      (e) => setError(e.message),
    );
  return (
    <div className="feedback">
      <button aria-label="Good reply" aria-pressed={rating === 'up'} onClick={() => send('up')}>
        👍
      </button>
      <button
        aria-label="Bad reply"
        aria-pressed={rating === 'down'}
        onClick={() => send('down', note)}
      >
        👎
      </button>
      {rating === 'down' && (
        <form className="feedback-note" onSubmit={(e) => (e.preventDefault(), send('down', note))}>
          <label className="muted small">
            What went wrong? (optional)
            <input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
          </label>
          <button type="submit">Save</button>
        </form>
      )}
      {error && (
        <span role="alert" className="error small">
          {error}
        </span>
      )}
    </div>
  );
}

interface CardActions {
  onPreview: (f: File) => void;
  onChanged: () => void;
  threadId?: string; // the chat the card belongs to (for Undo / Versions)
}
const Files = ({ files, ...actions }: { files: File[] } & CardActions) =>
  files.length ? (
    <div className="files">
      {files.map((f, i) => (
        <FileCard key={f.editId ?? f.path} file={f} index={i} {...actions} />
      ))}
    </div>
  ) : null;
