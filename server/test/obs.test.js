import assert from "node:assert/strict";
import test from "node:test";
import {
  activeUsersList,
  buildHealth,
  companyDayKey,
  dailyActiveCount,
  noteActiveUser,
  setDailyActiveRecorder,
  noteRequest,
  percentile,
  prometheusMetrics,
  resolveModule,
  shouldSkipAccessLog
} from "../src/obs.js";

test("percentile p50 / p95", () => {
  const samples = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
  assert.equal(percentile(samples, 50), 50);
  assert.equal(percentile(samples, 95), 100);
  assert.equal(percentile([], 50), 0);
});

test("le health OK n'encombre pas les logs d'accès", () => {
  assert.equal(shouldSkipAccessLog({ method: "GET", originalUrl: "/api/health" }, 200), true);
  assert.equal(shouldSkipAccessLog({ method: "GET", originalUrl: "/api/health" }, 503), false);
  assert.equal(shouldSkipAccessLog({ method: "POST", originalUrl: "/api/db" }, 200), false);
});

test("le module vient de la page, sinon de la table", () => {
  assert.equal(resolveModule({
    headers: { "x-humana-module": "planning" },
    originalUrl: "/api/db",
    body: { table: "time_punches" }
  }), "planning");
  assert.equal(resolveModule({
    headers: {},
    originalUrl: "/api/db",
    body: { table: "leave_requests" }
  }), "leave");
  assert.equal(resolveModule({
    headers: { "x-humana-module": "inconnu" },
    originalUrl: "/api/health"
  }), "");
  assert.equal(resolveModule({ headers: {}, originalUrl: "/api/auth/session" }), "");
});

test("les métriques module restent bornées aux modules connus", () => {
  noteRequest(200, 40, { module: "planning", userId: "u-test" });
  noteRequest(500, 80, { module: "planning", userId: "u-test" });
  noteRequest(200, 10, { module: "pas-un-module", userId: "u-test" });
  const text = prometheusMetrics();
  assert.match(text, /humana_module_requetes_total\{module="planning",libelle="Planning"\} /);
  assert.match(text, /humana_module_erreurs_5xx_total\{module="planning",libelle="Planning"\} /);
  assert.doesNotMatch(text, /module="pas-un-module"/);
});

test("la liste des connectés garde le module et la fenêtre 5 min", () => {
  noteActiveUser("user-planning", "planning");
  const rows = activeUsersList();
  const found = rows.find((row) => row.id === "user-planning");
  assert.equal(found?.module, "planning");
  assert.equal(found?.moduleLabel, "Planning");
  assert.equal(
    activeUsersList(5 * 60_000, Date.now() + 6 * 60_000).some((row) => row.id === "user-planning"),
    false
  );
});

test("le total du jour compte chaque compte une seule fois", async () => {
  const recorded = [];
  setDailyActiveRecorder((id, day) => recorded.push([id, day]));
  const before = dailyActiveCount();
  noteActiveUser("user-jour-a", "planning");
  noteActiveUser("user-jour-a", "journal");
  noteActiveUser("user-jour-b");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(dailyActiveCount(), before + 2);
  assert.deepEqual(recorded, [["user-jour-a", companyDayKey()], ["user-jour-b", companyDayKey()]]);
  assert.equal(dailyActiveCount(Date.now() + 2 * 24 * 3600_000), 0);
  setDailyActiveRecorder(null);
});

test("health : db ok vs timeout", async () => {
  const ok = await buildHealth(async () => true);
  assert.equal(ok.ok, true);
  assert.equal(ok.db, "ok");
  assert.equal(typeof ok.uptimeSec, "number");
  assert.equal(typeof ok.requests, "number");

  const bad = await buildHealth(async () => {
    throw new Error("down");
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.db, "error");
});
