import assert from "node:assert/strict";
import test from "node:test";
import { departureDateKey, profileAccessClosed } from "../src/departure-access.js";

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
