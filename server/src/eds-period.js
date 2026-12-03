// Une période EDS (clé "début_fin") reste modifiable jusqu'à minuit
// le dernier jour du mois de sa date de fin, heure société (GMT+1 par défaut).
// À partir de minuit, le mois est le suivant et la période est close.

export function edsClockMonth(at = new Date(), offsetMinutes = 60) {
  const shifted = new Date(at.getTime() + Number(offsetMinutes || 0) * 60000);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

export function edsCycleMonth(cycleKey) {
  const end = String(cycleKey || "").split("_").pop() || "";
  return /^\d{4}-\d{2}-\d{2}$/.test(end) ? end.slice(0, 7) : "";
}

export function edsCycleIsClosed(cycleKey, currentMonth) {
  const month = edsCycleMonth(cycleKey);
  if (!month || !/^\d{4}-\d{2}$/.test(String(currentMonth || ""))) return true;
  return month < currentMonth;
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.keys(value).sort().reduce((out, key) => {
      out[key] = canonical(value[key]);
      return out;
    }, {});
  }
  return value ?? null;
}

function sameValue(left, right) {
  return JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
}

export function edsPayrollChangesClosedMonths(previous, next, currentMonth) {
  const before = previous && typeof previous === "object" && !Array.isArray(previous) ? previous : {};
  const after = next && typeof next === "object" && !Array.isArray(next) ? next : {};
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of keys) {
    if (!edsCycleIsClosed(key, currentMonth)) continue;
    if (!sameValue(before[key], after[key])) return true;
  }
  return false;
}
