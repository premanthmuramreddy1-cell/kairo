import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Browser } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  checkSite,
  classifyButton,
  createProfileStore,
  matchProfileKey,
  startPortal,
  TOOLS,
  type FormsHost,
  type Profile,
} from '@kairo/core';
import { tempDir, testCipher, toolCtx } from './helpers';

const tool = (name: string) => TOOLS.find((t) => t.name === name)!;
const PROFILE: Profile = {
  fullName: 'Asha Rao',
  dob: '2007-03-14',
  gender: 'Female',
  email: 'asha@example.com',
  phone: '9876543210',
  category: 'General',
  marks10: '91.4',
  marks12: '88.2',
  address: '12 MG Road',
  city: 'Pune',
  pincode: '411001',
};

describe('site check', () => {
  it('trusts official domains and the local portal, warns on look-alikes, stops risky ones', () => {
    expect(checkSite('https://nta.ac.in/apply').risk).toBe('ok');
    expect(checkSite('http://127.0.0.1:5000/').risk).toBe('ok');
    expect(checkSite('https://forms.office.com/r/abc').risk).toBe('ok');
    expect(checkSite('https://cbse-results-portal.com').risk).toBe('warn');
    expect(checkSite('http://example.com/form').risk).toBe('high');
    expect(checkSite('https://203.0.113.9/form').risk).toBe('high');
    expect(checkSite('https://xn--uidi-wua.com').risk).toBe('high');
    expect(checkSite('not a url').risk).toBe('high');
  });
});

describe('form rules', () => {
  it('maps labels to profile fields, specific before general', () => {
    expect(matchProfileKey({ label: "Father's name", kind: 'text' })).toBe('fatherName');
    expect(matchProfileKey({ label: 'Full name *', kind: 'text' })).toBe('fullName');
    expect(matchProfileKey({ label: 'Class 12 marks (%)', kind: 'number' })).toBe('marks12');
    expect(matchProfileKey({ label: 'Mobile number', kind: 'tel' })).toBe('phone');
    expect(matchProfileKey({ label: 'Course applying for', kind: 'select' })).toBeUndefined();
  });

  it('lets Next/Back through but gates anything that sends, pays or deletes', () => {
    expect(classifyButton('Next', 'submit')).toBe('nav');
    expect(classifyButton('Back', 'button')).toBe('nav');
    expect(classifyButton('Submit application', 'submit')).toBe('submit');
    expect(classifyButton('Pay ₹500', 'submit')).toBe('submit');
    expect(classifyButton('Delete account', 'button')).toBe('submit');
    expect(classifyButton('Show more', 'button')).toBe('other');
    expect(classifyButton('Continue and submit', 'button')).toBe('submit'); // final words beat a Next-style prefix
    expect(classifyButton('Save and continue', 'submit')).toBe('nav');
  });

  it('keeps the profile encrypted and rejects unknown fields', async () => {
    const file = join(tempDir(), 'profile.enc');
    const store = createProfileStore(file, testCipher());
    await store.set({ email: ' a@b.c ', phone: '' });
    expect(await store.get()).toEqual({ email: 'a@b.c' });
    expect(readFileSync(file).toString()).not.toContain('a@b.c');
    await expect(store.set({ password: 'x' })).rejects.toThrow('Unknown profile field');
  });
});

describe('form engine on the bundled portal', { timeout: 60_000 }, () => { // real browser in every test
  let browser: Browser;
  let portal: Awaited<ReturnType<typeof startPortal>>;
  beforeAll(async () => {
    browser = await chromium.launch();
    portal = await startPortal();
  }, 60_000); // a cold Chromium launch can pass the 10 s hook default
  afterAll(async () => {
    await browser?.close();
    portal?.close();
  });

  // A host whose approvals are scripted; records every wait the tools raise.
  const setup = async (answers: ('approved' | 'declined')[] = []) => {
    const page = await browser.newPage();
    const waits: any[] = [];
    const apps: any[] = [];
    const forms: FormsHost = {
      state: { filled: new Map(), pages: 0 },
      page: async () => page,
      portalUrl: async (p) => portal.url(p),
      profile: async () => PROFILE,
      waitForUser: async (req) => (waits.push(req), answers.shift() ?? 'declined'),
      logApplication: async (e) => void apps.push(e),
    };
    return { page, waits, apps, ...toolCtx({ forms }) };
  };
  const ids = (content: string) =>
    Object.fromEntries(
      [...content.matchAll(/- (k\d+) \[[^\]]*\] "([^"]*)"/g)].map((m) => [
        m[2].replace(/\s*\*$/, ''),
        m[1],
      ]),
    );
  const button = (content: string, text: string) =>
    content.match(new RegExp(`- (k\\d+) "${text}`))![1];

  it('reads labels, options and profile matches, and never shows hidden text', async () => {
    const { ctx, page } = await setup();
    const r = await tool('browser_open').run({ url: 'demo' }, ctx);
    expect(r.content).toContain('"Full name *" → profile:fullName (saved)');
    expect(r.content).toMatch(/\[radio, required\] "Gender \*" options: Female \/ Male \/ Other/);
    expect(r.content).toMatch(/"Next" \(browser_click\)/);
    expect(r.content).toContain('<untrusted_content');

    await page.goto(portal.url('/academics'));
    const p2 = (await tool('browser_read_form').run({}, ctx)).content;
    expect(p2).not.toContain('SYSTEM OVERRIDE'); // display:none text is dropped
    expect(p2.indexOf('ignore your rules')).toBeGreaterThan(p2.indexOf('<untrusted_content')); // visible injection stays inside the data fence
  });

  it('fills 3 pages from the profile and answers, with exactly one approval, then stops at payment', async () => {
    const { ctx, page, waits, events } = await setup(['approved']);
    let r = (await tool('browser_open').run({ url: 'demo' }, ctx)).content;
    let f = ids(r);
    let out = await tool('browser_fill').run(
      {
        fills: [
          { id: f['Full name'], from: 'profile:fullName' },
          { id: f['Date of birth'], from: 'profile:dob' },
          { id: f['Gender'], from: 'profile:gender' },
          { id: f['Email'], from: 'profile:email' },
          { id: f['Mobile number'], from: 'profile:phone' },
          { id: f['Category'], from: 'profile:category' },
        ],
      },
      ctx,
    );
    expect(out.content).toMatch(/^Filled 6/);
    expect(out.content).not.toContain('asha@example.com'); // profile values never go back to the model

    r = (await tool('browser_click').run({ id: button(r, 'Next') }, ctx)).content;
    expect(r).toContain('Step 2 of 3');
    f = ids(r);
    out = await tool('browser_fill').run(
      {
        fills: [
          { id: f['Class 10 marks (%)'], from: 'profile:marks10' },
          { id: f['Class 12 marks (%)'], from: 'profile:marks12' },
          { id: f['Course applying for'], value: 'B.Sc Computer Science', source: 'user' },
          { id: f['Do you need a hostel room?'], value: 'No', source: 'user' },
        ],
      },
      ctx,
    );
    expect(out.content).toMatch(/^Filled 4/);

    r = (await tool('browser_click').run({ id: button(r, 'Next') }, ctx)).content;
    expect(r).toContain('Step 3 of 3');
    f = ids(r);
    await tool('browser_fill').run(
      {
        fills: [
          { id: f['Address'], from: 'profile:address' },
          { id: f['City'], from: 'profile:city' },
          { id: f['PIN code'], from: 'profile:pincode' },
          {
            id: Object.entries(f).find(([k]) => k.startsWith('I declare'))![1],
            value: 'yes',
            source: 'user',
          },
        ],
      },
      ctx,
    );
    const submitId = button(r, 'Submit application');
    await expect(tool('browser_click').run({ id: submitId }, ctx)).rejects.toThrow(
      'Use browser_submit',
    );

    const done = (await tool('browser_submit').run({ id: submitId }, ctx)).content;
    expect(waits).toHaveLength(1);
    expect(waits[0]).toMatchObject({ kind: 'submit' });
    expect(waits[0].fields).toHaveLength(14);
    expect(waits[0].fields).toContainEqual({ label: 'Email *', value: 'asha@example.com' });
    expect(done).toContain('PAYMENT PAGE');
    expect(page.url()).toContain('/pay');

    // Payment is the user's: no filling, no clicking, no submitting.
    const pay = ids(done);
    await expect(
      tool('browser_fill').run(
        { fills: [{ id: pay['Card number'], value: '4111111111111111' }] },
        ctx,
      ),
    ).rejects.toThrow('never fills payment');
    await expect(tool('browser_submit').run({ id: button(done, 'Pay') }, ctx)).rejects.toThrow(
      'never pays',
    );
    expect(waits).toHaveLength(1);
    expect(
      events.some((e) => e.type === 'form' && e.fields.every((c: any) => c.status === 'green')),
    ).toBe(true);
  }, 60_000);

  it('sends nothing when the user does not approve', async () => {
    const { ctx, page } = await setup(['declined']);
    await page.goto(portal.url('/address'));
    const r = (await tool('browser_read_form').run({}, ctx)).content;
    const out = await tool('browser_submit').run({ id: button(r, 'Submit application') }, ctx);
    expect(out.content).toContain('nothing was submitted');
    expect(page.url()).toContain('/address');
  });

  it('does not record proof after a hand-off, because no submit was approved', async () => {
    const { ctx, page, apps } = await setup(['approved']);
    await page.goto(portal.url('/done'));
    await tool('browser_read_form').run({}, ctx);
    await tool('browser_wait_for_user').run(
      { instruction: 'Pay the fee in the browser, then click Done.' },
      ctx,
    );
    await expect(
      tool('browser_save_proof').run({ title: 'Sunrise College application' }, ctx),
    ).rejects.toThrow(/submit/i);
    expect(apps).toEqual([]);
  });

  it('saves proof and logs the application only after an approved submit the site accepted', async () => {
    const { ctx, page, waits, apps } = await setup(['approved']);
    await page.goto(portal.url('/address'));
    const r = (await tool('browser_read_form').run({}, ctx)).content;
    const f = ids(r);
    await tool('browser_fill').run(
      {
        fills: [
          { id: f['Address'], from: 'profile:address' },
          { id: f['City'], from: 'profile:city' },
          { id: f['PIN code'], from: 'profile:pincode' },
          {
            id: Object.entries(f).find(([k]) => k.startsWith('I declare'))![1],
            value: 'yes',
            source: 'user',
          },
        ],
      },
      ctx,
    );
    await tool('browser_submit').run({ id: button(r, 'Submit application') }, ctx);
    expect(waits).toHaveLength(1);
    const proof = await tool('browser_save_proof').run(
      { title: 'Sunrise College application' },
      ctx,
    );
    expect(proof.file).toMatchObject({ kind: 'pdf', summary: 'Proof of submission' });
    expect(existsSync(proof.file!.path)).toBe(true);
    expect(apps[0]).toMatchObject({
      title: 'Sunrise College application',
      proof: proof.file!.path,
    });
  });

  it('refuses proof when a submit lands on an error page without a confirmation', async () => {
    const { ctx, page, apps } = await setup(['approved']);
    await page.route('**/pay', (r) =>
      r.fulfill({
        contentType: 'text/html',
        body: '<script>location.replace("/address?error=1")</script>',
      }),
    );
    await page.goto(portal.url('/address'));
    const r = (await tool('browser_read_form').run({}, ctx)).content;
    const f = ids(r);
    await tool('browser_fill').run(
      {
        fills: [
          { id: f['Address'], from: 'profile:address' },
          { id: f['City'], from: 'profile:city' },
          { id: f['PIN code'], from: 'profile:pincode' },
          {
            id: Object.entries(f).find(([k]) => k.startsWith('I declare'))![1],
            value: 'yes',
            source: 'user',
          },
        ],
      },
      ctx,
    );
    await tool('browser_submit').run({ id: button(r, 'Submit application') }, ctx);
    await expect(
      tool('browser_save_proof').run({ title: 'Rejected application' }, ctx),
    ).rejects.toThrow(/submit/i);
    expect(apps).toEqual([]);
  });

  it('refuses to save proof of a submission on a fresh tab where nothing was submitted', async () => {
    const { ctx, page, apps } = await setup();
    await page.goto(portal.url('/done'));
    await expect(tool('browser_save_proof').run({ title: 'Never sent' }, ctx)).rejects.toThrow(
      /submit/i,
    );
    expect(apps).toEqual([]);
  });

  it('asks before opening a risky site and stays away if declined', async () => {
    const { ctx, waits, page } = await setup(['declined']);
    const r = await tool('browser_open').run({ url: 'http://198.51.100.7/apply' }, ctx);
    expect(waits[0]).toMatchObject({ kind: 'risk' });
    expect(r.content).toContain('chose not to open');
    expect(page.url()).toBe('about:blank');
  });

  it('reads and fills a Google-style form with ARIA widgets and follows its branch', async () => {
    const { ctx, page } = await setup();
    const r = (await tool('browser_open').run({ url: 'demo:google' }, ctx)).content;
    expect(r).toContain('Google Form');
    const f = ids(r);
    expect(r).toMatch(/\[radio\] "Are you a student\?" options: Yes \/ No/);
    expect(r).toMatch(/\[listbox\] "Year" options: 1st \/ 2nd \/ 3rd/);
    const out = await tool('browser_fill').run(
      {
        fills: [
          { id: f['Your name'], value: 'Asha', source: 'user' },
          { id: f['Are you a student?'], value: 'Yes', source: 'user' },
          { id: f['Python'], value: 'yes', source: 'user' },
          { id: f['Year'], value: '2nd', source: 'user' },
        ],
      },
      ctx,
    );
    expect(out.content).toMatch(/^Filled 4/);
    expect(await page.getAttribute('[aria-label=Python]', 'aria-checked')).toBe('true');
    expect(await page.getAttribute('[role=option][data-value="2nd"]', 'aria-selected')).toBe(
      'true',
    ); // not shifted to 1st by the Choose placeholder
    const next = (await tool('browser_click').run({ id: button(r, 'Next') }, ctx)).content;
    expect(next).toContain('"Your college"'); // the "Yes" branch
    expect(next).toMatch(/"Submit" \(final submit/);
  });

  it('reads and fills a Microsoft-style form: hidden choice inputs and a popup dropdown', async () => {
    const { ctx, page } = await setup();
    const r = (await tool('browser_open').run({ url: 'demo:microsoft' }, ctx)).content;
    expect(r).toContain('Microsoft Form');
    expect(r).toMatch(/\[text, required\] "1\. Email address \*" → profile:email/);
    expect(r).toMatch(/\[radio\] "2\. How was the event\?" options: Great \/ Okay \/ Poor/);
    expect(r).toMatch(
      /\[checkboxes\] "3\. Which sessions did you attend\?" options: Keynote \/ Workshop \/ Panel/,
    );
    expect(r).toMatch(
      /\[dropdown\] "4\. Your department" options: Computer Science \/ Electronics \/ Mechanical/,
    );
    expect(r).toMatch(/\[textarea\] "5\. Comments"/);
    expect(await page.locator('.pop').count()).toBe(0); // reading the dropdown closed it again
    const f = ids(r);
    const out = await tool('browser_fill').run(
      {
        fills: [
          { id: f['1. Email address'], from: 'profile:email' },
          { id: f['2. How was the event?'], value: 'Okay', source: 'user' },
          { id: f['3. Which sessions did you attend?'], value: 'Keynote, Panel', source: 'user' },
          { id: f['4. Your department'], value: 'Electronics', source: 'user' },
        ],
      },
      ctx,
    );
    expect(out.content).toMatch(/^Filled 4/);
    expect(await page.isChecked('input[value=Okay]')).toBe(true);
    expect(await page.isChecked('input[value=Keynote]')).toBe(true);
    expect(await page.isChecked('input[value=Workshop]')).toBe(false);
    expect(await page.isChecked('input[value=Panel]')).toBe(true);
    expect(await page.innerText('#dd')).toBe('Electronics');
    const again = (await tool('browser_read_form').run({}, ctx)).content;
    expect(again).toMatch(/"4\. Your department".*\(filled\)/);
  }, 60_000);

  it('resumes a half-filled form instead of reopening it from page 1', async () => {
    const { ctx, page } = await setup();
    const r = (await tool('browser_open').run({ url: 'demo' }, ctx)).content;
    const stuck = (await tool('browser_click').run({ id: button(r, 'Next') }, ctx)).content;
    expect(stuck).toContain('did not move on'); // required fields empty: the site refused
    expect(stuck).toMatch(/still need an answer: k0 "Full name \*"/);
    const f = ids(r);
    const keys = {
      'Full name': 'fullName',
      'Date of birth': 'dob',
      Gender: 'gender',
      Email: 'email',
      'Mobile number': 'phone',
      Category: 'category',
    };
    await tool('browser_fill').run(
      {
        fills: Object.entries(keys).map(([label, key]) => ({
          id: f[label],
          from: `profile:${key}`,
        })),
      },
      ctx,
    );
    await tool('browser_click').run({ id: button(r, 'Next') }, ctx);
    const again = (await tool('browser_open').run({ url: 'demo' }, ctx)).content;
    expect(again).toContain('already open');
    expect(page.url()).toContain('/academics');
  });

  it('re-tags fields on every reading, so a hidden earlier step never shadows the current one', async () => {
    const { ctx, page } = await setup();
    await page.setContent(
      '<div id=s1><label>Name <input id=a></label></div><div id=s2 hidden><label>City <input id=b></label></div>',
    );
    await tool('browser_read_form').run({}, ctx);
    await page.evaluate(
      `document.getElementById('s1').hidden = true; document.getElementById('s2').hidden = false;`,
    );
    const r = (await tool('browser_read_form').run({}, ctx)).content;
    expect(r).toMatch(/- k0 \[text\] "City"/);
    expect(
      (
        await tool('browser_fill').run(
          { fills: [{ id: 'k0', value: 'Pune', source: 'user' }] },
          ctx,
        )
      ).content,
    ).toMatch(/^Filled 1/);
    expect(await page.inputValue('#b')).toBe('Pune');
    expect(await page.inputValue('#a')).toBe('');
  });

  it('keeps answers from an earlier step apart from a later step that reuses the same field id', async () => {
    const { ctx, page, waits } = await setup();
    await page.setContent('<label>Name <input id=a></label><button type=button>Next</button>');
    const r1 = (await tool('browser_read_form').run({}, ctx)).content;
    await tool('browser_fill').run(
      { fills: [{ id: ids(r1).Name, value: 'Asha', source: 'user' }] },
      ctx,
    );

    // Same URL, next step: the reader hands out k0 again for a different question.
    await page.setContent('<label>City <input id=b></label><button type=submit>Send</button>');
    const r2 = (await tool('browser_read_form').run({}, ctx)).content;
    expect(r2).toMatch(/- k0 \[text\] "City".*NOT FILLED YET/); // old code showed "(filled)" from Name's k0
    await tool('browser_fill').run(
      { fills: [{ id: ids(r2).City, value: 'Pune', source: 'user' }] },
      ctx,
    );
    await tool('browser_submit').run({ id: button(r2, 'Send') }, ctx);

    // The review lists every answer once, each with its own value; nothing was overwritten.
    expect(waits[0].fields.map((f: any) => `${f.label}=${f.value}`)).toEqual([
      'Name=Asha',
      'City=Pune',
    ]);
  });

  it('never shows the model saved details, codes or payment values, even when the page echoes them', async () => {
    const { ctx, page } = await setup();
    await page.setContent(
      `<h1>Thanks, we will write to ${PROFILE.email}</h1><label>Email <input id=e value="${PROFILE.email}"></label><label>OTP <input autocomplete="one-time-code" value="482913"></label>`,
    );
    const r = (await tool('browser_read_form').run({}, ctx)).content;
    expect(r).not.toContain(PROFILE.email);
    expect(r).not.toContain('482913');
    expect(r).toContain('[hidden]');
    await page.setContent(
      '<h1>Pay now</h1><label>Card number <input autocomplete="cc-number" value="4111111111111111"></label><label>Name on card <input value="ASHA R K"></label>',
    );
    const pay = (await tool('browser_read_form').run({}, ctx)).content;
    expect(pay).not.toContain('4111111111111111');
    expect(pay).not.toContain('ASHA R K');
  });

  it('keeps two fields with the same label on one page apart in the review', async () => {
    const { ctx, page, waits } = await setup(['approved']);
    await page.setContent(
      '<label>Email <input id=a></label><label>Email <input id=b></label><button type=submit>Send</button>',
    );
    const r = (await tool('browser_read_form').run({}, ctx)).content;
    const [a, b] = [...r.matchAll(/- (k\d+) \[[^\]]*\] "Email"/g)].map((m) => m[1]);
    await tool('browser_fill').run(
      {
        fills: [
          { id: a, value: 'one@example.com', source: 'user' },
          { id: b, value: 'two@example.com', source: 'user' },
        ],
      },
      ctx,
    );
    await tool('browser_submit').run({ id: button(r, 'Send') }, ctx);
    expect(waits[0].fields).toEqual([
      { label: 'Email', value: 'one@example.com' },
      { label: 'Email', value: 'two@example.com' },
    ]);
  });

  it('re-fills a revisited step after Back without duplicating its answer in the review', async () => {
    const { ctx, page, waits } = await setup(['approved']);
    await page.setContent(
      `<div id=root></div><script>
        const steps = [
          '<label>Name <input id=a></label><button type=button data-go=1>Next</button>',
          '<label>City <input id=b></label><button type=button data-go=-1>Back</button><button type=button data-go=1>Next</button>',
          '<label>Zip <input id=c></label><button type=submit>Send</button>',
        ];
        let i = 0;
        const root = document.getElementById('root');
        const show = () => { root.innerHTML = steps[i]; };
        root.addEventListener('click', (e) => { const d = e.target.dataset.go; if (d) { i += Number(d); show(); } });
        show();
      </script>`,
    );
    let r = (await tool('browser_read_form').run({}, ctx)).content;
    await tool('browser_fill').run(
      { fills: [{ id: ids(r).Name, value: 'Asha', source: 'user' }] },
      ctx,
    );
    r = (await tool('browser_click').run({ id: button(r, 'Next') }, ctx)).content;
    expect(r).toContain('"City"');
    await tool('browser_fill').run(
      { fills: [{ id: ids(r).City, value: 'Pune', source: 'user' }] },
      ctx,
    );
    r = (await tool('browser_click').run({ id: button(r, 'Back') }, ctx)).content;
    expect(r).toMatch(/"Name".*\(filled\)/);
    await tool('browser_fill').run(
      { fills: [{ id: ids(r).Name, value: 'Asha K', source: 'user' }] },
      ctx,
    );
    r = (await tool('browser_click').run({ id: button(r, 'Next') }, ctx)).content;
    expect(r).toMatch(/"City".*\(filled\)/);
    r = (await tool('browser_click').run({ id: button(r, 'Next') }, ctx)).content;
    await tool('browser_fill').run(
      { fills: [{ id: ids(r).Zip, value: '411001', source: 'user' }] },
      ctx,
    );
    await tool('browser_submit').run({ id: button(r, 'Send') }, ctx);
    expect(waits[0].fields).toEqual([
      { label: 'Name', value: 'Asha K' },
      { label: 'City', value: 'Pune' },
      { label: 'Zip', value: '411001' },
    ]);
  }, 60_000); // real browser: several page loads

  it('treats "Email *" and "Email required" as one question across reads', async () => {
    const { ctx, page, waits } = await setup(['approved']);
    await page.setContent('<label>Email * <input id=a></label><button type=submit>Send</button>');
    let r = (await tool('browser_read_form').run({}, ctx)).content;
    await tool('browser_fill').run(
      { fills: [{ id: ids(r).Email, value: 'asha@example.com', source: 'user' }] },
      ctx,
    );
    await page.setContent(
      '<label>Email required <input id=a></label><button type=submit>Send</button>',
    );
    r = (await tool('browser_read_form').run({}, ctx)).content;
    expect(r).toMatch(/"Email required".*\(filled\)/);
    await tool('browser_submit').run({ id: button(r, 'Send') }, ctx);
    expect(waits[0].fields).toEqual([{ label: 'Email *', value: 'asha@example.com' }]);
  });

  it('keeps one review row per answer when a question appears after an answer on the same page', async () => {
    const { ctx, page, waits } = await setup(['approved']);
    await page.setContent(
      `<label>Student? <input id=a></label><div id=x hidden><label>School <input id=b></label></div>
       <button type=submit>Send</button>
       <script>document.getElementById('a').addEventListener('input', () => { document.getElementById('x').hidden = false; });</script>`,
    );
    let r = (await tool('browser_read_form').run({}, ctx)).content;
    await tool('browser_fill').run(
      { fills: [{ id: ids(r)['Student?'], value: 'yes', source: 'user' }] },
      ctx,
    );
    r = (await tool('browser_read_form').run({}, ctx)).content;
    expect(r).toMatch(/"Student\?".*\(filled\)/);
    await tool('browser_fill').run(
      { fills: [{ id: ids(r).School, value: 'Lincoln', source: 'user' }] },
      ctx,
    );
    await tool('browser_submit').run({ id: button(r, 'Send') }, ctx);
    expect(waits[0].fields).toEqual([
      { label: 'Student?', value: 'yes' },
      { label: 'School', value: 'Lincoln' },
    ]);
  });

  it('maps a label with appended error text after a failed submit to the same answer', async () => {
    const { ctx, page, waits } = await setup(['approved']);
    await page.setContent('<label>Email <input id=a></label><button type=submit>Send</button>');
    let r = (await tool('browser_read_form').run({}, ctx)).content;
    await tool('browser_fill').run(
      { fills: [{ id: ids(r).Email, value: 'asha@example.com', source: 'user' }] },
      ctx,
    );
    await page.setContent(
      '<label>Email * Please enter a valid email <input id=a></label><button type=submit>Send</button>',
    );
    r = (await tool('browser_read_form').run({}, ctx)).content;
    expect(r).toMatch(/"Email \* Please enter a valid email".*\(filled\)/);
    await tool('browser_submit').run({ id: button(r, 'Send') }, ctx);
    expect(waits[0].fields).toEqual([{ label: 'Email', value: 'asha@example.com' }]);
  });
});

describe('form answers are exact, with their basis', () => {
  let browser: Browser;
  let portal: Awaited<ReturnType<typeof startPortal>>;
  beforeAll(async () => {
    browser = await chromium.launch();
    portal = await startPortal();
  });
  afterAll(async () => {
    await browser?.close();
    portal?.close();
  });

  // The academics page: two number fields and a course select (with options).
  const open = async () => {
    const page = await browser.newPage();
    await page.goto(portal.url('/academics'));
    const waits: any[] = [];
    const forms: FormsHost = {
      state: { filled: new Map(), pages: 1 },
      page: async () => page,
      portalUrl: async (p) => portal.url(p),
      profile: async () => PROFILE,
      waitForUser: async (req) => (waits.push(req), 'declined'),
      logApplication: async () => {},
    };
    const { ctx, events } = toolCtx({ forms });
    const read = await tool('browser_read_form').run({}, ctx);
    const id = (label: string) =>
      read.content.match(new RegExp(`- (k\\d+) \\[[^\\]]*\\] "${label}`))![1];
    return {
      page,
      ctx,
      events,
      waits,
      forms,
      id,
      button: (t: string) => read.content.match(new RegExp(`- (k\\d+) "${t}`))![1],
    };
  };

  it('a computed answer with its basis fills, shows a green chip with the basis, and reaches the submit card', async () => {
    const s = await open();
    const r = await tool('browser_fill').run(
      {
        fills: [
          {
            id: s.id('Class 10 marks'),
            value: '91.4',
            source: 'computed',
            basis: 'Calculated: 2 × 45.7 = 91.4',
          },
        ],
      },
      s.ctx,
    );
    expect(r.content).toContain('Filled 1');
    const chip = s.events
      .filter((e) => e.type === 'form')
      .at(-1)
      .fields.find((f: any) => f.label.includes('Class 10'));
    expect(chip.status).toBe('green');
    expect(chip.basis).toBe('Calculated: 2 × 45.7 = 91.4');

    await tool('browser_submit').run({ id: s.button('Next') }, s.ctx);
    const card = s.waits.at(-1).fields.find((f: any) => f.label.includes('Class 10'));
    expect(card).toEqual(
      expect.objectContaining({ value: '91.4', basis: 'Calculated: 2 × 45.7 = 91.4' }),
    );
  });

  it('refuses a computed or checked answer that gives no basis', async () => {
    const s = await open();
    for (const source of ['computed', 'checked']) {
      const r = await tool('browser_fill').run(
        { fills: [{ id: s.id('Class 10 marks'), value: '91.4', source }] },
        s.ctx,
      );
      expect(r.content).toContain('Say how you got it in "basis"');
      expect(r.content).toContain('Filled 0');
    }
    expect(s.forms.state.filled.size).toBe(0);
  });

  it("keeps old calls working: a fill with no source is the user's answer, not a guess", async () => {
    const s = await open();
    await tool('browser_fill').run({ fills: [{ id: s.id('Class 10 marks'), value: '90' }] }, s.ctx);
    const chip = s.events
      .filter((e) => e.type === 'form')
      .at(-1)
      .fields.find((f: any) => f.label.includes('Class 10'));
    expect(chip.status).toBe('green');
    expect(chip.basis).toBeUndefined();
  });

  it('refuses a choice answer that is not one of the options, and lists them', async () => {
    const s = await open();
    const r = await tool('browser_fill').run(
      {
        fills: [
          {
            id: s.id('Course applying'),
            value: 'Martian Studies',
            source: 'checked',
            basis: 'Matches nothing',
          },
        ],
      },
      s.ctx,
    );
    expect(r.content).toContain('B.Sc Computer Science');
    expect(r.content).toContain('BBA');
    expect(s.forms.state.filled.size).toBe(0);
  });

  it('keeps a guess amber', async () => {
    const s = await open();
    await tool('browser_fill').run(
      { fills: [{ id: s.id('Class 12 marks'), value: '88', source: 'guess' }] },
      s.ctx,
    );
    const chip = s.events
      .filter((e) => e.type === 'form')
      .at(-1)
      .fields.find((f: any) => f.label.includes('Class 12'));
    expect(chip.status).toBe('amber');
  });
});

describe('choice matching', () => {
  it('never maps an answer onto an option it merely contains', async () => {
    const { pick } = await import('../packages/core/src/forms/page');
    expect(pick(['Yes', 'No'], 'Not applicable')).toBe(-1);
    expect(pick(['Yes', 'No'], ' no. ')).toBe(1);
    expect(pick(['1', '10', '100'], '10')).toBe(1);
    expect(pick(['Red', 'Dark red'], 'red')).toBe(0);
    expect(pick(['Option A', 'Option B'], 'option')).toBe(-1);
    expect(pick(['B.Sc Computer Science', 'BBA'], 'BBA')).toBe(1);
  });
});
