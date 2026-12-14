// Sign-up and log-in that already work, shipped into any app that asks for them, so a model never has
// to write its own. Accounts live in the browser (passwords stored only as salted PBKDF2 hashes).
export const AUTH_KIT = `(() => {
const USERS = 'kairo.users', SESSION = 'kairo.session';
const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const hex = (bytes) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
async function digest(password, salt) {
  const text = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', text.encode(password), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: text.encode(salt), iterations: 100000, hash: 'SHA-256' }, key, 256));
}
const css = '.kx{position:fixed;inset:0;z-index:9999;display:grid;place-items:center;padding:20px;background:radial-gradient(900px 600px at 20% 0%,#2b2a6b,transparent),radial-gradient(700px 500px at 100% 100%,#5b2150,transparent),#0b0d17;font:16px/1.4 system-ui,sans-serif;color:#eef}' +
  '.kx form{width:min(380px,100%);background:#ffffff10;border:1px solid #ffffff22;border-radius:20px;padding:30px;backdrop-filter:blur(14px);box-shadow:0 30px 80px #0008}.kx h1{margin:0 0 4px;font-size:26px}.kx p{margin:0 0 18px;opacity:.7;font-size:14px}' +
  '.kx label{display:block;margin:12px 0 4px;font-size:13px;opacity:.85}.kx input{width:100%;box-sizing:border-box;padding:12px 14px;border-radius:12px;border:1px solid #ffffff2e;background:#0006;color:#fff;font:inherit}.kx input:focus{outline:2px solid #8ab4ff}' +
  '.kx button{width:100%;margin-top:18px;padding:13px;border:0;border-radius:12px;font:700 16px system-ui;cursor:pointer;background:linear-gradient(90deg,#8ab4ff,#d39bff);color:#14122a}.kx button:disabled{opacity:.6}' +
  '.kx button.kx-switch{background:none;color:#cfd8ff;font-weight:500;font-size:14px;margin-top:8px}.kx .kx-error{color:#ff9a9a;opacity:1;min-height:20px;margin:10px 0 0}' +
  '.kx-out{position:fixed;top:12px;right:12px;z-index:9998;padding:8px 14px;border-radius:999px;border:1px solid #ffffff33;background:#000a;color:#fff;font:600 13px system-ui;cursor:pointer}';
let options = {}, screen, chip;
const current = () => { const email = read(SESSION, null); const u = email && read(USERS, {})[email]; return u ? { name: u.name, email } : null; };
function enter() {
  screen?.remove(); screen = null;
  chip?.remove();
  chip = document.createElement('button');
  chip.className = 'kx-out'; chip.type = 'button'; chip.textContent = 'Log out · ' + current().name;
  chip.onclick = () => window.Kairo.logout();
  document.body.append(chip);
  options.onIn?.(current());
}
function show(mode) {
  screen?.remove();
  const up = mode === 'up';
  screen = document.createElement('div');
  screen.className = 'kx';
  screen.innerHTML = '<form novalidate><h1></h1><p></p>' + (up ? '<label for="kx-name">Name</label><input id="kx-name" autocomplete="name">' : '') +
    '<label for="kx-email">Email</label><input id="kx-email" type="email" autocomplete="email"><label for="kx-pass">Password</label><input id="kx-pass" type="password" autocomplete="' + (up ? 'new-password' : 'current-password') + '">' +
    '<p class="kx-error" role="alert"></p><button type="submit">' + (up ? 'Create account' : 'Log in') + '</button><button type="button" class="kx-switch">' + (up ? 'I already have an account' : 'Create a new account') + '</button></form>';
  screen.querySelector('h1').textContent = options.title || document.title;
  screen.querySelector('p').textContent = up ? 'Create your account. It stays in this browser.' : 'Welcome back.';
  screen.querySelector('.kx-switch').onclick = () => show(up ? 'in' : 'up');
  const form = screen.querySelector('form'), error = screen.querySelector('.kx-error'), submit = form.querySelector('[type=submit]');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const value = (id) => screen.querySelector(id)?.value.trim() ?? '';
    const email = value('#kx-email').toLowerCase(), password = screen.querySelector('#kx-pass').value, name = value('#kx-name');
    error.textContent = '';
    if (up && !name) return (error.textContent = 'Enter your name.');
    if (!/^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$/.test(email)) return (error.textContent = 'Enter a valid email address.');
    if (password.length < 8) return (error.textContent = 'Use a password of at least 8 characters.');
    submit.disabled = true;
    try {
      const users = read(USERS, {});
      if (up) {
        if (users[email]) return (error.textContent = 'There is already an account with this email. Log in instead.');
        const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
        users[email] = { name, salt, hash: await digest(password, salt) };
        localStorage.setItem(USERS, JSON.stringify(users));
      } else if (!users[email] || users[email].hash !== await digest(password, users[email].salt)) {
        return (error.textContent = 'Wrong email or password.');
      }
      localStorage.setItem(SESSION, JSON.stringify(email));
      enter();
    } catch {
      error.textContent = 'Could not sign you in here. Open the page with Preview and try again.';
    } finally {
      submit.disabled = false;
    }
  };
  document.body.append(screen);
  screen.querySelector('input').focus();
}
window.Kairo = window.Kairo || {};
window.Kairo.user = current;
window.Kairo.auth = (opts = {}) => {
  options = opts;
  if (!document.querySelector('style[data-kx]')) { const style = document.createElement('style'); style.dataset.kx = ''; style.textContent = css; document.head.append(style); }
  current() ? enter() : show(Object.keys(read(USERS, {})).length ? 'in' : 'up');
};
window.Kairo.logout = () => { localStorage.removeItem(SESSION); chip?.remove(); options.onOut?.(); show('in'); };
})();
`;
