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
