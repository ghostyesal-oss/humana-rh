export function companyOffsetFromSetting(raw) {
  const label = typeof raw === "string" ? raw : raw?.id || raw?.timezone || "";
  return label === "GMT" ? 0 : 60;
}

export function companyDayKey(value, offsetMinutes) {
  const instant = value instanceof Date ? value : new Date(value);
  const shifted = new Date(instant.getTime() + offsetMinutes * 60000);
  return shifted.toISOString().slice(0, 10);
}

export function companyMidnightAfter(dayKey, offsetMinutes) {
  const [year, month, day] = String(dayKey || "").split("-").map(Number);
  if (![year, month, day].every((part) => Number.isFinite(part))) return null;
  const utc = Date.UTC(year, month - 1, day + 1, 0, 0, 0) - offsetMinutes * 60000;
  return new Date(utc);
}

export function forgottenOpenSessions(punches, todayKey, offsetMinutes) {
  const sorted = [...(punches || [])].sort((left, right) => new Date(left.punched_at) - new Date(right.punched_at));
  const forgotten = [];
  let open = null;

  const rememberIfPast = () => {
    if (!open) return;
    const dayKey = companyDayKey(open.startedAt, offsetMinutes);
    if (dayKey && dayKey < todayKey) forgotten.push({ ...open, dayKey });
    open = null;
  };

  sorted.forEach((punch) => {
    const type = String(punch.punch_type || punch.type || "");
    if (type === "in") {
      rememberIfPast();
      open = { startedAt: punch.punched_at, lastType: "in" };
      return;
    }
    if (!open) return;
    if (type === "out") {
      open = null;
      return;
    }
    if (type === "break_start" || type === "break_end" || type === "status_change") {
      open.lastType = type;
    }
  });
  rememberIfPast();
  return forgotten;
}
