import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { SECRET } from '../skills.js';
import { inWorkspace } from './code.js';
import type { Tool, ToolContext } from './types.js';
import { isText, need } from './util.js';

const MAX_FILES = 300;
const MAX_FILE = 5 * 1024 * 1024;
const MAX_TOTAL = 50 * 1024 * 1024;
const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '__pycache__',
  '.venv',
  'venv',
]);

// Every file of a project folder that belongs in a repo: no dependencies, links, or hidden files (.env and friends).
export function projectFiles(root: string) {
  const out: { path: string; full: string; size: number }[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      const st = lstatSync(full);
      if (st.isSymbolicLink() || (name.startsWith('.') && name !== '.gitignore')) continue;
      if (st.isDirectory()) {
        if (!SKIP_DIRS.has(name)) walk(full);
        continue;
      }
      need(
        st.size <= MAX_FILE,
        `"${relative(root, full)}" is over 5 MB; keep big files out of the repo.`,
      );
      out.push({ path: relative(root, full).split(sep).join('/'), full, size: st.size });
      need(
        out.length <= MAX_FILES,
        `That project has more than ${MAX_FILES} files; Kairo pushes smaller projects only.`,
      );
    }
  };
  walk(root);
  need(out.length > 0, 'That folder is empty.');
  need(out.reduce((n, f) => n + f.size, 0) <= MAX_TOTAL, 'That project is over 50 MB.');
  return out;
}

export const githubPushTool: Tool = {
  name: 'github_push',
  description:
    "Push a project Kairo made in this chat to the user's GitHub as one commit (creates the repo if needed, PRIVATE unless the user explicitly asks for public). The user approves first. Only when the user asks.",
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Project folder in the workspace, e.g. "Todo app"' },
      repo: { type: 'string', description: 'Repository name, e.g. todo-app' },
      public: { type: 'boolean', description: 'Only true if the user asked for a public repo' },
      message: { type: 'string', description: 'Commit message' },
    },
    required: ['path', 'repo'],
  },
  label: (a) => `Pushing ${a.path} to GitHub`,
  async run(a, ctx) {
    const gh = ctx.integrations;
    need(gh && ctx.confirm, 'GitHub is not available here.');
    need(
      isText(a.repo) &&
        /^[A-Za-z0-9._-]{1,100}$/.test(a.repo.trim()) &&
        !/^\.+$/.test(a.repo.trim()),
      'Repository names use letters, numbers, dots, dashes and underscores only.',
    );
    const repo = a.repo.trim();
    const root = inWorkspace(ctx, a.path);
    need(
      lstatSync(root, { throwIfNoEntry: false })?.isDirectory(),
      `There is no project folder "${String(a.path)}" in this chat's workspace.`,
    );
    const files = projectFiles(root);
    const leak = files.find((f) => SECRET.test(readFileSync(f.full, 'latin1')));
    need(
      !leak,
      `"${leak?.path}" looks like it contains a password or API key. Remove it from the file before pushing.`,
    );
    const login = await gh.githubLogin();
    need(login, 'GitHub is not connected. Add a token in Settings → Connections first.');

    const api = async (path: string, init?: RequestInit) => {
      const res = await gh.githubFetch(
        path,
        init && { ...init, headers: { 'content-type': 'application/json' } },
      );
      const body = (await res.json().catch(() => ({}))) as any;
      if (!res.ok) {
        if (res.status === 401)
          throw new Error(
            'GitHub no longer accepts the saved token. Add a new one in Settings → Connections.',
          );
        if (res.status === 403 || res.status === 404)
          throw new Error(
            `GitHub refused (${body.message ?? res.status}). Reconnect GitHub in Settings → Connections and allow access to your repositories.`,
          );
        throw new Error(`GitHub said: ${body.message ?? res.status}.`);
      }
      return body;
    };
    const existing = await gh.githubFetch(`/repos/${login}/${repo}`);
    const exists = existing.ok;
    if (!exists && existing.status !== 404)
      throw new Error(`GitHub said ${existing.status} when checking the repository. Try again.`);
    const info = exists
      ? ((await existing.json()) as { private: boolean; default_branch: string })
      : undefined;
    const isPrivate = info ? info.private : a.public !== true;

    const answer = await ctx.confirm({
      kind: 'approve',
      title: `Push to GitHub: ${login}/${repo}?`,
      detail: `${exists ? 'Adds a commit to your existing' : 'Creates a new'} ${isPrivate ? 'private' : 'PUBLIC (anyone can see it)'} repository with ${files.length} file${files.length === 1 ? '' : 's'} from "${String(a.path)}".`,
      fields: [
        { label: 'Repository', value: `github.com/${login}/${repo}` },
        { label: 'Visibility', value: isPrivate ? 'Private' : 'Public' },
        {
          label: 'Files',
          value:
            files
              .slice(0, 12)
              .map((f) => f.path)
              .join(', ') + (files.length > 12 ? `, and ${files.length - 12} more` : ''),
        },
      ],
    });
    if (answer !== 'approved')
      return { content: 'The user declined, so nothing was pushed to GitHub.' };

    // New repos start with a README commit, because GitHub's Git API cannot write to an empty repository.
    const meta =
      info ??
      (await api('/user/repos', {
        method: 'POST',
        body: JSON.stringify({
          name: repo,
          private: isPrivate,
          auto_init: true,
          description: 'Made with Kairo',
        }),
      }));
    const branch = meta.default_branch || 'main';
    const ref = await api(`/repos/${login}/${repo}/git/ref/heads/${branch}`);
    const parent = await api(`/repos/${login}/${repo}/git/commits/${ref.object.sha}`);
    const tree = [];
    for (const f of files) {
      const blob = await api(`/repos/${login}/${repo}/git/blobs`, {
        method: 'POST',
        body: JSON.stringify({
          content: readFileSync(f.full).toString('base64'),
          encoding: 'base64',
        }),
      });
      tree.push({ path: f.path, mode: '100644', type: 'blob', sha: blob.sha });
    }
    const newTree = await api(`/repos/${login}/${repo}/git/trees`, {
      method: 'POST',
      body: JSON.stringify({ base_tree: parent.tree.sha, tree }),
    });
    const commit = await api(`/repos/${login}/${repo}/git/commits`, {
      method: 'POST',
      body: JSON.stringify({
        message: isText(a.message) ? a.message.trim() : `Add ${String(a.path)} (from Kairo)`,
        tree: newTree.sha,
        parents: [ref.object.sha],
      }),
    });
    await api(`/repos/${login}/${repo}/git/refs/heads/${branch}`, {
      method: 'PATCH',
      body: JSON.stringify({ sha: commit.sha }),
    });
    return {
      content: `Pushed ${files.length} files to https://github.com/${login}/${repo} (${isPrivate ? 'private' : 'public'}, branch ${branch}). Files removed from the project earlier stay in the repo until deleted on GitHub.`,
    };
  },
};
