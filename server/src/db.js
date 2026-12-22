import pg from "pg";

pg.types.setTypeParser(pg.types.builtins.DATE, (value) => value);

const adminUrl = process.env.DATABASE_URL || "";
if (!adminUrl) {
  throw new Error("DATABASE_URL manquant.");
}

function parseDatabaseUrl(raw) {
  const value = String(raw || "").trim();
  if (!value) return null;
  try {
    return new URL(value.replace(/^postgres(ql)?:/i, "http:"));
  } catch {
    return null;
  }
}

function appPoolConfig() {
  const password = process.env.APP_DATABASE_PASSWORD || "";
  const parsed = parseDatabaseUrl(process.env.APP_DATABASE_URL || "");
  if (password) {
    const database = (parsed?.pathname || "").replace(/^\//, "")
      || process.env.APP_DATABASE_NAME
      || "humana";
    return {
      host: parsed?.hostname || process.env.APP_DATABASE_HOST || "postgres",
      port: Number(parsed?.port || process.env.APP_DATABASE_PORT || 5432),
      user: parsed?.username
        ? decodeURIComponent(parsed.username)
        : (process.env.APP_DATABASE_USER || "humana_app"),
      password,
      database,
      max: 40,
      connectionTimeoutMillis: 10000
    };
  }
  if (parsed) {
    return { connectionString: process.env.APP_DATABASE_URL, max: 40, connectionTimeoutMillis: 10000 };
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("APP_DATABASE_PASSWORD manquant: l'API ne doit pas parler en superuser.");
  }
  return { connectionString: adminUrl, max: 40, connectionTimeoutMillis: 10000 };
}

export const adminPool = new pg.Pool({
  connectionString: adminUrl,
  max: 4
});

export const pool = new pg.Pool(appPoolConfig());

export async function adminQuery(text, params) {
  if (params && params.length) return adminPool.query(text, params);
  return adminPool.query(text);
}

export async function query(text, params) {
  if (params && params.length) return pool.query(text, params);
  return pool.query(text);
}

export async function withAdmin(fn) {
  const client = await adminPool.connect();
  try {
    return await fn(client);
  } finally {
    client.release();
  }
}

export async function withClient(fn) {
  const client = await pool.connect();
  try {
    return await fn(client);
  } finally {
    client.release();
  }
}

export async function withUser(user, fn) {
  return withClient(async (client) => {
    await client.query("begin");
    try {
      await client.query("select set_config('request.jwt.claim.sub', $1, true)", [String(user?.sub || "")]);
      await client.query("select set_config('request.jwt.claim.role', $1, true)", [String(user?.role || "")]);
      await client.query("select set_config('request.jwt.claim.email', $1, true)", [String(user?.email || "")]);
      const result = await fn(client);
      await client.query("commit");
      return result;
    } catch (error) {
      try {
        await client.query("rollback");
      } catch {
        /* connexion déjà abortée */
      }
      throw error;
    }
  });
}

export async function purgeAuditLog() {
  await adminQuery(`delete from public.audit_log where at < now() - interval '6 months'`);
}

export async function logSensitiveAccess({ actor, action, table, targetId, targetUserId, meta }) {
  await logSensitiveAccessMany([{ actor, action, table, targetId, targetUserId, meta }]);
}

function auditUuid(value) {
  const text = String(value || "").trim();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(text) ? text : null;
}

export async function logSensitiveAccessMany(entries) {
  const rows = (entries || []).filter((entry) => entry?.action);
  if (!rows.length) return;
  try {
    for (let index = 0; index < rows.length; index += 200) {
      const slice = rows.slice(index, index + 200);
      const values = [];
      const tuples = slice.map((entry) => {
        const start = values.length;
        values.push(
          auditUuid(entry.actor?.sub),
          entry.actor?.email || null,
          entry.action,
          entry.table || null,
          auditUuid(entry.targetId),
          auditUuid(entry.targetUserId),
          JSON.stringify(entry.meta || {})
        );
        return `($${start + 1}, $${start + 2}, $${start + 3}, $${start + 4}, $${start + 5}, $${start + 6}, $${start + 7}::jsonb)`;
      });
      await adminQuery(
        `insert into public.audit_log
          (actor_id, actor_email, action, target_table, target_id, target_user_id, meta)
         values ${tuples.join(", ")}`,
        values
      );
    }
  } catch (error) {
    console.error("audit_log", error.message);
  }
}

export function rlsDenied(error) {
  const code = String(error?.code || "");
  const message = String(error?.message || "");
  return code === "42501" || /row-level security|violates row-level/i.test(message);
}
