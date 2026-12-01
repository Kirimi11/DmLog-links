// DmLog更新リンク API
// GET    /api/links            → リンク一覧（誰でも）
// POST   /api/links            → 追加（要パスワード）
// PUT    /api/links?id=xxx     → 編集（要パスワード）
// DELETE /api/links?id=xxx     → 削除（要パスワード）
// パスワードは x-admin-password ヘッダーで送る。環境変数 ADMIN_PASSWORD と照合。

import { timingSafeEqual, randomUUID, createHash } from "node:crypto";

const KEY = "dmlog-links";
const MAX_LINKS = 500;

const REDIS_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const REDIS_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

async function redis(command) {
  const r = await fetch(REDIS_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${REDIS_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(command),
  });
  if (!r.ok) throw new Error(`redis ${r.status}`);
  const j = await r.json();
  if (j.error) throw new Error(j.error);
  return j.result;
}

async function load() {
  const raw = await redis(["GET", KEY]);
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

async function save(links) {
  await redis(["SET", KEY, JSON.stringify(links)]);
}

function isAdmin(req) {
  const expected = process.env.ADMIN_PASSWORD || "";
  const given = String(req.headers["x-admin-password"] || "");
  if (expected.length < 8 || !given) return false;
  // 長さの違いが漏れないようハッシュ同士を比較
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

function clean(body) {
  const b = body && typeof body === "object" ? body : {};
  const url = String(b.url || "").trim().slice(0, 2000);
  const title = String(b.title || "").trim().slice(0, 120);
  const note = String(b.note || "").trim().slice(0, 300);
  let ok = false;
  try { ok = new URL(url).protocol === "https:"; } catch {}
  if (!ok) return { error: "https:// から始まるURLを入れてください。" };
  return { url, title, note };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (!REDIS_URL || !REDIS_TOKEN) {
    return res.status(500).json({ error: "保存先（Upstash Redis）が設定されていません。" });
  }

  try {
    if (req.method === "GET") {
      if (req.query.check === "1") {
        // パスワード確認用
        const ok = isAdmin(req);
        if (!ok) await sleep(800);
        return res.status(ok ? 200 : 401).json({ ok });
      }
      const links = await load();
      links.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      return res.status(200).json({ links });
    }

    if (!["POST", "PUT", "DELETE"].includes(req.method)) {
      res.setHeader("Allow", "GET, POST, PUT, DELETE");
      return res.status(405).json({ error: "Method not allowed" });
    }

    if (!isAdmin(req)) {
      await sleep(800); // 総当たり対策
      return res.status(401).json({ error: "パスワードが違います。" });
    }

    const links = await load();

    if (req.method === "POST") {
      const v = clean(req.body);
      if (v.error) return res.status(400).json({ error: v.error });
      if (links.length >= MAX_LINKS) return res.status(400).json({ error: "リンク数が上限です。古いものを削除してください。" });
      const item = { id: randomUUID(), ...v, createdAt: Date.now() };
      links.push(item);
      await save(links);
      return res.status(201).json({ link: item });
    }

    const id = String(req.query.id || "");
    const i = links.findIndex((l) => l.id === id);
    if (i < 0) return res.status(404).json({ error: "リンクが見つかりません。" });

    if (req.method === "PUT") {
      const v = clean(req.body);
      if (v.error) return res.status(400).json({ error: v.error });
      links[i] = { ...links[i], ...v };
      await save(links);
      return res.status(200).json({ link: links[i] });
    }

    links.splice(i, 1);
    await save(links);
    return res.status(200).json({ ok: true });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: "サーバーでエラーが起きました。" });
  }
}
