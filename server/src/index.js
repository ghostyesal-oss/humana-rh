import crypto from "node:crypto";
import express from "express";
import cookieParser from "cookie-parser";
import cors from "cors";
import multer from "multer";
import {
  bumpSessionEpoch,
  clearSessionCookie,
  finishMicrosoftLogin,
  hasIbiStepUp,
  loadProfile,
  profileMayConnect,
  readToken,
  requireAuth,
  sessionAuthTimeSec,
  sessionMatchesProfile,
  sessionPayload,
  sessionRemainingMs,
  setSessionCookie,
  signUser,
  startMicrosoftLogin
} from "./auth.js";
import { assertJwtSecret } from "./jwt-secret.js";
import csrf from "csurf";
import { rateLimit } from "./rate-limit.js";
import { runQuery } from "./query.js";
import { runRpc } from "./rpc.js";
import { publicUrl, readFile, removeFile, saveFile, assertCanReadStorage } from "./storage.js";
import { storageDownloadHeaders } from "./storage-headers.js";
import { assertUploadContent } from "./upload-guard.js";
import { publicErrorMessage } from "./public-error.js";
import { listBankAccounts, readBankAccount, saveBankAccount } from "./bank-accounts.js";
import { ensureBankSchema } from "./bank-db.js";
import { runMigrations } from "./migrate.js";
import { adminQuery, logSensitiveAccess, purgeAuditLog, query } from "./db.js";
import {
  buildHealth,
  installProcessHandlers,
  logJson,
  activeUsersList,
  companyDayKey,
  dailyActiveCount,
  noteActiveUser,
  prometheusMetrics,
  requestLogger,
  resolveModule,
  setDailyActiveRecorder
} from "./obs.js";
import { publicSftpStatus, runEmployeeSync, startEmployeeSchedule } from "./sftp-sync.js";
import { startAutoClockOutSchedule } from "./auto-clock-out.js";
installProcessHandlers();
setDailyActiveRecorder(async (userId, day) => {
  if (!PROFILE_ID_RE.test(userId)) return;
  await adminQuery(
    `insert into public.daily_active_users (day, user_id)
     values ($1::date, $2::uuid)
     on conflict (day, user_id) do nothing`,
    [day, userId]
  );
});

const app = express();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 12 * 1024 * 1024 } });
function allowedOrigins() {
  const items = new Set();
  const add = (raw) => {
    const value = String(raw || "").trim().replace(/\/$/, "");
    if (!value) return;
    if (/^https?:\/\//i.test(value)) {
      items.add(value);
      return;
    }
    const host = value.replace(/^https?:\/\//i, "");
    items.add(`https://${host}`);
    if (process.env.COOKIE_SECURE === "false") items.add(`http://${host}`);
  };
  add(process.env.APP_ORIGIN);
  add(process.env.HUMANA_DOMAIN);
  String(process.env.CORS_ORIGINS || "").split(/[,;]+/).forEach(add);
  const host = String(process.env.HUMANA_DOMAIN || "")
    .replace(/^https?:\/\//i, "")
    .replace(/\/$/, "");
  if (host && !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) && !/^www\./i.test(host)) {
    add(`https://${host}`);
    add(`https://www.${host}`);
  }
  return items;
}

const origins = allowedOrigins();

app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(requestLogger);
app.use(cookieParser());
app.use(express.json({ limit: "8mb" }));
app.use(cors({
  origin(origin, callback) {
    if (!origin) return callback(null, false);
    callback(null, origins.has(String(origin).replace(/\/$/, "")));
  },
  credentials: true,
  allowedHeaders: ["Accept", "Content-Type", "X-CSRF-Token", "X-Humana-Module", "X-Connected-Users-Password"]
}));

function sameOrigin(req, res, next) {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return next();
  const origin = String(req.headers.origin || "").replace(/\/$/, "");
  if (!origin) return next();
  if (!origins.size || !origins.has(origin)) {
    return res.status(403).json({ error: "Origine refusée." });
  }
  next();
}

function readQueryRequest(body) {
  const input = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  return {
    table: String(input.table || ""),
    op: String(input.op || "select"),
    select: input.select == null ? "*" : String(input.select),
    filters: Array.isArray(input.filters) ? input.filters : [],
    payload: input.payload,
    order: input.order && typeof input.order === "object"
      ? { column: String(input.order.column || ""), ascending: input.order.ascending !== false }
      : null,
    limit: Number(input.limit) || 0,
    onConflict: String(input.onConflict || "id"),
    maybeSingle: Boolean(input.maybeSingle),
    single: Boolean(input.single)
  };
}

app.use("/api", sameOrigin);
app.use("/api", csrf({
  cookie: {
    key: "_csrf",
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.COOKIE_SECURE !== "false",
    path: "/"
  }
}));

const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 1500, name: "auth", keyBy: "ip" });
const csrfLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 1500, name: "csrf", keyBy: "ip" });
const writeLimiter = rateLimit({ windowMs: 60 * 1000, max: 120, name: "write" });
const apiUserLimiter = rateLimit({ windowMs: 60 * 1000, max: 600, name: "api-user" });
const apiAnonLimiter = rateLimit({ windowMs: 60 * 1000, max: 400, name: "api-anon", keyBy: "ip" });
const apiOfficeLimiter = rateLimit({ windowMs: 60 * 1000, max: 12000, name: "api-office", keyBy: "ip" });

function attachSessionUser(req, _res, next) {
  if (!req.user?.sub) {
    const payload = readToken(req);
    if (payload?.sub && sessionRemainingMs(payload) > 0) req.user = payload;
  }
  next();
}

function limitMutations(req, res, next) {
  if (String(req.body?.op || "select") === "select") return next();
  return writeLimiter(req, res, next);
}
app.use("/api", (req, res, next) => {
  if (req.path === "/health") return next();
  return apiOfficeLimiter(req, res, next);
});
app.use("/api", attachSessionUser);
app.use("/api", (req, res, next) => {
  if (req.path === "/health") return next();
  if (req.user?.sub) return apiUserLimiter(req, res, next);
  return apiAnonLimiter(req, res, next);
});

app.get("/api/auth/csrf", csrfLimiter, (req, res) => {
  res.json({ csrfToken: req.csrfToken() });
});

function requireRoleAdmin(req, res, next) {
  if (req.user?.role === "admin" || req.user?.role === "creator") return next();
  return res.status(403).json({
    data: null,
    error: { message: "Seul un administrateur ou un créateur peut lancer la récupération." }
  });
}

app.get("/api/sftp/employees/status", requireAuth, requireRoleAdmin, (_req, res) => {
  res.json({ data: publicSftpStatus(), error: null });
});

app.post("/api/sftp/employees/sync", requireAuth, requireRoleAdmin, async (_req, res, next) => {
  try {
    const data = await runEmployeeSync("manual");
    res.json({ data, error: null });
  } catch (error) {
    next(error);
  }
});

function metricsTokenMatches(req) {
  const expected = String(process.env.METRICS_TOKEN || "");
  if (expected.length < 24) return false;
  const header = String(req.headers.authorization || "");
  const given = header.startsWith("Bearer ") ? header.slice(7) : "";
  const a = crypto.createHash("sha256").update(given).digest();
  const b = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

app.get("/api/health", async (req, res) => {
  const payload = await buildHealth(() => query("select 1"));
  res.status(payload.ok ? 200 : 503).json(metricsTokenMatches(req) ? payload : { ok: payload.ok });
});

// Supervision (Prometheus) : désactivé tant que METRICS_TOKEN n'est pas défini.
app.get("/api/metrics", (req, res) => {
  const expected = String(process.env.METRICS_TOKEN || "");
  if (expected.length < 24) return res.status(404).json({ error: "Not found" });
  if (!metricsTokenMatches(req)) return res.status(401).json({ error: "Unauthorized" });
  res.set("Cache-Control", "no-store");
  res.type("text/plain; version=0.0.4; charset=utf-8").send(prometheusMetrics());
});

const CONNECTED_ROLE_LABELS = Object.freeze({
  employee: "Collaborateur",
  talent_acquisition: "Talent acquisition",
  charge_com: "Chargé de com",
  support: "Support",
  manager: "Manager",
  traffic: "Traffic manager",
  rh: "RH",
  assistant_rh: "Assistant RH",
  admin: "Administrateur",
  admin_auto: "Administrateur",
  creator: "Créateur"
});

function connectedPasswordMatches(req) {
  const expected = String(process.env.CONNECTED_USERS_PASSWORD || "");
  if (expected.length < 12) return false;
  const given = String(req.headers["x-connected-users-password"] || "");
  const a = crypto.createHash("sha256").update(given).digest();
  const b = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

const PROFILE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function countDailyActiveUsers() {
  const memory = dailyActiveCount();
  try {
    const { rows } = await adminQuery(
      "select count(*)::int as total from public.daily_active_users where day = $1::date",
      [companyDayKey()]
    );
    return Math.max(Number(rows[0]?.total || 0), memory);
  } catch (error) {
    if (!/daily_active_users/i.test(String(error?.message || ""))) throw error;
    return memory;
  }
}

app.get("/api/connected-users", async (req, res) => {
  const metricsToken = String(process.env.METRICS_TOKEN || "");
  const password = String(process.env.CONNECTED_USERS_PASSWORD || "");
  if (metricsToken.length < 24 || password.length < 12) return res.status(404).json({ error: "Not found" });
  if (!metricsTokenMatches(req) || !connectedPasswordMatches(req)) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  try {
    const active = activeUsersList();
    const ids = active.map((row) => row.id).filter((id) => PROFILE_ID_RE.test(id));
    let profiles = [];
    if (ids.length) {
      const result = await adminQuery(
        `select id, email, full_name, role, matricule, department
         from public.profiles
         where id = any($1::uuid[])`,
        [ids]
      );
      profiles = result.rows || [];
    }
    const byId = new Map(profiles.map((row) => [String(row.id), row]));
    const users = active.map((row) => {
      const profile = byId.get(String(row.id)) || {};
      const role = String(profile.role || "");
      return {
        nom: profile.full_name || "Collaborateur",
        email: profile.email || "",
        matricule: profile.matricule || "",
        departement: profile.department || "",
        role: CONNECTED_ROLE_LABELS[role] || role || "—",
        derniere_activite: new Date(row.seenAt).toISOString(),
        module: row.moduleLabel
      };
    });
    res.set("Cache-Control", "no-store");
    res.json({
      fenetre: "5m",
      count: users.length,
      jour: companyDayKey(),
      aujourdhui: await countDailyActiveUsers(),
      users
    });
  } catch (error) {
    logJson("error", "connected-users", { err: error });
    res.status(500).json({ error: "Unavailable" });
  }
});

app.get("/api/auth/microsoft", authLimiter, startMicrosoftLogin);
app.get("/api/auth/microsoft/callback", authLimiter, finishMicrosoftLogin);

app.get("/api/auth/ibi-stepup", (req, res) => {
  const user = readToken(req);
  const ok = Boolean(user?.sub) && sessionRemainingMs(user) > 0 && hasIbiStepUp(req, user.sub);
  res.json({ data: { ok }, error: null });
});

app.get("/api/auth/session", async (req, res) => {
  const user = readToken(req);
  if (!user) return res.json({ data: { session: null }, error: null });
  if (sessionRemainingMs(user) <= 0) {
    clearSessionCookie(res);
    return res.json({ data: { session: null }, error: null });
  }
  const profile = await loadProfile(user.sub);
  if (!sessionMatchesProfile(user, profile)) {
    return res.json({ data: { session: null }, error: null });
  }
  if (!(await profileMayConnect(profile))) {
    clearSessionCookie(res);
    return res.json({ data: { session: null }, error: null });
  }
  noteActiveUser(user.sub, resolveModule(req));
  res.json({ data: { session: sessionPayload(user, profile) }, error: null });
});

app.post("/api/auth/logout", async (req, res) => {
  const user = readToken(req);
  try {
    if (user?.sub) await bumpSessionEpoch(user.sub);
  } catch (error) {
    logJson("error", "logout epoch", { err: error });
    return res.status(500).json({
      error: { message: "Déconnexion incomplète. Réessayez." }
    });
  }
  clearSessionCookie(res);
  res.json({ error: null });
});

app.post("/api/auth/refresh", async (req, res) => {
  const user = readToken(req);
  if (!user) {
    clearSessionCookie(res);
    return res.status(401).json({ data: { session: null }, error: { message: "Session expirée." } });
  }
  if (sessionRemainingMs(user) <= 0) {
    clearSessionCookie(res);
    return res.status(401).json({ data: { session: null }, error: { message: "Session expirée." } });
  }
  const profile = await loadProfile(user.sub);
  if (!sessionMatchesProfile(user, profile)) {
    clearSessionCookie(res);
    return res.status(401).json({ data: { session: null }, error: { message: "Session révoquée." } });
  }
  if (!(await profileMayConnect(profile))) {
    clearSessionCookie(res);
    return res.status(401).json({ data: { session: null }, error: { message: "Session expirée." } });
  }
  const authTime = sessionAuthTimeSec(user);
  const seen = Math.floor(Date.now() / 1000);
  const token = signUser(profile, { authTime, seen });
  setSessionCookie(res, token, { auth_time: authTime, seen });
  res.json({
    data: { session: sessionPayload({ ...user, auth_time: authTime, seen, epoch: profile.session_epoch }, profile) },
    error: null
  });
});

app.post("/api/db", requireAuth, limitMutations, async (req, res) => {
  try {
    const result = await runQuery(req.user, readQueryRequest(req.body), { module: resolveModule(req) });
    const status = result.error ? (result.error.code === "PGRST116" ? 406 : 400) : 200;
    res.status(status).json(result);
  } catch (error) {
    logJson("error", "db query", { err: error, status: error.status || 500 });
    res.status(error.status || 500).json({ data: null, error: { message: publicErrorMessage(error) } });
  }
});

app.post("/api/rpc/:name", requireAuth, writeLimiter, async (req, res) => {
  try {
    const result = await runRpc(req.user, String(req.params.name || ""), req.body || {}, { module: resolveModule(req) });
    res.json(result);
  } catch (error) {
    logJson("error", "rpc", { err: error, status: error.status || 500, name: String(req.params.name || "") });
    res.status(error.status || 500).json({ data: null, error: { message: publicErrorMessage(error) } });
  }
});

function canWriteStorage(user, bucket, filePath) {
  const role = String(user?.role || "");
  const cleaned = String(filePath || "").replace(/\\/g, "/");
  if (bucket === "hr-documents" && cleaned.startsWith("docs/")) {
    return ["rh", "assistant_rh", "admin", "admin_auto"].includes(role);
  }
  return role === "admin" || role === "creator";
}

app.post("/api/storage/:bucket", requireAuth, upload.single("file"), async (req, res) => {
  try {
    const filePath = String(req.body.path || req.file?.originalname || "");
    if (!canWriteStorage(req.user, req.params.bucket, filePath)) {
      return res.status(403).json({ data: null, error: { message: "Accès refusé." } });
    }
    if (!req.file) return res.status(400).json({ data: null, error: { message: "Fichier manquant." } });
    assertUploadContent(req.params.bucket, filePath, req.file.buffer);
    await saveFile(req.params.bucket, filePath, req.file.buffer);
    res.json({
      data: {
        path: filePath,
        fullPath: `${req.params.bucket}/${filePath}`
      },
      error: null
    });
  } catch (error) {
    if (error?.code === "LIMIT_FILE_SIZE") {
      return res.status(400).json({ data: null, error: { message: "Fichier trop volumineux." } });
    }
    res.status(error.status || 400).json({ data: null, error: { message: publicErrorMessage(error, "Envoi impossible.") } });
  }
});

app.get("/api/storage/:bucket", requireAuth, async (req, res) => {
  try {
    const filePath = await assertCanReadStorage(req.user, req.params.bucket, req.query.path);
    const data = await readFile(req.params.bucket, filePath);
    await logSensitiveAccess({
      actor: req.user,
      action: "storage.read",
      table: req.params.bucket,
      meta: { path: filePath }
    });
    const headers = storageDownloadHeaders(filePath);
    res.setHeader("Content-Type", headers.contentType);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Disposition", headers.disposition);
    res.send(data);
  } catch (error) {
    res.status(error.status || 404).json({ error: { message: publicErrorMessage(error, "Fichier introuvable.") } });
  }
});

app.post("/api/storage/:bucket/signed-url", requireAuth, async (req, res) => {
  try {
    const filePath = await assertCanReadStorage(
      req.user,
      req.params.bucket,
      req.body.path || req.query.path
    );
    res.json({
      data: { signedUrl: publicUrl(req, req.params.bucket, filePath) },
      error: null
    });
  } catch (error) {
    res.status(error.status || 404).json({ data: null, error: { message: publicErrorMessage(error, "Fichier introuvable.") } });
  }
});

app.get("/api/ibi/accounts", requireAuth, async (req, res) => {
  try {
    const data = await listBankAccounts(req.user, req);
    res.json({ data, error: null });
  } catch (error) {
    const status = error.status || 500;
    if (status >= 500) logJson("error", "ibi.list", { err: error, status });
    res.status(status).json({ data: null, error: { message: publicErrorMessage(error, "Lecture impossible.") } });
  }
});

app.get("/api/ibi/accounts/:profileId", requireAuth, async (req, res) => {
  try {
    const data = await readBankAccount(req.user, req, req.params.profileId);
    if (!data) return res.status(404).json({ data: null, error: { message: "Aucun RIB enregistré." } });
    res.json({ data, error: null });
  } catch (error) {
    const status = error.status || 500;
    if (status >= 500) logJson("error", "ibi.read", { err: error, status });
    res.status(status).json({ data: null, error: { message: publicErrorMessage(error, "Lecture impossible.") } });
  }
});

app.put("/api/ibi/accounts/:profileId", requireAuth, writeLimiter, async (req, res) => {
  try {
    const data = await saveBankAccount(req.user, req, req.params.profileId, req.body || {});
    res.json({ data, error: null });
  } catch (error) {
    const status = error.status || 500;
    if (status >= 500) logJson("error", "ibi.write", { err: error, status });
    res.status(status).json({ data: null, error: { message: publicErrorMessage(error, "Enregistrement impossible.") } });
  }
});

app.post("/api/storage/:bucket/remove", requireAuth, async (req, res) => {
  try {
    const paths = Array.isArray(req.body.paths) ? req.body.paths : [req.body.path];
    if (!paths.filter(Boolean).every((item) => canWriteStorage(req.user, req.params.bucket, item))) {
      return res.status(403).json({ data: null, error: { message: "Accès refusé." } });
    }
    for (const item of paths.filter(Boolean)) {
      await removeFile(req.params.bucket, item);
    }
    res.json({ data: true, error: null });
  } catch (error) {
    res.status(error.status || 400).json({ data: null, error: { message: publicErrorMessage(error, "Suppression impossible.") } });
  }
});

app.use((error, _req, res, next) => {
  if (res.headersSent) return next(error);
  if (error.code === "EBADCSRFTOKEN") {
    return res.status(403).json({ data: null, error: { message: "Jeton de sécurité invalide." } });
  }
  const status = Number(error.status || error.statusCode || 500);
  if (status >= 500) logJson("error", "unhandled", { err: error, status });
  return res.status(status).json({
    data: null,
    error: { message: publicErrorMessage(error) }
  });
});

app.use("/api", (_req, res) => {
  res.status(404).json({
    data: null,
    error: { message: "Route API introuvable." }
  });
});

const port = Number(process.env.PORT || 3000);
try {
  assertJwtSecret();
} catch (error) {
  logJson("error", "JWT_SECRET", { err: error });
  process.exit(1);
}
runMigrations()
  .then(() => purgeAuditLog())
  .then(() => query("select 1"))
  .then(() => ensureBankSchema())
  .then((bankReady) => {
    logJson("info", "bank.db", { ready: Boolean(bankReady) });
    app.listen(port, () => {
      logJson("info", "api.listen", { port });
      startEmployeeSchedule();
      startAutoClockOutSchedule();
    });
  })
  .catch((error) => {
    logJson("error", "startup", { err: error });
    process.exit(1);
  });
