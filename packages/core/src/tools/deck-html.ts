// The deck as a self-contained animated presentation: what the app's preview shows and what opens in a browser.
import type { SlideIn, Theme } from './presentation.js';
import { isText, textList } from './util.js';

type Pic = { data: Buffer; mime: string };
const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (ch) => ESC[ch]);
const BUDGET = 8 * 1024 * 1024; // bytes of pictures inlined; the rest are left out

// Each piece that animates in carries its place in the queue.
const a = (i: number, extra = '') => `data-a style="--i:${i}${extra}"`;

function chart(c: NonNullable<SlideIn['chart']>): string {
  const values = c.series[0]?.values ?? [];
  if (c.type === 'pie' || c.type === 'doughnut') {
    const total = values.reduce((n, v) => n + Math.abs(v), 0) || 1;
    let at = 0;
    const colours = ['var(--accent)', 'var(--accent2)', 'var(--muted)', 'var(--text)'];
    const arcs = values
      .map((v, k) => {
        const part = (Math.abs(v) / total) * 100;
        const arc = `<circle class="arc" r="15.9" cx="21" cy="21" pathLength="100" stroke="${colours[k % 4]}" stroke-dasharray="${part} ${100 - part}" stroke-dashoffset="${-at}" style="--i:${k + 2}"/>`;
        at += part;
        return arc;
      })
      .join('');
    return `<div class="donut"><svg viewBox="0 0 42 42">${arcs}</svg><ul>${c.labels.map((l, k) => `<li ${a(k + 2)}><i style="background:${colours[k % 4]}"></i>${esc(l)} <b>${esc(values[k])}</b></li>`).join('')}</ul></div>`;
  }
  const max = Math.max(...c.series.flatMap((s) => s.values.map(Math.abs)), 1);
  return `<div class="bars">${c.labels
    .map(
      (l, k) =>
        `<div class="bar" ${a(k + 2)}><span>${esc(l)}</span><div>${c.series
          .map((s, j) => `<i class="s${j}" style="--w:${Math.max(2, (Math.abs(s.values[k]) / max) * 100)}%"><em>${esc(s.values[k])}</em></i>`)
          .join('')}</div></div>`,
    )
    .join('')}</div>`;
}

export function deckHtml(title: string, slides: SlideIn[], themes: Theme[], images: Map<number, Pic>): string {
  let budget = BUDGET;
  const source = (i: number) => {
    const p = images.get(i);
    if (!p || p.data.length > budget) return '';
    budget -= p.data.length;
    return `data:${p.mime};base64,${p.data.toString('base64')}`;
  };
  const list = (items: string[] | undefined, from = 2) => {
    const t = textList(items);
    return t.length ? `<ul class="points">${t.map((b, k) => `<li ${a(from + k)}>${esc(b)}</li>`).join('')}</ul>` : '';
  };
  const head = (s: SlideIn) =>
    `<header><h2 ${a(0)}>${esc(s.title)}</h2>${isText(s.takeaway) ? `<p class="take" ${a(1)}>${esc(s.takeaway)}</p>` : ''}</header>`;
  const body = (s: SlideIn, i: number): string => {
    switch (s.layout) {
      case 'title': {
        const src = source(i);
        return `${src ? `<img class="bleed" src="${src}" alt="">` : ''}<div class="hero"><h1 ${a(0)}>${esc(s.title)}</h1>${isText(s.subtitle) ? `<p ${a(2)}>${esc(s.subtitle)}</p>` : ''}<span class="rule" ${a(3)}></span></div>`;
      }
      case 'section':
        return `<div class="hero"><h1 ${a(0)}>${esc(s.title)}</h1><span class="rule" ${a(2)}></span></div>`;
      case 'cards':
        return `${head(s)}<div class="cards n${(s.cards ?? []).length}">${(s.cards ?? []).map((c, k) => `<article ${a(k + 2)}><b>${String(k + 1).padStart(2, '0')}</b><h3>${esc(c.heading)}</h3><p>${esc(c.detail)}</p></article>`).join('')}</div>`;
      case 'two-column':
        return `${head(s)}<div class="duo"><article ${a(2)}><h3>${esc(s.leftHeading ?? '')}</h3>${list(s.left, 3)}</article><article ${a(3)}><h3>${esc(s.rightHeading ?? '')}</h3>${list(s.right, 4)}</article></div>`;
      case 'kpi':
        return `${head(s)}<div class="kpis">${(s.kpis ?? []).map((k, n) => `<article ${a(n + 2)}><b data-count>${esc(k.value)}</b><span>${esc(k.label)}</span></article>`).join('')}</div>`;
      case 'big-stat':
        return `${head(s)}<div class="giant"><b data-count ${a(2)}>${esc(s.stat)}</b>${isText(s.caption) ? `<p ${a(3)}>${esc(s.caption)}</p>` : ''}</div>`;
      case 'image': {
        const src = source(i);
        return `${head(s)}<div class="split">${src ? `<figure ${a(2)}><img src="${src}" alt="">${isText(s.image?.caption) ? `<figcaption>${esc(s.image!.caption)}</figcaption>` : ''}</figure>` : ''}<div>${list(s.bullets, 3)}</div></div>`;
      }
      case 'quote':
        return `<div class="hero"><blockquote ${a(0)}>“${esc(s.quote)}”</blockquote>${isText(s.attribution) ? `<p ${a(2)}>— ${esc(s.attribution)}</p>` : ''}</div>`;
      case 'timeline':
        return `${head(s)}<ol class="tl">${(s.events ?? []).map((e, k) => `<li ${a(k + 2)}><b>${esc(e.label)}</b><span>${esc(e.text)}</span></li>`).join('')}</ol>`;
      case 'chart':
        return `${head(s)}${s.chart ? chart(s.chart) : ''}`;
      case 'sources':
        return `${head(s)}<div class="refs">${list(s.sources)}</div>`;
      default: {
        const items = textList(s.bullets);
        return items.length <= 6
          ? `${head(s)}<div class="cards tiles n${items.length > 3 ? 2 : 1}">${items.map((b, k) => `<article ${a(k + 2)}><b>${String(k + 1).padStart(2, '0')}</b><p>${esc(b)}</p></article>`).join('')}</div>`
          : `${head(s)}${list(items)}`;
      }
    }
  };
  const vars = (t: Theme) =>
    `--bg:#${t.bg};--text:#${t.text};--accent:#${t.accent};--accent2:#${t.accent2};--muted:#${t.muted};--surface:#${t.surface}`;
  const c = themes[0];
  const css = `:root{${vars(c)}}
*{box-sizing:border-box;margin:0;padding:0}
body{background:#05070c;color:var(--text);font-family:${c.body},-apple-system,Helvetica,sans-serif;overflow-x:hidden}
.slide{width:1280px;height:720px;position:relative;overflow:hidden;padding:64px 76px;background:radial-gradient(1100px 620px at 88% -10%,color-mix(in srgb,var(--accent) 26%,transparent),transparent 62%),radial-gradient(900px 560px at -8% 112%,color-mix(in srgb,var(--accent2) 22%,transparent),transparent 60%),linear-gradient(140deg,var(--bg),color-mix(in srgb,var(--bg) 82%,var(--surface)));display:flex;flex-direction:column}
.slide::before{content:"";position:absolute;width:520px;height:520px;right:-180px;top:-200px;border-radius:50%;border:1px solid color-mix(in srgb,var(--accent) 40%,transparent);box-shadow:0 0 0 70px color-mix(in srgb,var(--accent) 5%,transparent),0 0 0 150px color-mix(in srgb,var(--accent) 3%,transparent);animation:float 14s ease-in-out infinite alternate}
.slide>*{position:relative;z-index:1}
h3{font-size:26px!important}
h1,h2,h3{font-family:${c.head},Georgia,serif;letter-spacing:-.015em}
h1{font-size:78px;line-height:1.05;max-width:1000px;text-wrap:balance}h2{font-size:44px;line-height:1.15;text-wrap:balance}h3{font-size:23px;line-height:1.25;margin-bottom:10px}
header{margin-bottom:34px}header h2::after{content:"";display:block;width:74px;height:6px;border-radius:3px;margin-top:14px;background:linear-gradient(90deg,var(--accent),var(--accent2))}
.take{font-size:22px;color:var(--muted);margin-top:14px;max-width:960px;line-height:1.45}
.hero{flex:1;display:flex;flex-direction:column;justify-content:center;gap:26px}.hero p{font-size:28px;color:var(--muted);max-width:820px;line-height:1.45}
.rule{display:block;width:180px;height:8px;border-radius:4px;background:linear-gradient(90deg,var(--accent),var(--accent2))}
.bleed{position:absolute!important;inset:0;width:100%;height:100%;object-fit:cover;z-index:0!important;animation:kenburns 18s ease-out both}
.bleed+.hero{color:#fff;text-shadow:0 2px 24px #000a}.bleed+.hero p{color:#ffffffdd}
.slide:has(.bleed)::after{content:"";position:absolute;inset:0;background:linear-gradient(100deg,#000d 10%,#0009 45%,#0003);z-index:0}
.cards{display:grid;gap:22px;margin:auto 0;grid-template-columns:repeat(3,1fr)}.cards:not(.tiles) article{min-height:340px}.cards.n2{grid-template-columns:repeat(2,1fr)}.cards.n4{grid-template-columns:repeat(4,1fr)}.cards.n1{grid-template-columns:1fr}
article{background:linear-gradient(160deg,color-mix(in srgb,var(--surface) 94%,#fff),var(--surface));border:1px solid color-mix(in srgb,var(--text) 10%,transparent);border-radius:20px;padding:28px 26px;box-shadow:0 18px 44px #00000030;position:relative;overflow:hidden}
article::before{content:"";position:absolute;left:0;top:0;right:0;height:5px;background:linear-gradient(90deg,var(--accent),var(--accent2))}
.cards article>b{display:inline-block;font-size:20px;color:var(--bg);background:var(--accent);border-radius:10px;padding:5px 11px;margin-bottom:22px}.cards article:nth-child(even)>b{background:var(--accent2)}
article p{font-size:22px;line-height:1.55;color:color-mix(in srgb,var(--text) 86%,transparent)}
.tiles{grid-auto-rows:minmax(132px,auto)}.tiles article{display:flex;align-items:center;gap:22px;padding:16px 24px}.tiles article>b{margin:0}.tiles article p{font-size:23px}
.duo{display:grid;grid-template-columns:1fr 1fr;gap:26px;margin:auto 0}.duo article{min-height:340px}.duo .points li{font-size:23px}.duo article:nth-child(2)::before{background:var(--accent2)}
.points{list-style:none;display:flex;flex-direction:column;gap:16px}.points li{font-size:21px;line-height:1.45;padding-left:30px;position:relative}.points li::before{content:"";position:absolute;left:2px;top:.55em;width:10px;height:10px;border-radius:3px;background:var(--accent);transform:rotate(45deg)}
.kpis{display:flex;gap:24px;margin:auto 0}.kpis article{flex:1;text-align:center;padding:52px 18px}.kpis b{display:block;font-size:64px;font-family:${c.head},Georgia,serif;background:linear-gradient(120deg,var(--accent),var(--accent2));-webkit-background-clip:text;background-clip:text;color:transparent;margin-bottom:14px}.kpis span{font-size:19px;color:var(--muted)}
.giant{margin:auto 0}.giant b{display:block;font-size:190px;line-height:1;font-family:${c.head},Georgia,serif;background:linear-gradient(120deg,var(--accent),var(--accent2));-webkit-background-clip:text;background-clip:text;color:transparent}.giant p{font-size:28px;color:var(--muted);margin-top:22px;max-width:900px}
.split{display:flex;gap:44px;flex:1;min-height:0}.split>div{flex:1;align-self:center}.split figure{flex:1.25;border-radius:22px;overflow:hidden;position:relative;box-shadow:0 24px 60px #0006}.split img{width:100%;height:100%;object-fit:cover;position:absolute;inset:0;animation:kenburns 16s ease-out both}.split figcaption{position:absolute;left:0;right:0;bottom:0;padding:34px 20px 14px;font-size:15px;color:#fff;background:linear-gradient(transparent,#000c)}
.tl{list-style:none;display:flex;gap:18px;margin:auto 0;position:relative}.tl::before{content:"";position:absolute;left:0;right:0;top:11px;height:4px;border-radius:2px;background:linear-gradient(90deg,var(--accent),var(--accent2));transform-origin:left}
.tl li{flex:1;padding-top:44px;position:relative}.tl li::before{content:"";position:absolute;top:0;left:0;width:26px;height:26px;border-radius:50%;background:var(--bg);border:5px solid var(--accent)}.tl b{display:block;font-size:30px;color:var(--accent);margin-bottom:10px;font-family:${c.head},Georgia,serif}.tl span{font-size:18px;line-height:1.5}
.bars{display:flex;flex-direction:column;gap:18px;margin:auto 0}.bar{display:flex;align-items:center;gap:20px}.bar>span{width:210px;font-size:19px;color:var(--muted);text-align:right}.bar>div{flex:1;display:flex;flex-direction:column;gap:6px}.bar i{display:flex;align-items:center;height:34px;width:var(--w);border-radius:9px;background:linear-gradient(90deg,var(--accent),color-mix(in srgb,var(--accent) 55%,var(--accent2)));transform-origin:left;position:relative}.bar i.s1{background:var(--accent2)}.bar em{position:absolute;left:calc(100% + 12px);font-style:normal;font-size:19px;font-weight:700}.bar>div{margin-right:90px}
.donut{display:flex;align-items:center;gap:80px;margin:auto 0}.donut svg{width:340px;height:340px;transform:rotate(-90deg)}.arc{fill:none;stroke-width:6}.donut ul{list-style:none;font-size:22px;display:flex;flex-direction:column;gap:16px}.donut i{display:inline-block;width:16px;height:16px;border-radius:5px;margin-right:12px}
blockquote{font-size:46px;font-style:italic;line-height:1.35;font-family:${c.head},Georgia,serif;max-width:1000px}
.refs .points li{font-size:16px;word-break:break-all}
.n{position:absolute;right:30px;bottom:22px;font-size:14px;color:var(--muted);z-index:2}
html:not(.js) body{display:flex;flex-direction:column;align-items:center;gap:20px;padding:20px;zoom:.7}
html.js body{height:100vh;overflow:hidden}
html.js .slide{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%) scale(var(--z,1));opacity:0;pointer-events:none;transition:opacity .45s ease,filter .45s ease;filter:blur(8px)}
html.js .slide.on{opacity:1;pointer-events:auto;filter:none}
html.js .slide.on [data-a]{animation:rise .75s cubic-bezier(.2,.85,.2,1) both;animation-delay:calc(var(--i)*85ms + 80ms)}
html.js .slide.on .bar i{animation:grow .9s cubic-bezier(.2,.85,.2,1) both;animation-delay:.35s}
html.js .slide.on .tl::before{animation:grow 1.2s cubic-bezier(.3,.7,.2,1) both;animation-delay:.2s}
html.js .slide.on .arc{animation:sweep 1.1s ease-out both;animation-delay:calc(var(--i)*140ms)}
html.js body.grid{height:auto;overflow:auto;display:grid;grid-template-columns:repeat(auto-fill,minmax(256px,1fr));gap:14px;padding:14px}
html.js body.grid .slide{position:static;transform:none;zoom:.2;opacity:1;filter:none;pointer-events:auto;cursor:pointer}
.hud{position:fixed;left:0;right:0;bottom:0;z-index:9;display:flex;justify-content:center;gap:6px;padding:8px;opacity:0;transition:opacity .3s}body:hover .hud{opacity:1}
.hud button{font:13px -apple-system,sans-serif;color:#fff;background:#000a;border:1px solid #ffffff33;border-radius:8px;padding:5px 11px;cursor:pointer}
.progress{position:fixed;left:0;top:0;height:4px;z-index:9;background:linear-gradient(90deg,var(--accent),var(--accent2));transition:width .4s}
/* neighbouring slides differ; a faded number sits behind */
.slide:nth-of-type(3n+2){background:radial-gradient(1000px 640px at 4% -8%,color-mix(in srgb,var(--accent) 30%,transparent),transparent 62%),radial-gradient(880px 560px at 104% 108%,color-mix(in srgb,var(--accent2) 26%,transparent),transparent 60%),linear-gradient(200deg,var(--bg),color-mix(in srgb,var(--bg) 80%,var(--surface)))}
.slide:nth-of-type(3n){background:radial-gradient(1200px 500px at 55% -22%,color-mix(in srgb,var(--accent2) 30%,transparent),transparent 65%),radial-gradient(700px 500px at 96% 92%,color-mix(in srgb,var(--accent) 24%,transparent),transparent 60%),var(--bg)}
.slide:nth-of-type(3n)::before{display:none}
.slide:not(.l-title):not(.l-image)::after{content:attr(data-no);position:absolute;right:24px;bottom:-34px;font:800 230px/1 ${c.head},Georgia,serif;color:var(--accent);opacity:.08;pointer-events:none}
/* a photo down the whole left side */
.slide.l-image:has(figure){padding-left:620px;justify-content:center}.slide.l-image:has(figure) header{margin-bottom:26px}
.slide.l-image:has(figure) .split{flex:0 0 auto}.slide.l-image>.split{position:static}.slide.l-image .split figure{position:absolute;left:0;top:0;bottom:0;width:560px;border-radius:0;z-index:1}
.slide.l-big-stat{text-align:center}.slide.l-big-stat header h2::after{margin-inline:auto}.slide.l-big-stat .take{margin-inline:auto}
.giant{position:relative;text-align:center}.giant b{font-size:220px;filter:drop-shadow(0 0 50px color-mix(in srgb,var(--accent) 55%,transparent))}.giant p{margin-inline:auto}
.giant::before{content:"";position:absolute;left:50%;top:40%;width:460px;height:460px;transform:translate(-50%,-50%);border-radius:50%;border:2px solid color-mix(in srgb,var(--accent) 35%,transparent);box-shadow:0 0 0 60px color-mix(in srgb,var(--accent2) 8%,transparent)}
.tl li{background:linear-gradient(180deg,color-mix(in srgb,var(--surface) 92%,#fff),var(--surface));border-radius:18px;padding:52px 20px 24px;min-height:250px;box-shadow:0 18px 40px #0004}.tl li::before{top:-2px;left:20px}.tl b{font-size:40px}.tl span{font-size:20px}
@keyframes rise{from{opacity:0;transform:translateY(34px) scale(.97)}to{opacity:1;transform:none}}
@keyframes grow{from{transform:scaleX(0)}to{transform:scaleX(1)}}
@keyframes sweep{from{stroke-dasharray:0 100}}
@keyframes kenburns{from{transform:scale(1.16)}to{transform:scale(1)}}
@keyframes float{to{transform:translate(-60px,50px) scale(1.08)}}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}`;
  const script = `<div class="progress"></div><div class="hud"><button data-k="ArrowLeft">←</button><button data-k="ArrowRight">→</button><button data-k="g">Grid</button><button data-k="f">Full screen</button><button data-k="t">Theme</button><button data-k="p">Play</button></div><script>
// Anything taller than its slide is scaled down until it fits.
for(const el of document.querySelectorAll('.slide')){const box=el.querySelector('.cards,.duo,.points,.tl,.kpis,.bars,.giant');if(!box)continue;const low=()=>{const r=el.getBoundingClientRect();return(Math.max(box.getBoundingClientRect().bottom,...[...box.querySelectorAll('article,li,p')].map(n=>n.getBoundingClientRect().bottom))-r.top)/r.height*720};for(let z=.95;z>.6&&low()>690;z-=.05)box.style.zoom=z}
document.documentElement.classList.add('js');
const s=[...document.querySelectorAll('.slide')],T=${JSON.stringify(themes.map(vars))};let i=0,k=0,timer=0;
const fit=()=>document.documentElement.style.setProperty('--z',Math.min(innerWidth/1280,innerHeight/720));
const count=el=>{const m=el.dataset.v.match(/^(\\D*?)([\\d][\\d,]*\\.?\\d*)(.*)$/s);if(!m)return;const end=parseFloat(m[2].replace(/,/g,'')),dec=(m[2].split('.')[1]||'').length,comma=m[2].includes(',');const t0=performance.now();const tick=t=>{const p=Math.min(1,(t-t0)/1100),v=end*(1-Math.pow(1-p,3));el.textContent=m[1]+(comma?v.toLocaleString('en-US',{maximumFractionDigits:dec,minimumFractionDigits:dec}):v.toFixed(dec))+m[3];if(p<1)requestAnimationFrame(tick);else el.textContent=el.dataset.v};requestAnimationFrame(tick)};
document.querySelectorAll('[data-count]').forEach(e=>e.dataset.v=e.textContent);
const show=n=>{i=(n+s.length)%s.length;s.forEach((e,j)=>e.classList.toggle('on',j===i));document.querySelector('.progress').style.width=((i+1)/s.length*100)+'%';s[i].querySelectorAll('[data-count]').forEach(count)};
const key=e=>{if(e==='ArrowRight'||e==='ArrowDown'||e===' ')show(i+1);else if(e==='ArrowLeft'||e==='ArrowUp')show(i-1);else if(e==='g'){document.body.classList.toggle('grid')}else if(e==='f'){document.fullscreenElement?document.exitFullscreen():document.documentElement.requestFullscreen()}else if(e==='t'){document.documentElement.style.cssText=T[k=(k+1)%T.length];fit()}else if(e==='p'){timer?(clearInterval(timer),timer=0):timer=setInterval(()=>show(i+1),5000)}};
addEventListener('keydown',e=>{const n=e.key.length>1?e.key:e.key.toLowerCase();if(n===' '||n.startsWith('Arrow'))e.preventDefault();key(n)});
document.querySelector('.hud').addEventListener('click',e=>{const b=e.target.closest('button');if(b){e.stopPropagation();key(b.dataset.k)}});
s.forEach((el,n)=>el.addEventListener('click',e=>{if(document.body.classList.contains('grid')){document.body.classList.remove('grid');show(n)}else show(i+(e.clientX<innerWidth/3?-1:1))}));
addEventListener('resize',fit);fit();show(0);
</script>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${css}</style></head><body>${slides
    .map((s, i) => `<section class="slide l-${esc(s.layout)}" data-no="${String(i + 1).padStart(2, '0')}" aria-label="Slide ${i + 1}">${body(s, i)}<span class="n">${i + 1} / ${slides.length}</span></section>`)
    .join('')}${script}</body></html>`;
}
