export function departureDateKey(value) {
  if (value == null || value === "") return "";
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const year = value.getUTCFullYear();
    const month = String(value.getUTCMonth() + 1).padStart(2, "0");
    const day = String(value.getUTCDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }
  const text = String(value).trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : "";
}

export function profileAccessClosed(profile, todayKey) {
  if (!profile) return false;
  const status = String(profile.employment_status || "active").trim().toLowerCase();
  if (status === "departed") return true;
  const left = departureDateKey(profile.left_at);
  return Boolean(left && todayKey && left < String(todayKey));
}

/** Collaborateur encore actif ce jour-là (départ inclus). */
export function profileActiveOnDay(profile, dayKey) {
  if (!profile) return false;
  const day = departureDateKey(dayKey);
  if (!day) return false;
  const hired = departureDateKey(profile.hired_at);
  if (hired && day < hired) return false;
  const left = departureDateKey(profile.left_at);
  if (left && day > left) return false;
  return true;
}

/**
 * Visible sur une période planning / KPI :
 * départ le 15/12 → visible en décembre et avant, masqué dès janvier.
 */
export function profileVisibleInRange(profile, range) {
  if (!profile) return false;
  const start = departureDateKey(range?.start);
  const end = departureDateKey(range?.end);
  const left = departureDateKey(profile.left_at);
  if (left) {
    if (start && left < start) return false;
  } else if (String(profile.employment_status || "active").trim().toLowerCase() === "departed") {
    return false;
  }
  const hired = departureDateKey(profile.hired_at);
  if (hired && end && hired > end) return false;
  return true;
}
