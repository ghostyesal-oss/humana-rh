const WATCHED = ["full_name", "email", "job_title", "department", "hired_at"];

export function foldText(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "");
}

export function parseHrDate(value) {
  const text = String(value || "").trim();
  if (!text || text === "-" || text === "—") return "";
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
  const slash = text.match(/^(\d{1,2})[/.](\d{1,2})[/.](\d{2,4})$/);
  if (slash) {
    const year = slash[3].length === 2 ? `20${slash[3]}` : slash[3];
    const y = Number(year);
    if (y < 1990 || y > 2100) return "";
    return `${year}-${slash[2].padStart(2, "0")}-${slash[1].padStart(2, "0")}`;
  }
  const serial = Number(text);
  if (Number.isFinite(serial) && serial >= 36526 && serial < 90000) {
    const utc = new Date(Date.UTC(1899, 11, 30) + Math.round(serial) * 86400000);
    return utc.toISOString().slice(0, 10);
  }
  return "";
}

export function dateKey(value) {
  if (!value) return "";
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  return parseHrDate(value) || String(value).slice(0, 10);
}

function headerKey(raw, seen) {
  const text = foldText(raw).replace(/[_]+/g, " ").replace(/\s+/g, " ").replace(/\.+$/g, "");
  if (!text || text === "changes" || text === "cambios" || text === "tipo de registro" || text === "fecha de corte") return "";
  if (text === "manager hr id" || text === "manager person id" || text === "id persona manager") return "managerCoreId";
  if (text === "hr id" || text === "person id" || text === "id persona") return "coreId";
  if (text === "external id" || text === "id externo") {
    if (seen.external) return "managerMatricule";
    seen.external = true;
    return "matricule";
  }
  if (text === "manager external id" || text === "id externo manager") return "managerMatricule";
  if (text === "last name" || text === "primer apellido" || text === "apellido" || text === "apellidos") return "lastName";
  if (text === "first name" || text === "nombre") return "firstName";
  if (text === "full name" || text === "nombre completo") return "fullName";
  if (text === "e-mail address" || text === "email" || text === "email address" || text === "correo electronico" || text.startsWith("correo elect")) return "email";
  if (text === "job name" || text === "nombre de puesto") return "jobTitle";
  if (text === "department" || text === "departamento") return "department";
  if (text === "period init date" || text === "inicio") return "hiredAt";
  if (text === "period end date" || text === "fin") return "leftAt";
  if (text === "nombre motivo fin" || text === "end reason" || text === "termination reason") return "leftReason";
  if (text === "status" || text === "estado") return "status";
  if (text === "incident id") return "incidentId";
  if (text === "incident name") return "incidentName";
  if (text === "start date") return "startDate";
  if (text === "end date") return "endDate";
  if (text === "start time") return "startTime";
  if (text === "end time") return "endTime";
  if (text === "time unit") return "timeUnit";
  if (text === "units") return "units";
  return "";
}

export function mapCoreHeaders(cells) {
  const seen = { external: false };
  return (cells || []).map((cell) => headerKey(cell, seen));
}

function blankCell(value) {
  const folded = foldText(value);
  return !folded || ["-", "—", "n/a", "na", "null", "none", "vide", "#n/a"].includes(folded);
}

function cleanId(value) {
  const text = String(value || "").replace(/\s+/g, "");
  if (!text || /^\d{1,2}[/.]\d{1,2}[/.]\d{2,4}$/.test(text)) return "";
  return text;
}

function personMatricule(raw) {
  return cleanId(raw?.matricule) || cleanId(raw?.coreId);
}

function usableEmail(value) {
  const email = String(value || "").trim().toLowerCase();
  if (!email || !email.includes("@") || email.startsWith("@") || email.endsWith("@")) return "";
  return email;
}

function departureOf(row, today) {
  const leftAt = parseHrDate(row.leftAt);
  const status = foldText(row.status);
  const inactive = ["inactive", "inactif", "inactivo", "terminated", "sorti", "demissionnaire", "licencie"]
    .some((word) => status.split(" ").includes(word));
  if (leftAt && leftAt >= today) {
    return { left_at: leftAt, employment_status: "leaving", left: false };
  }
  if (inactive || (leftAt && leftAt < today)) {
    return { left_at: leftAt, employment_status: "departed", left: true };
  }
  return { left_at: "", employment_status: "active", left: false };
}

export function employeeFromCells(cells, keys, today) {
  const raw = {};
  keys.forEach((key, index) => {
    if (!key) return;
    const value = cells?.[index] == null ? "" : String(cells[index]).trim();
    if (blankCell(value) || raw[key]) return;
    raw[key] = value;
  });
  const matricule = personMatricule(raw);
  if (!matricule && !raw.email && !raw.lastName && !raw.fullName) return null;
  const fromParts = [raw.firstName, raw.lastName].filter(Boolean).join(" ").trim();
  const departure = departureOf(raw, today);
  return {
    matricule,
    full_name: fromParts || raw.fullName || "",
    email: usableEmail(raw.email),
    job_title: raw.jobTitle || "",
    department: raw.department || "",
    hired_at: parseHrDate(raw.hiredAt),
    left_at: departure.left_at,
    employment_status: departure.employment_status,
    left_reason: String(raw.leftReason || "").trim(),
    managerMatricule: String(raw.managerMatricule || "").replace(/\s+/g, ""),
    left: departure.left
  };
}

export function employeesFromGrid(grid, today = new Date().toISOString().slice(0, 10)) {
  const rows = Array.isArray(grid) ? grid : [];
  let headerAt = -1;
  let keys = [];
  for (let index = 0; index < Math.min(rows.length, 20); index += 1) {
    const mapped = mapCoreHeaders(rows[index]);
    if (mapped.includes("matricule") || mapped.includes("coreId")) {
      headerAt = index;
      keys = mapped;
      break;
    }
  }
  if (headerAt < 0) {
    const error = new Error("Colonne External ID ou Person ID introuvable.");
    error.status = 400;
    throw error;
  }
  return rows.slice(headerAt + 1).map((cells) => employeeFromCells(cells, keys, today)).filter(Boolean);
}

function sameText(left, right) {
  return foldText(left) === foldText(right);
}

export function personNameKey(value) {
  return foldText(value).split(/[^a-z0-9]+/).filter((token) => token.length > 1).sort().join("|");
}

function matriculeKey(value) {
  return String(value || "").replace(/\s+/g, "").toLowerCase();
}

function hasRealEmail(row) {
  const email = String(row?.email || "").trim().toLowerCase();
  return Boolean(email) && !email.endsWith("@import.humana.local");
}

export function identityChange(existing, incoming) {
  const changed = {};
  if (!existing) {
    WATCHED.forEach((field) => {
      if (incoming[field]) changed[field] = incoming[field];
    });
    return changed;
  }
  WATCHED.forEach((field) => {
    const next = incoming[field] || "";
    if (!next) return;
    if (field === "email" && existing.email && !sameText(existing.email, next)) return;
    const previous = field === "hired_at" ? dateKey(existing.hired_at) : existing[field];
    if (!sameText(previous, next)) changed[field] = field === "hired_at" ? next : incoming[field];
  });
  if (incoming.matricule && !sameText(existing.matricule, incoming.matricule)) changed.matricule = incoming.matricule;
  const previousLeft = dateKey(existing.left_at);
  const nextLeft = incoming.left_at || "";
  if (previousLeft !== nextLeft) changed.left_at = nextLeft || null;
  const previousStatus = existing.employment_status || "active";
  const nextStatus = incoming.employment_status || "active";
  if (!sameText(previousStatus, nextStatus)) changed.employment_status = nextStatus;
  if (incoming.left_reason && !sameText(existing.left_reason, incoming.left_reason)) changed.left_reason = incoming.left_reason;
  return changed;
}

export function planEmployeeSync(incomingRows, existingRows, today = new Date().toISOString().slice(0, 10)) {
  const byMatricule = new Map();
  const byEmail = new Map();
  const byName = new Map();
  (existingRows || []).forEach((row) => {
    const key = String(row.matricule || "").replace(/\s+/g, "").toLowerCase();
    if (key && !byMatricule.has(key)) byMatricule.set(key, row);
    const email = String(row.email || "").trim().toLowerCase();
    if (email && !email.endsWith("@import.humana.local") && !byEmail.has(email)) byEmail.set(email, row);
    const name = personNameKey(row.full_name);
    if (!name) return;
    const owners = byName.get(name) || [];
    owners.push(row);
    byName.set(name, owners);
  });
  const planned = [];
  const summary = { read: incomingRows.length, insert: 0, update: 0, skip: 0, left: 0 };
  const findCurrent = (incoming) => {
    if (incoming.email && byEmail.has(incoming.email)) return byEmail.get(incoming.email);
    const owners = byName.get(personNameKey(incoming.full_name)) || [];
    const accounts = owners.filter((row) => {
      const email = String(row.email || "").trim().toLowerCase();
      return email && !email.endsWith("@import.humana.local");
    });
    if (accounts.length === 1) return accounts[0];
    const byNumber = byMatricule.get(matriculeKey(incoming.matricule));
    if (byNumber) return byNumber;
    return owners.length === 1 ? owners[0] : null;
  };
  incomingRows.forEach((incoming) => {
    if (!incoming.matricule) {
      summary.skip += 1;
      planned.push({ action: "skip", reason: "sans matricule" });
      return;
    }
    if (incoming.employment_status === "departed" || incoming.employment_status === "leaving") {
      summary.left += 1;
    }
    const current = findCurrent(incoming);
    let target = current;
    const key = matriculeKey(incoming.matricule);
    if (!target) {
      const owner = byMatricule.get(key);
      if (owner && !String(owner.id).startsWith("new:")) target = owner;
      else if (owner) {
        summary.skip += 1;
        planned.push({ action: "skip", reason: "doublon", matricule: incoming.matricule });
        return;
      }
    }
    const changed = identityChange(target, incoming);
    if (target && changed.matricule) {
      const owner = byMatricule.get(key);
      if (owner && owner.id !== target.id) {
        if (!hasRealEmail(owner)) {
          if (String(owner.id).startsWith("new:")) {
            const prior = planned.find((item) => item.action === "insert" && item.row?.id === owner.id);
            if (prior) {
              prior.action = "skip";
              prior.reason = "doublon";
              summary.insert -= 1;
              summary.skip += 1;
            }
          } else {
            planned.push({
              action: "update",
              id: owner.id,
              matricule: incoming.matricule,
              changed: { matricule: null }
            });
            summary.update += 1;
          }
          owner.matricule = "";
          if (byMatricule.get(key)?.id === owner.id) byMatricule.delete(key);
        } else {
          delete changed.matricule;
        }
      }
    }
    if (!target) {
      summary.insert += 1;
      const created = {
        id: `new:${key}`,
        matricule: incoming.matricule,
        full_name: incoming.full_name || incoming.matricule,
        email: incoming.email,
        job_title: incoming.job_title,
        department: incoming.department,
        hired_at: incoming.hired_at || null,
        left_at: incoming.left_at || null,
        employment_status: incoming.employment_status || "active",
        left_reason: incoming.left_reason || "",
        manager_id: null,
        role: "employee"
      };
      byMatricule.set(key, created);
      planned.push({ action: "insert", matricule: incoming.matricule, changed, row: created, managerMatricule: incoming.managerMatricule });
      return;
    }
    if (!Object.keys(changed).length) {
      summary.skip += 1;
      planned.push({ action: "skip", reason: "inchangé", id: target.id, matricule: incoming.matricule, managerMatricule: incoming.managerMatricule });
      return;
    }
    summary.update += 1;
    Object.assign(target, changed);
    if (changed.matricule) byMatricule.set(key, target);
    planned.push({ action: "update", id: target.id, matricule: incoming.matricule, changed, managerMatricule: incoming.managerMatricule });
  });
  planned.forEach((item) => {
    if (!item.managerMatricule || item.reason === "sortie" || item.reason === "sans matricule") return;
    const person = byMatricule.get(String(item.matricule || "").toLowerCase());
    const manager = byMatricule.get(item.managerMatricule.toLowerCase());
    if (!person || !manager || manager.id === person.id) return;
    if (person.manager_id === manager.id) return;
    item.managerId = manager.id;
    if (item.action === "skip") {
      item.action = "update";
      item.id = person.id;
      item.changed = { manager_id: manager.id };
      summary.skip -= 1;
      summary.update += 1;
    } else {
      item.changed = { ...(item.changed || {}), manager_id: manager.id };
    }
  });
  return { planned, summary, today };
}

export function remoteEmployeePath(dir, file) {
  const cleanFile = String(file || "").replace(/\\/g, "/").trim();
  if (!cleanFile || cleanFile.includes("..")) {
    const error = new Error("Nom de fichier invalide.");
    error.status = 400;
    throw error;
  }
  if (cleanFile.startsWith("/")) return cleanFile;
  const base = String(dir || "/").replace(/\\/g, "/").replace(/\/+$/, "");
  return `${base}/${cleanFile}`.replace(/\/{2,}/g, "/");
}

export function fileKind(name) {
  const upper = String(name || "").toUpperCase();
  if (!/\.(CSV|XLSX|TXT)$/.test(upper)) return "";
  if (upper.includes("VAL_ABS") || upper.includes("_ABS_") || upper.includes("_ABS.")) return "absences";
  if (upper.includes("_MNG_") || upper.includes("_MNG.")) return "managers";
  if (upper.includes("_EMP_") || upper.includes("_EMP.")) return "employees";
  return "";
}

export function fileStamp(entry) {
  const name = String(entry?.name || "");
  const match = name.match(/(20\d{2}-\d{2}-\d{2})[ _](\d{2})-(\d{2})-(\d{2})/);
  if (match) return Date.parse(`${match[1]}T${match[2]}:${match[3]}:${match[4]}Z`);
  return Number(entry?.modifyTime || 0);
}

export function filesInOrder(entries, kind) {
  return (entries || [])
    .filter((entry) => entry?.type !== "d" && fileKind(entry?.name) === kind)
    .sort((left, right) => fileStamp(left) - fileStamp(right))
    .map((entry) => entry.name);
}

function inclusiveDays(start, end) {
  const from = Date.parse(`${start}T00:00:00Z`);
  const to = Date.parse(`${end}T00:00:00Z`);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return 1;
  return Math.max(1, Math.round((to - from) / 86400000) + 1);
}

export function matriculeAliases(value) {
  const compact = String(value || "").replace(/\s+/g, "").toLowerCase();
  if (!compact) return [];
  const aliases = new Set([compact]);
  const unsuffix = compact.replace(/_(ma|fr|es|pt|uk)$/i, "");
  if (unsuffix) aliases.add(unsuffix);
  const digits = unsuffix.replace(/\D/g, "");
  if (digits) aliases.add(digits);
  return [...aliases];
}

function findProfileByMatricule(byAlias, matricule) {
  const aliases = matriculeAliases(matricule);
  for (const key of aliases) {
    const found = byAlias.get(key);
    if (found) return found;
  }
  return null;
}

function parseUnits(value) {
  const text = String(value || "").replace(/\s+/g, "").replace(",", ".");
  const amount = Number(text);
  return Number.isFinite(amount) && amount > 0 ? amount : null;
}

function absenceKey(row) {
  if (row.incidentId) return row.incidentId;
  return [row.matricule, row.start, row.end, foldText(row.incidentName)].join("|");
}

export function absenceFromCells(cells, keys) {
  const raw = {};
  keys.forEach((key, index) => {
    if (!key) return;
    const value = cells?.[index] == null ? "" : String(cells[index]).trim();
    if (blankCell(value) || raw[key]) return;
    raw[key] = value;
  });
  const matricule = personMatricule(raw);
  const start = parseHrDate(raw.startDate);
  const end = parseHrDate(raw.endDate) || start;
  if (!matricule || !start) return null;
  const endDate = end < start ? start : end;
  const units = parseUnits(raw.units);
  const hourly = /heure|hour/.test(foldText(raw.timeUnit));
  const amount = Number.isFinite(units) && units > 0 ? units : null;
  const span = inclusiveDays(start, endDate);
  return {
    matricule,
    incidentId: String(raw.incidentId || "").trim(),
    incidentName: String(raw.incidentName || "").trim() || "Absence",
    start,
    end: endDate,
    days: hourly ? span : (amount ?? span),
    hours: hourly ? (amount ?? 0) : 0,
    unit: hourly ? "hours" : "days",
    key: ""
  };
}

export function absencesFromGrid(grid) {
  const rows = Array.isArray(grid) ? grid : [];
  let headerAt = -1;
  let keys = [];
  for (let index = 0; index < Math.min(rows.length, 20); index += 1) {
    const mapped = mapCoreHeaders(rows[index]);
    if ((mapped.includes("matricule") || mapped.includes("coreId")) && (mapped.includes("startDate") || mapped.includes("incidentName"))) {
      headerAt = index;
      keys = mapped;
      break;
    }
  }
  if (headerAt < 0) return [];
  return rows.slice(headerAt + 1).map((cells) => {
    const row = absenceFromCells(cells, keys);
    if (!row) return null;
    row.key = absenceKey(row);
    return row;
  }).filter(Boolean);
}

function absenceChanged(current, incoming) {
  const start = dateKey(current.start_date);
  const end = dateKey(current.end_date);
  return current.leave_type !== incoming.incidentName
    || start !== incoming.start
    || end !== incoming.end
    || Number(current.days || 0) !== Number(incoming.days || 0)
    || Number(current.hours || 0) !== Number(incoming.hours || 0)
    || (current.unit || "days") !== incoming.unit;
}

export function planAbsenceSync(incomingRows, profiles, existingRows) {
  const byMatricule = new Map();
  (profiles || []).forEach((row) => {
    matriculeAliases(row.matricule).forEach((key) => {
      if (row.id && !byMatricule.has(key)) byMatricule.set(key, row);
    });
  });
  const state = new Map();
  (existingRows || []).forEach((row) => {
    if (!row.user_id || !row.core_incident_id) return;
    state.set(`${row.user_id}|${row.core_incident_id}`, { ...row, action: "keep" });
  });
  const summary = { read: incomingRows.length, insert: 0, update: 0, skip: 0, unknown: 0 };
  incomingRows.forEach((incoming) => {
    const person = findProfileByMatricule(byMatricule, incoming.matricule);
    if (!person) {
      summary.unknown += 1;
      return;
    }
    const id = `${person.id}|${incoming.key}`;
    const current = state.get(id);
    if (!current) {
      summary.insert += 1;
      state.set(id, {
        action: "insert",
        id: `new:${id}`,
        user_id: person.id,
        core_incident_id: incoming.key,
        leave_type: incoming.incidentName,
        start_date: incoming.start,
        end_date: incoming.end,
        days: incoming.days,
        hours: incoming.hours,
        unit: incoming.unit
      });
      return;
    }
    if (!absenceChanged(current, incoming)) {
      if (current.action === "keep") {
        current.action = "skip";
        summary.skip += 1;
      }
      return;
    }
    if (current.action === "keep" || current.action === "skip") {
      if (current.action === "skip") summary.skip -= 1;
      summary.update += 1;
      current.action = "update";
    }
    current.leave_type = incoming.incidentName;
    current.start_date = incoming.start;
    current.end_date = incoming.end;
    current.days = incoming.days;
    current.hours = incoming.hours;
    current.unit = incoming.unit;
  });
  return {
    planned: [...state.values()].filter((item) => item.action === "insert" || item.action === "update"),
    summary
  };
}

export function countAbsenceRows(grid) {
  const rows = Array.isArray(grid) ? grid : [];
  let headerAt = -1;
  let keys = [];
  for (let index = 0; index < Math.min(rows.length, 20); index += 1) {
    const mapped = mapCoreHeaders(rows[index]);
    if (mapped.includes("matricule") || mapped.includes("coreId")) {
      headerAt = index;
      keys = mapped;
      break;
    }
  }
  if (headerAt < 0) return 0;
  return rows.slice(headerAt + 1).filter((cells) => personMatricule({
    matricule: cells?.[keys.indexOf("matricule")],
    coreId: cells?.[keys.indexOf("coreId")]
  })).length;
}

export function planManagerLinks(links, existingRows) {
  const byMatricule = new Map();
  (existingRows || []).forEach((row) => {
    const key = String(row.matricule || "").replace(/\s+/g, "").toLowerCase();
    if (key) byMatricule.set(key, row);
  });
  const planned = [];
  const summary = { read: links.length, update: 0, skip: 0, unknown: 0 };
  links.forEach((link) => {
    const person = byMatricule.get(String(link.matricule || "").toLowerCase());
    const manager = byMatricule.get(String(link.managerMatricule || "").toLowerCase());
    if (!person || !manager || person.id === manager.id) {
      summary.unknown += 1;
      return;
    }
    if (person.manager_id === manager.id) {
      summary.skip += 1;
      return;
    }
    summary.update += 1;
    person.manager_id = manager.id;
    planned.push({ id: person.id, managerId: manager.id });
  });
  return { planned, summary };
}
