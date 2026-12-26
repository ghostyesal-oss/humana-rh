import zlib from "node:zlib";
import { adminQuery as runAdminQuery } from "./db.js";
import { ensureEmployeeDirectory } from "./migrate.js";
import { logJson } from "./obs.js";
import {
  absencesFromGrid,
  countAbsenceRows,
  employeesFromGrid,
  fileKind,
  coreEntriesInOrder,
  absenceHrIdUpdates,
  planAbsenceSync,
  planEmployeeSync,
  planManagerLinks,
  remoteEmployeePath
} from "./sftp-employees.js";
import { decryptIfNeeded, isEncryptedName, unlockPgp } from "./sftp-pgp.js";

async function adminQuery(text, params) {
  const values = (params || []).map((value) => (value === "" ? null : value));
  try {
    return params ? await runAdminQuery(text, values) : await runAdminQuery(text);
  } catch (error) {
    error.syncSql = String(text || "").replace(/\s+/g, " ").trim().slice(0, 160);
    throw error;
  }
}

const MAX_BYTES = 15 * 1024 * 1024;
let running = null;
let state = { at: "", trigger: "", ok: false, message: "", summary: null, file: "" };
let lastSlot = "";
let timer = null;

export function sftpConfig(env = process.env) {
  const enabled = /^(1|true|yes|on)$/i.test(String(env.SFTP_ENABLED || "").trim());
  const host = String(env.SFTP_HOST || "").trim();
  const port = Number(env.SFTP_PORT || 22) || 22;
  const username = String(env.SFTP_USER || "").trim();
  const password = String(env.SFTP_PASSWORD || "");
  const dir = String(env.SFTP_DIR || "Export").trim() || "Export";
  const file = String(env.SFTP_EMPLOYEES_FILE || "").trim();
  const managersFile = String(env.SFTP_MANAGERS_FILE || "").trim();
  const absencesFile = String(env.SFTP_ABSENCES_FILE || "").trim();
  const hour = Math.min(23, Math.max(0, Number(env.SFTP_HOUR ?? 0) || 0));
  const minute = Math.min(59, Math.max(0, Number(env.SFTP_MINUTE ?? 15)));
  const timeZone = String(env.SFTP_TZ || "Africa/Casablanca").trim() || "Africa/Casablanca";
  const missing = [];
  if (!host) missing.push("SFTP_HOST");
  if (!username) missing.push("SFTP_USER");
  if (!password) missing.push("SFTP_PASSWORD");
  return {
    enabled,
    host,
    port,
    username,
    password,
    dir,
    file,
    managersFile,
    absencesFile,
    hour,
    minute,
    timeZone,
    ready: Boolean(enabled && host && username && password),
    missing
  };
}

export function publicSftpStatus() {
  const config = sftpConfig();
  return {
    enabled: config.enabled,
    ready: config.ready,
    host: config.host,
    port: config.port,
    directory: config.dir,
    file: "EMP, MNG et VAL_ABS (.csv ou .csv.asc déchiffré), du plus ancien au plus récent",
    schedule: `${String(config.hour).padStart(2, "0")}:${String(config.minute).padStart(2, "0")} ${config.timeZone}`,
    missing: config.enabled ? config.missing : [],
    last: {
      at: state.at,
      trigger: state.trigger,
      ok: state.ok,
      message: state.message,
      file: state.file,
      summary: state.summary
    }
  };
}

function zonedParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);
  const pick = (type) => parts.find((part) => part.type === type)?.value || "";
  return { day: `${pick("year")}-${pick("month")}-${pick("day")}`, hour: Number(pick("hour")), minute: Number(pick("minute")) };
}

export function scheduleSlot(date, config) {
  const parts = zonedParts(date, config.timeZone);
  if (parts.hour !== config.hour || parts.minute !== config.minute) return "";
  return `${parts.day} ${String(config.hour).padStart(2, "0")}:${String(config.minute).padStart(2, "0")}`;
}

function xmlDecode(value) {
  return String(value || "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, "&");
}

function zipEntries(buffer) {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("Fichier Excel illisible.");
  const count = view.getUint16(eocd + 10, true);
  let pointer = view.getUint32(eocd + 16, true);
  const files = {};
  for (let n = 0; n < count; n += 1) {
    if (view.getUint32(pointer, true) !== 0x02014b50) break;
    const method = view.getUint16(pointer + 10, true);
    const compSize = view.getUint32(pointer + 20, true);
    const nameLen = view.getUint16(pointer + 28, true);
    const extraLen = view.getUint16(pointer + 30, true);
    const commentLen = view.getUint16(pointer + 32, true);
    const localOff = view.getUint32(pointer + 42, true);
    const name = buffer.subarray(pointer + 46, pointer + 46 + nameLen).toString("utf8");
    const localNameLen = view.getUint16(localOff + 26, true);
    const localExtra = view.getUint16(localOff + 28, true);
    const dataStart = localOff + 30 + localNameLen + localExtra;
    const compressed = buffer.subarray(dataStart, dataStart + compSize);
    files[name] = method === 0 ? compressed.toString("utf8") : zlib.inflateRawSync(compressed).toString("utf8");
    pointer += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

function sharedStrings(xml) {
  const out = [];
  const block = /<(?:[\w.-]+:)?si\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?si>/g;
  let match;
  while ((match = block.exec(xml || ""))) {
    const texts = [];
    const token = /<(?:[\w.-]+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w.-]+:)?t>/g;
    let inner;
    while ((inner = token.exec(match[1]))) texts.push(xmlDecode(inner[1]));
    out.push(texts.join(""));
  }
  return out;
}

function columnIndex(ref) {
  const letters = String(ref || "").match(/^[A-Z]+/i)?.[0] || "";
  let col = 0;
  for (const ch of letters.toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
  return Math.max(0, col - 1);
}

function sheetRows(xml, shared) {
  const byIndex = new Map();
  const rowRe = /<(?:[\w.-]+:)?row\b([^>]*)>([\s\S]*?)<\/(?:[\w.-]+:)?row>/g;
  let rowMatch;
  while ((rowMatch = rowRe.exec(xml || ""))) {
    const rowNum = Number((String(rowMatch[1] || "").match(/\br="(\d+)"/i) || [])[1] || 0);
    const cells = [];
    const cellRe = /<(?:[\w.-]+:)?c\b([^/>]*)(?:\/>|>([\s\S]*?)<\/(?:[\w.-]+:)?c>)/g;
    let cellMatch;
    while ((cellMatch = cellRe.exec(rowMatch[2] || ""))) {
      const attrs = cellMatch[1] || "";
      const ref = (attrs.match(/\br="([^"]+)"/) || [])[1] || "";
      const type = (attrs.match(/\bt="([^"]+)"/) || [])[1] || "";
      const inner = cellMatch[2] || "";
      const inline = inner.match(/<(?:[\w.-]+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w.-]+:)?t>/);
      const value = inner.match(/<(?:[\w.-]+:)?v[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?v>/);
      let text = "";
      if (inline) text = xmlDecode(inline[1]);
      else if (value) {
        const raw = xmlDecode(value[1]);
        text = type === "s" ? (shared[Number(raw)] || "") : raw;
      }
      cells[columnIndex(ref)] = text;
    }
    if (rowNum > 0) byIndex.set(rowNum - 1, cells);
  }
  const max = byIndex.size ? Math.max(...byIndex.keys()) : -1;
  const rows = [];
  for (let i = 0; i <= max; i += 1) rows.push(byIndex.get(i) || []);
  return rows;
}

function decodeCsvBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) return "";
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.toString("utf16le");
  if (buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.alloc(buffer.length - 1);
    for (let index = 1; index + 1 < buffer.length; index += 2) {
      swapped[index - 1] = buffer[index + 1];
      swapped[index] = buffer[index];
    }
    return swapped.toString("utf16le");
  }
  if (buffer.includes(0)) return buffer.toString("utf16le");
  const utf8 = buffer.toString("utf8");
  if (utf8.includes("\uFFFD")) return buffer.toString("latin1");
  return utf8;
}

function parseCsv(text) {
  const source = String(text || "").replace(/^\uFEFF/, "");
  const first = source.split(/\r?\n/, 1)[0] || "";
  const delimiter = first.includes(";") ? ";" : first.includes("\t") ? "\t" : ",";
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (quoted) {
      if (ch === "\"") {
        if (source[i + 1] === "\"") {
          cell += "\"";
          i += 1;
        } else quoted = false;
      } else cell += ch;
      continue;
    }
    if (ch === "\"") {
      quoted = true;
      continue;
    }
    if (ch === delimiter) {
      row.push(cell);
      cell = "";
      continue;
    }
    if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && source[i + 1] === "\n") i += 1;
      row.push(cell);
      if (row.some((item) => String(item).trim())) rows.push(row);
      row = [];
      cell = "";
      continue;
    }
    cell += ch;
  }
  row.push(cell);
  if (row.some((item) => String(item).trim())) rows.push(row);
  return rows;
}

export function gridFromFile(name, buffer) {
  if (buffer.length > MAX_BYTES) {
    const error = new Error("Fichier trop volumineux.");
    error.status = 400;
    throw error;
  }
  const zip = buffer[0] === 0x50 && buffer[1] === 0x4b;
  if (zip || String(name || "").toLowerCase().endsWith(".xlsx")) {
    const files = zipEntries(buffer);
    const shared = sharedStrings(files["xl/sharedStrings.xml"] || "");
    const sheet = files["xl/worksheets/sheet1.xml"];
    if (!sheet) throw new Error("Feuille Excel introuvable.");
    return sheetRows(sheet, shared);
  }
  return parseCsv(decodeCsvBuffer(buffer));
}

function safeMessage(error) {
  const code = String(error?.code || "");
  const message = String(error?.message || "");
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return "Le nom du serveur de fichiers ne se résout pas depuis cette machine.";
  if (code === "ECONNREFUSED" || code === "ETIMEDOUT") return "Le serveur de fichiers ne répond pas.";
  if (/authentication|auth fail|all configured authentication/i.test(message)) {
    return "Identifiant ou mot de passe refusé.";
  }
  if (/invalid input syntax for type integer/i.test(message)) {
    const where = [error?.table, error?.column, error?.where].filter(Boolean).join(", ");
    const sql = error?.syncSql ? ` Requête : ${error.syncSql}` : "";
    return `Une case vide est refusée par une colonne entière${where ? ` (${where})` : ""}.${sql}`.slice(0, 240);
  }
  const column = message.match(/column "([^"]+)"/i);
  if (column && /does not exist/i.test(message)) return `Colonne manquante : ${column[1]}.`;
  const relation = message.match(/relation "([^"]+)"/i);
  if (relation && /does not exist/i.test(message)) return `Table manquante : ${relation[1]}.`;
  const fn = message.match(/function ([^\s(]+)/i);
  if (fn && /does not exist/i.test(message)) return `Fonction manquante : ${fn[1]}.`;
  return message.slice(0, 240) || "Récupération impossible.";
}

async function openSftp(config) {
  let Client;
  try {
    Client = (await import("ssh2-sftp-client")).default;
  } catch (_) {
    const error = new Error("Le module de connexion SFTP n'est pas installé. Reconstruisez l'API.");
    error.status = 503;
    throw error;
  }
  const client = new Client();
  await client.connect({
    host: config.host,
    port: config.port,
    username: config.username,
    password: config.password,
    readyTimeout: 20000
  });
  return client;
}

async function readRemote(client, dir, name) {
  const data = await client.get(remoteEmployeePath(dir, name));
  const raw = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const buffer = await decryptIfNeeded(name, raw);
  return { name: String(name).replace(/\.asc$/i, ""), buffer };
}

function remoteJoin(dir, name) {
  const child = String(name || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  const base = String(dir || "").replace(/\\/g, "/").replace(/\/+$/g, "");
  if (!child || child === "." || child === "..") return "";
  if (!base || base === ".") return child;
  if (base === "/") return `/${child}`;
  return `${base}/${child}`;
}

async function findEmployeeFolder(client, startDir) {
  const seen = new Set();
  const queue = [];
  const push = (dir) => {
    const clean = String(dir || "").replace(/\\/g, "/").trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    queue.push(clean);
  };
  push(startDir || "Export");
  push("Export");
  push("/Export");
  push("/");
  push(".");
  push("Import");
  push("/Import");
  const seenText = [];
  const collected = [];
  const ignored = [];
  while (queue.length && seen.size <= 40) {
    const dir = queue.shift();
    let listed;
    try {
      listed = await client.list(dir);
    } catch (_) {
      seenText.push(`${dir} inaccessible`);
      continue;
    }
    const names = (listed || []).map((entry) => entry?.name).filter(Boolean);
    seenText.push(`${dir} = ${names.slice(0, 8).join(", ") || "vide"}`);
    for (const entry of listed || []) {
      if (entry?.type === "d") {
        const child = String(entry?.name || "");
        if (!child || child === "." || child === "..") continue;
        if ((dir === "/" || dir === ".") && !/^(export|import)$/i.test(child)) continue;
        push(remoteJoin(dir, child));
        continue;
      }
      if (!fileKind(entry?.name)) {
        ignored.push(`${dir}/${entry.name}`);
        continue;
      }
      collected.push({ ...entry, dir });
    }
  }
  return { dir: startDir || "Export", listed: collected, ignored, seenText };
}

const IMPORTED_PROFILE_FIELDS = [
  "email", "full_name", "job_title", "department", "division_name", "subdivision_name",
  "job_family", "job_profile", "matricule", "hr_id", "hired_at",
  "left_at", "employment_status", "left_reason", "phone", "birth_date", "birth_country",
  "birth_region", "birth_town_id", "birth_place", "nationality", "marital_status", "gender",
  "identification_no", "identification_expires_at", "document_type", "cin_number",
  "address", "city", "address_country", "personal_email", "contract_type", "seniority_date",
  "job_category", "fixed_gross_salary", "variable_gross_salary", "cnss_number", "mutuelle_number",
  "record_modified_at", "treatment_name", "org_unit_name", "employee_age", "cin_expires_at",
  "product_line", "salary", "remuneration_base", "remuneration_base_name"
];

async function loadProfiles() {
  const { rows } = await adminQuery(
    `select id, email, full_name, job_title, department, division_name, subdivision_name,
            job_family, job_profile, matricule, hr_id, hired_at, manager_id, manager_locked,
            left_at, employment_status, left_reason, phone, birth_date, birth_country,
            birth_region, birth_town_id, birth_place, nationality, marital_status, gender,
            identification_no, identification_expires_at, document_type, cin_number,
            address, city, address_country, personal_email, contract_type, seniority_date,
            job_category, fixed_gross_salary, variable_gross_salary, cnss_number, mutuelle_number,
            record_modified_at, treatment_name, org_unit_name, employee_age, cin_expires_at,
            product_line, salary, remuneration_base, remuneration_base_name
     from public.profiles`
  );
  return rows;
}

const PROFILE_DATE_FIELDS = new Set([
  "hired_at", "left_at", "birth_date", "seniority_date", "identification_expires_at",
  "record_modified_at", "cin_expires_at"
]);
const PROFILE_MONEY_FIELDS = new Set(["fixed_gross_salary", "variable_gross_salary", "salary"]);
const PROFILE_INT_FIELDS = new Set(["employee_age"]);

function profileBind(key, value, dropEmail = false) {
  if (key === "email" && dropEmail) return null;
  if (key === "employment_status") return value || "active";
  if (value == null) return null;
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : null;
  const text = String(value).replace(/\u00a0/g, " ").trim();
  if (!text) return null;
  if (PROFILE_MONEY_FIELDS.has(key)) {
    const amount = Number(text.replace(/\s/g, "").replace(",", "."));
    return Number.isFinite(amount) ? String(amount) : null;
  }
  return text;
}

function blankNumber(value, fallback) {
  const text = String(value ?? "").replace(/\u00a0/g, " ").trim();
  if (!text) return fallback;
  const amount = Number(text.replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(amount) ? amount : fallback;
}

function profileSqlExpr(key, index) {
  const slot = `NULLIF($${index}::text, '')`;
  if (PROFILE_DATE_FIELDS.has(key)) return `${slot}::date`;
  if (PROFILE_MONEY_FIELDS.has(key)) return `${slot}::numeric`;
  if (PROFILE_INT_FIELDS.has(key)) return `${slot}::integer`;
  return slot;
}

async function insertImportedProfile(row, dropEmail = false) {
  const values = IMPORTED_PROFILE_FIELDS.map((key) => profileBind(key, row[key], dropEmail));
  const columns = IMPORTED_PROFILE_FIELDS.map((key) => `"${key}"`).join(", ");
  const expressions = IMPORTED_PROFILE_FIELDS.map((key, index) => profileSqlExpr(key, index + 1)).join(", ");
  return adminQuery(
    `insert into public.profiles
      (id, role, tabs_unlocked, ${columns})
     values (gen_random_uuid(), 'employee', false, ${expressions})
     returning id`,
    values
  );
}

function uniqueViolation(error, field) {
  return error?.code === "23505" && new RegExp(field, "i").test(String(error?.constraint || error?.message || ""));
}

function rememberMatricule(ids, itemId, fields) {
  const change = fields.find(([key]) => key === "matricule");
  if (!change) return;
  const key = String(change[1] || "").replace(/\s+/g, "").toLowerCase();
  for (const [known, id] of ids) {
    if (id === itemId) ids.delete(known);
  }
  if (key) ids.set(key, itemId);
}

async function releaseStubMatricule(matricule, keepId) {
  await adminQuery(
    `update public.profiles
     set matricule = null, updated_at = now()
     where id <> $1
       and lower(replace(coalesce(matricule::text, ''), ' ', '')) = lower(replace($2, ' ', ''))
       and (email is null or btrim(email) = '' or lower(email) like '%@import.humana.local')`,
    [keepId, matricule]
  );
}

async function applyPlan(plan, existing) {
  const ids = new Map();
  (existing || []).forEach((row) => {
    const key = String(row.matricule || "").replace(/\s+/g, "").toLowerCase();
    if (key && row.id) ids.set(key, row.id);
  });
  for (const item of plan.planned) {
    if (item.action === "insert") {
      const row = item.row;
      let created;
      try {
        created = await insertImportedProfile(row);
      } catch (error) {
        if (uniqueViolation(error, "matricule")) {
          const found = await adminQuery(
            `select id from public.profiles
             where lower(replace(coalesce(matricule::text, ''), ' ', '')) = lower(replace($1, ' ', ''))
             limit 1`,
            [row.matricule]
          );
          if (!found.rows[0]) throw error;
          item.id = found.rows[0].id;
          ids.set(String(item.matricule || "").toLowerCase(), item.id);
          continue;
        }
        if (!uniqueViolation(error, "email")) throw error;
        try {
          created = await insertImportedProfile(row, true);
        } catch (retryError) {
          if (!uniqueViolation(retryError, "matricule")) throw retryError;
          const found = await adminQuery(
            `select id from public.profiles
             where lower(replace(coalesce(matricule::text, ''), ' ', '')) = lower(replace($1, ' ', ''))
             limit 1`,
            [row.matricule]
          );
          if (!found.rows[0]) throw retryError;
          item.id = found.rows[0].id;
          ids.set(String(item.matricule || "").toLowerCase(), item.id);
          continue;
        }
      }
      item.id = created.rows[0].id;
      ids.set(item.matricule.toLowerCase(), item.id);
    } else if (item.action === "update" && item.id && !String(item.id).startsWith("new:")) {
      const fields = Object.entries(item.changed || {}).filter(([key]) => key !== "manager_id");
      if (fields.length) {
        const matriculeChange = fields.find(([key, value]) => key === "matricule" && value);
        if (matriculeChange) await releaseStubMatricule(matriculeChange[1], item.id);
        const sets = fields.map(([key], index) => `"${key}" = ${profileSqlExpr(key, index + 1)}`);
        try {
          await adminQuery(
            `update public.profiles set ${sets.join(", ")}, updated_at = now() where id = $${fields.length + 1}`,
            [...fields.map(([key, value]) => profileBind(key, value)), item.id]
          );
          rememberMatricule(ids, item.id, fields);
        } catch (error) {
          if (uniqueViolation(error, "email")) {
            const rest = fields.filter(([key]) => key !== "email");
            if (!rest.length) continue;
            const restSets = rest.map(([key], index) => `"${key}" = ${profileSqlExpr(key, index + 1)}`);
            await adminQuery(
              `update public.profiles set ${restSets.join(", ")}, updated_at = now() where id = $${rest.length + 1}`,
              [...rest.map(([key, value]) => profileBind(key, value)), item.id]
            );
            rememberMatricule(ids, item.id, rest);
            continue;
          }
          if (!uniqueViolation(error, "matricule")) throw error;
          const rest = fields.filter(([key]) => key !== "matricule");
          if (!rest.length) continue;
          const restSets = rest.map(([key], index) => `"${key}" = ${profileSqlExpr(key, index + 1)}`);
          await adminQuery(
            `update public.profiles set ${restSets.join(", ")}, updated_at = now() where id = $${rest.length + 1}`,
            [...rest.map(([key, value]) => profileBind(key, value)), item.id]
          );
        }
      }
    }
  }
  for (const item of plan.planned) {
    if (!item.managerMatricule) continue;
    const personId = ids.get(String(item.matricule || "").toLowerCase());
    const managerId = ids.get(item.managerMatricule.toLowerCase());
    if (!personId || !managerId || personId === managerId || String(personId).startsWith("new:")) continue;
    await adminQuery(
      `update public.profiles set manager_id = $1, updated_at = now()
       where id = $2 and manager_id is distinct from $1 and not manager_locked`,
      [managerId, personId]
    );
  }
}

async function doRun(trigger) {
  const config = sftpConfig();
  if (!config.enabled) {
    const error = new Error("La récupération automatique est arrêtée. Sur le serveur, passez SFTP_ENABLED à true.");
    error.status = 409;
    throw error;
  }
  if (!config.ready) {
    const error = new Error(`Il manque ${config.missing.join(", ")} dans la configuration du serveur.`);
    error.status = 409;
    throw error;
  }
  const client = await openSftp(config);
  let summary;
  try {
    const located = await findEmployeeFolder(client, config.dir);
    const listed = located.listed;
    const employeeFiles = coreEntriesInOrder(listed, "employees");
    const managerFiles = coreEntriesInOrder(listed, "managers");
    const absenceFiles = coreEntriesInOrder(listed, "absences");
    const chosen = [...employeeFiles, ...managerFiles, ...absenceFiles].map((entry) => `${entry.dir}/${entry.name}`);
    if ([...employeeFiles, ...managerFiles, ...absenceFiles].some((entry) => isEncryptedName(entry.name))) await unlockPgp();
    if (!chosen.length) {
      const detail = located.seenText.join(" ; ") || config.dir;
      const error = new Error(`Aucun fichier EMP, MNG ou VAL_ABS. ${detail}`.slice(0, 230));
      error.status = 404;
      throw error;
    }
    await ensureEmployeeDirectory();
    summary = {
      read: 0,
      inserted: 0,
      updated: 0,
      skipped: 0,
      left: 0,
      managerFiles: managerFiles.length,
      managerUpdated: 0,
      managerSkipped: 0,
      managerUnknown: 0,
      absenceFiles: absenceFiles.length,
      absenceRows: 0,
      absenceInserted: 0,
      absenceUpdated: 0,
      absenceSkipped: 0,
      absenceDeleted: 0,
      absenceUnknown: 0,
      absenceFailed: 0,
      absenceDropped: 0,
      files: chosen,
      ignoredFiles: located.ignored || []
    };
    for (const entry of employeeFiles) {
      const file = await readRemote(client, entry.dir, entry.name);
      const existing = await loadProfiles();
      const plan = planEmployeeSync(employeesFromGrid(gridFromFile(file.name, file.buffer)), existing);
      await applyPlan(plan, existing);
      summary.read += plan.summary.read;
      summary.inserted += plan.summary.insert;
      summary.updated += plan.summary.update;
      summary.skipped += plan.summary.skip;
      summary.left += plan.summary.left;
    }
    for (const entry of managerFiles) {
      const file = await readRemote(client, entry.dir, entry.name);
      const existing = await loadProfiles();
      const links = employeesFromGrid(gridFromFile(file.name, file.buffer));
      const hrUpdates = absenceHrIdUpdates(
        links.map((row) => ({ matricule: row.matricule, coreId: row.hr_id })),
        existing
      );
      for (const item of hrUpdates) {
        await adminQuery(
          `update public.profiles
           set hr_id = $1, updated_at = now()
           where id = $2 and (hr_id is null or btrim(hr_id) = '')`,
          [item.hr_id, item.id]
        );
      }
      const plan = planManagerLinks(links, existing);
      for (const item of plan.planned) {
        await adminQuery(
          `update public.profiles set manager_id = $1, updated_at = now()
           where id = $2 and manager_id is distinct from $1 and not manager_locked`,
          [item.managerId, item.id]
        );
      }
      summary.managerUpdated += plan.summary.update;
      summary.managerSkipped += plan.summary.skip;
      summary.managerUnknown = (summary.managerUnknown || 0) + (plan.summary.unknown || 0);
    }
    if (absenceFiles.length) await ensureEmployeeDirectory();
    for (const entry of absenceFiles) {
      let grid;
      let incoming;
      try {
        const file = await readRemote(client, entry.dir, entry.name);
        grid = gridFromFile(file.name, file.buffer);
        incoming = absencesFromGrid(grid);
      } catch (error) {
        summary.absenceFailed += 1;
        console.error("sftp absence file", entry.name, error.message);
        continue;
      }
      summary.absenceDropped += Math.max(0, countAbsenceRows(grid) - incoming.length);
      summary.absenceDeleted = summary.absenceDeleted || 0;
      const profiles = await loadProfiles();
      const hrUpdates = absenceHrIdUpdates(incoming, profiles);
      for (const item of hrUpdates) {
        await adminQuery(
          `update public.profiles
           set hr_id = $1, updated_at = now()
           where id = $2 and (hr_id is null or btrim(hr_id) = '')`,
          [item.hr_id, item.id]
        );
      }
      const existing = await adminQuery(
        `select id, user_id, core_incident_id, leave_type, start_date, end_date, days, hours, unit, status
         from public.leave_requests
         where core_incident_id is not null`
      );
      const plan = planAbsenceSync(incoming, profiles, existing.rows);
      for (const item of plan.planned) {
        try {
          if (item.action === "insert") {
            await adminQuery(
              `insert into public.leave_requests
                (id, user_id, leave_type, type, start_date, end_date, days, hours, unit, motif, status, workflow_step, core_incident_id)
               values (
                 gen_random_uuid(), $1, $2, $2,
                 NULLIF($3::text, '')::date, NULLIF($4::text, '')::date,
                 COALESCE(NULLIF($5::text, '')::numeric, 1), COALESCE(NULLIF($6::text, '')::numeric, 0),
                 $7, $2, 'Validé', 1, NULLIF($8::text, '')
               )
               on conflict (user_id, core_incident_id)
               where core_incident_id is not null and btrim(core_incident_id::text) <> ''
               do update set
                 leave_type = excluded.leave_type,
                 type = excluded.type,
                 start_date = excluded.start_date,
                 end_date = excluded.end_date,
                 days = excluded.days,
                 hours = excluded.hours,
                 unit = excluded.unit,
                 motif = excluded.motif,
                 status = 'Validé'`,
              [
                item.user_id,
                item.leave_type,
                item.start_date || null,
                item.end_date || null,
                blankNumber(item.days, 1) || 1,
                blankNumber(item.hours, 0),
                item.unit || "days",
                item.core_incident_id || null
              ]
            );
          } else if (item.action === "delete") {
            await adminQuery(
              `delete from public.leave_requests
               where id = $1 and core_incident_id is not null`,
              [item.id]
            );
          } else if (item.action === "update") {
            await adminQuery(
              `update public.leave_requests
               set leave_type = $2, type = $2,
                   start_date = NULLIF($3::text, '')::date, end_date = NULLIF($4::text, '')::date,
                   days = COALESCE(NULLIF($5::text, '')::numeric, 1), hours = COALESCE(NULLIF($6::text, '')::numeric, 0),
                   unit = $7, motif = $2, core_incident_id = NULLIF($8::text, ''), status = 'Validé'
               where id = $1`,
              [
                item.id,
                item.leave_type,
                item.start_date || null,
                item.end_date || null,
                blankNumber(item.days, 1) || 1,
                blankNumber(item.hours, 0),
                item.unit || "days",
                item.core_incident_id || null
              ]
            );
          }
        } catch (error) {
          summary.absenceFailed += 1;
          console.error("sftp absence", item.core_incident_id || item.id, error.message);
        }
      }
      summary.absenceRows += plan.summary.read;
      summary.absenceInserted += plan.summary.insert;
      summary.absenceUpdated += plan.summary.update;
      summary.absenceSkipped += plan.summary.skip;
      summary.absenceDeleted = (summary.absenceDeleted || 0) + (plan.summary.delete || 0);
      summary.absenceUnknown += plan.summary.unknown;
    }
  } finally {
    await client.end().catch(() => {});
  }
  state = {
    at: new Date().toISOString(),
    trigger,
    ok: true,
    message: `Employés : ${summary.read} lignes, ${summary.updated} mises à jour, ${summary.inserted} ajoutées, ${summary.skipped} ignorées, ${summary.left} départs conservés (prévu ou déjà parti). Managers : ${summary.managerUpdated} liens, ${summary.managerSkipped} déjà à jour. Absences : ${summary.absenceInserted} ajoutées au calendrier, ${summary.absenceUpdated} mises à jour, ${summary.absenceDeleted || 0} retirées, ${summary.absenceSkipped} inchangées, ${summary.absenceUnknown} sans personne connue${summary.absenceDropped ? `, ${summary.absenceDropped} lignes illisibles` : ""}${summary.absenceFailed ? `, ${summary.absenceFailed} en erreur` : ""}.`,
    summary,
    file: summary.files.join(", ")
  };
  logJson("info", "sftp.employees", { trigger, ...summary, files: summary.files });
  return { ...state };
}

export function runEmployeeSync(trigger = "manual") {
  if (running) return running;
  running = doRun(trigger)
    .catch((error) => {
      state = {
        at: new Date().toISOString(),
        trigger,
        ok: false,
        message: safeMessage(error),
        summary: null,
        file: ""
      };
      logJson("error", "sftp.employees", { trigger, message: state.message });
      throw Object.assign(new Error(state.message), { status: error.status || 502 });
    })
    .finally(() => {
      running = null;
    });
  return running;
}

export function startEmployeeSchedule() {
  if (timer) return;
  timer = setInterval(() => {
    const config = sftpConfig();
    if (!config.ready) return;
    const slot = scheduleSlot(new Date(), config);
    if (!slot || slot === lastSlot) return;
    lastSlot = slot;
    runEmployeeSync("schedule").catch(() => {});
  }, 60 * 1000);
  if (typeof timer.unref === "function") timer.unref();
}
