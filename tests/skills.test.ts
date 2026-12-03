import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createKairo, createSkills, TOOLS, type KairoEvent } from '@kairo/core';
import { buildServer } from '../apps/web/src/server.ts';
import { modelReply, tempDir, testCipher, toolCtx } from './helpers';

const tool = (name: string) => TOOLS.find((t) => t.name === name)!;
const STEPS =
  '1. Open {portal link}\n2. Fill name and roll number from the profile\n3. Ask before submitting';

describe('Skill Forge', () => {
  it('saves, updates by name, loads and removes skills, encrypted on disk', async () => {
    const file = join(tempDir(), 'skills.enc');
    const cipher = testCipher();
    const skills = createSkills({ file, cipher });
    const { skill } = await skills.save('Hostel leave form', 'Apply for hostel leave', STEPS);
    expect(readFileSync(file).toString()).not.toContain('roll number');
    const again = await skills.save(
      '  hostel LEAVE form ',
      'Apply for leave (v2)',
      STEPS + '\n4. Save proof',
    );
    expect(again).toMatchObject({
      updated: true,
      skill: { id: skill.id, description: 'Apply for leave (v2)' },
    });
    // A fresh store reads the same file back.
    const reopened = createSkills({ file, cipher });
    expect((await reopened.get('hostel leave form')).instructions).toContain('Save proof');
    expect(await reopened.list()).toHaveLength(1);
    await reopened.remove(skill.id);
    await expect(reopened.remove(skill.id)).rejects.toThrow('already gone');
    await expect(reopened.get('Hostel leave form')).rejects.toThrow('No skills are saved yet');
  });

  it('refuses secrets, empty steps and huge skills, in plain words', async () => {
    const skills = createSkills({ file: join(tempDir(), 's.enc'), cipher: testCipher() });
    await expect(skills.save('Login', 'x', 'Type password: hunter22 then go')).rejects.toThrow(
      'never keep secrets',
    );
    await expect(skills.save('Key', 'x', 'Use gsk_abcdefghijklmnopqrstu')).rejects.toThrow(
      'never keep secrets',
    );
    // GitHub token formats: fine-grained PAT, classic PAT, OAuth user/server/refresh tokens.
    const ghTokens = [
      `github_pat_${'a1B2c3D4e5F6g7H8i9J0'.repeat(4)}_x`, // 82 chars after the prefix
      'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
      'gho_abcdefghijklmnopqrstuvwxyz0123456789',
      'ghu_abcdefghijklmnopqrstuvwxyz0123456789',
      'ghs_abcdefghijklmnopqrstuvwxyz0123456789',
      'ghr_abcdefghijklmnopqrstuvwxyz0123456789',
    ];
    for (const token of ghTokens) {
      await expect(skills.save('Repo', 'x', `Clone with ${token} then push`)).rejects.toThrow(
        'never keep secrets',
      );
      await expect(skills.save('Code', 'x', `const t = "${token}";`)).rejects.toThrow(
        'never keep secrets',
      );
      await expect(skills.save('Start', 'x', `${token}\nthen push`)).rejects.toThrow(
        'never keep secrets',
      );
    }
    // Negative cases: ordinary words and short prefixes are not credentials.
    await expect(
      skills.save('Ghost', 'x', 'Ghost_town_plan and gh_notes, then github_pat_ is a prefix word'),
    ).resolves.toMatchObject({ skill: { name: 'Ghost' } });
    await expect(skills.save('Empty', 'x', '  ')).rejects.toThrow('Write the steps');
    await expect(skills.save(' ', 'x', 'steps')).rejects.toThrow('short name');
    await expect(skills.save('Big', 'x', 'a'.repeat(9000))).rejects.toThrow('under 8000');
    // A blank for the password is fine.
    await expect(
      skills.save('Login', 'x', 'Ask the user for {password} and type it'),
    ).resolves.toBeTruthy();
  });

  it('save_skill and use_skill work through tools, and use_skill names the saved ones when missing', async () => {
    const skills = createSkills({ file: join(tempDir(), 's.enc'), cipher: testCipher() });
    const { ctx } = toolCtx({ skills });
    const saved = await tool('save_skill').run(
      { name: 'Lab report', description: 'Weekly lab report', instructions: STEPS },
      ctx,
    );
    expect(saved.content).toContain('Saved the skill "Lab report"');
    expect((await tool('use_skill').run({ name: 'lab report' }, ctx)).content).toContain(
      '1. Open {portal link}',
    );
    await expect(tool('use_skill').run({ name: 'Nope' }, ctx)).rejects.toThrow(
      'Saved skills: Lab report',
    );
  });

  it('lists saved skills in the system prompt and timestamps every step for the Time-Travel Log', async () => {
    const bodies: any[] = [];
    const replies = [
      modelReply({
        calls: [
          [
            'save_skill',
            { name: 'Lab report', description: 'Weekly lab report', instructions: STEPS },
          ],
        ],
      }),
      modelReply({ content: 'Saved it as a skill.' }),
      modelReply({ content: 'On it.' }),
    ];
    let i = 0;
    const fetch = vi.fn(
      async (_url: string, init: any) => (bodies.push(JSON.parse(init.body)), replies[i++]),
    );
    const kairo = createKairo({
      dataDir: tempDir(),
      outRoot: tempDir(),
      cipher: testCipher(),
      fetch: fetch as any,
      background: false,
    });
    try {
      await kairo.setKey('groq', 'groq-key');
      const done = () =>
        new Promise<void>((r) => {
          const off = kairo.onEvent((e) => e.type === 'done' && (off(), r()));
        });
      let d = done();
      const { threadId } = await kairo.send(null, 'Remember how to write my lab report as a skill');
      await d;
      expect(bodies[0].messages[0].content).toContain('No skills are saved yet');
      expect((await kairo.listSkills()).map((s) => s.name)).toEqual(['Lab report']);

      d = done();
      await kairo.send(threadId, 'Do my lab report');
      await d;
      expect(bodies[2].messages[0].content).toContain('"Lab report" (Weekly lab report)');

      const steps = (await kairo.getThread(threadId))!.messages[1].steps as KairoEvent[];
      expect(steps.length).toBeGreaterThan(2);
      expect(steps.every((s) => typeof s.at === 'number')).toBe(true);
    } finally {
      await kairo.close();
    }
  });

  it('web shell lists and removes skills with the token', async () => {
    const app = buildServer(
      't0ken',
      createKairo({
        dataDir: tempDir(),
        outRoot: tempDir(),
        cipher: testCipher(),
        background: false,
      }),
    );
    const auth = { 'x-kairo-token': 't0ken' };
    expect((await app.inject({ url: '/api/skills' })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/skills', headers: auth })).json()).toEqual([]);
    const gone = await app.inject({
      method: 'POST',
      url: '/api/skills/nope/remove',
      headers: auth,
      payload: {},
    });
    expect(gone.json()).toEqual({ error: 'That skill is already gone.' });
  });
});
