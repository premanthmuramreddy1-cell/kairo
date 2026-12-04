import { randomUUID } from 'node:crypto';
import type { FileCard } from '../events.js';
import type { Tool } from './types.js';
import { isText, need, safeName, saveNew, textList } from './util.js';

const MAX_ITEMS = 200;

interface NoteIn {
  heading: string;
  points: string[];
}
interface CardIn {
  front: string;
  back: string;
}
interface QuestionIn {
  q: string;
  options: string[];
  answer: number;
  why: string;
}

const list = (v: unknown, label: string) => {
  if (v === undefined) return [];
  need(Array.isArray(v) && v.length <= MAX_ITEMS, `${label} must be a list of up to ${MAX_ITEMS}.`);
  return v as any[];
};

function checkNotes(v: unknown): NoteIn[] {
  return list(v, 'notes').map((s, i) => {
    need(s && isText(s.heading), `Note section ${i + 1} needs a heading.`);
    need(
      Array.isArray(s.points) &&
        s.points.length > 0 &&
        textList(s.points).length === s.points.length,
      `Note section ${i + 1} needs points, and none may be empty.`,
    );
    return { heading: s.heading.trim(), points: textList(s.points) };
  });
}

function checkCards(v: unknown): CardIn[] {
  return list(v, 'flashcards').map((c, i) => {
    need(c && isText(c.front) && isText(c.back), `Flashcard ${i + 1} needs front and back text.`);
    return { front: c.front.trim(), back: c.back.trim() };
  });
}

function checkQuestions(v: unknown): QuestionIn[] {
  return list(v, 'questions').map((c, i) => {
    const n = i + 1;
    need(c && isText(c.q), `Question ${n} needs q (the question text).`);
    need(
      Array.isArray(c.options) && c.options.length === 4 && c.options.every(isText),
      `Question ${n} needs exactly 4 non-empty options.`,
    );
    const options = c.options.map((o: string) => o.trim());
    need(
      new Set(options.map((o: string) => o.toLowerCase())).size === 4,
      `Question ${n} has duplicate options.`,
    );
    need(
      Number.isInteger(c.answer) && c.answer >= 0 && c.answer <= 3,
      `Question ${n} answer must be the index (0-3) of the one correct option.`,
    );
    need(isText(c.why), `Question ${n} needs a short why, shown after a wrong answer.`);
    return { q: c.q.trim(), options, answer: c.answer, why: c.why.trim() };
  });
}

// Model text goes into the page as text only. https:// is written with an entity colon so the file never holds a web link.
const esc = (s: string) =>
  s
    .replace(
      /[&<>"']/g,
      (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!,
    )
    .replace(/(https?):\/\//gi, '$1&#58;//');

const STYLE = `
:root { color-scheme: light dark; --bg: #fdfcf8; --fg: #1d1d1f; --muted: #5f5f66; --line: #d9d6cc; --accent: #2b5ce6; --good: #17784a; --bad: #b42318; }
@media (prefers-color-scheme: dark) { :root { --bg: #17171a; --fg: #f1f1f3; --muted: #a6a6ad; --line: #3a3a42; --accent: #7c9cff; --good: #5fd39a; --bad: #ff8a80; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 16px/1.6 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width: 760px; margin: 0 auto; padding: 32px 20px 64px; }
h1 { font-size: 28px; margin: 0 0 4px; }
h2 { font-size: 20px; margin: 28px 0 8px; }
.muted { color: var(--muted); margin: 0 0 16px; }
.tabs { display: flex; gap: 8px; border-bottom: 1px solid var(--line); margin: 20px 0; }
.tabs button, .btn, .flip, .grade button, .check, .reset { font: inherit; color: var(--fg); background: transparent; border: 1px solid var(--line); border-radius: 8px; padding: 8px 14px; cursor: pointer; }
.tabs button { border-radius: 8px 8px 0 0; border-bottom: none; }
.tabs button[aria-selected="true"] { border-color: var(--accent); color: var(--accent); font-weight: 600; }
button:focus-visible, input:focus-visible, label:focus-within { outline: 3px solid var(--accent); outline-offset: 2px; }
[hidden] { display: none !important; }
ul { padding-left: 22px; }
.card { border: 1px solid var(--line); border-radius: 12px; padding: 14px 16px; margin: 0 0 12px; }
.card .flip { display: block; width: 100%; text-align: left; border: none; padding: 0; }
.label { display: block; font-size: 12px; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); }
.face.back { display: none; margin-top: 10px; }
.flipped .face.back { display: block; }
.flipped .face.front { display: none; }
.grade { display: flex; gap: 8px; align-items: center; margin-top: 10px; flex-wrap: wrap; }
.status { font-size: 14px; color: var(--muted); margin-left: auto; }
.q { border: 1px solid var(--line); border-radius: 12px; padding: 14px 16px; margin: 0 0 14px; }
.q legend { font-weight: 600; padding: 0 6px; }
.q label { display: block; padding: 6px 4px; border-radius: 6px; }
.q label.right { color: var(--good); font-weight: 600; }
.q label.wrong { color: var(--bad); }
.feedback { font-weight: 600; min-height: 1.6em; margin: 8px 0 0; }
.feedback.ok { color: var(--good); }
.feedback.bad { color: var(--bad); }
.why { margin: 6px 0 0; color: var(--muted); }
.bar { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; margin-bottom: 12px; }
@media (prefers-reduced-motion: reduce) { * { transition: none !important; animation: none !important; } }
@media print {
  body { background: #fff; color: #000; }
  .tabs, .grade, .check, .reset, .bar button { display: none !important; }
  [role="tabpanel"] { display: block !important; }
  .face.back { display: block !important; }
  .face.front { display: block !important; }
  .card, .q { break-inside: avoid; }
  .q label.wrong, .q label.right { color: #000; }
  .q input { display: none; }
  .why { display: block !important; }
}
`;

const SCRIPT = `
(function () {
  var KEY = "kairo-study:" + document.body.dataset.slug;
  var DAY = 86400000;
  var STEPS = [1, 3, 7, 14, 30];
  var state = {};
  try { state = JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { state = {}; }
  function save() { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {} }

  // Tabs: arrow keys move between them, as the ARIA tab pattern asks.
  var tabs = Array.prototype.slice.call(document.querySelectorAll('[role="tab"]'));
  function show(tab) {
    tabs.forEach(function (b) {
      var on = b === tab;
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
      document.getElementById(b.getAttribute('aria-controls')).hidden = !on;
    });
    tab.focus();
  }
  tabs.forEach(function (b, i) {
    b.addEventListener('click', function () { show(b); });
    b.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      show(tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length]);
    });
  });

  // Flashcards: Know moves a card one step further out (1, 3, 7, 14, 30 days); Again brings it back today.
  var dueEl = document.getElementById('due');
  function refreshDue() {
    var now = Date.now();
    var cards = document.querySelectorAll('.card');
    var due = 0;
    cards.forEach(function (c) {
      var s = state[c.dataset.i];
      var isDue = !s || s.due <= now;
      if (isDue) due++;
      c.querySelector('.status').textContent = !s ? 'New'
        : s.due <= now ? 'Due now'
        : 'Next review in ' + Math.max(1, Math.ceil((s.due - now) / DAY)) + ' day' + (Math.ceil((s.due - now) / DAY) === 1 ? '' : 's');
    });
    if (dueEl) dueEl.textContent = due + ' of ' + cards.length + ' due now';
  }
  document.querySelectorAll('.card').forEach(function (c) {
    var flip = c.querySelector('.flip');
    flip.addEventListener('click', function () {
      var on = !c.classList.contains('flipped');
      c.classList.toggle('flipped', on);
    });
    c.querySelectorAll('.grade button').forEach(function (g) {
      g.addEventListener('click', function () {
        var s = state[c.dataset.i] || { step: -1, due: 0 };
        if (g.dataset.grade === 'know') {
          s.step = Math.min(s.step + 1, STEPS.length - 1);
          s.due = Date.now() + STEPS[s.step] * DAY;
        } else {
          s.step = -1;
          s.due = Date.now();
        }
        state[c.dataset.i] = s;
        save();
        refreshDue();
      });
    });
  });
  refreshDue();

  // Quiz: one check per question, the why only after a wrong answer, a running score.
  var score = document.getElementById('score');
  var correct = 0, checked = 0;
  document.querySelectorAll('.q').forEach(function (form) {
    form.querySelector('.check').addEventListener('click', function () {
      if (form.dataset.done) return;
      var fb = form.querySelector('.feedback');
      var sel = form.querySelector('input:checked');
      if (!sel) { fb.textContent = 'Pick an answer first.'; fb.className = 'feedback'; return; }
      form.dataset.done = '1';
      checked++;
      var ok = Number(sel.value) === Number(form.dataset.answer);
      if (ok) correct++;
      fb.textContent = ok ? 'Correct.' : 'Not quite.';
      fb.className = 'feedback ' + (ok ? 'ok' : 'bad');
      if (!ok) form.querySelector('.why').hidden = false;
      form.querySelectorAll('label').forEach(function (l) {
        var v = Number(l.querySelector('input').value);
        if (v === Number(form.dataset.answer)) l.classList.add('right');
        else if (l.querySelector('input').checked) l.classList.add('wrong');
      });
      form.querySelectorAll('input').forEach(function (i) { i.disabled = true; });
      if (score) score.textContent = 'Score: ' + correct + ' of ' + checked + ' checked';
    });
  });
  var reset = document.getElementById('reset');
  if (reset) reset.addEventListener('click', function () {
    document.querySelectorAll('.q').forEach(function (form) {
      delete form.dataset.done;
      form.querySelectorAll('input').forEach(function (i) { i.checked = false; i.disabled = false; });
      form.querySelectorAll('label').forEach(function (l) { l.classList.remove('right', 'wrong'); });
      form.querySelector('.feedback').textContent = '';
      form.querySelector('.why').hidden = true;
    });
    correct = 0; checked = 0;
    if (score) score.textContent = 'Score: 0 of 0 checked';
  });
})();
`;

export function buildStudyHtml(
  title: string,
  slug: string,
  notes: NoteIn[],
  cards: CardIn[],
  questions: QuestionIn[],
) {
  const t = esc(title);
  const tab = (id: string, label: string, on: boolean) =>
    `<button role="tab" id="tab-${id}" aria-controls="panel-${id}" aria-selected="${on}" tabindex="${on ? 0 : -1}">${label}</button>`;
  const notesHtml = notes
    .map(
      (s) =>
        `<h2>${esc(s.heading)}</h2>\n<ul>${s.points.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>`,
    )
    .join('\n');
  const cardsHtml = cards
    .map(
      (c, i) => `<article class="card" data-i="${i}">
<button class="flip" type="button">
<span class="face front"><span class="label">Front</span>${esc(c.front)}</span>
<span class="face back"><span class="label">Back</span>${esc(c.back)}</span>
</button>
<div class="grade"><button type="button" data-grade="again">Again</button><button type="button" data-grade="know">Know it</button><span class="status"></span></div>
</article>`,
    )
    .join('\n');
  const quizHtml = questions
    .map(
      (q, i) => `<form class="q" data-answer="${q.answer}">
<fieldset><legend>${i + 1}. ${esc(q.q)}</legend>
${q.options
  .map((o, j) => `<label><input type="radio" name="q${i}" value="${j}"> ${esc(o)}</label>`)
  .join('\n')}
</fieldset>
<button type="button" class="check">Check answer</button>
<p class="feedback" aria-live="polite"></p>
<p class="why" hidden>${esc(q.why)}</p>
</form>`,
    )
    .join('\n');
  const hasCards = cards.length > 0;
  const hasQuiz = questions.length > 0;
  const hasNotes = notes.length > 0;
  const first = hasNotes ? 'notes' : hasCards ? 'cards' : 'quiz';
  const panel = (id: string, body: string, on: boolean) =>
    `<section role="tabpanel" id="panel-${id}" aria-labelledby="tab-${id}"${on ? '' : ' hidden'}>\n${body}\n</section>`;
  const tabs = [
    hasNotes && tab('notes', 'Notes', first === 'notes'),
    hasCards && tab('cards', 'Flashcards', first === 'cards'),
    hasQuiz && tab('quiz', 'Quiz', first === 'quiz'),
  ]
    .filter(Boolean)
    .join('\n');
  const panels = [
    hasNotes && panel('notes', notesHtml, first === 'notes'),
    hasCards &&
      panel(
        'cards',
        `<div class="bar"><span id="due"></span></div>\n${cardsHtml}`,
        first === 'cards',
      ),
    hasQuiz &&
      panel(
        'quiz',
        `<div class="bar"><span id="score">Score: 0 of 0 checked</span><button type="button" id="reset" class="reset">Start again</button></div>\n${quizHtml}`,
        first === 'quiz',
      ),
  ]
    .filter(Boolean)
    .join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${t} · study pack</title>
<style>${STYLE}</style>
</head>
<body data-slug="${esc(slug)}">
<main>
<h1>${t}</h1>
<p class="muted">Study pack · works offline · progress is saved in this browser</p>
<nav class="tabs" role="tablist" aria-label="Study pack sections">
${tabs}
</nav>
${panels}
</main>
<script>${SCRIPT}</script>
</body>
</html>
`;
}

export const studyPackTool: Tool = {
  name: 'study_pack',
  description:
    'Make one offline study HTML file for a topic: Notes (sections of points), Flashcards (flip, Know/Again with spaced review), and a Quiz (4-option questions with a why shown after a wrong answer). You write all the content from the source material; each question has exactly one correct option, given as its index 0-3.',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'Topic name, e.g. "DBMS unit 2: normalisation".' },
      notes: {
        type: 'array',
        description: 'Optional. Sections of short, plain points.',
        items: {
          type: 'object',
          properties: {
            heading: { type: 'string' },
            points: { type: 'array', items: { type: 'string' } },
          },
          required: ['heading', 'points'],
        },
      },
      flashcards: {
        type: 'array',
        description: 'Optional. One idea per card.',
        items: {
          type: 'object',
          properties: { front: { type: 'string' }, back: { type: 'string' } },
          required: ['front', 'back'],
        },
      },
      questions: {
        type: 'array',
        description: 'Optional. Multiple-choice questions.',
        items: {
          type: 'object',
          properties: {
            q: { type: 'string' },
            options: { type: 'array', items: { type: 'string' }, minItems: 4, maxItems: 4 },
            answer: {
              type: 'integer',
              minimum: 0,
              maximum: 3,
              description: 'Index of the one correct option.',
            },
            why: {
              type: 'string',
              description: 'One or two sentences shown after a wrong answer.',
            },
          },
          required: ['q', 'options', 'answer', 'why'],
        },
      },
    },
    required: ['title'],
  },
  label: (a) => `Making study pack “${a.title ?? 'topic'}”`,
  async run(args, ctx) {
    need(isText(args.title), 'title is required');
    const notes = checkNotes(args.notes);
    const cards = checkCards(args.flashcards);
    const questions = checkQuestions(args.questions);
    need(
      notes.length + cards.length + questions.length > 0,
      'Give at least one of notes, flashcards or questions.',
    );
    const slug = safeName(args.title).toLowerCase().replace(/ +/g, '-');
    // A random id keeps progress separate for two packs with the same title ("study-cells (2).html").
    const key = `${slug}-${randomUUID().slice(0, 8)}`;
    const html = buildStudyHtml(args.title.trim(), key, notes, cards, questions);
    const saved = saveNew(
      ctx.outDir,
      `study-${slug}`,
      'html',
      Buffer.from(html, 'utf8'),
      ctx.versions,
    );
    const summary = [
      notes.length && `${notes.length} note sections`,
      cards.length && `${cards.length} flashcards`,
      questions.length && `${questions.length} questions`,
    ]
      .filter(Boolean)
      .join(', ');
    const file: FileCard = { ...saved, kind: 'html', summary };
    return {
      content: `Saved ${saved.name} (${summary}). It works offline in any browser; flashcard progress is kept there too.`,
      file,
    };
  },
};
