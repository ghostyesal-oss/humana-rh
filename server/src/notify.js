import { adminQuery } from "./db.js";

function clip(value, max = 240) {
  return String(value || "").trim().slice(0, max);
}

function dayLabel(value) {
  const raw = value instanceof Date && !Number.isNaN(value.getTime())
    ? value.toISOString().slice(0, 10)
    : String(value || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return "";
  const [year, month, day] = raw.split("-");
  return `${day}/${month}/${year}`;
}

function statusText(value) {
  return String(value || "").trim();
}

function isRefused(status) {
  return /refus/i.test(statusText(status));
}

function isApproved(status) {
  return /approuv|valid/i.test(statusText(status)) && !/valider/i.test(statusText(status));
}

function isPending(status) {
  return /valider|attente|prise en charge/i.test(statusText(status));
}

export async function notifyRecipient({
  recipientId,
  actorId,
  title,
  body,
  kind,
  page,
  subjectUserId,
  dedupe
}) {
  if (!recipientId || !title) return;
  if (actorId && String(recipientId) === String(actorId)) return;
  try {
    await adminQuery(
      `insert into public.hr_alerts
        (recipient_id, title, body, kind, payload, subject_user_id, created_at)
       values ($1, $2, $3, $4, $5::jsonb, $6, now())`,
      [
        recipientId,
        clip(title, 120),
        clip(body, 400) || null,
        clip(kind, 40) || null,
        JSON.stringify({ page: page || "home", dedupe: dedupe || "" }),
        subjectUserId || recipientId
      ]
    );
  } catch (error) {
    console.warn("hr_alerts", error?.message || error);
  }
}

function profileChangeDetail(before, after, payload) {
  const labels = {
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
  const keys = payload && typeof payload === "object" && !Array.isArray(payload)
    ? Object.keys(payload)
    : Object.keys(labels);
  const changed = keys
    .filter((key) => labels[key])
    .filter((key) => JSON.stringify(before?.[key] ?? null) !== JSON.stringify(after?.[key] ?? null))
    .map((key) => labels[key]);
  return changed.length ? changed.join(", ") : "Profil";
}

function leaveNotice(row) {
  const type = clip(row.leave_type || "Congé", 80);
  const status = statusText(row.status);
  if (isRefused(status)) {
    return { title: "Congé refusé", body: `Votre demande de congé a été refusée. ${type}`, page: "leave" };
  }
  if (isApproved(status)) {
    return { title: "Congé validé", body: `Votre demande de congé a été acceptée. ${type}`, page: "leave" };
  }
  if (isPending(status)) {
    const wait = status.replace(/^A valider\s*[—-]\s*/i, "").trim();
    const next = wait && wait.toLowerCase() !== "a valider" ? ` En attente : ${wait}.` : "";
    return { title: "Congé en cours", body: `Votre demande de congé a avancé. ${type}.${next}`, page: "leave" };
  }
  return null;
}

function hrNotice(table, row) {
  const status = statusText(row.status);
  const advance = table === "salary_advance_requests";
  const type = advance ? "Avance sur salaire" : clip(row.document_type || "Demande RH", 80);
  if (isRefused(status)) {
    return { title: "Demande refusée", body: `Votre demande a été refusée. ${type}`, page: "attestations" };
  }
  if (advance && isApproved(status)) {
    const amount = Number(row.amount);
    const requested = Number(row.requested_amount ?? row.amount);
    if (Number.isFinite(amount) && Number.isFinite(requested) && amount !== requested) {
      return {
        title: "Avance rectifiée",
        body: `Votre avance a été validée à ${amount} MAD au lieu de ${requested} MAD.`,
        page: "attestations"
      };
    }
  }
  if (isApproved(status)) {
    return { title: "Demande validée", body: `Votre demande a été acceptée. ${type}`, page: "attestations" };
  }
  if (/prise en charge/i.test(status)) {
    return { title: "Demande prise en charge", body: `Votre demande a été prise en charge. ${type}`, page: "attestations" };
  }
  return null;
}

function correctionNotice(row) {
  const status = statusText(row.status);
  const reason = clip(row.reason || "", 160);
  if (isRefused(status)) {
    return {
      title: "Correction refusée",
      body: reason ? `Votre correction d'horaires a été refusée. ${reason}` : "Votre correction d'horaires a été refusée.",
      page: "pointeuse"
    };
  }
  if (isApproved(status) || /rectif/i.test(status)) {
    return {
      title: "Horaires modifiés",
      body: reason ? `Vos horaires de travail ont été modifiés. ${reason}` : "Vos horaires de travail ont été modifiés.",
      page: "pointeuse"
    };
  }
  return null;
}

export async function notifyWriteMovements(user, table, op, rows, before = [], payload = null) {
  const actorId = user?.sub || "";
  const list = (rows || []).filter((row) => row && typeof row === "object");
  if (!list.length) return;

  if (table === "profiles" && (op === "update" || op === "upsert")) {
    for (const row of list) {
      const prior = before.find((item) => String(item.id) === String(row.id)) || {};
      const payloadKeys = payload && typeof payload === "object" && !Array.isArray(payload)
        ? Object.keys(payload).filter((key) => key !== "record_modified_at")
        : [];
      if (payload && !payloadKeys.length) continue;
      if (before.length && payloadKeys.length) {
        const changed = payloadKeys.some((key) => JSON.stringify(prior[key] ?? null) !== JSON.stringify(row[key] ?? null));
        if (!changed) continue;
      }
      const detail = profileChangeDetail(prior, row, payload);
      await notifyRecipient({
        recipientId: row.id,
        actorId,
        title: "Profil modifié",
        body: `Votre profil a été modifié. ${detail}.`,
        kind: "modification",
        page: "home",
        subjectUserId: row.id,
        dedupe: `profile-${row.id}-${Date.now()}`
      });
    }
    return;
  }

  if (table === "leave_requests" && (op === "update" || op === "upsert")) {
    for (const row of list) {
      const prior = before.find((item) => String(item.id) === String(row.id)) || {};
      if (String(prior.status || "") === String(row.status || "")
        && Number(prior.workflow_step || 1) === Number(row.workflow_step || 1)) {
        continue;
      }
      const notice = leaveNotice(row);
      if (!notice) continue;
      await notifyRecipient({
        recipientId: row.user_id,
        actorId,
        ...notice,
        kind: "validation",
        subjectUserId: row.user_id,
        dedupe: `leave-${row.id}-${row.status}-${row.workflow_step || 1}`
      });
    }
    return;
  }

  if ((table === "attestation_requests" || table === "salary_advance_requests")
    && (op === "update" || op === "upsert")) {
    for (const row of list) {
      const prior = before.find((item) => String(item.id) === String(row.id)) || {};
      if (String(prior.status || "") === String(row.status || "")
        && Number(prior.amount || 0) === Number(row.amount || 0)) {
        continue;
      }
      const notice = hrNotice(table, row);
      if (!notice) continue;
      await notifyRecipient({
        recipientId: row.user_id,
        actorId,
        ...notice,
        kind: "validation",
        subjectUserId: row.user_id,
        dedupe: `hr-${row.id}-${row.status}-${row.amount || ""}`
      });
    }
    return;
  }

  if (table === "punch_corrections" && (op === "update" || op === "upsert")) {
    for (const row of list) {
      const prior = before.find((item) => String(item.id) === String(row.id)) || {};
      if (String(prior.status || "") === String(row.status || "")) continue;
      const notice = correctionNotice(row);
      if (!notice) continue;
      await notifyRecipient({
        recipientId: row.user_id,
        actorId,
        ...notice,
        kind: "modification",
        subjectUserId: row.user_id,
        dedupe: `corr-${row.id}-${row.status}`
      });
    }
    return;
  }

  if (table === "delay_reviews" && (op === "insert" || op === "update" || op === "upsert")) {
    for (const row of list) {
      const day = dayLabel(row.work_date);
      const rectified = /rectif/i.test(statusText(row.status));
      const delayKind = String(row.delay_kind || "day");
      const delayLabel = delayKind === "lunch"
        ? "retard pause déjeuner"
        : delayKind === "start"
          ? "retard d'arrivée"
          : "retard";
      await notifyRecipient({
        recipientId: row.user_id,
        actorId,
        title: rectified ? "Retard rectifié" : "Retard validé",
        body: day
          ? `Votre ${delayLabel} du ${day} a été ${rectified ? "rectifié" : "validé"}.`
          : `Votre ${delayLabel} a été ${rectified ? "rectifié" : "validé"}.`,
        kind: "modification",
        page: "pointeuse",
        subjectUserId: row.user_id,
        dedupe: `delay-${row.user_id}-${String(row.work_date || "").slice(0, 10)}-${delayKind}-${row.status}`
      });
    }
  }
}

export async function notifyPlanningChanges(user, userIds, { from = "", to = "" } = {}) {
  const actorId = user?.sub || "";
  const ids = [...new Set((userIds || []).filter(Boolean))];
  const start = dayLabel(from);
  const end = dayLabel(to);
  const span = start && end
    ? (start === end ? ` du ${start}` : ` du ${start} au ${end}`)
    : (start ? ` du ${start}` : "");
  for (const recipientId of ids) {
    await notifyRecipient({
      recipientId,
      actorId,
      title: "Planning modifié",
      body: `Votre planning a été mis à jour${span}.`,
      kind: "modification",
      page: "planning",
      subjectUserId: recipientId,
      dedupe: `planning-${recipientId}-${from || ""}-${to || ""}-${Date.now()}`
    });
  }
}
