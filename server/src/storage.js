import fs from "node:fs/promises";
import path from "node:path";
import { withUser } from "./db.js";
import { actorCanRead } from "./module-access.js";

const ROOT = process.env.STORAGE_ROOT || "/data/storage";
const BUCKETS = new Set(["hr-documents", "event-posters"]);

function notFound() {
  const error = new Error("Fichier introuvable.");
  error.status = 404;
  return error;
}

export function safePath(bucket, filePath) {
  if (!BUCKETS.has(bucket)) throw notFound();
  const cleaned = String(filePath || "").replace(/\\/g, "/").replace(/^\/+/, "");
  const parts = cleaned.split("/");
  if (!cleaned || cleaned.includes("\0") || parts.some((part) => !part || part === "." || part === "..")) {
    throw notFound();
  }
  const root = path.resolve(ROOT, bucket);
  const full = path.resolve(root, cleaned);
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  if (full !== root && !full.startsWith(prefix)) throw notFound();
  return { full, cleaned };
}

export async function saveFile(bucket, filePath, buffer) {
  const { full, cleaned } = safePath(bucket, filePath);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, buffer);
  return cleaned;
}

export async function removeFile(bucket, filePath) {
  const { full } = safePath(bucket, filePath);
  await fs.unlink(full).catch(() => {});
}

export async function readFile(bucket, filePath) {
  const { full } = safePath(bucket, filePath);
  return fs.readFile(full);
}

export function publicUrl(req, bucket, filePath) {
  const proto = req.headers["x-forwarded-proto"] || req.protocol;
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  return `${proto}://${host}/api/storage/${bucket}?path=${encodeURIComponent(filePath)}`;
}

export async function assertCanReadStorage(user, bucket, filePath) {
  const { cleaned } = safePath(bucket, filePath);
  if (bucket === "hr-documents" && user?.sub && cleaned.startsWith(`payslips/${user.sub}/`)) {
    return cleaned;
  }
  const allowed = await withUser(user, async (client) => {
    const actorRes = await client.query(
      "select role, module_access, tabs_unlocked from public.profiles where id = $1",
      [user.sub]
    );
    const row = actorRes.rows[0] || {};
    const actor = {
      role: row.role || user.role,
      module_access: row.module_access && typeof row.module_access === "object" ? row.module_access : null,
      tabs_unlocked: row.tabs_unlocked,
      bypass: user?.role === "creator" || row.role === "creator"
    };
    if (bucket === "event-posters") {
      if (!actorCanRead(actor, "events")) return false;
      const { rows } = await client.query(
        "select 1 from public.company_events where poster_path = $1 limit 1",
        [cleaned]
      );
      return rows.length > 0;
    }
    const pay = await client.query(
      "select 1 from public.payslips where storage_path = $1 limit 1",
      [cleaned]
    );
    if (pay.rows.length) return true;
    if (!actorCanRead(actor, "documents")) return false;
    const docs = await client.query(
      "select 1 from public.hr_documents where storage_path = $1 limit 1",
      [cleaned]
    );
    return docs.rows.length > 0;
  });
  if (allowed) return cleaned;
  throw notFound();
}
