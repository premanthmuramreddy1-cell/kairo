// The owner's admin page: a dense instrument panel, plain DOM, no data in the HTML.
// Everything from devices (names, versions) is put in with textContent, never as HTML.
export const ADMIN_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Kairo control</title>
<style>
  :root { --bg:#16171a; --surface:#1d1e22; --raised:#26272c; --line:#33353b; --text:#ecebe8; --muted:#9d9c97;
          --accent:#8e97f2; --ok:#7cc79a; --warn:#e3b866; --danger:#ec8a7b; --s1:8px; --s2:16px; --s3:24px; }
  @media (prefers-color-scheme: light) { :root { --bg:#f6f7f9; --surface:#fff; --raised:#eef0f4; --line:#dfe2e8;
          --text:#1b1e24; --muted:#5d6470; --accent:#4f5bd5; --ok:#15803d; --warn:#b45309; --danger:#c2410c; } }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--text); font:15px/1.5 ui-sans-serif, -apple-system, "Segoe UI", sans-serif; }
  header { display:flex; align-items:center; gap:var(--s2); padding:var(--s2) var(--s3); border-bottom:1px solid var(--line); flex-wrap:wrap; }
  h1 { font-size:18px; margin:0; font-weight:600; }
  main { padding:var(--s3); max-width:1400px; margin:0 auto; }
  .stats { display:grid; grid-template-columns:repeat(auto-fit, minmax(130px, 1fr)); gap:1px; background:var(--line); border:1px solid var(--line); border-radius:10px; overflow:hidden; margin-bottom:var(--s3); }
  .stat { background:var(--surface); padding:var(--s2); }
  .stat b { display:block; font-size:28px; font-variant-numeric:tabular-nums; font-weight:600; }
  .stat span { color:var(--muted); font-size:13px; }
  .bar { display:flex; gap:var(--s1); align-items:center; flex-wrap:wrap; margin-bottom:var(--s2); }
  input, select, button { font:inherit; color:inherit; background:var(--raised); border:1px solid var(--line); border-radius:8px; padding:6px 10px; min-height:36px; }
  button { cursor:pointer; }
  button:focus-visible, input:focus-visible, select:focus-visible { outline:2px solid var(--accent); outline-offset:1px; }
  button.primary { background:var(--accent); color:#111; border-color:var(--accent); font-weight:600; }
  .wrap { overflow-x:auto; border:1px solid var(--line); border-radius:10px; }
  table { border-collapse:collapse; width:100%; min-width:960px; font-size:14px; }
  th, td { text-align:left; padding:8px 12px; border-bottom:1px solid var(--line); vertical-align:middle; }
  th { color:var(--muted); font-weight:600; font-size:12px; text-transform:uppercase; letter-spacing:.04em; background:var(--surface); position:sticky; top:0; }
  td.num { font-variant-numeric:tabular-nums; }
  code { font:12px ui-monospace, Menlo, monospace; color:var(--muted); }
  .pill { display:inline-block; padding:2px 8px; border-radius:999px; font-size:12px; font-weight:600; border:1px solid currentColor; }
  .s-active { color:var(--ok); } .s-restricted { color:var(--warn); } .s-banned { color:var(--danger); } .s-pending { color:var(--accent); }
  .acts { display:flex; gap:4px; flex-wrap:wrap; }
  .acts button { min-height:30px; padding:2px 8px; font-size:13px; }
  .muted { color:var(--muted); }
  #login { max-width:420px; margin:12vh auto; display:grid; gap:var(--s2); }
  #err { color:var(--danger); min-height:1.5em; }
  dialog { background:var(--surface); color:var(--text); border:1px solid var(--line); border-radius:12px; padding:var(--s3); width:min(460px, 92vw); }
  dialog label { display:grid; gap:4px; margin-bottom:var(--s2); font-size:13px; color:var(--muted); }
  dialog input, dialog textarea { width:100%; font:inherit; color:var(--text); background:var(--raised); border:1px solid var(--line); border-radius:8px; padding:8px; }
</style>
</head>
<body>
<header>
  <h1>Kairo control</h1>
  <span class="muted" id="updated"></span>
  <span style="flex:1"></span>
  <label class="muted"><input type="checkbox" id="approval"> New copies need my approval</label>
  <button id="logout" hidden>Sign out</button>
</header>
<main>
  <form id="login">
    <h2 style="margin:0">Sign in</h2>
    <p class="muted" style="margin:0">Paste the admin token the server was started with (KAIRO_ADMIN_TOKEN).</p>
    <input id="token" type="password" autocomplete="current-password" aria-label="Admin token" required>
    <button class="primary">Open the panel</button>
  </form>
  <section id="panel" hidden>
    <div class="stats" id="stats"></div>
    <div class="bar">
      <input id="q" type="search" placeholder="Search name, id, version" aria-label="Search devices">
      <select id="filter" aria-label="Show">
        <option value="">All devices</option><option value="active">Allowed</option><option value="restricted">Restricted</option>
        <option value="banned">Banned</option><option value="pending">Waiting for approval</option>
      </select>
      <span class="muted" id="shown"></span>
    </div>
    <div class="wrap"><table>
      <thead><tr><th>Device</th><th>Status</th><th>System</th><th>Version</th><th>Last seen</th><th>First seen</th><th>Check-ins</th><th>Limit / note</th><th>Actions</th></tr></thead>
      <tbody id="rows"></tbody>
    </table></div>
  </section>
  <p id="err" role="alert"></p>
</main>
<dialog id="edit">
  <form method="dialog" id="editForm">
    <h2 style="margin-top:0" id="editTitle">Restrict</h2>
    <label>Messages a day (empty = no limit)<input id="limit" type="number" min="0" max="10000" step="1"></label>
    <label>Message shown to them<textarea id="message" rows="3" maxlength="300"></textarea></label>
    <label>Your note (only you see it)<input id="note" maxlength="200"></label>
    <div class="acts"><button value="save" class="primary">Save</button><button value="cancel">Cancel</button></div>
  </form>
</dialog>
<script src="/admin/app.js"></script>
</body>
</html>`;

export const ADMIN_JS = `(() => {
  const $ = (id) => document.getElementById(id);
  const KEY = 'kairo-admin-token';
  let data = null;
  const call = async (path, init = {}) => {
    const res = await fetch(path, { ...init, headers: { ...(init.body ? { 'content-type': 'application/json' } : {}), authorization: 'Bearer ' + sessionStorage.getItem(KEY) } });
    const body = await res.json().catch(() => ({}));
    if (res.status === 401) { sessionStorage.removeItem(KEY); show(false); }
    if (!res.ok) throw new Error(body.error || ('Request failed: ' + res.status));
    return body;
  };
  const ago = (ms) => {
    const s = Math.round((Date.now() - ms) / 1000);
    if (s < 90) return 'just now';
    if (s < 5400) return Math.round(s / 60) + ' min ago';
    if (s < 129600) return Math.round(s / 3600) + ' h ago';
    return Math.round(s / 86400) + ' days ago';
  };
  const el = (tag, text, cls) => { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (cls) e.className = cls; return e; };
  const LABEL = { active: 'Allowed', restricted: 'Restricted', banned: 'Banned', pending: 'Waiting' };
  function show(signedIn) { $('login').hidden = signedIn; $('panel').hidden = !signedIn; $('logout').hidden = !signedIn; }
  async function load() {
    try {
      data = await call('/admin/api/devices');
      $('err').textContent = '';
      render();
    } catch (e) { $('err').textContent = e.message; }
  }
  function render() {
    const c = data.counts;
    const stats = $('stats'); stats.replaceChildren();
    [['Devices', c.total], ['Used today', c.today], ['Used this week', c.week], ['Allowed', c.active], ['Restricted', c.restricted], ['Banned', c.banned], ['Waiting', c.pending]]
      .forEach(([k, v]) => { const s = el('div', undefined, 'stat'); s.append(el('b', String(v)), el('span', k)); stats.append(s); });
    $('approval').checked = data.settings.approval;
    $('updated').textContent = 'Updated ' + new Date().toLocaleTimeString();
    const q = $('q').value.trim().toLowerCase(), f = $('filter').value;
    const list = data.devices.filter((d) => (!f || d.status === f) && (!q || [d.name, d.id, d.version, d.platform, d.note || ''].join(' ').toLowerCase().includes(q)));
    $('shown').textContent = list.length + ' shown';
    const rows = $('rows'); rows.replaceChildren();
    if (!list.length) { const tr = el('tr'); const td = el('td', data.devices.length ? 'No device matches.' : 'No copy of Kairo has checked in yet.', 'muted'); td.colSpan = 9; tr.append(td); rows.append(tr); }
    for (const d of list) {
      const tr = el('tr');
      const who = el('td'); who.append(el('div', d.name || 'Unnamed'), el('code', d.id.slice(0, 8)));
      const st = el('td'); st.append(el('span', LABEL[d.status], 'pill s-' + d.status));
      const lim = el('td', [d.status === 'restricted' ? (d.dailyLimit === undefined ? 'no limit' : d.dailyLimit + '/day') : '', d.note || ''].filter(Boolean).join(' · ') || '—', 'muted');
      const acts = el('td'); const box = el('div', undefined, 'acts');
      const act = (label, fn) => { const b = el('button', label); b.onclick = fn; box.append(b); };
      if (d.status !== 'active') act(d.status === 'pending' ? 'Approve' : 'Allow', () => set(d, { status: 'active', message: '' }));
      act('Restrict…', () => edit(d));
      if (d.status !== 'banned') act('Ban', () => { if (confirm('Ban ' + (d.name || d.id.slice(0, 8)) + '? Their Kairo stops working at its next check-in (within 30 minutes or on restart).')) set(d, { status: 'banned' }); });
      if (d.status !== 'banned') act('Forget', () => { if (confirm('Forget this device? If it checks in again it shows up as new.')) call('/admin/api/devices/' + d.id, { method: 'DELETE' }).then(load, (e) => ($('err').textContent = e.message)); });
      acts.append(box);
      tr.append(who, st, el('td', d.platform), el('td', d.version), el('td', ago(d.lastSeen)), el('td', new Date(d.firstSeen).toLocaleDateString()), el('td', String(d.checkins), 'num'), lim, acts);
      rows.append(tr);
    }
  }
  function set(d, patch) { call('/admin/api/devices/' + d.id, { method: 'PATCH', body: JSON.stringify(patch) }).then(load, (e) => ($('err').textContent = e.message)); }
  function edit(d) {
    $('editTitle').textContent = 'Restrict ' + (d.name || d.id.slice(0, 8));
    $('limit').value = d.dailyLimit ?? ''; $('message').value = d.message || ''; $('note').value = d.note || '';
    $('edit').showModal();
    $('edit').onclose = () => {
      if ($('edit').returnValue !== 'save') return;
      set(d, { status: 'restricted', dailyLimit: $('limit').value === '' ? null : Number($('limit').value), message: $('message').value, note: $('note').value });
    };
  }
  $('login').onsubmit = (e) => { e.preventDefault(); sessionStorage.setItem(KEY, $('token').value.trim()); $('token').value = ''; show(true); load(); };
  $('logout').onclick = () => { sessionStorage.removeItem(KEY); show(false); };
  $('q').oninput = () => data && render();
  $('filter').onchange = () => data && render();
  $('approval').onchange = (e) => call('/admin/api/settings', { method: 'PUT', body: JSON.stringify({ approval: e.target.checked }) }).then(load, (err) => ($('err').textContent = err.message));
  if (sessionStorage.getItem(KEY)) { show(true); load(); }
  setInterval(() => { if (!$('panel').hidden && document.visibilityState === 'visible') load(); }, 30000);
})();`;
