import assert from "node:assert/strict";
import test from "node:test";
import {
  departureDateKey,
  profileAccessClosed,
  profileActiveOnDay,
  profileVisibleInRange
} from "../src/departure-access.js";

test("un départ prévu garde l'accès jusqu'à la veille du lendemain", () => {
  assert.equal(profileAccessClosed({ employment_status: "leaving", left_at: "2026-12-21" }, "2026-12-21"), false);
  assert.equal(profileAccessClosed({ employment_status: "leaving", left_at: "2026-12-22" }, "2026-12-21"), false);
  assert.equal(profileAccessClosed({ employment_status: "active", left_at: null }, "2026-12-21"), false);
});

test("la date de départ passée ferme l'accès même si le statut n'est pas encore à jour", () => {
  assert.equal(profileAccessClosed({ employment_status: "leaving", left_at: "2026-12-20" }, "2026-12-21"), true);
  assert.equal(profileAccessClosed({ employment_status: "active", left_at: "2026-12-20" }, "2026-12-21"), true);
});

test("un profil démissionnaire est fermé", () => {
  assert.equal(profileAccessClosed({ employment_status: "departed", left_at: "2026-12-21" }, "2026-12-21"), true);
  assert.equal(profileAccessClosed({ employment_status: "departed", left_at: null }, "2026-12-21"), true);
});

test("une date Postgres est lue sans décalage de jour", () => {
  assert.equal(departureDateKey(new Date("2026-12-20T00:00:00.000Z")), "2026-12-20");
});

test("planning : départ le 15/12 reste visible en décembre, masqué en janvier", () => {
  const profile = { employment_status: "departed", left_at: "2026-12-15" };
  assert.equal(profileVisibleInRange(profile, { start: "2026-12-01", end: "2026-12-31" }), true);
  assert.equal(profileVisibleInRange(profile, { start: "2026-11-01", end: "2026-11-30" }), true);
  assert.equal(profileVisibleInRange(profile, { start: "2027-01-01", end: "2027-01-31" }), false);
});

test("absentéisme : jours après la date de départ exclus, jour du départ inclus", () => {
  const profile = { left_at: "2026-12-15" };
  assert.equal(profileActiveOnDay(profile, "2026-12-15"), true);
  assert.equal(profileActiveOnDay(profile, "2026-12-16"), false);
  assert.equal(profileActiveOnDay(profile, "2026-12-01"), true);
});
