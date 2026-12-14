// Kairo's website design system: the model writes what the site says, this decides how it looks and moves.
export interface Site {
  brand: string;
  theme?: string;
  hero: { kicker?: string; headline: string; sub: string; cta?: string; image?: Pic };
  features?: { title?: string; items: { icon?: string; title: string; text: string }[] };
  showcase?: { title: string; text: string; points?: string[]; image?: Pic }[];
  steps?: { title?: string; items: { title: string; text: string }[] };
  faq?: { q: string; a: string }[];
  closing?: { title: string; text?: string; button?: string; contact?: string };
}
export interface Pic {
  query?: string;
  url?: string;
  credit?: string;
}

const PALETTES: Record<string, [string, string, string, string, string]> = {
  // background, surface, text, accent, accent2
  aurora: ['#0b0f2a', '#171d45', '#f3f5ff', '#7c5cff', '#2fe6c8'],
  sakura: ['#fff5f7', '#ffffff', '#3a1c2b', '#e8517f', '#9b6bd6'],
  neon: ['#08080f', '#15152a', '#f5f7ff', '#ff2bd6', '#21f3ff'],
  noir: ['#0c0c0d', '#19191b', '#f6f3ec', '#e3b341', '#c9c5ba'],
  lavender: ['#f6f3ff', '#ffffff', '#251b45', '#7454e8', '#e86fb0'],
  emerald: ['#04201a', '#0b362c', '#eefbf5', '#34e3a0', '#f2c14e'],
  sandstone: ['#fbf4ea', '#fffdf9', '#33261a', '#c4622d', '#2d7d74'],
  arctic: ['#eef6fb', '#ffffff', '#0f2536', '#0b84d8', '#14b8a6'],
  midnight: ['#070a18', '#10162c', '#eef1ff', '#8b7bff', '#3fe0d0'],
  ocean: ['#04131c', '#0a2231', '#e8f8ff', '#22c1ff', '#4ef0b0'],
  forest: ['#07140f', '#0e241a', '#eefbf2', '#57d98b', '#e9c46a'],
  sunset: ['#17090f', '#2a1120', '#fff1ec', '#ff7a59', '#ff4f9a'],
  royal: ['#0e0820', '#1b1138', '#f4efff', '#a66bff', '#ffcf5c'],
  candy: ['#fff6fb', '#ffffff', '#2b1330', '#ff4f9a', '#7b61ff'],
  paper: ['#f7f4ee', '#ffffff', '#1d1a16', '#c2571b', '#1f6f78'],
  mono: ['#0b0b0c', '#161618', '#f4f4f5', '#ffffff', '#a1a1aa'],
  coffee: ['#140d09', '#231812', '#fbf1e6', '#e0a15e', '#c96f4a'],
  light: ['#f7f8fc', '#ffffff', '#101325', '#4f46e5', '#0ea5a4'],
};

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v.filter((x) => x && typeof x === 'object') as T[]) : []);
const img = (p: Pic | undefined, cls: string) =>
  p?.url && /^https:\/\//.test(p.url) ? `<figure class="${cls}" data-tilt><img src="${esc(p.url)}" alt="${esc(p.query)}" loading="lazy"></figure>` : '';

export function siteFiles(site: Site): { path: string; content: string }[] {
  const [bg, surface, text, accent, accent2] = PALETTES[String(site.theme)] ?? PALETTES.midnight;
  const features = list<{ icon?: string; title: string; text: string }>(site.features?.items);
  const showcase = list<NonNullable<Site['showcase']>[number]>(site.showcase);
  const steps = list<{ title: string; text: string }>(site.steps?.items);
  const faq = list<{ q: string; a: string }>(site.faq);
  const credits = [site.hero.image, ...showcase.map((s) => s.image)].map((p) => p?.url && p.credit).filter(Boolean);
  const nav = [
    features.length && ['features', 'Features'],
    showcase.length && ['showcase', 'Explore'],
    steps.length && ['how', 'How it works'],
    faq.length && ['faq', 'FAQ'],
  ].filter(Boolean) as [string, string][];
  const words = site.hero.headline
    .split(/\s+/)
    .map((w, i) => `<span style="--i:${i}">${esc(w)}</span>`)
    .join(' ');
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(site.brand)}</title><meta name="description" content="${esc(site.hero.sub)}"><link rel="stylesheet" href="style.css"></head>
<body>
<div class="aurora" aria-hidden="true"><i></i><i></i><i></i></div><div class="progress"></div>
<header class="nav"><a class="logo" href="#top"><b></b>${esc(site.brand)}</a>
<nav>${nav.map(([id, name]) => `<a href="#${id}">${name}</a>`).join('')}</nav>
<button class="theme" aria-label="Switch theme">◐</button><button class="menu" aria-label="Menu">☰</button></header>
<main id="top">
<section class="hero${site.hero.image?.url ? '' : ' solo'}"><div>
${site.hero.kicker ? `<p class="kicker reveal">${esc(site.hero.kicker)}</p>` : ''}
<h1>${words}</h1><p class="sub reveal">${esc(site.hero.sub)}</p>
<p class="actions reveal"><a class="btn" href="#${site.closing ? 'contact' : (nav[0]?.[0] ?? 'top')}">${esc(site.hero.cta || 'Get started')}</a>${nav[0] ? `<a class="btn ghost" href="#${nav[0][0]}">${nav[0][1]}</a>` : ''}</p>
</div>${img(site.hero.image, 'shot')}</section>
${features.length ? `<div class="marquee" aria-hidden="true"><p>${[0, 1].map(() => features.map((f) => `<span>${esc(f.title)}</span>`).join('')).join('')}</p></div>
<section id="features"><h2 class="reveal">${esc(site.features?.title || 'What you get')}</h2><div class="grid">${features.map((f, i) => `<article class="card reveal" style="--d:${i % 3}"><span class="icon">${esc(f.icon || '✦')}</span><h3>${esc(f.title)}</h3><p>${esc(f.text)}</p></article>`).join('')}</div></section>` : ''}
${showcase.length ? `<section id="showcase">${showcase.map((s) => `<div class="row"><div class="reveal"><h2>${esc(s.title)}</h2><p>${esc(s.text)}</p>${list<string>(undefined).length === 0 && Array.isArray(s.points) ? `<ul>${s.points.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}</div>${img(s.image, 'shot reveal') || `<div class="shot art reveal" aria-hidden="true"><b>${esc(s.title.trim().charAt(0))}</b></div>`}</div>`).join('')}</section>` : ''}
${steps.length ? `<section id="how"><h2 class="reveal">${esc(site.steps?.title || 'How it works')}</h2><ol class="steps">${steps.map((s, i) => `<li class="reveal" style="--d:${i}"><b>${i + 1}</b><h3>${esc(s.title)}</h3><p>${esc(s.text)}</p></li>`).join('')}</ol></section>` : ''}
${faq.length ? `<section id="faq"><h2 class="reveal">Questions</h2>${faq.map((f) => `<details class="reveal"><summary>${esc(f.q)}</summary><p>${esc(f.a)}</p></details>`).join('')}</section>` : ''}
${site.closing ? `<section id="contact" class="closing reveal"><h2>${esc(site.closing.title)}</h2>${site.closing.text ? `<p>${esc(site.closing.text)}</p>` : ''}<a class="btn" href="#top">${esc(site.closing.button || 'Back to top')}</a>${site.closing.contact ? `<p class="contact">${esc(site.closing.contact)}</p>` : ''}</section>` : ''}
</main>
<footer><p>© ${new Date().getFullYear()} ${esc(site.brand)}</p>${credits.length ? `<p class="credits">Photos: ${credits.map(esc).join(' · ')}</p>` : ''}</footer>
<script src="main.js"></script>
</body></html>`;
  const css = `:root{--bg:${bg};--surface:${surface};--text:${text};--accent:${accent};--accent2:${accent2};--line:color-mix(in srgb,var(--text) 12%,transparent)}
:root.flip{filter:invert(1) hue-rotate(180deg)}:root.flip img{filter:invert(1) hue-rotate(180deg)}
*{box-sizing:border-box;margin:0;padding:0}html{scroll-behavior:smooth;scroll-padding-top:90px;background:var(--bg)}
body{color:var(--text);font:17px/1.65 -apple-system,"SF Pro Text",Inter,system-ui,sans-serif;overflow-x:hidden}
h1,h2,h3{font-family:"SF Pro Display",-apple-system,Inter,system-ui,sans-serif;line-height:1.08;letter-spacing:-.03em;text-wrap:balance}
h1{font-size:clamp(42px,7.4vw,96px);font-weight:800}h2{font-size:clamp(30px,4.4vw,52px);margin-bottom:28px}h3{font-size:21px;margin:14px 0 8px}
.aurora{position:fixed;inset:0;z-index:-1;overflow:hidden}.aurora i{position:absolute;width:56vmax;height:56vmax;border-radius:50%;filter:blur(90px);opacity:.3;animation:drift 18s ease-in-out infinite alternate}
.aurora i:nth-child(1){background:var(--accent);top:-20vmax;right:-12vmax}.aurora i:nth-child(2){background:var(--accent2);bottom:-24vmax;left:-16vmax;animation-delay:-6s}.aurora i:nth-child(3){background:var(--accent);top:40%;left:35%;opacity:.14;animation-delay:-11s}
.progress{position:fixed;top:0;left:0;height:3px;width:0;z-index:30;background:linear-gradient(90deg,var(--accent),var(--accent2))}
.nav{position:fixed;top:14px;left:50%;transform:translateX(-50%);width:min(1120px,calc(100% - 28px));z-index:20;display:flex;align-items:center;gap:24px;padding:12px 20px;border-radius:999px;background:color-mix(in srgb,var(--surface) 70%,transparent);backdrop-filter:blur(18px) saturate(1.5);border:1px solid var(--line)}
.logo{display:flex;align-items:center;gap:10px;font-weight:800;font-size:19px;color:inherit;text-decoration:none;margin-right:auto}.logo b{width:22px;height:22px;border-radius:7px;background:linear-gradient(135deg,var(--accent),var(--accent2));animation:spin 8s linear infinite}
nav{display:flex;gap:22px}nav a{color:inherit;text-decoration:none;opacity:.75;font-size:15px;position:relative}nav a:hover{opacity:1}nav a::after{content:"";position:absolute;left:0;right:100%;bottom:-4px;height:2px;background:var(--accent);transition:right .25s}nav a:hover::after{right:0}
button{font:inherit;color:inherit;background:none;border:0;cursor:pointer}.menu{display:none}
section{width:min(1120px,calc(100% - 40px));margin:0 auto;padding:96px 0}
.hero{min-height:100vh;display:grid;grid-template-columns:1.1fr .9fr;gap:56px;align-items:center;padding-top:130px}.hero.solo{grid-template-columns:1fr;text-align:center;justify-items:center}.hero.solo .actions{justify-content:center}
.kicker{display:inline-block;font-size:13px;letter-spacing:.16em;text-transform:uppercase;color:var(--accent);border:1px solid var(--line);border-radius:999px;padding:6px 14px;margin-bottom:22px}
h1 span{display:inline-block;opacity:0;animation:word .8s cubic-bezier(.2,.9,.2,1) forwards;animation-delay:calc(var(--i)*90ms)}
h1 span:nth-child(even){background:linear-gradient(100deg,var(--accent),var(--accent2));-webkit-background-clip:text;background-clip:text;color:transparent}
.sub{font-size:clamp(17px,2vw,21px);opacity:.8;margin:26px 0 34px;max-width:600px}
.actions{display:flex;gap:14px;flex-wrap:wrap}.btn{display:inline-block;padding:15px 28px;border-radius:999px;font-weight:700;text-decoration:none;color:var(--bg);background:linear-gradient(110deg,var(--accent),var(--accent2));box-shadow:0 12px 34px color-mix(in srgb,var(--accent) 40%,transparent);transition:transform .2s,box-shadow .2s}.btn:hover{transform:translateY(-3px);box-shadow:0 18px 44px color-mix(in srgb,var(--accent) 55%,transparent)}
.btn.ghost{background:transparent;color:var(--text);border:1px solid var(--line);box-shadow:none}
.shot{border-radius:28px;overflow:hidden;aspect-ratio:4/5;box-shadow:0 40px 90px #0007;border:1px solid var(--line);transition:transform .25s ease-out;transform-style:preserve-3d}.shot img{width:100%;height:100%;object-fit:cover;display:block;transition:transform 1.2s cubic-bezier(.2,.8,.2,1)}.shot:hover img{transform:scale(1.07)}
.marquee{overflow:hidden;border-block:1px solid var(--line);padding:18px 0;white-space:nowrap}.marquee p{display:inline-block;animation:slide 26s linear infinite}.marquee span{font-size:22px;font-weight:700;opacity:.55;margin-right:56px}.marquee span::before{content:"✦ ";color:var(--accent)}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:20px}
.card{position:relative;overflow:hidden;padding:30px;border-radius:24px;background:color-mix(in srgb,var(--surface) 82%,transparent);border:1px solid var(--line);transition:transform .3s,border-color .3s}.card:hover{transform:translateY(-8px);border-color:var(--accent)}
.card::before{content:"";position:absolute;width:320px;height:320px;left:calc(var(--mx,50%) - 160px);top:calc(var(--my,50%) - 160px);background:radial-gradient(closest-side,color-mix(in srgb,var(--accent) 34%,transparent),transparent);opacity:0;transition:opacity .3s;pointer-events:none}.card:hover::before{opacity:1}
.icon{display:inline-grid;place-items:center;width:54px;height:54px;border-radius:16px;font-size:26px;background:color-mix(in srgb,var(--accent) 18%,transparent)}.card p,.steps p,details p,.row p{opacity:.76}
.row{display:grid;grid-template-columns:1fr 1fr;gap:64px;align-items:center;padding:48px 0}.row:nth-child(even)>div:first-child{order:2}.row .shot{aspect-ratio:4/3}.row ul{list-style:none;margin-top:20px}.row li{padding:7px 0 7px 30px;position:relative}.row li::before{content:"✓";position:absolute;left:0;color:var(--accent2);font-weight:800}
.art{display:grid;place-items:center;background:radial-gradient(120% 120% at 20% 10%,var(--accent),transparent 60%),radial-gradient(120% 120% at 90% 90%,var(--accent2),transparent 60%),var(--surface);position:relative}.art::before,.art::after{content:"";position:absolute;border-radius:50%;border:1px solid #ffffff55;width:70%;aspect-ratio:1;animation:spin 24s linear infinite}.art::after{width:44%;border-style:dashed;animation-direction:reverse}.art b{font-size:clamp(70px,12vw,150px);font-weight:800;color:#fff;opacity:.9;text-shadow:0 14px 40px #0006}
.steps{list-style:none;display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:26px}.steps li{border-top:3px solid;border-image:linear-gradient(90deg,var(--accent),var(--accent2)) 1;padding-top:20px}.steps b{font-size:44px;line-height:1;background:linear-gradient(120deg,var(--accent),var(--accent2));-webkit-background-clip:text;background-clip:text;color:transparent}
details{border-bottom:1px solid var(--line);padding:20px 0}summary{cursor:pointer;font-weight:700;font-size:19px;list-style:none;display:flex;justify-content:space-between}summary::after{content:"+";color:var(--accent);font-size:26px;line-height:1;transition:transform .3s}details[open] summary::after{transform:rotate(45deg)}details p{padding-top:12px;animation:rise .4s}
.closing{text-align:center;border-radius:36px;padding:72px 28px;margin-bottom:60px;background:linear-gradient(130deg,color-mix(in srgb,var(--accent) 30%,var(--surface)),color-mix(in srgb,var(--accent2) 24%,var(--surface)));border:1px solid var(--line)}.closing p{opacity:.85;margin-bottom:28px}.contact{margin:24px 0 0!important}
footer{text-align:center;padding:40px 20px;border-top:1px solid var(--line);opacity:.65;font-size:14px}.credits{font-size:12px;margin-top:8px}
.js .reveal{opacity:0;transform:translateY(36px);transition:opacity .8s cubic-bezier(.2,.8,.2,1),transform .8s cubic-bezier(.2,.8,.2,1);transition-delay:calc(var(--d,0)*110ms)}.js .reveal.in{opacity:1;transform:none}
@keyframes word{from{opacity:0;transform:translateY(.5em) rotate(4deg);filter:blur(10px)}to{opacity:1;transform:none;filter:none}}
@keyframes drift{to{transform:translate(-9vmax,8vmax) scale(1.18)}}@keyframes slide{to{transform:translateX(-50%)}}@keyframes spin{to{transform:rotate(360deg)}}@keyframes rise{from{opacity:0;transform:translateY(10px)}}
@media (max-width:860px){.hero,.row{grid-template-columns:1fr;gap:32px}.row:nth-child(even)>div:first-child{order:0}section{padding:64px 0}.hero{padding-top:110px}.menu{display:block}nav{display:none;position:absolute;top:64px;left:0;right:0;flex-direction:column;padding:20px;border-radius:24px;background:var(--surface);border:1px solid var(--line)}.nav.open nav{display:flex}}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}h1 span{opacity:1}.js .reveal{opacity:1;transform:none}}`;
  const js = `document.documentElement.classList.add('js');
const seen = new IntersectionObserver((entries) => entries.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); seen.unobserve(e.target); } }), { threshold: 0.12 });
document.querySelectorAll('.reveal').forEach((el) => seen.observe(el));
const bar = document.querySelector('.progress');
addEventListener('scroll', () => { bar.style.width = (scrollY / Math.max(1, document.body.scrollHeight - innerHeight)) * 100 + '%'; }, { passive: true });
document.querySelectorAll('.card').forEach((card) => card.addEventListener('pointermove', (e) => { const r = card.getBoundingClientRect(); card.style.setProperty('--mx', e.clientX - r.left + 'px'); card.style.setProperty('--my', e.clientY - r.top + 'px'); }));
document.querySelectorAll('[data-tilt]').forEach((el) => { el.addEventListener('pointermove', (e) => { const r = el.getBoundingClientRect(); el.style.transform = 'perspective(900px) rotateY(' + ((e.clientX - r.left) / r.width - 0.5) * 8 + 'deg) rotateX(' + (0.5 - (e.clientY - r.top) / r.height) * 8 + 'deg)'; }); el.addEventListener('pointerleave', () => { el.style.transform = ''; }); });
const nav = document.querySelector('.nav');
document.querySelector('.menu').addEventListener('click', () => nav.classList.toggle('open'));
nav.querySelectorAll('nav a').forEach((a) => a.addEventListener('click', () => nav.classList.remove('open')));
document.querySelector('.theme').addEventListener('click', () => document.documentElement.classList.toggle('flip'));
`;
  return [
    { path: 'index.html', content: html },
    { path: 'style.css', content: css },
    { path: 'main.js', content: js },
  ];
}
