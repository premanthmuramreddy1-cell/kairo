import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TOOLS, selectTools } from '@kairo/core';
import { toolCtx } from './helpers';

const tool = (name: string) => TOOLS.find((t) => t.name === name)!;
const question = (over: Record<string, unknown> = {}) => ({
  q: 'Which normal form removes partial dependencies?',
  options: ['1NF', '2NF', '3NF', 'BCNF'],
  answer: 1,
  why: '2NF removes partial dependencies on a composite key.',
  ...over,
});
const base = { title: 'DBMS unit 2', flashcards: [{ front: 'Atomicity', back: 'All or nothing' }] };

describe('study_pack validation', () => {
  it('rejects a missing title and an empty pack', async () => {
    const { ctx } = toolCtx();
    await expect(tool('study_pack').run({ flashcards: base.flashcards }, ctx)).rejects.toThrow('title');
    await expect(tool('study_pack').run({ title: 'Empty' }, ctx)).rejects.toThrow('at least one');
  });

  it('rejects a question without exactly four options', async () => {
    const { ctx } = toolCtx();
    const args = { title: 'T', questions: [question({ options: ['a', 'b', 'c'] })] };
    await expect(tool('study_pack').run(args, ctx)).rejects.toThrow('exactly 4');
  });

  it('rejects duplicate options, ignoring case', async () => {
    const { ctx } = toolCtx();
    const args = { title: 'T', questions: [question({ options: ['x', 'X ', 'y', 'z'] })] };
    await expect(tool('study_pack').run(args, ctx)).rejects.toThrow('duplicate options');
  });

  it('rejects an answer index outside 0-3 or given as text', async () => {
    const { ctx } = toolCtx();
    await expect(
      tool('study_pack').run({ title: 'T', questions: [question({ answer: 4 })] }, ctx),
    ).rejects.toThrow('index (0-3)');
    await expect(
      tool('study_pack').run({ title: 'T', questions: [question({ answer: '1' })] }, ctx),
    ).rejects.toThrow('index (0-3)');
  });

  it('rejects empty fields in questions, cards and notes', async () => {
    const { ctx } = toolCtx();
    await expect(
      tool('study_pack').run({ title: 'T', questions: [question({ why: '  ' })] }, ctx),
    ).rejects.toThrow('short why');
    await expect(
      tool('study_pack').run({ title: 'T', flashcards: [{ front: 'a', back: '' }] }, ctx),
    ).rejects.toThrow('front and back');
    await expect(
      tool('study_pack').run({ title: 'T', notes: [{ heading: 'H', points: ['ok', ''] }] }, ctx),
    ).rejects.toThrow('none may be empty');
  });
});

describe('study_pack output', () => {
  it('writes one offline HTML file with every note, card and question', async () => {
    const { ctx } = toolCtx();
    const res = await tool('study_pack').run(
      {
        ...base,
        notes: [{ heading: 'Transactions', points: ['ACID properties', 'Commit ends a transaction'] }],
        questions: [question()],
      },
      ctx,
    );
    expect(res.file).toMatchObject({ kind: 'html', name: 'study-dbms-unit-2.html' });
    const html = readFileSync(res.file!.path, 'utf8');
    expect(html).toContain('Transactions');
    expect(html).toContain('Commit ends a transaction');
    expect(html).toContain('Atomicity');
    expect(html).toContain('All or nothing');
    expect(html).toContain('Which normal form removes partial dependencies?');
    expect(html).toContain('2NF removes partial dependencies on a composite key.');
    expect(html).toContain('role="tablist"');
    expect(html).toContain('localStorage');
  });

  it('marks the correct option in data and keeps the page away from any web link', async () => {
    const { ctx } = toolCtx();
    const res = await tool('study_pack').run(
      {
        title: 'Links',
        notes: [{ heading: 'See', points: ['Read https://example.com/docs and http://a.test'] }],
        questions: [question()],
      },
      ctx,
    );
    const html = readFileSync(res.file!.path, 'utf8');
    expect(html).not.toMatch(/https?:\/\//i);
    expect(html).toContain('data-answer="1"');
  });

  it('escapes HTML in model content', async () => {
    const { ctx } = toolCtx();
    const res = await tool('study_pack').run(
      { title: 'Escape', flashcards: [{ front: '<img src=x onerror=alert(1)>', back: 'a & "b"' }] },
      ctx,
    );
    const html = readFileSync(res.file!.path, 'utf8');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('a &amp; &quot;b&quot;');
  });
});

describe('study_pack routing', () => {
  it('is registered and sent only for study words', () => {
    expect(TOOLS.map((t) => t.name)).toContain('study_pack');
    const names = (req: string) => selectTools(TOOLS, req, []).map((t) => t.name);
    expect(names('make flashcards for my exam on cells')).toContain('study_pack');
    expect(names('quiz me on photosynthesis')).toContain('study_pack');
    expect(names('help me revise chapter 4')).toContain('study_pack');
    expect(names('what is photosynthesis?')).not.toContain('study_pack');
  });
});

describe('study_pack page behaviour in markup', () => {
  const build = async (args: Record<string, unknown>) => {
    const { ctx } = toolCtx();
    const res = await tool('study_pack').run(args, ctx);
    return readFileSync(res.file!.path, 'utf8');
  };
  const printBlock = (html: string) => html.slice(html.indexOf('@media print'), html.indexOf('@media print') + 600);

  it('keeps flashcard text visible when printed and hides only the grade buttons', async () => {
    const print = printBlock(await build({ ...base, questions: [question()] }));
    expect(print).toMatch(/\.grade[^}]*display: none !important/);
    expect(print).not.toMatch(/\.flip[^}]*display: none/);
    expect(print).toContain('.face.front { display: block !important; }');
    expect(print).toContain('.face.back { display: block !important; }');
  });

  it('gives the flip button no aria-label so its visible text is the accessible name', async () => {
    const html = await build(base);
    expect(html).not.toContain('aria-label="Flip card');
    expect(html).toMatch(/<button class="flip"[^>]*>\s*<span class="face front">/);
  });

  it('builds a tab per section with matching panels and hides all but the first', async () => {
    const html = await build({ ...base, notes: [{ heading: 'N', points: ['p'] }], questions: [question()] });
    expect(html).toContain('role="tablist"');
    expect(html).toContain('aria-controls="panel-notes"');
    expect(html).toContain('id="panel-notes"');
    expect(html).toMatch(/id="panel-cards"[^>]* hidden>/);
    expect(html).toMatch(/id="panel-quiz"[^>]* hidden>/);
    expect(html).not.toMatch(/id="panel-notes"[^>]* hidden>/);
    expect(html).toContain("e.key !== 'ArrowRight'");
  });

  it('starts a new card on the 1-day step so the first Know schedules one day', async () => {
    const html = await build(base);
    expect(html).toContain('{ step: -1, due: 0 }');
    expect(html).toContain('s.step = -1;');
  });

  it('gives two packs with the same title separate progress keys', async () => {
    const slug = (h: string) => /data-slug="([^"]+)"/.exec(h)![1];
    const a = slug(await build(base));
    const b = slug(await build(base));
    expect(a).not.toBe(b);
    expect(a).toMatch(/^dbms-unit-2-[0-9a-f]{8}$/);
  });

  it('scores a quiz from the stored answer index and shows why only after a wrong answer', async () => {
    const html = await build({ title: 'Q', questions: [question()] });
    expect(html).toContain('data-answer="1"');
    expect(html).toContain('Score: ');
    expect(html).toContain("if (!ok) form.querySelector('.why').hidden = false;");
  });
});
