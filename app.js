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
  // 系统要求“减少动态效果”时海面静止；访客可以自己点“让海动起来”，选择会记住
  const lessMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const reduce = { get matches() { return lessMotion.matches && store.get('db-motion') !== '1'; } };
  // 数据库函数抛出的是中文；断网之类的英文报错换成人话
  const say = (ex, fallback) => (/[\u4e00-\u9fff]/.test((ex && ex.message) || '') ? ex.message : fallback);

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
          sb.from('bottle_picks').select('bottle_id,picker,owner,picked_at,bottle:bottle_bottles(id,body,signature,created_at,pick_count,hidden)')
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
    el.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('on'), 3600);
  }
  function banner(msg) {
    $('#banner').textContent = msg || '';
    $('#banner').hidden = !msg;
  }

  // ---------- 海面 ----------
  const sea = window.createSea($('#sea'), {
    still: reduce,
    onBottle(own, i) { if (own) openBottle(own); else doPick(i); },
    onSay: toast,
    onTime(name) {
      document.documentElement.dataset.time = name;
      document.querySelector('meta[name="theme-color"]').content = { dawn: '#a5cfe3', day: '#8bd0ee', dusk: '#39386e', night: '#0a1330' }[name];
    },
  });
  function syncMotion() {
    document.documentElement.classList.toggle('still', reduce.matches);
    $('#motionBtn').hidden = !lessMotion.matches;
    $('#motionBtn').textContent = reduce.matches ? '让海动起来' : '让海静下来';
    sea.wake();
  }
  $('#motionBtn').addEventListener('click', () => { store.set('db-motion', reduce.matches ? '1' : '0'); syncMotion(); });
  lessMotion.addEventListener('change', syncMotion);
  syncMotion();
  // 真正能捞的 = 海上所有的 - 自己扔的 - 已经捞过的
  let statsOk = false, dataOk = !ONLINE;
  function syncSea() {
    if (!statsOk) return;
    const own = data.mine.filter((b) => !b.hidden).map((b) => b.id);
    const had = myPicks().filter((p) => p.bottle && !p.bottle.hidden).length;
    const left = dataOk ? Math.max(0, floating - own.length - had) : floating;
    sea.setBottles(left, own);
    $('#seaCount').textContent = left ? `海上有 ${left} 个瓶子等你捞`
      : own.length ? '你的瓶子漂在海上，等人来捞'
        : floating ? '能捞的都捞过了，等新瓶子漂来' : '海上还没有瓶子，扔第一个吧';
  }

  // ---------- 我的瓶子 ----------
  const GLASS = [['#bdeae6', '#2b7f88'], ['#c0e2b4', '#4d8453'], ['#f3d493', '#a87a34']];
  function glassSvg(id) {
    const [fill, line] = GLASS[Number(id) % 3 || 0];
    return `<svg class="glass" viewBox="0 0 34 64" aria-hidden="true"><rect x="12.5" y="1" width="9" height="9" rx="1.5" fill="#b07a45"/>
      <path d="M12 9v9c0 6-9 7-9 16v23q0 5 5 5h18q5 0 5-5V34c0-9-9-10-9-16V9z" fill="${fill}" stroke="${line}" stroke-width="1.6"/>
      <rect x="11" y="28" width="12" height="29" fill="#fff8e2"/><rect x="11" y="40" width="12" height="3.5" fill="#d2432c"/>
      <path d="M7 36v17" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/></svg>`;
  }
  let seg = 'thrown';
  function itemHtml(id, body, meta, unread, gone) {
    return `<li><button type="button" class="item${gone ? ' gone' : ''}" data-id="${Number(id)}">${glassSvg(id)}
      <span><span class="ex">${esc(body)}</span><span class="meta">${unread ? '<span class="new">有新回信</span> · ' : ''}${esc(meta)}</span></span></button></li>`;
  }
  function renderMine() {
    const mp = myPicks();
    $('#nThrown').textContent = data.mine.length || '';
    $('#nPicked').textContent = mp.length || '';
    for (const [id, name] of [['#segThrown', 'thrown'], ['#segPicked', 'picked']]) $(id).setAttribute('aria-selected', String(seg === name));
    $('#segThrown').classList.toggle('unread', data.mine.some((b) => unreadBottle(b.id)));
    $('#segPicked').classList.toggle('unread', mp.some((p) => unreadBottle(p.bottle_id)));
    $('#mineList').setAttribute('aria-labelledby', seg === 'thrown' ? 'segThrown' : 'segPicked');
    const rows = seg === 'thrown'
      ? data.mine.map((b) => {
        const n = data.replies.filter((r) => r.bottle_id === b.id).length;
        const meta = [b.hidden ? '已收回' : b.pick_count ? `${b.pick_count} 人捞到过` : '还在漂', n ? `${n} 句对话` : '', ago(b.created_at)];
        return itemHtml(b.id, b.body, meta.filter(Boolean).join(' · '), unreadBottle(b.id), b.hidden);
      })
      : mp.map((p) => {
        const n = thread(p.bottle_id, uid).length;
        return itemHtml(p.bottle_id, p.bottle ? p.bottle.body : '（这个瓶子已经不在了）', [n ? `${n} 句对话` : '还没回信', `${ago(p.picked_at)}捞到`].join(' · '), unreadBottle(p.bottle_id), !p.bottle);
      });
    $('#mineList').innerHTML = rows.join('') || `<li class="empty">${glassSvg(0)}${seg === 'thrown' ? '你还没扔过瓶子' : '你还没捞到过瓶子'}</li>`;
    updateBadge();
  }
  function showMine(open) {
    const was = !$('#mine').hidden;
    if (open && !was && !data.mine.some((b) => unreadBottle(b.id))
      && (myPicks().some((p) => unreadBottle(p.bottle_id)) || !data.mine.length)) seg = myPicks().length ? 'picked' : 'thrown';
    $('#mine').hidden = !open;
    $('#mineBtn').setAttribute('aria-expanded', String(open));
    if (open) { renderMine(); if (!was) $('#mineClose').focus(); } else if (was) $('#mineBtn').focus();
    if (open !== (location.hash === '#mine')) history.replaceState(null, '', open ? '#mine' : location.pathname + location.search);
  }
  $('#mineBtn').addEventListener('click', () => showMine($('#mine').hidden));
  $('#mineClose').addEventListener('click', () => showMine(false));
  $('#segThrown').addEventListener('click', () => { seg = 'thrown'; renderMine(); });
  $('#segPicked').addEventListener('click', () => { seg = 'picked'; renderMine(); });
  window.addEventListener('hashchange', () => showMine(location.hash === '#mine'));
  $('#mineList').addEventListener('click', (e) => {
    const b = e.target.closest('.item');
    if (b) openBottle(Number(b.dataset.id));
  });

  // ---------- 信纸弹层 ----------
  const sheet = $('#sheet'), sheetBody = $('#sheetBody'), card = sheet.querySelector('.card');
  let sheetState = null, lastFocus = null;

  function openSheet(html, state, focusSel) {
    if (sheet.hidden) lastFocus = document.activeElement;
    card.classList.remove('fold');
    sheetBody.innerHTML = html;
    sheet.hidden = false;
    $('#app').inert = true;   // 键盘焦点留在信纸里
    sheetState = state;
    sheetBody.scrollTop = 0;
    ((focusSel && sheetBody.querySelector(focusSel)) || card).focus();
  }
  function closeSheet() {
    if (sheet.hidden) return;
    sheet.hidden = true;
    $('#app').inert = false;
    sheetState = null;
    if (!$('#mine').hidden) renderMine();
    if (lastFocus && lastFocus.isConnected) lastFocus.focus();
  }
  $('#sheetClose').addEventListener('click', closeSheet);
  sheet.addEventListener('click', (e) => { if (e.target === sheet) closeSheet(); });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.isComposing) return;
    if (!sheet.hidden) closeSheet(); else if (!$('#mine').hidden) showMine(false);
  });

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
    openSheet(`<form id="writeForm" class="letter">
        <h2 id="sheetTitle">写一张纸条</h2>
        <textarea id="wBody" class="lined" maxlength="500" required aria-label="纸条内容" placeholder="写给捞到它的陌生人…"></textarea>
        <div class="under">
          <button type="button" class="link" id="wIdeaBtn">不知道写什么？</button>
          <span class="count" id="wCount"></span>
        </div>
        <label class="sign">—— <input id="wSig" maxlength="16" autocomplete="off" placeholder="署名，可以不写" aria-label="署名，可以不写"></label>
        <p class="err" id="wErr" role="alert" hidden></p>
        <button type="submit" class="btn go" id="wGo">装进瓶子，扔出去</button>
      </form>`, { kind: 'write' }, '#wBody');
    const body = $('#wBody'), idea = $('#wIdeaBtn');
    body.value = store.get('db-draft') || '';
    $('#wSig').value = store.get('db-sig') || '';
    const sync = () => {
      $('#wCount').textContent = `${body.value.length} / 500`;
      $('#wGo').disabled = !body.value.trim();
      idea.hidden = !!body.value;   // 话题显示在空白的纸上，动笔以后就收起来
    };
    sync();
    body.addEventListener('input', () => { sync(); store.set('db-draft', body.value); });
    let n = Math.floor(Math.random() * IDEAS.length);
    idea.addEventListener('click', () => {
      body.placeholder = IDEAS[n++ % IDEAS.length];
      idea.textContent = '换一个话题';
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
      if (!reduce.matches) {   // 纸条折起来，再从岸边扔出去
        card.classList.add('fold');
        await new Promise((ok) => setTimeout(ok, 400));
      }
      closeSheet();
      floating++;
      sea.throwBottle(r.id);
      syncSea();
      renderMine();
      toast('瓶子漂走了，有人回信会告诉你');
    } catch (ex) {
      err.textContent = say(ex, '没扔出去，检查一下网络再试');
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
    sea.hook(idx, true);
    try {
      const b = await api.pick();
      if (!b) {
        toast(floating > 0 ? '能捞的都捞过了，等新瓶子漂来吧' : '海上还没有瓶子，先扔一个吧');
        refreshStats();
        return;
      }
      if (!data.picks.some((p) => p.bottle_id === b.id && p.picker === uid)) {
        data.picks.unshift({ bottle_id: b.id, picker: uid, owner: null, picked_at: b.picked_at || new Date().toISOString(), bottle: b });
      }
      await sea.catchBottle(idx);
      openBottle(b.id, true);
      syncSea();
    } catch (ex) {
      toast(say(ex, '没捞到，检查一下网络再试'));
    } finally {
      sea.hook(idx, false);
      picking = false;
      updateButtons();
    }
  }

  // 看一个瓶子（自己的 → 所有对话；捞到的 → 和瓶主的对话）
  // 邮票有三种图案，按瓶子编号轮换；邮戳上是扔出去的日期
  function stampHtml(id, created) {
    const d = new Date(created);
    if (Number.isNaN(d.getTime())) return '';
    const two = (n) => String(n).padStart(2, '0');
    const art = [
      '<rect width="56" height="68" fill="#f7b267"/><circle cx="28" cy="30" r="13" fill="#fff1c9"/><path d="M0 40q7-6 14 0t14 0 14 0 14 0v28H0z" fill="#2b8c9b"/><path d="M0 52q7-6 14 0t14 0 14 0 14 0v16H0z" fill="#17607a"/>',
      '<rect width="56" height="68" fill="#24386b"/><path d="M36 12a12 12 0 1 0 8 19 14 14 0 0 1-8-19z" fill="#fdf0c4"/><path d="M12 14h2v2h-2zM18 30h2v2h-2zM48 42h2v2h-2z" fill="#fff"/><path d="M0 50q7-6 14 0t14 0 14 0 14 0v18H0z" fill="#4f8fb8"/>',
      '<rect width="56" height="68" fill="#bfe3e4"/><path d="M29 12v32H48zM26 20v24H12z" fill="#fff"/><path d="M8 47h42l-7 9H15z" fill="#cf412a"/><path d="M0 56q7-5 14 0t14 0 14 0 14 0v12H0z" fill="#2b8c9b"/>',
    ][Number(id) % 3 || 0];
    return `<svg class="stamp" viewBox="0 0 128 96" aria-hidden="true">
      <g transform="translate(60 6)"><rect width="64" height="76" fill="#eadcbb"/><svg x="4" y="4" width="56" height="68" viewBox="0 0 56 68">${art}</svg>
      <rect width="64" height="76" fill="none" stroke="#fffcf3" stroke-width="5" stroke-linecap="round" stroke-dasharray="0 8"/></g>
      <g transform="translate(42 56) rotate(-14)" fill="none" stroke="#2b3f63" stroke-width="1.8" opacity=".82"><circle r="33"/><circle r="27" stroke-width="1"/>
      <path d="M36-10q8-6 16 0t16 0M37 0q8-6 16 0t16 0M36 10q8-6 16 0t16 0"/>
      <g fill="#2b3f63" stroke="none" text-anchor="middle" font-family="system-ui,sans-serif" font-weight="700"><text y="-5" font-size="12">${d.getFullYear()}</text><text y="12" font-size="16">${two(d.getMonth() + 1)}.${two(d.getDate())}</text></g></g></svg>`;
  }
  function letterHtml(title, meta, id, b) {
    return `<article class="letter">
      <header class="lhead"><div><h2 id="sheetTitle">${esc(title)}</h2><p class="pmeta">${esc(meta)}</p></div>${stampHtml(id, b.created_at)}</header>
      <p class="ltext">${esc(b.body || '（这个瓶子已经不在了）')}</p>
      <p class="sig">—— ${esc(b.signature || '没留名字的人')}</p>
    </article>`;
  }
  function msgHtml(r, other) {
    const me = r.author === uid;
    return `<li class="msg${me ? ' me' : ''}" data-id="${Number(r.id)}"><p>${esc(r.body)}</p><small>${me ? '你' : esc(other)} · ${esc(ago(r.created_at))}</small></li>`;
  }
  function threadHtml(bid, picker, title, other) {
    return `<section class="thread" data-bid="${Number(bid)}" data-picker="${esc(picker)}" data-other="${esc(other)}">
      ${title ? `<h3>${esc(title)}</h3>` : ''}
      <ol class="msgs">${thread(bid, picker).map((r) => msgHtml(r, other)).join('')}</ol>
      <form class="reply" data-reply>
        <textarea rows="1" maxlength="300" required placeholder="${other === '瓶主' ? '给瓶主回一句…' : '给对方写一句…'}" aria-label="回信"></textarea>
        <button type="submit" class="btn">寄出</button>
      </form>
      <p class="err" role="alert" hidden></p>
    </section>`;
  }
  const pickerTitle = (p, i) => `第 ${i + 1} 个捞到的人 · ${ago(p.picked_at)}`;
  function openBottle(id, fresh) {
    const own = data.mine.find((b) => b.id === id);
    let html;
    if (own) {
      const ps = picksOf(id);
      html = letterHtml('你扔的瓶子', `${ago(own.created_at)}扔出，${own.pick_count ? `${own.pick_count} 人捞到过` : '还没人捞到'}${own.hidden ? '，已收回' : ''}`, id, own)
        + `<div class="talk"><div class="threads">${ps.length
          ? ps.map((p, i) => threadHtml(id, p.picker, pickerTitle(p, i), '对方')).join('')
          : `<p class="quiet" data-none>${own.hidden ? '它没被人捞到过，现在已经收回来了。' : '它还在海上漂着，等人捞起来。'}</p>`}</div>
          <div class="foot">${own.hidden ? '' : '<button type="button" class="link danger" data-retract>收回这个瓶子</button>'}</div></div>`;
    } else {
      const p = data.picks.find((x) => x.bottle_id === id && x.picker === uid);
      if (!p) return;
      const b = p.bottle || {};
      const meta = !b.created_at ? `${ago(p.picked_at)}捞到`
        : fresh ? `漂了 ${dur(Date.now() - new Date(b.created_at).getTime())}，你是第 ${b.pick_count || 1} 个捞到它的人`
          : `漂了 ${dur(new Date(p.picked_at) - new Date(b.created_at))}后，被你捞到`;
      html = letterHtml('陌生人的瓶子', meta, id, b)
        + `<div class="talk"><div class="threads">${threadHtml(id, uid, '', '瓶主')}</div>
          <div class="foot">${fresh ? '<button type="button" class="link" data-again>放好，再捞一个</button>' : ''}</div></div>`;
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
        box.insertAdjacentHTML('beforeend', threadHtml(id, p.picker, pickerTitle(p, i), '对方'));
      });
    }
    for (const sec of sheetBody.querySelectorAll('.thread')) {
      const ol = sec.querySelector('.msgs');
      const shown = new Set([...ol.children].map((li) => Number(li.dataset.id)));
      for (const r of thread(id, sec.dataset.picker)) {
        if (shown.has(r.id)) continue;
        ol.insertAdjacentHTML('beforeend', msgHtml(r, sec.dataset.other));
      }
    }
    markSeen(id);
  }

  function addReply(r) {
    if (data.replies.some((x) => x.id === r.id)) return false;
    data.replies.push(r);
    data.replies.sort((a, b) => a.id - b.id);
    syncOpenSheet();
    if (!$('#mine').hidden) renderMine(); else updateBadge();
    return true;
  }

  async function submitReply(form) {
    const sec = form.closest('.thread');
    const bid = Number(sec.dataset.bid), picker = sec.dataset.picker;
    const ta = form.querySelector('textarea'), btn = form.querySelector('button'), err = sec.querySelector('.err');
    const body = ta.value.trim();
    if (!body) return;
    btn.disabled = true;
    err.hidden = true;
    try {
      const r = await api.reply(bid, picker, body);
      ta.value = '';
      ta.style.height = '';
      addReply({ id: r.id, bottle_id: bid, picker, owner: null, author: uid, body, created_at: r.created_at || new Date().toISOString() });
    } catch (ex) {
      err.textContent = say(ex, '没寄出去，检查一下网络再试');
      err.hidden = false;
    } finally {
      btn.disabled = false;
    }
  }

  async function retract(btn) {
    if (!btn.dataset.armed) {
      btn.dataset.armed = '1';
      btn.textContent = '再点一次，确认收回';
      setTimeout(() => { if (btn.isConnected && !btn.disabled) { delete btn.dataset.armed; btn.textContent = '收回这个瓶子'; } }, 4000);
      return;
    }
    const id = sheetState && sheetState.id;
    btn.disabled = true;
    try {
      await api.retract(id);
      const b = data.mine.find((x) => x.id === id);
      if (b) b.hidden = true;
      floating = Math.max(0, floating - 1);
      syncSea();
      renderMine();
      if (sheetState && sheetState.id === id) openBottle(id);
      toast('瓶子收回来了，聊过的话还在');
    } catch (ex) {
      toast(say(ex, '没收回来，检查一下网络再试'));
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
    if (t.hasAttribute('data-retract')) retract(t);
    else if (t.hasAttribute('data-again')) { closeSheet(); doPick(); }
  });
  sheetBody.addEventListener('input', (e) => {   // 回信框跟着字数长高
    if (!e.target.closest('.reply')) return;
    e.target.style.height = 'auto';
    e.target.style.height = `${e.target.scrollHeight + 2}px`;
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
    const reading = sheetState && sheetState.id === r.bottle_id;   // 正开着这封信，就不用再提示
    if (fresh && !reading && r.author !== uid) toast(r.owner === uid ? '有人回了你的瓶子' : '瓶主给你回信了');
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
    if (!$('#mine').hidden) renderMine();
  }

  // ---------- 加载 ----------
  async function refreshAll() {
    try {
      const all = await api.loadAll();
      if (!all) return;
      data.mine = all.mine || [];
      data.picks = all.picks || [];
      data.replies = all.replies || [];
      dataOk = true;
      syncSea();
      renderMine();
      syncOpenSheet();
    } catch (ex) {
      banner('暂时读不到你的瓶子，刷新页面再试');
    }
  }
  async function refreshStats() {
    try {
      const s = await api.stats();
      floating = Number(s && s.floating) || 0;
      statsOk = true;
      syncSea();
    } catch (ex) {
      $('#seaCount').textContent = '海上起雾了，暂时看不清';
    }
  }

  function updateButtons() {
    $('#throwBtn').disabled = readOnly;
    $('#pickBtn').disabled = readOnly || picking;
    $('#pickBtn').textContent = picking ? '正在捞…' : '捞一个瓶子';
  }
  $('#throwBtn').addEventListener('click', openWrite);
  $('#pickBtn').addEventListener('click', () => doPick());

  async function boot() {
    if (location.hash === '#mine') showMine(true);
    updateButtons();
    if (!ONLINE) banner('本地试玩：海里是示例纸条');
    try {
      await api.init();
    } catch (ex) {
      readOnly = true;
      banner('连不上大海，现在只能看看风景。刷新页面再试');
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
