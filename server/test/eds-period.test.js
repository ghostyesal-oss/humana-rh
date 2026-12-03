import assert from "node:assert/strict";
import test from "node:test";
import {
  edsClockMonth,
  edsCycleIsClosed,
  edsPayrollChangesClosedMonths
} from "../src/eds-period.js";

const NOVEMBER = "2026-10-21_2026-11-20";
const DECEMBER = "2026-11-21_2026-12-20";

test("le mois civil bascule à minuit GMT+1", () => {
  assert.equal(edsClockMonth(new Date("2026-12-31T22:59:00Z"), 60), "2026-12");
  assert.equal(edsClockMonth(new Date("2026-12-31T23:00:00Z"), 60), "2027-01");
});

test("en décembre, novembre est clos et décembre reste ouvert", () => {
  assert.equal(edsCycleIsClosed(NOVEMBER, "2026-12"), true);
  assert.equal(edsCycleIsClosed(DECEMBER, "2026-12"), false);
});

test("enregistrer décembre ne touche pas novembre, le modifier est refusé", () => {
  const previous = {
    [NOVEMBER]: { "u-1": { prime: "10" } },
    [DECEMBER]: { "u-1": { prime: "5" } }
  };
  const kept = {
    ...previous,
    [DECEMBER]: { "u-1": { prime: "8" } }
  };
  const changed = {
    ...previous,
    [NOVEMBER]: { "u-1": { prime: "99" } }
  };
  assert.equal(edsPayrollChangesClosedMonths(previous, kept, "2026-12"), false);
  assert.equal(edsPayrollChangesClosedMonths(previous, changed, "2026-12"), true);
  assert.equal(edsPayrollChangesClosedMonths(previous, { [DECEMBER]: previous[DECEMBER] }, "2026-12"), true);
});
