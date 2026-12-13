import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import type { IntegrationStatus } from '@kairo/core';
import { api } from '../api';
import { greetingFor } from '../greeting';
import { showWelcome, WELCOME_CLOSED_KEY, WELCOME_KEY } from '../onboarding';
import { Welcome } from './Welcome';
import { Orb, type OrbState } from './Orb';
import { SURPRISES } from '../remix';
import { Swatches } from './Swatches';

// 24px stroked icons, drawn here so they follow the theme's text color.
const svg = (d: ReactNode) => (
  <svg
    viewBox="0 0 24 24"
    width="24"
    height="24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {d}
  </svg>
);
const ICON = {
  slides: svg(
    <>
      <rect x="3" y="4" width="18" height="13" rx="2" />
      <path d="M8 21h8M12 17v4M7 13v-2M11 13V8M15 13v-4" />
    </>,
  ),
  form: svg(
    <>
      <rect x="5" y="3" width="14" height="18" rx="2" />
      <path d="M9 3v2h6V3M8.5 11l1.5 1.5 3-3M8.5 16.5h7" />
    </>,
  ),
  code: svg(
    <>
      <path d="m8 8-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14" />
    </>,
  ),
  search: svg(
    <>
      <circle cx="11" cy="11" r="6" />
      <path d="m20 20-4.5-4.5M8.5 11h5" />
    </>,
  ),
  calendar: svg(
    <>
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M3 10h18M8 3v4M16 3v4M8 14h2M14 14h2M8 17h2" />
    </>,
  ),
  branch: svg(
    <>
      <circle cx="6" cy="5" r="2" />
      <circle cx="6" cy="19" r="2" />
      <circle cx="18" cy="8" r="2" />
      <path d="M6 7v10M18 10c0 4-6 3-11.5 7.5" />
    </>,
  ),
};

const TILES = [
  {
    icon: ICON.slides,
    label: 'Make a deck',
    note: 'Animated, in seconds',
    prompt: 'Make a ppt on black holes',
  },
  {
    icon: ICON.branch,
    label: 'Build a game',
    note: 'Playable right away',
    prompt: 'Build a neon space shooter game with power-ups',
  },
  {
    icon: ICON.code,
    label: 'Design a website',
    note: 'Live preview, phone ready',
    prompt: 'Build a website for a rooftop cinema called Skylight',
  },
  {
    icon: ICON.search,
    label: 'Research',
    note: 'Answers with citations',
    prompt: 'What are the newest free AI models for students this month? Cite sources.',
  },
];
const ORBIT = [ICON.slides, ICON.form, ICON.code, ICON.search, ICON.calendar, ICON.branch];
const vars = (v: Record<string, number>) => v as CSSProperties;

// Home screen: the orb with what Kairo can do in orbit, a greeting, task tiles and live connection status.
export function Home({
  state,
  level,
  onSend,
  onSettings,
}: {
  state: OrbState;
  level?: () => number;
  onSend: (text: string) => void;
  onSettings: (focusKey?: string) => void;
}) {
  const [st, setSt] = useState<IntegrationStatus>();
  useEffect(() => void api.integrationStatus().then(setSt, () => {}), []);
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(WELCOME_KEY));
  const [hasKey, setHasKey] = useState(true);
  const [closed, setClosed] = useState(() => sessionStorage.getItem(WELCOME_CLOSED_KEY) === '1');
  const welcome = showWelcome(dismissed, hasKey, closed);
  useEffect(
    () =>
      void api.listKeys().then(
        (ks) => setHasKey(ks.some((k) => k.set)),
        () => {},
      ),
    [],
  );
  const hello = greetingFor(new Date().getHours());
  const words = `${hello}${/[.?!]$/.test(hello) ? '' : '.'} What should we do?`.split(' '); // "Up late?" keeps its own mark
  const links = st && [
    { name: 'Google', on: st.google.connected, who: st.google.email },
    { name: 'GitHub', on: st.github.connected, who: st.github.login },
  ];

  return (
    <section className="home">
      <div className="stage" aria-hidden="true">
        <svg className="rings" viewBox="0 0 300 300">
          <circle cx="150" cy="150" r="138" />
          <circle cx="150" cy="150" r="104" />
        </svg>
        <div className="orbit">
          {ORBIT.map((icon, i) => (
            <span key={i} className="moon" style={vars({ '--i': i, '--n': ORBIT.length })}>
              <span className="moon-face">{icon}</span>
            </span>
          ))}
        </div>
        <div className="stage-orb">
          <Orb size={150} state={state} level={level} />
        </div>
      </div>

      <h1 className="greeting">
        {words.map((w, i) => (
          <span key={i} className="word" style={vars({ '--i': i })}>
            {w}{' '}
          </span>
        ))}
      </h1>

      <div className="tiles">
        {TILES.map((t, i) => (
          <button
            key={t.label}
            className="tile"
            style={vars({ '--i': i })}
            onClick={() => onSend(t.prompt)}
          >
            <span className="tile-icon">{t.icon}</span>
            <span className="tile-label">{t.label}</span>
            <span className="tile-note">{t.note}</span>
          </button>
        ))}
      </div>

      <div className="home-row">
      <button type="button" className="surprise" onClick={() => onSend(SURPRISES[Math.floor(Math.random() * SURPRISES.length)])}>
        ✨ Surprise me
      </button>

      <Swatches />
      </div>

      {links && (
        <ul className="links" aria-label="Connections">
          {links.map((l) => (
            <li key={l.name}>
              <button className="link-pill" onClick={() => onSettings()}>
                <span className={`dot ${l.on ? 'on' : ''}`} aria-hidden="true" />
                {l.name}: {l.on ? (l.who ?? 'connected') : 'not connected'}
              </button>
            </li>
          ))}
        </ul>
      )}

      {welcome && (
        <Welcome
          onSettings={onSettings}
          onDismiss={() => {
            localStorage.setItem(WELCOME_KEY, 'done');
            sessionStorage.setItem(WELCOME_CLOSED_KEY, '1');
            setDismissed('done');
            setClosed(true);
          }}
        />
      )}
    </section>
  );
}
