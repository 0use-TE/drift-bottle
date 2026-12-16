-- ============================================================
-- 漂流瓶 · Supabase 建表脚本
-- 用法：Supabase 后台左侧 SQL Editor → 整段粘贴 → Run。
-- 可以重复运行，不会清掉已有的瓶子。
-- 所有表都以 bottle_ 开头，和同一个项目里的其他网站互不干扰。
--
-- 权限设计：
--   · 瓶子：只有作者本人和捞到它的人能看到内容
--   · 回复：每个“瓶主 × 捞瓶人”是一段私密对话，只有这两个人能看到
--   · 所有写入都只能通过下面的函数，函数里做了频率限制
-- ============================================================

create table if not exists public.bottle_bottles (
  id         bigint generated always as identity primary key,
  author     uuid not null,
  body       text not null check (char_length(body) between 1 and 500),
  signature  text check (signature is null or char_length(signature) <= 16),
  pick_count int not null default 0,
  hidden     boolean not null default false,   -- 作者收回，或管理员下架
  created_at timestamptz not null default now()
);
create index if not exists bottle_bottles_author on public.bottle_bottles (author, created_at desc);
create index if not exists bottle_bottles_sea on public.bottle_bottles (pick_count) where not hidden;

-- 谁捞到了哪个瓶子（owner = 瓶子作者，冗余一份方便做权限）
create table if not exists public.bottle_picks (
  bottle_id bigint not null references public.bottle_bottles (id) on delete cascade,
  picker    uuid not null,
  owner     uuid not null,
  picked_at timestamptz not null default now(),
  primary key (bottle_id, picker)
);
create index if not exists bottle_picks_picker on public.bottle_picks (picker, picked_at desc);
create index if not exists bottle_picks_owner on public.bottle_picks (owner);

-- 回复：一条对话由 (bottle_id, picker) 确定
create table if not exists public.bottle_replies (
  id         bigint generated always as identity primary key,
  bottle_id  bigint not null references public.bottle_bottles (id) on delete cascade,
  picker     uuid not null,
  owner      uuid not null,
  author     uuid not null,
  body       text not null check (char_length(body) between 1 and 300),
  created_at timestamptz not null default now()
);
create index if not exists bottle_replies_thread on public.bottle_replies (bottle_id, picker, id);
create index if not exists bottle_replies_picker on public.bottle_replies (picker);
create index if not exists bottle_replies_owner on public.bottle_replies (owner);
create index if not exists bottle_replies_author on public.bottle_replies (author, created_at desc);

-- ---------- 权限 ----------
alter table public.bottle_bottles enable row level security;
alter table public.bottle_picks   enable row level security;
alter table public.bottle_replies enable row level security;

revoke all on public.bottle_bottles, public.bottle_picks, public.bottle_replies from anon, authenticated;
grant select on public.bottle_bottles, public.bottle_picks, public.bottle_replies to authenticated;

drop policy if exists "瓶子：作者和捞到的人可读" on public.bottle_bottles;
create policy "瓶子：作者和捞到的人可读" on public.bottle_bottles
  for select to authenticated
  using (
    author = (select auth.uid())
    or exists (
      select 1 from public.bottle_picks p
      where p.bottle_id = bottle_bottles.id and p.picker = (select auth.uid())
    )
  );

drop policy if exists "捞瓶记录：双方可读" on public.bottle_picks;
create policy "捞瓶记录：双方可读" on public.bottle_picks
  for select to authenticated
  using ((select auth.uid()) in (picker, owner));

drop policy if exists "回复：对话双方可读" on public.bottle_replies;
create policy "回复：对话双方可读" on public.bottle_replies
  for select to authenticated
  using ((select auth.uid()) in (picker, owner));

-- ---------- 扔一个瓶子 ----------
create or replace function public.bottle_throw(pbody text, psig text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid     uuid := auth.uid();
  b       text := btrim(coalesce(pbody, ''));
  s       text := nullif(btrim(coalesce(psig, '')), '');
  recent  int;
  last_at timestamptz;
  new_id  bigint;
begin
  if uid is null then
    raise exception '没有拿到身份，请刷新页面' using errcode = '28000';
  end if;
  if char_length(b) = 0 then
    raise exception '纸条不能是空的' using errcode = '22023';
  end if;
  if char_length(b) > 500 then
    raise exception '纸条最多写 500 个字' using errcode = '22023';
  end if;
  if s is not null then s := left(s, 16); end if;

  perform pg_advisory_xact_lock(hashtextextended('bottle-throw:' || uid::text, 0));
  select count(*), max(created_at) into recent, last_at
    from public.bottle_bottles
   where author = uid and created_at > now() - interval '1 hour';
  if recent >= 10 then
    raise exception '一小时内最多扔 10 个瓶子，歇一会儿吧' using errcode = 'P0001';
  end if;
  if last_at is not null and last_at > now() - interval '20 seconds' then
    raise exception '刚扔完一个，等 20 秒再扔' using errcode = 'P0001';
  end if;

  insert into public.bottle_bottles (author, body, signature)
  values (uid, b, s)
  returning id into new_id;

  return jsonb_build_object('id', new_id, 'created_at', now());
end;
$$;

-- ---------- 捞一个瓶子 ----------
-- 不会捞到自己扔的，也不会捞到捞过的；优先给被捞次数少的瓶子。
create or replace function public.bottle_pick()
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid     uuid := auth.uid();
  recent  int;
  last_at timestamptz;
  bt      public.bottle_bottles%rowtype;
begin
  if uid is null then
    raise exception '没有拿到身份，请刷新页面' using errcode = '28000';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('bottle-pick:' || uid::text, 0));
  select count(*), max(picked_at) into recent, last_at
    from public.bottle_picks
   where picker = uid and picked_at > now() - interval '1 hour';
  if recent >= 30 then
    raise exception '一小时内最多捞 30 个瓶子，海也要休息一下' using errcode = 'P0001';
  end if;
  if last_at is not null and last_at > now() - interval '5 seconds' then
    raise exception '手太快了，等几秒再捞' using errcode = 'P0001';
  end if;

  select b.* into bt
    from public.bottle_bottles b
   where not b.hidden
     and b.author <> uid
     and not exists (
       select 1 from public.bottle_picks p where p.bottle_id = b.id and p.picker = uid
     )
   order by b.pick_count / 3, random()
   limit 1
   for update skip locked;

  if not found then
    return null;
  end if;

  insert into public.bottle_picks (bottle_id, picker, owner) values (bt.id, uid, bt.author);
  update public.bottle_bottles set pick_count = pick_count + 1 where id = bt.id;

  return jsonb_build_object(
    'id', bt.id,
    'body', bt.body,
    'signature', bt.signature,
    'created_at', bt.created_at,
    'pick_count', bt.pick_count + 1,
    'picked_at', now()
  );
end;
$$;

-- ---------- 回复 ----------
-- 捞瓶人可以回复瓶主；瓶主也可以回复任何捞到他瓶子的人。
create or replace function public.bottle_reply(pbottle bigint, ppicker uuid, pbody text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid    uuid := auth.uid();
  b      text := btrim(coalesce(pbody, ''));
  own    uuid;
  recent int;
  new_id bigint;
begin
  if uid is null then
    raise exception '没有拿到身份，请刷新页面' using errcode = '28000';
  end if;
  if char_length(b) = 0 then
    raise exception '回复不能是空的' using errcode = '22023';
  end if;
  if char_length(b) > 300 then
    raise exception '回复最多 300 个字' using errcode = '22023';
  end if;

  select owner into own from public.bottle_picks where bottle_id = pbottle and picker = ppicker;
  if own is null then
    raise exception '找不到这段对话' using errcode = '42501';
  end if;
  if uid <> ppicker and uid <> own then
    raise exception '这不是你的对话' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('bottle-reply:' || uid::text, 0));
  select count(*) into recent
    from public.bottle_replies
   where author = uid and created_at > now() - interval '1 minute';
  if recent >= 6 then
    raise exception '说得太快了，休息一下再回' using errcode = 'P0001';
  end if;

  insert into public.bottle_replies (bottle_id, picker, owner, author, body)
  values (pbottle, ppicker, own, uid, b)
  returning id into new_id;

  return jsonb_build_object('id', new_id, 'created_at', now());
end;
$$;

-- ---------- 收回自己的瓶子（别人就捞不到了，已有对话保留） ----------
create or replace function public.bottle_retract(pbottle bigint)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  update public.bottle_bottles set hidden = true
   where id = pbottle and author = auth.uid();
  if not found then
    raise exception '只能收回自己的瓶子' using errcode = '42501';
  end if;
end;
$$;

-- ---------- 海面统计（不登录也能看） ----------
create or replace function public.bottle_stats()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'floating', count(*) filter (where not hidden),
    'total', count(*)
  )
  from public.bottle_bottles;
$$;

revoke all on function public.bottle_throw(text, text)          from public, anon, authenticated;
revoke all on function public.bottle_pick()                     from public, anon, authenticated;
revoke all on function public.bottle_reply(bigint, uuid, text)  from public, anon, authenticated;
revoke all on function public.bottle_retract(bigint)            from public, anon, authenticated;
revoke all on function public.bottle_stats()                    from public, anon, authenticated;
grant execute on function public.bottle_throw(text, text)         to authenticated;
grant execute on function public.bottle_pick()                    to authenticated;
grant execute on function public.bottle_reply(bigint, uuid, text) to authenticated;
grant execute on function public.bottle_retract(bigint)           to authenticated;
grant execute on function public.bottle_stats()                   to anon, authenticated;

-- ---------- 打开实时推送（新回复、瓶子被捞起） ----------
do $$
begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'bottle_replies') then
    alter publication supabase_realtime add table public.bottle_replies;
  end if;
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'bottle_picks') then
    alter publication supabase_realtime add table public.bottle_picks;
  end if;
end $$;

-- ============================================================
-- 管理员常用操作（需要时单独复制出来运行）
--
-- 看最近扔的瓶子：
--   select id, body, signature, created_at, pick_count, hidden
--     from public.bottle_bottles order by id desc limit 50;
--
-- 下架一个瓶子（别人捞不到了，已有对话保留）：
--   update public.bottle_bottles set hidden = true where id = 123;
--
-- 彻底删除一个瓶子和它的所有对话：
--   delete from public.bottle_bottles where id = 123;
-- ============================================================
