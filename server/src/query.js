import { AsyncLocalStorage } from "node:async_hooks";
import { adminQuery, logSensitiveAccess, logSensitiveAccessMany, rlsDenied, withUser } from "./db.js";
import { resolveSelectLimit } from "./query-limit.js";
import { assertAttestationInsert } from "./attestation.js";
import { assertSalaryAdvanceInsert } from "./salary-advance.js";
import { edsClockMonth, edsCycleIsClosed, edsPayrollChangesClosedMonths } from "./eds-period.js";
import { ensureEmployeeDirectory } from "./migrate.js";
import { assertTextLimits } from "./text-limits.js";
import {
  TABLE_READ_MODULES,
  TEAM_PLANNING_MODULES,
  TEAM_PUNCH_MODULES,
  actorCanRead,
  actorCanReadAny,
  actorCanWriteStored
} from "./module-access.js";
import { notifyWriteMovements } from "./notify.js";
import { redactProfileForReader } from "./profile-redact.js";
import { auditPageLabel } from "./obs.js";

const tx = new AsyncLocalStorage();
const auditWrite = new AsyncLocalStorage();

const SETTING_AUDIT = {
  nav_visibility: { tab: "Administration", kind: "Visibilité des onglets", detail: "Visibilité des onglets mise à jour" },
  studio_creators: { tab: "Studio créateur", kind: "Accès Studio créateur", detail: "Comptes Studio créateur mis à jour" },
  ibi_operators: { tab: "Administration", kind: "Accès Canva", detail: "Accès Canva mis à jour" },
  eds_payroll: { tab: "Rapports EDS", kind: "Import de paie", detail: "Import des éléments de paie" },
  company_timezone: { tab: "Administration", kind: "Fuseau horaire", detail: "Fuseau horaire mis à jour", target: "Fuseau horaire" },
  gta_shifts: { tab: "Administration", kind: "Horaires", detail: "Horaires mis à jour", target: "Horaires" },
  plateau_plan: { tab: "Plateau", kind: "Plan plateau", detail: "Plan plateau mis à jour", target: "Plan plateau" },
  rnd_bu_calendar: { tab: "Planning", kind: "Calendrier R&D", detail: "Calendrier R&D mis à jour", target: "Calendrier R&D" }
};

function clipAuditTab(value) {
  return String(value || "").replace(/[\r\n\t]+/g, " ").trim().slice(0, 60);
}

function requestAuditTab() {
  return clipAuditTab(auditWrite.getStore()?.tab);
}

function withAuditTab(meta, fallback = "") {
  const tab = requestAuditTab() || clipAuditTab(fallback);
  return tab ? { ...(meta || {}), tab } : { ...(meta || {}) };
}

function dbQuery(text, values) {
  const client = tx.getStore();
  if (!client) throw new Error("Requête hors transaction utilisateur.");
  return client.query(text, values);
}

const COLUMN_SQL = Object.freeze({
  id: '"id"',
  email: '"email"',
  full_name: '"full_name"',
  role: '"role"',
  job_title: '"job_title"',
  department: '"department"',
  division_name: '"division_name"',
  subdivision_name: '"subdivision_name"',
  job_family: '"job_family"',
  job_profile: '"job_profile"',
  manager_id: '"manager_id"',
  matricule: '"matricule"',
  hr_id: '"hr_id"',
  shift_code: '"shift_code"',
  vacation_codes: '"vacation_codes"',
  hired_at: '"hired_at"',
  left_at: '"left_at"',
  employment_status: '"employment_status"',
  left_reason: '"left_reason"',
  leave_grade: '"leave_grade"',
  holiday_calendar: '"holiday_calendar"',
  telework_days: '"telework_days"',
  tabs_unlocked: '"tabs_unlocked"',
  module_access: '"module_access"',
  avatar_url: '"avatar_url"',
  phone: '"phone"',
  birth_date: '"birth_date"',
  birth_country: '"birth_country"',
  birth_region: '"birth_region"',
  birth_town_id: '"birth_town_id"',
  birth_place: '"birth_place"',
  nationality: '"nationality"',
  marital_status: '"marital_status"',
  gender: '"gender"',
  identification_no: '"identification_no"',
  identification_expires_at: '"identification_expires_at"',
  document_type: '"document_type"',
  cin_number: '"cin_number"',
  address: '"address"',
  city: '"city"',
  address_country: '"address_country"',
  personal_email: '"personal_email"',
  contract_type: '"contract_type"',
  seniority_date: '"seniority_date"',
  job_category: '"job_category"',
  fixed_gross_salary: '"fixed_gross_salary"',
  variable_gross_salary: '"variable_gross_salary"',
  cnss_number: '"cnss_number"',
  mutuelle_number: '"mutuelle_number"',
  record_modified_at: '"record_modified_at"',
  treatment_name: '"treatment_name"',
  org_unit_name: '"org_unit_name"',
  employee_age: '"employee_age"',
  cin_expires_at: '"cin_expires_at"',
  product_line: '"product_line"',
  salary: '"salary"',
  remuneration_base: '"remuneration_base"',
  remuneration_base_name: '"remuneration_base_name"',
  created_at: '"created_at"',
  updated_at: '"updated_at"',
  updated_by: '"updated_by"',
  presence_mode: '"presence_mode"',
  destination: '"destination"',
  previous_mode: '"previous_mode"',
  next_mode: '"next_mode"',
  previous_destination: '"previous_destination"',
  next_destination: '"next_destination"',
  changed_by: '"changed_by"',
  changed_at: '"changed_at"',
  user_id: '"user_id"',
  punched_at: '"punched_at"',
  punch_type: '"punch_type"',
  punch_date: '"punch_date"',
  requested_time: '"requested_time"',
  lat: '"lat"',
  lng: '"lng"',
  latitude: '"latitude"',
  longitude: '"longitude"',
  accuracy: '"accuracy"',
  note: '"note"',
  source: '"source"',
  location: '"location"',
  leave_type: '"leave_type"',
  type: '"type"',
  start_date: '"start_date"',
  end_date: '"end_date"',
  start: '"start"',
  end: '"end"',
  days: '"days"',
  hours: '"hours"',
  unit: '"unit"',
  half_day: '"half_day"',
  motif: '"motif"',
  attachment_name: '"attachment_name"',
  workflow_step: '"workflow_step"',
  comment: '"comment"',
  status: '"status"',
  reason: '"reason"',
  work_date: '"work_date"',
  category: '"category"',
  amount: '"amount"',
  requested_amount: '"requested_amount"',
  requested_date: '"requested_date"',
  advance_kind: '"advance_kind"',
  review_comment: '"review_comment"',
  reviewed_by: '"reviewed_by"',
  reviewed_at: '"reviewed_at"',
  key: '"key"',
  value: '"value"',
  title: '"title"',
  description: '"description"',
  event_type: '"event_type"',
  starts_at: '"starts_at"',
  ends_at: '"ends_at"',
  all_day: '"all_day"',
  visibility: '"visibility"',
  poster_url: '"poster_url"',
  poster_path: '"poster_path"',
  created_by: '"created_by"',
  recipient_id: '"recipient_id"',
  body: '"body"',
  message: '"message"',
  kind: '"kind"',
  payload: '"payload"',
  read_at: '"read_at"',
  subject_user_id: '"subject_user_id"',
  endpoint: '"endpoint"',
  p256dh: '"p256dh"',
  auth: '"auth"',
  user_agent: '"user_agent"',
  last_seen_at: '"last_seen_at"',
  published_at: '"published_at"',
  storage_path: '"storage_path"',
  file_url: '"file_url"',
  period: '"period"',
  month: '"month"',
  year: '"year"',
  work_location: '"work_location"',
  work_status: '"work_status"',
  connection_method: '"connection_method"',
  operating_system: '"operating_system"',
  browser_application: '"browser_application"',
  ip_address: '"ip_address"',
  network_type: '"network_type"',
  leave_balance_cp: '"leave_balance_cp"',
  leave_balance_rtt: '"leave_balance_rtt"',
  leave_balance_recup: '"leave_balance_recup"',
  document_type: '"document_type"',
  punch_kind: '"punch_kind"',
  reviewed_by: '"reviewed_by"',
  reviewed_at: '"reviewed_at"',
  disconnect_reason: '"disconnect_reason"',
  period_year: '"period_year"',
  period_month: '"period_month"',
  period_label: '"period_label"',
  created_by: '"created_by"',
  slot: '"slot"',
  structure: '"structure"',
  delay_min: '"delay_min"',
  delay_kind: '"delay_kind"'
});

const DIRECTORY_COLUMNS = [
  "id", "email", "full_name", "job_title", "department", "division_name", "subdivision_name",
  "job_family", "job_profile", "role", "manager_id",
  "matricule", "shift_code", "vacation_codes", "hired_at", "leave_grade", "holiday_calendar", "telework_days",
  "tabs_unlocked", "left_at", "employment_status", "left_reason"
];

const ADMIN_WRITE_TABLES = new Set([
  "pending_invites",
  "app_settings",
  "payslips",
  "hr_documents",
  "company_events"
]);

const PERSONAL_TABLES = new Set([
  "time_punches",
  "leave_requests",
  "punch_corrections",
  "overtime_requests",
  "activity_entries",
  "salary_advance_requests",
  "attestation_requests",
  "push_subscriptions",
  "hr_alerts",
  "planning_entries",
  "delay_reviews"
]);

const REQUEST_TABLES = new Set([
  "leave_requests",
  "attestation_requests",
  "salary_advance_requests",
  "punch_corrections",
  "overtime_requests",
  "activity_entries"
]);

const HR_REQUEST_TABLES = new Set([
  "attestation_requests",
  "salary_advance_requests"
]);

const STATUS_FIELDS = new Set(["status", "workflow_step"]);

const EMPLOYEE_PROFILE_FIELDS = new Set(["id", "email", "full_name", "avatar_url", "phone"]);
const PUBLIC_APP_SETTING_KEYS = ["nav_visibility", "company_timezone", "gta_shifts", "plateau_plan", "rnd_bu_calendar"];
// ibi_operators stays off this list: only an admin reads the addresses. Others get a yes/no from ibi_access.
const EDS_PAYROLL_SETTING_KEY = "eds_payroll";

function payrollEmails() {
  return String(process.env.PAYROLL_EMAILS || "")
    .split(/[,;\s]+/)
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

function canManageEdsPayroll(user) {
  if (isHr(user)) return true;
  const email = String(user?.email || "").trim().toLowerCase();
  return Boolean(email && payrollEmails().includes(email));
}

/*
 * Phase 2 option A : API (ce fichier) + RLS Postgres (auth.uid() via withUser).
 * L'API pose request.jwt.claim.* dans la transaction ; humana_app n'est pas superuser.
 *
 * Table                    | select                         | insert/upsert                 | update                              | delete
 * -------------------------|--------------------------------|-------------------------------|-------------------------------------|--------------------------------
 * leave_requests           | soi / équipe / admin           | soi, statut forcé "A valider" | salarié : hors statut, si "A valider"| salarié : si "A valider"
 * attestation_requests     | soi / équipe / admin / RH      | soi, statut "A valider"       | RH/admin (pas soi, pas manager)     | soi si pending / RH / admin
 * salary_advance_requests  |                                | RH/admin : équipe             |                                     |
 * punch_corrections        |                                |                               |                                     |
 * overtime_requests        |                                |                               |                                     |
 * activity_entries         |                                |                               |                                     |
 * time_punches             | soi / équipe / admin           | salarié : punched_at = now()  | manager d'équipe (pas soi)          | admin
 * profiles                 | salarié : soi ; manager :      | upsert soi / admin            | soi : champs personnels             | admin
 *                          |   équipe ; admin : tout        |                               | admin : tout                       |
 * profiles_directory       | soi, N+1, N+2 et équipe        | —                             | —                                   | —
 * payslips                 | soi / admin                    | admin                         | admin                               | admin
 * hr_documents             | visibilité all/managers/admins | RH / administration           | RH / administration                 | RH / administration
 * pending_invites          | admin                          | admin                         | admin                               | admin
 * app_settings             | nav/GTA : authentifié          | admin / créateur              | admin / créateur                    | admin / créateur
 *                          | studio_creators : admin        |                               |                                     |
 * company_events           | visibilité all/managers/admins | admin                         | admin                               | admin
 * hr_alerts                | destinataire / admin           | soi / admin / RPC             | destinataire (lu) / admin           | destinataire / admin
 * push_subscriptions       | soi / admin                    | soi                           | soi                                 | soi
 * planning_entries         | soi / équipe / admin           | RPC import (manager/admin)    | RPC import                          | RPC import
 * delay_reviews            | soi / équipe / admin           | manager d'équipe (pas soi)    | manager d'équipe (pas soi)          | admin
 */

function denied(message, status = 403) {
  const error = new Error(message);
  error.status = status;
  return error;
}

const EDS_MONTH_CLOSED = "Cette période EDS est close. La modification s'arrête à minuit le dernier jour du mois.";

async function companyOffsetMinutes() {
  const { rows } = await dbQuery(
    "select value from public.app_settings where key = 'company_timezone' limit 1"
  );
  const raw = rows[0]?.value;
  const label = typeof raw === "string" ? raw : raw?.id || raw?.timezone || "";
  return label === "GMT" ? 0 : 60;
}

function filtersTargetEdsPayroll(filters) {
  return (Array.isArray(filters) ? filters : []).some((filter) => {
    if (filter?.column !== "key") return false;
    if (filter.value === EDS_PAYROLL_SETTING_KEY) return true;
    return Array.isArray(filter.value) && filter.value.includes(EDS_PAYROLL_SETTING_KEY);
  });
}

async function assertEdsMonthsOpen(op, payload, filters) {
  const writing = payloadRows(payload).filter((row) => row?.key === EDS_PAYROLL_SETTING_KEY);
  const deleting = op === "delete" && filtersTargetEdsPayroll(filters);
  const updating = op === "update" && filtersTargetEdsPayroll(filters)
    && payload && Object.prototype.hasOwnProperty.call(payload, "value");
  if (!writing.length && !deleting && !updating) return;
  const { rows } = await dbQuery(
    "select value from public.app_settings where key = 'eds_payroll' limit 1"
  );
  const previous = rows[0]?.value && typeof rows[0].value === "object" ? rows[0].value : {};
  const month = edsClockMonth(new Date(), await companyOffsetMinutes());
  if (deleting) {
    if (Object.keys(previous).some((key) => edsCycleIsClosed(key, month))) throw denied(EDS_MONTH_CLOSED);
    return;
  }
  const candidates = writing.length ? writing : [{ value: payload.value }];
  for (const row of candidates) {
    if (edsPayrollChangesClosedMonths(previous, row.value, month)) throw denied(EDS_MONTH_CLOSED);
  }
}

async function execWrite(text, values) {
  return dbQuery(text, values);
}

function resolveLogicalTable(requested) {
  let table = "";
  let fromSql = "";
  if (requested === "time_punches") { table = "time_punches"; fromSql = '"time_punches"'; }
  else if (requested === "leave_requests") { table = "leave_requests"; fromSql = '"leave_requests"'; }
  else if (requested === "punch_corrections") { table = "punch_corrections"; fromSql = '"punch_corrections"'; }
  else if (requested === "profiles") { table = "profiles"; fromSql = '"profiles"'; }
  else if (requested === "profiles_directory") { table = "profiles_directory"; fromSql = '"profiles_directory"'; }
  else if (requested === "pending_invites") { table = "pending_invites"; fromSql = '"pending_invites"'; }
  else if (requested === "push_subscriptions") { table = "push_subscriptions"; fromSql = '"push_subscriptions"'; }
  else if (requested === "company_events") { table = "company_events"; fromSql = '"company_events"'; }
  else if (requested === "hr_alerts") { table = "hr_alerts"; fromSql = '"hr_alerts"'; }
  else if (requested === "overtime_requests") { table = "overtime_requests"; fromSql = '"overtime_requests"'; }
  else if (requested === "activity_entries") { table = "activity_entries"; fromSql = '"activity_entries"'; }
  else if (requested === "salary_advance_requests") { table = "salary_advance_requests"; fromSql = '"salary_advance_requests"'; }
  else if (requested === "attestation_requests") { table = "attestation_requests"; fromSql = '"attestation_requests"'; }
  else if (requested === "hr_documents") { table = "hr_documents"; fromSql = '"hr_documents"'; }
  else if (requested === "payslips") { table = "payslips"; fromSql = '"payslips"'; }
  else if (requested === "app_settings") { table = "app_settings"; fromSql = '"app_settings"'; }
  else if (requested === "planning_entries") { table = "planning_entries"; fromSql = '"planning_entries"'; }
  else if (requested === "delay_reviews") { table = "delay_reviews"; fromSql = '"delay_reviews"'; }
  else if (requested === "director_presence") { table = "director_presence"; fromSql = '"director_presence"'; }
  else if (requested === "director_presence_log") { table = "director_presence_log"; fromSql = '"director_presence_log"'; }
  else if (requested === "director_directory") { table = "director_directory"; fromSql = '"director_directory"'; }
  if (!table || !fromSql) throw denied(`Table non autorisée: ${requested}`, 400);
  return { table, fromSql };
}

function colSql(name) {
  for (const key of Object.keys(COLUMN_SQL)) {
    if (key === name) return COLUMN_SQL[key];
  }
  throw denied(`Colonne non autorisée: ${name}`, 400);
}

function requestedColumnSet(raw) {
  const wanted = new Set();
  for (const item of String(raw || "").split(",")) {
    const key = item.trim();
    if (key) wanted.add(key);
  }
  return wanted;
}

function sqlFromAllowlist(wanted) {
  const sql = [];
  for (const key of Object.keys(COLUMN_SQL)) {
    if (wanted.has(key)) sql.push(COLUMN_SQL[key]);
  }
  return sql;
}

function upsertConflictClause(rawConflict, keys) {
  const wanted = requestedColumnSet(rawConflict || "id");
  const conflict = sqlFromAllowlist(wanted);
  if (!conflict.length) throw denied("Conflit upsert invalide.", 400);
  const updates = [];
  for (const key of keys) {
    if (wanted.has(key)) continue;
    updates.push(`${COLUMN_SQL[key]} = excluded.${COLUMN_SQL[key]}`);
  }
  const fallback = `${COLUMN_SQL[keys[0]]} = excluded.${COLUMN_SQL[keys[0]]}`;
  return ` on conflict (${conflict.join(",")}) do update set ${updates.join(",") || fallback}`;
}

function columnsFromList(raw) {
  if (!raw || raw === "*") return "*";
  const wanted = String(raw).split(",").map((item) => item.trim());
  const cols = Object.keys(COLUMN_SQL).filter((key) => wanted.includes(key)).map((key) => COLUMN_SQL[key]);
  return cols.length ? cols.join(", ") : "*";
}

function parseSelect(select) {
  const raw = String(select || "*").trim() || "*";
  const embedMatch = raw.match(/^(.*?)(?:,\s*)?([a-zA-Z_]+)\(([^)]+)\)\s*$/);
  if (!embedMatch) {
    return { columns: raw, embed: null };
  }
  const base = embedMatch[1].replace(/,\s*$/, "").trim() || "*";
  return {
    columns: base,
    embed: {
      table: embedMatch[2],
      columns: embedMatch[3].split(",").map((item) => item.trim()).filter(Boolean)
    }
  };
}

function isAdmin(user) {
  return user?.role === "admin" || user?.role === "admin_auto" || user?.role === "creator";
}

function isHr(user) {
  return isAdmin(user) || user?.role === "rh" || user?.role === "assistant_rh";
}

function isManager(user) {
  return isHr(user) || user?.role === "manager" || user?.role === "traffic";
}

async function reportIds(userId) {
  const { rows } = await dbQuery("select id from public.profiles where manager_id = $1", [userId]);
  return rows.map((row) => row.id);
}

async function descendantIds(userId) {
  const found = [];
  const seen = new Set(userId ? [userId] : []);
  const queue = userId ? [userId] : [];
  while (queue.length) {
    const current = queue.shift();
    const children = await reportIds(current);
    children.forEach((id) => {
      if (!id || seen.has(id)) return;
      seen.add(id);
      found.push(id);
      queue.push(id);
    });
  }
  return found;
}

function ownerColumn(table) {
  return table === "hr_alerts" ? "recipient_id" : "user_id";
}

function isPendingStatus(status) {
  return String(status || "").toLowerCase().startsWith("a valider");
}

async function canApproveTarget(user, targetUserId) {
  if (isAdmin(user)) return true;
  if (!targetUserId || targetUserId === user.sub) return false;
  if (isHr(user)) return true;
  if (!isManager(user)) return false;
  const reports = await reportIds(user.sub);
  return reports.includes(targetUserId);
}

function profileIsResourceManager(row) {
  const text = `${row?.job_title || ""} ${row?.job_profile || ""} ${row?.job_family || ""}`
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  return /(resource|ressource)/.test(text) && /(manager|responsable)/.test(text);
}

async function callerProfile(user) {
  if (user?.callerProfile) return user.callerProfile;
  let row = { role: user?.role || "" };
  try {
    const { rows } = await dbQuery(
      "select role, job_title, job_profile, job_family from public.profiles where id = $1",
      [user.sub]
    );
    row = rows[0] || row;
  } catch (error) {
    if (!/job_profile|job_family/i.test(String(error?.message || ""))) throw error;
    const { rows } = await dbQuery(
      "select role, job_title from public.profiles where id = $1",
      [user.sub]
    );
    row = rows[0] || row;
  }
  if (user) user.callerProfile = row;
  return row;
}

async function isVacationLead(user) {
  if (user?.role === "traffic") return true;
  const row = await callerProfile(user);
  return row?.role === "traffic" || profileIsResourceManager(row);
}

const VACATION_PUNCH_TABLES = new Set(["time_punches", "punch_corrections", "delay_reviews"]);

async function isReadOnlyPunchReviewer(user) {
  if (user?.role !== "manager") return false;
  return !(await isVacationLead(user));
}

function isJustifiedLeaveType(type) {
  const text = String(type || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  return text.includes("justifi") || text.includes("maladie");
}

async function canTouchJustifiedLeave(user, row) {
  if (!row?.user_id || !isJustifiedLeaveType(row.leave_type || row.type)) return false;
  if (row.user_id === user.sub && !isAdmin(user)) return false;
  if (isHr(user) || await isVacationLead(user)) return true;
  if (!isManager(user)) return false;
  const reports = await reportIds(user.sub);
  return reports.includes(row.user_id);
}

async function canReviewTeamTarget(user, actor, targetUserId) {
  if (await canApproveTarget(user, targetUserId)) return true;
  if (!targetUserId || targetUserId === user.sub) return false;
  if (await isVacationLead(user)) return true;
  if (!actor?.module_access || !actorCanWrite(actor, "team-punches")) return false;
  const reports = await reportIds(user.sub);
  return reports.includes(targetUserId);
}

function presenceAudience(role) {
  const value = String(role || "employee").toLowerCase();
  if (["admin", "admin_auto", "creator", "rh", "assistant_rh"].includes(value)) return "admin";
  if (value === "manager" || value === "traffic") return "manager";
  return "employee";
}

function hasDirectionJobTitle(jobTitle) {
  const title = String(jobTitle || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  return title.includes("directeur") || title.includes("directrice") || title.includes("director");
}

async function callerHasDirectionJob(user) {
  if (!user?.sub) return false;
  const { rows } = await dbQuery(
    "select job_title from public.profiles where id = $1 limit 1",
    [user.sub]
  );
  return hasDirectionJobTitle(rows[0]?.job_title);
}

async function callerPresenceAccess(user) {
  if (!user?.sub) return { read: false, write: false };
  const actor = await loadActorAccess(user);
  const role = actor?.role || user.role;
  const stored = actor?.module_access;
  const privileged = isAdmin(user) || role === "admin" || role === "admin_auto" || role === "creator";
  const directionJob = privileged ? false : await callerHasDirectionJob(user);
  if (stored && Object.prototype.hasOwnProperty.call(stored, "presence")) {
    const item = stored.presence || {};
    const visible = Object.prototype.hasOwnProperty.call(item, "visible")
      ? Boolean(item.visible)
      : Boolean(item.read) || Boolean(item.write);
    const write = visible && Boolean(item.write);
    return { read: visible && (write || Boolean(item.read)), write };
  }
  if (stored) return privileged || directionJob ? { read: true, write: true } : { read: false, write: false };
  let audience = presenceAudience(role);
  if (audience === "employee" && (await reportIds(user.sub)).length) audience = "manager";
  const { rows } = await dbQuery(
    "select value from public.app_settings where key = 'nav_visibility' limit 1",
    []
  );
  const nav = rows[0]?.value?.presence;
  const roleKey = role === "rh" ? "assistant_rh" : role;
  const has = (key) => nav && Object.prototype.hasOwnProperty.call(nav, key);
  const read = has(roleKey) && roleKey !== "employee"
    ? nav[roleKey] !== false
    : has(audience)
      ? nav[audience] !== false
      : audience === "admin";
  return { read: Boolean(read) || directionJob, write: (Boolean(read) && privileged) || directionJob };
}

function isDirectorProfile(profile) {
  const grade = String(profile?.leave_grade || "").toLowerCase();
  const title = String(profile?.job_title || "").toLowerCase();
  return grade === "codir"
    || title.includes("directeur")
    || title.includes("directrice")
    || title.includes("codir");
}

async function canApproveHrTarget(user, targetUserId) {
  if (!targetUserId || targetUserId === user.sub) return false;
  if (isHr(user)) return true;
  const { rows } = await dbQuery(
    "select role, leave_grade, job_title from public.profiles where id = $1 limit 1",
    [user.sub]
  );
  const me = rows[0];
  if (!me) return false;
  if (isHr({ role: me.role })) return true;
  return isDirectorProfile(me);
}

async function teamScopeIds(user) {
  return [user.sub, ...(await descendantIds(user.sub))];
}

async function hierarchyScopeIds(user) {
  const ids = new Set(await teamScopeIds(user));
  const { rows } = await adminQuery(
    `with recursive chain(id, manager_id, depth) as (
       select id, manager_id, 0 from public.profiles where id = $1
       union all
       select p.id, p.manager_id, chain.depth + 1
       from public.profiles p
       join chain on p.id = chain.manager_id
       where chain.depth < 2
     )
     select id from chain`,
    [user.sub]
  );
  rows.forEach((row) => ids.add(row.id));
  return [...ids];
}

async function applyReadScope(table, user, filters) {
  if (table === "director_presence" || table === "director_presence_log" || table === "director_directory") {
    if (!(await callerPresenceAccess(user)).read) throw denied("Droit de lecture manquant sur Présence direction.");
    return filters;
  }
  filters = await applyModuleReadScope(table, user, filters);
  const admin = isAdmin(user);
  const hr = isHr(user);
  if (table === "app_settings") {
    if (admin) {
      const actor = await loadActorAccess(user);
      if (!actor.module_access || actorCanRead(actor, "admin")) return filters;
      const keys = [...PUBLIC_APP_SETTING_KEYS];
      if (actorCanRead(actor, "reports")) keys.push(EDS_PAYROLL_SETTING_KEY);
      return [...filters, { op: "in", column: "key", value: keys }];
    }
    if (canManageEdsPayroll(user)) {
      const actor = await loadActorAccess(user);
      if (!actor.module_access || actorCanRead(actor, "reports")) {
        return [...filters, { op: "in", column: "key", value: [...PUBLIC_APP_SETTING_KEYS, EDS_PAYROLL_SETTING_KEY] }];
      }
    }
    return [...filters, { op: "in", column: "key", value: PUBLIC_APP_SETTING_KEYS }];
  }
  if (table === "company_events" || table === "hr_documents") {
    if (hr) return filters;
    const managerish = isManager(user) || (await descendantIds(user.sub)).length > 0;
    if (managerish) {
      return [...filters, { op: "in", column: "visibility", value: ["all", "managers"] }];
    }
    return [...filters, { op: "eq", column: "visibility", value: "all" }];
  }
  if (table === "pending_invites") {
    if (!admin) throw denied("Accès refusé.");
    return filters;
  }
  if (table === "profiles_directory") {
    if (hr || await isVacationLead(user)) return filters;
    return [...filters, { op: "in", column: "id", value: await hierarchyScopeIds(user) }];
  }
  if (table === "profiles") {
    if (hr || await isVacationLead(user)) return filters;
    if (isManager(user)) {
      return [...filters, { op: "in", column: "id", value: await teamScopeIds(user) }];
    }
    return [...filters, { op: "eq", column: "id", value: user.sub }];
  }
  if (table === "payslips" && !hr) {
    return [...filters, { op: "eq", column: "user_id", value: user.sub }];
  }
  const userCol = ownerColumn(table);
  if (hr) return filters;
  if (PERSONAL_TABLES.has(table) && await isVacationLead(user)
      && ["time_punches", "punch_corrections", "delay_reviews", "planning_entries", "leave_requests"].includes(table)) {
    return filters;
  }
  if (PERSONAL_TABLES.has(table) && isManager(user)) {
    return [...filters, { op: "in", column: userCol, value: await teamScopeIds(user) }];
  }
  if (PERSONAL_TABLES.has(table)) {
    return [...filters, { op: "eq", column: userCol, value: user.sub }];
  }
  return filters;
}

function payloadRows(payload) {
  if (payload == null) return [];
  return Array.isArray(payload) ? payload : [payload];
}

function payloadHasStatus(payload) {
  return payloadRows(payload).some((row) =>
    row && [...STATUS_FIELDS].some((field) => Object.prototype.hasOwnProperty.call(row, field))
  );
}

async function loadScopedRows(fromSql, filters) {
  const { sql, params } = whereClause(filters);
  if (!sql) return [];
  const { rows } = await dbQuery(`select * from public.${fromSql}${sql}`, params);
  return rows;
}

const METHOD_LABELS = new Set(["Web", "Web mobile"]);

function redactPunchTelemetry(row) {
  row.ip_address = null;
  row.operating_system = null;
  row.browser_application = null;
  row.network_type = null;
  if (row.connection_method && !METHOD_LABELS.has(row.connection_method)) {
    row.connection_method = "Web";
  }
}

function punchDateFromAt(punchedAt) {
  const instant = punchedAt ? new Date(punchedAt) : new Date();
  const valid = Number.isNaN(instant.getTime()) ? new Date() : instant;
  return valid.toLocaleDateString("en-CA", { timeZone: "Europe/Paris" });
}

function conflictColumns(onConflict) {
  return String(onConflict || "id")
    .split(",")
    .map((item) => item.trim())
    .filter((key) => COLUMN_SQL[key]);
}

function conflictFilters(row, conflictCols) {
  const filters = [];
  for (const col of conflictCols) {
    if (row?.[col] == null || row[col] === "") return [];
    filters.push({ op: "eq", column: col, value: row[col] });
  }
  return filters;
}

async function loadConflictRows(fromSql, row, conflictCols) {
  const filters = conflictFilters(row, conflictCols);
  if (!filters.length) return [];
  return loadScopedRows(fromSql, filters);
}

async function conflictRowExists(fromSql, row, conflictCols) {
  const filters = conflictFilters(row, conflictCols);
  if (!filters.length) return false;
  const { sql, params } = whereClause(filters);
  const { rows } = await adminQuery(`select 1 from public.${fromSql}${sql} limit 1`, params);
  return rows.length > 0;
}

async function prepareWriteRows(table, user, rows) {
  const attestationBatchUsed = Object.create(null);
  const actor = REQUEST_TABLES.has(table) ? await loadActorAccess(user) : null;
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    if (table === "director_presence") {
      row.user_id = user.sub;
      row.updated_by = user.sub;
    }
    if (table === "push_subscriptions") {
      row.user_agent = "web";
    }
    if (table === "time_punches") {
      redactPunchTelemetry(row);
      const owner = row.user_id || user.sub;
      const vacationRectify = owner !== user.sub && await isVacationLead(user);
      if (!vacationRectify && !(await canApproveTarget(user, owner))) {
        if (row.user_id && row.user_id !== user.sub) {
          throw denied("Impossible de pointer pour un autre collaborateur.");
        }
        row.user_id = user.sub;
        row.punched_at = new Date().toISOString();
      }
      row.punch_date = punchDateFromAt(row.punched_at);
    }
    if (REQUEST_TABLES.has(table)) {
      const owner = row.user_id || user.sub;
      const privileged = HR_REQUEST_TABLES.has(table)
        ? await canApproveHrTarget(user, owner)
        : await canApproveTarget(user, owner)
          || (table === "punch_corrections" && owner !== user.sub && await isVacationLead(user));
      if (table === "salary_advance_requests") {
        const kind = String(row.advance_kind || "").trim().toLowerCase();
        if (kind !== "normale" && kind !== "exceptionnelle") {
          throw denied("Choisissez le type d'avance : normale ou exceptionnelle.", 400);
        }
        row.advance_kind = kind;
        await assertSalaryAdvanceInsert(owner, row.amount, kind);
        row.requested_amount = row.amount;
        delete row.review_comment;
        delete row.reviewed_by;
        delete row.reviewed_at;
      }
      if (table === "attestation_requests") {
        const type = String(row.document_type || "").trim();
        const batchKey = `${owner}\0${type}`;
        await assertAttestationInsert(owner, type, attestationBatchUsed[batchKey] || 0);
        attestationBatchUsed[batchKey] = (attestationBatchUsed[batchKey] || 0) + 1;
      }
      const ownAuto = actor?.role === "admin_auto" && owner === user.sub;
      if (ownAuto) {
        row.status = table === "punch_corrections" || table === "overtime_requests" ? "Approuve" : "Validé";
        if (Object.prototype.hasOwnProperty.call(row, "workflow_step")) row.workflow_step = 99;
      }
      if (privileged || ownAuto) continue;
      if (row.user_id && row.user_id !== user.sub) {
        throw denied("Impossible de créer une demande pour un autre collaborateur.");
      }
      row.user_id = user.sub;
      if (!isPendingStatus(row.status)) row.status = "A valider";
      if (Object.prototype.hasOwnProperty.call(row, "workflow_step")) row.workflow_step = 1;
    }
  }
}

async function loadActorAccess(user) {
  if (user?.role === "creator") return { role: "creator", bypass: true, module_access: null, tabs_unlocked: true };
  try {
    const { rows } = await dbQuery(
      "select role, module_access, tabs_unlocked from public.profiles where id = $1",
      [user.sub]
    );
    const row = rows[0] || {};
    const stored = row.module_access;
    return {
      role: row.role || user.role,
      module_access: stored && typeof stored === "object" && !Array.isArray(stored) ? stored : null,
      tabs_unlocked: row.tabs_unlocked
    };
  } catch (error) {
    if (!/module_access|tabs_unlocked/i.test(String(error?.message || ""))) throw error;
    return { role: user.role, module_access: null, tabs_unlocked: true };
  }
}

function filtersTargetSelf(filters, user, column) {
  const list = Array.isArray(filters) ? filters : [];
  const hits = list.filter((filter) => filter?.column === column);
  if (!hits.length) return false;
  return hits.every((filter) => filter.op === "eq" && String(filter.value || "") === String(user.sub || ""));
}

async function applyModuleReadScope(table, user, filters) {
  const actor = await loadActorAccess(user);
  if (table === "time_punches") {
    if (filtersTargetSelf(filters, user, "user_id") || actorCanReadAny(actor, TEAM_PUNCH_MODULES)) return filters;
    return [...filters, { op: "eq", column: "user_id", value: user.sub }];
  }
  if (table === "planning_entries") {
    if (filtersTargetSelf(filters, user, "user_id") || actorCanReadAny(actor, TEAM_PLANNING_MODULES)) return filters;
    return [...filters, { op: "eq", column: "user_id", value: user.sub }];
  }
  if (table === "punch_corrections" || table === "overtime_requests" || table === "activity_entries") {
    if (actorCanRead(actor, "team-punches")) return filters;
    return [...filters, { op: "eq", column: "user_id", value: user.sub }];
  }
  const modules = TABLE_READ_MODULES[table];
  if (modules && !actorCanReadAny(actor, modules)) {
    throw denied("Droit de lecture manquant.");
  }
  if (table === "app_settings") {
    const wantsPayroll = (filters || []).some((filter) => {
      if (filter?.column !== "key") return false;
      if (filter.value === EDS_PAYROLL_SETTING_KEY) return true;
      return Array.isArray(filter.value) && filter.value.includes(EDS_PAYROLL_SETTING_KEY);
    });
    if (wantsPayroll && !actorCanRead(actor, "reports") && !canManageEdsPayroll(user)) {
      throw denied("Droit de lecture manquant sur Rapports EDS.");
    }
  }
  return filters;
}

function actorCanWrite(actor, moduleId) {
  if (moduleId === "documents") {
    if (!["rh", "assistant_rh", "admin", "admin_auto"].includes(actor?.role)) return false;
    if (actor.module_access) return actorCanRead(actor, "documents") && Boolean(actor.module_access.documents?.write);
    return true;
  }
  if (!actor || actor.bypass || actor.role === "creator") return true;
  if (moduleId === "events") {
    return ["charge_com", "admin", "admin_auto", "rh", "assistant_rh"].includes(actor.role);
  }
  if (actor.module_access) {
    const storedWrite = actorCanWriteStored(actor, moduleId);
    if (storedWrite !== null) return storedWrite;
  }
  if (actor.role === "admin" || actor.role === "admin_auto") return true;
  if (moduleId === "pointeuse" || moduleId === "leave" || moduleId === "attestations") return true;
  if (moduleId === "planning" || moduleId === "team-punches") {
    return actor.role === "manager" || actor.role === "traffic" || actor.role === "rh" || actor.role === "assistant_rh";
  }
  if (moduleId === "reports" || moduleId === "admin") {
    return actor.role === "rh" || actor.role === "assistant_rh";
  }
  return false;
}

function canManageDirectory(user, actor) {
  if (user?.role === "creator" || actor?.role === "creator") return true;
  if (actor?.module_access) return actorCanWrite(actor, "admin");
  return isAdmin(user) || isHr(user) || actor?.role === "rh" || actor?.role === "assistant_rh";
}

function canWriteReports(user, actor) {
  if (actorCanWrite(actor, "reports")) return true;
  return !actor?.module_access && canManageEdsPayroll(user);
}

function requireModuleWrite(actor, moduleId) {
  if (!actorCanWrite(actor, moduleId)) throw denied("Droit d'écriture manquant.");
}

const PRESENCE_MODES = new Set(["onsite", "remote", "leave", "absent", "travel"]);

function normalizePresenceRow(row) {
  const mode = String(row?.presence_mode || "");
  if (!PRESENCE_MODES.has(mode)) throw denied("Mode de présence invalide.");
  const date = String(row.work_date || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw denied("Jour invalide.");
  const weekday = new Date(`${date}T12:00:00`).getDay();
  if (weekday === 0 || weekday === 6) throw denied("Les week-ends ne se déclarent pas.");
  row.work_date = date;
  row.presence_mode = mode;
  row.destination = mode === "travel" ? String(row.destination || "").trim().slice(0, 80) : "";
}

async function snapshotPresence(rows) {
  const out = [];
  for (const row of rows) {
    const date = String(row.work_date || "").slice(0, 10);
    const { rows: prior } = await adminQuery(
      `select presence_mode, coalesce(destination, '') as destination
       from public.director_presence where user_id = $1 and work_date = $2`,
      [row.user_id, date]
    );
    out.push({
      user_id: row.user_id,
      work_date: date,
      previous_mode: prior[0]?.presence_mode || "",
      previous_destination: prior[0]?.destination || "",
      next_mode: String(row.presence_mode || ""),
      next_destination: String(row.destination || "")
    });
  }
  return out;
}

async function writePresenceLog(user, entries) {
  const changed = (entries || []).filter((entry) => (
    entry.previous_mode !== entry.next_mode || entry.previous_destination !== entry.next_destination
  ));
  for (const entry of changed) {
    try {
      await adminQuery(
        `insert into public.director_presence_log
          (user_id, work_date, previous_mode, next_mode, previous_destination, next_destination, changed_by)
         values ($1, $2, $3, $4, $5, $6, $7)`,
        [
          entry.user_id,
          entry.work_date,
          entry.previous_mode,
          entry.next_mode,
          entry.previous_destination,
          entry.next_destination,
          user.sub
        ]
      );
    } catch (error) {
      console.warn("director_presence_log", error?.message || error);
    }
  }
}

function isAdvancePendingStatus(status) {
  const value = String(status || "").toLowerCase();
  return value.includes("attente") || value.includes("valider") || value.includes("prise en charge");
}

async function assertSalaryAdvanceUpdate(user, existing, payload) {
  const rows = payloadRows(payload);
  const payloadObj = rows[0] || {};
  for (const row of existing) {
    const privileged = await canApproveHrTarget(user, row.user_id);
    const original = Number(row.requested_amount ?? row.amount);
    if (!privileged) {
      if (Object.prototype.hasOwnProperty.call(payloadObj, "amount")
        && Number(payloadObj.amount) !== Number(row.amount)) {
        throw denied("Le montant d'une avance ne peut être modifié que par le RH.");
      }
      delete payloadObj.requested_amount;
      delete payloadObj.review_comment;
      delete payloadObj.reviewed_by;
      delete payloadObj.reviewed_at;
      continue;
    }
    if (!isAdvancePendingStatus(row.status)) {
      throw denied("Cette demande d'avance a déjà été traitée.", 400);
    }
    const hasAmount = Object.prototype.hasOwnProperty.call(payloadObj, "amount");
    const nextAmount = hasAmount ? Number(payloadObj.amount) : Number(row.amount);
    const comment = String(payloadObj.review_comment || "").trim().slice(0, 400);
    const amountChanged = hasAmount && Number.isFinite(nextAmount) && nextAmount !== Number(row.amount);
    if (amountChanged) {
      if (!Number.isFinite(nextAmount) || nextAmount <= 0) {
        throw denied("Indiquez un montant d'avance supérieur à 0.", 400);
      }
      if (nextAmount === original) {
        throw denied("Le montant rectifié doit être différent du montant demandé.", 400);
      }
      if (!comment) {
        throw denied("Indiquez pourquoi le montant a été modifié.", 400);
      }
      payloadObj.amount = nextAmount;
      payloadObj.requested_amount = original;
      payloadObj.review_comment = comment;
      payloadObj.status = payloadObj.status || "Approuve";
    } else {
      payloadObj.requested_amount = Number.isFinite(original) ? original : row.amount;
      if (comment) payloadObj.review_comment = comment;
      else delete payloadObj.review_comment;
    }
    payloadObj.reviewed_by = user.sub;
    payloadObj.reviewed_at = new Date().toISOString();
  }
}

async function assertWriteAllowed(table, fromSql, user, op, payload, filters, onConflict) {
  const actor = await loadActorAccess(user);
  if (ADMIN_WRITE_TABLES.has(table) && !isAdmin(user)) {
    const eventsGranted = table === "company_events" && actorCanWrite(actor, "events");
    const documentsGranted = table === "hr_documents" && actorCanWrite(actor, "documents");
    if (table === "app_settings") {
      const keys = payloadRows(payload).map((row) => row?.key);
      const payrollOnly = keys.length > 0 && keys.every((key) => key === EDS_PAYROLL_SETTING_KEY);
      const calendarOnly = keys.length > 0 && keys.every((key) => key === "rnd_bu_calendar");
      const payrollOk = payrollOnly && canManageEdsPayroll(user);
      const calendarOk = calendarOnly && (isHr(user) || await isVacationLead(user));
      if (!payrollOk && !calendarOk) throw denied("Accès refusé.");
    } else if (!eventsGranted && !documentsGranted) {
      throw denied("Accès refusé.");
    }
  }
  if (table === "company_events") requireModuleWrite(actor, "events");
  if (table === "hr_documents") requireModuleWrite(actor, "documents");
  if (table === "app_settings") {
    const keys = payloadRows(payload).map((row) => row?.key);
    if (keys.includes(EDS_PAYROLL_SETTING_KEY) && !canWriteReports(user, actor)) {
      throw denied("Droit d'écriture manquant sur Rapports EDS.");
    }
    await assertEdsMonthsOpen(op, payload, filters);
  }

  const rows = payloadRows(payload);
  const conflictCols = conflictColumns(onConflict);
  let upsertExisting = [];
  if (op === "upsert") {
    for (const row of rows) {
      const visible = await loadConflictRows(fromSql, row, conflictCols);
      if (!visible.length && await conflictRowExists(fromSql, row, conflictCols)) {
        throw denied("Accès refusé.");
      }
      upsertExisting = upsertExisting.concat(visible);
    }
  }

  if (table === "director_directory" || table === "director_presence_log") throw denied("Accès refusé.");
  if (table === "director_presence") {
    if (!(await callerPresenceAccess(user)).write) throw denied("Droit d'écriture manquant sur Présence direction.");
    if (op === "insert" || op === "upsert") {
      for (const row of rows) {
        if (!row || row.user_id !== user.sub) throw denied("Vous ne pouvez indiquer que votre propre présence.");
        normalizePresenceRow(row);
      }
    }
    if (op === "update" || op === "delete" || op === "upsert") {
      const existing = op === "upsert" ? upsertExisting : await loadScopedRows(fromSql, filters);
      for (const row of existing) {
        if (row.user_id !== user.sub) throw denied("Vous ne pouvez modifier que votre propre présence.");
      }
      if ((op === "delete" || op === "update") && !existing.length) throw denied("Jour introuvable.");
    }
    return;
  }

  if (table === "profiles" && op === "update") {
    const locked = ["email", "full_name", "job_title", "department", "hired_at", "leave_grade", "leave_balance_cp", "leave_balance_rtt", "leave_balance_recup"];
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      locked.forEach((key) => { delete row[key]; });
      if (Object.prototype.hasOwnProperty.call(row, "telework_days")) {
        const days = Number(row.telework_days);
        if (days === 0 || days === 1 || days === 2 || days === 3) row.telework_days = days;
        else delete row.telework_days;
      }
    }
  }

  if (table === "profiles" && !canManageDirectory(user, actor)) {
    for (const row of rows) {
      if (row && Object.prototype.hasOwnProperty.call(row, "role")) {
        throw denied("Modification du rôle refusée.");
      }
      if (row && Object.prototype.hasOwnProperty.call(row, "tabs_unlocked")) {
        throw denied("Modification du rôle refusée.");
      }
      if (row && Object.prototype.hasOwnProperty.call(row, "module_access")) {
        throw denied("Modification des droits refusée.");
      }
      if (row?.id && row.id !== user.sub) throw denied("Accès refusé.");
      const keys = Object.keys(row || {});
      if (keys.some((key) => !EMPLOYEE_PROFILE_FIELDS.has(key))) {
        throw denied("Modification de profil refusée.");
      }
    }
    if (op === "update" || op === "upsert") {
      const existing = op === "upsert" ? upsertExisting : await loadScopedRows(fromSql, filters);
      for (const row of existing) {
        if (row.id !== user.sub) {
          throw denied("Un manager ne peut pas modifier le profil d'un collaborateur.");
        }
      }
    }
  }

  if (table === "profiles" && canManageDirectory(user, actor) && !isAdmin(user)) {
    const assignable = new Set(["employee", "talent_acquisition", "charge_com", "support", "manager", "traffic", "rh", "assistant_rh", "admin", "admin_auto"]);
    for (const row of rows) {
      if (row?.role === "creator" || (row?.role && !assignable.has(row.role))) {
        throw denied("Rôle refusé.");
      }
      if (row?.module_access && filters.some((filter) => filter.column === "id" && filter.op === "eq" && filter.value === user.sub)) {
        if (!row.module_access.admin?.write) throw denied("Vous devez garder l'écriture sur Administration.");
      }
    }
    if (op === "update" || op === "upsert") {
      const existing = op === "upsert" ? upsertExisting : await loadScopedRows(fromSql, filters);
      for (const row of existing) {
        if (row.role === "creator") throw denied("Le compte créateur se gère dans le Studio.");
      }
    }
  }

  if (table === "profiles" && op === "delete") {
    if (!isAdmin(user)) throw denied("Accès refusé.");
    const existing = await loadScopedRows(fromSql, filters);
    if (!existing.length) throw denied("Compte introuvable.");
    for (const row of existing) {
      if (row.id === user.sub) throw denied("Vous ne pouvez pas supprimer votre propre compte.");
    }
    const removingAdmins = existing.filter((row) => row.role === "admin" || row.role === "admin_auto" || row.role === "creator").length;
    if (removingAdmins) {
      const { rows } = await dbQuery(
        "select count(*)::int as total from public.profiles where role in ('admin', 'admin_auto', 'creator')"
      );
      if (Number(rows[0]?.total || 0) - removingAdmins < 1) {
        throw denied("Impossible de supprimer le dernier administrateur.");
      }
    }
  }

  if (table === "profiles_directory" && op !== "select") {
    throw denied("Accès refusé.");
  }

  if (table === "planning_entries" && op !== "select") {
    throw denied("Utilisez l'import planning.");
  }

  if (op !== "select" && await isReadOnlyPunchReviewer(user)) {
    if (table === "delay_reviews") {
      throw denied("Un manager consulte les rectifications sans les valider ni les rectifier.");
    }
    if (table === "time_punches" || table === "punch_corrections") {
      const touched = op === "insert"
        ? rows
        : op === "upsert"
          ? [...rows, ...upsertExisting]
          : await loadScopedRows(fromSql, filters);
      const others = touched.some((row) => row?.user_id && row.user_id !== user.sub);
      if (others || (table === "time_punches" && op === "update") || (table === "punch_corrections" && payloadHasStatus(payload))) {
        throw denied("Un manager consulte les rectifications sans les valider ni les rectifier.");
      }
    }
  }

  if (table === "delay_reviews" && op !== "select") {
    if (!(await isVacationLead(user))) requireModuleWrite(actor, "team-punches");
    if (op === "delete" && !isAdmin(user)) {
      throw denied("Seul un administrateur peut supprimer une revue de retard.");
    }
    if (!isManager(user) && !(actor.module_access && actorCanWrite(actor, "team-punches"))) {
      throw denied("Seul un manager, RH ou administrateur peut traiter un retard.");
    }
    const reviewRows = op === "update" || op === "delete"
      ? await loadScopedRows(fromSql, filters)
      : rows;
    for (const row of reviewRows) {
      if (!row) continue;
      const owner = row.user_id || user.sub;
      if (!(await canReviewTeamTarget(user, actor, owner))) {
        throw denied("Vous ne pouvez traiter que les retards de votre équipe.");
      }
    }
    for (const row of rows) {
      if (!row) continue;
      if (row.status && !["Confirme", "Rectifie"].includes(String(row.status))) {
        throw denied("Statut de retard invalide.");
      }
      if (row.delay_min != null) {
        const minutes = Number(row.delay_min);
        if (!Number.isFinite(minutes) || minutes < 0 || minutes > 1440) {
          throw denied("Durée de retard invalide.");
        }
        row.delay_min = Math.round(minutes);
      }
      if (row.delay_kind != null && row.delay_kind !== "") {
        const kind = String(row.delay_kind);
        if (!["start", "lunch", "day"].includes(kind)) {
          throw denied("Type de retard invalide.");
        }
        row.delay_kind = kind;
      }
    }
  }

  if (table === "time_punches" && (op === "insert" || op === "upsert")) {
    for (const row of rows) {
      if (!row) continue;
      const owner = row.user_id || user.sub;
      if (owner !== user.sub && await isVacationLead(user)) continue;
      requireModuleWrite(actor, owner === user.sub ? "pointeuse" : "team-punches");
    }
  }

  if (table === "time_punches" && (op === "insert" || op === "upsert") && !isAdmin(user)) {
    for (const row of rows) {
      if (!row) continue;
      const owner = row.user_id || user.sub;
      if (owner !== user.sub && !(await canReviewTeamTarget(user, actor, owner))) {
        throw denied("Impossible de pointer pour un autre collaborateur.");
      }
    }
  }

  if (table === "time_punches" && op === "delete" && !isAdmin(user)) {
    throw denied("Seul un administrateur peut supprimer un pointage.");
  }

  if (table === "time_punches" && op === "update") {
    if (!(await isVacationLead(user))) requireModuleWrite(actor, "team-punches");
    for (const row of rows) {
      if (!row) continue;
      redactPunchTelemetry(row);
      if (row.punched_at) row.punch_date = punchDateFromAt(row.punched_at);
    }
    if (!isManager(user) && !(await isVacationLead(user)) && !(actor.module_access && actorCanWrite(actor, "team-punches"))) {
      throw denied("Un salarié ne peut pas modifier un pointage. Utilisez une demande de correction.");
    }
    const existingPunches = await loadScopedRows(fromSql, filters);
    for (const row of existingPunches) {
      if (!(await canReviewTeamTarget(user, actor, row.user_id))) {
        throw denied("Seul un manager ou un administrateur peut modifier ce pointage.");
      }
    }
  }

  const ownerCol = ownerColumn(table);
  if (PERSONAL_TABLES.has(table) && !isAdmin(user) && (op === "insert" || op === "upsert")) {
    for (const row of rows) {
      if (!row) continue;
      if (!isManager(user) && !(VACATION_PUNCH_TABLES.has(table) && await isVacationLead(user))) {
        if (row[ownerCol] && row[ownerCol] !== user.sub) throw denied("Accès refusé.");
        row[ownerCol] = user.sub;
      } else if (row[ownerCol] && row[ownerCol] !== user.sub) {
        const allowed = HR_REQUEST_TABLES.has(table)
          ? await canApproveHrTarget(user, row[ownerCol])
          : await canApproveTarget(user, row[ownerCol])
            || (VACATION_PUNCH_TABLES.has(table) && await isVacationLead(user));
        if (!allowed) throw denied("Accès refusé.");
      } else if (!row[ownerCol]) {
        row[ownerCol] = user.sub;
      }
    }
  }

  if (table === "punch_corrections") {
    const forSomeoneElse = rows.some((row) => row?.user_id && row.user_id !== user.sub);
    if (!((op === "update" || forSomeoneElse) && await isVacationLead(user))) {
      requireModuleWrite(actor, op === "update" || forSomeoneElse ? "team-punches" : "pointeuse");
    }
  }
  if (table === "leave_requests") requireModuleWrite(actor, "leave");
  if (table === "attestation_requests" || table === "salary_advance_requests") {
    requireModuleWrite(actor, "attestations");
  }

  if (!REQUEST_TABLES.has(table)) return;

  if (op === "insert" || (op === "upsert" && !upsertExisting.length)) {
    for (const row of rows) {
      if (!row) continue;
      const privileged = HR_REQUEST_TABLES.has(table)
        ? await canApproveHrTarget(user, row.user_id || user.sub)
        : await canApproveTarget(user, row.user_id || user.sub)
          || (table === "punch_corrections" && (row.user_id || user.sub) !== user.sub && await isVacationLead(user));
      const ownAuto = actor?.role === "admin_auto" && (row.user_id || user.sub) === user.sub;
      if (!privileged && !ownAuto && !isPendingStatus(row.status)) {
        throw denied("Impossible de créer une demande déjà validée.");
      }
    }
    return;
  }

  const existing = op === "upsert" ? upsertExisting : await loadScopedRows(fromSql, filters);
  if (op === "delete") {
    if (isAdmin(user)) return;
    for (const row of existing) {
      if (HR_REQUEST_TABLES.has(table)) {
        if (await canApproveHrTarget(user, row.user_id)) continue;
        if (row.user_id !== user.sub || !isPendingStatus(row.status)) {
          throw denied("Impossible de supprimer une demande déjà traitée.");
        }
        continue;
      }
      if (isManager(user) && row.user_id !== user.sub) {
        if (!(await canApproveTarget(user, row.user_id))) throw denied("Accès refusé.");
        continue;
      }
      if (row.user_id !== user.sub || !isPendingStatus(row.status)) {
        throw denied("Impossible de supprimer une demande déjà traitée.");
      }
    }
    return;
  }

  if (op !== "update" && op !== "upsert") return;

  const payloadObj = Array.isArray(payload) ? payload[0] || {} : payload || {};
  if (Object.prototype.hasOwnProperty.call(payloadObj, "user_id")) {
    for (const row of existing) {
      if (payloadObj.user_id !== row.user_id) {
        throw denied("Impossible de transférer une demande.");
      }
    }
  }

  if (table === "salary_advance_requests" && (op === "update" || op === "upsert")) {
    await assertSalaryAdvanceUpdate(user, existing, payload);
  }

  const touchesStatus = payloadHasStatus(payload);
  if (touchesStatus) {
    for (const row of existing) {
      if (HR_REQUEST_TABLES.has(table)) {
        if (!await canApproveHrTarget(user, row.user_id)) {
          throw denied("Seul un RH, un directeur ou un administrateur peut valider ou refuser cette demande.");
        }
        continue;
      }
      if (!(await canApproveTarget(user, row.user_id))
          && !(table === "punch_corrections" && await canReviewTeamTarget(user, actor, row.user_id))
          && !(table === "leave_requests" && await canTouchJustifiedLeave(user, row))) {
        throw denied("Seul un manager ou un administrateur peut valider ou refuser cette demande.");
      }
    }
    return;
  }

  if (!isAdmin(user)) {
    for (const row of existing) {
      const ownPending = row.user_id === user.sub && isPendingStatus(row.status);
      const managing = HR_REQUEST_TABLES.has(table)
        ? await canApproveHrTarget(user, row.user_id)
        : await canApproveTarget(user, row.user_id)
          || (table === "leave_requests" && await canTouchJustifiedLeave(user, row));
      if (!ownPending && !managing) {
        throw denied("Cette demande ne peut plus être modifiée.");
      }
    }
  }
}

function whereClause(filters) {
  const params = [];
  const parts = filters.map((filter) => {
    const col = colSql(filter.column);
    if (filter.op === "eq") {
      params.push(filter.value);
      return `${col} = $${params.length}`;
    }
    if (filter.op === "neq") {
      params.push(filter.value);
      return `${col} <> $${params.length}`;
    }
    if (filter.op === "gte") {
      params.push(filter.value);
      return `${col} >= $${params.length}`;
    }
    if (filter.op === "lte") {
      params.push(filter.value);
      return `${col} <= $${params.length}`;
    }
    if (filter.op === "gt") {
      params.push(filter.value);
      return `${col} > $${params.length}`;
    }
    if (filter.op === "lt") {
      params.push(filter.value);
      return `${col} < $${params.length}`;
    }
    if (filter.op === "in") {
      const values = Array.isArray(filter.value) ? filter.value : [];
      if (!values.length) return "false";
      params.push(values);
      return `${col} = any($${params.length})`;
    }
    if (filter.op === "is") {
      if (filter.value === null) return `${col} is null`;
      params.push(filter.value);
      return `${col} is not distinct from $${params.length}`;
    }
    throw denied(`Filtre non supporté: ${filter.op}`, 400);
  });
  return { sql: parts.length ? ` where ${parts.join(" and ")}` : "", params };
}

function returningColumns(select) {
  const parsed = parseSelect(select);
  return columnsFromList(parsed.columns);
}

function selectColumns(table, parsed) {
  if (table === "profiles_directory") {
    return DIRECTORY_COLUMNS.map((key) => COLUMN_SQL[key]).join(", ");
  }
  return columnsFromList(parsed.columns);
}

async function embedProfiles(rows, embed, user) {
  if (!embed || embed.table !== "profiles" || !rows.length) return rows;
  const ids = [...new Set(rows.map((row) => row.user_id).filter(Boolean))];
  if (!ids.length) return rows.map((row) => ({ ...row, profiles: null }));
  const cols = embed.columns.length
    ? [...new Set(["id", ...embed.columns])].map(colSql).join(", ")
    : '"id", "full_name", "email"';
  const { rows: profiles } = await dbQuery(
    `select ${cols} from public.profiles where id = any($1)`,
    [ids]
  );
  const hrReader = isHr(user);
  const map = new Map(profiles.map((item) => [item.id, redactProfileForReader(item, user, hrReader)]));
  return rows.map((row) => ({ ...row, profiles: map.get(row.user_id) || null }));
}

const JSONB_COLUMNS = new Set(["value", "payload", "module_access"]);

function payloadKeys(row) {
  return Object.keys(COLUMN_SQL).filter((key) => Object.prototype.hasOwnProperty.call(row || {}, key));
}

function bindColumnValue(key, value) {
  if (value == null || !JSONB_COLUMNS.has(key)) return value;
  return JSON.stringify(value);
}

function clipLabel(value) {
  const text = String(value || "").trim();
  return text ? text.slice(0, 40) : "";
}

function auditTargetUserId(table, row) {
  if (!row) return null;
  if (table === "profiles" || table === "profiles_directory") return row.id || null;
  return row.user_id || null;
}

const AUDITED_PROFILE_FIELDS = [
  "full_name", "email", "role", "job_title", "department", "division_name", "subdivision_name",
  "matricule", "manager_id", "shift_code", "vacation_codes", "holiday_calendar", "telework_days", "module_access",
  "tabs_unlocked", "hired_at", "left_at", "employment_status", "phone", "personal_email"
];
const AUDITED_PROFILE_LABELS = {
  full_name: "Nom",
  email: "E-mail",
  role: "Rôle",
  job_title: "Poste",
  department: "Département",
  division_name: "BU",
  subdivision_name: "Sous-BU",
  matricule: "Matricule",
  manager_id: "Manager",
  shift_code: "Vacation",
  vacation_codes: "Vacations",
  holiday_calendar: "Jours fériés",
  telework_days: "Télétravail",
  module_access: "Droits des onglets",
  tabs_unlocked: "Ouverture des onglets",
  hired_at: "Entrée",
  left_at: "Sortie",
  employment_status: "Statut",
  phone: "Téléphone",
  personal_email: "E-mail personnel"
};

function auditValue(value) {
  if (value === null || value === undefined || value === "") return "—";
  if (Array.isArray(value)) return clipLabel(value.map((item) => String(item || "").trim()).filter(Boolean).join(", ")) || "—";
  if (typeof value === "object") return "modifié";
  return clipLabel(String(value)) || "—";
}

function auditComparable(value) {
  if (value === "" || value === undefined || value === null) return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  if (Array.isArray(value)) return [...value].map((item) => String(item ?? "").trim().toLowerCase()).filter(Boolean).sort();
  if (typeof value === "object") return value;
  if (typeof value === "number" || typeof value === "boolean") return value;
  const text = String(value).trim();
  return text || null;
}

async function auditPersonalWrite(user, table, op, rows, payload, before = []) {
  const list = (rows || []).filter((row) => row && typeof row === "object");
  if (!list.length) return;
  const keys = payload && typeof payload === "object" && !Array.isArray(payload) ? Object.keys(payload) : [];
  if (table === "time_punches" && op === "insert") return;

  if (table === "app_settings") {
    const key = String(list[0]?.key || payload?.key || "");
    const settingAction = {
      nav_visibility: "settings.tabs",
      studio_creators: "settings.studio",
      ibi_operators: "settings.canva",
      eds_payroll: "payroll.import"
    }[key] || "settings.change";
    const settingInfo = SETTING_AUDIT[key] || {};
    const settingDetail = settingInfo.detail
      || {
        "settings.tabs": "Visibilité des onglets mise à jour",
        "settings.studio": "Comptes Studio créateur mis à jour",
        "settings.canva": "Accès Canva mis à jour",
        "payroll.import": "Import des éléments de paie"
      }[settingAction]
      || `Réglage ${key || "application"} mis à jour`;
    await logSensitiveAccess({
      actor: user,
      action: settingAction,
      table: "app_settings",
      meta: withAuditTab({
        key: key || "app_settings",
        detail: settingDetail,
        ...(settingInfo.kind ? { kind: settingInfo.kind } : {}),
        ...(settingInfo.target ? { target: settingInfo.target } : {})
      }, settingInfo.tab || "Administration")
    });
    return;
  }

  const actionFor = (row) => {
    if (table === "profiles") {
      if (op === "insert") return "account.create";
      if (op === "delete") return "account.delete";
      return "account.update";
    }
    if (table === "leave_requests") {
      const type = String(row.leave_type || "");
      if (op === "insert" && /just/i.test(type)) return "absence.justify";
      if (op === "update" || op === "upsert") return "leave.decide";
      return "leave.create";
    }
    if (table === "delay_reviews") return "delay.review";
    if (table === "time_punches") return "punch.correct";
    return "";
  };

  const entries = [];
  for (const row of list) {
    const action = actionFor(row);
    if (!action) continue;
    const meta = {};
    const status = clipLabel(row.status);
    const leaveType = clipLabel(row.leave_type);
    if (status) meta.status = status;
    if (leaveType) meta.leaveType = leaveType;
    if (table === "profiles" && op === "update") {
      const prior = before.find((item) => String(item.id) === String(row.id)) || {};
      const changes = AUDITED_PROFILE_FIELDS
        .filter((key) => keys.includes(key))
        .filter((key) => JSON.stringify(auditComparable(prior[key])) !== JSON.stringify(auditComparable(row[key])))
        .map((key) => key === "module_access" || key === "manager_id"
          ? AUDITED_PROFILE_LABELS[key]
          : `${AUDITED_PROFILE_LABELS[key]} ${auditValue(prior[key])} → ${auditValue(row[key])}`);
      meta.fields = changes.length ? changes : ["Profil"];
      meta.name = clipLabel(row.full_name);
      meta.detail = meta.fields.join(", ");
    }
    if (table === "profiles" && op === "insert") meta.detail = "Compte créé";
    if (table === "profiles" && op === "delete") meta.detail = "Compte supprimé";
    if (table === "leave_requests") {
      const span = [clipLabel(row.start_date || row.start), clipLabel(row.end_date || row.end)].filter(Boolean).join(" → ");
      meta.detail = [leaveType || "Congé", status, span].filter(Boolean).join(" · ");
    }
    if (table === "delay_reviews") {
      const day = clipLabel(row.work_date);
      const kind = clipLabel(row.delay_kind);
      meta.detail = ["Retard", kind, status, day].filter(Boolean).join(" · ");
    }
    if (table === "time_punches") {
      const day = clipLabel(row.punch_date || String(row.punched_at || "").slice(0, 10));
      const kind = clipLabel(row.punch_type);
      meta.detail = ["Pointage", kind, day].filter(Boolean).join(" · ");
    }
    entries.push({
      actor: user,
      action,
      table,
      targetId: row.id || null,
      targetUserId: auditTargetUserId(table, row),
      meta: withAuditTab(meta)
    });
  }
  await logSensitiveAccessMany(entries);
}

function auditRead(user, table, rows) {
  if (table === "profiles" || table === "profiles_directory") {
    const others = (rows || []).filter((row) => row?.id && row.id !== user?.sub);
    if (!others.length) return Promise.resolve();
    return logSensitiveAccess({
      actor: user,
      action: "profile.read",
      table: "profiles",
      targetUserId: others.length === 1 ? others[0].id : null,
      meta: { count: others.length }
    });
  }
  if (table !== "payslips" && table !== "hr_documents") return Promise.resolve();
  const list = (rows || []).filter(Boolean);
  return logSensitiveAccess({
    actor: user,
    action: table === "payslips" ? "payslip.read" : "hr_document.read",
    table,
    targetUserId: list.length === 1 ? list[0].user_id || null : null,
    meta: {
      count: list.length,
      ids: list.map((row) => row.id).filter(Boolean).slice(0, 50)
    }
  });
}

export async function runQuery(user, body, context = {}) {
  const op = body?.op || "select";
  const tab = auditPageLabel(context?.module);
  return auditWrite.run({ tab }, async () => {
    if ((body?.table === "profiles" || body?.table === "pending_invites") && op !== "select") {
      await ensureEmployeeDirectory();
    }
    try {
      return await withUser(user, (client) => tx.run(client, () => executeQuery(user, body)));
    } catch (error) {
      if (rlsDenied(error)) throw denied("Accès refusé.");
      throw error;
    }
  });
}

const QUERY_OPS = new Set(["select", "insert", "update", "delete", "upsert"]);

async function selectAuditLog(user, body) {
  if (!isAdmin(user)) return { data: null, error: { message: "Accès refusé." } };
  const actor = await loadActorAccess(user);
  if (!actorCanRead(actor, "journal")) return { data: null, error: { message: "Droit de lecture manquant." } };
  const filters = Array.isArray(body?.filters) ? body.filters : [];
  const params = [];
  const parts = ["a.action not like '%.read'"];
  for (const filter of filters) {
    if (filter?.column !== "at") continue;
    if (filter.op === "gte" || filter.op === "lte") {
      params.push(filter.value);
      parts.push(`a.at ${filter.op === "gte" ? ">=" : "<="} $${params.length}::timestamptz`);
    }
  }
  const limit = Math.min(400, Math.max(1, Number(body?.limit) || 400));
  params.push(limit);
  const { rows } = await adminQuery(
    `select a.id, a.at, a.actor_email, a.action, a.target_table, a.target_user_id, a.meta,
            p.full_name as target_name, p.email as target_email
     from public.audit_log a
     left join public.profiles p on p.id = a.target_user_id
     where ${parts.join(" and ")}
     order by a.at desc
     limit $${params.length}`,
    params
  );
  return { data: rows, error: null };
}

async function executeQuery(user, body) {
  if (String(body?.table || "") === "audit_log") return selectAuditLog(user, body);
  const { table, fromSql } = resolveLogicalTable(String(body.table || ""));
  const op = QUERY_OPS.has(body.op) ? body.op : (body.op ? "" : "select");
  if (!op) return { data: null, error: { message: `Opération inconnue: ${body.op}` } };
  const parsed = parseSelect(body.select);

  const filters = await applyReadScope(table, user, Array.isArray(body.filters) ? body.filters : []);

  if (op === "insert" || op === "upsert") {
    const rows = Array.isArray(body.payload) ? body.payload : [body.payload];
    await prepareWriteRows(table, user, rows);
    rows.forEach((row) => assertTextLimits(table, row));
    body.payload = Array.isArray(body.payload) ? rows : rows[0];
  }

  if (op === "update") {
    assertTextLimits(table, body.payload);
  }

  if (op !== "select") {
    await assertWriteAllowed(table, fromSql, user, op, body.payload, filters, body.onConflict);
  }

  if (op === "select") {
    const cols = selectColumns(table, parsed);
    const { sql, params } = whereClause(filters);
    let text = `select ${cols} from public.${fromSql}${sql}`;
    if (body.order?.column) {
      const orderKey = Object.keys(COLUMN_SQL).find((key) => key === body.order.column);
      if (orderKey) {
        text += ` order by ${COLUMN_SQL[orderKey]} ${body.order.ascending === false ? "desc" : "asc"}`;
      }
    }
    const limit = resolveSelectLimit(table, body.limit);
    if (limit) {
      params.push(limit);
      text += ` limit $${params.length}`;
    }
    const adminDirectory = isHr(user) && (table === "profiles" || table === "profiles_directory");
    // La vue profiles_directory filtre avec auth.uid(). La connexion admin n'a pas de JWT,
    // donc un SELECT sur la vue renvoie 0 ligne pour Admin / RH. On lit la table profiles.
    if (adminDirectory && table === "profiles_directory") {
      text = text.replace('from public."profiles_directory"', 'from public."profiles"');
    }
    const result = adminDirectory ? await adminQuery(text, params) : await dbQuery(text, params);
    const data = await embedProfiles(result.rows, parsed.embed, user);
    if (table === "profiles" && !isHr(user)) {
      data.forEach((row, index) => {
        data[index] = redactProfileForReader(row, user, false);
      });
    }
    await auditRead(user, table, data);
    if (body.maybeSingle || body.single) {
      if (body.single && !data[0]) {
        return { data: null, error: { message: "Aucune ligne", code: "PGRST116" } };
      }
      return { data: data[0] || null, error: null };
    }
    return { data, error: null, count: data.length };
  }

  if (op === "insert" || op === "upsert") {
    const rows = Array.isArray(body.payload) ? body.payload : [body.payload];
    const first = rows[0] || {};
    const keys = payloadKeys(first);
    if (!keys.length) return { data: null, error: { message: "Payload vide" } };
    const values = [];
    const tuples = rows.map((row, rowIndex) => {
      const placeholders = keys.map((key, keyIndex) => {
        values.push(bindColumnValue(key, row[key]));
        return `$${rowIndex * keys.length + keyIndex + 1}`;
      });
      return `(${placeholders.join(",")})`;
    });
    let text = `insert into public.${fromSql} (${keys.map((key) => COLUMN_SQL[key]).join(",")}) values ${tuples.join(",")}`;
    if (op === "upsert") {
      text += upsertConflictClause(body.onConflict, keys);
    }
    text += ` returning ${returningColumns(body.select || "*")}`;
    const presenceBefore = table === "director_presence" ? await snapshotPresence(rows) : [];
    let result;
    try {
      result = await execWrite(text, values);
    } catch (error) {
      const msg = String(error.message || "");
      if (op === "upsert" && /no unique or exclusion constraint/i.test(msg)) {
        const insertOnly = text.replace(/\s+on conflict[\s\S]*?(?= returning)/i, "");
        result = await execWrite(insertOnly, values);
      } else {
        throw error;
      }
    }
    if (table === "director_presence") await writePresenceLog(user, presenceBefore);
    if (body.single || body.maybeSingle) {
      await auditPersonalWrite(user, table, op, result.rows, first);
      await notifyWriteMovements(user, table, op, result.rows, [], first);
      return { data: result.rows[0] || null, error: null };
    }
    await auditPersonalWrite(user, table, op, result.rows, first);
    await notifyWriteMovements(user, table, op, result.rows, [], first);
    return { data: result.rows, error: null };
  }

  if (op === "update") {
    const payload = body.payload || {};
    const keys = payloadKeys(payload);
    if (!keys.length) return { data: null, error: { message: "Payload vide" } };
    const { sql, params } = whereClause(filters);
    if (!sql) {
      return { data: null, error: { message: "Update sans filtre refusé" } };
    }
    const setParams = keys.map((key) => bindColumnValue(key, payload[key]));
    const sets = keys.map((key, index) => `${COLUMN_SQL[key]} = $${index + 1}`);
    const whereSql = sql.replace(/\$(\d+)/g, (_, n) => `$${Number(n) + keys.length}`);
    const text = `update public.${fromSql} set ${sets.join(", ")}${whereSql} returning *`;
    let before = [];
    const noticeBefore = new Set([
      "profiles",
      "leave_requests",
      "attestation_requests",
      "salary_advance_requests",
      "punch_corrections"
    ]);
    if (noticeBefore.has(table)) {
      const prior = await dbQuery(`select * from public.${fromSql}${sql}`, params);
      before = prior.rows;
    }
    const result = await execWrite(text, [...setParams, ...params]);
    await auditPersonalWrite(user, table, op, result.rows, payload, before);
    await notifyWriteMovements(user, table, op, result.rows, before, payload);
    return { data: result.rows, error: null };
  }

  if (op === "delete") {
    const { sql, params } = whereClause(filters);
    if (!sql) return { data: null, error: { message: "Delete sans filtre refusé" } };
    const result = await execWrite(`delete from public.${fromSql}${sql} returning *`, params);
    if (table === "director_presence") {
      await writePresenceLog(user, result.rows.map((row) => ({
        user_id: row.user_id,
        work_date: String(row.work_date || "").slice(0, 10),
        previous_mode: row.presence_mode || "",
        previous_destination: row.destination || "",
        next_mode: "",
        next_destination: ""
      })));
    }
    await auditPersonalWrite(user, table, op, result.rows, null);
    return { data: result.rows, error: null };
  }

  return { data: null, error: { message: `Opération inconnue: ${op}` } };
}
