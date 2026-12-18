const LIMITS = Object.freeze({
  leave_requests: { motif: 400, comment: 400 },
  attestation_requests: { reason: 400 },
  salary_advance_requests: { reason: 400 },
  punch_corrections: { reason: 400, motif: 400 },
  overtime_requests: { reason: 400 },
  activity_entries: { comment: 400, category: 80 },
  planning_entries: { note: 240 },
  company_events: { title: 140, location: 180, description: 2000 },
  hr_documents: { title: 140, description: 500, category: 80 },
  director_presence: { destination: 80 }
});

function refuse(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

export function assertTextLimits(table, row) {
  const limits = LIMITS[table];
  if (!limits || !row || typeof row !== "object") return;
  for (const [field, max] of Object.entries(limits)) {
    if (!Object.prototype.hasOwnProperty.call(row, field) || row[field] == null) continue;
    const text = String(row[field]);
    if (text.length > max) {
      throw refuse(`Le texte dépasse ${max} caractères.`);
    }
  }
}
