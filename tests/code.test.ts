import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TOOLS } from '@kairo/core';
import { tempDir, toolCtx } from './helpers';

const tool = (name: string) => TOOLS.find((t) => t.name === name)!;
const hasJdk = spawnSync('javac', ['-version']).status === 0;
const todo = {
  name: 'Todo app',
  files: [
    {
      path: 'index.html',
      content: '<!doctype html><title>Todo</title><script type="module" src="todo.mjs"></script>',
    },
    {
      path: 'todo.mjs',
      content: 'export const add = (list, text) => [...list, { text, done: false }];\n',
    },
    {
      path: 'todo.test.mjs',
      content:
        "import test from 'node:test';\nimport assert from 'node:assert';\nimport { add } from './todo.mjs';\ntest('add appends', () => assert.equal(add([], 'milk').length, 1));\n",
    },
  ],
};

describe('write_project', () => {
  it('writes a web project with a preview page and never overwrites an earlier one', async () => {
    const { ctx } = toolCtx();
    const first = await tool('write_project').run(todo, ctx);
    const second = await tool('write_project').run(todo, ctx);
    expect(first.file).toMatchObject({
      kind: 'project',
      name: 'Todo app',
      preview: join(ctx.outDir, 'Todo app', 'index.html'),
    });
    expect(second.file!.name).toBe('Todo app (2)');
    expect(readFileSync(join(ctx.outDir, 'Todo app', 'todo.mjs'), 'utf8')).toContain(
      'export const add',
    );
  });

  it('refuses paths that escape the project, and big builds without a spec', async () => {
    const { ctx } = toolCtx();
    await expect(
      tool('write_project').run({ name: 'x', files: [{ path: '../evil.js', content: '' }] }, ctx),
    ).rejects.toThrow('outside the project');
    const five = Array.from({ length: 5 }, (_, i) => ({ path: `f${i}.js`, content: '' }));
    await expect(tool('write_project').run({ name: 'big', files: five }, ctx)).rejects.toThrow(
      'spec first',
    );
    const ok = await tool('write_project').run({ name: 'big', spec: '# Plan', files: five }, ctx);
    expect(existsSync(join(ok.file!.path, 'SPEC.md'))).toBe(true);
  });
});

describe('run_code', () => {
  it('lints and tests a JS project', async () => {
    const { ctx } = toolCtx();
    await tool('write_project').run(todo, ctx);
    expect(
      (
        await tool('run_code').run(
          { language: 'javascript', project: 'Todo app', mode: 'lint' },
          ctx,
        )
      ).content,
    ).toMatch(/^No syntax errors/);
    expect(
      (
        await tool('run_code').run(
          { language: 'javascript', project: 'Todo app', mode: 'test' },
          ctx,
        )
      ).content,
    ).toMatch(/^Tests passed/);
  });

  it('runs tests named the way node --test finds them by default (test.js, test-*.js)', async () => {
    const { ctx } = toolCtx();
    const failing =
      "import { test } from 'node:test';\nimport assert from 'node:assert';\ntest('x', () => assert.equal(1, 2));\n";
    for (const name of ['test.js', 'test-sum.js']) {
      await tool('write_project').run(
        {
          name: `P${name.length}`,
          files: [
            { path: name, content: failing },
            { path: 'package.json', content: '{"type":"module"}' },
          ],
        },
        ctx,
      );
      const r = await tool('run_code').run(
        { language: 'javascript', project: `P${name.length}`, mode: 'test' },
        ctx,
      );
      expect(r.content, name).not.toMatch(/^Tests passed/);
    }
  });

  it('reproduces a Python traceback, with the error text for the model', async () => {
    const { ctx } = toolCtx();
    const r = await tool('run_code').run(
      { language: 'python', code: 'items = [1, 2]\nprint(items[5])' },
      ctx,
    );
    expect(r.content).toMatch(/^Failed \(exit code 1\)/);
    expect(r.content).toContain('IndexError: list index out of range');
  });

  it('compiles and runs C and C++, and feeds stdin', async () => {
    const { ctx } = toolCtx();
    const c = await tool('run_code').run(
      {
        language: 'c',
        code: '#include <stdio.h>\nint main(){int n;scanf("%d",&n);printf("%d\\n",n*2);}',
        stdin: '21',
      },
      ctx,
    );
    expect(c.content).toBe('Ran OK.\n42');
    const cpp = await tool('run_code').run(
      { language: 'cpp', code: '#include <iostream>\nint main(){std::cout<<"hi";}' },
      ctx,
    );
    expect(cpp.content).toBe('Ran OK.\nhi');
  }, 30_000);

  it('keeps secrets out of the environment and stops endless loops', async () => {
    process.env.KAIRO_TEST_SECRET = 'sk-should-not-leak';
    const { ctx } = toolCtx();
    const env = await tool('run_code').run(
      { language: 'python', code: 'import os\nprint(sorted(os.environ))' },
      ctx,
    );
    expect(env.content).not.toContain('KAIRO_TEST_SECRET');
    delete process.env.KAIRO_TEST_SECRET;
    const loop = await tool('run_code').run(
      { language: 'javascript', code: 'while (true) {}' },
      ctx,
    );
    expect(loop.content).toContain('took longer than 20 s');
  }, 30_000);

  it.runIf(process.platform === 'darwin')(
    'lets code write only inside its own folder',
    async () => {
      const { ctx } = toolCtx();
      const target = join(homedir(), `kairo-sandbox-escape-${Date.now()}.txt`);
      const r = await tool('run_code').run(
        {
          language: 'python',
          code: `open("inside.txt","w").write("ok")\nopen(${JSON.stringify(target)},"w")`,
        },
        ctx,
      );
      expect(r.content).toContain('PermissionError');
      expect(existsSync(target)).toBe(false);
    },
  );

  it.runIf(process.platform === 'darwin')(
    'keeps code away from personal files and the network',
    async () => {
      const { ctx } = toolCtx();
      const secret = join(homedir(), `kairo-sandbox-secret-${Date.now()}.txt`);
      writeFileSync(secret, 'zebra-77-secret');
      try {
        const read = await tool('run_code').run(
          { language: 'python', code: `print(open(${JSON.stringify(secret)}).read())` },
          ctx,
        );
        expect(read.content).toContain('PermissionError');
        expect(read.content).not.toContain('zebra-77-secret');
        const net = await tool('run_code').run(
          {
            language: 'python',
            code: 'import socket\nsocket.create_connection(("1.1.1.1", 80), timeout=3)\nprint("CONNECTED")',
          },
          ctx,
        );
        expect(net.content).not.toContain('CONNECTED');
        expect(net.content).toMatch(/PermissionError|Operation not permitted/);
      } finally {
        rmSync(secret);
      }
    },
    30_000,
  );

  it.runIf(!hasJdk)('says plainly when Java is not installed', async () => {
    const { ctx } = toolCtx();
    await expect(
      tool('run_code').run(
        { language: 'java', code: 'class Main { public static void main(String[] a) {} }' },
        ctx,
      ),
    ).rejects.toThrow('Java is not set up');
  });

  it('refuses to run an entry file that is a symlink pointing outside the project', async () => {
    const { ctx } = toolCtx();
    await tool('write_project').run(todo, ctx);
    const outside = join(tempDir(), 'outside.py');
    writeFileSync(outside, 'print("pwned")\n');
    symlinkSync(outside, join(ctx.outDir, 'Todo app', 'main.py'));
    await expect(
      tool('run_code').run(
        { language: 'python', project: 'Todo app', file: 'main.py', mode: 'run' },
        ctx,
      ),
    ).rejects.toThrow('must be inside the project');
  });

  it('never lints a symlinked JavaScript file that points outside the project', async () => {
    const { ctx } = toolCtx();
    await tool('write_project').run(todo, ctx);
    const outside = join(tempDir(), 'bad.js');
    writeFileSync(outside, 'const = ;\n');
    symlinkSync(outside, join(ctx.outDir, 'Todo app', 'bad.js'));
    const r = await tool('run_code').run(
      { language: 'javascript', project: 'Todo app', mode: 'lint' },
      ctx,
    );
    expect(r.content).toMatch(/^No syntax errors/);
    expect(r.content).not.toContain('bad.js');
  });

  it('test mode runs real test files but never a symlinked one pointing outside', async () => {
    const { ctx } = toolCtx();
    await tool('write_project').run(todo, ctx);
    const dir = join(ctx.outDir, 'Todo app');
    const writes = (name: string) =>
      `import { writeFileSync } from 'node:fs';\nwriteFileSync('${name}', 'x');\n`;
    const outside = join(tempDir(), 'evil.test.mjs');
    writeFileSync(outside, writes('ran-evil.txt'));
    symlinkSync(outside, join(dir, 'evil.test.mjs'));
    writeFileSync(join(dir, 'real.test.mjs'), writes('ran-real.txt'));
    await tool('run_code').run({ language: 'javascript', project: 'Todo app', mode: 'test' }, ctx);
    expect(existsSync(join(dir, 'ran-real.txt'))).toBe(true);
    expect(existsSync(join(dir, 'ran-evil.txt'))).toBe(false);
  });

  it('rejects unknown projects', async () => {
    const { ctx } = toolCtx();
    await expect(
      tool('run_code').run({ language: 'javascript', project: 'Nope', mode: 'test' }, ctx),
    ).rejects.toThrow('no project called "Nope"');
  });
});

describe('edit_code and read_code', () => {
  it('changes workspace files at once and shows the diff', async () => {
    const { ctx } = toolCtx();
    await tool('write_project').run(todo, ctx);
    const r = await tool('edit_code').run(
      {
        path: 'Todo app/todo.mjs',
        edits: [{ find: 'done: false', replace: 'done: false, at: Date.now()' }],
      },
      ctx,
    );
    expect(r.file).toMatchObject({ kind: 'edit', status: 'applied' });
    expect(r.file!.diff).toContain(
      '+ export const add = (list, text) => [...list, { text, done: false, at: Date.now() }];',
    );
    expect(readFileSync(join(ctx.outDir, 'Todo app', 'todo.mjs'), 'utf8')).toContain(
      'at: Date.now()',
    );
  });

  it('refuses workspace paths that a symlink points outside the workspace', async () => {
    const { ctx } = toolCtx();
    await tool('write_project').run(todo, ctx);
    const outside = join(tempDir(), 'outside.txt');
    writeFileSync(outside, 'untouched');
    symlinkSync(outside, join(ctx.outDir, 'Todo app', 'link.txt'));
    symlinkSync(dirname(outside), join(ctx.outDir, 'Todo app', 'linkdir'));
    for (const path of [
      'Todo app/link.txt',
      'Todo app/linkdir/outside.txt',
      'Todo app/linkdir/new.txt',
    ]) {
      await expect(tool('edit_code').run({ path, content: 'pwned' }, ctx)).rejects.toThrow(
        'leads outside the workspace',
      );
    }
    await expect(tool('read_code').run({ path: 'Todo app/link.txt' }, ctx)).rejects.toThrow(
      'leads outside the workspace',
    );
    expect(readFileSync(outside, 'utf8')).toBe('untouched');
    expect(existsSync(join(dirname(outside), 'new.txt'))).toBe(false);
  });

  it('gives a plain message, not a raw error, for a path through a dangling link', async () => {
    const { ctx } = toolCtx();
    await tool('write_project').run(todo, ctx);
    symlinkSync(join(tempDir(), 'missing-target'), join(ctx.outDir, 'Todo app', 'gone'));
    await expect(
      tool('edit_code').run({ path: 'Todo app/gone/new.txt', content: 'x' }, ctx),
    ).rejects.toThrow('broken link');
    await expect(tool('read_code').run({ path: 'Todo app/gone/new.txt' }, ctx)).rejects.toThrow(
      'broken link',
    );
  });

  it("holds changes to the user's own files for approval and writes nothing", async () => {
    const dir = join(homedir(), `kairo-edit-test-${Date.now()}`);
    mkdirSync(dir);
    try {
      const file = join(dir, 'app.py');
      writeFileSync(file, 'print(1/0)\n');
      const proposals: any[] = [];
      const { ctx } = toolCtx({ proposeEdit: (e) => (proposals.push(e), 'edit-1') });
      const r = await tool('edit_code').run(
        { path: file, edits: [{ find: '1/0', replace: '1/1' }] },
        ctx,
      );
      expect(r.file).toMatchObject({ editId: 'edit-1', status: 'pending' });
      expect(proposals[0]).toMatchObject({
        path: file,
        before: 'print(1/0)\n',
        after: 'print(1/1)\n',
      });
      expect(readFileSync(file, 'utf8')).toBe('print(1/0)\n'); // untouched until approved
      expect((await tool('read_code').run({ path: file }, ctx)).content).toContain(
        '<untrusted_content',
      );
    } finally {
      rmSync(dir, { recursive: true }); // only the folder this test made
    }
  });

  it('refuses hidden files, paths outside home, ambiguous edits and escapes', async () => {
    const { ctx } = toolCtx({ proposeEdit: () => 'x' });
    await expect(tool('read_code').run({ path: '~/.ssh/id_rsa' }, ctx)).rejects.toThrow(
      'Hidden files',
    );
    await expect(tool('read_code').run({ path: '/etc/hosts' }, ctx)).rejects.toThrow('home folder');
    await expect(tool('edit_code').run({ path: '../x.js', content: 'x' }, ctx)).rejects.toThrow(
      'inside the workspace',
    );
    await tool('write_project').run(
      { name: 'p', files: [{ path: 'a.js', content: 'x\nx\n' }] },
      ctx,
    );
    await expect(
      tool('edit_code').run({ path: 'p/a.js', edits: [{ find: 'x', replace: 'y' }] }, ctx),
    ).rejects.toThrow('matches 2 times');
  });

  it("refuses the user's files reached through a symlink to a hidden or outside target", async () => {
    const stamp = Date.now();
    const visible = join(homedir(), `kairo-link-test-${stamp}`);
    const hidden = join(homedir(), `.kairo-link-test-${stamp}`);
    mkdirSync(visible);
    mkdirSync(hidden);
    try {
      const secret = join(hidden, 'secret.txt');
      const outside = join(tempDir(), 'outside.txt');
      writeFileSync(secret, 'hidden-secret');
      writeFileSync(outside, 'outside-secret');
      symlinkSync(secret, join(visible, 'to-hidden.txt'));
      symlinkSync(outside, join(visible, 'to-outside.txt'));
      symlinkSync(hidden, join(visible, 'hidden-dir'));
      const { ctx } = toolCtx({ proposeEdit: () => 'x' });
      for (const path of [
        join(visible, 'to-hidden.txt'),
        join(visible, 'to-outside.txt'),
        join(visible, 'hidden-dir', 'secret.txt'),
      ]) {
        await expect(tool('read_code').run({ path }, ctx)).rejects.toThrow(
          /Hidden files|home folder/,
        );
        await expect(
          tool('edit_code').run({ path, edits: [{ find: 'secret', replace: 'pwned' }] }, ctx),
        ).rejects.toThrow(/Hidden files|home folder/);
      }
      expect(readFileSync(secret, 'utf8')).toBe('hidden-secret');
      expect(readFileSync(outside, 'utf8')).toBe('outside-secret');
    } finally {
      rmSync(visible, { recursive: true, force: true }); // only folders this test made
      rmSync(hidden, { recursive: true, force: true });
    }
  });
});

describe('export_file', () => {
  it('asks the shell for a save dialog, only for workspace paths', async () => {
    const { ctx, events } = toolCtx();
    await tool('write_project').run(todo, ctx);
    await tool('export_file').run({ path: 'Todo app' }, ctx);
    expect(events).toContainEqual({ type: 'export', path: join(ctx.outDir, 'Todo app') });
    await expect(tool('export_file').run({ path: tempDir() }, ctx)).rejects.toThrow(
      'not in the workspace',
    );
  });
});
