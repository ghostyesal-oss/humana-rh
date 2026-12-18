import assert from "node:assert/strict";
import test from "node:test";
import {
  assignTtRotation,
  isValidatedLeaveStatus,
  mondayKey,
  monthRotationOffset,
  ttQuotaForDept,
  ttWeekdaysForPerson
} from "../src/tt-rotation.js";

const week = ["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06"];

function kindsFor(assign, id) {
  return week.map((date) => assign[`${id}|${date}`]);
}

test("quotas : R&D 3j, CS/CES 2j", () => {
  assert.equal(ttQuotaForDept("rnd"), 3);
  assert.equal(ttQuotaForDept("cs"), 2);
  assert.equal(ttQuotaForDept("ces"), 2);
});

test("sans règle enregistrée, le quota suit la vacation et non 0", () => {
  const people = [
    { id: "a", dept: "rnd", teleworkDays: null },
    { id: "b", dept: "rnd", teleworkDays: null },
    { id: "c", dept: "rnd", teleworkDays: null },
    { id: "d", dept: "rnd", teleworkDays: null },
    { id: "e", dept: "cs", teleworkDays: null },
    { id: "f", dept: "cs", teleworkDays: null },
    { id: "g", dept: "cs", teleworkDays: null }
  ];
  const assign = assignTtRotation(people, week, { year: 2026, monthIndex: 10 });
  people.filter((person) => person.dept === "rnd").forEach((person) => {
    const tt = kindsFor(assign, person.id).filter((kind) => kind === "TT").length;
    assert.equal(tt, 3, person.id);
  });
  people.filter((person) => person.dept === "cs").forEach((person) => {
    const tt = kindsFor(assign, person.id).filter((kind) => kind === "TT").length;
    assert.equal(tt, 2, person.id);
  });
});

test("règle Aucun : la personne reste sur site toute la semaine", () => {
  const people = [
    { id: "a", dept: "cs", teleworkDays: 0 },
    { id: "b", dept: "cs", teleworkDays: 2 },
    { id: "c", dept: "cs", teleworkDays: 2 }
  ];
  const assign = assignTtRotation(people, week, { year: 2026, monthIndex: 10 });
  assert.equal(kindsFor(assign, "a").filter((kind) => kind === "TT").length, 0);
  assert.equal(kindsFor(assign, "b").filter((kind) => kind === "TT").length, 2);
});

test("la rotation du mois décale le bloc de jours", () => {
  const a = ttWeekdaysForPerson(0, 0, 3);
  const b = ttWeekdaysForPerson(0, 1, 3);
  assert.notDeepEqual(a, b);
  assert.equal(a.length, 3);
  assert.equal(monthRotationOffset(2026, 10) !== monthRotationOffset(2026, 11), true);
});

test("R&D : 3 TT par semaine quand l'équipe le permet", () => {
  const people = [
    { id: "a", dept: "rnd" },
    { id: "b", dept: "rnd" },
    { id: "c", dept: "rnd" },
    { id: "d", dept: "rnd" }
  ];
  const assign = assignTtRotation(people, week, { year: 2026, monthIndex: 10 });
  people.forEach((person) => {
    const tt = kindsFor(assign, person.id).filter((kind) => kind === "TT").length;
    assert.equal(tt, 3);
  });
  week.forEach((date) => {
    const onsite = people.filter((person) => assign[`${person.id}|${date}`] === "PR");
    assert.ok(onsite.length >= 1, `bureau vide le ${date}`);
  });
});

test("petite équipe R&D : le bureau passe avant le quota", () => {
  const people = [
    { id: "a", dept: "rnd" },
    { id: "b", dept: "rnd" },
    { id: "c", dept: "rnd" }
  ];
  const assign = assignTtRotation(people, week, { year: 2026, monthIndex: 10 });
  week.forEach((date) => {
    assert.ok(people.some((person) => assign[`${person.id}|${date}`] === "PR"), date);
  });
  people.forEach((person) => {
    const tt = kindsFor(assign, person.id).filter((kind) => kind === "TT").length;
    assert.ok(tt >= 2 && tt <= 3);
  });
});

test("CS : 2 TT par semaine et bureau non vide", () => {
  const people = [
    { id: "c1", dept: "cs" },
    { id: "c2", dept: "cs" },
    { id: "c3", dept: "cs" }
  ];
  const assign = assignTtRotation(people, week, { year: 2026, monthIndex: 10 });
  people.forEach((person) => {
    const tt = kindsFor(assign, person.id).filter((kind) => kind === "TT").length;
    assert.equal(tt, 2);
  });
  week.forEach((date) => {
    assert.ok(people.some((person) => assign[`${person.id}|${date}`] === "PR"));
  });
});

test("CES : 2 TT par semaine et par collaborateur", () => {
  const people = [
    { id: "e1", dept: "ces" },
    { id: "e2", dept: "ces" },
    { id: "e3", dept: "ces" },
    { id: "e4", dept: "ces" }
  ];
  const assign = assignTtRotation(people, week, { year: 2026, monthIndex: 10 });
  people.forEach((person) => {
    const tt = kindsFor(assign, person.id).filter((kind) => kind === "TT").length;
    assert.equal(tt, 2);
  });
});

test("un lundi d'absence ne réduit pas le quota R&D sur le reste de la semaine", () => {
  const people = [
    { id: "a", dept: "rnd" },
    { id: "b", dept: "rnd" },
    { id: "c", dept: "rnd" },
    { id: "d", dept: "rnd" }
  ];
  const skip = new Set(["a|2026-11-02"]);
  const assign = assignTtRotation(people, week, { year: 2026, monthIndex: 10, skip });
  const tt = week.filter((date) => assign[`a|${date}`] === "TT").length;
  assert.equal(tt, 3);
});

test("2 personnes R&D : le bureau reste occupé même si le quota 3j se chevauche", () => {
  const people = [{ id: "r1", dept: "rnd" }, { id: "r2", dept: "rnd" }];
  const assign = assignTtRotation(people, week, { year: 2026, monthIndex: 10 });
  week.forEach((date) => {
    assert.ok(people.some((person) => assign[`${person.id}|${date}`] === "PR"), date);
  });
});

test("les congés (skip) ne comptent pas comme présence", () => {
  const people = [{ id: "a", dept: "cs" }, { id: "b", dept: "cs" }];
  const skip = new Set(["a|2026-11-02"]);
  const assign = assignTtRotation(people, week, { year: 2026, monthIndex: 10, skip });
  assert.equal(assign["a|2026-11-02"], undefined);
  assert.equal(assign["b|2026-11-02"], "PR");
});

test("récup / CP / déplacement : jours skippés, bureau toujours occupé", () => {
  const people = [
    { id: "a", dept: "cs" },
    { id: "b", dept: "cs" },
    { id: "c", dept: "cs" }
  ];
  const skip = new Set(["a|2026-11-02", "a|2026-11-03", "b|2026-11-02"]);
  const assign = assignTtRotation(people, week, { year: 2026, monthIndex: 10, skip });
  assert.equal(assign["a|2026-11-02"], undefined);
  assert.equal(assign["a|2026-11-03"], undefined);
  assert.equal(assign["b|2026-11-02"], undefined);
  week.forEach((date) => {
    const onsite = people.filter((person) => assign[`${person.id}|${date}`] === "PR");
    assert.ok(onsite.length >= 1, `bureau vide le ${date}`);
  });
});

test("semaine à cheval : un TT du lundi 31 compte pour le quota du mois suivant", () => {
  const people = [
    { id: "a", dept: "rnd" },
    { id: "b", dept: "rnd" },
    { id: "c", dept: "rnd" },
    { id: "d", dept: "rnd" }
  ];
  const september = ["2026-09-01", "2026-09-02", "2026-09-03", "2026-09-04"];
  const assign = assignTtRotation(people, september, {
    year: 2026,
    monthIndex: 8,
    locked: { "a|2026-08-31": "TT" }
  });
  const ttSep = september.filter((date) => assign[`a|${date}`] === "TT").length;
  assert.equal(assign["a|2026-08-31"], "TT");
  assert.equal(ttSep, 2);
});

test("semaine à cheval CS : 1 TT le lundi 31 puis 1 TT le reste de la semaine", () => {
  const people = [
    { id: "c1", dept: "cs" },
    { id: "c2", dept: "cs" },
    { id: "c3", dept: "cs" }
  ];
  const september = ["2026-09-01", "2026-09-02", "2026-09-03", "2026-09-04"];
  const assign = assignTtRotation(people, september, {
    year: 2026,
    monthIndex: 8,
    locked: { "c1|2026-08-31": "TT" }
  });
  const ttSep = september.filter((date) => assign[`c1|${date}`] === "TT").length;
  assert.equal(ttSep, 1);
});

test("chaque semaine du mois a le quota, y compris la semaine à cheval", () => {
  const dates = [];
  const cursor = new Date(2026, 10, 30);
  const end = new Date(2027, 0, 1);
  while (cursor <= end) {
    const weekday = cursor.getDay();
    if (weekday >= 1 && weekday <= 5) {
      const month = String(cursor.getMonth() + 1).padStart(2, "0");
      const day = String(cursor.getDate()).padStart(2, "0");
      dates.push(`${cursor.getFullYear()}-${month}-${day}`);
    }
    cursor.setDate(cursor.getDate() + 1);
  }
  const people = [
    { id: "c1", dept: "cs" },
    { id: "c2", dept: "cs" },
    { id: "c3", dept: "cs" },
    { id: "r1", dept: "rnd" },
    { id: "r2", dept: "rnd" },
    { id: "r3", dept: "rnd" },
    { id: "r4", dept: "rnd" }
  ];
  const assign = assignTtRotation(people, dates, {
    year: 2026,
    monthIndex: 11,
    preferStart: "2026-12-01",
    preferEnd: "2026-12-31"
  });
  const weeks = new Map();
  dates.forEach((date) => {
    const key = mondayKey(date);
    if (!weeks.has(key)) weeks.set(key, []);
    weeks.get(key).push(date);
  });
  people.forEach((person) => {
    const quota = person.dept === "rnd" ? 3 : 2;
    weeks.forEach((weekDates, key) => {
      const tt = weekDates.filter((date) => assign[`${person.id}|${date}`] === "TT").length;
      assert.equal(tt, quota, `${person.id} semaine ${key}`);
      const inside = weekDates.filter((date) => date >= "2026-12-01" && date <= "2026-12-31");
      if (inside.length >= quota) {
        const insideTt = inside.filter((date) => assign[`${person.id}|${date}`] === "TT").length;
        assert.equal(insideTt, quota, `${person.id} dans décembre ${key}`);
      }
    });
  });
});

test("statut congé validé (Validé / Approuve) sans matcher À valider", () => {
  assert.equal(isValidatedLeaveStatus("Validé"), true);
  assert.equal(isValidatedLeaveStatus("Approuve"), true);
  assert.equal(isValidatedLeaveStatus("Approuvé"), true);
  assert.equal(isValidatedLeaveStatus("A valider"), false);
  assert.equal(isValidatedLeaveStatus("A valider — Manager N+1"), false);
  assert.equal(isValidatedLeaveStatus("Refusé"), false);
  assert.equal(isValidatedLeaveStatus("Refuse"), false);
});
