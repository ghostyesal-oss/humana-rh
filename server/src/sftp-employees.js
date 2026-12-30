const WATCHED = [
  "full_name", "email", "job_title", "department", "division_name", "subdivision_name",
  "job_family", "job_profile", "hired_at", "phone",
  "birth_date", "birth_country", "birth_region", "birth_town_id", "birth_place",
  "nationality", "marital_status", "gender", "identification_no", "identification_expires_at",
  "document_type", "cin_number", "address", "city", "address_country", "personal_email",
  "contract_type", "seniority_date", "job_category", "fixed_gross_salary", "variable_gross_salary",
  "cnss_number", "mutuelle_number", "record_modified_at", "treatment_name", "org_unit_name",
  "employee_age", "cin_expires_at", "product_line", "salary", "remuneration_base", "remuneration_base_name",
  "hr_id"
];
const DATE_FIELDS = new Set(["hired_at", "birth_date", "seniority_date", "identification_expires_at", "record_modified_at", "cin_expires_at"]);
const MONEY_FIELDS = new Set(["fixed_gross_salary", "variable_gross_salary", "salary"]);

export function foldText(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "");
}

function validCivilDate(year, month, day) {
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return "";
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return "";
  const utc = new Date(Date.UTC(y, m - 1, d));
  if (utc.getUTCFullYear() !== y || utc.getUTCMonth() !== m - 1 || utc.getUTCDate() !== d) return "";
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export function parseHrDate(value) {
  const text = String(value || "").trim();
  if (!text || text === "-" || text === "—") return "";
  const datePart = text.split(/[T\s]/)[0];
  const iso = datePart.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) return validCivilDate(iso[1], iso[2], iso[3]);
  const slash = datePart.match(/^(\d{1,2})[/.\\-](\d{1,2})[/.\\-](\d{2,4})$/);
  if (slash) {
    const year = slash[3].length === 2 ? `20${slash[3]}` : slash[3];
    return validCivilDate(year, slash[2], slash[1]);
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
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const year = value.getFullYear();
    const month = String(value.getMonth() + 1).padStart(2, "0");
    const day = String(value.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }
  return parseHrDate(value) || String(value).slice(0, 10);
}

function compactSafe(text) {
  return String(text || "").replace(/\s+/g, "");
}

function headerKey(raw, seen) {
  const text = foldText(raw).replace(/[_/]+/g, " ").replace(/\s+/g, " ").replace(/\.+$/g, "");
  if (!text || text === "changes" || text === "cambios") return "";
  if (text === "record type" || text === "type enregistrement" || text === "tipo de registro" || compactSafe(text) === "recordtype") return "recordType";
  if (text === "id") return "recordId";
  const compact = text.replace(/\s+/g, "");
  if (
    text === "fecha de corte" || text === "cut-off date" || text === "cutoff date" || text === "cut off date"
    || compact === "cutoffdate" || compact === "fechadecorte"
  ) return "cutoffDate";
  if (text === "manager hr id" || text === "manager person id" || text === "id persona manager") return "managerCoreId";
  if (text === "hr id" || text === "person id" || text === "id persona") return "coreId";
  if (text === "identificador" || text === "identifier") return "identifier";
  if (text === "external id" || text === "id externo") {
    if (seen.external) return "managerMatricule";
    seen.external = true;
    return "matricule";
  }
  if (text === "manager external id" || text === "id externo manager") return "managerMatricule";
  if (text === "last name" || text === "primer apellido" || text === "apellido" || text === "apellidos") return "lastName";
  if (text === "first name" || text === "nombre") return "firstName";
  if (text === "full name" || text === "nombre completo") return "fullName";
  if (
    text === "professional email" || text === "professional e mail" || text === "professional e-mail"
    || compact === "professionalemail" || text === "email professionnel" || compact === "emailprofessionnel"
    || text === "work email" || compact === "workemail"
  ) return "professionalEmail";
  if (
    text === "e-mail address" || text === "email" || text === "email address"
    || text === "correo electronico" || text.startsWith("correo elect")
  ) return "email";
  if (text === "job name" || text === "nombre de puesto") return "jobTitle";
  if (text === "department" || text === "departamento") return "department";
  if (text === "subdivision name" || text === "sub division name" || text === "sub division" || text === "subdivision") return "subdivisionName";
  if (text === "division name" || text === "division") return "divisionName";
  if (text === "jobfamily name" || text === "job family name" || text === "job family" || text === "familia de puesto") return "jobFamily";
  if (text === "jobprofile name" || text === "job profile name" || text === "job profile" || text === "perfil de puesto") return "jobProfile";
  if (text === "period init date" || text === "inicio") return "hiredAt";
  if (text === "period end date" || text === "fin") return "leftAt";
  if (
    text === "nombre motivo fin" || text === "end reason" || text === "termination reason"
    || text === "legal termin. reason name" || text === "legal termin reason name"
    || text === "legal termination reason name" || text === "legal termin. reason"
    || compact === "legaltermin.reasonname" || compact === "legalterminationreasonname"
    || compact === "legalterminreasonname"
  ) return "leftReason";
  if (text === "status" || text === "estado") return "status";
  if (text === "date of birth" || text === "fecha de nacimiento" || text === "date de naissance") return "birthDate";
  if (text === "age" || text === "employee age" || text === "edad del empleado") return "employeeAge";
  if (text === "nombre de tratamiento" || text === "treatment name") return "treatmentName";
  if (text === "nombre unidad org" || text === "organization unit name" || text === "org unit name") return "orgUnitName";
  if (text === "country name" || text === "nombre pais" || text === "pays") {
    if (seen.country || seen.address) return "addressCountry";
    seen.country = true;
    return "birthCountry";
  }
  if (text === "region state name" || text === "region") return "birthRegion";
  if (text === "town of birth id") return "birthTownId";
  if (text === "place of birth" || text === "lugar de nacimiento" || text === "lieu de naissance") return "birthPlace";
  if (text === "nationality name" || text === "nationalite" || text === "nacionalidad") return "nationality";
  if (text === "marital status name" || text === "situation familiale" || text === "estado civil") return "maritalStatus";
  if (text === "gender" || text === "gender name" || text === "sexe" || text === "sexo" || text === "nombre sexo") return "gender";
  if (text === "identification no" || text === "identification number") return "identificationNo";
  if (text === "expiration date" || text === "date expiration") return "identificationExpires";
  if (text === "document type" || text === "type de document") return "documentType";
  if (text === "cin number" || text === "cin") return "cinNumber";
  if (text === "cin expdate" || text === "cin expiry date" || text === "cin expiration date") return "cinExpires";
  if (text === "address" || text === "adresse") {
    seen.address = true;
    return "address";
  }
  if (
    text === "town (free field)" || text === "town free field" || text === "ville (champ libre)"
    || compact === "town(freefield)" || compact === "townfreefield"
  ) {
    seen.address = true;
    return "cityFree";
  }
  if (text === "town city name" || text === "ville") {
    seen.address = true;
    return "city";
  }
  if (text === "full phone no" || text === "telephone" || text === "phone") return "phone";
  if (text === "personal email" || text === "email personnel") return "personalEmail";
  if (text === "contract type" || text === "type de contrat") return "contractType";
  if (text === "seniority date" || text === "date d anciennete" || text === "date d'anciennete" || text === "date anciennete") return "seniorityDate";
  if (text === "job category name" || text === "categorie") return "jobCategory";
  if (text === "fixed gross salary" || text === "salario bruto fijo" || text === "salaire brut fixe") return "fixedGross";
  if (text === "variable gross salary" || text === "salario bruto variable" || text === "salaire brut variable") return "variableGross";
  if (text === "salary" || text === "salario" || text === "salaire") return "salary";
  if (text === "nombre base remuneraciones" || text === "remuneration base name") return "remunerationBaseName";
  if (text === "base remuneraciones" || text === "remuneration base") return "remunerationBase";
  if (text === "product line") return "productLine";
  if (text === "cnss number" || text === "cnss") return "cnssNumber";
  if (text === "numero mutuelle" || text === "mutuelle") return "mutuelleNumber";
  if (text === "incident id") return "incidentId";
  if (text === "incident no" || text === "incident number" || text === "incident num") return "incidentNo";
  if (text === "incident name" || text === "nom incident" || text === "type absence") return "incidentName";
  if (
    text === "start date" || text.endsWith(" start date") || text === "date debut" || text === "date de debut"
    || text === "fecha inicio" || text === "fecha de inicio"
    || compact === "startdate" || compact === "absencestartdate" || compact === "incidentstartdate"
    || compact === "datedebut" || compact === "datededebut" || compact === "fechainicio"
  ) return "startDate";
  if (
    text === "end date" || text.endsWith(" end date") || text === "date fin" || text === "date de fin"
    || text === "fecha fin" || text === "fecha de fin"
    || compact === "enddate" || compact === "absenceenddate" || compact === "incidentenddate"
    || compact === "datefin" || compact === "datedefin" || compact === "fechafin"
  ) return "endDate";
  if (text === "start time") return "startTime";
  if (text === "end time") return "endTime";
  if (text === "time unit" || text === "unit of time") return "timeUnit";
  if (text === "unit of time id" || text === "id time unit") return "unitOfTimeId";
  if (text === "units") return "units";
  return "";
}

export function mapCoreHeaders(cells) {
  const seen = { external: false, country: false, address: false };
  return (cells || []).map((cell) => headerKey(cell, seen));
}

function blankCell(value) {
  const folded = foldText(value);
  return !folded || ["-", "—", "n/a", "na", "null", "none", "vide", "#n/a"].includes(folded);
}

export function parseCivilDate(value) {
  const text = String(value || "").trim();
  if (!text || text === "-" || text === "—") return "";
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) {
    const year = Number(text.slice(0, 4));
    if (year < 1900 || year > 2200) return "";
    return text.slice(0, 10);
  }
  const slash = text.match(/^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/);
  if (!slash) return "";
  const year = Number(slash[3]);
  if (year < 1900 || year > 2200) return "";
  return `${slash[3]}-${slash[2].padStart(2, "0")}-${slash[1].padStart(2, "0")}`;
}

function parseAge(value) {
  if (blankCell(value)) return null;
  const age = Number(String(value).replace(/\s/g, ""));
  if (!Number.isInteger(age) || age < 0 || age > 120) return null;
  return age;
}

function parseMoney(value) {
  if (blankCell(value)) return null;
  let text = String(value).replace(/\u00a0/g, " ").trim().replace(/\s/g, "");
  if (!text) return null;
  if (text.includes(",") && text.includes(".")) text = text.replace(/\./g, "").replace(",", ".");
  else if (text.includes(",")) text = text.replace(",", ".");
  const amount = Number(text);
  return Number.isFinite(amount) ? amount : null;
}

function cleanId(value) {
  const text = String(value || "").replace(/\s+/g, "");
  if (!text || /^\d{1,2}[/.]\d{1,2}[/.]\d{2,4}$/.test(text)) return "";
  return text;
}

function personMatricule(raw) {
  return cleanId(raw?.matricule) || cleanId(raw?.coreId) || cleanId(raw?.identifier);
}

function usableEmail(value) {
  const email = String(value || "").trim().toLowerCase();
  if (!email || !email.includes("@") || email.startsWith("@") || email.endsWith("@")) return "";
  return email;
}

function hrDateYear(value) {
  const text = String(value || "").trim();
  if (!text) return 0;
  const datePart = text.split(/[T\s]/)[0];
  const iso = datePart.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) return Number(iso[1]);
  const slash = datePart.match(/^(\d{1,2})[/.\\-](\d{1,2})[/.\\-](\d{2,4})$/);
  if (slash) return Number(slash[3].length === 2 ? `20${slash[3]}` : slash[3]);
  const serial = Number(String(text).replace(",", "."));
  if (Number.isFinite(serial) && serial >= 36526 && serial < 900000) {
    const utc = new Date(Date.UTC(1899, 11, 30) + Math.round(serial) * 86400000);
    return utc.getUTCFullYear();
  }
  return 0;
}

function isOpenEndedHrDate(value) {
  return hrDateYear(value) >= 4000;
}

function employeeLeftAtRaw(row) {
  if (row?.endDate) return isOpenEndedHrDate(row.endDate) ? "" : row.endDate;
  if (isOpenEndedHrDate(row?.leftAt)) return "";
  return row?.leftAt || "";
}

function departureOf(row, today) {
  const leftAt = parseHrDate(employeeLeftAtRaw(row));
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
  if (!matricule && !raw.email && !raw.professionalEmail && !raw.lastName && !raw.fullName) return null;
  const fromParts = [raw.firstName, raw.lastName].filter(Boolean).join(" ").trim();
  const departure = departureOf(raw, today);
  return {
    matricule,
    hr_id: cleanId(raw.coreId),
    full_name: fromParts || raw.fullName || "",
    email: usableEmail(raw.professionalEmail) || usableEmail(raw.email),
    job_title: raw.jobTitle || "",
    department: raw.department || "",
    division_name: raw.divisionName || "",
    subdivision_name: raw.subdivisionName || "",
    job_family: raw.jobFamily || "",
    job_profile: raw.jobProfile || "",
    hired_at: parseHrDate(raw.startDate) || parseHrDate(raw.hiredAt),
    phone: String(raw.phone || "").trim(),
    birth_date: parseCivilDate(raw.birthDate),
    birth_country: raw.birthCountry || "",
    birth_region: raw.birthRegion || "",
    birth_town_id: raw.birthTownId || "",
    birth_place: raw.birthPlace || "",
    nationality: raw.nationality || "",
    marital_status: raw.maritalStatus || "",
    gender: raw.gender || "",
    identification_no: raw.identificationNo || "",
    identification_expires_at: parseCivilDate(raw.identificationExpires),
    document_type: raw.documentType || "",
    cin_number: raw.cinNumber || "",
    address: raw.address || "",
    city: raw.cityFree || raw.city || "",
    address_country: raw.addressCountry || "",
    personal_email: usableEmail(raw.personalEmail),
    contract_type: raw.contractType || "",
    seniority_date: parseCivilDate(raw.seniorityDate),
    job_category: raw.jobCategory || "",
    fixed_gross_salary: parseMoney(raw.fixedGross),
    variable_gross_salary: parseMoney(raw.variableGross),
    cnss_number: raw.cnssNumber || "",
    mutuelle_number: raw.mutuelleNumber || "",
    record_modified_at: parseHrDate(raw.recordModifiedAt) || parseHrDate(raw.cutoffDate),
    treatment_name: raw.treatmentName || "",
    org_unit_name: raw.orgUnitName || "",
    employee_age: parseAge(raw.employeeAge),
    cin_expires_at: parseCivilDate(raw.cinExpires),
    product_line: raw.productLine || "",
    salary: parseMoney(raw.salary),
    remuneration_base: raw.remunerationBase || "",
    remuneration_base_name: raw.remunerationBaseName || "",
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
    if (mapped.includes("matricule") || mapped.includes("coreId") || mapped.includes("identifier")) {
      headerAt = index;
      keys = mapped;
      break;
    }
  }
  if (headerAt < 0) {
    const error = new Error("Colonne External ID, Person ID ou Identificador introuvable.");
    error.status = 400;
    throw error;
  }
  return rows.slice(headerAt + 1).map((cells) => employeeFromCells(cells, keys, today)).filter(Boolean);
}

function sameText(left, right) {
  return foldText(left) === foldText(right);
}

function sameStored(field, previous, next) {
  if (MONEY_FIELDS.has(field)) {
    const left = Number(previous);
    const right = Number(next);
    return Number.isFinite(left) && Number.isFinite(right) && left === right;
  }
  if (DATE_FIELDS.has(field)) return dateKey(previous) === String(next || "").slice(0, 10);
  return sameText(previous, next);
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
      const value = incoming[field];
      if (value == null || value === "") return;
      changed[field] = value;
    });
    return changed;
  }
  WATCHED.forEach((field) => {
    const next = incoming[field];
    if (next == null || next === "") return;
    if (!sameStored(field, existing[field], next)) changed[field] = next;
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
        hr_id: incoming.hr_id || "",
        full_name: incoming.full_name || incoming.matricule,
        email: incoming.email,
        job_title: incoming.job_title,
        department: incoming.department,
        division_name: incoming.division_name || "",
        subdivision_name: incoming.subdivision_name || "",
        job_family: incoming.job_family || "",
        job_profile: incoming.job_profile || "",
        hired_at: incoming.hired_at || null,
        left_at: incoming.left_at || null,
        employment_status: incoming.employment_status || "active",
        left_reason: incoming.left_reason || "",
        phone: incoming.phone || "",
        birth_date: incoming.birth_date || "",
        birth_country: incoming.birth_country || "",
        birth_region: incoming.birth_region || "",
        birth_town_id: incoming.birth_town_id || "",
        birth_place: incoming.birth_place || "",
        nationality: incoming.nationality || "",
        marital_status: incoming.marital_status || "",
        gender: incoming.gender || "",
        identification_no: incoming.identification_no || "",
        identification_expires_at: incoming.identification_expires_at || "",
        document_type: incoming.document_type || "",
        cin_number: incoming.cin_number || "",
        address: incoming.address || "",
        city: incoming.city || "",
        address_country: incoming.address_country || "",
        personal_email: incoming.personal_email || "",
        contract_type: incoming.contract_type || "",
        seniority_date: incoming.seniority_date || "",
        job_category: incoming.job_category || "",
        fixed_gross_salary: incoming.fixed_gross_salary === "" ? null : incoming.fixed_gross_salary,
        variable_gross_salary: incoming.variable_gross_salary === "" ? null : incoming.variable_gross_salary,
        cnss_number: incoming.cnss_number || "",
        mutuelle_number: incoming.mutuelle_number || "",
        record_modified_at: incoming.record_modified_at || "",
        treatment_name: incoming.treatment_name || "",
        org_unit_name: incoming.org_unit_name || "",
        employee_age: incoming.employee_age == null || incoming.employee_age === "" ? null : incoming.employee_age,
        cin_expires_at: incoming.cin_expires_at || "",
        product_line: incoming.product_line || "",
        salary: incoming.salary == null || incoming.salary === "" ? null : incoming.salary,
        remuneration_base: incoming.remuneration_base || "",
        remuneration_base_name: incoming.remuneration_base_name || "",
        left: Boolean(incoming.left),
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
    if (person.manager_id === manager.id || person.manager_locked) return;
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
  let upper = String(name || "").trim().toUpperCase();
  if (upper.endsWith(".ASC")) upper = upper.slice(0, -4);
  if (!upper.endsWith(".CSV")) return "";
  if (upper.includes("VAL_ABS") || upper.includes("_ABS_") || upper.includes("_ABS.") || /(^|[^A-Z0-9])ABS([^A-Z0-9]|$)/.test(upper)) return "absences";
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
  return coreEntriesInOrder(entries, kind).map((entry) => entry.name);
}

export function coreEntriesInOrder(entries, kind) {
  const seen = new Set();
  return (entries || [])
    .filter((entry) => entry?.type !== "d" && fileKind(entry?.name) === kind)
    .sort((left, right) => fileStamp(left) - fileStamp(right))
    .filter((entry) => {
      const key = `${entry.dir || ""}|${entry.name}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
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

function parseClockHours(value) {
  const match = String(value || "").trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3] || 0);
  if (hours > 23 || minutes > 59 || seconds > 59) return null;
  return hours + minutes / 60 + seconds / 3600;
}

function hoursFromClockRange(startTime, endTime) {
  const start = parseClockHours(startTime);
  const end = parseClockHours(endTime);
  if (start == null || end == null) return null;
  let delta = end - start;
  if (delta < 0) delta += 24;
  if (!(delta > 0)) return null;
  return Math.round(delta * 1e6) / 1e6;
}

function timeUnitIsHours(timeUnit, unitOfTimeId) {
  const folded = foldText(timeUnit);
  if (/heure|hour/.test(folded)) return true;
  if (/jour|day/.test(folded)) return false;
  return String(unitOfTimeId || "").replace(/\s+/g, "") === "05";
}

const ABSENCE_TYPE_MAP = {
  "paid leave": "Congés Payés",
  "conges payes": "Congés Payés",
  retard: "RETARD",
  "absence justifiee": "ABS JUSTTIFIER",
  "abs justtifier": "ABS JUSTTIFIER",
  "permission manager": "ABS JUSTTIFIER",
  "sick leave": "Congé maladie payé",
  "conge maladie paye": "Congé maladie payé",
  atrav: "ATRAV",
  "conges payes direction": "Congés payés direction",
  "recovery france": "Récupération",
  "recovery morocco": "Récupération",
  recuperation: "Récupération",
  teleworking: "Télétravail",
  teletravail: "Télétravail",
  "absence injustifiee": "ABS INJUSTIFIER",
  "abs injustifier": "ABS INJUSTIFIER",
  "depart anticipe": "DEPART",
  depart: "DEPART",
  deplacement: "Déplacement",
  "conge sans solde j": "Congé Sans Solde",
  "conge sans solde": "Congé Sans Solde",
  "sans solde": "Congé Sans Solde",
  "mariage salarie": "Mariage salarié",
  "paternity leave": "Conges Paternite",
  "conges paternite": "Conges Paternite",
  "maternity leave": "Conge Maternite",
  "conge maternite": "Conge Maternite",
  "death in the family (2 days)": "Décès 2 Jours",
  "death in the family (3 days)": "Décès 3 Jours",
  "deces 2 jours": "Décès 2 Jours",
  "deces 3 jours": "Décès 3 Jours",
  "operation conjoint / enfant": "Opération conjoint / Enfant",
  "accident du travail": "Accident du travail",
  circoncision: "Circoncision",
  "mise a pied": "MISE A PIED"
};

export function canonicalAbsenceType(name) {
  const raw = String(name || "").trim();
  const key = foldText(raw).replace(/[_/]+/g, " ").replace(/\s+/g, " ");
  if (!key) return "Absence";
  if (ABSENCE_TYPE_MAP[key]) return ABSENCE_TYPE_MAP[key];
  if (key.startsWith("recovery ") || key.startsWith("recuperation")) return "Récupération";
  if (key.includes("death in the family") && key.includes("3")) return "Décès 3 Jours";
  if (key.includes("death in the family") && key.includes("2")) return "Décès 2 Jours";
  if (key.includes("paid leave") || key.includes("conges payes")) return key.includes("direction") ? "Congés payés direction" : "Congés Payés";
  if (key.includes("sick leave") || key.includes("maladie")) return "Congé maladie payé";
  if (key === "atrav" || key.includes("accident")) return "ATRAV";
  if (key.includes("paternity")) return "Conges Paternite";
  if (key.includes("maternity")) return "Conge Maternite";
  if (key.includes("sans solde")) return "Congé Sans Solde";
  return raw;
}

function stableIncidentId(value) {
  const text = String(value || "").trim();
  if (!text || /^\d+$/.test(text)) return "";
  return text;
}

function storedIncidentIdentity(coreIncidentId) {
  return stableIncidentId(String(coreIncidentId || "").split("|")[0]);
}

function absenceKey(row) {
  return [
    stableIncidentId(row.incidentId) || stableIncidentId(row.recordId),
    row.matricule || "",
    row.cutoff || "",
    row.start || "",
    row.end || "",
    row.startTime || "",
    row.unit || "",
    row.leaveType || row.incidentName || ""
  ].join("|");
}

function absenceRecordDeleted(value) {
  const text = foldText(value);
  if (!text) return false;
  return text === "delete" || text === "deleted" || text === "suppression" || text === "supprime"
    || text === "supprimer" || text === "cancel" || text === "cancelled" || text === "canceled"
    || text === "remove" || text === "removed" || text.startsWith("delete");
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
  const coreId = cleanId(raw.coreId);
  const cutoff = parseHrDate(raw.cutoffDate) || parseHrDate(raw.recordModifiedAt);
  const startRaw = parseHrDate(raw.startDate);
  const endRaw = parseHrDate(raw.endDate);
  const start = startRaw || cutoff;
  if ((!matricule && !coreId) || !start) return null;
  const end = endRaw || startRaw || cutoff;
  const endDate = end < start ? start : end;
  const units = parseUnits(raw.units);
  const hourly = timeUnitIsHours(raw.timeUnit, raw.unitOfTimeId);
  const span = inclusiveDays(start, endDate);
  const incidentName = String(raw.incidentName || "").trim() || "Absence";
  const timedHours = hourly ? hoursFromClockRange(raw.startTime, raw.endTime) : null;
  const hours = hourly ? (units ?? timedHours ?? 0) : 0;
  const days = hourly
    ? (hours > 0 ? Math.round((hours / 8) * 10000) / 10000 : span)
    : (units ?? span);
  return {
    matricule: matricule || coreId,
    coreId,
    recordId: String(raw.recordId || "").trim(),
    recordType: String(raw.recordType || "").trim(),
    deleted: absenceRecordDeleted(raw.recordType),
    incidentId: stableIncidentId(raw.incidentId) || stableIncidentId(raw.recordId),
    incidentName,
    leaveType: canonicalAbsenceType(incidentName),
    cutoff,
    start,
    startTime: String(raw.startTime || "").trim(),
    end: endDate,
    days,
    hours,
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
    if ((mapped.includes("matricule") || mapped.includes("coreId")) && (mapped.includes("startDate") || mapped.includes("cutoffDate") || mapped.includes("incidentName"))) {
      headerAt = index;
      keys = mapped;
      break;
    }
  }
  if (headerAt < 0) {
    const error = new Error("Colonnes HR ID, External ID ou Start Date introuvables dans le fichier ABS.");
    error.status = 400;
    throw error;
  }
  return rows.slice(headerAt + 1).map((cells) => {
    const row = absenceFromCells(cells, keys);
    if (!row) return null;
    row.key = absenceKey(row);
    return row;
  }).filter(Boolean);
}

function absenceStatusApproved(status) {
  const text = foldText(status);
  if (!text || text.includes("refus") || text.includes("rejet")) return false;
  if (text.startsWith("a valider") || text.includes("prise en charge")) return false;
  return text.startsWith("approuv") || text.startsWith("valid");
}

function absenceChanged(current, incoming) {
  const start = dateKey(current.start_date);
  const end = dateKey(current.end_date);
  return current.leave_type !== (incoming.leaveType || incoming.incidentName)
    || start !== incoming.start
    || end !== incoming.end
    || Number(current.days || 0) !== Number(incoming.days || 0)
    || Number(current.hours || 0) !== Number(incoming.hours || 0)
    || (current.unit || "days") !== incoming.unit
    || (Object.prototype.hasOwnProperty.call(current, "status") && !absenceStatusApproved(current.status));
}

export function planAbsenceSync(incomingRows, profiles, existingRows) {
  const byMatricule = new Map();
  (profiles || []).forEach((row) => {
    matriculeAliases(row.matricule).forEach((key) => {
      if (row.id && !byMatricule.has(key)) byMatricule.set(key, row);
    });
    matriculeAliases(row.hr_id).forEach((key) => {
      if (row.id && !byMatricule.has(key)) byMatricule.set(key, row);
    });
  });
  const state = new Map();
  const byDay = new Map();
  (existingRows || []).forEach((row) => {
    if (!row.user_id || !row.core_incident_id) return;
    const item = { ...row, action: "keep" };
    state.set(`${row.user_id}|${row.core_incident_id}`, item);
    const day = `${row.user_id}|${dateKey(row.start_date)}|${dateKey(row.end_date)}`;
    const list = byDay.get(day) || [];
    list.push(item);
    byDay.set(day, list);
  });
  const summary = { read: incomingRows.length, insert: 0, update: 0, delete: 0, skip: 0, unknown: 0 };
  incomingRows.forEach((incoming) => {
    const person = findProfileByMatricule(byMatricule, incoming.matricule)
      || findProfileByMatricule(byMatricule, incoming.coreId);
    if (!person) {
      summary.unknown += 1;
      return;
    }
    const id = `${person.id}|${incoming.key}`;
    let current = state.get(id);
    if (!current) {
      const incomingIdentity = stableIncidentId(incoming.incidentId) || stableIncidentId(incoming.recordId);
      if (incomingIdentity) {
        const matches = [...state.values()].filter((item) =>
          item.user_id === person.id
          && (item.action === "keep" || item.action === "skip" || item.action === "update" || item.action === "insert")
          && storedIncidentIdentity(item.core_incident_id) === incomingIdentity
        );
        if (matches.length === 1) current = matches[0];
      }
    }
    if (!current) {
      const day = `${person.id}|${incoming.start}|${incoming.end}`;
      const sameDay = (byDay.get(day) || []).filter((item) => item.action === "keep" || item.action === "skip" || item.action === "update");
      const reusable = sameDay.filter((item) => {
        if (item.core_incident_id === incoming.key) return true;
        const existingIdentity = storedIncidentIdentity(item.core_incident_id);
        const incomingIdentity = stableIncidentId(incoming.incidentId) || stableIncidentId(incoming.recordId);
        if (existingIdentity && incomingIdentity && existingIdentity !== incomingIdentity) return false;
        if (sameDay.length === 1) return true;
        return (item.leave_type || "") === (incoming.leaveType || canonicalAbsenceType(incoming.incidentName));
      });
      if (reusable.length === 1) current = reusable[0];
    }
    if (incoming.deleted) {
      if (!current || current.action === "delete") {
        summary.skip += 1;
        return;
      }
      if (current.action === "insert") {
        state.delete(`${current.user_id}|${current.core_incident_id}`);
        summary.insert = Math.max(0, summary.insert - 1);
      } else if (current.action === "update") {
        summary.update = Math.max(0, summary.update - 1);
      } else if (current.action === "skip") {
        summary.skip = Math.max(0, summary.skip - 1);
      }
      current.action = "delete";
      summary.delete += 1;
      return;
    }
    if (!current) {
      summary.insert += 1;
      const created = {
        action: "insert",
        id: `new:${id}`,
        user_id: person.id,
        core_incident_id: incoming.key,
        leave_type: incoming.leaveType || canonicalAbsenceType(incoming.incidentName),
        start_date: incoming.start,
        end_date: incoming.end,
        days: incoming.days,
        hours: incoming.hours,
        unit: incoming.unit
      };
      state.set(id, created);
      const day = `${person.id}|${incoming.start}|${incoming.end}`;
      const list = byDay.get(day) || [];
      list.push(created);
      byDay.set(day, list);
      return;
    }
    const previousKey = `${current.user_id}|${current.core_incident_id}`;
    if (previousKey !== id) {
      state.delete(previousKey);
      current.core_incident_id = incoming.key;
      state.set(id, current);
    }
    if (!absenceChanged(current, incoming) && previousKey === id) {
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
    } else if (current.action === "insert") {
      current.action = "insert";
    }
    current.leave_type = incoming.leaveType || canonicalAbsenceType(incoming.incidentName);
    current.start_date = incoming.start;
    current.end_date = incoming.end;
    current.days = incoming.days;
    current.hours = incoming.hours;
    current.unit = incoming.unit;
    current.core_incident_id = incoming.key;
  });
  return {
    planned: [...state.values()].filter((item) => item.action === "insert" || item.action === "update" || item.action === "delete"),
    summary
  };
}

export function absenceHrIdUpdates(incomingRows, profiles) {
  const byMatricule = new Map();
  (profiles || []).forEach((row) => {
    matriculeAliases(row.matricule).forEach((key) => {
      if (row.id && !byMatricule.has(key)) byMatricule.set(key, row);
    });
  });
  const updates = [];
  const seen = new Set();
  (incomingRows || []).forEach((incoming) => {
    const hrId = cleanId(incoming?.coreId);
    if (!hrId) return;
    const person = findProfileByMatricule(byMatricule, incoming.matricule);
    if (!person?.id || seen.has(person.id)) return;
    const current = cleanId(person.hr_id);
    if (current === hrId) return;
    if (current) return;
    seen.add(person.id);
    person.hr_id = hrId;
    updates.push({ id: person.id, hr_id: hrId });
  });
  return updates;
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
    if (person.manager_id === manager.id || person.manager_locked) {
      summary.skip += 1;
      return;
    }
    summary.update += 1;
    person.manager_id = manager.id;
    planned.push({ id: person.id, managerId: manager.id });
  });
  return { planned, summary };
}
