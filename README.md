# 漂流瓶

写一张纸条装进瓶子扔进海里，再捞起陌生人的瓶子。捞到的人可以回信，瓶主也能回复，每段对话只有你们两个人能看到。

**在线地址：** https://0use-te.github.io/drift-bottle/

## 怎么玩

- **写一张纸条，扔进海里**：最多 500 字，可以署名，也可以不署
- **捞一个瓶子**：随机捞起一个别人扔的瓶子，不会捞到自己的，也不会重复捞到同一个
- **回信**：捞到瓶子后可以回一句，瓶主会收到提醒，也能回你
- **我的瓶子**：看自己扔出去的瓶子被几个人捞到、收到了哪些回复，以及自己捞到过的瓶子
- **收回**：不想再让人捞到自己的瓶子时，可以收回，已有的对话会保留

身份跟着浏览器走：不用注册，但换浏览器、换手机或清空浏览器数据后，就看不到以前的瓶子了。

## 它是怎么工作的

```
GitHub Pages（静态页面）
   │  config.js 里写着 Supabase 项目地址 + publishable key（公开的）
   ├─ 扔 / 捞 / 回复 / 收回 → 数据库函数 bottle_throw / bottle_pick / bottle_reply / bottle_retract
   ├─ 我的瓶子            → 直接查表，行级安全规则只返回你有权看的行
   └─ 新回复、瓶子被捞     → Realtime 订阅（同样按行级安全规则过滤）
```

权限规则（写在 [`supabase/schema.sql`](supabase/schema.sql) 里）：

| 内容 | 谁能看 |
|---|---|
| 瓶子正文 | 作者本人、捞到它的人 |
| 回信 | 这段对话的两个人（瓶主和这位捞瓶人） |
| 海上有多少个瓶子 | 所有人 |

频率限制：每人每小时最多扔 10 个瓶子（两次间隔至少 20 秒）、捞 30 个（间隔至少 5 秒）；每分钟最多回 6 条。

## 自己部署一份

1. 在 [Supabase](https://supabase.com) 新建项目
2. Authentication → Sign In / Providers，打开 **Allow anonymous sign-ins**
3. SQL Editor 里运行 [`supabase/schema.sql`](supabase/schema.sql)
4. 把项目地址和 publishable key 填进 [`config.js`](config.js)
5. 仓库 Settings → Pages，选择从 `main` 分支根目录发布
6. （可选）仓库 Settings → Secrets and variables → Actions → Variables，添加 `SUPABASE_URL` 和 `SUPABASE_KEY`，保活任务会每天访问一次数据库

## 管理

在 Supabase 后台 SQL Editor 里运行：

```sql
-- 看最近扔的瓶子
select id, body, signature, created_at, pick_count, hidden
  from public.bottle_bottles order by id desc limit 50;

-- 下架一个瓶子（别人捞不到了，已有对话保留）
update public.bottle_bottles set hidden = true where id = 123;

-- 彻底删除一个瓶子和它的所有对话
delete from public.bottle_bottles where id = 123;
```

## 免费额度提醒

和像素墙共用一个 Supabase 免费项目：数据库 500 MB、每月流量 5 GB、同时在线 200 人、每月实时消息 200 万条。
