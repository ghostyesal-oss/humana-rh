const ALWAYS_READ = new Set(["home", "pointeuse"]);

export function normalizeModuleAccess(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  return raw;
}

export function actorCanRead(actor, moduleId) {
  if (!actor) return false;
  if (actor.bypass || actor.role === "creator") return true;
  if (ALWAYS_READ.has(moduleId)) return true;
  const role = String(actor.role || "").toLowerCase();
  const admin = role === "admin" || role === "admin_auto";
  if (actor.tabs_unlocked === false && !admin) return false;
  const stored = normalizeModuleAccess(actor.module_access);
  if (!stored) {
    if (moduleId === "reports") {
      return admin || role === "rh" || role === "assistant_rh";
    }
    return true;
  }
  const item = stored[moduleId] && typeof stored[moduleId] === "object" ? stored[moduleId] : {};
  const write = Boolean(item.write);
  const read = write || Boolean(item.read);
  const visible = Object.prototype.hasOwnProperty.call(item, "visible") ? Boolean(item.visible) : read;
  return visible && read;
}

export function actorCanWriteStored(actor, moduleId) {
  if (!actor) return false;
  if (actor.bypass || actor.role === "creator") return true;
  if (!actorCanRead(actor, moduleId) && moduleId !== "pointeuse") return false;
  const stored = normalizeModuleAccess(actor.module_access);
  if (!stored) return null;
  return Boolean(stored[moduleId]?.write);
}

export function actorCanReadAny(actor, moduleIds) {
  return (moduleIds || []).some((moduleId) => actorCanRead(actor, moduleId));
}

export const TABLE_READ_MODULES = Object.freeze({
  leave_requests: ["leave"],
  attestation_requests: ["attestations"],
  salary_advance_requests: ["attestations"],
  hr_documents: ["documents"],
  company_events: ["events"],
  pending_invites: ["admin"],
  delay_reviews: ["team-punches", "planning", "global", "reports"],
  punch_corrections: ["pointeuse", "team-punches"],
  overtime_requests: ["pointeuse", "team-punches"],
  activity_entries: ["pointeuse", "team-punches"],
  director_presence: ["presence"],
  director_presence_log: ["presence"],
  director_directory: ["presence"]
});

export const TEAM_PUNCH_MODULES = Object.freeze([
  "team-punches",
  "planning",
  "global",
  "journal",
  "reports"
]);

export const TEAM_PLANNING_MODULES = Object.freeze([
  "planning",
  "global",
  "reports",
  "team-punches"
]);
