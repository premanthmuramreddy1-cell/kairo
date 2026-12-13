// New games, websites and small apps. The design and the engine are Kairo's own; the model writes only what
// is particular to this one, in a single plain reply, and the result is run before the user sees it.
import type { Emit, LiveItem } from '../events.js';
import type { ChatMessage, Router } from '../router.js';
import type { ToolContext, ToolResult } from '../tools/types.js';
import { writeProjectTool } from '../tools/code.js';
import { findImage } from '../tools/web.js';
import { parseJson } from '../studio.js';
import { GAME_API, GAME_KIT } from './gamekit.js';
import { siteFiles, type Pic, type Site } from './sitekit.js';

export type WebKind = 'game' | 'site' | 'app';
const GAME = /\b(game|snake|tetris|pong|platformer|runner|shooter|breakout|flappy|2048|chess|racing|arcade|maze|mario|pac[- ]?man|sonic|zelda)\b/i;
const SITE = /\b(web ?site|landing page|portfolio|web ?page|home ?page|site)\b/i;
const APP = /\b(app|tool|calculator|dashboard|tracker|to[- ]?do|timer|converter|planner|widget|quiz|editor)\b/i;
const NOT_WEB = /\b(python|java(?!script)|c\+\+|rust|golang|cli|command[- ]line|terminal|server|api|bot|extension|android|ios|react|next\.?js|flutter)\b/i;
const FRANCHISE = /\b(mario|sonic|zelda|pok[eé]mon|pac[- ]?man|flappy bird|tetris|angry birds|minecraft|fortnite|subway surfers)\b/i;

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

const WRITER_MS = 60_000;

async function write(
  router: Router,
  system: string,
  user: string,
  opts: { lane: number; signal?: AbortSignal; json?: boolean; onText?: (t: string) => void },
): Promise<string> {
  const limit = AbortSignal.timeout(WRITER_MS);
  const messages: ChatMessage[] = [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
  try {
    const reply = await router.chat({
      messages,
      tier: 'smart',
      lane: opts.lane,
      effort: opts.json ? 'low' : 'medium',
      maxTokens: opts.json ? 3_200 : 9_000,
      minReply: opts.json ? 2_500 : 5_000,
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

const GAME_SYSTEM = `You are a brilliant game developer. Write a complete, polished, genuinely fun browser game on the Kairo engine.
${GAME_API}
Requirements: draw() starts with Kit.backdrop(ctx, g.time, scrollX, [top, middle, bottom]); jump on g.pressed('jump'); moving enemies that patrol or chase, not only still hazards; keep the first five seconds safe; smooth movement with acceleration, forgiving collisions, difficulty that rises by level, at least three kinds of things (player, hazards, rewards), a win or endless goal, sound and particle feedback on every event, screen shake on damage, and rich art drawn with gradients, glow and shapes (eyes, outlines, shadows, animation from g.time). Nothing may spawn on the player. The player must be able to finish the first level.
Never copy an existing game's characters, names, levels or art: invent your own.
Reply with exactly: one line "NAME: <game name>", then one \`\`\`js code block holding the whole game.js. No other text. Keep it under 260 lines.`;

const APP_SYSTEM = `You are a senior front-end developer. Build a complete, beautiful, working single-page app with plain HTML, CSS and JavaScript.
Requirements: a modern dark design with CSS variables, gradients, rounded cards, smooth transitions and hover and focus states; works on a phone; empty states; keyboard support; data kept in localStorage; every button does something.
Reply with exactly: one line "NAME: <app name>", then three code blocks: \`\`\`html (only what goes inside <body>, no script tags), \`\`\`css, \`\`\`js. Use only ids that exist in your html. No external files or libraries.`;

const SITE_SYSTEM = `You are a world-class web designer and copywriter. Write the content of a stunning one-page website.
JSON only: {"brand","theme": one of midnight|ocean|forest|sunset|royal|candy|paper|mono|coffee|light,
"hero":{"kicker","headline" (3-8 words),"sub" (1-2 sentences),"cta","image":{"query":"2-4 words naming a striking photo"}},
"features":{"title","items":[6 of {"icon": one emoji,"title","text" (18-30 words)}]},
"showcase":[2 or 3 of {"title","text" (35-55 words),"points":[3 short],"image":{"query"}}],
"steps":{"title","items":[3 or 4 of {"title","text"}]},
"faq":[4 of {"q","a"}],
"closing":{"title","text","button","contact"}}
Write specific, vivid copy for this exact subject. Never invent statistics, prices, awards, reviews, testimonials, addresses or phone numbers; leave contact empty unless the user gave it.`;

interface Built {
  result: ToolResult;
  note: string;
}

export async function buildWeb(opts: {
  kind: WebKind;
  request: string;
  router: Router;
  ctx: ToolContext;
  emit: Emit;
  signal?: AbortSignal;
}): Promise<Built | undefined> {
  const { kind, request, router, ctx, emit, signal } = opts;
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
      { path: 'index.html', content: `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${name.replace(/[<>&]/g, '')}</title><link rel="stylesheet" href="style.css"></head>\n<body>\n${body.replace(/<\/?(html|head|body)[^>]*>|<script[\s\S]*?<\/script>/gi, '')}\n<script src="app.js"></script>\n</body></html>\n` },
      { path: 'style.css', content: fenced(reply, 'css') ?? '' },
      { path: 'app.js', content: js },
    ];
    return true;
  };

  if (kind === 'site') {
    let site: Site | undefined;
    for (let lane = 0; lane < 3 && !site; lane++) {
      const got = parseJson(await write(router, SITE_SYSTEM, request, { lane, signal, json: true, onText: stream })) as Site | undefined;
      if (got?.hero?.headline && got.hero.sub && got.brand) site = got;
    }
    if (!site) return;
    done(0, `${site.brand}: ${site.hero.headline}`);
    const pics: Pic[] = [site.hero.image, ...(Array.isArray(site.showcase) ? site.showcase.map((s) => s?.image) : [])].filter((p): p is Pic => Boolean(p?.query));
    await Promise.all(pics.map(async (p) => Object.assign(p, await findImage(ctx, p.query!))));
    name = site.brand;
    files = siteFiles(site);
  } else {
    const system = kind === 'game' ? GAME_SYSTEM : APP_SYSTEM;
    const user = FRANCHISE.test(request) ? `${request}\n(Make an original game in that style, with your own hero, names and look.)` : request;
    let ok = false;
    for (let lane = 0; lane < 3 && !ok; lane++) ok = assemble(await write(router, system, user, { lane, signal, onText: stream }));
    if (!ok) return;
    done(0, `${files!.at(-1)!.content.split('\n').length} lines written`);
  }

  const save = async () => writeProjectTool.run({ name, files: files! }, ctx);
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
    const before = result;
    const fixed = assemble(
      await write(
        router,
        kind === 'game' ? GAME_SYSTEM : APP_SYSTEM,
        `${request}\n\nYour previous reply:\n${source}\n\nRunning it gave these errors:\n${problems.join('\n')}\nReply again in the same format with the whole corrected code.`,
        { lane: 1, signal, onText: stream },
      ),
    );
    if (fixed) {
      result = await save();
      const after = await check();
      if (after.length > problems.length) result = before;
      else problems = after;
    }
  }
  code = '';
  done(2, problems.length ? `Still has a problem: ${problems[0].slice(0, 80)}` : 'No errors');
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
  const note = `**${name}** is ready. ${made}${how}${problems.length ? `\n\nIt still reports: ${problems[0]}. Say "fix it" and I will.` : ''}`;
  return { result, note };
}
