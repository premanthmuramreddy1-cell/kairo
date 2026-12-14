import { WatchUpdates } from './WatchUpdates';
import { Swatches } from './Swatches';
import { KeySetup } from './KeySetup';
import { useEffect, useRef, useState } from 'react';
import type {
  AccessInfo,
  Application,
  DataSummary,
  IntegrationStatus,
  KeyStatus,
  Profile,
  Provider,
  ProviderUsage,
  Reminder,
  Routine,
  MemoryNote,
  Skill,
  WaItem,
  Watch,
  WhatsAppStatus,
} from '@kairo/core';
import { PROFILE_FIELDS } from '@kairo/core/config';
import { api } from '../api';
import { PALETTE_KEY, WA_SPEAK_KEY } from '../speech';

const TABS = [
  ['keys', 'API keys'],
  ['you', 'You'],
  ['voice', 'Voice'],
  ['plans', 'Reminders & skills'],
  ['connections', 'Connections'],
  ['privacy', 'Privacy & data'],
  ['look', 'Look and feel'],
] as const;
type Tab = (typeof TABS)[number][0];

// Where Tab should land inside a modal, so focus never escapes to the page behind it.
export function wrapFocus(count: number, index: number, back: boolean): number | null {
  if (!count) return null;
  if (back && index <= 0) return count - 1;
  if (!back && index >= count - 1) return 0;
  return null;
}
const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
import type { IdleSetting, LockPrefs } from '../lock';
import { HoldButton } from './WaitCard';

const LABELS: Record<Provider, { name: string; url: string }> = {
  anthropic: { name: 'Claude', url: 'https://platform.claude.com/keys/api-keys' }, // paid; best at reading intent
  gemini: { name: 'Gemini', url: 'https://aistudio.google.com/apikey' },
  groq: { name: 'Groq', url: 'https://console.groq.com/keys' },
  openrouter: { name: 'OpenRouter', url: 'https://openrouter.ai/keys' },
  nvidia: { name: 'NVIDIA', url: 'https://build.nvidia.com/settings' },
};

// Settings sheet: API keys (encrypted by the shell; the UI only sees set/unset), theme, motion.
export function Settings(props: {
  focusKey?: string;
  theme: string;
  setTheme: (t: string) => void;
  motion: boolean;
  setMotion: (m: boolean) => void;
  speak: boolean;
  setSpeak: (v: boolean) => void;
  alerts: boolean;
  setAlerts: (v: boolean) => void;
  lock: LockPrefs;
  setLock: (p: LockPrefs) => void;
  secondOpinion: boolean;
  setSecondOpinion: (v: boolean) => void;
  onClose: () => void;
}) {
  const [status, setStatus] = useState<KeyStatus[]>([]);
  const [tab, setTab] = useState<Tab>('keys');
  const pane = (t: Tab) => ({ className: 'set-pane', hidden: tab !== t });
  useEffect(() => {
    if (!props.focusKey || !status.length) return;
    // Connection sections load on their own, so the target may appear a moment later.
    let tries = 0;
    const find = setInterval(() => {
      const el = document.getElementById(`key-${props.focusKey}`);
      if (el || ++tries > 20) clearInterval(find);
      el?.scrollIntoView({ block: 'center' });
      el?.focus();
    }, 100);
    return () => clearInterval(find);
  }, [status.length]);
  const [usage, setUsage] = useState<ProviderUsage[]>([]);
  const [drafts, setDrafts] = useState<Partial<Record<Provider, string>>>({});
  const [error, setError] = useState('');
  const [profile, setProfile] = useState<Profile>({});
  const [profileNote, setProfileNote] = useState('');
  const [localModel, setLocalModel] = useState('');
  const [apps, setApps] = useState<Application[]>([]);
  const [radar, setRadar] = useState<{ reminders: Reminder[]; watches: Watch[] }>({
    reminders: [],
    watches: [],
  });
  const loadRadar = () => api.listRadar().then(setRadar, (e) => setError(e.message));
  const [skills, setSkills] = useState<Skill[]>([]);
  const loadSkills = () => api.listSkills().then(setSkills, (e) => setError(e.message));
  const [memories, setMemories] = useState<MemoryNote[]>([]);
  const loadMemories = () => api.listMemories().then(setMemories, (e) => setError(e.message));
  const [routines, setRoutines] = useState<Routine[]>([]);
  const loadRoutines = () => api.listRoutines().then(setRoutines, (e) => setError(e.message));

  useEffect(() => {
    api.listKeys().then(setStatus, (e) => setError(e.message));
    api.getUsage().then(setUsage, () => {});
    api.getLocalModel().then(setLocalModel, () => {});
    api.getProfile().then(setProfile, (e) => setError(e.message));
    api.listApplications().then(setApps, () => {});
    loadRadar();
    loadSkills();
    loadMemories();
    loadRoutines();
  }, []);

  async function saveProfile() {
    setProfileNote('');
    try {
      setProfile(await api.setProfile(profile));
      setProfileNote('Saved on this device.');
    } catch (e) {
      setProfileNote((e as Error).message);
    }
  }

  // Which saved keys the providers accept right now.
  const [checks, setChecks] = useState<Awaited<ReturnType<typeof api.checkKeys>>>([]);
  const [checking, setChecking] = useState(false);
  async function check() {
    setError('');
    setChecking(true);
    try {
      setChecks(await api.checkKeys());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setChecking(false);
    }
  }

  async function save(provider: Provider) {
    setError('');
    setChecks((c) => c.filter((x) => x.provider !== provider));
    try {
      setStatus(await api.setKey(provider, drafts[provider] ?? ''));
      setDrafts((d) => ({ ...d, [provider]: '' }));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <div className="overlay" onMouseDown={props.onClose}>
      <section
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') return props.onClose();
          if (e.key !== 'Tab') return;
          const all = [...e.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
            (el) => el.offsetParent !== null,
          );
          const to = wrapFocus(
            all.length,
            all.indexOf(document.activeElement as HTMLElement),
            e.shiftKey,
          );
          if (to !== null) (e.preventDefault(), all[to].focus());
        }}
      >
        <div className="sheet-head">
          <h1 id="settings-title">Settings</h1>
          <button onClick={props.onClose} aria-label="Close settings">
            ✕
          </button>
        </div>
        <div className="set-body">
          <nav className="set-nav" aria-label="Settings sections">
            {TABS.map(([id, name]) => (
              <button
                key={id}
                aria-current={tab === id ? 'page' : undefined}
                onClick={() => setTab(id)}
              >
                {name}
              </button>
            ))}
          </nav>
          <div className="set-panes">
            <div {...pane('keys')}>
              <h2>API keys</h2>
              <p className="muted">
                Free keys work. Kairo answers chat with the quickest model and harder tasks with the
                strongest one you have a key for, and switches silently if one fails. Keys stay
                encrypted on this device; leave a box empty and save to remove a key.
              </p>
              <KeySetup onChange={() => void api.listKeys().then(setStatus, () => {})} />
              {status.map(({ provider, set }) => (
                <form
                  key={provider}
                  className="key-row"
                  onSubmit={(e) => (e.preventDefault(), save(provider))}
                >
                  <span
                    className={`dot ${set ? 'on' : ''}`}
                    role="img"
                    aria-label={set ? 'Key saved' : 'No key'}
                  />
                  <label htmlFor={`key-${provider}`}>{LABELS[provider].name}</label>
                  <input
                    id={`key-${provider}`}
                    type="password"
                    autoComplete="off"
                    placeholder={set ? 'Saved — paste to replace' : 'Paste key'}
                    value={drafts[provider] ?? ''}
                    onChange={(e) => setDrafts((d) => ({ ...d, [provider]: e.target.value }))}
                  />
                  <button type="submit">Save</button>
                  <a
                    className="key-link"
                    href={LABELS[provider].url}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Get a free {LABELS[provider].name} key ↗
                  </a>
                </form>
              ))}
              <p>
                <button type="button" onClick={() => void check()} disabled={checking}>
                  {checking ? 'Checking…' : 'Check my keys'}
                </button>
              </p>
              <ul className="key-checks" aria-live="polite">
                {checks.map((c) => (
                  <li key={c.provider} className={c.state}>
                    <strong>{LABELS[c.provider].name}</strong> {c.note}
                  </li>
                ))}
              </ul>
              <h3>Free limits today</h3>
              <table className="usage">
                <caption className="muted">
                  What each model provider has done today. Counts reset at midnight.
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Provider</th>
                    <th scope="col">Requests</th>
                    <th scope="col">Tokens</th>
                    <th scope="col">Left</th>
                  </tr>
                </thead>
                <tbody>
                  {usage.length === 0 && (
                    <tr>
                      <td colSpan={4} className="muted">
                        No requests yet today.
                      </td>
                    </tr>
                  )}
                  {usage.map((u) => (
                    <tr key={u.provider}>
                      <th scope="row">
                        {u.provider === 'ollama'
                          ? 'On this computer (Ollama)'
                          : LABELS[u.provider].name}
                      </th>
                      <td>{u.requests}</td>
                      <td>{u.tokens}</td>
                      <td>
                        {u.remaining !== undefined
                          ? `${u.remaining}${u.limit ? ` of ${u.limit}` : ''} requests`
                          : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  api.setLocalModel(localModel).then(
                    (saved) => setLocalModel(saved),
                    (err) => setError(err.message),
                  );
                }}
              >
                <label htmlFor="local-model">
                  Model on this computer (Ollama), used if the cloud is down
                </label>
                <p className="muted">Leave empty to use the first chat model you have installed.</p>
                <input
                  id="local-model"
                  value={localModel}
                  placeholder="e.g. llama3.2"
                  onChange={(e) => setLocalModel(e.target.value)}
                />
                <button type="submit">Save</button>
              </form>
              {error && (
                <p className="error" role="alert">
                  {error}
                </p>
              )}
            </div>
            <div {...pane('you')}>
              <h2>Your details for forms</h2>
              <p className="muted">
                Kairo fills the forms you ask for from these. They stay encrypted on this device and
                are never sent to the AI model; nothing is submitted until you approve.
              </p>
              <form className="profile-grid" onSubmit={(e) => (e.preventDefault(), saveProfile())}>
                {PROFILE_FIELDS.map(([key, label]) => (
                  <label key={key}>
                    <span>{label}</span>
                    <input
                      value={profile[key] ?? ''}
                      onChange={(e) => setProfile((p) => ({ ...p, [key]: e.target.value }))}
                      autoComplete="off"
                    />
                  </label>
                ))}
                <div className="profile-save">
                  <button type="submit" className="primary">
                    Save details
                  </button>
                  {profileNote && (
                    <span className="muted small" role="status">
                      {profileNote}
                    </span>
                  )}
                </div>
              </form>
              <h2>What Kairo remembers</h2>
              <p className="muted">
                Facts Kairo picked up about you in your chats, so every new chat already knows you.
                Tell it "remember…" or "forget…", or remove one here.
              </p>
              {memories.length ? (
                <ul className="apps">
                  {memories.map((m) => (
                    <li key={m.id}>
                      <span>{m.text}</span>
                      <button
                        aria-label={`Forget: ${m.text}`}
                        onClick={() =>
                          api.removeMemory(m.id).then(loadMemories, (e) => setError(e.message))
                        }
                      >
                        Forget
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">Nothing yet. Kairo learns as you chat.</p>
              )}
              <h2>Applications</h2>
              {apps.length ? (
                <ul className="apps">
                  {apps.map((a, i) => (
                    <li key={i}>
                      <span>{a.title}</span>
                      <span className="muted small">{new Date(a.at).toLocaleDateString()}</span>
                      <button
                        onClick={() => api.openFile(a.proof).catch((e) => setError(e.message))}
                      >
                        Proof
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">
                  Forms Kairo submits for you are listed here with their proof.
                </p>
              )}
            </div>
            <div {...pane('voice')}>
              <h2>Voice</h2>
              <p className="muted">
                Hold the mic button or Space to talk; Kairo writes down what you say with your Groq
                key and sends it. Answers to spoken questions are always read aloud.
              </p>
              <div className="toggles">
                <label>
                  <input
                    type="checkbox"
                    checked={props.speak}
                    onChange={(e) => props.setSpeak(e.target.checked)}
                  />{' '}
                  Read every reply aloud
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={props.alerts}
                    onChange={(e) => {
                      props.setAlerts(e.target.checked);
                      if (
                        e.target.checked &&
                        'Notification' in window &&
                        Notification.permission === 'default'
                      )
                        void Notification.requestPermission();
                    }}
                  />{' '}
                  Speak reminders and alerts, and tell me when a task finishes while I'm in another
                  app
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={props.secondOpinion}
                    onChange={(e) => props.setSecondOpinion(e.target.checked)}
                  />{' '}
                  Double-check maths and form answers with a second model
                </label>
              </div>
            </div>
            <div {...pane('privacy')}>
              <h2>Privacy lock</h2>
              <div className="toggles">
                <label>
                  <input
                    type="checkbox"
                    checked={props.lock.onOpen}
                    onChange={(e) => props.setLock({ ...props.lock, onOpen: e.target.checked })}
                  />{' '}
                  Lock when Kairo opens
                </label>
                <label>
                  Lock after idle
                  <select
                    value={props.lock.idle}
                    onChange={(e) =>
                      props.setLock({ ...props.lock, idle: e.target.value as IdleSetting })
                    }
                  >
                    <option value="off">Off</option>
                    <option value="5">5 minutes</option>
                    <option value="15">15 minutes</option>
                    <option value="30">30 minutes</option>
                  </select>
                </label>
              </div>
            </div>
            <div {...pane('plans')}>
              <h2>Deadline Radar</h2>
              <p className="muted">
                Ask Kairo to remind you about a deadline or to watch a page for new notices. Kairo
                checks while it is open (in the tray when you close the window).
              </p>
              {radar.reminders.length + radar.watches.length ? (
                <ul className="apps">
                  {radar.reminders.map((r) => (
                    <li key={r.id}>
                      <span>⏰ {r.text}</span>
                      <span className="muted small">{new Date(r.at).toLocaleString()}</span>
                      <button
                        onClick={() =>
                          api.removeRadar(r.id).then(loadRadar, (e) => setError(e.message))
                        }
                      >
                        Remove
                      </button>
                    </li>
                  ))}
                  {radar.watches.map((w) => (
                    <li key={w.id}>
                      <span>👁 {w.label}</span>
                      <span className="muted small">
                        every {w.everyMin} min
                        {w.changedAt ? ` · changed ${new Date(w.changedAt).toLocaleString()}` : ''}
                      </span>
                      <button
                        onClick={() =>
                          api.removeRadar(w.id).then(loadRadar, (e) => setError(e.message))
                        }
                      >
                        Stop
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">No reminders or watched pages yet.</p>
              )}
              <WatchUpdates watches={radar.watches} />
              <h2>Skills</h2>
              <p className="muted">
                Say "remember how to do this as a skill" after a task. Run a skill from the command
                palette ({PALETTE_KEY}) or by asking.
              </p>
              {skills.length ? (
                <ul className="apps">
                  {skills.map((s) => (
                    <li key={s.id}>
                      <span>{s.name}</span>
                      <span className="muted small">{s.description}</span>
                      <button
                        onClick={() =>
                          api.removeSkill(s.id).then(loadSkills, (e) => setError(e.message))
                        }
                      >
                        Remove
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">No skills saved yet.</p>
              )}
              <h2>Routines</h2>
              <p className="muted">
                Tasks Kairo runs on a schedule, like "every Monday 8am". They run while Kairo is
                open. Ask Kairo to set one up; pause it here any time.
              </p>
              {routines.length ? (
                <ul className="apps">
                  {routines.map((r) => (
                    <li key={r.id}>
                      <span>{r.task}</span>
                      <span className="muted small">
                        {r.when}
                        {r.paused ? ' · paused' : ` · next ${new Date(r.nextAt).toLocaleString()}`}
                      </span>
                      {r.lastError && (
                        <span className="error small">Last run failed: {r.lastError}</span>
                      )}
                      <button
                        aria-label={`${r.paused ? 'Resume' : 'Pause'} ${r.task}`}
                        onClick={() =>
                          api
                            .setRoutinePaused(r.id, !r.paused)
                            .then(loadRoutines, (e) => setError(e.message))
                        }
                      >
                        {r.paused ? 'Resume' : 'Pause'}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">No routines yet.</p>
              )}
            </div>
            <div {...pane('connections')}>
              <Connections />
            </div>
            <div {...pane('privacy')}>
              <YourData />
              <ProblemReport />
            </div>
            <div {...pane('look')}>
              <h2>Look and feel</h2>
              <Swatches />
              <div className="toggles">
                <label>
                  <input
                    type="checkbox"
                    checked={props.theme === 'light'}
                    onChange={(e) => props.setTheme(e.target.checked ? 'light' : 'dark')}
                  />{' '}
                  Light theme
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={props.motion}
                    onChange={(e) => props.setMotion(e.target.checked)}
                  />{' '}
                  Animations
                </label>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

const size = (n: number) =>
  n < 1024 * 1024
    ? `${Math.max(1, Math.round(n / 1024))} KB`
    : `${(n / 1024 / 1024).toFixed(1)} MB`;

// Settings → Your data: see what Kairo holds, export it, or delete it (hold to confirm, after typing DELETE).
function YourData() {
  const [sum, setSum] = useState<DataSummary>();
  const [typed, setTyped] = useState('');
  const [keysToo, setKeysToo] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const load = () => api.dataSummary().then(setSum, (e) => setError(e.message));
  const [access, setAccess] = useState<AccessInfo>();
  useEffect(() => {
    load();
    api.access().then(setAccess, () => {});
  }, []);

  async function exportAll() {
    setError('');
    setNote('');
    try {
      const saved = await api.exportData();
      setNote(saved ? 'Your export is ready.' : 'Export cancelled. Nothing was saved.');
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function wipe() {
    setError('');
    try {
      await api.deleteEverything(keysToo);
      setNote(
        keysToo
          ? 'Everything is deleted, including your API keys.'
          : 'Everything is deleted. Your API keys are still saved.',
      );
      setTyped('');
      setKeysToo(false);
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const rows: [string, string][] = sum
    ? [
        [
          'Chats',
          sum.chatsUnreadable
            ? `${sum.chats} (${sum.chatsUnreadable} could not be read)`
            : String(sum.chats),
        ],
        ['Files', `${sum.files} · ${size(sum.fileBytes)}`],
        ['Profile fields filled', String(sum.profileFields)],
        ['Skills', String(sum.skills)],
        ['Applications tracked', String(sum.applications)],
        ['Reminders and watched pages', String(sum.reminders + sum.watches)],
      ]
    : [];

  return (
    <>
      <h2>Your data</h2>
      <p className="muted">
        Everything Kairo keeps on this device. Export it any time, or delete it for a clean start.
      </p>
      <ul className="apps">
        {rows.map(([label, value]) => (
          <li key={label}>
            <span>{label}</span>
            <span className="muted small">{value}</span>
          </li>
        ))}
      </ul>
      {access?.enabled && (
        <p className="muted small">
          This copy checks in with its owner at {access.host} every 30 minutes, sending only an
          anonymous id ({access.id.slice(0, 8)}), this computer's short name, the system and Kairo's
          version. The owner can limit or turn off this copy. Standing: {access.status}.
        </p>
      )}
      <p>
        <button onClick={exportAll}>Export everything</button>
        {note && (
          <span className="muted small" role="status">
            {' '}
            {note}
          </span>
        )}
      </p>
      <div className="toggles">
        <label>
          <input type="checkbox" checked={keysToo} onChange={(e) => setKeysToo(e.target.checked)} />{' '}
          Also remove my API keys
        </label>
      </div>
      <p>
        <label>
          Type DELETE to confirm{' '}
          <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
        </label>
      </p>
      <div>
        <p className="muted small">Also disconnects Google and GitHub.</p>
        <HoldButton
          label="Hold to delete everything"
          disabled={typed !== 'DELETE'}
          onConfirm={wipe}
        />
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

// WhatsApp as a linked device: scan a QR once; new messages are then sorted into important or not.
function WhatsAppConnection() {
  const [st, setSt] = useState<WhatsAppStatus>();
  const [items, setItems] = useState<WaItem[]>([]);
  const [error, setError] = useState('');
  const load = async () => {
    const s = await api.whatsappStatus();
    setSt(s);
    if (s.state === 'connected') setItems(await api.whatsappInbox());
  };
  useEffect(() => {
    void load().catch((e) => setError(e.message));
    // The QR changes every 20 s or so, and new messages arrive: refresh while this screen is open.
    const t = setInterval(() => void load().catch(() => {}), 3000);
    return () => clearInterval(t);
  }, []);
  const act = (fn: () => Promise<unknown>) => async () => {
    setError('');
    try {
      await fn();
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const [speakWa, setSpeakWa] = useState(() => localStorage.getItem(WA_SPEAK_KEY) !== 'off');
  const important = items.filter((i) => i.important);
  const rest = items.filter((i) => i.important === false).length;
  const unsorted = items.filter((i) => i.important === undefined).length;
  return (
    <div className="connection">
      <h3>WhatsApp</h3>
      {st?.state === 'connected' ? (
        <>
          <p className="conn-status">
            <span className="dot on" role="img" aria-label="Connected" /> Linked
            {st.me ? ` as ${st.me}` : ''}
            <button onClick={act(api.whatsappUnlink)}>Unlink</button>
          </p>
          <p className="muted small">
            {important.length} important · {rest} other{rest === 1 ? '' : 's'}
            {unsorted ? ` · ${unsorted} not sorted (no AI model answered)` : ''} since linking.
            Important ones also show as a notification.
          </p>
          <label className="small">
            <input
              type="checkbox"
              checked={speakWa}
              onChange={(e) => {
                setSpeakWa(e.target.checked);
                localStorage.setItem(WA_SPEAK_KEY, e.target.checked ? 'on' : 'off');
              }}
            />{' '}
            Read important messages aloud when they arrive (not while Kairo is locked)
          </label>
          <p className="muted small">
            To search your earlier chats for dates, unlink and link again. That search happens on
            this computer only.
          </p>
          {important.length > 0 && (
            <ul className="wa-list">
              {important.slice(0, 10).map((i) => (
                <li key={i.id}>
                  <strong>{i.chat}</strong>
                  <span className="wa-why">Important</span>
                  <span className="wa-text">{i.text}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : st?.state === 'qr' && st.qr ? (
        <div className="wa-qr">
          <img src={st.qr} alt="QR code to link WhatsApp" width={220} height={220} />
          <p className="muted small">
            On your phone: WhatsApp → Settings → Linked devices → Link a device, then scan this
            code.
          </p>
          <button onClick={act(api.whatsappUnlink)}>Cancel</button>
        </div>
      ) : st?.state === 'connecting' ? (
        <p className="muted small" role="status">
          {st.message ?? 'Connecting to WhatsApp…'}
        </p>
      ) : (
        <>
          <p className="muted small">
            Kairo links like WhatsApp Web and sorts new messages into important (deadlines, exams,
            payments, things to reply to) and the rest. This uses an unofficial connection that
            WhatsApp does not allow, so your number could be banned. New messages are sorted by your
            own AI provider, with phone numbers removed; code and password messages are never sent.
            On linking, your last 60 days of chats are searched for upcoming dates on this computer
            only. Everything is kept encrypted on this device.
          </p>
          {st?.message && <p className="muted small">{st.message}</p>}
          <button id="key-whatsapp" className="primary" onClick={act(api.whatsappLink)}>
            Link WhatsApp
          </button>
        </>
      )}
      {(error || st?.state === 'failed') && (
        <p className="error small" role="alert">
          {error || st?.message}
        </p>
      )}
    </div>
  );
}

// Settings → Connections: the user's own Google (drafts, calendar, Drive) and GitHub. Secrets go in; only status comes back.
function Connections() {
  const [st, setSt] = useState<IntegrationStatus>();
  const [gid, setGid] = useState('');
  const [gsecret, setGsecret] = useState('');
  const [token, setToken] = useState('');
  const [code, setCode] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const poll = useRef<ReturnType<typeof setInterval>>(undefined);
  const load = () => api.integrationStatus().then(setSt, (e) => setError(e.message));
  useEffect(() => {
    load();
    return () => clearInterval(poll.current);
  }, []);
  const act = (fn: () => Promise<unknown>) => async () => {
    setError('');
    setNote('');
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  // Poll until a browser sign-in finishes (or give up after 5 minutes).
  const waitUntil = (done: (s: IntegrationStatus) => boolean, timeout: string) => {
    clearInterval(poll.current);
    const until = Date.now() + 5 * 60_000;
    poll.current = setInterval(async () => {
      const s = await api.integrationStatus().catch(() => undefined);
      if ((s && done(s)) || Date.now() > until) {
        clearInterval(poll.current);
        if (s) setSt(s);
        setNote(s && done(s) ? '' : timeout);
        setCode('');
        setGsecret('');
      }
    }, 2000);
  };
  const connectGoogle = act(async () => {
    const { url } = st?.oneClick.google
      ? await api.googleConnect()
      : await api.googleConnect(gid, gsecret);
    window.open(url, '_blank', 'noopener');
    setNote('Finish signing in to Google in your browser…');
    waitUntil((s) => s.google.connected, 'Google sign-in timed out. Try Connect again.');
  });
  const connectGithub = act(async () => {
    const d = await api.githubDeviceStart();
    setCode(d.code);
    window.open(d.url, '_blank', 'noopener');
    setNote('Paste this code on the GitHub page that just opened, then press Authorize.');
    waitUntil((s) => s.github.connected, 'GitHub sign-in timed out. Try Connect again.');
  });
  const saveToken = (t: string) =>
    act(async () => (await api.githubConnect(t), setToken(''), await load()))();
  const open = (url: string) => () => window.open(url, '_blank', 'noopener');
  return (
    <>
      <h2>Connections</h2>
      <p className="muted">
        Let Kairo save Gmail drafts (never send), add calendar events, upload its files to Drive and
        push its projects to GitHub. Access stays encrypted on this device.
      </p>
      <div className="connection">
        <h3>Google</h3>
        {st?.google.connected ? (
          <p className="conn-status">
            <span className="dot on" role="img" aria-label="Connected" /> Connected
            {st.google.email ? ` as ${st.google.email}` : ''}
            <button onClick={act(async () => (await api.googleDisconnect(), await load()))}>
              Disconnect
            </button>
          </p>
        ) : st?.oneClick.google ? (
          <button id="key-google" className="primary" onClick={connectGoogle}>
            Connect Google
          </button>
        ) : (
          <form className="setup" onSubmit={(e) => (e.preventDefault(), connectGoogle())}>
            <ol className="setup-steps">
              <li>
                <span>Turn on Gmail, Calendar and Drive</span>
                <button
                  type="button"
                  onClick={open(
                    'https://console.cloud.google.com/flows/enableapi?apiid=gmail.googleapis.com,calendar-json.googleapis.com,drive.googleapis.com',
                  )}
                >
                  Open ↗
                </button>
              </li>
              <li>
                <span>Add your own email as a test user</span>
                <button
                  type="button"
                  onClick={open('https://console.cloud.google.com/auth/audience')}
                >
                  Open ↗
                </button>
              </li>
              <li>
                <span>Create a client, type "Desktop app"</span>
                <button
                  type="button"
                  onClick={open('https://console.cloud.google.com/auth/clients/create')}
                >
                  Open ↗
                </button>
              </li>
            </ol>
            <div className="profile-grid">
              <label>
                <span>Client ID</span>
                <input
                  value={gid}
                  onChange={(e) => setGid(e.target.value)}
                  autoComplete="off"
                  placeholder="….apps.googleusercontent.com"
                />
              </label>
              <label>
                <span>Client secret</span>
                <input
                  type="password"
                  value={gsecret}
                  onChange={(e) => setGsecret(e.target.value)}
                  autoComplete="off"
                />
              </label>
            </div>
            <button id="key-google" type="submit" className="primary" disabled={!gid || !gsecret}>
              Connect Google
            </button>
          </form>
        )}
      </div>
      <div className="connection">
        <h3>GitHub</h3>
        {st?.github.connected ? (
          <p className="conn-status">
            <span className="dot on" role="img" aria-label="Connected" /> Connected as{' '}
            {st.github.login}
            <button onClick={act(async () => (await api.githubDisconnect(), await load()))}>
              Disconnect
            </button>
          </p>
        ) : st?.oneClick.github ? (
          code ? (
            <p className="conn-status">
              Your code: <code className="device-code">{code}</code>
              <button onClick={() => navigator.clipboard.writeText(code)}>Copy</button>
            </p>
          ) : (
            <button className="primary" onClick={connectGithub}>
              Connect GitHub
            </button>
          )
        ) : (
          <div className="token-row">
            <button
              type="button"
              onClick={open('https://github.com/settings/tokens/new?scopes=repo&description=Kairo')}
            >
              Create a token ↗
            </button>
            <label htmlFor="gh-token" className="sr-only">
              Token
            </label>
            <input
              id="gh-token"
              type="password"
              autoComplete="off"
              placeholder="Paste the ghp_… token here"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              onPaste={(e) => {
                const t = e.clipboardData.getData('text').trim();
                if (/^(ghp_|github_pat_)/.test(t)) (e.preventDefault(), setToken(t), saveToken(t));
              }}
            />
            <button type="button" disabled={!token} onClick={() => saveToken(token)}>
              Connect
            </button>
          </div>
        )}
      </div>
      <WhatsAppConnection />
      {note && (
        <p className="muted small" role="status">
          {note}
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

// Settings → Report a problem: builds a redacted report the user reads first. Nothing is sent; they copy it.
function ProblemReport() {
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const build = () =>
    api.problemReport().then(
      (t) => (setText(t), setNote(''), setError('')),
      (e) => setError(e.message),
    );
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => setNote('Copied. Paste it into your message to us.'),
      () => setError('Copy did not work. Select the text and copy it by hand.'),
    );
  return (
    <>
      <h2>Report a problem</h2>
      <p className="muted">
        Builds a report with the app version, recent steps and the last error. Keys, emails, phone
        numbers and file paths are hidden. Nothing is sent.
      </p>
      <button onClick={build}>Build report</button>
      {text && (
        <>
          <label className="muted small">
            Preview
            <textarea className="report-preview" readOnly value={text} />
          </label>
          <button onClick={copy}>Copy report</button>
          {note && <span className="muted small"> {note}</span>}
        </>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
