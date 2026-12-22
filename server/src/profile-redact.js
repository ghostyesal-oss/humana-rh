export const HR_ONLY_PROFILE_FIELDS = [
  "birth_date", "birth_country", "birth_region", "birth_town_id", "birth_place",
  "nationality", "marital_status", "gender", "identification_no", "identification_expires_at",
  "document_type", "cin_number", "address", "city", "address_country", "personal_email",
  "contract_type", "seniority_date", "job_category", "fixed_gross_salary", "variable_gross_salary",
  "cnss_number", "mutuelle_number", "record_modified_at", "treatment_name", "org_unit_name",
  "employee_age", "cin_expires_at", "product_line", "salary", "remuneration_base", "remuneration_base_name"
];

export function redactProfileForReader(profile, user, hrReader) {
  if (!profile) return profile;
  if (hrReader) return profile;
  if (String(profile.id || "") === String(user?.sub || "")) return profile;
  const copy = { ...profile };
  delete copy.module_access;
  HR_ONLY_PROFILE_FIELDS.forEach((key) => {
    delete copy[key];
  });
  return copy;
}
