import assert from "node:assert/strict";
import test from "node:test";
import { assertTextLimits } from "../src/text-limits.js";

test("un motif trop long est refusé", () => {
  assert.throws(
    () => assertTextLimits("attestation_requests", { reason: "a".repeat(401) }),
    /400 caractères/
  );
});

test("un motif dans la limite est accepté", () => {
  assert.doesNotThrow(() => assertTextLimits("leave_requests", { comment: "Départ anticipé" }));
});
