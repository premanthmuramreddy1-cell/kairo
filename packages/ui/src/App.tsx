import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { APP_NAME } from '@kairo/core/config';
import type { FileCard as File, KairoEvent, Skill, Thread, ThreadMessage, ThreadSummary } from '@kairo/core';
import type { Shot } from './timeline';
import { api } from './api';
import { AskCard } from './components/AskCard';
import { CommandPalette, type Command } from './components/CommandPalette';
import { Composer } from './components/Composer';
import { FileCard } from './components/FileCard';
import { Home } from './components/Home';
import { Markdown } from './components/Markdown';
import { Orb } from './components/Orb';
import { PreviewPane } from './components/PreviewPane';
import { Settings } from './components/Settings';
import { TaskPanel } from './components/TaskPanel';
import { WaitCard } from './components/WaitCard';
import { ThoughtStream } from './components/ThoughtStream';
import { useVoice } from './voice';

interface Live {
  runId: string;
  threadId: string;
  steps: KairoEvent[];
  startedAt: number;
}


export function App() {
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [thread, setThread] = useState<Thread | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [live, setLive] = useState<Record<string, Live>>({});
  const [error, setError] = useState('');
  const [previewing, setPreviewing] = useState<File | null>(null);
  const [overlay, setOverlay] = useState<'none' | 'palette' | 'settings'>('none');
  const [theme, setTheme] = useState(() => localStorage.getItem('kairo-theme') ?? 'dark');
  const [motion, setMotion] = useState(() => localStorage.getItem('kairo-motion') !== 'off');
  const [sidebarOpen, setSidebarOpen] = useState(() => innerWidth > 720); // overlay on phones, so start closed
  const [search, setSearch] = useState('');
  const [taskHidden, setTaskHidden] = useState('');
  const [speakReplies, setSpeakReplies] = useState(() => localStorage.getItem('kairo-speak') === 'on');
  const [alerts, setAlerts] = useState(() => localStorage.getItem('kairo-alerts') === 'on');
  const [secondOpinion, setSecondOpinion] = useState(() => localStorage.getItem('kairo-second-opinion') !== 'off');
  const [draft, setDraft] = useState<{ text: string } | null>(null);
  const [toasts, setToasts] = useState<(Extract<KairoEvent, { type: 'alert' }> & { key: number })[]>([]);
  const prefs = useRef({ speakReplies, alerts, secondOpinion });
  prefs.current = { speakReplies, alerts, secondOpinion };
  // Time-Travel Log pictures: browser views per run, in memory only (they can show personal details).
  const shots = useRef(new Map<string, Shot[]>());
  const [skills, setSkills] = useState<Skill[]>([]);
  const runThread = useRef(new Map<string, string>()); // runId → threadId, for events that carry only the run
  const spokenAsk = useRef(false); // the last message was dictated, so the answer is spoken too
  const voice = useVoice({
    onText: async (text) => {
      spokenAsk.current = true;
      if (!(await send(text))) setDraft({ text });
    },
    onError: setError,
  });
  const { speak, stopSpeaking } = voice;
  const activeRef = useRef(activeId);
  activeRef.current = activeId;
  const endRef = useRef<HTMLDivElement>(null);

  const refreshThreads = useCallback(() => api.listThreads().then(setThreads, (e) => setError(e.message)), []);
  const loadThread = useCallback(async (id: string) => {
    const t = await api.getThread(id).catch((e) => (setError(e.message), null));
    if (activeRef.current === id) setThread(t);
  }, []);

  useEffect(() => void refreshThreads(), [refreshThreads]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('kairo-theme', theme);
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
          // Deadline Radar: toast in the app, desktop notification, and a spoken line if alerts are on.
          const key = Date.now() + Math.random();
          setToasts((t) => [...t.slice(-3), { ...e, key }]);
          setTimeout(() => setToasts((t) => t.filter((x) => x.key !== key)), 15_000);
          if ('Notification' in window && !e.notified) {
            if (Notification.permission === 'granted') new Notification(e.title, { body: e.body });
            else if (Notification.permission === 'default') void Notification.requestPermission();
          }
          if (prefs.current.alerts) speak(`${e.title}. ${e.body}`);
          return;
        }
        if (e.type === 'snapshot') {
          // (Re)connected: the service's list of running tasks replaces whatever this page thought.
          runThread.current = new Map(e.runs.map((r) => [r.runId, r.threadId]));
          setLive(Object.fromEntries(e.runs.map((r) => [r.runId, { runId: r.runId, threadId: r.threadId, steps: r.steps, startedAt: Date.now() }])));
          refreshThreads();
          if (activeRef.current) loadThread(activeRef.current);
        } else if (e.type === 'start') {
          runThread.current.set(e.runId, e.threadId);
          setLive((l) => ({ ...l, [e.runId]: { runId: e.runId, threadId: e.threadId, steps: [], startedAt: Date.now() } }));
          refreshThreads();
        } else if (e.type === 'done') {
          runThread.current.delete(e.runId);
          // Voice + desktop alert for a task that finished while Kairo was in the background.
          if (prefs.current.alerts && (document.hidden || !document.hasFocus())) {
            if ('Notification' in window && Notification.permission === 'granted') new Notification(APP_NAME, { body: 'Your task is done.' });
            if (!prefs.current.speakReplies) speak('Your task is done.');
          }
          const drop = () => setLive(({ [e.runId]: _, ...rest }) => rest);
          if (e.threadId === activeRef.current) loadThread(e.threadId).finally(drop);
          else drop();
          refreshThreads();
        } else {
          // export_file asked for a save dialog (desktop) or download (web); the dialog is the approval.
          if (e.type === 'export') api.exportFile(e.path).catch((err) => setError(err.message));
          // Spoken replies start with the first sentence the moment the answer arrives.
          if (e.type === 'final' && runThread.current.get(e.runId) === activeRef.current && (prefs.current.speakReplies || spokenAsk.current)) {
            spokenAsk.current = false;
            speak(e.text);
          }
          if (e.type === 'screenshot') {
            const runs = shots.current;
            runs.set(e.runId, [...(runs.get(e.runId) ?? []), { at: e.at ?? Date.now(), image: e.image }].slice(-30));
            if (runs.size > 20) runs.delete(runs.keys().next().value!);
          }
          // Keep only the newest live screenshot; they are large and never saved.
          const add = (steps: KairoEvent[]) => (e.type === 'screenshot' ? [...steps.filter((s) => s.type !== 'screenshot'), e] : [...steps, e]);
          setLive((l) => (l[e.runId] ? { ...l, [e.runId]: { ...l[e.runId], steps: add(l[e.runId].steps) } } : l));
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
  }, [messages.length, pending, activeLive?.steps.length, motion]);

  const send = async (text: string, attachments: string[] = []) => {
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
      setError((e as Error).message);
      return false;
    } finally {
      setPending(null);
    }
  };
  const newChat = () => setActiveId(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOverlay((o) => (o === 'palette' ? 'none' : 'palette'));
      }
      if (e.key === 'Escape') (setOverlay('none'), stopSpeaking());
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [stopSpeaking]);

  // Skill Forge: fresh list each time the palette opens, for "Run skill" commands.
  useEffect(() => {
    if (overlay === 'palette') api.listSkills().then(setSkills, () => {});
  }, [overlay]);

  const commands = useMemo<Command[]>(
    () => [
      { id: 'new', label: 'New chat', run: newChat },
      { id: 'theme', label: `Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`, run: () => setTheme((t) => (t === 'dark' ? 'light' : 'dark')) },
      { id: 'settings', label: 'Open settings', hint: 'API keys', run: () => setOverlay('settings') },
      { id: 'voice', label: speakReplies ? 'Stop reading replies aloud' : 'Read replies aloud', run: () => setSpeakReplies((v) => !v) },
      { id: 'motion', label: motion ? 'Turn animations off' : 'Turn animations on', run: () => setMotion((m) => !m) },
      { id: 'sidebar', label: sidebarOpen ? 'Hide sidebar' : 'Show sidebar', run: () => setSidebarOpen((s) => !s) },
      ...skills.map((s) => ({ id: `skill:${s.id}`, label: `Run skill: ${s.name}`, hint: s.description || 'skill', run: () => void send(`Use my skill "${s.name}".`) })),
      ...threads.map((t) => ({ id: t.id, label: t.title, hint: 'chat', run: () => setActiveId(t.id) })),
    ],
    [theme, motion, sidebarOpen, threads, speakReplies, skills],
  );

  const shownThreads = threads.filter((t) => t.title.toLowerCase().includes(search.toLowerCase()));
  const last = messages.at(-1);
  const askEvent = !running && last?.role === 'assistant' ? (last.steps?.find((s) => s.type === 'ask') as Extract<KairoEvent, { type: 'ask' }> | undefined) : undefined;
  const cards: CardActions = { onPreview: setPreviewing, onChanged: () => activeId && loadThread(activeId), threadId: activeId ?? undefined };
  const liveFiles = (activeLive?.steps.filter((s) => s.type === 'file') ?? []).map((s) => (s as Extract<KairoEvent, { type: 'file' }>).file);
  // Form runs: the latest field chips (live, or saved with the last reply) and any wait on the user.
  const formSteps = activeLive?.steps ?? last?.steps ?? [];
  const formEvent = [...formSteps].reverse().find((s): s is Extract<KairoEvent, { type: 'form' }> => s.type === 'form');
  const screenshot = [...(activeLive?.steps ?? [])].reverse().find((s): s is Extract<KairoEvent, { type: 'screenshot' }> => s.type === 'screenshot')?.image;
  const answered = new Set((activeLive?.steps ?? []).filter((s) => s.type === 'wait:end').map((s: any) => s.id));
  const waiting = (activeLive?.steps ?? []).filter((s): s is Extract<KairoEvent, { type: 'wait' }> => s.type === 'wait' && !answered.has(s.id)).at(-1);
  const taskKey = formEvent ? `${activeId}:${formEvent.url}` : '';
  const showTask = Boolean(formEvent && !previewing && taskHidden !== taskKey);
  const orbState = voice.listening ? 'listening' : voice.speaking ? 'speaking' : running ? 'thinking' : 'idle';

  return (
    <div className={`app ${sidebarOpen ? '' : 'no-sidebar'} ${previewing || showTask ? 'with-preview' : ''}`}>
      {sidebarOpen && (
        <nav className="sidebar" aria-label="Chats">
          <div className="side-head">
            <span className="logo">{APP_NAME}</span>
            <button className="ghost" onClick={() => setSidebarOpen(false)} aria-label="Hide sidebar">⟨</button>
          </div>
          <button className="new-chat" onClick={newChat}>+ New chat</button>
          <label htmlFor="thread-search" className="sr-only">Search chats</label>
          <input id="thread-search" className="search" placeholder="Search chats" value={search} onChange={(e) => setSearch(e.target.value)} />
          <ul className="threads">
            {shownThreads.map((t) => (
              <li key={t.id}>
                <button className={t.id === activeId ? 'active' : ''} aria-current={t.id === activeId} onClick={() => setActiveId(t.id)}>
                  {Object.values(live).some((l) => l.threadId === t.id) && <span className="live-dot" aria-label="working" />}
                  {t.title}
                </button>
              </li>
            ))}
            {!shownThreads.length && <li className="muted small">{threads.length ? 'No matching chats' : 'Your chats appear here'}</li>}
          </ul>
          <button className="ghost side-foot" onClick={() => setOverlay('settings')}>⚙ Settings</button>
        </nav>
      )}

      <main className="main">
        <header className="chat-head">
          {!sidebarOpen && <button className="ghost" onClick={() => setSidebarOpen(true)} aria-label="Show sidebar">☰</button>}
          {!empty && <Orb size={28} state={orbState} level={voice.level} />}
          <span className="chat-title">{empty ? '' : thread?.title ?? pending?.slice(0, 48)}</span>
          <button className="ghost" onClick={() => setOverlay('palette')} aria-label="Command palette">⌘K</button>
        </header>

        {empty ? (
          <Home state={orbState} level={voice.level} onSend={send} onSettings={() => setOverlay('settings')} />
        ) : (
          <section className="messages" aria-live="polite" aria-busy={running}>
            {messages.map((m, i) => <Message key={i} m={m} onSettings={() => setOverlay('settings')} cards={cards} shots={shots.current} />)}
            {pending && !messages.some((m) => m.role === 'user' && m.text === pending && m === messages.at(-1)) && <div className="bubble user">{pending}</div>}
            {activeLive && (
              <div className="reply">
                <ThoughtStream steps={activeLive.steps} running startedAt={activeLive.startedAt} shots={shots.current.get(activeLive.runId)} />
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
            {error} {/key|Settings/i.test(error) && <button onClick={() => setOverlay('settings')}>Open settings</button>}
          </p>
        )}
        <Composer onSend={send} onStop={() => activeLive && api.stop(activeLive.runId)} running={running} focusKey={activeId ?? 'new'} voice={voice} draft={draft} />
      </main>

      {previewing && <PreviewPane project={previewing} onClose={() => setPreviewing(null)} />}
      {showTask && formEvent && <TaskPanel form={formEvent} screenshot={screenshot} running={running} steps={formSteps} shots={shots.current.get(formSteps[0]?.runId ?? '')} onClose={() => setTaskHidden(taskKey)} />}
      {toasts.length > 0 && (
        <div className="toasts" role="status" aria-live="polite">
          {toasts.map((t) => (
            <div key={t.key} className="toast">
              <strong>{t.title}</strong>
              <span>{t.body}</span>
              {t.url && (
                <a href={t.url} target="_blank" rel="noreferrer">
                  Open page ↗
                </a>
              )}
              <button className="ghost" aria-label="Dismiss" onClick={() => setToasts((x) => x.filter((y) => y.key !== t.key))}>
                ✕
              </button>
            </div>
          ))}
        </div>
      )}
      {overlay === 'palette' && <CommandPalette commands={commands} onClose={() => setOverlay('none')} />}
      {overlay === 'settings' && <Settings theme={theme} setTheme={setTheme} motion={motion} setMotion={setMotion} speak={speakReplies} setSpeak={setSpeakReplies} alerts={alerts} setAlerts={setAlerts} secondOpinion={secondOpinion} setSecondOpinion={setSecondOpinion} onClose={() => setOverlay('none')} />}
    </div>
  );
}

function Message({ m, onSettings, cards, shots }: { m: ThreadMessage; onSettings: () => void; cards: CardActions; shots: Map<string, Shot[]> }) {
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
  const review = m.steps?.find((s): s is Extract<KairoEvent, { type: 'review' }> => s.type === 'review');
  return (
    <div className="reply">
      {m.steps && <ThoughtStream steps={m.steps} running={false} durationMs={m.durationMs} shots={shots.get(m.steps[0]?.runId ?? '')} />}
      <div className={failed ? 'error-reply' : ''}>
        <Markdown text={m.text} />
        {failed && /key|Settings/i.test(m.text) && <button onClick={onSettings}>Open settings</button>}
      </div>
      {review && (
        <div className={`review-badge ${review.verdict}`} role="status">
          {review.verdict === 'checked' ? `Double-checked by ${review.model}` : `Second opinion disagrees: ${review.note}`}
        </div>
      )}
      <Files files={m.files ?? []} {...cards} />
    </div>
  );
}

interface CardActions {
  onPreview: (f: File) => void;
  onChanged: () => void;
  threadId?: string; // the chat the card belongs to (for Undo / Versions)
}
const Files = ({ files, ...actions }: { files: File[] } & CardActions) =>
  files.length ? <div className="files">{files.map((f, i) => <FileCard key={f.editId ?? f.path} file={f} index={i} {...actions} />)}</div> : null;
