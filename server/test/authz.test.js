import assert from "node:assert/strict";
import test from "node:test";
import { adminQuery, withUser } from "../src/db.js";
import { bumpSessionEpoch } from "../src/auth.js";
import { runMigrations } from "../src/migrate.js";
import { runQuery } from "../src/query.js";
import { runRpc } from "../src/rpc.js";
import { assertCanReadStorage } from "../src/storage.js";

const A = "a0000000-0000-4000-8000-000000000001";
const B = "a0000000-0000-4000-8000-000000000002";
const M = "a0000000-0000-4000-8000-000000000003";
const AD = "a0000000-0000-4000-8000-000000000004";
const LEAVE_A = "b0000000-0000-4000-8000-000000000001";
const ATT_A = "b0000000-0000-4000-8000-000000000011";
const ADV_A = "b0000000-0000-4000-8000-000000000012";
const PAY_B = "c0000000-0000-4000-8000-000000000002";
const PUNCH_A = "d0000000-0000-4000-8000-000000000001";
const DOC = "e0000000-0000-4000-8000-000000000001";
const DOC_ADMIN = "e0000000-0000-4000-8000-000000000002";
const EVT_ADMIN = "f0000000-0000-4000-8000-000000000001";
const EVT_MGR = "f0000000-0000-4000-8000-000000000002";

const empA = { sub: A, role: "employee", email: "emp-a@authz.test" };
const empB = { sub: B, role: "employee", email: "emp-b@authz.test" };
const mgr = { sub: M, role: "manager", email: "mgr@authz.test" };
const admin = { sub: AD, role: "admin", email: "admin@authz.test" };

async function reset() {
  await adminQuery("delete from public.delay_reviews where user_id = any($1::uuid[])", [[A, B, M, AD]]);
  await adminQuery("delete from public.planning_entries where user_id = any($1::uuid[])", [[A, B, M, AD]]);
  await adminQuery("delete from public.audit_log where actor_email like '%@authz.test'");
  await adminQuery("delete from public.payslips where id = $1", [PAY_B]);
  await adminQuery("delete from public.leave_requests where id = $1", [LEAVE_A]);
  await adminQuery("delete from public.attestation_requests where id = $1", [ATT_A]);
  await adminQuery("delete from public.salary_advance_requests where id = $1", [ADV_A]);
  await adminQuery("delete from public.time_punches where id = $1", [PUNCH_A]);
  await adminQuery("delete from public.hr_documents where id = any($1::uuid[])", [[DOC, DOC_ADMIN]]);
  await adminQuery("delete from public.company_events where id = any($1::uuid[])", [[EVT_ADMIN, EVT_MGR]]);
  await adminQuery("delete from public.app_settings where key in ('studio_creators', 'nav_visibility', 'company_timezone', 'gta_shifts')");
  await adminQuery("delete from public.profiles where matricule = any($1::text[])", [["20999", "21001", "21002"]]);
  await adminQuery("delete from public.profiles where id = any($1::uuid[])", [[A, B, M, AD]]);
}

async function seed() {
  await adminQuery(
    `insert into public.profiles (id, email, full_name, role, manager_id, matricule)
     values
       ($1, $2, 'Admin Test', 'admin', null, '20001'),
       ($3, $4, 'Manager Test', 'manager', $1, '20002'),
       ($5, $6, 'Employe A', 'employee', $3, '20812'),
       ($7, $8, 'Employe B', 'employee', $3, '20811')`,
    [AD, admin.email, M, mgr.email, A, empA.email, B, empB.email]
  );
  await adminQuery(
    `insert into public.leave_requests (id, user_id, leave_type, status, start_date, end_date, days)
     values ($1, $2, 'CP', 'A valider', current_date, current_date, 1)`,
    [LEAVE_A, A]
  );
  await adminQuery(
    `insert into public.attestation_requests (id, user_id, document_type, reason, status)
     values ($1, $2, 'Attestation employeur', 'Dossier de location', 'A valider')`,
    [ATT_A, A]
  );
  await adminQuery(
    `insert into public.salary_advance_requests (id, user_id, amount, reason, status)
     values ($1, $2, 1500, 'Urgence familiale', 'A valider')`,
    [ADV_A, A]
  );
  await adminQuery(
    `insert into public.payslips (id, user_id, period_year, period_month, period_label)
     values ($1, $2, 2026, 1, 'Janvier 2026')`,
    [PAY_B, B]
  );
  await adminQuery(
    `insert into public.time_punches (id, user_id, punch_type, punched_at)
     values ($1, $2, 'in', now())`,
    [PUNCH_A, A]
  );
  await adminQuery(
    `insert into public.hr_documents (id, title, visibility, storage_path)
     values
       ($1, 'Note interne', 'all', 'notes/all.pdf'),
       ($2, 'Note admin', 'admins', 'notes/admin.pdf')`,
    [DOC, DOC_ADMIN]
  );
  await adminQuery(
    `insert into public.company_events (id, title, starts_at, visibility, poster_path)
     values
       ($1, 'Comité', now() + interval '1 day', 'admins', 'posters/admin.png'),
       ($2, 'Briefing managers', now() + interval '2 day', 'managers', 'posters/mgr.png')`,
    [EVT_ADMIN, EVT_MGR]
  );
  await adminQuery(
    `update public.payslips set storage_path = 'payslips/' || user_id::text || '/slip.pdf' where id = $1`,
    [PAY_B]
  );
  await adminQuery(
    `insert into public.app_settings (key, value) values
       ('studio_creators', $1::jsonb),
       ('nav_visibility', '{}'::jsonb),
       ('company_timezone', '"GMT+1"'::jsonb)
     on conflict (key) do update set value = excluded.value`,
    [JSON.stringify([admin.email])]
  );
}

test("authz: salarié, manager, admin", async (t) => {
  if (!process.env.DATABASE_URL || !process.env.APP_DATABASE_URL) {
    t.skip("DATABASE_URL / APP_DATABASE_URL requis");
    return;
  }
  await runMigrations();
  await reset();
  await seed();
  t.after(async () => {
    await reset();
  });

  await t.test("RLS: un salarié ne lit pas le bulletin d'un autre", async () => {
    await withUser(empA, async (client) => {
      const { rows } = await client.query("select * from public.payslips where user_id = $1", [B]);
      assert.equal(rows.length, 0);
    });
  });

  await t.test("API: un salarié ne lit pas le bulletin d'un autre", async () => {
    const result = await runQuery(empA, {
      table: "payslips",
      op: "select",
      filters: [{ op: "eq", column: "user_id", value: B }]
    });
    assert.equal((result.data || []).length, 0);
  });

  await t.test("journal: consultation de bulletin horodatée", async () => {
    await runQuery(empB, {
      table: "payslips",
      op: "select",
      filters: [{ op: "eq", column: "user_id", value: B }]
    });
    const { rows } = await adminQuery(
      `select * from public.audit_log
       where action = 'payslip.read' and actor_id = $1
       order by at desc limit 1`,
      [B]
    );
    assert.equal(rows.length, 1);
    assert.ok(rows[0].at);
  });

  await t.test("API+RLS: un salarié ne valide pas sa propre demande", async () => {
    await assert.rejects(
      () => runQuery(empA, {
        table: "leave_requests",
        op: "update",
        filters: [{ op: "eq", column: "id", value: LEAVE_A }],
        payload: { status: "Validé" }
      }),
      (error) => error.status === 403 || /refus/i.test(error.message)
    );
    await withUser(empA, async (client) => {
      await assert.rejects(
        () => client.query("update public.leave_requests set status = 'Validé' where id = $1", [LEAVE_A])
      );
    });
    const { rows } = await adminQuery("select status from public.leave_requests where id = $1", [LEAVE_A]);
    assert.match(String(rows[0].status), /a valider/i);
  });

  await t.test("API: un salarié ne modifie pas un pointage", async () => {
    await assert.rejects(
      () => runQuery(empA, {
        table: "time_punches",
        op: "update",
        filters: [{ op: "eq", column: "id", value: PUNCH_A }],
        payload: { punch_type: "out" }
      }),
      (error) => error.status === 403
    );
  });

  await t.test("API: le manager ne rectifie pas l'heure d'un N-1", async () => {
    const before = await adminQuery("select punched_at from public.time_punches where id = $1", [PUNCH_A]);
    await assert.rejects(
      () => runQuery(mgr, {
        table: "time_punches",
        op: "update",
        filters: [{ op: "eq", column: "id", value: PUNCH_A }],
        payload: { punched_at: "2026-09-15T07:00:00.000Z" }
      }),
      (error) => error.status === 403
    );
    const { rows } = await adminQuery("select punched_at from public.time_punches where id = $1", [PUNCH_A]);
    assert.equal(new Date(rows[0].punched_at).toISOString(), new Date(before.rows[0].punched_at).toISOString());
  });

  await t.test("API: un salarié ne lit pas les pointages d'un autre", async () => {
    const result = await runQuery(empB, {
      table: "time_punches",
      op: "select",
      filters: [{ op: "eq", column: "user_id", value: A }]
    });
    assert.equal((result.data || []).length, 0);
  });

  await t.test("API: le manager valide la demande de son N-1, pas la sienne", async () => {
    const ok = await runQuery(mgr, {
      table: "leave_requests",
      op: "update",
      filters: [{ op: "eq", column: "id", value: LEAVE_A }],
      payload: { status: "Validé" }
    });
    assert.equal(ok.data[0].status, "Validé");
    await adminQuery("update public.leave_requests set status = 'A valider' where id = $1", [LEAVE_A]);

    const own = await adminQuery(
      `insert into public.leave_requests (user_id, leave_type, status, start_date, end_date, days)
       values ($1, 'CP', 'A valider', current_date, current_date, 1) returning id`,
      [M]
    );
    const ownId = own.rows[0].id;
    await assert.rejects(
      () => runQuery(mgr, {
        table: "leave_requests",
        op: "update",
        filters: [{ op: "eq", column: "id", value: ownId }],
        payload: { status: "Validé" }
      }),
      (error) => error.status === 403
    );
    await adminQuery("delete from public.leave_requests where id = $1", [ownId]);
  });

  await t.test("API: le manager lit les demandes RH de son équipe, sans les valider", async () => {
    const prevNow = process.env.SALARY_ADVANCE_NOW;
    process.env.SALARY_ADVANCE_NOW = "2026-10-03T10:00:00Z";
    await adminQuery("update public.profiles set hired_at = '2020-01-01' where id = $1", [M]);
    await adminQuery(
      `insert into public.app_settings (key, value)
       values ('eds_payroll', $1::jsonb)
       on conflict (key) do update set value = excluded.value`,
      [JSON.stringify({ "2026-09-01_2026-09-30": { [M]: { salaireNet: "10000" } } })]
    );
    const seen = await runQuery(mgr, {
      table: "attestation_requests",
      op: "select",
      filters: [{ op: "eq", column: "id", value: ATT_A }]
    });
    assert.equal(seen.data?.[0]?.id, ATT_A);

    const own = await runQuery(mgr, {
      table: "salary_advance_requests",
      op: "insert",
      payload: { amount: 800, reason: "Demande manager", status: "A valider" }
    });
    assert.equal(own.data?.[0]?.user_id, M);
    assert.match(String(own.data?.[0]?.status || ""), /a valider/i);

    await assert.rejects(
      () => runQuery(mgr, {
        table: "attestation_requests",
        op: "update",
        filters: [{ op: "eq", column: "id", value: ATT_A }],
        payload: { status: "Approuve" }
      }),
      (error) => error.status === 403
    );
    await assert.rejects(
      () => runQuery(mgr, {
        table: "salary_advance_requests",
        op: "update",
        filters: [{ op: "eq", column: "id", value: ADV_A }],
        payload: { status: "Refuse" }
      }),
      (error) => error.status === 403
    );

    const approved = await runQuery(admin, {
      table: "attestation_requests",
      op: "update",
      filters: [{ op: "eq", column: "id", value: ATT_A }],
      payload: { status: "Approuve" }
    });
    assert.equal(approved.data[0].status, "Approuve");
    await adminQuery("update public.attestation_requests set status = 'A valider' where id = $1", [ATT_A]);
    await adminQuery("delete from public.salary_advance_requests where user_id = $1", [M]);
    if (prevNow == null) delete process.env.SALARY_ADVANCE_NOW;
    else process.env.SALARY_ADVANCE_NOW = prevNow;
  });

  await t.test("API: l'admin lit tous les bulletins", async () => {
    const result = await runQuery(admin, { table: "payslips", op: "select" });
    assert.ok((result.data || []).some((row) => row.id === PAY_B));
  });

  await t.test("journal: changement de rôle", async () => {
    const before = await adminQuery(
      "select count(*)::int as n from public.audit_log where action = 'role.change' and target_id = $1",
      [A]
    );
    await runQuery(admin, {
      table: "profiles",
      op: "update",
      filters: [{ op: "eq", column: "id", value: A }],
      payload: { role: "manager" }
    });
    const after = await adminQuery(
      "select count(*)::int as n from public.audit_log where action = 'role.change' and target_id = $1",
      [A]
    );
    assert.ok(after.rows[0].n > before.rows[0].n);
    await runQuery(admin, {
      table: "profiles",
      op: "update",
      filters: [{ op: "eq", column: "id", value: A }],
      payload: { role: "employee" }
    });
  });

  await t.test("API+RLS: un salarié ne change pas son rôle", async () => {
    await assert.rejects(
      () => runQuery(empA, {
        table: "profiles",
        op: "update",
        filters: [{ op: "eq", column: "id", value: A }],
        payload: { role: "admin" }
      }),
      (error) => error.status === 403
    );
    await withUser(empA, async (client) => {
      await assert.rejects(
        () => client.query("update public.profiles set role = 'admin' where id = $1", [A])
      );
    });
  });

  await t.test("API: un manager ne lit pas le salaire via le profil imbriqué", async () => {
    await adminQuery(
      "update public.profiles set salary = 42000, cin_number = 'AB123456', fixed_gross_salary = 42000 where id = $1",
      [A]
    );
    const nested = await runQuery(mgr, {
      table: "time_punches",
      op: "select",
      select: "id, user_id, profiles(full_name, email, salary, cin_number, fixed_gross_salary, birth_date)",
      filters: [{ op: "eq", column: "id", value: PUNCH_A }]
    });
    const embedded = nested.data?.[0]?.profiles;
    assert.equal(embedded?.full_name, "Employe A");
    assert.equal(embedded?.salary, undefined);
    assert.equal(embedded?.cin_number, undefined);
    assert.equal(embedded?.fixed_gross_salary, undefined);
    assert.equal(embedded?.birth_date, undefined);

    const direct = await runQuery(mgr, {
      table: "profiles",
      op: "select",
      select: "id, full_name, salary, cin_number, fixed_gross_salary",
      filters: [{ op: "eq", column: "id", value: A }]
    });
    assert.equal(direct.data?.[0]?.full_name, "Employe A");
    assert.equal(direct.data?.[0]?.salary, undefined);
    assert.equal(direct.data?.[0]?.cin_number, undefined);

    const asHr = await runQuery(admin, {
      table: "time_punches",
      op: "select",
      select: "id, profiles(salary, cin_number)",
      filters: [{ op: "eq", column: "id", value: PUNCH_A }]
    });
    assert.equal(Number(asHr.data?.[0]?.profiles?.salary), 42000);
    assert.equal(asHr.data?.[0]?.profiles?.cin_number, "AB123456");
  });

  await t.test("API+RLS: un manager ne modifie pas le profil RH de son N-1", async () => {
    await assert.rejects(
      () => runQuery(mgr, {
        table: "profiles",
        op: "update",
        filters: [{ op: "eq", column: "id", value: A }],
        payload: { job_title: "Hacked", leave_balance_cp: 99 }
      }),
      (error) => error.status === 403
    );
    await withUser(mgr, async (client) => {
      await assert.rejects(
        () => client.query("update public.profiles set job_title = 'Hacked' where id = $1", [A])
      );
    });
    const { rows } = await adminQuery("select job_title, leave_balance_cp from public.profiles where id = $1", [A]);
    assert.notEqual(rows[0].job_title, "Hacked");
  });

  await t.test("API: un manager peut modifier son propre nom", async () => {
    const result = await runQuery(mgr, {
      table: "profiles",
      op: "update",
      filters: [{ op: "eq", column: "id", value: M }],
      payload: { full_name: "Manager Maj" }
    });
    assert.equal(result.data[0].full_name, "Manager Maj");
    await adminQuery("update public.profiles set full_name = 'Manager Test' where id = $1", [M]);
  });

  await t.test("API+RLS: un salarié ne lit pas studio_creators", async () => {
    const result = await runQuery(empA, { table: "app_settings", op: "select" });
    const keys = (result.data || []).map((row) => row.key);
    assert.equal(keys.includes("studio_creators"), false);
    assert.ok(keys.includes("nav_visibility") || keys.includes("company_timezone"));
    await withUser(empA, async (client) => {
      const hidden = await client.query("select key from public.app_settings where key = 'studio_creators'");
      assert.equal(hidden.rows.length, 0);
    });
  });

  await t.test("API: l'admin lit studio_creators", async () => {
    const result = await runQuery(admin, {
      table: "app_settings",
      op: "select",
      filters: [{ op: "eq", column: "key", value: "studio_creators" }]
    });
    assert.equal((result.data || []).length, 1);
  });

  await t.test("API+RLS: un salarié ne voit pas un document admin", async () => {
    const result = await runQuery(empA, { table: "hr_documents", op: "select" });
    const ids = (result.data || []).map((row) => row.id);
    assert.ok(ids.includes(DOC));
    assert.equal(ids.includes(DOC_ADMIN), false);
  });

  await t.test("API+RLS: un salarié ne voit pas un événement managers/admins", async () => {
    const result = await runQuery(empA, { table: "company_events", op: "select" });
    const ids = (result.data || []).map((row) => row.id);
    assert.equal(ids.includes(EVT_ADMIN), false);
    assert.equal(ids.includes(EVT_MGR), false);
  });

  await t.test("API: un manager voit les événements managers, pas admins", async () => {
    const result = await runQuery(mgr, { table: "company_events", op: "select" });
    const ids = (result.data || []).map((row) => row.id);
    assert.equal(ids.includes(EVT_MGR), true);
    assert.equal(ids.includes(EVT_ADMIN), false);
  });

  await t.test("stockage: un salarié ne lit pas le bulletin ou l'affiche d'un autre", async () => {
    await assert.rejects(
      () => assertCanReadStorage(empA, "hr-documents", `payslips/${B}/slip.pdf`),
      (error) => error.status === 404
    );
    await assert.rejects(
      () => assertCanReadStorage(empA, "event-posters", "posters/admin.png"),
      (error) => error.status === 404
    );
    await assert.rejects(
      () => assertCanReadStorage(empA, "hr-documents", "notes/admin.pdf"),
      (error) => error.status === 404
    );
    await assert.rejects(
      () => assertCanReadStorage(admin, "hr-documents", "notes/orphan-not-in-db.pdf"),
      (error) => error.status === 404
    );
    assert.equal(await assertCanReadStorage(admin, "hr-documents", "notes/admin.pdf"), "notes/admin.pdf");
  });

  await t.test("index phase 2.3 présents", async () => {
    const { rows } = await adminQuery(`
      select indexname from pg_indexes
      where schemaname = 'public'
        and indexname in (
          'time_punches_user_id_punched_at_desc_idx',
          'hr_documents_storage_path_idx',
          'leave_requests_user_status_created_idx'
        )
    `);
    assert.equal(rows.length, 3);
  });

  await t.test("API+RLS: un salarié ne voit que son périmètre dans l'annuaire", async () => {
    const result = await runQuery(empA, { table: "profiles_directory", op: "select" });
    const ids = (result.data || []).map((row) => row.id);
    assert.ok(ids.includes(A));
    assert.ok(ids.includes(M));
    assert.ok(ids.includes(AD));
    assert.equal(ids.includes(B), false);
    await withUser(empA, async (client) => {
      const { rows } = await client.query("select id from public.profiles_directory");
      const viewIds = rows.map((row) => row.id);
      assert.ok(viewIds.includes(A));
      assert.ok(viewIds.includes(M));
      assert.ok(viewIds.includes(AD));
      assert.equal(viewIds.includes(B), false);
    });
  });

  await t.test("API: punch_date est dérivée de punched_at", async () => {
    const result = await runQuery(empA, {
      table: "time_punches",
      op: "insert",
      payload: {
        punch_type: "in",
        punch_date: "2020-01-01",
        punched_at: "2020-01-01T08:00:00.000Z"
      }
    });
    const row = Array.isArray(result.data) ? result.data[0] : result.data;
    const stored = String(row.punch_date).slice(0, 10);
    assert.notEqual(stored, "2020-01-01");
    const todayParis = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/Paris" });
    assert.equal(stored, todayParis);
    await adminQuery("delete from public.time_punches where id = $1", [row.id]);
  });

  await t.test("API: upsert d'une demande d'autrui refusé", async () => {
    await assert.rejects(
      () => runQuery(empB, {
        table: "leave_requests",
        op: "upsert",
        onConflict: "id",
        payload: {
          id: LEAVE_A,
          user_id: B,
          leave_type: "CP",
          status: "A valider",
          start_date: "2026-09-25",
          end_date: "2026-09-25",
          days: 1
        }
      }),
      (error) => error.status === 403
    );
    const { rows } = await adminQuery("select user_id from public.leave_requests where id = $1", [LEAVE_A]);
    assert.equal(rows[0].user_id, A);
  });

  await t.test("planning: import manager ok, salarié hors périmètre refusé", async () => {
    const payload = {
      replace_from: "2026-09-13",
      replace_to: "2026-09-13",
      replace_user_ids: [A],
      entries: [{
        user_id: A,
        work_date: "2026-09-13",
        slot: 1,
        kind: "PR",
        hours: 0,
        matricule: "20812",
        source: "import"
      }]
    };
    const imported = await runRpc(mgr, "import_planning_entries", payload);
    assert.equal(imported.error, null);
    assert.equal(imported.data.imported, 1);

    const own = await runQuery(empA, {
      table: "planning_entries",
      op: "select",
      filters: [{ op: "eq", column: "user_id", value: A }]
    });
    assert.equal((own.data || []).length, 1);
    assert.equal(own.data[0].matricule, "20812");

    const other = await runQuery(empB, {
      table: "planning_entries",
      op: "select",
      filters: [{ op: "eq", column: "user_id", value: A }]
    });
    assert.equal((other.data || []).length, 0);

    await assert.rejects(
      () => runRpc(empB, "import_planning_entries", payload),
      (error) => error.status === 403
    );
    await assert.rejects(
      () => runQuery(mgr, {
        table: "planning_entries",
        op: "insert",
        payload: { user_id: A, work_date: "2026-09-14", slot: 1, kind: "PR", hours: 8 }
      }),
      (error) => error.status === 403
    );
  });

  await t.test("employés: import admin ok, salarié refusé", async () => {
    await assert.rejects(
      () => runRpc(empA, "import_employees", {
        employees: [{ matricule: "20999", full_name: "Test Import", role: "employee" }]
      }),
      (error) => error.status === 403
    );
    const result = await runRpc(admin, "import_employees", {
      employees: [{
        matricule: "20999",
        full_name: "Import planning",
        job_title: "Agent",
        department: "CS",
        role: "employee",
        shift_code: "cs",
        leave_grade: "employee",
        manager_matricule: "20812"
      }]
    });
    assert.equal(result.error, null);
    assert.equal(result.data.created, 1);
    const { rows } = await adminQuery(
      "select full_name, manager_id, matricule from public.profiles where matricule = $1",
      ["20999"]
    );
    assert.equal(rows[0].full_name, "Import planning");
    assert.equal(rows[0].manager_id, A);
    const padded = await runRpc(admin, "import_employees", {
      employees: [
        { matricule: "0020812", full_name: "Employe A", role: "employee" },
        { matricule: "21001", full_name: "FANOUI Charaf Eddine", role: "employee", manager_name: "JANATI Yousra" },
        { matricule: "21002", full_name: "JANATI Yousra", role: "manager" }
      ]
    });
    assert.equal(padded.error, null);
    assert.equal(padded.data.created, 2);
    assert.ok(padded.data.updated >= 1);
    assert.ok(padded.data.total >= 6);
    const linked = await adminQuery(
      "select manager_id from public.profiles where matricule = $1",
      ["21001"]
    );
    const janati = await adminQuery("select id from public.profiles where matricule = $1", ["21002"]);
    assert.equal(linked.rows[0].manager_id, janati.rows[0].id);
    await adminQuery("delete from public.profiles where matricule = any($1::text[])", [["20999", "21001", "21002"]]);
  });

  await t.test("API: le manager consulte les retards sans les valider", async () => {
    await assert.rejects(
      () => runQuery(mgr, {
        table: "delay_reviews",
        op: "upsert",
        onConflict: "user_id,work_date",
        payload: {
          user_id: A,
          work_date: "2026-09-15",
          delay_min: 12,
          status: "Confirme"
        }
      }),
      (error) => error.status === 403
    );

    const seen = await runQuery(mgr, {
      table: "delay_reviews",
      op: "select",
      filters: [{ op: "eq", column: "user_id", value: A }]
    });
    assert.equal(seen.error, null);

    await assert.rejects(
      () => runQuery(empA, {
        table: "delay_reviews",
        op: "insert",
        payload: {
          user_id: A,
          work_date: "2026-09-16",
          delay_min: 5,
          status: "Confirme"
        }
      }),
      (error) => error.status === 403
    );

    await assert.rejects(
      () => runQuery(mgr, {
        table: "delay_reviews",
        op: "insert",
        payload: {
          user_id: M,
          work_date: "2026-09-15",
          delay_min: 8,
          status: "Confirme"
        }
      }),
      (error) => error.status === 403
    );
  });

  await t.test("API: Visibilité/Lecture documents bloquent la lecture", async () => {
    await adminQuery(
      `update public.profiles
       set module_access = $2::jsonb, tabs_unlocked = true
       where id = $1`,
      [A, JSON.stringify({
        documents: { visible: false, read: false, write: false },
        leave: { visible: true, read: true, write: true }
      })]
    );
    await assert.rejects(
      () => runQuery(empA, { table: "hr_documents", op: "select" }),
      (error) => error.status === 403
    );
    const leave = await runQuery(empA, {
      table: "leave_requests",
      op: "select",
      filters: [{ op: "eq", column: "id", value: LEAVE_A }]
    });
    assert.equal(leave.data?.[0]?.id, LEAVE_A);
    await adminQuery("update public.profiles set module_access = null where id = $1", [A]);
  });

  await t.test("logout: bumpSessionEpoch incrémente pour un salarié", async () => {
    const { rows: before } = await adminQuery(
      "select session_epoch from public.profiles where id = $1",
      [A]
    );
    await bumpSessionEpoch(A);
    const { rows: after } = await adminQuery(
      "select session_epoch from public.profiles where id = $1",
      [A]
    );
    assert.equal(Number(after[0].session_epoch), Number(before[0].session_epoch || 1) + 1);
  });
});
