import test from "node:test";
import assert from "node:assert/strict";
import {
  companyDayKey,
  companyMidnightAfter,
  companyOffsetFromSetting,
  forgottenOpenSessions
} from "../src/auto-clock-out-rules.js";

test("minuit société GMT+1 tombe à 23h UTC", () => {
  assert.equal(companyOffsetFromSetting("GMT+1"), 60);
  assert.equal(companyOffsetFromSetting("GMT"), 0);
  const midnight = companyMidnightAfter("2026-12-18", 60);
  assert.equal(midnight.toISOString(), "2026-12-18T23:00:00.000Z");
  assert.equal(companyDayKey("2026-12-18T22:59:00.000Z", 60), "2026-12-18");
  assert.equal(companyDayKey(midnight, 60), "2026-12-19");
});

test("une vacation oubliée la veille est à fermer, celle du jour reste ouverte", () => {
  const punches = [
    { punch_type: "in", punched_at: "2026-12-17T07:05:00.000Z" },
    { punch_type: "in", punched_at: "2026-12-18T07:10:00.000Z" }
  ];
  const forgotten = forgottenOpenSessions(punches, "2026-12-18", 60);
  assert.equal(forgotten.length, 1);
  assert.equal(forgotten[0].dayKey, "2026-12-17");
});

test("une sortie déjà posée ne rouvre pas la journée", () => {
  const punches = [
    { punch_type: "in", punched_at: "2026-12-17T07:05:00.000Z" },
    { punch_type: "out", punched_at: "2026-12-17T23:00:00.000Z" }
  ];
  assert.equal(forgottenOpenSessions(punches, "2026-12-18", 60).length, 0);
});

test("une pause encore ouverte la veille est signalée", () => {
  const punches = [
    { punch_type: "in", punched_at: "2026-12-17T07:05:00.000Z" },
    { punch_type: "break_start", punched_at: "2026-12-17T11:00:00.000Z" }
  ];
  const forgotten = forgottenOpenSessions(punches, "2026-12-18", 60);
  assert.equal(forgotten.length, 1);
  assert.equal(forgotten[0].lastType, "break_start");
});
