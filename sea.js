/* 漂流瓶 · 海面场景（canvas）
 * 整个窗口就是一片海：天色跟着当地时间走，瓶子按远近排布。
 * 用法：const sea = createSea(canvas, { onBottle(own, index), onSay(text), onTime(name) })
 */
window.createSea = (cv, on) => {
  'use strict';
  const main = cv.getContext('2d', { alpha: false });
  let ctx = main;            // 画缓存图时会临时换成别的画布
  const reduce = on.still;   // { matches }：true 时画静止的海
  const TAU = Math.PI * 2;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, p) => a + (b - a) * p;
  const ease = (p) => 1 - Math.pow(1 - p, 3);

  // ---------- 四个时段的配色 ----------
  const HEX = {
    dawn: { sky0: '#a5cfe3', sky1: '#f6d9cf', sky2: '#ffc9a3', orb: '#fff3d6', glow: '#ffd9a8', far: '#e2b3a6', mid: '#5fa3ad', near: '#1f6f84', land: '#8a8fa6', sand0: '#f3d9b8', sand1: '#e3bd93', cloud: '#fff3ec', foam: '#ffffff' },
    day: { sky0: '#8bd0ee', sky1: '#bfe8f4', sky2: '#eefaf4', orb: '#fff6cf', glow: '#fff3b8', far: '#8fd9d8', mid: '#2ea9b8', near: '#0d6f8f', land: '#5f9f94', sand0: '#fae6bd', sand1: '#ecca8f', cloud: '#ffffff', foam: '#ffffff' },
    dusk: { sky0: '#39386e', sky1: '#b0567c', sky2: '#ffa86b', orb: '#ffe2a6', glow: '#ff9d5c', far: '#e88a6d', mid: '#84507f', near: '#2d2f63', land: '#4a3560', sand0: '#c78f7c', sand1: '#8f5f69', cloud: '#e98a86', foam: '#ffe3d2' },
    night: { sky0: '#0a1330', sky1: '#152a55', sky2: '#2f5583', orb: '#fdf6dc', glow: '#a9c4ea', far: '#34608b', mid: '#17406a', near: '#0a2144', land: '#0e1d3c', sand0: '#5a6a8a', sand1: '#3a4768', cloud: '#2b426e', foam: '#cfe2f7' },
  };
  const NUM = {
    dawn: { dark: 0.05, orbY: 0.8 }, day: { dark: 0, orbY: 0.42 },
    dusk: { dark: 0.45, orbY: 0.86 }, night: { dark: 1, orbY: 0.42 },
  };
  const ORDER = ['dawn', 'day', 'dusk', 'night'];
  const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const PAL = {};
  for (const n of ORDER) {
    PAL[n] = { ...NUM[n] };
    for (const c in HEX[n]) PAL[n][c] = rgb(HEX[n][c]);
  }
  const mix = (a, b, p) => a.map((v, i) => v + (b[i] - v) * p);
  const css = (c, a = 1) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;

  function timeNow() {
    const d = new Date(), hr = d.getHours() + d.getMinutes() / 60;
    return hr >= 5 && hr < 8 ? 'dawn' : hr >= 8 && hr < 17 ? 'day' : hr >= 17 && hr < 19.5 ? 'dusk' : 'night';
  }
  let tod = timeNow(), manual = false;
  let P = { ...PAL[tod] }, fade = null;
  function setTime(name) {
    if (name === tod) return;
    tod = name;
    if (reduce.matches) P = { ...PAL[name] };
    else fade = { from: P, to: PAL[name], t0: performance.now() };
    on.onTime(name);
    kick();
  }
  setInterval(() => { if (!manual) setTime(timeNow()); }, 60000);

  // ---------- 尺寸和透视：d = 0 在海平线，d = 1 在岸边 ----------
  let w = 0, h = 0, k = 1, hz = 0, shore = 0, quality = 1, scale = 1;
  function size() {
    const r = cv.getBoundingClientRect();
    if (!r.width || !r.height) return;
    w = r.width; h = r.height;
    scale = Math.min(2, window.devicePixelRatio || 1) * quality;
    cv.width = Math.round(w * scale); cv.height = Math.round(h * scale);
    main.setTransform(scale, 0, 0, scale, 0, 0);
    k = clamp(Math.min(w / 900, h / 700), 0.72, 1.35);
    hz = h * 0.4;
    shore = h - clamp(h * 0.19, 118, 165);
    cacheFor = null;
    kick();
  }
  // 天空和沙滩不会动，画一次存起来，每帧直接贴；只有换时段或改窗口大小时重画
  const skyCv = document.createElement('canvas'), sandCv = document.createElement('canvas');
  let cacheFor = null;
  function cache() {
    if (cacheFor === P) return;
    cacheFor = P;
    for (const [c, y0, y1, paint] of [[skyCv, 0, hz + 2, paintSky], [sandCv, shore + 8, h, paintSand]]) {
      c.width = cv.width; c.height = Math.ceil((y1 - y0) * scale);
      ctx = c.getContext('2d');
      ctx.setTransform(scale, 0, 0, scale, 0, -y0 * scale);
      paint();
    }
    ctx = main;
  }
  function paintSky() {
    let g = ctx.createLinearGradient(0, 0, 0, hz);
    g.addColorStop(0, css(P.sky0)); g.addColorStop(0.55, css(P.sky1)); g.addColorStop(1, css(P.sky2));
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, hz + 2);
    const { x, y, R } = orbAt();
    g = ctx.createRadialGradient(x, y, R * 0.6, x, y, R * 5.5);
    g.addColorStop(0, css(P.glow, 0.62 - P.dark * 0.22)); g.addColorStop(0.4, css(P.glow, 0.17)); g.addColorStop(1, css(P.glow, 0));
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, hz);
    ctx.fillStyle = css(P.orb); ctx.beginPath(); circle(x, y, R); ctx.fill();
    if (P.dark > 0.5) {
      ctx.fillStyle = `rgba(170,165,140,${(P.dark - 0.5) * 0.55})`;
      ctx.beginPath(); circle(x - R * 0.35, y - R * 0.2, R * 0.2); circle(x + R * 0.32, y + R * 0.3, R * 0.26); circle(x + R * 0.2, y - R * 0.48, R * 0.12); circle(x - R * 0.25, y + R * 0.48, R * 0.1); ctx.fill();
    }
  }
  function paintSand() {
    ctx.beginPath(); ctx.moveTo(0, h);
    for (let x = 0; x <= w + 12; x += 12) ctx.lineTo(x, shore + 24 + Math.sin(x / 210 + 0.6) * 9 + Math.sin(x / 83) * 3);
    ctx.lineTo(w + 12, h); ctx.closePath();
    const g = ctx.createLinearGradient(0, shore, 0, h); g.addColorStop(0, css(P.sand0)); g.addColorStop(1, css(P.sand1));
    ctx.fillStyle = g; ctx.fill();
    for (const s of GRAINS) { ctx.fillStyle = `rgba(110,70,40,${s.a})`; ctx.fillRect(s.x * w, shore + 40 + s.y * (h - shore - 40), 1.6, 1.6); }
    shellsAndStars();
  }
  const orbAt = () => { const R = 34 * k; return { x: w * 0.74, y: Math.max(hz * P.orbY, 104 + R * 0.4), R }; };
  const T0 = performance.now();
  const clock = () => (reduce.matches ? 8 : (performance.now() - T0) / 1000);
  const yAt = (d) => hz + (shore - hz) * Math.pow(d, 1.45);
  const sAt = (d) => k * lerp(0.42, 1.45, d);
  const swell = (d, x, t) => {
    const a = 0.6 + d * 6.5, l = 46 + d * 150;
    return Math.sin(x / l + t * (0.45 + d * 0.35) + d * 23) * a + Math.sin(x / (l * 0.43) - t * 0.8 + d * 51) * a * 0.35;
  };
  const shoreY = (x, t) => shore + Math.sin(x / 210 + 0.6) * 9 + Math.sin(x / 83) * 3 + Math.sin(t * 0.7) * 5;

  // 固定种子：装饰每次都在同一个位置
  let seed = 20261223;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const STARS = Array.from({ length: 130 }, () => ({ x: rnd(), y: Math.pow(rnd(), 1.3), r: 0.5 + rnd() * 1.1, p: rnd() * TAU }));
  const CLOUDS = [[0.05, 0.3, 1.15], [0.42, 0.52, 0.8], [0.62, 0.24, 0.95], [0.95, 0.62, 0.7]].map(([x, y, s]) => ({ x, y, s, v: 0.0016 + rnd() * 0.0016 }));
  const GLITTER = Array.from({ length: 64 }, () => ({ d: rnd(), x: rnd() * 2 - 1, p: rnd() * TAU, v: 1 + rnd() * 2 }));
  const DASHES = Array.from({ length: 46 }, () => ({ d: 0.08 + rnd() * 0.9, x: rnd(), l: 0.5 + rnd(), p: rnd() * TAU }));
  const GRAINS = Array.from({ length: 150 }, () => ({ x: rnd(), y: rnd(), a: 0.1 + rnd() * 0.2 }));

  const LANTERNS = Array.from({ length: 9 }, (_, i) => ({ x: 0.24 + ((i * 0.37) % 1) * 0.66, p: (i * 0.618) % 1, s: 0.75 + rnd() * 0.6, v: 0.009 + rnd() * 0.005, q: rnd() * TAU }));

  // ---------- 形状 ----------
  const circle = (x, y, r) => { ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, TAU); };
  const GLASS = [[190, 236, 232], [178, 222, 168], [240, 205, 140]];

  function bottlePath() {
    ctx.beginPath();
    ctx.moveTo(-5, -30); ctx.lineTo(-5, -19);
    ctx.bezierCurveTo(-5, -12, -14, -11, -14, -1);
    ctx.lineTo(-14, 25); ctx.quadraticCurveTo(-14, 31, -8, 31);
    ctx.lineTo(8, 31); ctx.quadraticCurveTo(14, 31, 14, 25);
    ctx.lineTo(14, -1); ctx.bezierCurveTo(14, -11, 5, -12, 5, -19);
    ctx.lineTo(5, -30); ctx.closePath();
  }
  // out：信纸从瓶口抽出的比例；cork：瓶塞还在不在
  function bottle(x, y, ang, s, o = {}) {
    const g = GLASS[o.tint || 0], dim = 1 - P.dark * 0.12;
    ctx.save();
    ctx.translate(x, y); ctx.rotate(ang); ctx.scale(s, s);
    bottlePath();
    ctx.fillStyle = css(g, 0.5); ctx.fill();
    // 卷起来的信
    const up = (o.out || 0) * -46;
    ctx.save(); ctx.translate(0, up);
    ctx.fillStyle = css([255 * dim, 248 * dim, 226 * dim]);
    ctx.fillRect(-6, -7, 12, 31);
    ctx.fillStyle = css([222 * dim, 205 * dim, 166 * dim]);
    ctx.fillRect(3, -7, 3, 31);
    ctx.fillStyle = '#d2432c'; ctx.fillRect(-6, 6, 12, 3.4);
    ctx.restore();
    bottlePath();
    const lg = ctx.createLinearGradient(-14, 0, 14, 0);
    lg.addColorStop(0, css(g, 0.6)); lg.addColorStop(0.35, css(g, 0.08)); lg.addColorStop(1, css(mix(g, [20, 90, 100], 0.45), 0.55));
    ctx.fillStyle = lg; ctx.fill();
    ctx.strokeStyle = css(mix(g, [15, 70, 85], 0.6), 0.9); ctx.lineWidth = 1.5; ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.lineWidth = 2.4; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(-9.5, 2); ctx.lineTo(-9.5, 20); ctx.stroke();
    ctx.fillStyle = css(mix(g, [255, 255, 255], 0.35));
    ctx.fillRect(-6.5, -31, 13, 4);
    if (o.cork !== false) { ctx.fillStyle = '#b07a45'; ctx.fillRect(-4.6, -38, 9.2, 8); ctx.fillStyle = '#8d5d31'; ctx.fillRect(1.6, -38, 3, 8); }
    if (o.own) { // 自己的瓶子系着红丝带
      ctx.fillStyle = '#e2503a';
      ctx.fillRect(-6, -23, 12, 4.5);
      ctx.beginPath(); ctx.moveTo(4, -21); ctx.lineTo(17, -27); ctx.lineTo(14, -20.5); ctx.lineTo(18, -15); ctx.closePath(); ctx.fill();
    }
    ctx.restore();
  }

  function cloud(x, y, s) {
    ctx.save(); ctx.translate(x, y); ctx.scale(s, s);
    ctx.beginPath(); ctx.rect(-90, -80, 180, 80); ctx.clip();
    ctx.beginPath();
    circle(-46, -8, 20); circle(-20, -22, 27); circle(14, -30, 32); circle(44, -12, 24); circle(66, -2, 13); circle(-66, -1, 11);
    ctx.fill(); ctx.restore();
  }

  function land(t) {
    const x = w * 0.13, s = k;
    ctx.fillStyle = css(P.land);
    ctx.beginPath(); ctx.moveTo(x - 150 * s, hz + 1);
    ctx.bezierCurveTo(x - 100 * s, hz - 16 * s, x - 70 * s, hz - 40 * s, x - 20 * s, hz - 34 * s);
    ctx.bezierCurveTo(x + 30 * s, hz - 30 * s, x + 50 * s, hz - 12 * s, x + 120 * s, hz + 1);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = css(mix(P.land, P.sky2, 0.45));
    ctx.beginPath(); ctx.moveTo(w * 0.52, hz + 1);
    ctx.quadraticCurveTo(w * 0.58, hz - 17 * s, w * 0.64, hz + 1); ctx.fill();
    // 灯塔
    const lx = x - 14 * s, ly = hz - 34 * s;
    const lampY = ly - 47 * s;
    if (P.dark > 0.2) {
      const dir = Math.cos(t * 0.55), len = w * 0.5 * Math.abs(dir) + 30;
      const sign = dir < 0 ? -1 : 1, spread = 20 * k + 16;
      const bg = ctx.createLinearGradient(lx, 0, lx + sign * len, 0);
      bg.addColorStop(0, `rgba(255,240,190,${0.5 * P.dark})`); bg.addColorStop(1, 'rgba(255,240,190,0)');
      ctx.fillStyle = bg;
      ctx.beginPath(); ctx.moveTo(lx, lampY - 2); ctx.lineTo(lx + sign * len, lampY - spread); ctx.lineTo(lx + sign * len, lampY + spread); ctx.lineTo(lx, lampY + 2); ctx.fill();
    }
    const body = mix([250, 246, 238], P.land, 0.24 + P.dark * 0.45), red = mix([214, 74, 54], P.land, 0.1 + P.dark * 0.4);
    const band = (a, b, c) => {
      const half = (p) => lerp(6.5, 4.2, p) * s, y0 = ly + 4 * s - a * 44 * s, y1 = ly + 4 * s - b * 44 * s;
      ctx.fillStyle = css(c); ctx.beginPath();
      ctx.moveTo(lx - half(a), y0); ctx.lineTo(lx + half(a), y0); ctx.lineTo(lx + half(b), y1); ctx.lineTo(lx - half(b), y1); ctx.fill();
    };
    for (let i = 0; i < 5; i++) band(i / 5, (i + 1) / 5 + 0.01, i % 2 ? red : body);
    ctx.fillStyle = css(mix([255, 226, 140], P.land, 0.35 * (1 - P.dark)));
    ctx.fillRect(lx - 3.4 * s, lampY - 4 * s, 6.8 * s, 8 * s);
    ctx.fillStyle = css(red);
    ctx.beginPath(); ctx.moveTo(lx - 6 * s, lampY - 4 * s); ctx.lineTo(lx, lampY - 12 * s); ctx.lineTo(lx + 6 * s, lampY - 4 * s); ctx.fill();
  }

  function boat(t) {
    const x = ((0.42 + t * 0.0022) % 1.2 - 0.1) * w, y = hz + 7 * k + Math.sin(t) * 0.8, s = k * 0.9;
    ctx.save(); ctx.translate(x, y); ctx.rotate(Math.sin(t * 0.8) * 0.04); ctx.scale(s, s);
    ctx.fillStyle = css(mix([238, 112, 82], P.land, P.dark * 0.45));
    ctx.beginPath(); ctx.moveTo(1, -30); ctx.lineTo(1, -5); ctx.lineTo(18, -5); ctx.fill();
    ctx.beginPath(); ctx.moveTo(-2, -25); ctx.lineTo(-2, -5); ctx.lineTo(-13, -5); ctx.fill();
    ctx.fillStyle = css(mix([170, 72, 52], P.land, P.dark * 0.5));
    ctx.beginPath(); ctx.moveTo(-16, -3); ctx.lineTo(20, -3); ctx.lineTo(14, 4); ctx.lineTo(-11, 4); ctx.fill();
    ctx.restore();
  }

  function shellsAndStars() {
    const y0 = shore + 34, dim = P.dark * 0.45;
    const star = (x, y, s, a) => {
      ctx.fillStyle = css(mix([240, 122, 84], P.sand1, dim));
      ctx.beginPath();
      for (let i = 0; i < 10; i++) { const r = (i % 2 ? 4.6 : 11) * s, q = a + i * Math.PI / 5; ctx.lineTo(x + Math.cos(q) * r, y + Math.sin(q) * r); }
      ctx.closePath(); ctx.lineJoin = 'round'; ctx.lineWidth = 3 * s; ctx.strokeStyle = ctx.fillStyle; ctx.stroke(); ctx.fill();
    };
    const shell = (x, y, s, a, c) => {
      ctx.save(); ctx.translate(x, y); ctx.rotate(a); ctx.scale(s, s);
      ctx.fillStyle = css(mix(c, P.sand1, dim));
      ctx.beginPath(); ctx.moveTo(0, 8);
      for (let i = 0; i <= 5; i++) { const q = Math.PI * (1.08 + i * 0.168); ctx.quadraticCurveTo(Math.cos(q - 0.26) * 14, 6 + Math.sin(q - 0.26) * 14, Math.cos(q) * 11.5, 6 + Math.sin(q) * 11.5); }
      ctx.closePath(); ctx.fill();
      ctx.strokeStyle = 'rgba(120,60,50,.3)'; ctx.lineWidth = 1;
      for (let i = -2; i <= 2; i++) { ctx.beginPath(); ctx.moveTo(0, 7); ctx.lineTo(i * 4, -2 + Math.abs(i)); ctx.stroke(); }
      ctx.restore();
    };
    star(w * 0.1, y0 + 2, k * 0.95, 0.3);
    shell(w * 0.17, y0 + 14, k, -0.3, [255, 214, 196]);
    shell(w * 0.86, y0 - 2, k * 1.1, 0.4, [246, 178, 170]);
    if (w > 700) { star(w * 0.92, y0 + 38, k * 0.7, 1); shell(w * 0.06, y0 + 52, k * 0.8, 0.5, [255, 238, 214]); shell(w * 0.79, y0 + 46, k * 0.75, -0.5, [255, 226, 200]); }
  }

  function crabAt(x, y, s, t, wave) {
    const c = css(mix([226, 88, 58], P.sand1, P.dark * 0.3)), st = Math.sin(t * 17);
    ctx.save(); ctx.translate(x, y); ctx.scale(s, s);
    ctx.fillStyle = 'rgba(40,30,40,.16)'; ctx.beginPath(); ctx.ellipse(0, 11, 18, 3.5, 0, 0, TAU); ctx.fill();
    ctx.strokeStyle = c; ctx.fillStyle = c; ctx.lineWidth = 2.4; ctx.lineCap = 'round';
    for (const side of [-1, 1]) {
      for (let i = 0; i < 3; i++) { ctx.beginPath(); ctx.moveTo(side * 9, 3 + i); ctx.lineTo(side * (16 + i), 5 + i * 2); ctx.lineTo(side * (17 + i), 10 + (i % 2 ? st : -st)); ctx.stroke(); }
      const up = wave ? -8 - Math.abs(st) * 4 : 0;
      ctx.beginPath(); ctx.moveTo(side * 10, -2); ctx.lineTo(side * 17, -8 + up); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(side * 17, -10 + up); ctx.arc(side * 17, -12 + up, 5.4, side > 0 ? -1.1 : -1.5, side > 0 ? 4.6 : 4.2); ctx.closePath(); ctx.fill();
      ctx.beginPath(); ctx.moveTo(side * 4, -6); ctx.lineTo(side * 4, -12); ctx.stroke();
    }
    ctx.beginPath(); ctx.ellipse(0, 1, 13, 9, 0, 0, TAU); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.beginPath(); circle(-4, -13, 3); circle(4, -13, 3); ctx.fill();
    ctx.fillStyle = '#26222b'; ctx.beginPath(); circle(-3.6, -13, 1.4); circle(4.4, -13, 1.4); ctx.fill();
    ctx.strokeStyle = 'rgba(70,15,10,.65)'; ctx.lineWidth = 1.4; ctx.beginPath(); ctx.arc(0, 1, 4, 0.3, Math.PI - 0.3); ctx.stroke();
    ctx.restore();
  }

  function whaleAt(p, x, y, s) {
    const rise = Math.sin(p * Math.PI);
    ctx.save(); ctx.beginPath(); ctx.rect(x - 90 * s, y - 120 * s, 180 * s, 120 * s); ctx.clip();
    ctx.translate(x, y + 34 * s * (1 - rise)); ctx.scale(s, s);
    ctx.fillStyle = css(mix([52, 84, 120], P.near, 0.25 + P.dark * 0.3));
    ctx.beginPath(); ctx.moveTo(-46, 6); ctx.bezierCurveTo(-46, -30, 10, -38, 34, -8); ctx.quadraticCurveTo(44, 2, 56, -18); ctx.lineTo(62, -30); ctx.lineTo(70, -18); ctx.quadraticCurveTo(62, 8, 40, 10); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.beginPath(); circle(-30, -7, 2.4); ctx.fill();
    if (rise > 0.75) {
      ctx.strokeStyle = css(P.foam, (rise - 0.75) * 3.4); ctx.lineWidth = 3; ctx.lineCap = 'round';
      for (const q of [-1, 0, 1]) { ctx.beginPath(); ctx.moveTo(-10, -30); ctx.quadraticCurveTo(-10 + q * 5, -52, -10 + q * 16, -48 + Math.abs(q) * 8); ctx.stroke(); }
    }
    ctx.restore();
  }

  // 一团柔光：先画成小图，用的时候直接贴，比每帧建渐变省
  const glowCv = document.createElement('canvas');
  glowCv.width = glowCv.height = 96;
  {
    const c = glowCv.getContext('2d'), g = c.createRadialGradient(48, 48, 0, 48, 48, 48);
    g.addColorStop(0, 'rgba(255,206,120,1)'); g.addColorStop(0.35, 'rgba(255,184,92,.38)'); g.addColorStop(1, 'rgba(255,170,80,0)');
    c.fillStyle = g; c.fillRect(0, 0, 96, 96);
  }
  const glow = (x, y, rx, ry, a) => { ctx.globalAlpha = clamp(a, 0, 1); ctx.drawImage(glowCv, x - rx, y - ry, rx * 2, ry * 2); ctx.globalAlpha = 1; };

  // 孔明灯：黄昏和夜里从海平线慢慢升起来，水面有倒影
  function lanterns(t) {
    const on_ = clamp((P.dark - 0.3) * 5, 0, 1);
    if (!on_) return;
    for (const l of LANTERNS) {
      const p = (l.p + t * l.v) % 1, s = l.s * k * lerp(1, 0.55, p);
      const x = (l.x + p * 0.07) * w + Math.sin(t * 0.35 + l.q) * 9 * k, y = lerp(hz - 6, -30, p);
      const a = on_ * clamp(p * 9, 0, 1) * clamp((1 - p) * 5, 0, 1), flick = 0.86 + Math.sin(t * 3.1 + l.q * 5) * 0.1;
      glow(x, y, 30 * s, 30 * s, a * 0.75 * flick);
      glow(x, hz + (hz - y) * 0.3 + 8, 10 * s, 24 * s, a * 0.4 * (1 - p));
      ctx.globalAlpha = a;
      ctx.fillStyle = '#f08a3c';
      ctx.beginPath(); ctx.moveTo(x - 4.6 * s, y + 7 * s); ctx.quadraticCurveTo(x - 9 * s, y - 8 * s, x, y - 9 * s); ctx.quadraticCurveTo(x + 9 * s, y - 8 * s, x + 4.6 * s, y + 7 * s); ctx.fill();
      ctx.fillStyle = '#ffe3a0'; ctx.beginPath(); ctx.ellipse(x, y + 3 * s, 3.4 * s, 4.4 * s, 0, 0, TAU); ctx.fill();
      ctx.globalAlpha = 1;
    }
  }

  // 一小群鱼接连跃出水面
  function fishJump() {
    const d = 0.26 + Math.random() * 0.3, dir = Math.random() < 0.5 ? -1 : 1, x0 = w * (0.25 + Math.random() * 0.5), s = sAt(d), y0 = yAt(d);
    for (let i = 0; i < 3; i++) setTimeout(() => {
      if (reduce.matches || document.hidden) return;
      const x = x0 - dir * i * 26 * s, far = 92 * s, up = (54 - i * 8) * s;
      ripple(x, y0, s * 0.6);
      add(900, (p) => {
        const c = Math.cos(p * Math.PI);
        ctx.save(); ctx.translate(x + dir * far * p, y0 - Math.sin(p * Math.PI) * up);
        ctx.scale(dir * s * 0.95, s * 0.95); ctx.rotate(-c * 0.95);
        ctx.fillStyle = css(mix([84, 128, 156], P.near, P.dark * 0.45));
        ctx.beginPath(); ctx.moveTo(14, 0); ctx.quadraticCurveTo(2, -9, -10, -1); ctx.lineTo(-18, -7); ctx.lineTo(-16, 0); ctx.lineTo(-18, 7); ctx.lineTo(-10, 1); ctx.quadraticCurveTo(2, 8, 14, 0); ctx.fill();
        ctx.fillStyle = css(mix([236, 246, 248], P.near, P.dark * 0.35));
        ctx.beginPath(); ctx.moveTo(13, 0.6); ctx.quadraticCurveTo(2, 8, -9, 1); ctx.quadraticCurveTo(3, 3, 13, 0.6); ctx.fill();
        ctx.fillStyle = '#1c2a35'; ctx.beginPath(); circle(8.5, -1.6, 1.2); ctx.fill();
        ctx.restore();
      }, () => splash(x + dir * far, y0, s * 0.5));
    }, i * 170);
  }

  // 指针划过海面留下的光点，夜里像荧光海
  const trail = [];
  function sparkle(x, y) {
    const now = performance.now(), last = trail[trail.length - 1];
    if (reduce.matches || y < hz + 6 || y > shore || (last && now - last.t0 < 28)) return;
    const s = sAt(Math.pow((y - hz) / (shore - hz), 1 / 1.45));
    trail.push({ t0: now, x: x + (Math.random() - 0.5) * 26 * s, y: y + (Math.random() - 0.5) * 12 * s, r: (1.3 + Math.random() * 2.2) * s, vx: (Math.random() - 0.5) * 16 });
    if (trail.length > 60) trail.shift();
  }
  function drawTrail(now) {
    while (trail.length && now - trail[0].t0 > 1300) trail.shift();
    const c = mix([255, 255, 255], [112, 246, 228], P.dark);
    for (const o of trail) {
      const p = (now - o.t0) / 1300, a = Math.sin(Math.min(1, p * 5) * Math.PI / 2) * (1 - p), x = o.x + o.vx * p;
      if (P.dark > 0.3) { ctx.fillStyle = css(c, a * 0.2 * P.dark); ctx.beginPath(); ctx.ellipse(x, o.y, o.r * 4.5, o.r * 2.4, 0, 0, TAU); ctx.fill(); }
      ctx.fillStyle = css(c, a); ctx.beginPath(); ctx.ellipse(x, o.y, o.r * 1.5, o.r * 0.8, 0, 0, TAU); ctx.fill();
    }
  }

  function pill(text, x, y) {
    ctx.font = '600 13px system-ui, "PingFang SC", "Microsoft YaHei", sans-serif';
    const tw = ctx.measureText(text).width + 22;
    x = clamp(x, tw / 2 + 8, w - tw / 2 - 8);
    ctx.fillStyle = '#fffdf6'; ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x - tw / 2, y - 14, tw, 28, 14); else ctx.rect(x - tw / 2, y - 14, tw, 28);
    ctx.fill();
    ctx.fillStyle = '#20343f'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(text, x, y + 0.5);
  }

  // ---------- 会动的东西 ----------
  const floats = [];         // { x, d, ph, tint, own, hooked }
  const flying = new Set();  // 还在空中的、自己的瓶子
  const fx = [];             // 水花、涟漪、扔、捞
  let hover = null, crab = null, whale = null, shoot = null;
  let nextCrab = T0 + 3500, nextWhale = T0 + 14000, nextShoot = T0 + 5000, nextFish = T0 + 2500;

  function spot() { // 在十几个随机位置里挑离别的瓶子最远的
    let best = null, bd = -1;
    for (let i = 0; i < 16; i++) {
      const c = { x: 0.09 + Math.random() * 0.82, d: 0.2 + Math.random() * 0.56 };
      let m = 9;
      for (const f of floats) m = Math.min(m, Math.hypot((f.x - c.x) * Math.max(1, w / 500), (f.d - c.d) * 1.3));
      if (m > bd) { bd = m; best = c; }
    }
    return { ...best, ph: Math.random() * TAU, tint: Math.floor(Math.random() * 3) };
  }
  // others：能捞的瓶子数；mine：自己还漂着的瓶子 id
  function setBottles(others, mine) {
    const own = mine.slice(0, 3), want = clamp(others, 0, w < 600 ? 5 : 8);
    for (let i = floats.length - 1; i >= 0; i--) if (floats[i].own && !own.includes(floats[i].own)) floats.splice(i, 1);
    for (const id of own) if (!flying.has(id) && !floats.some((f) => f.own === id)) floats.push({ ...spot(), own: id });
    let n = floats.filter((f) => !f.own).length;
    while (n < want) { floats.push(spot()); n++; }
    for (let i = floats.length - 1; i >= 0 && n > want; i--) if (!floats[i].own && !floats[i].hooked) { floats.splice(i, 1); n--; }
    floats.sort((a, b) => a.d - b.d);
    kick();
  }
  function place(f, t) {
    const x = (f.x + Math.sin(t * 0.05 + f.ph) * 0.02) * w;
    return { x, y: yAt(f.d) + swell(f.d, x, t), s: sAt(f.d) };
  }
  function drawFloat(f, t) {
    const q = place(f, t), s = q.s * (hover === f ? 1.1 : 1), jolt = f.hooked ? Math.sin(t * 22) * 0.16 : 0;
    const ang = (f.ph > 3 ? 1 : -1) * 0.62 + Math.sin(t * 0.9 + f.ph) * 0.13 + jolt;
    const cy = q.y - 9 * s, o = { tint: f.tint, own: f.own };
    f.at = { x: q.x, y: cy, r: Math.max(28, 36 * s) };
    if (P.dark > 0.3) glow(q.x, cy + 4 * s, 62 * s, 48 * s, (P.dark - 0.3) * (0.62 + Math.sin(t * 1.3 + f.ph) * 0.14));   // 夜里信在瓶子里发光
    ctx.save(); ctx.globalAlpha = 0.22; bottle(q.x, cy, ang, s, o); ctx.restore();   // 水下的部分
    ctx.save(); ctx.beginPath(); ctx.rect(q.x - 70 * s, cy - 70 * s, 140 * s, q.y + 5 * s - cy + 70 * s); ctx.clip();
    bottle(q.x, cy, ang, s, o); ctx.restore();
    ctx.strokeStyle = css(P.foam, 0.65); ctx.lineWidth = Math.max(1, 1.7 * s);
    const rr = 1 + Math.sin(t * 1.6 + f.ph) * 0.07;
    ctx.beginPath(); ctx.ellipse(q.x, q.y + 5 * s, 25 * s * rr, 4.6 * s, 0, 0.15, Math.PI - 0.15); ctx.stroke();
    ctx.strokeStyle = css(P.foam, 0.28);
    ctx.beginPath(); ctx.ellipse(q.x, q.y + 6 * s, 37 * s * rr, 7.5 * s, 0, 0.3, Math.PI - 0.3); ctx.stroke();
  }

  // ---------- 画一帧 ----------
  const LAYERS = 11;
  function draw() {
    if (!w) return;
    const now = performance.now(), t = clock(), live = !reduce.matches;
    if (fade) {
      const p = clamp((now - fade.t0) / 1400, 0, 1), n = {};
      for (const c in fade.to) n[c] = Array.isArray(fade.to[c]) ? mix(fade.from[c], fade.to[c], p) : lerp(fade.from[c], fade.to[c], p);
      P = n; if (p >= 1) fade = null;
    }

    cache();
    const { x: ox, y: oy, R } = orbAt();
    draw.orb = { x: ox, y: oy, r: R + 14 };
    ctx.drawImage(skyCv, 0, 0, w, skyCv.height / scale);
    if (P.dark > 0.1) {
      ctx.fillStyle = '#fff';
      for (const s of STARS) {
        if (Math.hypot(s.x * w - ox, s.y * hz * 0.92 - oy) < R + 3) continue;
        ctx.globalAlpha = P.dark * (0.35 + 0.6 * Math.abs(Math.sin(t * 0.6 + s.p))) * (1 - s.y * 0.7);
        ctx.beginPath(); circle(s.x * w, s.y * hz * 0.92, s.r); ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
    if (live && P.dark > 0.9 && !shoot && now > nextShoot) shoot = { t0: now, x: w * (0.25 + Math.random() * 0.5), y: hz * (0.1 + Math.random() * 0.25) };
    if (shoot) {
      const p = (now - shoot.t0) / 1000;
      if (p >= 1) { shoot = null; nextShoot = now + 9000 + Math.random() * 12000; } else {
        const x = shoot.x - p * 220 * k, y = shoot.y + p * 90 * k, tx = x + 90 * k, ty = y - 37 * k;
        const sg = ctx.createLinearGradient(x, y, tx, ty);
        sg.addColorStop(0, `rgba(255,255,255,${Math.sin(p * Math.PI)})`); sg.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.strokeStyle = sg; ctx.lineWidth = 2.2; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(tx, ty); ctx.stroke();
      }
    }

    for (const c of CLOUDS) {
      ctx.fillStyle = css(P.cloud, 0.85 - P.dark * 0.35);
      cloud((((c.x + t * c.v) % 1.3) - 0.15) * w, hz * c.y + 34, c.s * k);
    }
    if (P.dark < 0.4) { // 海鸥
      ctx.strokeStyle = `rgba(48,72,90,${0.8 - P.dark * 2})`; ctx.lineWidth = 2.2; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      for (let i = 0; i < 4; i++) {
        const x = ((t * 0.011 + 0.2 + i * 0.045 + (i > 2 ? 0.4 : 0)) % 1.2 - 0.1) * w, y = hz * (0.6 + (i % 2) * 0.07) + Math.sin(t * 0.7 + i) * 6;
        const f = Math.sin(t * 5 + i * 1.7) * 4 * k, a = 10 * k;
        ctx.beginPath(); ctx.moveTo(x - a, y - f); ctx.quadraticCurveTo(x - a * 0.4, y - 5 * k - f * 0.4, x, y); ctx.quadraticCurveTo(x + a * 0.4, y - 5 * k - f * 0.4, x + a, y - f); ctx.stroke();
      }
    }
    land(t);

    // 海：一层层往岸边推，瓶子插在对应的远近之间
    ctx.fillStyle = css(P.far); ctx.fillRect(0, hz, w, yAt(1.5 / LAYERS) - hz + 8);
    lanterns(t);
    boat(t);
    if (live && now > nextFish) { nextFish = now + 7000 + Math.random() * 8000; fishJump(); }
    if (live && !whale && now > nextWhale) whale = { t0: now, x: w * (0.3 + Math.random() * 0.35), d: 0.14 };
    let fi = 0;
    for (let i = 1; i <= LAYERS; i++) {
      const d = i / LAYERS;
      const c = d < 0.45 ? mix(P.far, P.mid, d / 0.45) : mix(P.mid, P.near, (d - 0.45) / 0.55);
      ctx.beginPath();
      for (let x = 0; x <= w + 12; x += 12) { const y = yAt(d - 0.5 / LAYERS) + swell(d, x, t); if (x) ctx.lineTo(x, y); else ctx.moveTo(x, y); }
      const low = i === LAYERS ? shore + 40 : yAt(d + 0.5 / LAYERS) + 16;   // 只画到下一道浪盖住的地方
      ctx.lineTo(w + 12, low); ctx.lineTo(0, low); ctx.closePath();
      const y0 = yAt(d - 0.5 / LAYERS), lg = ctx.createLinearGradient(0, y0 - 6, 0, y0 + 14 + d * 60);
      lg.addColorStop(0, css(mix(c, P.foam, 0.17))); lg.addColorStop(1, css(c));
      ctx.fillStyle = lg; ctx.fill();
      if (whale && whale.d <= d) {
        const p = (now - whale.t0) / 6500;
        if (p >= 1) { whale = null; nextWhale = now + 25000 + Math.random() * 25000; } else if (whale.d > d - 1 / LAYERS) {
          const y = yAt(whale.d) + 10 * k; whale.at = { x: whale.x, y: y - 14 * k, r: 44 * k };
          whaleAt(p, whale.x, y, k * 0.85);
        }
      }
      while (fi < floats.length && floats[fi].d <= d) drawFloat(floats[fi++], t);
    }
    // 倒影和细浪
    ctx.fillStyle = css(P.orb);
    for (const s of GLITTER) {
      const a = Math.pow(Math.max(0, Math.sin(t * s.v + s.p)), 2); if (a < 0.05) continue;
      const y = yAt(s.d), half = R * (0.5 + s.d * 1.9), len = (5 + s.d * 26) * k;
      ctx.globalAlpha = a * (0.75 - s.d * 0.4);
      ctx.beginPath(); ctx.ellipse(ox + s.x * half, y, len / 2, 0.8 + s.d * 1.3, 0, 0, TAU); ctx.fill();
    }
    ctx.strokeStyle = css(P.foam); ctx.lineCap = 'round';
    for (const s of DASHES) {
      ctx.globalAlpha = 0.07 + 0.2 * Math.abs(Math.sin(t * 0.5 + s.p)); ctx.lineWidth = 0.8 + s.d * 1.4;
      const l = s.l * (8 + s.d * 34) * k, x = ((s.x + t * 0.003) % 1) * w, y = yAt(s.d) + swell(s.d, x, t);
      ctx.beginPath(); ctx.moveTo(x - l, y); ctx.quadraticCurveTo(x, y - 2 - s.d * 4, x + l, y); ctx.stroke();
    }
    ctx.globalAlpha = 1;

    drawTrail(now);

    // 沙滩：湿沙、泡沫边、干沙
    const edge = (off) => { ctx.beginPath(); for (let x = 0; x <= w + 12; x += 12) { const y = shoreY(x, t) + off + Math.sin(x / 26 + t * 1.3) * 1.6; if (x) ctx.lineTo(x, y); else ctx.moveTo(x, y); } };
    const under = () => { ctx.lineTo(w + 12, shore + 46); ctx.lineTo(0, shore + 46); ctx.closePath(); };
    edge(-7); under(); ctx.fillStyle = css(P.foam, 0.3); ctx.fill();
    edge(0); under(); ctx.fillStyle = css(P.foam, 0.92); ctx.fill();
    edge(5); under(); ctx.fillStyle = css(mix(P.sand1, [96, 66, 72], 0.26)); ctx.fill();
    ctx.drawImage(sandCv, 0, shore + 8, w, sandCv.height / scale);

    if (live && !crab && now > nextCrab) crab = { x: Math.random() < 0.5 ? -30 : w + 30, wait: 0 };
    if (crab) {
      if (!crab.dir) crab.dir = crab.x < 0 ? 1 : -1;
      const dt = Math.min(0.05, (now - (crab.last || now)) / 1000); crab.last = now;
      if (now > crab.wait) crab.x += crab.dir * dt * 62;
      const y = shore + 44; crab.at = { x: crab.x, y, r: 30 };
      crabAt(crab.x, y, k * 1.05, now > crab.wait ? t : 0.05 + Math.floor(t * 4) * 0.05, now < crab.wait);
      if (crab.say && now < crab.wait) pill(crab.say, crab.x, y - 44 * k);
      if (crab.x < -40 || crab.x > w + 40) { crab = null; nextCrab = now + 9000 + Math.random() * 14000; }
    }

    if (hover && floats.includes(hover) && hover.at && !hover.hooked) pill(hover.own ? '我的瓶子' : '捞起来', hover.at.x, hover.at.y - 50 * sAt(hover.d) - 14);

    for (let i = fx.length - 1; i >= 0; i--) {
      const f = fx[i], p = clamp((now - f.t0) / f.dur, 0, 1);
      f.draw(p, t);
      if (p >= 1) { fx.splice(i, 1); if (f.done) f.done(); }
    }
  }
  const add = (dur, drawFn, done) => { fx.push({ t0: performance.now(), dur, draw: drawFn, done }); kick(); };

  let raf = 0;
  // 机器吃力就降低画布精度，海面本来就柔和，看不太出来
  let slow = 0, prev = 0;
  function pace(ts) {
    const gap = ts - prev; prev = ts;
    if (reduce.matches || gap > 1000) { slow = 0; return; }
    slow = gap > 45 ? slow + 1 : Math.max(0, slow - 1);
    if (slow > 12 && quality > 0.5) { quality = Math.max(0.5, quality - 0.25); slow = 0; size(); }
  }
  function loop(ts) { raf = 0; pace(ts); draw(); if (!document.hidden && (!reduce.matches || fx.length)) raf = requestAnimationFrame(loop); }
  function kick() { if (!raf) raf = requestAnimationFrame(loop); }
  document.addEventListener('visibilitychange', kick);

  function ripple(x, y, s) {
    add(1100, (p) => {
      ctx.lineWidth = 2;
      for (const q of [p, p - 0.25]) { if (q <= 0) continue; ctx.strokeStyle = css(P.foam, (1 - p) * 0.8); ctx.beginPath(); ctx.ellipse(x, y, 46 * s * q, 11 * s * q, 0, 0, TAU); ctx.stroke(); }
    });
  }
  function splash(x, y, s) {
    ripple(x, y, s * 1.5);
    const drops = Array.from({ length: 14 }, () => ({ a: -Math.PI * (0.15 + Math.random() * 0.7), v: 40 + Math.random() * 65, r: 1.5 + Math.random() * 2.6 }));
    add(850, (p) => {
      ctx.fillStyle = css(P.foam, 1 - p * p); ctx.beginPath();
      for (const o of drops) circle(x + Math.cos(o.a) * o.v * p * s, y + Math.sin(o.a) * o.v * 1.5 * p * s + 120 * p * p * s, o.r * s);
      ctx.fill();
    });
  }

  // 扔：从岸边抛出去，落水后变成自己的瓶子
  function throwBottle(id) {
    const f = { ...spot(), own: id }; f.d = 0.32 + Math.random() * 0.3;
    const land_ = () => { flying.delete(id); if (!floats.some((x) => x.own === id)) floats.push(f); floats.sort((a, b) => a.d - b.d); };
    if (reduce.matches) { land_(); kick(); return; }
    flying.add(id);
    const x0 = w / 2, y0 = h - 40, to = place(f, clock()), s0 = k * 1.9;
    add(1250, (p) => {
      bottle(lerp(x0, to.x, p), lerp(y0, to.y, p) - Math.sin(p * Math.PI) * h * 0.34, p * TAU * 1.5 + 0.4, lerp(s0, to.s, p), f);
    }, () => { land_(); splash(to.x, to.y, to.s); });
  }

  // 捞：瓶子飞到眼前 → 瓶塞弹开 → 信纸抽出来。定时器兜底，页面在后台也不会卡住
  function catchBottle(i) {
    return new Promise((resolve) => {
      let f = floats[i];
      if (!f || f.own) f = floats.find((x) => x.hooked) || floats.filter((x) => !x.own).pop();
      if (f) floats.splice(floats.indexOf(f), 1); else f = spot();
      hover = null;
      if (reduce.matches) { kick(); resolve(); return; }
      const from = place(f, clock()), cx = w / 2, cy = h * 0.46, S = clamp(h / 330, 1.9, 2.9), spin = f.ph > 3 ? 0.62 : -0.62;
      splash(from.x, from.y, from.s);
      add(2150, (p) => {
        const ms = p * 2150, a = ease(clamp(ms / 850, 0, 1)), pop = clamp((ms - 1050) / 700, 0, 1), out = ease(clamp((ms - 1250) / 700, 0, 1));
        ctx.fillStyle = `rgba(8,22,40,${0.5 * a})`; ctx.fillRect(0, 0, w, h);
        const wob = ms > 850 && ms < 1050 ? Math.sin(ms / 14) * 0.07 : 0;
        const x = lerp(from.x, cx, a), y = lerp(from.y, cy, a) - Math.sin(a * Math.PI) * 50;
        const s = lerp(from.s, S, a);
        if (pop) {
          g2(x, y - 34 * S, 150 * k * ease(pop), 0.45 * (1 - pop));
        }
        bottle(x, y, lerp(spin, 0, a) + wob, s, { ...f, cork: !pop, out });
        if (pop && pop < 1) {
          ctx.save(); ctx.translate(x + pop * 90, y - 36 * S - Math.sin(pop * 2.4) * 120 + pop * pop * 70); ctx.rotate(pop * 9); ctx.scale(S, S); ctx.globalAlpha = 1 - pop * pop;
          ctx.fillStyle = '#b07a45'; ctx.fillRect(-4.6, -4, 9.2, 8); ctx.restore();
          for (let j = 0; j < 14; j++) {
            const q = j / 14 * TAU + 0.2, r = ease(pop) * (60 + (j % 3) * 22);
            ctx.fillStyle = ['#ffd86b', '#ffffff', '#ff8a6b'][j % 3]; ctx.globalAlpha = 1 - pop;
            ctx.beginPath(); circle(x + Math.cos(q) * r, y - 34 * S + Math.sin(q) * r, 3.4); ctx.fill();
          }
          ctx.globalAlpha = 1;
        }
      });
      setTimeout(resolve, 2100);
    });
  }
  function g2(x, y, r, a) {
    if (r <= 1) return;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r); g.addColorStop(0, `rgba(255,236,170,${a})`); g.addColorStop(1, 'rgba(255,236,170,0)');
    ctx.fillStyle = g; ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }

  // ---------- 点 ----------
  const near = (o, x, y) => o && o.at && Math.hypot(x - o.at.x, y - o.at.y) < o.at.r;
  function find(x, y) {
    if (near(crab, x, y)) return { crab: true };
    let best = null, bd = 1e9;
    for (const f of floats) if (near(f, x, y)) { const m = Math.hypot(x - f.at.x, y - f.at.y); if (m < bd) { bd = m; best = f; } }
    if (best) return { f: best };
    if (near(whale, x, y)) return { whale: true };
    const o = draw.orb; if (o && Math.hypot(x - o.x, y - o.y) < o.r) return { orb: true };
    return null;
  }
  const xy = (e) => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const LINES = ['我只是路过', '横着走才是正经走法', '别捞我，我不是瓶子', '今天的沙子有点烫脚', '你也在等回信吗？', '刚才那个浪不是我弄的'];
  cv.addEventListener('pointermove', (e) => {
    sparkle(...xy(e));
    if (e.pointerType === 'touch') return;
    const o = find(...xy(e)); hover = o && o.f ? o.f : null;
    cv.style.cursor = o ? 'pointer' : ''; if (reduce.matches) kick();
  });
  cv.addEventListener('pointerleave', () => { hover = null; });
  cv.addEventListener('click', (e) => {
    const [x, y] = xy(e), o = find(x, y);
    if (!o) { if (y > hz + 6 && y < shore) ripple(x, y, sAt(Math.pow((y - hz) / (shore - hz), 1 / 1.45))); return; }
    if (o.crab) { crab.wait = performance.now() + 2600; crab.say = LINES[Math.floor(Math.random() * LINES.length)]; }
    else if (o.whale) on.onSay('鲸鱼冲你喷了一口水');
    else if (o.orb) { manual = true; setTime(ORDER[(ORDER.indexOf(tod) + 1) % 4]); }
    else if (o.f) on.onBottle(o.f.own || null, floats.indexOf(o.f));
  });

  new ResizeObserver(size).observe(cv);
  size();
  on.onTime(tod);
  return {
    setBottles, throwBottle, catchBottle, wake: kick, setTime(n) { manual = true; setTime(n); },
    hook(i, yes) { let f = floats[i]; if (yes && (!f || f.own)) f = floats.filter((x) => !x.own).pop(); if (yes) { if (f) f.hooked = true; } else floats.forEach((x) => { x.hooked = false; }); kick(); },
  };
};
