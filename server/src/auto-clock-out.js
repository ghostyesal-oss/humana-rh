import { adminQuery, withAdmin } from "./db.js";
import { logJson } from "./obs.js";
import {
  companyDayKey,
  companyMidnightAfter,
  companyOffsetFromSetting,
  forgottenOpenSessions
} from "./auto-clock-out-rules.js";

const AUTO_REASON = "Déconnexion automatique";
const LOOKBACK_DAYS = 40;

async function readCompanyOffsetMinutes() {
  const { rows } = await adminQuery(
    "select value from public.app_settings where key = 'company_timezone' limit 1"
  );
  return companyOffsetFromSetting(rows[0]?.value);
}

async function insertPunch(client, row) {
  try {
    await client.query(
      `insert into public.time_punches (user_id, punch_type, punched_at, disconnect_reason)
       values ($1, $2, $3, $4)`,
      [row.userId, row.type, row.at, row.reason || null]
    );
  } catch (error) {
    if (!String(error.message || "").includes("disconnect_reason")) throw error;
    await client.query(
      `insert into public.time_punches (user_id, punch_type, punched_at)
       values ($1, $2, $3)`,
      [row.userId, row.type, row.at]
    );
  }
}

async function notifyManager(client, userId, fullName, whenIso) {
  const managers = await client.query(
    `select coalesce(manager_id, id) as recipient_id, full_name
     from public.profiles
     where id = $1`,
    [userId]
  );
  const recipient = managers.rows[0]?.recipient_id;
  if (!recipient) return;
  const name = fullName || managers.rows[0]?.full_name || "Un collaborateur";
  await client.query(
    `insert into public.hr_alerts (recipient_id, title, body, created_at)
     values ($1, $2, $3, now())`,
    [recipient, "Sortie automatique", `${name} a été déconnecté automatiquement à 00h00.`]
  );
}

export async function processForgottenClockOuts(now = new Date()) {
  const offsetMinutes = await readCompanyOffsetMinutes();
  const todayKey = companyDayKey(now, offsetMinutes);
  const since = new Date(now.getTime() - LOOKBACK_DAYS * 86400000).toISOString();
  const { rows } = await adminQuery(
    `select user_id, punch_type, punched_at
     from public.time_punches
     where punched_at >= $1
     order by user_id, punched_at asc`,
    [since]
  );

  const byUser = new Map();
  rows.forEach((row) => {
    if (!byUser.has(row.user_id)) byUser.set(row.user_id, []);
    byUser.get(row.user_id).push(row);
  });

  let closed = 0;
  await withAdmin(async (client) => {
    await client.query("select pg_advisory_lock(742001)");
    try {
      for (const [userId, punches] of byUser.entries()) {
        const sessions = forgottenOpenSessions(punches, todayKey, offsetMinutes);
        for (const session of sessions) {
          const midnight = companyMidnightAfter(session.dayKey, offsetMinutes);
          if (!midnight || midnight.getTime() > now.getTime()) continue;
          const outAt = midnight.toISOString();
          const existing = await client.query(
            `select 1
             from public.time_punches
             where user_id = $1
               and punch_type = 'out'
               and punched_at >= $2
               and punched_at <= $3
             limit 1`,
            [userId, session.startedAt, outAt]
          );
          if (existing.rows.length) continue;

          if (session.lastType === "break_start") {
            await insertPunch(client, {
              userId,
              type: "break_end",
              at: new Date(midnight.getTime() - 1000).toISOString()
            });
          }
          await insertPunch(client, {
            userId,
            type: "out",
            at: outAt,
            reason: AUTO_REASON
          });
          try {
            await notifyManager(client, userId, "", outAt);
          } catch (error) {
            logJson("warn", "auto-clock-out.notify", { err: String(error.message || error) });
          }
          closed += 1;
        }
      }
    } finally {
      await client.query("select pg_advisory_unlock(742001)");
    }
  });

  if (closed) logJson("info", "auto-clock-out", { closed, today: todayKey });
  return { closed, today: todayKey };
}

let timer = null;
let running = false;

export function startAutoClockOutSchedule() {
  if (timer) return;
  const tick = () => {
    if (running) return;
    running = true;
    processForgottenClockOuts()
      .catch((error) => {
        logJson("error", "auto-clock-out", { err: String(error.message || error) });
      })
      .finally(() => {
        running = false;
      });
  };
  tick();
  timer = setInterval(tick, 60 * 1000);
  if (typeof timer.unref === "function") timer.unref();
}
