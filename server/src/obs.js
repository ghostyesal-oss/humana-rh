/** Logs JSON stdout/stderr + métriques process (sans dépendance). */

const startedAt = Date.now();
const MAX_SAMPLES = 200;
const latencies = [];
const stats = { requests: 0, errors5xx: 0 };

const REDACT = /^(cookie|authorization|csrf|token|password|secret|set-cookie)$/i;

export function logJson(level, msg, extra = {}) {
  const line = {
    ts: new Date().toISOString(),
    level: String(level || "info"),
    msg: String(msg || "")
  };
  Object.entries(extra || {}).forEach(([key, value]) => {
    if (REDACT.test(key)) return;
    if (value instanceof Error) {
      line[key] = value.message;
      return;
    }
    if (value == null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      line[key] = value;
    } else {
      line[key] = String(value);
    }
  });
  const sink = line.level === "error" ? process.stderr : process.stdout;
  sink.write(`${JSON.stringify(line)}\n`);
}

export function percentile(samples, q) {
  const list = Array.isArray(samples) ? samples.filter((n) => Number.isFinite(n)).sort((a, b) => a - b) : [];
  if (!list.length) return 0;
  const idx = Math.min(list.length - 1, Math.max(0, Math.ceil((Number(q) / 100) * list.length) - 1));
  return list[idx];
}

function pushLatency(ms) {
  latencies.push(ms);
  if (latencies.length > MAX_SAMPLES) latencies.shift();
}

export const MODULE_LABELS = Object.freeze({
  home: "Accueil",
  pointeuse: "Mon Quotidien Atlas",
  leave: "Congés",
  attestations: "Demande RH",
  documents: "Documents partagés",
  hierarchy: "Hiérarchie",
  presence: "Présence direction",
  events: "Événements",
  planning: "Planning",
  "team-punches": "Mon équipe",
  global: "Rapport",
  reports: "Rapports EDS",
  journal: "Journal",
  admin: "Administration",
  creator: "Studio créateur",
  privacy: "Confidentialité",
  bank: "Banque",
  plateau: "Plateau",
  autre: "Autre"
});

const MODULE_IDS = new Set(Object.keys(MODULE_LABELS));

export function auditPageLabel(moduleId) {
  const id = String(moduleId || "").trim().toLowerCase();
  if (!id || id === "autre") return "";
  if (id === "bank") return "Informations bancaires";
  return MODULE_LABELS[id] || "";
}
const TABLE_MODULE = Object.freeze({
  leave_requests: "leave",
  attestation_requests: "attestations",
  salary_advance_requests: "attestations",
  hr_documents: "documents",
  payslips: "documents",
  company_events: "events",
  pending_invites: "admin",
  delay_reviews: "planning",
  punch_corrections: "pointeuse",
  overtime_requests: "pointeuse",
  activity_entries: "pointeuse",
  director_presence: "presence",
  director_presence_log: "presence",
  director_directory: "presence",
  planning_entries: "planning",
  time_punches: "pointeuse",
  profiles: "admin",
  profiles_directory: "hierarchy",
  app_settings: "admin",
  audit_log: "journal",
  hr_alerts: "home",
  company_birthdays: "home"
});

const MODULE_SAMPLE_LIMIT = 120;
const moduleStats = new Map();

function moduleBucket(moduleId) {
  let bucket = moduleStats.get(moduleId);
  if (!bucket) {
    bucket = { requests: 0, errors4xx: 0, errors5xx: 0, latencies: [], users: new Map() };
    moduleStats.set(moduleId, bucket);
  }
  return bucket;
}

function promLabel(value) {
  return String(value || "").replace(/\\/g, "\\\\").replace(/"/g, "\\\"");
}

export function resolveModule(req) {
  const header = String(req?.headers?.["x-humana-module"] || "").trim().toLowerCase();
  if (MODULE_IDS.has(header)) return header;
  const path = requestPath(req);
  if (!path || path === "/api/health" || path === "/api/metrics" || path.startsWith("/api/auth")) return "";
  if (path.startsWith("/api/sftp")) return "admin";
  if (path.startsWith("/api/ibi")) return "bank";
  if (path.startsWith("/api/storage/")) {
    if (path.includes("event-posters")) return "events";
    return "documents";
  }
  const table = String(req?.body?.table || "");
  if (TABLE_MODULE[table]) return TABLE_MODULE[table];
  if (path === "/api/db" || path.startsWith("/api/rpc/")) return "autre";
  return "";
}

function noteModule(moduleId, status, ms, userId) {
  if (!MODULE_IDS.has(moduleId)) return;
  const bucket = moduleBucket(moduleId);
  bucket.requests += 1;
  const code = Number(status);
  if (code >= 500) bucket.errors5xx += 1;
  else if (code >= 400) bucket.errors4xx += 1;
  if (Number.isFinite(ms)) {
    bucket.latencies.push(Math.max(0, Math.round(ms)));
    if (bucket.latencies.length > MODULE_SAMPLE_LIMIT) bucket.latencies.shift();
  }
  const id = String(userId || "");
  if (!id) return;
  bucket.users.delete(id);
  bucket.users.set(id, Date.now());
  if (bucket.users.size > 20000) {
    const oldest = bucket.users.keys().next().value;
    bucket.users.delete(oldest);
  }
}

function moduleUsersSnapshot(bucket, now = Date.now()) {
  const counts = Object.fromEntries(Object.keys(ACTIVE_WINDOWS_MS).map((key) => [key, 0]));
  if (!bucket) return counts;
  for (const [id, seenAt] of bucket.users) {
    const age = now - seenAt;
    if (age > ACTIVE_RETENTION_MS) {
      bucket.users.delete(id);
      continue;
    }
    for (const [key, windowMs] of Object.entries(ACTIVE_WINDOWS_MS)) {
      if (age <= windowMs) counts[key] += 1;
    }
  }
  return counts;
}

export function noteRequest(status, ms, meta = {}) {
  stats.requests += 1;
  if (Number(status) >= 500) stats.errors5xx += 1;
  if (Number.isFinite(ms)) pushLatency(Math.max(0, Math.round(ms)));
  if (meta?.module) noteModule(meta.module, status, ms, meta.userId);
}

/* ---------- Utilisateurs connectés (activité récente, en mémoire) ---------- */

const ACTIVE_WINDOWS_MS = { "1m": 60_000, "5m": 300_000, "15m": 900_000 };
const ACTIVE_RETENTION_MS = 15 * 60_000;
const MAX_TRACKED_USERS = 20_000;
const activeUsers = new Map();

function activeSeenAt(info) {
  if (typeof info === "number") return info;
  return Number(info?.seenAt) || 0;
}

const COMPANY_TIME_ZONE = "Africa/Casablanca";
const dailySeen = { day: "", ids: new Set() };
let dailyRecorder = null;

export function companyDayKey(now = Date.now()) {
  return new Date(now).toLocaleDateString("en-CA", { timeZone: COMPANY_TIME_ZONE });
}

/** Appelé une fois par compte et par jour (fuseau société) pour persister le total du jour. */
export function setDailyActiveRecorder(fn) {
  dailyRecorder = typeof fn === "function" ? fn : null;
}

export function dailyActiveCount(now = Date.now()) {
  return dailySeen.day === companyDayKey(now) ? dailySeen.ids.size : 0;
}

function noteDailyActive(id) {
  const day = companyDayKey();
  if (dailySeen.day !== day) {
    dailySeen.day = day;
    dailySeen.ids = new Set();
  }
  if (dailySeen.ids.has(id) || dailySeen.ids.size >= MAX_TRACKED_USERS) return;
  dailySeen.ids.add(id);
  if (!dailyRecorder) return;
  Promise.resolve()
    .then(() => dailyRecorder(id, day))
    .catch((error) => logJson("warn", "daily-active-users", { err: error }));
}

/** Enregistre qu'un utilisateur authentifié vient d'être actif. */
export function noteActiveUser(userId, moduleId = "") {
  const id = String(userId || "");
  if (!id) return;
  noteDailyActive(id);
  const previous = activeUsers.get(id);
  const previousModule = typeof previous === "object" ? String(previous?.module || "") : "";
  const nextModule = MODULE_IDS.has(moduleId) ? moduleId : previousModule;
  activeUsers.delete(id);
  activeUsers.set(id, { seenAt: Date.now(), module: nextModule });
  if (activeUsers.size > MAX_TRACKED_USERS) {
    const oldest = activeUsers.keys().next().value;
    activeUsers.delete(oldest);
  }
}

export function activeUsersSnapshot(now = Date.now()) {
  const counts = Object.fromEntries(Object.keys(ACTIVE_WINDOWS_MS).map((key) => [key, 0]));
  for (const [id, info] of activeUsers) {
    const age = now - activeSeenAt(info);
    if (age > ACTIVE_RETENTION_MS) {
      activeUsers.delete(id);
      continue;
    }
    for (const [key, windowMs] of Object.entries(ACTIVE_WINDOWS_MS)) {
      if (age <= windowMs) counts[key] += 1;
    }
  }
  return counts;
}

export function activeUsersList(windowMs = ACTIVE_WINDOWS_MS["5m"], now = Date.now()) {
  const rows = [];
  for (const [id, info] of activeUsers) {
    const seenAt = activeSeenAt(info);
    const age = now - seenAt;
    if (age > ACTIVE_RETENTION_MS) {
      activeUsers.delete(id);
      continue;
    }
    if (age <= windowMs) {
      const moduleId = typeof info === "object" ? String(info?.module || "") : "";
      rows.push({
        id,
        seenAt,
        module: moduleId,
        moduleLabel: MODULE_LABELS[moduleId] || moduleId || "—"
      });
    }
  }
  rows.sort((a, b) => b.seenAt - a.seenAt);
  return rows;
}

/** Format texte Prometheus. */
export function prometheusMetrics() {
  const snap = metricsSnapshot();
  const active = activeUsersSnapshot();
  const lines = [
    "# HELP humana_utilisateurs_connectes Utilisateurs authentifiés distincts actifs sur la fenêtre.",
    "# TYPE humana_utilisateurs_connectes gauge",
    ...Object.entries(active).map(([window, n]) => `humana_utilisateurs_connectes{fenetre="${window}"} ${n}`),
    "# HELP humana_api_requetes_total Requêtes traitées par l'API depuis le démarrage.",
    "# TYPE humana_api_requetes_total counter",
    `humana_api_requetes_total ${snap.requests}`,
    "# HELP humana_api_erreurs_5xx_total Réponses 5xx depuis le démarrage.",
    "# TYPE humana_api_erreurs_5xx_total counter",
    `humana_api_erreurs_5xx_total ${snap.errors5xx}`,
    "# HELP humana_api_latence_ms Latence API (200 dernières requêtes).",
    "# TYPE humana_api_latence_ms gauge",
    `humana_api_latence_ms{quantile="0.5"} ${snap.latencyMs.p50}`,
    `humana_api_latence_ms{quantile="0.95"} ${snap.latencyMs.p95}`,
    "# TYPE humana_api_uptime_seconds gauge",
    `humana_api_uptime_seconds ${snap.uptimeSec}`,
    "# HELP humana_module_requetes_total Requêtes API rattachées à un module Daylyx.",
    "# TYPE humana_module_requetes_total counter",
    "# HELP humana_module_erreurs_4xx_total Réponses 4xx par module.",
    "# TYPE humana_module_erreurs_4xx_total counter",
    "# HELP humana_module_erreurs_5xx_total Réponses 5xx par module.",
    "# TYPE humana_module_erreurs_5xx_total counter",
    "# HELP humana_module_latence_ms Latence récente par module.",
    "# TYPE humana_module_latence_ms gauge",
    "# HELP humana_module_utilisateurs_actifs Utilisateurs distincts actifs sur le module.",
    "# TYPE humana_module_utilisateurs_actifs gauge"
  ];
  const now = Date.now();
  Object.keys(MODULE_LABELS).forEach((moduleId) => {
    const bucket = moduleStats.get(moduleId);
    const labels = `module="${promLabel(moduleId)}",libelle="${promLabel(MODULE_LABELS[moduleId])}"`;
    const users = moduleUsersSnapshot(bucket, now);
    lines.push(`humana_module_requetes_total{${labels}} ${bucket?.requests || 0}`);
    lines.push(`humana_module_erreurs_4xx_total{${labels}} ${bucket?.errors4xx || 0}`);
    lines.push(`humana_module_erreurs_5xx_total{${labels}} ${bucket?.errors5xx || 0}`);
    lines.push(`humana_module_latence_ms{${labels},quantile="0.5"} ${percentile(bucket?.latencies || [], 50)}`);
    lines.push(`humana_module_latence_ms{${labels},quantile="0.95"} ${percentile(bucket?.latencies || [], 95)}`);
    Object.entries(users).forEach(([window, n]) => {
      lines.push(`humana_module_utilisateurs_actifs{${labels},fenetre="${window}"} ${n}`);
    });
  });
  return `${lines.join("\n")}\n`;
}

export function metricsSnapshot() {
  return {
    uptimeSec: Math.max(0, Math.round((Date.now() - startedAt) / 1000)),
    requests: stats.requests,
    errors5xx: stats.errors5xx,
    latencyMs: {
      p50: percentile(latencies, 50),
      p95: percentile(latencies, 95)
    }
  };
}

export function requestPath(req) {
  return String(req?.originalUrl || req?.url || "").split("?")[0];
}

export function shouldSkipAccessLog(req, status) {
  return req?.method === "GET" && requestPath(req) === "/api/health" && Number(status) < 400;
}

export function requestLogger(req, res, next) {
  const t0 = Date.now();
  res.on("finish", () => {
    const ms = Date.now() - t0;
    const status = res.statusCode;
    const moduleId = resolveModule(req);
    noteRequest(status, ms, { module: moduleId, userId: req.user?.sub || req.user?.id || "" });
    if (shouldSkipAccessLog(req, status)) return;
    logJson(status >= 500 ? "error" : "info", "http", {
      method: req.method,
      path: requestPath(req),
      status,
      ms,
      module: moduleId || undefined
    });
  });
  next();
}

export async function buildHealth(checkDb) {
  let db = "ok";
  try {
    await Promise.race([
      Promise.resolve().then(() => checkDb()),
      new Promise((_, reject) => {
        setTimeout(() => reject(new Error("timeout")), 2000);
      })
    ]);
  } catch {
    db = "error";
  }
  return {
    ok: db === "ok",
    db,
    ...metricsSnapshot()
  };
}

export function installProcessHandlers() {
  process.on("unhandledRejection", (reason) => {
    logJson("error", "unhandledRejection", {
      err: reason instanceof Error ? reason.message : String(reason || "unknown")
    });
  });
  process.on("uncaughtException", (error) => {
    logJson("error", "uncaughtException", { err: error?.message || String(error) });
    process.exit(1);
  });
}
