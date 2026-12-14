// New games, websites and small apps. The design and the engine are Kairo's own; the model writes only what
// is particular to this one, in a single plain reply, and the result is run before the user sees it.
import type { Emit, LiveItem } from '../events.js';
import type { ChatMessage, Router } from '../router.js';
import type { ToolContext, ToolResult } from '../tools/types.js';
import { writeProjectTool } from '../tools/code.js';
import { checkWeb } from '../tools/webcheck.js';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { saveRecipe, type Recipe, wantsMore } from '../revise.js';
import { findImage } from '../tools/web.js';
import { parseJson } from '../studio.js';
import { GAME_API, GAME_KIT } from './gamekit.js';
import { siteFiles, type Pic, type Site } from './sitekit.js';
import { AUTH_KIT } from './authkit.js';

export type WebKind = 'game' | 'site' | 'app';
const GAME = /\b(game|snake|tetris|pong|platformer|runner|shooter|breakout|flappy|2048|chess|racing|arcade|maze|mario|pac[- ]?man|sonic|zelda)\b/i;
const SITE = /\b(web ?site|landing page|portfolio|web ?page|home ?page|site)\b/i;
const APP = /\b(log ?in|sign ?(in|up)) (page|screen|system|form)|\b(app|tool|calculator|dashboard|tracker|to[- ]?do|timer|converter|planner|widget|quiz|editor)\b/i;
const NOT_WEB = /\b(python|java(?!script)|c\+\+|rust|golang|cli|command[- ]line|terminal|server|api|bot|extension|android|ios|react|next\.?js|flutter)\b/i;
const FRANCHISE = /\b(mario|sonic|zelda|pok[eé]mon|pac[- ]?man|flappy bird|tetris|angry birds|minecraft|fortnite|subway surfers)\b/i;

// Asked for accounts: the static website builder cannot sign anyone in, so it is built as an app with
// the shipped log-in.
export const NEEDS_LOGIN = /\b(log[ -]?[io]n|sign[ -]?(in|up)|authentication|user accounts?|register(ation)?|password)\b/i;
const LOGIN_RULES = `

Sign-up and log-in are already built and tested in auth.js, which loads before your script. Do NOT write any login or sign-up form, password field or account code. When the page loads call Kairo.auth({ title: '<app name>', onIn(user) { /* user is {name, email}: show the app and load that person's data, saved under a key containing user.email */ }, onOut() { /* clear it */ } }) once. A log-out button calls Kairo.logout(). If they asked for a website, the signed-in page is that website, with every section they asked for.`;

export function webKind(request: string): WebKind | undefined {
  if (request.includes('<untrusted_content') || NOT_WEB.test(request)) return;
  if (GAME.test(request)) return 'game';
  if (SITE.test(request)) return 'site';
  if (APP.test(request)) return 'app';
}

// The code inside a fenced block, only when the block was closed: a cut-off file is never used.
export function fenced(reply: string, lang: string): string | undefined {
  return reply.match(new RegExp('```(?:' + lang + ')[^\\n]*\\n([\\s\\S]*?)\\n```', 'i'))?.[1];
}

// A whole program in one reply: a quick model manages in under half this. A slow one is left for the next.
const WRITER_MS = 40_000;
const BETTER_MS = 25_000; // the optional second version
const BUILD_MS = 100_000; // no new attempt after this, so the task's own limit is never reached

async function write(
  router: Router,
  system: string,
  user: string,
  opts: { lane: number; signal?: AbortSignal; json?: boolean; onText?: (t: string) => void; best?: boolean; ms?: number; tier?: 'smart' },
): Promise<string> {
  // `best`: they were not satisfied, so the strongest model thinks harder and gets longer.
  const limit = AbortSignal.timeout(opts.ms ?? WRITER_MS);
  const messages: ChatMessage[] = [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
  try {
    const reply = await router.chat({
      messages,
      // Every other try goes to the quick models: their own limits, and much faster at long replies.
      // Repairs and second versions ask for 'smart': a quick model must not rewrite a better one's work.
      tier: opts.tier ?? (opts.lane % 2 ? 'fast' : 'smart'),
      lane: opts.lane,
      effort: opts.json ? 'low' : 'medium',
      maxTokens: opts.json ? (opts.best ? 4_500 : 3_200) : 9_000,
      // Asking for less room lets the fastest provider take it; a longer reply is still allowed.
      minReply: opts.json ? 2_500 : 3_500,
      json: opts.json,
      signal: opts.signal ? AbortSignal.any([opts.signal, limit]) : limit,
      onText: opts.onText ?? (() => {}),
    });
    return reply.truncated ? '' : (reply.message.content ?? '');
  } catch (e) {
    if (opts.signal?.aborted) throw e;
    return '';
  }
}

const GAME_SYSTEM = `You are a brilliant game developer. Write a complete, polished, genuinely fun browser game on the Kairo engine. Never a plain copy of its genre: give it one signature mechanic of its own (such as gravity flip, time slow, a grappling hook or a clone), three or more kinds of enemy or obstacle behaviour, levels that change, and a boss at level 3.
${GAME_API}
Requirements: draw() starts with Kit.backdrop(ctx, g.time, scrollX, [top, middle, bottom]); jump on g.pressed('jump'); moving enemies that patrol or chase, not only still hazards; keep the first five seconds safe; smooth movement with acceleration, forgiving collisions, difficulty that rises by level, at least three kinds of things (player, hazards, rewards), a win or endless goal, sound and particle feedback on every event, screen shake on damage, and rich art drawn with gradients, glow and shapes (eyes, outlines, shadows, animation from g.time). Nothing may spawn on the player. The player must be able to finish the first level.
Never copy an existing game's characters, names, levels or art: invent your own.
Reply with exactly: one line "NAME: <game name>", then one \`\`\`js code block holding the whole game.js. No other text. Keep it under 260 lines.`;

const APP_SYSTEM = `You are a senior front-end developer. Build a complete, beautiful, working single-page app with plain HTML, CSS and JavaScript.
Requirements: a modern dark design with CSS variables, gradients, rounded cards, smooth transitions and hover and focus states; works on a phone; empty states; keyboard support; data kept in localStorage; every button does something.
Reply with exactly: one line "NAME: <app name>", then three code blocks: \`\`\`html (only what goes inside <body>, no script tags), \`\`\`css, \`\`\`js. Use only ids that exist in your html. No external files or libraries.`;

const SITE_SYSTEM = `You are a world-class web designer and copywriter. Write the content of a stunning one-page website. The page has no accounts, so never promise signing up or logging in.
JSON only: {"brand","theme" (the one that best fits the mood of the business or subject): one of midnight|ocean|forest|sunset|royal|candy|paper|mono|coffee|light|aurora|sakura|neon|noir|lavender|emerald|sandstone|arctic,
"hero":{"kicker","headline" (3-8 words),"sub" (1-2 sentences),"cta","image":{"query":"2-4 words naming a striking photo"}},
"features":{"title","items":[6 of {"icon": one emoji,"title","text" (18-30 words)}]},
"showcase":[2 or 3 of {"title","text" (35-55 words),"points":[3 short],"image":{"query"}}],
"steps":{"title","items":[3 or 4 of {"title","text"}]},
"faq":[4 of {"q","a"}],
"closing":{"title","text","button","contact"}}
Write specific, vivid copy for this exact subject. Never invent statistics, prices, awards, reviews, testimonials, addresses or phone numbers; leave contact empty unless the user gave it. Do not promise facts about the business that the user did not give (opening hours, accessibility, bookings, delivery, staff, events): where the FAQ would need one, the answer says to get in touch and ask.`;

interface Built {
  result: ToolResult;
  note: string;
}

async function ideas(router: Router, kind: WebKind, request: string, signal?: AbortSignal): Promise<string[]> {
  const role = kind === 'game' ? 'an award-winning game designer' : kind === 'site' ? 'a world-class web designer and copywriter' : 'a product designer known for delightful apps';
  const limit = AbortSignal.timeout(15_000);
  try {
    const reply = await router.chat({
      messages: [
        { role: 'system', content: `You are ${role}. Say what would make this ${kind} excellent: concrete, buildable features, details and content, most important first${kind === 'site' ? '' : ', including what keeps it fast and smooth'}. Reply with JSON only: {"ideas":[8 short lines]}` },
        { role: 'user', content: request },
      ],
      tier: 'fast',
      lane: 2,
      effort: 'low',
      maxTokens: 2_000, // thinking models spend most of a small allowance before the first idea
      json: true,
      signal: signal ? AbortSignal.any([signal, limit]) : limit,
    });
    const list = parseJson(reply.message.content ?? '')?.ideas;
    return Array.isArray(list) ? list.filter((x: unknown): x is string => typeof x === 'string').slice(0, 8) : [];
  } catch {
    return []; // the build never waits on or fails with the advice
  }
}

export async function buildWeb(opts: {
  kind: WebKind;
  request: string;
  router: Router;
  ctx: ToolContext;
  emit: Emit;
  signal?: AbortSignal;
}): Promise<Built | undefined> {
  const { request, router, ctx, emit, signal } = opts;
  const login = opts.kind !== 'game' && NEEDS_LOGIN.test(request);
  const kind: WebKind = login ? 'app' : opts.kind;
  const appSystem = login ? APP_SYSTEM + LOGIN_RULES : APP_SYSTEM;
  const steps: LiveItem[] = [
    { title: kind === 'site' ? 'Writing the words' : 'Writing the code', lines: [], done: false },
    { title: kind === 'site' ? 'Finding pictures and designing' : 'Building the project', lines: [], done: false },
    { title: 'Running it to check for errors', lines: [], done: false },
  ];
  let code = '';
  let sent = 0;
  const show = (force = true) => {
    if (!force && Date.now() - sent < 150) return;
    sent = Date.now();
    emit({ type: 'live', title: kind === 'game' ? 'Building your game' : kind === 'site' ? 'Designing your site' : 'Building your app', items: steps.map((s) => ({ ...s })), code });
  };
  const done = (i: number, line: string) => ((steps[i] = { ...steps[i], done: true, lines: [line] }), show());
  show();
  const stream = (text: string) => ((code = text.slice(-900)), show(false));
  // A second mind works while the first one builds: what would make this one excellent?
  const card = steps.push({ title: 'Thinking how to make it better', lines: [], done: false }) - 1;
  const thinking = ideas(router, kind, request, signal).then((list) => {
    steps[card] = { ...steps[card], done: true, lines: list.slice(0, 4) };
    show();
    return list;
  });
  const advice = (list: string[]) => (list.length ? `\nIdeas from a second designer; do every one that fits:\n- ${list.join('\n- ')}` : '');

  const began = Date.now();
  const late = () => Date.now() - began > BUILD_MS;
  let name = '';
  let files: { path: string; content: string }[] | undefined;
  let source = ''; // what a repair would rewrite
  const assemble = (reply: string): boolean => {
    name = reply.match(/NAME:\s*(.+)/)?.[1]?.replace(/[*`"]/g, '').trim().slice(0, 50) || (kind === 'game' ? 'Game' : 'App');
    const js = fenced(reply, 'js|javascript');
    if (!js) return false;
    source = reply;
    if (kind === 'game') {
      if (!/Kit\.game\s*\(/.test(js)) return false;
      files = [
        { path: 'index.html', content: `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${name.replace(/[<>&]/g, '')}</title></head>\n<body>\n<script src="kit.js"></script>\n<script src="game.js"></script>\n</body></html>\n` },
        { path: 'kit.js', content: GAME_KIT },
        { path: 'game.js', content: js },
      ];
      return true;
    }
    const body = fenced(reply, 'html');
    if (!body) return false;
    files = [
      { path: 'index.html', content: `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${name.replace(/[<>&]/g, '')}</title><link rel="stylesheet" href="style.css"></head>\n<body>\n${body.replace(/<\/?(html|head|body)[^>]*>|<script[\s\S]*?<\/script>/gi, '')}\n${login ? '<script src="auth.js"></script>\n' : ''}<script src="app.js"></script>\n</body></html>\n` },
      { path: 'style.css', content: fenced(reply, 'css') ?? '' },
      { path: 'app.js', content: js },
      ...(login ? [{ path: 'auth.js', content: AUTH_KIT }] : []),
    ];
    return true;
  };

  let site: Site | undefined;
  if (kind === 'site') {
    for (let lane = 0; lane < 3 && !site && !late(); lane++) {
      const got = parseJson(await write(router, SITE_SYSTEM, request, { lane, signal, json: true, onText: stream })) as Site | undefined;
      if (got?.hero?.headline && got.hero.sub && got.brand) site = got;
    }
    if (!site) return;
    done(0, `${site.brand}: ${site.hero.headline}`);
    const pics: Pic[] = [site.hero.image, ...(Array.isArray(site.showcase) ? site.showcase.map((s) => s?.image) : [])].filter((p): p is Pic => Boolean(p?.query));
    const taken = new Set<string>();
    await Promise.all(pics.map(async (p) => Object.assign(p, await findImage(ctx, p.query!, taken))));
    name = site.brand;
    files = siteFiles(site);
  } else {
    const system = kind === 'game' ? GAME_SYSTEM : appSystem;
    const user = FRANCHISE.test(request) ? `${request}\n(Make an original game in that style, with your own hero, names and look.)` : request;
    let ok = false;
    for (let lane = 0; lane < 3 && !ok && !late(); lane++) ok = assemble(await write(router, system, user, { lane, signal, onText: stream }));
    if (!ok) return;
    done(0, `${(files!.find((f) => f.path === (kind === 'game' ? 'game.js' : 'app.js')) ?? files!.at(-1)!).content.split('\n').length} lines written`);
  }

  // One folder per build: a repair or a better version is written over the first, not beside it. More
  // than three files (a login adds one) needs the short spec the project writer asks for.
  let saved: ToolResult | undefined;
  const save = async (): Promise<ToolResult> => {
    if (!saved?.file) return (saved = await writeProjectTool.run({ name, files: files!, ...(files!.length > 3 ? { spec: `Built for: ${request}` } : {}) }, ctx));
    const dir = saved.file.path;
    for (const f of files!) {
      ctx.versions?.before(join(dir, f.path));
      writeFileSync(join(dir, f.path), f.content);
    }
    const faults = checkWeb(files!);
    return (saved = { ...saved, needsFix: faults.length > 0, content: faults.length ? `The automatic check found problems, fix them with edit_code now:\n- ${faults.join('\n- ')}` : 'updated' });
  };
  let result = await save();
  done(1, `${files!.length} files`);

  // Run it: a page that throws is repaired once, with the error in hand, before anyone sees it.
  const check = async (): Promise<string[]> => {
    const path = result.file?.path;
    const run = path && ctx.testPage ? await ctx.testPage(`${path}/index.html`).catch(() => []) : [];
    const parse = result.needsFix ? [result.content.split('The automatic check found problems')[1]?.slice(0, 600) ?? 'syntax error'] : [];
    return [...parse, ...run].slice(0, 5);
  };
  let problems = await check();
  if (problems.length && kind !== 'site') {
    steps[2] = { ...steps[2], lines: [`Fixing: ${problems[0].slice(0, 90)}`] };
    show();
    const kept = files!;
    const fixed = assemble(
      await write(
        router,
        kind === 'game' ? GAME_SYSTEM : appSystem,
        `${request}\n\nYour previous reply:\n${source}\n\nRunning it gave these errors:\n${problems.join('\n')}\nReply again in the same format with the whole corrected code.`,
        { lane: 1, tier: 'smart', signal, onText: stream },
      ),
    );
    if (fixed) {
      result = await save();
      const after = await check();
      if (after.length > problems.length) {
        files = kept;
        result = await save();
      } else problems = after;
    }
  }
  // A second pass turns "it works" into "it is good"; kept only if it still runs and lost nothing.
  const extra = await thinking;
  if (!problems.length && site && extra.length) {
    const polish = steps.push({ title: 'Adding the best ideas', lines: [], done: false }) - 1;
    show();
    const got = parseJson(await write(router, SITE_SYSTEM, `${request}\n\nCurrent content:\n${JSON.stringify(site)}\nReturn the same JSON shape, richer and more specific, keeping each picture's "url" and "credit".${advice(extra)}`, { lane: 1, tier: 'smart', signal, json: true, onText: stream })) as Site | undefined;
    // Kept only if it is whole and nothing was lost.
    if (got?.hero?.headline && got.hero.sub && got.brand && JSON.stringify(got).length >= JSON.stringify(site).length * 0.9) {
      const was = site;
      got.hero.image ??= site.hero.image;
      if (Array.isArray(got.showcase)) await Promise.all(got.showcase.map((s) => (s?.image?.query && !s.image.url ? findImage(ctx, s.image.query).then((i) => Object.assign(s.image!, i)) : undefined)));
      site = got;
      files = siteFiles(site);
      result = await save();
      if ((await check()).length) {
        site = was;
        files = siteFiles(was);
        result = await save();
      }
    }
    steps[polish] = { ...steps[polish], done: true, lines: ['Done'] };
  }
  if (!problems.length && kind !== 'site' && Date.now() - began < WRITER_MS) {
    const polish = steps.push({ title: 'Polishing it', lines: [], done: false }) - 1;
    show();
    const firstFiles = files!;
    const firstSize = firstFiles.at(-1)!.content.length;
    const better = assemble(
      await write(router, kind === 'game' ? GAME_SYSTEM : appSystem, `${request}\n\nHere is a working first version:\n${source}\n\nNow make it exceptional: ${kind === 'game' ? 'more variety (new enemy or obstacle types, a power-up, levels that change), better art and animation, combo or bonus scoring, a clear goal' : 'the features a great app of this kind has, richer visuals and motion, helpful empty states, keyboard shortcuts'}. Keep everything that works. Keep it smooth at 60 frames a second. Reply in the same format with the whole code.${advice(extra)}`, { lane: 1, tier: 'smart', signal, onText: stream, ms: BETTER_MS }),
    );
    if (better && (files!.find((f) => f.path === (kind === 'game' ? 'game.js' : 'app.js')) ?? files!.at(-1)!).content.length >= firstSize * 0.8) {
      result = await save();
      const after = await check();
      if (after.length) {
        files = firstFiles;
        result = await save();
      }
    } else files = firstFiles;
    steps[polish] = { ...steps[polish], done: true, lines: ['Done'] };
  }
  code = '';
  done(2, problems.length ? `Still has a problem: ${problems[0].slice(0, 80)}` : 'No errors');
  const dir = result.file?.path;
  if (dir) saveRecipe(ctx.outDir, site ? { kind: 'site', name, dir, site: site as unknown as Record<string, unknown> } : { kind: kind as 'game' | 'app', name, dir });
  const made =
    kind === 'game' && FRANCHISE.test(request)
      ? 'It is an original game in that style, with its own hero and name, not a copy.\n\n'
      : '';
  const how =
    kind === 'game'
      ? 'Press **Preview**, then Enter to start. Arrows or WASD move, Space jumps, X is action, P pauses, R restarts.'
      : kind === 'site'
        ? 'Press **Preview** to see it at desktop, tablet and phone widths.'
        : 'Press **Preview** to use it.';
  const accounts = login ? ' Sign-up and log-in work; accounts are kept in this browser only, so logging in from other devices would need a server.' : '';
  const note = `**${name}** is ready. ${made}${how}${accounts}${problems.length ? `\n\nIt still reports: ${problems[0]}. Say "fix it" and I will.` : ''}`;
  return { result, note };
}

const read = (dir: string, file: string) => {
  try {
    return readFileSync(join(dir, file), 'utf8');
  } catch {
    return '';
  }
};

// The current code goes to the model with the change asked for; the new version replaces it only if it runs.
export async function reviseWeb(opts: {
  recipe: Extract<Recipe, { dir: string }>;
  request: string;
  router: Router;
  ctx: ToolContext;
  emit: Emit;
  signal?: AbortSignal;
}): Promise<Built | undefined> {
  const { recipe, request, router, ctx, emit, signal } = opts;
  let code = '';
  let sent = 0;
  const items: LiveItem[] = [{ title: 'Making your change', lines: [], done: false }, { title: 'Checking it still runs', lines: [], done: false }];
  const show = () => emit({ type: 'live', title: `Updating ${recipe.name}`, items: items.map((i) => ({ ...i })), code });
  const stream = (text: string) => {
    code = text.slice(-900);
    if (Date.now() - sent > 150) ((sent = Date.now()), show());
  };
  show();
  const bold = wantsMore(request);
  // Ideas are welcome, never waited on for long.
  const quick = AbortSignal.timeout(5_000);
  const list = bold ? await ideas(router, recipe.kind, `${recipe.name}: ${request}`, signal ? AbortSignal.any([signal, quick]) : quick) : [];
  if (list.length) {
    items.splice(0, 0, { title: 'Thinking how to make it far better', lines: list.slice(0, 4), done: true });
    show();
  }
  const step = items.length - 2; // where "Making your change" sits
  const more = bold
    ? `\nThey were not impressed by this version. Make the change, then make the whole thing dramatically better: richer visuals and motion, more depth and content, delightful details. Keep everything that already works.${list.length ? `\nDo every one of these that fits:\n- ${list.join('\n- ')}` : ''}`
    : '';
  const files = new Map<string, string>();
  let site: Site | undefined;
  if (recipe.kind === 'site') {
    const before = JSON.stringify(recipe.site);
    const user = `Here is the current site as JSON:\n${before}\n\nChange requested: ${request}${more}\nReply with the whole updated JSON. Keep every "url" and "credit" of pictures you do not change.`;
    for (let lane = 0; lane < 3 && !site; lane++) {
      const got = parseJson(await write(router, SITE_SYSTEM, user, { lane, signal, json: true, onText: stream, best: bold })) as Site | undefined;
      if (got?.hero?.headline && got.brand) site = got;
    }
    if (!site) return;
    const pics = [site.hero.image, ...(Array.isArray(site.showcase) ? site.showcase.map((s) => s?.image) : [])];
    await Promise.all(pics.filter((p): p is Pic => Boolean(p?.query && !p.url)).map(async (p) => Object.assign(p, await findImage(ctx, p.query!))));
    for (const f of siteFiles(site)) files.set(f.path, f.content);
  } else {
    const game = recipe.kind === 'game';
    const script = game ? 'game.js' : 'app.js';
    const current = game
      ? `\`\`\`js\n${read(recipe.dir, script)}\n\`\`\``
      : `\`\`\`html\n${read(recipe.dir, 'index.html').match(/<body>([\s\S]*?)<script/)?.[1] ?? ''}\n\`\`\`\n\`\`\`css\n${read(recipe.dir, 'style.css')}\n\`\`\`\n\`\`\`js\n${read(recipe.dir, script)}\n\`\`\``;
    const user = `The current code of "${recipe.name}":\n${current}\n\nChange requested: ${request}\nReply in the same format with the whole updated code, keeping everything that already works.`;
    for (let lane = 0; lane < 3 && !files.size; lane++) {
      const reply = await write(router, game ? GAME_SYSTEM : existsSync(join(recipe.dir, 'auth.js')) ? APP_SYSTEM + LOGIN_RULES : APP_SYSTEM, user + more, { lane, signal, onText: stream, best: bold });
      const js = fenced(reply, 'js|javascript');
      if (!js || (game && !/Kit\.game\s*\(/.test(js))) continue;
      files.set(script, js);
      if (game) files.set('kit.js', GAME_KIT);
      else {
        const css = fenced(reply, 'css');
        const body = fenced(reply, 'html');
        if (css) files.set('style.css', css);
        if (body) files.set('index.html', read(recipe.dir, 'index.html').replace(/<body>[\s\S]*?<script/, () => `<body>\n${body.replace(/<script[\s\S]*?<\/script>/gi, '')}\n<script`));
      }
    }
    if (!files.size) return;
  }
  items[step] = { ...items[step], done: true, lines: [`${files.size} file(s) updated`] };
  code = '';
  show();

  const previous = new Map([...files.keys()].map((f) => [f, read(recipe.dir, f)]));
  const put = (version: Map<string, string>) => {
    mkdirSync(recipe.dir, { recursive: true });
    for (const [file, content] of version) {
      ctx.versions?.before(join(recipe.dir, file)); // so Undo brings the old one back
      writeFileSync(join(recipe.dir, file), content);
    }
  };
  put(files);
  const errors = ctx.testPage ? await ctx.testPage(join(recipe.dir, 'index.html')).catch(() => []) : [];
  if (errors.length) put(previous);
  items[step + 1] = { ...items[step + 1], done: true, lines: [errors.length ? 'It broke, so the old version is back' : 'No errors'] };
  show();
  if (site) saveRecipe(ctx.outDir, { kind: 'site', name: recipe.name, dir: recipe.dir, site: site as unknown as Record<string, unknown> });
  const size = [...files.values()].reduce((n, c) => n + c.length, 0);
  return {
    result: { content: 'updated', file: { name: recipe.name, path: recipe.dir, kind: 'project', size, summary: 'updated web app', preview: join(recipe.dir, 'index.html') } },
    note: errors.length
      ? `I tried that change, but the new version failed when run (${errors[0].slice(0, 120)}), so **${recipe.name}** is as it was. Try asking in a different way.`
      : `Updated **${recipe.name}**. Press **Preview** to see it, or **Undo** to go back.`,
  };
}
