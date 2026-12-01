// DmLog更新リンク API
// GET    /api/links            → リンク一覧（誰でも）
// POST   /api/links            → 追加（要パスワード）
// PUT    /api/links?id=xxx     → 編集（要パスワード）
// DELETE /api/links?id=xxx     → 削除（要パスワード）
// パスワードは x-admin-password ヘッダーで送る。環境変数 ADMIN_PASSWORD と照合。

import { timingSafeEqual, randomUUID, createHash } from "node:crypto";

const KEY = "dmlog-links";
const MAX_LINKS = 500;

// 保存先：Vercel Blob（BLOB_READ_WRITE_TOKEN）を優先。なければ Upstash Redis。
const BLOB_TOKEN = process.env.BLOB_READ_WRITE_TOKEN;
const REDIS_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const REDIS_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const HAS_STORE = Boolean(BLOB_TOKEN || (REDIS_URL && REDIS_TOKEN));

const parse = (raw) => {
  if (!raw) return [];
  try {
    const arr = typeof raw === "string" ? JSON.parse(raw) : raw;
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
};

// --- Vercel Blob ---
// 保存のたびに新しいファイルを作り、いちばん新しいものを読む（キャッシュで古い内容が出ないように）。
const PREFIX = "dmlog-links/links-";

async function blobLatest() {
  const { list } = await import("@vercel/blob");
  const { blobs } = await list({ prefix: PREFIX, limit: 1000 });
  blobs.sort((a, b) => new Date(b.uploadedAt) - new Date(a.uploadedAt));
  return blobs;
}

async function blobLoad() {
  const blobs = await blobLatest();
  if (!blobs.length) return [];
  const r = await fetch(blobs[0].url, { cache: "no-store" });
  if (!r.ok) throw new Error(`blob ${r.status}`);
  return parse(await r.text());
}

async function blobSave(links) {
  const { put, del } = await import("@vercel/blob");
  const name = `${PREFIX}${Date.now()}-${randomUUID()}.json`;
  await put(name, JSON.stringify(links), {
    access: "public",
    contentType: "application/json",
    addRandomSuffix: false,
  });
  // 古いファイルを掃除（最新の3つは残す）
  const old = (await blobLatest()).slice(3).map((b) => b.url);
  if (old.length) await del(old).catch(() => {});
}

// --- Upstash Redis ---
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
  if (BLOB_TOKEN) return blobLoad();
  return parse(await redis(["GET", KEY]));
}

async function save(links) {
  if (BLOB_TOKEN) return blobSave(links);
  await redis(["SET", KEY, JSON.stringify(links)]);
}

// サーバー側のパスワード設定に問題があれば理由を返す
function configProblem() {
  const expected = (process.env.ADMIN_PASSWORD || "").trim();
  if (!expected) return "サーバーに ADMIN_PASSWORD が設定されていません（設定後に Redeploy が必要です）。";
  if (expected.length < 8) return "ADMIN_PASSWORD が8文字未満です。8文字以上にして Redeploy してください。";
  return "";
}

function isAdmin(req) {
  if (configProblem()) return false;
  const expected = (process.env.ADMIN_PASSWORD || "").trim();
  const given = String(req.headers["x-admin-password"] || "").trim();
  if (!given) return false;
  // 長さの違いが漏れないようハッシュ同士を比較
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

// 貼り付けた文字からURLを取り出す（全角→半角、前後の文字や改行を除く、https:// を補う）
function normalizeUrl(input) {
  let t = String(input || "").normalize("NFKC").trim();
  const m = t.match(/https?:\/\/[^\s"'<>]+/i);
  if (m) t = m[0];
  else {
    const d = t.match(/(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s"'<>]*)?/i);
    if (!d) return "";
    t = "https://" + d[0];
  }
  try {
    const u = new URL(t);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : "";
  } catch {
    return "";
  }
}

function clean(body) {
  const b = body && typeof body === "object" ? body : {};
  const url = normalizeUrl(b.url).slice(0, 2000);
  const title = String(b.title || "").trim().slice(0, 120);
  const note = String(b.note || "").trim().slice(0, 300);
  if (!url) return { error: "URLとして読み取れませんでした。リンクをコピーし直して貼り付けてください。" };
  return { url, title, note };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (!HAS_STORE) {
    return res.status(500).json({ error: "保存先（Vercel Blob）が設定されていません。" });
  }

  try {
    if (req.method === "GET") {
      if (req.query.check === "1") {
        // パスワード確認用
        const problem = configProblem();
        if (problem) return res.status(503).json({ ok: false, error: problem });
        const ok = isAdmin(req);
        if (!ok) await sleep(800);
        return res.status(ok ? 200 : 401).json({ ok, error: ok ? undefined : "パスワードが違います。" });
      }
      const links = await load();
      links.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      return res.status(200).json({ links });
    }

    if (!["POST", "PUT", "DELETE"].includes(req.method)) {
      res.setHeader("Allow", "GET, POST, PUT, DELETE");
      return res.status(405).json({ error: "Method not allowed" });
    }

    const problem = configProblem();
    if (problem) return res.status(503).json({ error: problem });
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
    const detail = String((e && e.message) || e).replace(/[A-Za-z0-9_]{24,}/g, "***").slice(0, 200);
    return res.status(500).json({ error: `サーバーでエラーが起きました（${detail}）` });
  }
}
