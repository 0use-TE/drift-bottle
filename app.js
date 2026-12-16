/* 漂流瓶 · 前端逻辑
 * 打开页面 → 匿名登录 → 读“我的瓶子” → 订阅实时（新回复、瓶子被捞）
 * 扔 / 捞 / 回复 / 收回 都调用数据库函数，服务器做权限和频率检查。
 * 没有配置 Supabase 时进入本地试玩模式，用几张示例纸条演示。
 */
(() => {
  'use strict';

  const cfg = window.APP_CONFIG || {};
  const ONLINE = !!(cfg.supabaseUrl && cfg.supabaseKey && window.supabase);

  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* 无痕模式等 */ } },
  };
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');

  // ---------- 状态 ----------
  let uid = null;
  let readOnly = false;
  let floating = 0;
  const data = { mine: [], picks: [], replies: [] };
  let seen = {};
  try { seen = JSON.parse(store.get('db-seen') || '{}') || {}; } catch { seen = {}; }

  // ---------- 时间 ----------
  function dur(ms) {
    const s = Math.max(0, ms / 1000);
    if (s < 60) return '不到一分钟';
    if (s < 3600) return `${Math.floor(s / 60)} 分钟`;
    if (s < 86400) return `${Math.floor(s / 3600)} 小时`;
    return `${Math.floor(s / 86400)} 天`;
  }
  function ago(iso) {
    const ms = Date.now() - new Date(iso).getTime();
    return ms < 60000 ? '刚刚' : dur(ms) + '前';
  }

  // ---------- 后端：Supabase ----------
  function remoteApi() {
    let sb = null, chan = null;
    const must = (r) => { if (r.error) throw r.error; return r.data; };
    return {
      async init() {
        sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, {
          auth: { persistSession: true, autoRefreshToken: true },
        });
        let { data: { session } } = await sb.auth.getSession();
        if (!session) {
          const r = await sb.auth.signInAnonymously();
          if (r.error) throw r.error;
          session = r.data.session;
        }
        uid = session.user.id;
      },
      async stats() { return must(await sb.rpc('bottle_stats')); },
      async throwBottle(body, sig) { return must(await sb.rpc('bottle_throw', { pbody: body, psig: sig || null })); },
      async pick() { return must(await sb.rpc('bottle_pick')); },
      async reply(bid, picker, body) { return must(await sb.rpc('bottle_reply', { pbottle: bid, ppicker: picker, pbody: body })); },
      async retract(bid) { return must(await sb.rpc('bottle_retract', { pbottle: bid })); },
      async loadAll() {
        const [m, p, r] = await Promise.all([
          sb.from('bottle_bottles').select('id,body,signature,pick_count,hidden,created_at')
            .eq('author', uid).order('id', { ascending: false }),
          sb.from('bottle_picks').select('bottle_id,picker,owner,picked_at,bottle:bottle_bottles(id,body,signature,created_at,pick_count)')
            .order('picked_at', { ascending: false }),
          sb.from('bottle_replies').select('id,bottle_id,picker,owner,author,body,created_at')
            .order('id', { ascending: true }).limit(1000),
        ]);
        return { mine: must(m), picks: must(p), replies: must(r) };
      },
      subscribe(h) {
        chan = sb.channel('bottle-inbox')
          .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'bottle_replies' }, (e) => h.reply(e.new))
          .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'bottle_picks' }, (e) => h.pick(e.new))
          .subscribe((status) => h.status(status));
      },
    };
  }

  // ---------- 后端：本地试玩 ----------
  function demoApi() {
    const day = 86400000, now = Date.now();
    const samples = [
      { id: 9001, body: '今天在地铁上看到一个小孩把橘子皮剥成了一朵花，他妈妈一路都在笑。希望捞到这个瓶子的人，今天也遇到一件小小的好事。', signature: '示例纸条', created_at: new Date(now - 3 * day).toISOString(), pick_count: 1 },
      { id: 9002, body: '如果你正在为一件事犹豫，就先做十分钟试试。十分钟以后再决定要不要继续。', signature: '示例纸条', created_at: new Date(now - 9 * day).toISOString(), pick_count: 4 },
      { id: 9003, body: '我在学做饭，昨天第一次把番茄炒蛋做得不咸了。你最近学会了什么？', signature: null, created_at: new Date(now - 26 * 3600000).toISOString(), pick_count: 0 },
    ];
    let next = 1;
    return {
      async init() { uid = 'me'; },
      async stats() { return { floating: samples.length + data.mine.filter((b) => !b.hidden).length }; },
      async throwBottle() { return { id: next++, created_at: new Date().toISOString() }; },
      async pick() {
        const left = samples.filter((b) => !data.picks.some((p) => p.bottle_id === b.id));
        if (!left.length) return null;
        const b = left[Math.floor(Math.random() * left.length)];
        b.pick_count++;
        return { ...b, picked_at: new Date().toISOString() };
      },
      async reply(bid, picker) {
        const r = { id: 100000 + next++, created_at: new Date().toISOString() };
        if (picker === uid) {
          setTimeout(() => onReplyEvent({
            id: 100000 + next++, bottle_id: bid, picker, owner: 'demo', author: 'demo',
            body: '（示例回信）谢谢你捞到我的瓶子！真的有人在看，感觉很奇妙。', created_at: new Date().toISOString(),
          }), 2500);
        }
        return r;
      },
      async retract() { return null; },
      async loadAll() { return null; },
      subscribe() { /* 本地模式没有实时 */ },
    };
  }

  const api = ONLINE ? remoteApi() : demoApi();

  // ---------- 数据工具 ----------
  const tkey = (bid, picker) => bid + ':' + picker;
  const myPicks = () => data.picks.filter((p) => p.picker === uid);
  const picksOf = (bid) => data.picks
    .filter((p) => p.bottle_id === bid && p.picker !== uid)
    .sort((a, b) => new Date(a.picked_at) - new Date(b.picked_at));
  const thread = (bid, picker) => data.replies.filter((r) => r.bottle_id === bid && r.picker === picker);
  const isMine = (bid) => data.mine.some((b) => b.id === bid);

  function unreadThread(bid, picker) {
    const s = seen[tkey(bid, picker)] || 0;
    return data.replies.some((r) => r.bottle_id === bid && r.picker === picker && r.author !== uid && r.id > s);
  }
  function unreadBottle(bid) {
    if (isMine(bid)) return picksOf(bid).some((p) => unreadThread(bid, p.picker));
    return unreadThread(bid, uid);
  }
  function markSeen(bid) {
    for (const r of data.replies) {
      if (r.bottle_id !== bid) continue;
      const k = tkey(bid, r.picker);
      if ((seen[k] || 0) < r.id) seen[k] = r.id;
    }
    store.set('db-seen', JSON.stringify(seen));
    updateBadge();
  }
  function updateBadge() {
    const ids = new Set([...data.mine.map((b) => b.id), ...myPicks().map((p) => p.bottle_id)]);
    let n = 0;
    for (const id of ids) if (unreadBottle(id)) n++;
    const el = $('#badge');
    el.textContent = String(n);
    el.hidden = n === 0;
  }

  // ---------- 提示 ----------
  let toastTimer = 0;
  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
  }
  function banner(msg) {
    const el = $('#banner');
    el.textContent = msg || '';
    el.hidden = !msg;
  }
  function showCount() {
    $('#seaCount').textContent = floating > 0 ? `海面上漂着 ${floating} 个瓶子 · 点一个就能捞` : '海面上还没有瓶子，扔第一个吧';
  }

  // ---------- 海面动画 ----------
  const sea = (() => {
    const cv = $('#sea');
    const ctx = cv.getContext('2d');
    const C = {};
    const darkQ = window.matchMedia('(prefers-color-scheme: dark)');
    let w = 0, h = 0, dpr = 1, raf = 0;
    const t0 = performance.now();
    const floats = [];
    const anims = [];
    let rest = null;
    let crab = null;
    let nextCrab = performance.now() + 5000;
    let shoot = null;
    let nextStar = performance.now() + 5000;
    const handlers = { bottle: null, crab: null };
    const TINTS = ['rgba(200,244,238,.62)', 'rgba(196,232,176,.62)', 'rgba(244,222,170,.62)'];
    const SHELL_COLORS = ['#f2b6a0', '#fde7c8', '#e9a3bd'];

    // 固定种子的随机数：装饰物每次打开位置都一样
    function rng(seed) {
      let s = seed >>> 0;
      return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
    }
    const rnd = rng(20261216);
    const STARS = Array.from({ length: 80 }, () => ({ x: rnd(), y: rnd(), s: 0.6 + rnd() * 1.3, p: rnd() * 6.28 }));
    const CLOUDS = Array.from({ length: 5 }, () => ({ x: rnd(), y: 0.12 + rnd() * 0.45, s: 0.6 + rnd() * 0.9, v: 0.004 + rnd() * 0.008 }));
    const GLINTS = Array.from({ length: 28 }, () => ({ x: rnd(), y: rnd(), p: rnd() * 6.28, sp: 0.8 + rnd() * 1.6 }));
    const GRAINS = Array.from({ length: 160 }, () => ({ x: rnd(), y: rnd(), s: 0.8 + rnd() * 1.2 }));
    const SHELLS = Array.from({ length: 9 }, () => ({ x: 0.03 + rnd() * 0.94, y: 0.12 + rnd() * 0.5, kind: Math.floor(rnd() * 3), a: (rnd() - 0.5) * 1.4, c: Math.floor(rnd() * 3) }));

    function readColors() {
      const cs = getComputedStyle(document.documentElement);
      for (const k of ['sky1', 'sky2', 'orb', 'sea1', 'sea2', 'sea3', 'foam', 'sand', 'sand2', 'cork', 'paper', 'cloud', 'gull', 'crab', 'grain']) {
        C[k] = cs.getPropertyValue('--' + k).trim();
      }
    }
    readColors();
    darkQ.addEventListener('change', () => { readColors(); draw(); });

    function size() {
      const r = cv.getBoundingClientRect();
      w = r.width; h = r.height;
      dpr = window.devicePixelRatio || 1;
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
      draw();
    }
    const seaObserver = new ResizeObserver(size);
    seaObserver.observe(cv);

    const now = () => (reduce.matches ? 0 : (performance.now() - t0) / 1000);
    const horizon = () => h * 0.3;
    const shore = () => h * 0.68;
    const k = () => Math.max(0.75, Math.min(1.3, w / 900));
    const layerY = (L) => horizon() + (shore() - horizon()) * (0.12 + L * 0.3);
    const waveY = (L, x, t) => layerY(L)
      + Math.sin(x / (70 + L * 40) + t * (0.7 + L * 0.2) + L) * (2 + L * 2.5)
      + Math.sin(x / 31 - t * 1.3 + L * 2) * (1 + L * 0.6);
    const shoreY = (x) => shore() + Math.sin(x / 120 + 1) * 6 + Math.sin(x / 47) * 2;
    const floatX = (f, t) => (f.x + Math.sin(t * 0.06 + f.ph) * 0.03) * w;
    const sandY = (f) => shore() + 16 + f * (h - shore() - 24);

    function newFloat(L) {
      return { x: 0.06 + Math.random() * 0.88, L: L ?? Math.floor(Math.random() * 3), ph: Math.random() * 6.28, tint: Math.floor(Math.random() * TINTS.length) };
    }
    function setCount(n) {
      const want = Math.max(0, Math.min(9, n));
      while (floats.length < want) floats.push(newFloat());
      while (floats.length > want) floats.pop();
      draw();
    }

    // ---- 画小东西 ----
    function bottle(x, y, ang, s, tint, open) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(ang);
      ctx.scale(s, s);
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = 'rgba(255,255,255,.8)';
      ctx.fillStyle = TINTS[tint || 0];
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(-10, -16, 20, 30, 7); else ctx.rect(-10, -16, 20, 30);
      ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.rect(-4.5, -25, 9, 10); ctx.fill(); ctx.stroke();
      if (!open) { ctx.fillStyle = C.cork; ctx.fillRect(-5, -30, 10, 6); }
      ctx.fillStyle = C.paper; ctx.fillRect(-5.5, -10, 11, 19);
      ctx.fillStyle = 'rgba(120,100,60,.4)';
      ctx.fillRect(-3.5, -6, 7, 1); ctx.fillRect(-3.5, -2, 7, 1); ctx.fillRect(-3.5, 2, 5, 1);
      ctx.strokeStyle = 'rgba(255,255,255,.85)'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(-6, -11); ctx.lineTo(-6, 7); ctx.stroke();
      ctx.restore();
    }
    function cloud(x, y, s) {
      ctx.fillStyle = C.cloud;
      ctx.beginPath();
      ctx.arc(x, y, 16 * s, 0, Math.PI * 2);
      ctx.arc(x + 18 * s, y - 7 * s, 20 * s, 0, Math.PI * 2);
      ctx.arc(x + 40 * s, y, 15 * s, 0, Math.PI * 2);
      ctx.arc(x + 20 * s, y + 5 * s, 16 * s, 0, Math.PI * 2);
      ctx.fill();
    }
    function gull(x, y, s, flap) {
      const lift = (4 + flap * 4) * s;
      ctx.strokeStyle = C.gull;
      ctx.lineWidth = 2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x - 11 * s, y + flap * 2 * s);
      ctx.quadraticCurveTo(x - 5 * s, y - lift, x, y);
      ctx.quadraticCurveTo(x + 5 * s, y - lift, x + 11 * s, y + flap * 2 * s);
      ctx.stroke();
    }
    function shell(x, y, sh, s, night) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(sh.a);
      ctx.scale(s, s);
      ctx.globalAlpha = night ? 0.5 : 0.95;
      if (sh.kind === 0) {           // 扇贝
        ctx.fillStyle = SHELL_COLORS[sh.c];
        ctx.beginPath(); ctx.moveTo(0, 5); ctx.arc(0, 5, 10, Math.PI * 1.12, Math.PI * 1.88); ctx.closePath(); ctx.fill();
        ctx.strokeStyle = 'rgba(150,90,70,.35)'; ctx.lineWidth = 1;
        for (let i = -2; i <= 2; i++) { ctx.beginPath(); ctx.moveTo(0, 5); ctx.lineTo(i * 3.6, -4); ctx.stroke(); }
      } else if (sh.kind === 1) {    // 海星
        ctx.fillStyle = '#f08a5d';
        ctx.beginPath();
        for (let i = 0; i < 10; i++) {
          const r = i % 2 ? 4 : 10, a = -Math.PI / 2 + i * Math.PI / 5;
          ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
        }
        ctx.closePath(); ctx.fill();
        ctx.fillStyle = 'rgba(255,230,200,.6)';
        ctx.beginPath(); ctx.arc(0, 0, 1.5, 0, Math.PI * 2); ctx.fill();
      } else {                       // 小石子
        ctx.fillStyle = 'rgba(120,110,100,.55)';
        ctx.beginPath(); ctx.ellipse(0, 0, 6, 4, 0, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.ellipse(9, 2, 3.5, 2.5, 0, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
    }
    function drawCrab(x, y, s, ms) {
      const step = Math.sin(ms / 55);
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(s, s);
      ctx.strokeStyle = C.crab; ctx.fillStyle = C.crab;
      ctx.lineWidth = 2; ctx.lineCap = 'round';
      for (let i = 0; i < 3; i++) {
        const kk = (i % 2 ? step : -step) * 2.5;
        ctx.beginPath(); ctx.moveTo(-8, 1 + i * 2); ctx.lineTo(-16, 5 + i * 3 + kk); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(8, 1 + i * 2); ctx.lineTo(16, 5 + i * 3 - kk); ctx.stroke();
      }
      ctx.beginPath(); ctx.moveTo(-8, -3); ctx.lineTo(-13, -10 - step); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(8, -3); ctx.lineTo(13, -10 + step); ctx.stroke();
      ctx.beginPath(); ctx.arc(-14, -12 - step, 3.5, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(14, -12 + step, 3.5, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.ellipse(0, 0, 11, 7.5, 0, 0, Math.PI * 2); ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(-3, -6); ctx.lineTo(-3, -11); ctx.moveTo(3, -6); ctx.lineTo(3, -11); ctx.stroke();
      ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.arc(-3, -12, 2.2, 0, Math.PI * 2); ctx.arc(3, -12, 2.2, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#222';
      ctx.beginPath(); ctx.arc(-3, -12, 1, 0, Math.PI * 2); ctx.arc(3, -12, 1, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,.35)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(0, 0, 3, 0.2, Math.PI - 0.2); ctx.stroke();
      ctx.restore();
    }

    function draw() {
      if (!w || !h) return;
      const t = now(), s = k(), hz = horizon(), sh = shore();
      const ms = performance.now();
      const night = darkQ.matches;
      const live = !reduce.matches;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // 天空
      let g = ctx.createLinearGradient(0, 0, 0, hz);
      g.addColorStop(0, C.sky1); g.addColorStop(1, C.sky2);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, hz + 1);

      if (night) {
        ctx.fillStyle = '#ffffff';
        for (const st of STARS) {
          ctx.globalAlpha = 0.3 + 0.7 * Math.abs(Math.sin(t * 0.8 + st.p));
          ctx.fillRect(st.x * w, st.y * hz * 0.9, st.s, st.s);
        }
        ctx.globalAlpha = 1;
        if (live && !shoot && ms > nextStar) {
          shoot = { t0: ms, x: w * (0.1 + Math.random() * 0.5), y: hz * (0.08 + Math.random() * 0.3) };
          nextStar = ms + 9000 + Math.random() * 12000;
        }
        if (shoot) {
          const p = (ms - shoot.t0) / 900;
          if (p >= 1) shoot = null;
          else {
            const x = shoot.x + p * 160 * s, y = shoot.y + p * 60 * s;
            const sg = ctx.createLinearGradient(x, y, x - 60 * s, y - 22 * s);
            sg.addColorStop(0, `rgba(255,255,255,${1 - p})`); sg.addColorStop(1, 'rgba(255,255,255,0)');
            ctx.strokeStyle = sg; ctx.lineWidth = 2;
            ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x - 60 * s, y - 22 * s); ctx.stroke();
          }
        }
      }

      // 太阳 / 月亮
      const R = Math.max(18, Math.min(w, h) * 0.05);
      const ox = w * 0.8, oy = hz * 0.5;
      const glow = ctx.createRadialGradient(ox, oy, R * 0.8, ox, oy, R * 3.4);
      glow.addColorStop(0, night ? 'rgba(242,238,216,.22)' : 'rgba(255,244,196,.75)');
      glow.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = glow;
      ctx.fillRect(ox - R * 3.4, oy - R * 3.4, R * 6.8, R * 6.8);
      ctx.fillStyle = C.orb;
      ctx.beginPath(); ctx.arc(ox, oy, R, 0, Math.PI * 2); ctx.fill();
      if (night) {
        ctx.fillStyle = 'rgba(0,0,0,.07)';
        ctx.beginPath();
        ctx.arc(ox - R * 0.3, oy - R * 0.2, R * 0.22, 0, Math.PI * 2);
        ctx.arc(ox + R * 0.35, oy + R * 0.3, R * 0.15, 0, Math.PI * 2);
        ctx.arc(ox + R * 0.1, oy - R * 0.5, R * 0.1, 0, Math.PI * 2);
        ctx.fill();
      }

      // 云
      for (const c of CLOUDS) {
        const cx = (((c.x + t * c.v * 0.3) % 1.3) - 0.15) * w;
        cloud(cx, c.y * hz, c.s * s);
      }
      // 海鸥（白天）
      if (!night) {
        for (let i = 0; i < 3; i++) {
          const gx = ((((t * (0.012 + i * 0.005)) + i * 0.37) % 1.3) - 0.15) * w;
          const gy = hz * (0.22 + i * 0.13) + Math.sin(t * 0.9 + i) * 6;
          gull(gx, gy, s * (0.75 + i * 0.15), Math.sin(t * (4.5 + i) + i));
        }
      }

      // 海
      ctx.fillStyle = C.sea3;
      ctx.fillRect(0, hz, w, h - hz);
      ctx.globalAlpha = 0.28;
      ctx.fillStyle = C.orb;
      for (let i = 0; i < 6; i++) {
        const ww = R * (1.8 - i * 0.22) * (1 + 0.15 * Math.sin(t * 1.5 + i));
        ctx.fillRect(ox - ww / 2, hz + 6 + i * 8, ww, 2);
      }
      ctx.globalAlpha = 1;

      const cols = [C.sea3, C.sea2, C.sea1];
      for (let L = 0; L < 3; L++) {
        const ls = s * (0.62 + L * 0.2);
        for (const f of floats) {
          if (f.L !== L) continue;
          const fx = floatX(f, t);
          const fy = waveY(L, fx, t) - 3 * ls;
          f.sx = fx; f.sy = fy; f.ss = ls;
          bottle(fx, fy, Math.sin(t * 1.1 + f.ph) * 0.25 + 0.35, ls, f.tint);
        }
        ctx.beginPath();
        ctx.moveTo(0, h);
        for (let x = 0; x <= w + 8; x += 8) ctx.lineTo(x, waveY(L, x, t) + 7 * ls);
        ctx.lineTo(w, h);
        ctx.closePath();
        ctx.fillStyle = cols[L];
        ctx.fill();
      }

      // 海面闪光
      ctx.fillStyle = '#ffffff';
      for (const gl of GLINTS) {
        const a = Math.pow(Math.max(0, Math.sin(t * gl.sp + gl.p)), 6);
        if (a < 0.05) continue;
        const gx = gl.x * w, gy = hz + 6 + gl.y * (sh - hz) * 0.8;
        ctx.globalAlpha = a * (night ? 0.6 : 0.9);
        ctx.fillRect(gx - 5, gy, 10, 1.5);
        ctx.fillRect(gx - 0.75, gy - 3, 1.5, 7.5);
      }
      ctx.globalAlpha = 1;

      // 沙滩
      ctx.beginPath();
      ctx.moveTo(0, h);
      for (let x = 0; x <= w + 8; x += 8) ctx.lineTo(x, shoreY(x));
      ctx.lineTo(w, h);
      ctx.closePath();
      g = ctx.createLinearGradient(0, sh, 0, h);
      g.addColorStop(0, C.sand); g.addColorStop(1, C.sand2);
      ctx.fillStyle = g;
      ctx.fill();
      ctx.fillStyle = C.grain;
      for (const gr of GRAINS) ctx.fillRect(gr.x * w, sh + 10 + gr.y * (h - sh - 10), gr.s, gr.s);
      for (const sl of SHELLS) shell(sl.x * w, sandY(sl.y), sl, s, night);

      const swash = Math.sin(t * 0.8) * 5 * s;
      ctx.beginPath();
      for (let x = 0; x <= w + 8; x += 8) {
        const y = shoreY(x) - 2 + swash + Math.sin(x / 23 + t * 2) * 1.5;
        if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = C.foam;
      ctx.lineWidth = 3;
      ctx.stroke();

      // 螃蟹偶尔路过
      if (live && !crab && ms > nextCrab) {
        crab = { t0: ms, dur: 9000 + Math.random() * 5000, dir: Math.random() < 0.5 ? 1 : -1, yf: 0.2 + Math.random() * 0.3 };
      }
      if (crab) {
        const p = (ms - crab.t0) / crab.dur;
        if (p >= 1) { crab = null; nextCrab = ms + 14000 + Math.random() * 16000; }
        else {
          const q = p + Math.sin(p * 30) * 0.008;   // 走走停停
          const x = crab.dir > 0 ? -30 + (w + 60) * q : w + 30 - (w + 60) * q;
          const y = sandY(crab.yf);
          crab.sx = x; crab.sy = y;
          drawCrab(x, y, s, ms);
        }
      }

      if (rest) bottle(rest.x, rest.y, 1.35, s, rest.tint, rest.open);

      // 动画：扔、捞、拔瓶塞、水花
      for (let i = anims.length - 1; i >= 0; i--) {
        const a = anims[i];
        const p = Math.min(1, (ms - a.t0) / a.dur);
        if (a.kind === 'splash') {
          ctx.strokeStyle = C.foam;
          ctx.globalAlpha = 1 - p;
          ctx.lineWidth = 2;
          ctx.beginPath(); ctx.ellipse(a.to.x, a.to.y, 6 + p * 30 * s, 2 + p * 8 * s, 0, 0, Math.PI * 2); ctx.stroke();
          ctx.fillStyle = C.foam;
          for (let j = 0; j < 6; j++) {
            const ang = Math.PI * (1.1 + j * 0.16);
            ctx.beginPath();
            ctx.arc(a.to.x + Math.cos(ang) * p * 26 * s, a.to.y + Math.sin(ang) * p * 30 * s + p * p * 30 * s, 2.2 * s, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.globalAlpha = 1;
        } else if (a.kind === 'throw') {
          const x = a.from.x + (a.to.x - a.from.x) * p;
          const y = a.from.y + (a.to.y - a.from.y) * p - Math.sin(Math.PI * p) * h * 0.28;
          bottle(x, y, p * Math.PI * 4, s * (1 - p * 0.3), 0);
        } else if (a.kind === 'pick') {
          const e = 1 - Math.pow(1 - p, 3);
          const x = a.from.x + (a.to.x - a.from.x) * e;
          const y = a.from.y + (a.to.y - a.from.y) * e + Math.sin(p * Math.PI * 3) * 4 * (1 - p);
          bottle(x, y, 0.35 + (1.35 - 0.35) * e, s * (0.82 + 0.18 * e), a.tint);
        } else if (a.kind === 'cork') {
          const x = a.from.x + p * 46 * s;
          const y = a.from.y - Math.sin(Math.PI * p) * 70 * s + p * 26 * s;
          ctx.save();
          ctx.translate(x, y); ctx.rotate(p * 9); ctx.scale(s, s);
          ctx.fillStyle = C.cork; ctx.fillRect(-5, -3, 10, 6);
          ctx.restore();
          ctx.globalAlpha = 1 - p;
          for (let j = 0; j < 10; j++) {
            const ang = j / 10 * Math.PI * 2;
            ctx.fillStyle = j % 2 ? '#fff6c8' : '#ffffff';
            ctx.beginPath();
            ctx.arc(a.from.x + Math.cos(ang) * p * 34 * s, a.from.y + Math.sin(ang) * p * 34 * s, 2.4 * s * (1 - p * 0.5), 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.globalAlpha = 1;
        }
        if (p >= 1) { anims.splice(i, 1); if (a.done) a.done(); }
      }
    }

    function shouldRun() {
      return !document.hidden && !$('#seaView').hidden && (!reduce.matches || anims.length > 0);
    }
    function loop() {
      raf = 0;
      draw();
      if (shouldRun()) raf = requestAnimationFrame(loop);
    }
    function start() { if (!raf && shouldRun()) raf = requestAnimationFrame(loop); else draw(); }
    document.addEventListener('visibilitychange', start);

    // 点海上的瓶子 / 螃蟹
    function hit(e) {
      const r = cv.getBoundingClientRect();
      const x = e.clientX - r.left, y = e.clientY - r.top;
      if (crab && crab.sx != null && Math.hypot(x - crab.sx, y - crab.sy) < 28) return { crab: true };
      let best = -1, bd = 34;
      floats.forEach((f, i) => {
        if (f.sx == null) return;
        const d = Math.hypot(x - f.sx, y - (f.sy - 6 * f.ss));
        if (d < bd) { bd = d; best = i; }
      });
      return best >= 0 ? { bottle: best } : null;
    }
    cv.addEventListener('click', (e) => {
      const hh = hit(e);
      if (!hh) return;
      if (hh.crab && handlers.crab) handlers.crab();
      else if (hh.bottle != null && handlers.bottle) handlers.bottle(hh.bottle);
    });
    cv.addEventListener('pointermove', (e) => { cv.style.cursor = hit(e) ? 'pointer' : ''; });

    function throwAnim() {
      const to = { x: w * (0.2 + Math.random() * 0.6), y: 0 };
      to.y = waveY(1, to.x, now());
      if (reduce.matches) { floats.push({ ...newFloat(1), x: to.x / w, tint: 0 }); draw(); return; }
      anims.push({
        kind: 'throw', t0: performance.now(), dur: 1100, from: { x: w / 2, y: h - 60 }, to,
        done() {
          anims.push({ kind: 'splash', t0: performance.now(), dur: 800, to });
          floats.push({ ...newFloat(1), x: to.x / w, tint: 0 });
        },
      });
      start();
    }
    function pickAnim(idx) {
      return new Promise((resolve) => {
        const t = now();
        let from, tint = 0;
        if (floats.length) {
          const i = idx != null && idx < floats.length ? idx : Math.floor(Math.random() * floats.length);
          const f = floats.splice(i, 1)[0];
          const fx = floatX(f, t);
          from = { x: fx, y: waveY(f.L, fx, t) };
          tint = f.tint;
        } else {
          from = { x: w * 0.5, y: layerY(2) };
        }
        const to = { x: w * 0.5 + (Math.random() - 0.5) * 80, y: shore() + (h - shore()) * 0.22 };
        if (reduce.matches) { rest = { ...to, tint, open: true }; draw(); resolve(); return; }
        anims.push({
          kind: 'pick', t0: performance.now(), dur: 1300, from, to, tint,
          done() {
            rest = { ...to, tint, open: true };
            const neck = { x: to.x + Math.sin(1.35) * 28 * k(), y: to.y - Math.cos(1.35) * 28 * k() };
            anims.push({ kind: 'cork', t0: performance.now(), dur: 650, from: neck, done: resolve });
          },
        });
        start();
      });
    }
    function clearRest() { rest = null; draw(); }
    function on(name, fn) { handlers[name] = fn; }

    return { start, setCount, throwAnim, pickAnim, clearRest, on };
  })();

  // ---------- 页面切换 ----------
  function showTab(which) {
    const mine = which === 'mine';
    $('#seaView').hidden = mine;
    $('#mineView').hidden = !mine;
    $('#tabSea').setAttribute('aria-selected', String(!mine));
    $('#tabMine').setAttribute('aria-selected', String(mine));
    if (mine) renderMine(); else sea.start();
    const want = mine ? '#mine' : '';
    if (location.hash !== want) history.replaceState(null, '', want || location.pathname + location.search);
  }
  $('#tabSea').addEventListener('click', () => showTab('sea'));
  $('#tabMine').addEventListener('click', () => showTab('mine'));
  window.addEventListener('hashchange', () => showTab(location.hash === '#mine' ? 'mine' : 'sea'));

  // ---------- 我的瓶子 ----------
  function itemHtml(id, body, meta, unread, cls) {
    return `<li><button type="button" class="item${cls ? ' ' + cls : ''}" data-id="${Number(id)}">`
      + '<span class="ico" aria-hidden="true"></span>'
      + `<span class="txt"><span class="ex">${esc(body)}</span><span class="meta">${esc(meta)}</span></span>`
      + (unread ? '<span class="new">新回信</span>' : '')
      + '</button></li>';
  }
  function renderMine() {
    $('#thrown').innerHTML = data.mine.length
      ? data.mine.map((b) => {
        const n = data.replies.filter((r) => r.bottle_id === b.id).length;
        const meta = [`${ago(b.created_at)}扔出`, b.hidden ? '已收回' : '', `被 ${b.pick_count} 人捞到`, n ? `${n} 条回复` : '']
          .filter(Boolean).join(' · ');
        return itemHtml(b.id, b.body, meta, unreadBottle(b.id), b.hidden ? 'gone' : '');
      }).join('')
      : '<li class="empty"><span class="ico" aria-hidden="true"></span>你还没扔过瓶子。去海边写一张，看看谁会捞到它。</li>';

    const mp = myPicks();
    $('#picked').innerHTML = mp.length
      ? mp.map((p) => {
        const n = thread(p.bottle_id, uid).length;
        const meta = `${ago(p.picked_at)}捞到 · ${n ? `${n} 条对话` : '还没聊过'}`;
        return itemHtml(p.bottle_id, p.bottle ? p.bottle.body : '（这个瓶子已经不在了）', meta, unreadThread(p.bottle_id, uid), 'got');
      }).join('')
      : '<li class="empty"><span class="ico" aria-hidden="true"></span>还没捞到过瓶子。去海边点一个漂着的瓶子试试。</li>';

    $('#nThrown').textContent = data.mine.length ? String(data.mine.length) : '';
    $('#nPicked').textContent = mp.length ? String(mp.length) : '';
    const picked = data.mine.reduce((n, b) => n + (b.pick_count || 0), 0);
    const got = data.replies.filter((r) => r.owner === uid && r.author !== uid).length
      + data.replies.filter((r) => r.picker === uid && r.author !== uid).length;
    $('#mineSummary').innerHTML = data.mine.length || mp.length
      ? `你扔出去 <b>${data.mine.length}</b> 个瓶子，它们一共被捞起 <b>${picked}</b> 次；你捞到过 <b>${mp.length}</b> 个，收到 <b>${got}</b> 条回信。`
      : '这里会放着你扔出去和捞到的瓶子。';
    updateBadge();
  }
  for (const id of ['#thrown', '#picked']) {
    $(id).addEventListener('click', (e) => {
      const b = e.target.closest('.item');
      if (b) openBottle(Number(b.dataset.id));
    });
  }

  // ---------- 信纸弹层 ----------
  const sheet = $('#sheet'), sheetBody = $('#sheetBody');
  let sheetState = null, lastFocus = null;

  function openSheet(html, state, focusSel) {
    lastFocus = document.activeElement;
    sheetBody.innerHTML = html;
    sheet.hidden = false;
    sheetState = state;
    sheet.querySelector('.paper').scrollTop = 0;
    const f = focusSel ? sheetBody.querySelector(focusSel) : null;
    (f || $('#sheetClose')).focus();
  }
  function closeSheet() {
    if (sheet.hidden) return;
    sheet.hidden = true;
    sheetState = null;
    sea.clearRest();
    if (!$('#mineView').hidden) renderMine();
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }
  $('#sheetClose').addEventListener('click', closeSheet);
  sheet.addEventListener('click', (e) => { if (e.target === sheet) closeSheet(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });

  // 写纸条
  const IDEAS = [
    '今天让你笑出来的一件小事是什么？',
    '你最近循环播放的是哪首歌？',
    '给十年后的自己写一句话。',
    '推荐一个你常去的小地方。',
    '最近学会的一件新东西。',
    '如果明天突然放假一天，你会怎么过？',
    '说一个你觉得很少人知道的冷知识。',
    '给一个正在难过的陌生人写几句话。',
    '你小时候最喜欢的零食是什么？',
    '描述一下你窗外现在的样子。',
    '最近一次被陌生人帮助是什么时候？',
    '有什么想问陌生人、又不好意思问身边人的问题？',
  ];
  function openWrite() {
    if (readOnly) { toast('现在只能看海，扔不了瓶子'); return; }
    openSheet(`
      <h2 id="sheetTitle">写一张纸条</h2>
      <form id="writeForm">
        <label for="wBody">想对陌生人说的话</label>
        <textarea id="wBody" maxlength="500" required placeholder="今天发生了什么？有什么想问的？随便写写。"></textarea>
        <div class="idea-row">
          <button type="button" class="btn small" id="wIdeaBtn">没灵感？</button>
          <span class="idea" id="wIdea"></span>
          <span class="count" id="wCount">0 / 500</span>
        </div>
        <label for="wSig">署名（可以不填）</label>
        <input id="wSig" maxlength="16" autocomplete="off" placeholder="比如：一只路过的猫">
        <p class="err" id="wErr" hidden></p>
        <div class="btns">
          <button type="button" class="btn" data-close>算了</button>
          <button type="submit" class="btn primary" id="wGo">装进瓶子，扔进海里</button>
        </div>
      </form>`, { kind: 'write' }, '#wBody');
    const body = $('#wBody'), sig = $('#wSig');
    body.value = store.get('db-draft') || '';
    sig.value = store.get('db-sig') || '';
    const count = () => { $('#wCount').textContent = `${body.value.length} / 500`; };
    count();
    body.addEventListener('input', () => { count(); store.set('db-draft', body.value); });
    $('#wIdeaBtn').addEventListener('click', () => {
      const idea = IDEAS[Math.floor(Math.random() * IDEAS.length)];
      $('#wIdea').textContent = idea;
      body.placeholder = idea;
      body.focus();
    });
  }

  async function submitWrite(form) {
    const body = $('#wBody').value.trim();
    const sig = $('#wSig').value.trim().slice(0, 16);
    const err = $('#wErr'), go = $('#wGo');
    if (!body) return;
    go.disabled = true;
    err.hidden = true;
    try {
      const r = await api.throwBottle(body, sig);
      data.mine.unshift({ id: r.id, body, signature: sig || null, pick_count: 0, hidden: false, created_at: r.created_at || new Date().toISOString() });
      store.set('db-draft', '');
      store.set('db-sig', sig);
      closeSheet();
      sea.throwAnim();
      floating++;
      showCount();
      renderMine();
      toast('瓶子漂走了。有人捞到并回信时，会出现在“我的瓶子”里。');
    } catch (ex) {
      err.textContent = ex.message || '没扔出去，稍后再试';
      err.hidden = false;
      go.disabled = false;
    }
  }

  // 捞瓶子
  let picking = false;
  async function doPick(idx) {
    if (readOnly) { toast('现在只能看海，捞不了瓶子'); return; }
    if (picking) return;
    picking = true;
    updateButtons();
    try {
      const b = await api.pick();
      if (!b) {
        toast(floating > 0 ? '能捞的瓶子你都捞过了。等别人再扔一些，或者你先扔一个。' : '海面上还没有瓶子。先扔一个吧。');
        return;
      }
      if (!data.picks.some((p) => p.bottle_id === b.id && p.picker === uid)) {
        data.picks.unshift({ bottle_id: b.id, picker: uid, owner: null, picked_at: b.picked_at || new Date().toISOString(), bottle: b });
      }
      await sea.pickAnim(idx);
      openBottle(b.id, true);
    } catch (ex) {
      toast(ex.message || '没捞到，稍后再试');
    } finally {
      picking = false;
      updateButtons();
    }
  }

  // 看一个瓶子（自己的 → 所有对话；捞到的 → 和瓶主的对话）
  function stampHtml(created) {
    const d = new Date(created);
    if (Number.isNaN(d.getTime())) return '';
    const ms = Date.now() - d.getTime();
    const date = `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
    return `<div class="stamp" aria-hidden="true"><small>已漂流</small><b>${esc(ms < 60000 ? '刚刚' : dur(ms))}</b><small>${esc(date)}</small></div>`;
  }
  function letterHtml(body, sig, meta, created) {
    return `<h2 id="sheetTitle" class="sr">纸条</h2>
      ${created ? stampHtml(created) : ''}
      <p class="letter">${esc(body)}</p>
      <p class="sig">—— ${esc(sig || '一位没留名字的人')}</p>
      <p class="pmeta">${esc(meta)}</p>`;
  }
  function msgHtml(r, other) {
    const me = r.author === uid;
    return `<li class="msg${me ? ' me' : ''}" data-id="${Number(r.id)}"><small>${me ? '你' : esc(other)} · ${esc(ago(r.created_at))}</small>${esc(r.body)}</li>`;
  }
  function threadHtml(bid, picker, title, other) {
    const msgs = thread(bid, picker);
    const hint = other === '瓶主' ? '想对写纸条的人说点什么？' : '对方还没说话。你也可以先打个招呼。';
    return `<section class="thread" data-bid="${Number(bid)}" data-picker="${esc(picker)}" data-other="${esc(other)}">
      ${title ? `<h3>${esc(title)}</h3>` : ''}
      <ol class="msgs">${msgs.map((r) => msgHtml(r, other)).join('')}</ol>
      <p class="quiet"${msgs.length ? ' hidden' : ''}>${hint}</p>
      <form class="reply" data-reply>
        <textarea maxlength="300" required placeholder="写一句回信…" aria-label="回信"></textarea>
        <p class="err" hidden></p>
        <button type="submit" class="btn primary">寄出</button>
      </form>
    </section>`;
  }
  function openBottle(id, fresh) {
    const own = data.mine.find((b) => b.id === id);
    let html;
    if (own) {
      const ps = picksOf(id);
      html = letterHtml(own.body, own.signature,
        `${ago(own.created_at)}扔出 · 被 ${own.pick_count} 人捞到${own.hidden ? ' · 已收回，别人捞不到了' : ''}`, own.created_at)
        + `<div class="threads">${ps.length
          ? ps.map((p, i) => threadHtml(id, p.picker, `第 ${i + 1} 位捞到的人 · ${ago(p.picked_at)}捞到`, '对方')).join('')
          : '<p class="quiet" data-none>还没人捞到它，它还在海上漂着。</p>'}</div>`
        + `<div class="btns">${own.hidden ? '' : '<button type="button" class="btn danger" data-retract>收回这个瓶子</button>'}
           <button type="button" class="btn" data-close>关上</button></div>`;
    } else {
      const p = data.picks.find((x) => x.bottle_id === id && x.picker === uid);
      if (!p) return;
      const b = p.bottle || {};
      const meta = fresh
        ? `这个瓶子漂了 ${dur(Date.now() - new Date(b.created_at).getTime())}，你是第 ${b.pick_count || 1} 个捞到它的人`
        : `${ago(p.picked_at)}捞到 · 它是 ${ago(b.created_at)}扔出的`;
      html = letterHtml(b.body || '（这个瓶子已经不在了）', b.signature, meta, b.created_at)
        + `<div class="threads">${threadHtml(id, uid, '', '瓶主')}</div>`
        + `<div class="btns">${fresh ? '<button type="button" class="btn" data-again>再捞一个</button>' : ''}
           <button type="button" class="btn" data-close>收好，关上</button></div>`;
    }
    openSheet(html, { kind: 'bottle', id });
    markSeen(id);
  }

  // 有新回复 / 新的捞瓶人时，只往打开的信纸里追加，不重建正在输入的框
  function syncOpenSheet() {
    if (!sheetState || sheetState.kind !== 'bottle') return;
    const id = sheetState.id;
    if (isMine(id)) {
      const box = sheetBody.querySelector('.threads');
      const have = new Set([...box.querySelectorAll('.thread')].map((s) => s.dataset.picker));
      const ps = picksOf(id);
      ps.forEach((p, i) => {
        if (have.has(p.picker)) return;
        const none = box.querySelector('[data-none]');
        if (none) none.remove();
        box.insertAdjacentHTML('beforeend', threadHtml(id, p.picker, `第 ${i + 1} 位捞到的人 · ${ago(p.picked_at)}捞到`, '对方'));
      });
    }
    for (const sec of sheetBody.querySelectorAll('.thread')) {
      const ol = sec.querySelector('.msgs');
      const shown = new Set([...ol.children].map((li) => Number(li.dataset.id)));
      for (const r of thread(id, sec.dataset.picker)) {
        if (shown.has(r.id)) continue;
        ol.insertAdjacentHTML('beforeend', msgHtml(r, sec.dataset.other));
        sec.querySelector('.quiet').hidden = true;
      }
    }
    markSeen(id);
  }

  function addReply(r) {
    if (data.replies.some((x) => x.id === r.id)) return false;
    data.replies.push(r);
    data.replies.sort((a, b) => a.id - b.id);
    syncOpenSheet();
    if (!$('#mineView').hidden) renderMine(); else updateBadge();
    return true;
  }

  async function submitReply(form) {
    const sec = form.closest('.thread');
    const bid = Number(sec.dataset.bid), picker = sec.dataset.picker;
    const ta = form.querySelector('textarea'), btn = form.querySelector('button'), err = form.querySelector('.err');
    const body = ta.value.trim();
    if (!body) return;
    btn.disabled = true;
    err.hidden = true;
    try {
      const r = await api.reply(bid, picker, body);
      ta.value = '';
      addReply({ id: r.id, bottle_id: bid, picker, owner: null, author: uid, body, created_at: r.created_at || new Date().toISOString() });
    } catch (ex) {
      err.textContent = ex.message || '没寄出去，稍后再试';
      err.hidden = false;
    } finally {
      btn.disabled = false;
    }
  }

  async function retract(btn) {
    if (!btn.dataset.armed) {
      btn.dataset.armed = '1';
      btn.textContent = '确定收回？收回后别人就捞不到了';
      return;
    }
    const id = sheetState && sheetState.id;
    btn.disabled = true;
    try {
      await api.retract(id);
      const b = data.mine.find((x) => x.id === id);
      if (b) b.hidden = true;
      floating = Math.max(0, floating - 1);
      showCount();
      sea.setCount(floating);
      btn.remove();
      toast('瓶子收回来了，已有的对话还在');
      renderMine();
    } catch (ex) {
      toast(ex.message || '没收回来，稍后再试');
      btn.disabled = false;
    }
  }

  sheetBody.addEventListener('submit', (e) => {
    e.preventDefault();
    if (e.target.id === 'writeForm') submitWrite(e.target);
    else if (e.target.matches('[data-reply]')) submitReply(e.target);
  });
  sheetBody.addEventListener('click', (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.hasAttribute('data-close')) closeSheet();
    else if (t.hasAttribute('data-retract')) retract(t);
    else if (t.hasAttribute('data-again')) { closeSheet(); doPick(); }
  });
  // Ctrl/⌘ + 回车 发送
  sheetBody.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && e.target.tagName === 'TEXTAREA') {
      e.preventDefault();
      e.target.form && e.target.form.requestSubmit();
    }
  });

  // ---------- 实时事件 ----------
  function onReplyEvent(r) {
    if (!r || typeof r.id !== 'number') return;
    const fresh = addReply(r);
    if (fresh && r.author !== uid) toast(r.owner === uid ? '有人回了你的瓶子' : '瓶主给你回信了');
  }
  function onPickEvent(p) {
    if (!p || typeof p.bottle_id !== 'number') return;
    const ex = data.picks.find((x) => x.bottle_id === p.bottle_id && x.picker === p.picker);
    if (ex) { ex.owner = p.owner; return; }
    if (p.owner !== uid || p.picker === uid) return;
    data.picks.push({ bottle_id: p.bottle_id, picker: p.picker, owner: p.owner, picked_at: p.picked_at });
    const b = data.mine.find((x) => x.id === p.bottle_id);
    if (b) b.pick_count++;
    toast('你的一个瓶子被人捞起来了');
    syncOpenSheet();
    if (!$('#mineView').hidden) renderMine();
  }

  // ---------- 加载 ----------
  async function refreshAll() {
    try {
      const all = await api.loadAll();
      if (!all) return;
      data.mine = all.mine || [];
      data.picks = all.picks || [];
      data.replies = all.replies || [];
      renderMine();
      syncOpenSheet();
    } catch (ex) {
      banner('读不到你的瓶子：' + (ex.message || '数据库还没建好') + '。请确认已经运行过 supabase/schema.sql。');
    }
  }
  async function refreshStats() {
    try {
      const s = await api.stats();
      floating = Number(s && s.floating) || 0;
      showCount();
      sea.setCount(floating);
    } catch (ex) {
      $('#seaCount').textContent = '看不清海面（数据库还没建好？）';
    }
  }

  function updateButtons() {
    $('#throwBtn').disabled = readOnly;
    $('#pickBtn').disabled = readOnly || picking;
    $('#pickBtn').textContent = picking ? '正在捞…' : '捞一个瓶子';
  }
  $('#throwBtn').addEventListener('click', openWrite);
  $('#pickBtn').addEventListener('click', () => doPick());
  const CRAB = ['螃蟹：我只是路过。', '螃蟹：横着走才是正经走法。', '螃蟹：别捞我，我不是瓶子。', '螃蟹：今天的沙子有点烫脚。', '螃蟹：你也在等回信吗？'];
  sea.on('bottle', (i) => doPick(i));
  sea.on('crab', () => toast(CRAB[Math.floor(Math.random() * CRAB.length)]));

  async function boot() {
    showTab(location.hash === '#mine' ? 'mine' : 'sea');
    updateButtons();
    if (!ONLINE) banner('还没配置 Supabase：现在是本地试玩，海里是几张示例纸条，别人看不到你写的东西。');
    try {
      await api.init();
    } catch (ex) {
      readOnly = true;
      banner('没能拿到匿名身份，现在只能看海。（管理员：请在 Supabase 里打开 Allow anonymous sign-ins）');
    }
    updateButtons();
    refreshStats();
    setInterval(refreshStats, 60000);
    if (ONLINE && !readOnly) {
      refreshAll();
      let first = true;
      api.subscribe({
        reply: onReplyEvent,
        pick: onPickEvent,
        status(s) {
          if (s === 'SUBSCRIBED') { if (!first) refreshAll(); first = false; }
        },
      });
    }
    renderMine();
  }

  boot();
})();
