// A quick look over a freshly written web project, before the user sees it: the faults that leave a page
// blank or dead. Nothing is run; scripts are only parsed.
import { Script } from 'node:vm';

export type WebFile = { path: string; content: string };

const MODULE = /^\s*(import\s+[\w*{'"]|export\s)/m;

function syntax(code: string, where: string): string | undefined {
  if (MODULE.test(code)) return; // modules are checked by run_code "lint"
  try {
    new Script(code);
  } catch (e) {
    if (e instanceof SyntaxError) return `${where}: ${e.message}`;
  }
}

export function checkWeb(files: WebFile[]): string[] {
  const problems: string[] = [];
  const pages = files.filter((f) => /\.html?$/i.test(f.path));
  if (!pages.length) return problems;
  const scripts: { where: string; code: string }[] = files
    .filter((f) => /\.(js|mjs)$/i.test(f.path) && !/\.test\./i.test(f.path))
    .map((f) => ({ where: f.path, code: f.content }));
  for (const page of pages) {
    const html = page.content;
    const count = (re: RegExp) => html.match(re)?.length ?? 0;
    for (const tag of ['script', 'style'])
      if (count(new RegExp(`<${tag}[\\s>]`, 'gi')) > count(new RegExp(`</${tag}\\s*>`, 'gi')))
        problems.push(`${page.path}: a <${tag}> is never closed (the file may be cut off)`);
    if (/<html[\s>]/i.test(html) && !/<\/html\s*>/i.test(html)) problems.push(`${page.path}: no </html> (the file may be cut off)`);
    for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi))
      if (!/\bsrc\s*=|type\s*=\s*["'](?!text\/javascript|module)/i.test(m[1])) scripts.push({ where: page.path, code: m[2] });
  }
  const everything = files.map((f) => f.content).join('\n');
  // Ids in the markup, in markup built by scripts, and ids set from code.
  const defined = new Set(
    [...everything.matchAll(/\bid\s*=\s*["'`]([\w-]+)["'`]|setAttribute\(\s*["']id["']\s*,\s*["']([\w-]+)["']/g)].map((m) => m[1] ?? m[2]),
  );
  for (const { where, code } of scripts) {
    const bad = syntax(code, where);
    if (bad) problems.push(bad);
    for (const m of code.matchAll(/getElementById\(\s*["']([\w-]+)["']\s*\)|querySelector(?:All)?\(\s*["']#([\w-]+)["']\s*\)/g)) {
      const id = m[1] ?? m[2];
      if (!defined.has(id)) problems.push(`${where}: uses #${id}, but no element has that id`);
    }
  }
  return [...new Set(problems)].slice(0, 8);
}
