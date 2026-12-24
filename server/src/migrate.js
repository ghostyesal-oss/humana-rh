import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { adminQuery, withAdmin } from "./db.js";

export async function ensureAppRole() {
  const ownerPassword = process.env.POSTGRES_PASSWORD || "";
  const appPassword = process.env.APP_DATABASE_PASSWORD || "";
  if (!appPassword) {
    throw new Error("APP_DATABASE_PASSWORD manquant: le rôle humana_app doit avoir un secret distinct.");
  }
  if (ownerPassword && appPassword === ownerPassword) {
    throw new Error("APP_DATABASE_PASSWORD doit être différent de POSTGRES_PASSWORD.");
  }
  await adminQuery(`
    do $$
    begin
      if not exists (select 1 from pg_roles where rolname = 'humana_app') then
        create role humana_app nosuperuser nocreatedb nocreaterole nobypassrls nologin;
      end if;
      alter role humana_app with login nosuperuser nocreatedb nocreaterole nobypassrls;
    end $$
  `);
  const { rows } = await adminQuery(
    "select format('alter role humana_app password %L', $1::text) as sql",
    [appPassword]
  );
  await adminQuery(rows[0].sql);
}

export async function grantAppRole() {
  await adminQuery(`
    do $$
    begin
      execute format('grant connect on database %I to humana_app', current_database());
    end $$
  `);
  await adminQuery(`
    grant usage on schema public, auth to humana_app;
    grant select, insert, update, delete on all tables in schema public to humana_app;
    grant usage, select on all sequences in schema public to humana_app;
    grant execute on all functions in schema public to humana_app;
    grant execute on all functions in schema auth to humana_app;
    alter default privileges for role humana in schema public
      grant select, insert, update, delete on tables to humana_app;
    alter default privileges for role humana in schema public
      grant usage, select on sequences to humana_app;
  `);
  await adminQuery(`
    do $$
    begin
      if exists (
        select 1 from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relname = 'profiles_directory'
      ) then
        execute 'grant select on public.profiles_directory to humana_app';
        execute 'revoke insert, update, delete on public.profiles_directory from humana_app';
      end if;
      if exists (
        select 1 from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relname = 'bank_accounts'
      ) then
        execute 'revoke all on public.bank_accounts from humana_app';
        execute 'revoke all on public.bank_accounts from public';
      end if;
    end $$
  `);
}

export async function runMigrations() {
  await ensureAppRole();
  await adminQuery(`create extension if not exists pgcrypto`);
  await adminQuery(`create extension if not exists "uuid-ossp"`);
  await adminQuery(`create schema if not exists auth`);
  await adminQuery(`
    create table if not exists public.schema_migrations (
      id text primary key,
      applied_at timestamptz not null default now()
    )
  `);
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../sql/migrations");
  if (fs.existsSync(dir)) {
    const files = fs.readdirSync(dir).filter((name) => name.endsWith(".sql")).sort();
    for (const file of files) {
      const id = file.replace(/\.sql$/, "");
      const done = await adminQuery("select 1 from public.schema_migrations where id = $1", [id]);
      if (done.rows.length) continue;
      const sql = fs.readFileSync(path.join(dir, file), "utf8");
      console.log(`migration ${id}`);
      try {
        await withAdmin(async (client) => {
          await client.query(sql);
          await client.query("insert into public.schema_migrations (id) values ($1)", [id]);
        });
      } catch (error) {
        console.error(`migration ${id} failed:`, error.message);
        throw error;
      }
    }
  }
  await grantAppRole();
  await ensureEmployeeDirectory();
}

const DIRECTORY_FIELDS = [
  "id", "email", "full_name", "job_title", "department", "division_name", "subdivision_name",
  "job_family", "job_profile", "role", "manager_id",
  "matricule", "shift_code", "vacation_codes", "hired_at", "leave_grade", "holiday_calendar", "telework_days", "tabs_unlocked",
  "left_at", "employment_status", "left_reason"
];

export async function ensureEmployeeDirectory() {
  await adminQuery(`
    alter table public.profiles
      add column if not exists tabs_unlocked boolean not null default true,
      add column if not exists module_access jsonb,
      add column if not exists left_at date,
      add column if not exists left_reason text,
      add column if not exists employment_status text not null default 'active',
      add column if not exists department text,
      add column if not exists division_name text,
      add column if not exists subdivision_name text,
      add column if not exists job_family text,
      add column if not exists job_profile text,
      add column if not exists telework_days smallint,
      add column if not exists vacation_codes text[],
      add column if not exists birth_date date,
      add column if not exists birth_country text,
      add column if not exists birth_region text,
      add column if not exists birth_town_id text,
      add column if not exists birth_place text,
      add column if not exists nationality text,
      add column if not exists marital_status text,
      add column if not exists gender text,
      add column if not exists identification_no text,
      add column if not exists identification_expires_at date,
      add column if not exists document_type text,
      add column if not exists cin_number text,
      add column if not exists address text,
      add column if not exists city text,
      add column if not exists address_country text,
      add column if not exists personal_email text,
      add column if not exists contract_type text,
      add column if not exists seniority_date date,
      add column if not exists job_category text,
      add column if not exists fixed_gross_salary numeric,
      add column if not exists variable_gross_salary numeric,
      add column if not exists cnss_number text,
      add column if not exists mutuelle_number text,
      add column if not exists record_modified_at date,
      add column if not exists treatment_name text,
      add column if not exists org_unit_name text,
      add column if not exists employee_age integer,
      add column if not exists cin_expires_at date,
      add column if not exists product_line text,
      add column if not exists salary numeric,
      add column if not exists remuneration_base text,
      add column if not exists remuneration_base_name text,
      add column if not exists hr_id text
  `);
  await adminQuery("drop view if exists public.profiles_directory");
  await adminQuery(`
    do $$
    declare col record;
    begin
      for col in
        select a.attname as name
        from pg_attribute a
        join pg_class c on c.oid = a.attrelid
        join pg_namespace n on n.oid = c.relnamespace
        join pg_type t on t.oid = a.atttypid
        where n.nspname = 'public'
          and c.relname = 'profiles'
          and a.attnum > 0
          and not a.attisdropped
          and t.typname in ('int2', 'int4', 'int8')
          and a.attname in (
            'phone', 'matricule', 'birth_town_id', 'cin_number', 'cnss_number', 'mutuelle_number', 'identification_no'
          )
      loop
        begin
          execute format(
            'alter table public.profiles alter column %I type text using %I::text',
            col.name, col.name
          );
        exception when others then
          raise notice 'profil colonne % : %', col.name, sqlerrm;
        end;
      end loop;
      for col in
        select a.attname as name
        from pg_attribute a
        join pg_class c on c.oid = a.attrelid
        join pg_namespace n on n.oid = c.relnamespace
        join pg_type t on t.oid = a.atttypid
        where n.nspname = 'public'
          and c.relname = 'profiles'
          and a.attnum > 0
          and not a.attisdropped
          and t.typname in ('int2', 'int4', 'int8')
          and a.attname in ('fixed_gross_salary', 'variable_gross_salary')
      loop
        begin
          execute format(
            'alter table public.profiles alter column %I type numeric using %I::numeric',
            col.name, col.name
          );
        exception when others then
          raise notice 'profil colonne % : %', col.name, sqlerrm;
        end;
      end loop;
      for col in
        select a.attname as name
        from pg_attribute a
        join pg_class c on c.oid = a.attrelid
        join pg_namespace n on n.oid = c.relnamespace
        join pg_type t on t.oid = a.atttypid
        where n.nspname = 'public'
          and c.relname = 'leave_requests'
          and a.attnum > 0
          and not a.attisdropped
          and t.typname in ('int2', 'int4', 'int8')
          and a.attname in ('days', 'hours')
      loop
        begin
          execute format(
            'alter table public.leave_requests alter column %I type numeric using %I::numeric',
            col.name, col.name
          );
        exception when others then
          raise notice 'absence colonne % : %', col.name, sqlerrm;
        end;
      end loop;
    end $$
  `);
  await adminQuery("alter table public.profiles drop constraint if exists profiles_employment_status_check");
  await adminQuery(`
    alter table public.profiles
      add constraint profiles_employment_status_check
      check (employment_status in ('active', 'leaving', 'departed'))
  `);
  await adminQuery(`
    alter table public.profiles
      alter column email drop not null,
      alter column job_title drop not null,
      alter column department drop not null,
      alter column hired_at drop not null
  `);
  await adminQuery(`
    alter table public.leave_requests
      add column if not exists type text,
      add column if not exists core_incident_id text
  `);
  await adminQuery("drop index if exists public.leave_requests_user_core_incident_idx");
  await adminQuery(`
    create unique index if not exists leave_requests_user_core_incident_idx
      on public.leave_requests (user_id, core_incident_id)
      where core_incident_id is not null and btrim(core_incident_id::text) <> ''
  `);
  await adminQuery(`
    do $$
    declare r record;
    begin
      for r in
        select con.conname
        from pg_constraint con
        join pg_class c on c.oid = con.conrelid
        join pg_namespace n on n.oid = c.relnamespace
        join pg_class f on f.oid = con.confrelid
        join pg_namespace fn on fn.oid = f.relnamespace
        where con.contype = 'f'
          and n.nspname = 'public'
          and c.relname = 'leave_requests'
          and fn.nspname = 'auth'
          and f.relname = 'users'
      loop
        execute format('alter table public.leave_requests drop constraint if exists %I', r.conname);
      end loop;
    end $$
  `);
  await adminQuery("alter table public.profiles drop constraint if exists profiles_role_check");
  await adminQuery(`
    alter table public.profiles
      add constraint profiles_role_check
      check (role in ('employee', 'talent_acquisition', 'charge_com', 'support', 'manager', 'traffic', 'rh', 'assistant_rh', 'admin', 'admin_auto', 'creator'))
  `);
  const { rows } = await adminQuery(`
    select column_name
    from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles'
  `);
  const have = new Set(rows.map((row) => row.column_name));
  const columns = DIRECTORY_FIELDS.filter((name) => have.has(name));
  if (!columns.includes("id")) return;
  const selectList = columns.map((name) => `"${name}"`).join(", ");
  try {
    try {
      await adminQuery(`
        create or replace view public.profiles_directory as
        select ${selectList}
        from public.profiles
        where public.humana_is_admin()
           or public.humana_is_hr()
           or public.humana_in_team(id)
           or public.humana_same_vacation(id)
           or id = any ((select public.humana_hierarchy_ids())::uuid[])
      `);
    } catch (_) {
      await adminQuery("drop view if exists public.profiles_directory");
      await adminQuery(`
        create view public.profiles_directory as
        select ${selectList}
        from public.profiles
        where public.humana_is_admin()
           or public.humana_is_hr()
           or public.humana_in_team(id)
           or public.humana_same_vacation(id)
           or id = any ((select public.humana_hierarchy_ids())::uuid[])
      `);
    }
    await adminQuery("grant select on public.profiles_directory to humana_app");
    await adminQuery("revoke insert, update, delete on public.profiles_directory from humana_app");
  } catch (error) {
    console.error("profiles_directory:", error.message);
  }
}
