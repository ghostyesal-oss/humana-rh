import assert from "node:assert/strict";
import test from "node:test";
import { HR_ONLY_PROFILE_FIELDS, redactProfileForReader } from "../src/profile-redact.js";

const teammate = {
  id: "a0000000-0000-4000-8000-000000000001",
  full_name: "Employe A",
  email: "a@example.test",
  module_access: { leave: { read: true } },
  salary: 42000,
  cin_number: "AB123456",
  fixed_gross_salary: 42000,
  birth_date: "1990-01-01",
  personal_email: "perso@example.test"
};

test("hors RH, le profil d'un autre perd salaire, CIN et champs civils", () => {
  const redacted = redactProfileForReader(teammate, { sub: "manager-id" }, false);
  assert.equal(redacted.full_name, "Employe A");
  assert.equal(redacted.email, "a@example.test");
  assert.equal(redacted.module_access, undefined);
  HR_ONLY_PROFILE_FIELDS.forEach((key) => {
    assert.equal(redacted[key], undefined);
  });
});

test("chacun conserve les champs RH de sa propre fiche", () => {
  const own = redactProfileForReader(teammate, { sub: teammate.id }, false);
  assert.equal(own.salary, 42000);
  assert.equal(own.cin_number, "AB123456");
});

test("la RH conserve les champs RH des autres fiches", () => {
  const kept = redactProfileForReader(teammate, { sub: "rh-id" }, true);
  assert.equal(kept.salary, 42000);
  assert.equal(kept.cin_number, "AB123456");
  assert.deepEqual(kept.module_access, { leave: { read: true } });
});
