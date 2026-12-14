// The engine every Kairo game is built on: screens, input, sound and effects are done here once and done
// well, so the model only has to write what makes its game different. Shipped into the project as kit.js.
export const GAME_KIT = String.raw`/* Kairo game kit */
(() => {
const W = 960, H = 540;
const css = ` + '`' + String.raw`*{box-sizing:border-box;margin:0;padding:0}html,body{height:100%;background:#05060f;overflow:hidden;font-family:ui-rounded,"SF Pro Rounded",Nunito,system-ui,sans-serif;color:#fff;touch-action:none;user-select:none}
body{display:grid;place-items:center;background:radial-gradient(900px 600px at 70% -10%,#3b2a7a55,transparent),radial-gradient(800px 600px at 0 110%,#0e7a8055,transparent),#05060f}
#wrap{position:relative;width:min(100vw,177.78vh);aspect-ratio:16/9;border-radius:18px;overflow:hidden;box-shadow:0 30px 80px #000a,0 0 0 1px #ffffff14}
canvas{width:100%;height:100%;display:block}
.hud{position:absolute;left:18px;right:18px;top:14px;display:flex;justify-content:space-between;font-weight:800;font-size:clamp(13px,2.2vw,22px);text-shadow:0 2px 10px #000a;pointer-events:none}
.hud span{background:#0006;backdrop-filter:blur(8px);border:1px solid #ffffff22;border-radius:999px;padding:.3em .9em}
.screen{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2.2%;text-align:center;padding:5%;background:#05060fb8;backdrop-filter:blur(10px);animation:fade .35s ease}
.screen h1{font-size:clamp(28px,6.5vw,68px);letter-spacing:-.02em;background:linear-gradient(100deg,#ffd76a,#ff6ec7 45%,#6ee7ff);-webkit-background-clip:text;background-clip:text;color:transparent;animation:pop .6s cubic-bezier(.2,1.6,.4,1)}
.screen p{font-size:clamp(12px,1.8vw,19px);opacity:.85;max-width:640px;line-height:1.5}
.screen button{margin-top:2%;font:800 clamp(14px,2vw,22px) inherit;font-family:inherit;color:#100a24;background:linear-gradient(100deg,#ffd76a,#ff8fb1);border:0;border-radius:999px;padding:.7em 2.2em;cursor:pointer;box-shadow:0 10px 30px #ff6ec755;transition:transform .15s;animation:pulse 1.8s infinite}
.screen button:hover{transform:scale(1.07)}
kbd{border:1px solid #ffffff44;border-bottom-width:3px;border-radius:6px;padding:.05em .5em;font:700 .85em ui-monospace,monospace}
.pad{position:absolute;bottom:14px;display:none;gap:10px}.pad.l{left:14px}.pad.r{right:14px}
.pad button{width:64px;height:64px;border-radius:50%;border:1px solid #fff5;background:#fff2;color:#fff;font-size:24px}
@media (pointer:coarse){.pad{display:flex}}
@keyframes fade{from{opacity:0}}@keyframes pop{from{transform:scale(.6);opacity:0}}@keyframes pulse{50%{box-shadow:0 10px 46px #ff6ec7aa}}` + '`' + String.raw`;
const KEYS = {ArrowLeft:'left',a:'left',ArrowRight:'right',d:'right',ArrowUp:'up',w:'up',ArrowDown:'down',s:'down',' ':'jump',Enter:'action',x:'action',j:'action'};
let audio;
const tone = (f, d, type = 'square', v = .06, to) => { try { audio = audio || new AudioContext(); const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime; o.type = type; o.frequency.setValueAtTime(f, t); if (to) o.frequency.exponentialRampToValueAtTime(to, t + d); g.gain.setValueAtTime(v, t); g.gain.exponentialRampToValueAtTime(.001, t + d); o.connect(g).connect(audio.destination); o.start(); o.stop(t + d); } catch (e) {} };
const SOUNDS = {jump:() => tone(280,.18,'square',.05,620), coin:() => { tone(880,.08); setTimeout(() => tone(1320,.14), 70); }, hit:() => tone(180,.3,'sawtooth',.08,50), shoot:() => tone(720,.1,'square',.04,160), win:() => [523,659,784,1046].forEach((f,i) => setTimeout(() => tone(f,.2,'triangle',.08), i*110)), lose:() => [392,311,233].forEach((f,i) => setTimeout(() => tone(f,.25,'sawtooth',.06), i*140)), click:() => tone(600,.05)};

window.Kit = {
  W, H,
  rand: (a, b) => a + Math.random() * (b - a),
  pick: (list) => list[Math.floor(Math.random() * list.length)],
  clamp: (v, a, b) => Math.max(a, Math.min(b, v)),
  lerp: (a, b, t) => a + (b - a) * t,
  randInt: (a, b) => Math.floor(a + Math.random() * (b - a + 1)),
  chance: (p) => Math.random() < p,
  angle: (a, b) => Math.atan2(b.y - a.y, b.x - a.x),
  hsl: (h, s = 80, l = 60, a = 1) => 'hsla(' + h + ',' + (s <= 1 ? s * 100 : s) + '%,' + (l <= 1 ? l * 100 : l) + '%,' + a + ')',
  overlap: (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y,
  // Platform collision, one direction at a time. Hand-written versions treat the floor as a wall and
  // throw the hero to the end of the level. The 1px margin keeps the floor from counting as one.
  move(body, solids, dt) {
    body.onGround = false;
    body.x += body.vx * dt;
    for (const s of solids) if (body.vx && this.overlap(body, s) && body.y + body.h - s.y > 1 && s.y + s.h - body.y > 1) { body.x = body.vx > 0 ? s.x - body.w : s.x + s.w; body.vx = 0; }
    body.y += body.vy * dt;
    for (const s of solids) if (this.overlap(body, s)) { if (body.vy >= 0) { body.y = s.y - body.h; body.onGround = true; } else body.y = s.y + s.h; body.vy = 0; }
  },
  dist: (a, b) => Math.hypot(a.x - b.x, a.y - b.y),
  rect(ctx, x, y, w, h, color, r = 8) { ctx.fillStyle = color; ctx.beginPath(); ctx.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2)); ctx.fill(); },
  circle(ctx, x, y, r, color) { ctx.fillStyle = color; ctx.beginPath(); ctx.arc(x, y, Math.max(0, r), 0, 7); ctx.fill(); },
  glow(ctx, color, blur, draw) { ctx.save(); ctx.shadowColor = color; ctx.shadowBlur = blur; draw(); ctx.restore(); },
  text(ctx, str, x, y, size = 24, color = '#fff', align = 'center') { ctx.fillStyle = color; ctx.font = '800 ' + size + 'px ui-rounded,system-ui,sans-serif'; ctx.textAlign = align; ctx.textBaseline = 'middle'; ctx.fillText(str, x, y); },
  gradient(ctx, colors, x = 0, y = 0, x2 = 0, y2 = H) { const g = ctx.createLinearGradient(x, y, x2, y2); colors.forEach((c, i) => g.addColorStop(i / Math.max(1, colors.length - 1), c)); return g; },
  // Layered night sky or hills that scroll with the camera.
  backdrop(ctx, t, camera = 0, palette = ['#0b1030','#2a1b5c','#ff7a8a']) {
    ctx.fillStyle = this.gradient(ctx, palette); ctx.fillRect(0, 0, W, H);
    for (let i = 0; i < 70; i++) { const x = ((i * 137.5 - camera * .08) % W + W) % W, y = (i * 61.8) % (H * .6); ctx.globalAlpha = .35 + .35 * Math.sin(t * 2 + i); this.circle(ctx, x, y, i % 7 ? 1.3 : 2.4, '#fff'); }
    ctx.globalAlpha = 1;
    [[.2, 380, '#1a1546', 70], [.45, 430, '#120f34', 50]].forEach(([speed, base, color, amp]) => { ctx.fillStyle = color; ctx.beginPath(); ctx.moveTo(0, H); for (let x = 0; x <= W; x += 16) { const wx = x + camera * speed; ctx.lineTo(x, base + Math.sin(wx / 160) * amp * .6 + Math.sin(wx / 67) * amp * .25); } ctx.lineTo(W, H); ctx.fill(); });
  },
  game(def) {
    const style = document.createElement('style'); style.textContent = css; document.head.append(style);
    const wrap = document.createElement('div'); wrap.id = 'wrap';
    const canvas = document.createElement('canvas'); wrap.append(canvas); document.body.append(wrap);
    const ctx = canvas.getContext('2d');
    const dpr = Math.min(2, window.devicePixelRatio || 1); canvas.width = W * dpr; canvas.height = H * dpr;
    const hud = document.createElement('div'); hud.className = 'hud'; wrap.append(hud);
    const held = new Set(), tapped = new Set();
    let particles = [], texts = [], shake = 0, state = 'title', screen, last = 0, hudText = '';
    const store = 'best:' + (def.title || document.title);
    let clock = 0, safeUntil = 0;
    // Feel, added to every game: music, glow, hit-stop, combos, level banners.
    let flash = 0, freeze = 0, fade = 0, combo = 0, lastAdd = -9, comboAge = 9, bannerAge = 9, shownLevel = 1, nextNote = 0, step = 0, muted = false;
    const glow = document.createElement('canvas'); glow.width = 240; glow.height = 135; const gx = glow.getContext('2d');
    const seed = [...(def.title || 'game')].reduce((n, c) => n + c.charCodeAt(0), 0);
    const root = [110, 123.47, 130.81, 146.83][seed % 4], tempo = .17 + (seed % 3) * .02;
    const music = () => {
      if (muted || clock < nextNote) return;
      nextNote = clock + tempo;
      const chord = [0, -4, -9, -2][Math.floor(step / 8) % 4];
      const note = (semi) => root * Math.pow(2, (chord + semi) / 12);
      if (step % 4 === 0) tone(note(0), tempo * 3, 'triangle', .035);
      tone(note([12, 19, 24, 27, 24, 19, 15, 19][(step + seed) % 8]), tempo * .9, 'sine', .016);
      step++;
    };
    function feel(dt) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      // bright things bleed light
      gx.clearRect(0, 0, 240, 135); gx.filter = 'brightness(.75) contrast(1.8) blur(3px)'; gx.drawImage(canvas, 0, 0, 240, 135);
      ctx.globalCompositeOperation = 'screen'; ctx.globalAlpha = .28; ctx.drawImage(glow, 0, 0, W, H);
      ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
      const edge = ctx.createRadialGradient(W / 2, H / 2, H * .45, W / 2, H / 2, W * .65); edge.addColorStop(0, 'rgba(0,0,0,0)'); edge.addColorStop(1, 'rgba(0,0,0,.38)');
      ctx.fillStyle = edge; ctx.fillRect(0, 0, W, H);
      if (flash > 0) { ctx.fillStyle = 'rgba(255,40,80,' + flash * .35 + ')'; ctx.fillRect(0, 0, W, H); flash -= dt * 3.5; }
      if (combo >= 3 && comboAge < 1.2) { comboAge += dt; ctx.globalAlpha = Math.max(0, 1 - comboAge / 1.2); Kit.text(ctx, 'COMBO ×' + combo, W / 2, 92, 30 + Math.min(combo, 10) * 2 - Math.min(comboAge, .15) * 40, '#ffd76a'); ctx.globalAlpha = 1; }
      if (bannerAge < 1.6) { bannerAge += dt; const slide = Math.max(0, 1 - bannerAge * 4); ctx.globalAlpha = Math.max(0, Math.min(1, (1.6 - bannerAge) * 2)); ctx.fillStyle = 'rgba(8,6,24,.6)'; ctx.fillRect(0, H / 2 - 48, W, 96); Kit.text(ctx, 'LEVEL ' + shownLevel, W / 2 + slide * W, H / 2, 54, '#6ee7ff'); ctx.globalAlpha = 1; }
      if (fade > 0) { ctx.fillStyle = 'rgba(5,6,15,' + fade + ')'; ctx.fillRect(0, 0, W, H); fade -= dt * 2.5; }
    }
    const g = {
      W, H, ctx, time: 0, score: 0, lives: def.lives ?? 3, level: 1, camera: 0, mouse: { x: W / 2, y: H / 2, down: false },
      best: Number(localStorage.getItem(store) || 0),
      key: (name) => held.has(name),
      pressed: (name) => tapped.has(name),
      sound: (name) => SOUNDS[name] && SOUNDS[name](),
      shake: (n = 8) => { shake = Math.max(shake, n); },
      burst(x, y, color = '#ffd76a', n = 16, speed = 220) { for (let i = 0; i < n; i++) { const a = Math.random() * 6.28, v = speed * (.3 + Math.random()); particles.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 60, life: .5 + Math.random() * .4, age: 0, color, r: 2 + Math.random() * 4 }); } },
      float(x, y, str, color = '#fff') { texts.push({ x, y, str, color, age: 0 }); },
      add(points) {
        this.score += points;
        combo = clock - lastAdd < 2 ? combo + 1 : 1; lastAdd = clock;
        if (combo >= 3) { comboAge = 0; tone(440 + Math.min(combo, 12) * 70, .08, 'triangle', .05); }
      },
      hurt() { if (clock < safeUntil) return true; safeUntil = clock + 1.2; flash = 1; freeze = .09; combo = 0; this.lives--; this.sound('hit'); this.shake(14); if (this.lives <= 0) this.over(); return this.lives > 0; },
      over(message = 'Game over') { finish('over', message); },
      win(message = 'You win!') { finish('win', message); },
    };
    const save = () => { if (g.score > g.best) { g.best = g.score; localStorage.setItem(store, g.best); } };
    function show(html, button, run) {
      screen?.remove(); screen = document.createElement('div'); screen.className = 'screen'; screen.innerHTML = html + '<button>' + button + '</button>'; wrap.append(screen);
      screen.querySelector('button').onclick = run; screen.querySelector('button').focus();
    }
    function start() { safeUntil = 0; flash = freeze = combo = 0; fade = 1; shownLevel = 1; comboAge = bannerAge = 9; lastAdd = -9; Object.assign(g, { score: 0, lives: def.lives ?? 3, level: 1, time: 0, camera: 0 }); particles = []; texts = []; shake = 0; def.setup?.(g); screen?.remove(); screen = null; state = 'play'; g.sound('click'); }
    function finish(kind, message) { if (state !== 'play') return; state = kind; save(); g.sound(kind === 'win' ? 'win' : 'lose'); if (kind === 'win') for (let i = 0; i < 6; i++) g.burst(Math.random() * W, Math.random() * H * .6, Kit.pick(['#ffd76a','#ff6ec7','#6ee7ff']), 30, 300);
      setTimeout(() => show('<h1>' + message + '</h1><p>Score <b>' + g.score + '</b> · Best <b>' + g.best + '</b></p>', 'Play again', start), 500); }
    function pause() { if (state === 'play') { state = 'pause'; show('<h1>Paused</h1><p><kbd>P</kbd> resume · <kbd>R</kbd> restart</p>', 'Resume', resume); } else if (state === 'pause') resume(); }
    function resume() { screen?.remove(); screen = null; state = 'play'; }
    const down = (name) => { if (!held.has(name)) tapped.add(name); held.add(name); };
    addEventListener('keydown', (e) => { const k = e.key.length === 1 ? e.key.toLowerCase() : e.key; if (KEYS[k] || k === ' ') e.preventDefault(); if (k === 'm') { muted = !muted; return; } if (k === 'p' || k === 'Escape') return pause(); if (k === 'r' && state !== 'title') return start(); if ((k === 'Enter' || k === ' ') && (state === 'title' || state === 'over' || state === 'win')) { e.preventDefault(); return start(); } if (KEYS[k]) { down(KEYS[k]); if (k === 'ArrowUp' || k === 'w') down('jump'); if (k === ' ') down('up'); } });
    addEventListener('keyup', (e) => { const k = e.key.length === 1 ? e.key.toLowerCase() : e.key; if (KEYS[k]) { held.delete(KEYS[k]); if (k === 'ArrowUp' || k === 'w') held.delete('jump'); if (k === ' ') held.delete('up'); } });
    addEventListener('blur', () => { held.clear(); if (state === 'play') pause(); });
    const point = (e) => { const r = canvas.getBoundingClientRect(); g.mouse.x = (e.clientX - r.left) / r.width * W; g.mouse.y = (e.clientY - r.top) / r.height * H; };
    canvas.addEventListener('pointerdown', (e) => { point(e); g.mouse.down = true; down('action'); tapped.add('click'); });
    addEventListener('pointermove', point); addEventListener('pointerup', () => { g.mouse.down = false; held.delete('action'); });
    const pad = (side, buttons) => { const el = document.createElement('div'); el.className = 'pad ' + side; buttons.forEach(([label, name]) => { const b = document.createElement('button'); b.textContent = label; b.onpointerdown = (e) => { e.preventDefault(); down(name); }; b.onpointerup = b.onpointerleave = () => held.delete(name); el.append(b); }); wrap.append(el); };
    pad('l', [['◀','left'],['▶','right']]); pad('r', [['▲','jump'],['●','action']]);
    def.setup?.(g);
    show('<h1>' + (def.title || 'Game') + '</h1><p>' + (def.instructions || '') + '</p><p><kbd>←</kbd> <kbd>→</kbd> move · <kbd>Space</kbd> jump · <kbd>P</kbd> pause · <kbd>R</kbd> restart · <kbd>M</kbd> music' + (g.best ? '<br>Best: ' + g.best : '') + '</p>', 'Start', start);
    function frame(now) {
      const dt = Math.min(.033, (now - last) / 1000 || .016); last = now;
      if (state === 'play') {
        music();
        if (freeze > 0) freeze -= dt;
        else { clock += dt; g.time += dt; def.update?.(g, dt); save(); tapped.clear(); }
        if (g.level > shownLevel) { shownLevel = g.level; bannerAge = 0; g.burst(W / 2, H / 2, '#6ee7ff', 40, 340); g.sound('win'); }
      } else tapped.clear();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.save();
      if (shake > 0) { ctx.translate((Math.random() - .5) * shake, (Math.random() - .5) * shake); shake = Math.max(0, shake - dt * 40); }
      def.draw?.(g, ctx);
      particles = particles.filter((p) => (p.age += dt) < p.life);
      for (const p of particles) { p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 420 * dt; ctx.globalAlpha = 1 - p.age / p.life; Kit.circle(ctx, p.x, p.y, p.r, p.color); }
      texts = texts.filter((t) => (t.age += dt) < .9);
      for (const t of texts) { ctx.globalAlpha = 1 - t.age / .9; Kit.text(ctx, t.str, t.x, t.y - t.age * 60, 22, t.color); }
      ctx.globalAlpha = 1; ctx.restore();
      feel(dt);
      const line = '<span>★ ' + g.score + '</span><span>Level ' + g.level + '</span><span>' + '❤'.repeat(Math.max(0, g.lives)) + '</span>';
      if (line !== hudText) hud.innerHTML = hudText = line;
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
    window.__kairoGame = g;
    // Kairo's own check: plays 600 frames with random input, so a fault is found before the player finds it.
    // Models often write Kit.sound() or Kit.key() for what lives on g. Both work, so one wrong word
    // never freezes a game.
    for (const name of ['key', 'pressed', 'sound', 'burst', 'float', 'shake', 'add', 'hurt', 'over', 'win'])
      if (!(name in window.Kit)) window.Kit[name] = (...args) => g[name](...args);
    window.__kairoTest = () => {
      const names = ['left', 'right', 'jump', 'up', 'down', 'action'];
      try {
        start();
        for (let i = 0; i < 600; i++) {
          if (i % 20 === 0) { held.clear(); const k = names[(i / 20 * 7) % names.length | 0]; down(k); if (i % 40 === 0) down('right'); if (i % 60 === 0) down('click'); g.mouse.x = Math.random() * W; g.mouse.y = Math.random() * H; }
          clock += 1 / 60; g.time += 1 / 60; def.update?.(g, 1 / 60); def.draw?.(g, ctx); tapped.clear();
          if (state !== 'play') start();
        }
      } catch (e) { return String(e && e.stack || e).split('\n').slice(0, 2).join(' '); }
      return '';
    };
    return g;
  },
};
})();
`;

export const GAME_API = `The engine (kit.js, already loaded) gives you everything around the game: title, pause, game-over and win screens, HUD (score, level, lives), high score, keyboard and touch input, particles, screen shake, floating text, sounds. NEVER write your own menus, HUD, game loop or event listeners.
Call once: Kit.game({ title, instructions, lives, setup(g), update(g, dt), draw(g, ctx) })
- setup(g): (re)create every entity and variable here; it runs again on restart.
- update(g, dt): game logic, dt in seconds. draw(g, ctx): draw the whole 960x540 frame, background first.
g: W=960, H=540, time, score, lives, level, camera (yours to use), mouse{x,y,down}, key('left'|'right'|'up'|'down'|'jump'|'action') held, pressed(name) just now ('click' too), sound('jump'|'coin'|'hit'|'shoot'|'win'|'lose'), shake(n), burst(x,y,color,count), float(x,y,text,color), add(points), hurt() (takes a life and ends the game by itself at 0, so on a hit call ONLY hurt(), never over() after it), over(message) (only for an instant loss such as a timer running out), win(message).
Kit has ONLY these: rand(a,b), randInt(a,b), chance(p), lerp(a,b,t), angle(from,to), hsl(h,s,l,a), pick(list), clamp(v,a,b), overlap(a,b) for {x,y,w,h}, dist(a,b), rect(ctx,x,y,w,h,color,radius), circle(ctx,x,y,r,color), glow(ctx,color,blur,()=>{...}), text(ctx,str,x,y,size,color), gradient(ctx,[colors]), backdrop(ctx,time,camera,[top,middle,bottom]).`;
