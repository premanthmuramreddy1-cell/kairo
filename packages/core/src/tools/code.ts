import { randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  normalize,
  relative,
  resolve,
  sep,
} from 'node:path';
import { lineDiff } from '../diff.js';
import { hasCommand, runSandboxed } from '../sandbox.js';
import type { Tool, ToolContext } from './types.js';
import { untrusted } from './types.js';
import { isText, need, safeName } from './util.js';

const MAX_FILES = 200;
const MAX_PROJECT_BYTES = 2_000_000;
const MAX_READ_BYTES = 200_000;
const RUN_TIMEOUT_MS = 20_000;
const LANGUAGES = ['python', 'javascript', 'c', 'cpp', 'java'] as const;
type Language = (typeof LANGUAGES)[number];
const SNIPPET_FILE: Record<Language, string> = {
  python: 'main.py',
  javascript: 'main.mjs',
  c: 'main.c',
  cpp: 'main.cpp',
  java: 'Main.java',
};
const SOURCE_EXT: Record<Language, string[]> = {
  python: ['.py'],
  javascript: ['.js', '.mjs', '.cjs'],
  c: ['.c'],
  cpp: ['.cpp', '.cc', '.cxx'],
  java: ['.java'],
};
const TEST_FILE: Partial<Record<Language, RegExp>> = {
  python: /(^|\/)test[^/]*\.py$|_test\.py$/,
  javascript: /\.test\.[cm]?js$|[-_]test\.[cm]?js$|(^|\/)test(-[^/]*)?\.[cm]?js$|(^|\/)test\//, // node --test's own default names too
};

// A path inside this chat's workspace; never lets "../" or an absolute path escape it.
export function inWorkspace(ctx: ToolContext, path: unknown) {
  need(isText(path), 'Give a path inside the project, like "Todo app/app.js".');
  need(
    !isAbsolute(path) && !path.startsWith('~'),
    'That is a path on the computer, not in the workspace.',
  );
  const full = resolve(ctx.outDir, normalize(path));
  need(
    full.startsWith(resolve(ctx.outDir) + sep),
    'Paths must stay inside the workspace (no "..").',
  );
  // Run code can leave symlinks behind: check where the path really lands, not just how it is spelled.
  const LINK =
    'That path goes through a link that leads outside the workspace, so Kairo will not touch it.';
  const there = (p: string) => {
    try {
      return lstatSync(p);
    } catch {
      return undefined;
    }
  };
  need(!there(full)?.isSymbolicLink(), LINK);
  const root = realTarget(resolve(ctx.outDir));
  const landing = realTarget(full);
  need(landing === root || landing.startsWith(root + sep), LINK);
  return full;
}

const BROKEN_LINK = 'That path goes through a broken link, so Kairo will not touch it.';

// Where a path really lands: links on the deepest existing part are followed, so a symlink cannot hide its target.
function realTarget(p: string): string {
  const tail: string[] = [];
  let q = p;
  while (true) {
    try {
      lstatSync(q);
      break;
    } catch {
      const parent = dirname(q);
      if (parent === q) break;
      tail.unshift(basename(q));
      q = parent;
    }
  }
  try {
    return join(realpathSync(q), ...tail);
  } catch {
    need(false, BROKEN_LINK);
    throw new Error('unreachable');
  }
}

// Whether a project file really lands inside its project folder, following links (a link inside the project can point outside).
function landsInside(root: string, p: string) {
  const r = realTarget(root);
  const t = realTarget(p);
  return t === r || t.startsWith(r + sep);
}

// A file of the user's own, given as an absolute or ~ path: inside their home folder, never a hidden one.
export function userFile(path: string) {
  const full = realTarget(resolve(path.startsWith('~') ? join(homedir(), path.slice(1)) : path));
  const rel = relative(realTarget(homedir()), full);
  need(
    rel && !rel.startsWith('..') && !isAbsolute(rel),
    'I can only work with files inside your home folder.',
  );
  need(
    !rel.split(sep).some((p) => p.startsWith('.')),
    'Hidden files and folders (like .ssh or .env) are off limits.',
  );
  return full;
}

const isUserPath = (path: string) => isAbsolute(path) || path.startsWith('~');

function readText(full: string) {
  need(existsSync(full) && statSync(full).isFile(), `There is no file at ${full}.`);
  need(statSync(full).size <= MAX_READ_BYTES, 'That file is too big to read (over 200 KB).');
  const text = readFileSync(full, 'utf8');
  need(!text.includes('\u0000'), 'That looks like a binary file, not code.');
  return text;
}

function sourceFiles(dir: string, lang: Language, depth = 0): string[] {
  if (depth > 5) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    if (d.name.startsWith('.') || d.name === 'node_modules' || d.name === '__pycache__') return [];
    if (d.isSymbolicLink()) return []; // a link may point outside the project; never lint or run it
    const full = join(dir, d.name);
    if (d.isDirectory()) return sourceFiles(full, lang, depth + 1);
    return SOURCE_EXT[lang].includes(extname(d.name)) ? [full] : [];
  });
}

export const writeProjectTool: Tool = {
  name: 'write_project',
  description:
    "Create a code project folder in Kairo's workspace. For web apps put index.html at the root (plain HTML/CSS/JS, no build step) so the live preview works. For big builds pass a short spec first.",
  parameters: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Project name, e.g. "Todo app"' },
      spec: {
        type: 'string',
        description:
          'Short spec (goals, features, files, how to test). Saved as SPEC.md. Required for projects with more than 3 files.',
      },
      files: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Relative path, e.g. "src/app.js"' },
            content: { type: 'string' },
          },
          required: ['path', 'content'],
        },
      },
    },
    required: ['name', 'files'],
  },
  label: (a) => `Writing project “${a.name}” (${a.files?.length ?? 0} files)`,
  async run(a, ctx) {
    need(isText(a.name), 'Give the project a name.');
    const files: { path: string; content: string }[] = Array.isArray(a.files) ? a.files : [];
    need(files.length > 0 && files.length <= MAX_FILES, `A project needs 1 to ${MAX_FILES} files.`);
    need(
      files.length <= 3 || isText(a.spec),
      'This project has more than 3 files: pass a short spec first.',
    );
    const all = isText(a.spec) ? [{ path: 'SPEC.md', content: a.spec }, ...files] : files;
    const bytes = all.reduce((n, f) => n + Buffer.byteLength(String(f.content ?? '')), 0);
    need(bytes <= MAX_PROJECT_BYTES, 'That project is over 2 MB. Keep it smaller.');

    // New folder every time, never overwriting: "Todo app", "Todo app (2)", ...
    mkdirSync(ctx.outDir, { recursive: true });
    const base = safeName(a.name, 'Project');
    let dir = join(ctx.outDir, base);
    for (let n = 2; existsSync(dir); n++) dir = join(ctx.outDir, `${base} (${n})`);
    for (const f of all) {
      need(isText(f.path) && typeof f.content === 'string', 'Every file needs a path and content.');
      const full = resolve(dir, normalize(f.path));
      need(full.startsWith(dir + sep), `"${f.path}" would land outside the project.`);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, f.content);
    }
    const folder = basename(dir);
    const web = existsSync(join(dir, 'index.html'));
    return {
      content: `Created "${folder}" with ${all.length} files: ${all.map((f) => f.path).join(', ')}.${web ? ' The user can open the live preview from the card.' : ''}\nUse "${folder}/<file>" as the path in other tools. Next: run_code with mode "lint", then add tests and run mode "test"; fix with edit_code until they pass.`,
      file: {
        name: folder,
        path: dir,
        kind: 'project',
        size: bytes,
        summary: `${all.length} files${web ? ' · web app' : ''}`,
        preview: web ? join(dir, 'index.html') : undefined,
      },
    };
  },
};

// Builds the command list for one run/test/lint; each entry runs only if the one before it succeeded.
async function commands(
  lang: Language,
  mode: string,
  dir: string,
  file: string | undefined,
): Promise<[string, string[], Record<string, string>?][]> {
  const node = (await hasCommand('node', dir))
    ? (['node', {}] as const)
    : process.versions.electron
      ? ([process.execPath, { ELECTRON_RUN_AS_NODE: '1' }] as const) // Electron can act as Node when none is installed
      : (['node', {}] as const);
  const files = () => {
    const found = sourceFiles(dir, lang).map((f) => relative(dir, f));
    need(found.length, `There are no ${lang} files in this project.`);
    return found.slice(0, 50);
  };
  if (mode === 'lint') {
    if (lang === 'python') return [['python3', ['-m', 'py_compile', ...files()]]];
    if (lang === 'javascript') return files().map((f) => [node[0], ['--check', f], { ...node[1] }]);
    if (lang === 'c' || lang === 'cpp')
      return [[lang === 'c' ? 'cc' : 'c++', ['-fsyntax-only', '-Wall', ...files()]]];
  }
  if (mode === 'test') {
    // Pass the test files explicitly: the runners' own discovery follows symlinks, sourceFiles does not.
    // shortcut: test files are matched by name here, upgrade to each runner's own glob if they diverge.
    const tests = () => {
      const found = sourceFiles(dir, lang)
        .map((f) => relative(dir, f))
        .filter((f) => TEST_FILE[lang]?.test(f));
      need(found.length, `There are no ${lang} test files in this project.`);
      return found.slice(0, 50);
    };
    if (lang === 'python') {
      const pytest =
        (await runSandboxed('python3', ['-c', 'import pytest'], { cwd: dir, timeoutMs: 10_000 }))
          .code === 0;
      return [
        pytest
          ? ['python3', ['-m', 'pytest', '-q', ...tests()]]
          : ['python3', ['-m', 'unittest', '-v', ...tests()]],
      ];
    }
    if (lang === 'javascript') return [[node[0], ['--test', ...tests()], { ...node[1] }]];
    throw new Error(
      `There is no standard test runner for ${lang}: write a small test program and run it with mode "run".`,
    );
  }
  need(mode === 'run', 'mode must be "run", "test" or "lint".');
  need(isText(file), 'Say which file to run.');
  if (lang === 'python') return [['python3', [file]]];
  if (lang === 'javascript') return [[node[0], [file], { ...node[1] }]];
  if (lang === 'c' || lang === 'cpp') {
    return [
      [
        lang === 'c' ? 'cc' : 'c++',
        [lang === 'c' ? '-std=c17' : '-std=c++20', '-Wall', file, '-o', '.kairo-bin'],
      ],
      ['./.kairo-bin', []],
    ];
  }
  const cls = basename(file, '.java');
  return [
    ['javac', ['-d', '.kairo-classes', file]],
    ['java', ['-cp', '.kairo-classes', cls]],
  ];
}

export const runCodeTool: Tool = {
  name: 'run_code',
  description:
    'Run code in a sandbox folder (20 s limit, no secrets, can only write inside its folder). Languages: python, javascript, c, cpp, java. mode "run" runs a file or a snippet, "test" runs the project\'s tests (pytest/unittest, node --test), "lint" checks syntax. Use it to reproduce errors and prove fixes.',
  parameters: {
    type: 'object',
    properties: {
      language: { type: 'string', enum: [...LANGUAGES] },
      mode: { type: 'string', enum: ['run', 'test', 'lint'] },
      project: {
        type: 'string',
        description: 'Project folder from write_project, e.g. "Todo app"',
      },
      file: { type: 'string', description: 'File to run, relative to the project' },
      code: { type: 'string', description: 'A snippet to run instead of a project (mode "run")' },
      stdin: { type: 'string', description: 'Input to feed the program' },
    },
    required: ['language'],
  },
  label: (a) =>
    a.mode === 'test'
      ? `Running tests in ${a.project}`
      : a.mode === 'lint'
        ? `Checking ${a.project} for errors`
        : `Running ${a.file ?? `${a.language} code`}`,
  async run(a, ctx) {
    const lang = a.language as Language;
    need(LANGUAGES.includes(lang), `language must be one of: ${LANGUAGES.join(', ')}.`);
    const mode = a.mode ?? 'run';
    let dir: string;
    let file: string | undefined = a.file;
    if (isText(a.code)) {
      dir = join(ctx.outDir, '.runs', randomUUID().slice(0, 8));
      mkdirSync(dir, { recursive: true });
      file = SNIPPET_FILE[lang];
      writeFileSync(join(dir, file), a.code);
    } else {
      dir = inWorkspace(ctx, a.project);
      need(
        existsSync(dir) && statSync(dir).isDirectory(),
        `There is no project called "${a.project}". Use the folder name write_project returned.`,
      );
      if (file)
        need(
          resolve(dir, file).startsWith(dir + sep) && landsInside(dir, resolve(dir, file)),
          'The file must be inside the project.',
        );
    }
    // macOS ships a javac stub that exists but fails without a JDK, so actually run it.
    if (lang === 'java') {
      const jdk =
        (await runSandboxed('javac', ['-version'], { cwd: dir, timeoutMs: 10_000 })).code === 0;
      need(
        jdk,
        'Java is not set up on this computer (no JDK / javac). Install one, e.g. "brew install openjdk", then try again.',
      );
    }

    const out: string[] = [];
    let code: number | null = 0;
    for (const [cmd, args, env] of await commands(lang, mode, dir, file)) {
      const r = await runSandboxed(cmd, args, {
        cwd: dir,
        timeoutMs: RUN_TIMEOUT_MS,
        stdin: a.stdin,
        env,
        signal: ctx.signal,
      });
      code = r.code;
      out.push([r.stdout.trim(), r.stderr.trim()].filter(Boolean).join('\n'));
      if (r.timedOut) {
        out.push(
          `Stopped: took longer than ${RUN_TIMEOUT_MS / 1000} s (an endless loop, or waiting for input?).`,
        );
        break;
      }
      if (code !== 0) break;
    }
    const verdict =
      code === 0
        ? mode === 'test'
          ? 'Tests passed'
          : mode === 'lint'
            ? 'No syntax errors'
            : 'Ran OK'
        : `Failed (exit code ${code})`;
    return { content: `${verdict}.\n${out.filter(Boolean).join('\n') || '(no output)'}` };
  },
};

export const readCodeTool: Tool = {
  name: 'read_code',
  description:
    'Read a code or text file: a workspace path like "Todo app/app.js", or the user\'s own file by absolute or ~ path (home folder only, no hidden files).',
  parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  label: (a) => `Reading ${basename(String(a.path))}`,
  async run(a, ctx) {
    need(isText(a.path), 'Give a file path.');
    if (isUserPath(a.path)) return { content: untrusted(a.path, readText(userFile(a.path))) };
    return { content: readText(inWorkspace(ctx, a.path)) };
  },
};

export const editCodeTool: Tool = {
  name: 'edit_code',
  description:
    'Change a file. Workspace files (like "Todo app/app.js") change at once; give content to create or replace a whole file. The user\'s own files (absolute or ~ path) are only changed after they approve the diff in chat. edits: exact find/replace pairs, each find must match once.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string' },
      edits: {
        type: 'array',
        items: {
          type: 'object',
          properties: { find: { type: 'string' }, replace: { type: 'string' } },
          required: ['find', 'replace'],
        },
      },
      content: { type: 'string', description: 'Whole new file content (instead of edits)' },
    },
    required: ['path'],
  },
  label: (a) => `Editing ${basename(String(a.path))}`,
  async run(a, ctx) {
    need(isText(a.path), 'Give a file path.');
    const own = isUserPath(a.path);
    const full = own ? userFile(a.path) : inWorkspace(ctx, a.path);
    const exists = existsSync(full);
    const before = exists ? readText(full) : '';
    let after: string;
    if (typeof a.content === 'string') after = a.content;
    else {
      need(exists, `There is no file at ${a.path} to edit. Pass content to create it.`);
      need(
        Array.isArray(a.edits) && a.edits.length,
        'Give edits (find/replace) or the whole new content.',
      );
      after = before;
      for (const e of a.edits) {
        need(
          typeof e?.find === 'string' && e.find && typeof e.replace === 'string',
          'Each edit needs find and replace text.',
        );
        const count = after.split(e.find).length - 1;
        need(
          count === 1,
          `"${e.find.slice(0, 60)}" matches ${count} times; it must match exactly once. Include more surrounding text.`,
        );
        after = after.replace(e.find, () => e.replace);
      }
    }
    need(after !== before, 'That edit changes nothing.');
    const diff = lineDiff(before, after);
    const card = {
      name: basename(full),
      path: full,
      kind: 'edit' as const,
      size: Buffer.byteLength(after),
      diff,
    };

    if (own) {
      need(
        exists,
        'I can only change files of yours that already exist; make new ones in the workspace.',
      );
      need(
        ctx.proposeEdit,
        'Changing your files needs your approval, which is not available here.',
      );
      const editId = ctx.proposeEdit({ path: full, before, after });
      return {
        content: `The diff is waiting for the user's approval in the chat; nothing is written until they press Approve. Tell them in one or two sentences what it changes and why.\n${diff}`,
        file: { ...card, editId, status: 'pending', summary: 'Waiting for your approval' },
      };
    }
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, after);
    return {
      content: `Saved ${a.path}.\n${diff}`,
      file: { ...card, status: 'applied', summary: exists ? 'Changed' : 'New file' },
    };
  },
};

export const exportFileTool: Tool = {
  name: 'export_file',
  description:
    'Let the user save a workspace file or project folder somewhere else. Opens a save dialog (a download in the browser); projects are saved as .zip. Only when the user asks.',
  parameters: {
    type: 'object',
    properties: { path: { type: 'string', description: 'e.g. "Todo app" or "Todo app/app.js"' } },
    required: ['path'],
  },
  label: (a) => `Exporting ${a.path}`,
  async run(a, ctx) {
    const full = inWorkspace(ctx, a.path);
    need(existsSync(full), `There is nothing at "${a.path}" in the workspace.`);
    ctx.emit({ type: 'export', path: full });
    return {
      content:
        'Opened the save dialog for the user. Their choice of location is the approval; do not assume it was saved.',
    };
  },
};
