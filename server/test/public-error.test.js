import assert from "node:assert/strict";
import test from "node:test";
import { publicErrorMessage } from "../src/public-error.js";

test("un message métier reste visible", () => {
  const error = new Error("Accès refusé.");
  error.status = 403;
  assert.equal(publicErrorMessage(error), "Accès refusé.");
});

test("une erreur technique est masquée", () => {
  const error = new Error('column "salary" does not exist');
  assert.equal(publicErrorMessage(error), "Erreur serveur");
});
