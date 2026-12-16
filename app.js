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
    $('#seaCount').textContent = floating > 0 ? `海面上漂着 ${floating} 个瓶子` : '海面上还没有瓶子';
  }

  // ---------- 海面动画 ----------
  const sea = (() => {
    const cv = $('#sea');
    const ctx = cv.getContext('2d');
    const C = {};
    let w = 0, h = 0, dpr = 1, raf = 0;
    const t0 = performance.now();
    const floats = [];
    const anims = [];
    let rest = null;

    function readColors() {
      const cs = getComputedStyle(document.documentElement);
      for (const k of ['sky1', 'sky2', 'orb', 'sea1', 'sea2', 'sea3', 'foam', 'sand', 'sand2', 'glass', 'cork', 'paper']) {
        C[k] = cs.getPropertyValue('--' + k).trim();
      }
    }
    readColors();
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { readColors(); draw(); });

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

    function newFloat(L) {
      return { x: 0.06 + Math.random() * 0.88, L: L ?? Math.floor(Math.random() * 3), ph: Math.random() * 6.28 };
    }
    function setCount(n) {
      const want = Math.max(0, Math.min(9, n));
      while (floats.length < want) floats.push(newFloat());
      while (floats.length > want) floats.pop();
      draw();
    }

    function bottle(x, y, ang, s) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(ang);
      ctx.scale(s, s);
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = 'rgba(255,255,255,.8)';
      ctx.fillStyle = C.glass;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(-10, -16, 20, 30, 7); else ctx.rect(-10, -16, 20, 30);
      ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.rect(-4.5, -25, 9, 10); ctx.fill(); ctx.stroke();
      ctx.fillStyle = C.cork; ctx.fillRect(-5, -30, 10, 6);
      ctx.fillStyle = C.paper; ctx.fillRect(-5.5, -10, 11, 19);
      ctx.fillStyle = 'rgba(120,100,60,.4)';
      ctx.fillRect(-3.5, -6, 7, 1); ctx.fillRect(-3.5, -2, 7, 1); ctx.fillRect(-3.5, 2, 5, 1);
      ctx.strokeStyle = 'rgba(255,255,255,.85)'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(-6, -11); ctx.lineTo(-6, 7); ctx.stroke();
      ctx.restore();
    }

    function draw() {
      if (!w || !h) return;
      const t = now(), s = k(), hz = horizon(), sh = shore();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      let g = ctx.createLinearGradient(0, 0, 0, hz);
      g.addColorStop(0, C.sky1); g.addColorStop(1, C.sky2);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, hz + 1);

      const R = Math.max(18, Math.min(w, h) * 0.05);
      const ox = w * 0.8;
      ctx.fillStyle = C.orb;
      ctx.beginPath(); ctx.arc(ox, hz * 0.55, R, 0, Math.PI * 2); ctx.fill();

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
          bottle(fx, waveY(L, fx, t) - 3 * ls, Math.sin(t * 1.1 + f.ph) * 0.25 + 0.35, ls);
        }
        ctx.beginPath();
        ctx.moveTo(0, h);
        for (let x = 0; x <= w + 8; x += 8) ctx.lineTo(x, waveY(L, x, t) + 7 * ls);
        ctx.lineTo(w, h);
        ctx.closePath();
        ctx.fillStyle = cols[L];
        ctx.fill();
      }

      ctx.beginPath();
      ctx.moveTo(0, h);
      for (let x = 0; x <= w + 8; x += 8) ctx.lineTo(x, shoreY(x));
      ctx.lineTo(w, h);
      ctx.closePath();
      g = ctx.createLinearGradient(0, sh, 0, h);
      g.addColorStop(0, C.sand); g.addColorStop(1, C.sand2);
      ctx.fillStyle = g;
      ctx.fill();

      const swash = Math.sin(t * 0.8) * 5 * s;
      ctx.beginPath();
      for (let x = 0; x <= w + 8; x += 8) {
        const y = shoreY(x) - 2 + swash + Math.sin(x / 23 + t * 2) * 1.5;
        if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = C.foam;
      ctx.lineWidth = 3;
      ctx.stroke();

      if (rest) bottle(rest.x, rest.y, 1.35, s);

      const pt = performance.now();
      for (let i = anims.length - 1; i >= 0; i--) {
        const a = anims[i];
        const p = Math.min(1, (pt - a.t0) / a.dur);
        if (a.kind === 'splash') {
          ctx.strokeStyle = C.foam;
          ctx.globalAlpha = 1 - p;
          ctx.lineWidth = 2;
          ctx.beginPath(); ctx.ellipse(a.to.x, a.to.y, 6 + p * 30 * s, 2 + p * 8 * s, 0, 0, Math.PI * 2); ctx.stroke();
          ctx.globalAlpha = 1;
        } else if (a.kind === 'throw') {
          const x = a.from.x + (a.to.x - a.from.x) * p;
          const y = a.from.y + (a.to.y - a.from.y) * p - Math.sin(Math.PI * p) * h * 0.28;
          bottle(x, y, p * Math.PI * 4, s * (1 - p * 0.3));
        } else if (a.kind === 'pick') {
          const e = 1 - Math.pow(1 - p, 3);
          const x = a.from.x + (a.to.x - a.from.x) * e;
          const y = a.from.y + (a.to.y - a.from.y) * e + Math.sin(p * Math.PI * 3) * 4 * (1 - p);
          bottle(x, y, 0.35 + (1.35 - 0.35) * e, s * (0.82 + 0.18 * e));
        }
        if (p >= 1) { anims.splice(i, 1); a.done && a.done(); }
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

    function throwAnim() {
      const to = { x: w * (0.2 + Math.random() * 0.6), y: 0 };
      to.y = waveY(1, to.x, now());
      if (reduce.matches) { floats.push({ ...newFloat(1), x: to.x / w }); draw(); return; }
      anims.push({
        kind: 'throw', t0: performance.now(), dur: 1100, from: { x: w / 2, y: h - 60 }, to,
        done() {
          anims.push({ kind: 'splash', t0: performance.now(), dur: 700, to });
          floats.push({ ...newFloat(1), x: to.x / w });
        },
      });
      start();
    }
    function pickAnim() {
      return new Promise((resolve) => {
        const t = now();
        let from;
        if (floats.length) {
          const i = Math.floor(Math.random() * floats.length);
          const f = floats.splice(i, 1)[0];
          const fx = floatX(f, t);
          from = { x: fx, y: waveY(f.L, fx, t) };
        } else {
          from = { x: w * 0.5, y: layerY(2) };
        }
        const to = { x: w * 0.5 + (Math.random() - 0.5) * 80, y: shore() + (h - shore()) * 0.22 };
        if (reduce.matches) { rest = to; draw(); resolve(); return; }
        anims.push({ kind: 'pick', t0: performance.now(), dur: 1300, from, to, done() { rest = to; resolve(); } });
        start();
      });
    }
    function clearRest() { rest = null; draw(); }

    return { start, setCount, throwAnim, pickAnim, clearRest };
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
  function itemHtml(id, body, meta, unread) {
    return `<li><button type="button" class="item" data-id="${Number(id)}">`
      + (unread ? '<span class="dot" title="有新回复"></span>' : '')
      + `<span class="ex">${esc(body)}</span><span class="meta">${esc(meta)}</span></button></li>`;
  }
  function renderMine() {
    $('#thrown').innerHTML = data.mine.length
      ? data.mine.map((b) => {
        const n = data.replies.filter((r) => r.bottle_id === b.id).length;
        const meta = [`${ago(b.created_at)}扔出`, b.hidden ? '已收回' : '', `被 ${b.pick_count} 人捞到`, n ? `${n} 条回复` : '']
          .filter(Boolean).join(' · ');
        return itemHtml(b.id, b.body, meta, unreadBottle(b.id));
      }).join('')
      : '<li class="empty">你还没扔过瓶子。去海边写一张吧。</li>';

    const mp = myPicks();
    $('#picked').innerHTML = mp.length
      ? mp.map((p) => {
        const n = thread(p.bottle_id, uid).length;
        const meta = `${ago(p.picked_at)}捞到 · ${n ? `${n} 条对话` : '还没聊过'}`;
        return itemHtml(p.bottle_id, p.bottle ? p.bottle.body : '（这个瓶子已经不在了）', meta, unreadThread(p.bottle_id, uid));
      }).join('')
      : '<li class="empty">还没捞到过瓶子。去海边捞一个吧。</li>';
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
  function openWrite() {
    if (readOnly) { toast('现在只能看海，扔不了瓶子'); return; }
    openSheet(`
      <h2 id="sheetTitle">写一张纸条</h2>
      <form id="writeForm">
        <label for="wBody">想对陌生人说的话</label>
        <textarea id="wBody" maxlength="500" required placeholder="今天发生了什么？有什么想问的？随便写写。"></textarea>
        <span class="count" id="wCount">0 / 500</span>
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
  async function doPick() {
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
      await sea.pickAnim();
      openBottle(b.id, true);
    } catch (ex) {
      toast(ex.message || '没捞到，稍后再试');
    } finally {
      picking = false;
      updateButtons();
    }
  }

  // 看一个瓶子（自己的 → 所有对话；捞到的 → 和瓶主的对话）
  function letterHtml(body, sig, meta) {
    return `<h2 id="sheetTitle" class="sr">纸条</h2>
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
        `${ago(own.created_at)}扔出 · 被 ${own.pick_count} 人捞到${own.hidden ? ' · 已收回，别人捞不到了' : ''}`)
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
      html = letterHtml(b.body || '（这个瓶子已经不在了）', b.signature, meta)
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
  $('#pickBtn').addEventListener('click', doPick);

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
