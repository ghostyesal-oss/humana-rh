import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import { adminQuery, withAdmin, withUser } from "./db.js";
import { companyDayKey, companyOffsetFromSetting } from "./auto-clock-out-rules.js";
import { profileAccessClosed } from "./departure-access.js";
import { assertJwtSecret } from "./jwt-secret.js";
import { noteActiveUser, resolveModule } from "./obs.js";
import {
  jwtMaxAgeMs,
  jwtTtl,
  sessionAuthTimeSec,
  sessionDeadlineMs,
  sessionRemainingMs,
  sessionSeenSec
} from "./session-ttl.js";

export { jwtMaxAgeMs, jwtTtl, sessionAuthTimeSec, sessionDeadlineMs, sessionRemainingMs, sessionSeenSec };

const COOKIE = "humana_session";
const STATE_COOKIE = "humana_oauth_state";
const IBI_STEPUP_COOKIE = "humana_ibi_stepup";
const IBI_STEPUP_SEC = 5 * 60;
const IBI_PAGE_SLUG = "c5343g868x23eymcdmzfve7keyjymoyy";

function privilegedCreatorEmails() {
  return [...new Set(
    String(process.env.BOOTSTRAP_CREATOR_EMAILS || "")
      .split(/[,;]+/)
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean)
  )];
}

function isPrivilegedCreatorEmail(email) {
  return privilegedCreatorEmails().includes(String(email || "").trim().toLowerCase());
}

async function grantCreatorAccess(profile, email) {
  if (!profile?.id || !isPrivilegedCreatorEmail(email)) return profile;
  const normalized = String(email).trim().toLowerCase();
  try {
    await withAdmin(async (client) => {
      await client.query("begin");
      try {
        await client.query(
          "update public.profiles set role = 'creator', tabs_unlocked = true where id = $1",
          [profile.id]
        );
        profile = { ...profile, role: "creator", tabs_unlocked: true };
        const { rows } = await client.query(
          "select value from public.app_settings where key = 'studio_creators' limit 1"
        );
        let emails = [];
        const raw = rows[0]?.value;
        if (Array.isArray(raw)) emails = raw;
        else if (raw) {
          try {
            emails = JSON.parse(typeof raw === "string" ? raw : JSON.stringify(raw));
          } catch {
            emails = [];
          }
        }
        if (!Array.isArray(emails)) emails = [];
        const next = [...new Set([
          ...emails.map((item) => String(item || "").trim().toLowerCase()).filter(Boolean),
          normalized
        ])];
        const payload = JSON.stringify(next);
        if (rows.length) {
          await client.query(
            "update public.app_settings set value = $1::jsonb where key = 'studio_creators'",
            [payload]
          );
        } else {
          await client.query(
            "insert into public.app_settings (key, value) values ('studio_creators', $1::jsonb)",
            [payload]
          );
        }
        await client.query("commit");
      } catch (error) {
        await client.query("rollback");
        throw error;
      }
    });
  } catch (error) {
    console.error("grantCreatorAccess", error);
  }
  return profile;
}

function jwtSecret() {
  return assertJwtSecret();
}

export function signUser(profile, options = {}) {
  const authTime = Number(options.authTime) > 0
    ? Number(options.authTime)
    : Math.floor(Date.now() / 1000);
  const seen = Number(options.seen) > 0
    ? Number(options.seen)
    : Math.floor(Date.now() / 1000);
  const remainingSec = Math.max(1, Math.ceil(sessionRemainingMs({ auth_time: authTime, seen }) / 1000));
  return jwt.sign(
    {
      sub: profile.id,
      email: profile.email,
      role: profile.role || "employee",
      name: profile.full_name || "",
      epoch: Number(profile.session_epoch) || 1,
      auth_time: authTime,
      seen
    },
    jwtSecret(),
    { expiresIn: remainingSec }
  );
}

export function readToken(req) {
  const header = req.headers.authorization || "";
  const bearer = header.startsWith("Bearer ") ? header.slice(7) : "";
  const token = bearer || req.cookies?.[COOKIE] || "";
  if (!token) return null;
  try {
    return jwt.verify(token, jwtSecret());
  } catch {
    return null;
  }
}

export function sessionMatchesProfile(payload, profile) {
  if (!payload?.sub || !profile?.id || payload.sub !== profile.id) return false;
  const epoch = Number(profile.session_epoch) || 1;
  const tokenEpoch = payload.epoch == null ? 1 : Number(payload.epoch);
  return tokenEpoch === epoch;
}

export async function bumpSessionEpoch(userId) {
  if (!userId) return;
  await withAdmin(async (client) => {
    await client.query("begin");
    try {
      await client.query("select set_config('request.jwt.claim.sub', $1, true)", [String(userId)]);
      await client.query(
        "update public.profiles set session_epoch = coalesce(session_epoch, 1) + 1 where id = $1",
        [userId]
      );
      await client.query("commit");
    } catch (error) {
      try {
        await client.query("rollback");
      } catch {
        /* connexion déjà abortée */
      }
      throw error;
    }
  });
  invalidateProfileCache(userId);
}

export function setSessionCookie(res, token, claims = null) {
  const remaining = claims ? sessionRemainingMs(claims) : jwtMaxAgeMs();
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.COOKIE_SECURE !== "false",
    maxAge: Math.max(1000, remaining),
    path: "/"
  });
}

export function clearSessionCookie(res) {
  res.clearCookie(COOKIE, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.COOKIE_SECURE !== "false"
  });
  clearIbiStepUpCookie(res);
}

function cookieFlags() {
  return {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.COOKIE_SECURE !== "false",
    path: "/"
  };
}

export function clearIbiStepUpCookie(res) {
  res.clearCookie(IBI_STEPUP_COOKIE, cookieFlags());
}

export function setIbiStepUpCookie(res, userId) {
  const token = jwt.sign(
    { sub: userId, purpose: "ibi" },
    jwtSecret(),
    { expiresIn: IBI_STEPUP_SEC }
  );
  res.cookie(IBI_STEPUP_COOKIE, token, {
    ...cookieFlags(),
    maxAge: IBI_STEPUP_SEC * 1000
  });
}

export function hasIbiStepUp(req, userId) {
  const token = req.cookies?.[IBI_STEPUP_COOKIE] || "";
  if (!token || !userId) return false;
  try {
    const payload = jwt.verify(token, jwtSecret());
    return payload.purpose === "ibi" && payload.sub === userId;
  } catch {
    return false;
  }
}

const PROFILE_TTL_MS = 15000;
const profileCache = new Map();

export function invalidateProfileCache(userId) {
  if (userId) profileCache.delete(String(userId));
  else profileCache.clear();
}

let companyOffsetCache = { until: 0, minutes: 60 };

async function companyTodayKey() {
  const now = Date.now();
  if (companyOffsetCache.until <= now) {
    try {
      const { rows } = await adminQuery(
        "select value from public.app_settings where key = 'company_timezone' limit 1"
      );
      companyOffsetCache = {
        until: now + 60000,
        minutes: companyOffsetFromSetting(rows[0]?.value)
      };
    } catch {
      companyOffsetCache = { until: now + 60000, minutes: 60 };
    }
  }
  return companyDayKey(new Date(), companyOffsetCache.minutes);
}

export async function profileMayConnect(profile) {
  if (!profile) return false;
  return !profileAccessClosed(profile, await companyTodayKey());
}

export async function loadProfile(userId) {
  const id = String(userId || "");
  if (!id) return null;
  const now = Date.now();
  const hit = profileCache.get(id);
  if (hit && hit.until > now) return hit.row;
  const readProfile = (columns) => withUser({ sub: id, role: "employee", email: "" }, async (client) => {
    const { rows } = await client.query(
      `select ${columns} from public.profiles where id = $1 limit 1`,
      [id]
    );
    return rows[0] || null;
  });
  let row = null;
  try {
    row = await readProfile("id, email, full_name, role, session_epoch, left_at, employment_status");
  } catch (error) {
    if (!/left_at|employment_status/i.test(String(error?.message || ""))) throw error;
    row = await readProfile("id, email, full_name, role, session_epoch");
  }
  if (row) profileCache.set(id, { row, until: now + PROFILE_TTL_MS });
  return row;
}

export async function findProfileByEmail(email) {
  const { rows } = await adminQuery(
    "select * from public.profiles where lower(email) = lower($1) limit 1",
    [email]
  );
  return rows[0] || null;
}

function personTokens(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 1)
    .sort()
    .join("|");
}

async function adoptImportedIdentity(profile, microsoftName) {
  const wanted = personTokens(microsoftName);
  if (!profile?.id || !wanted) return profile;
  if (personTokens(profile.full_name) === wanted && profile.matricule) return profile;
  const { rows } = await adminQuery(
    `select id, full_name, matricule, job_title, department, hired_at
     from public.profiles
     where id <> $1
       and (email is null or btrim(email) = '' or email ilike '%@import.humana.local')`,
    [profile.id]
  );
  const matches = rows.filter((row) => personTokens(row.full_name) === wanted && row.matricule);
  if (matches.length !== 1) return profile;
  const source = matches[0];
  try {
    await adminQuery(
      `update public.profiles
       set matricule = null, updated_at = now()
       where id = $1 and matricule = $2`,
      [source.id, source.matricule]
    );
    const saved = await adminQuery(
      `update public.profiles
       set full_name = $2,
           matricule = $3,
           job_title = coalesce(nullif($4, ''), job_title),
           department = coalesce(nullif($5, ''), department),
           hired_at = coalesce($6, hired_at),
           updated_at = now()
       where id = $1
       returning *`,
      [profile.id, source.full_name, source.matricule, source.job_title, source.department, source.hired_at]
    );
    return saved.rows[0] || profile;
  } catch (error) {
    console.error("adoptImportedIdentity", error);
    return profile;
  }
}

async function findImportedProfileStub(fullName) {
  const name = String(fullName || "").trim();
  if (!name) return null;
  const { rows } = await adminQuery(
    `select * from public.profiles
     where (email is null or btrim(email) = '' or email ilike '%@import.humana.local')
       and lower(btrim(full_name)) = lower(btrim($1))`,
    [name]
  );
  return rows.length === 1 ? rows[0] : null;
}

export function requireAuth(req, res, next) {
  const payload = readToken(req);
  if (!payload?.sub || sessionRemainingMs(payload) <= 0) {
    return res.status(401).json({ data: null, error: { message: "Non authentifié." } });
  }
  req.user = payload;
  loadProfile(payload.sub)
    .then((profile) => {
      if (!profile || !sessionMatchesProfile(payload, profile)) {
        return res.status(401).json({ data: null, error: { message: "Session révoquée." } });
      }
      profileMayConnect(profile).then((allowed) => {
        if (!allowed) {
          clearSessionCookie(res);
          return res.status(401).json({ data: null, error: { message: "Non authentifié." } });
        }
        req.user = {
          ...payload,
          role: profile.role || payload.role,
          email: profile.email || payload.email,
          epoch: Number(profile.session_epoch) || 1
        };
        noteActiveUser(payload.sub, resolveModule(req));
        next();
      }).catch((error) => next(error));
    })
    .catch((error) => next(error));
}

function entraEnv(name) {
  return String(process.env[name] || "").trim();
}

function tenantUrl() {
  let tenant = entraEnv("ENTRA_TENANT_ID") || "common";
  if (tenant === "commun") tenant = "common";
  return `https://login.microsoftonline.com/${tenant}/oauth2/v2.0`;
}

function callbackUrl(req) {
  const configured = entraEnv("ENTRA_REDIRECT_URI");
  if (configured) return configured;
  const origin = entraEnv("APP_ORIGIN").replace(/\/$/, "");
  if (origin) return `${origin}/api/auth/microsoft/callback`;
  const proto = req.headers["x-forwarded-proto"] || req.protocol;
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  return `${proto}://${host}/api/auth/microsoft/callback`;
}

export function startMicrosoftLogin(req, res) {
  const clientId = entraEnv("ENTRA_CLIENT_ID");
  if (!clientId) {
    return res.status(500).send("ENTRA_CLIENT_ID manquant.");
  }
  const state = crypto.randomBytes(16).toString("hex");
  const stepUp = req.query.next === "ibi";
  res.cookie(STATE_COOKIE, stepUp ? `${state}.ibi` : state, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.COOKIE_SECURE !== "false",
    maxAge: 10 * 60 * 1000,
    path: "/"
  });
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    redirect_uri: callbackUrl(req),
    response_mode: "query",
    scope: "openid email profile User.Read",
    state
  });
  if (stepUp) {
    params.set("prompt", "login");
    params.set("max_age", "0");
    const mfa = { amr: { essential: true, values: ["mfa"] } };
    params.set("claims", JSON.stringify({ id_token: mfa, access_token: mfa }));
  }
  res.redirect(`${tenantUrl()}/authorize?${params.toString()}`);
}

function amrValues(claims) {
  const amr = claims?.amr;
  if (Array.isArray(amr)) return amr.map((value) => String(value).toLowerCase());
  if (amr) return [String(amr).toLowerCase()];
  return [];
}

function tokenHasMfa(claims) {
  return amrValues(claims).includes("mfa");
}

function decodeJwtPayload(token) {
  try {
    const part = String(token || "").split(".")[1];
    if (!part) return {};
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  } catch {
    return {};
  }
}

export async function finishMicrosoftLogin(req, res) {
  try {
    const { code, state, error, error_description: description } = req.query;
    if (error) {
      return res.redirect(`/?error=${encodeURIComponent(description || error)}`);
    }
    const packed = String(req.cookies?.[STATE_COOKIE] || "");
    const cookieState = packed.split(".")[0];
    const stepUp = packed.endsWith(".ibi");
    if (!code || !state || state !== cookieState) {
      return res.redirect("/?error=Etat+OAuth+invalide");
    }
    res.clearCookie(STATE_COOKIE, { path: "/" });

    const tokenRes = await fetch(`${tenantUrl()}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: entraEnv("ENTRA_CLIENT_ID"),
        client_secret: entraEnv("ENTRA_CLIENT_SECRET"),
        grant_type: "authorization_code",
        code: String(code),
        redirect_uri: callbackUrl(req)
      })
    });
    const tokenJson = await tokenRes.json();
    if (!tokenRes.ok) {
      return res.redirect(`/?error=${encodeURIComponent(tokenJson.error_description || "Echange+token+Microsoft+echoue")}`);
    }

    const claims = decodeJwtPayload(tokenJson.id_token);
    let email = String(claims.email || claims.preferred_username || "").trim().toLowerCase();
    let fullName = String(claims.name || "").trim();
    if (!email && tokenJson.access_token) {
      const me = await fetch("https://graph.microsoft.com/v1.0/me", {
        headers: { Authorization: `Bearer ${tokenJson.access_token}` }
      });
      if (me.ok) {
        const body = await me.json();
        email = String(body.mail || body.userPrincipalName || "").trim().toLowerCase();
        fullName = fullName || String(body.displayName || "").trim();
      }
    }
    if (!email) {
      return res.redirect("/?error=Microsoft+n+a+pas+transmis+d+e-mail");
    }

    let profile = await findProfileByEmail(email);
    if (!profile && fullName) {
      const stub = await findImportedProfileStub(fullName);
      if (stub?.id) {
        profile = { ...stub, email };
        if (!(await profileMayConnect(profile))) {
          return res.redirect("/");
        }
        await adminQuery("update public.profiles set email = $1 where id = $2", [email, stub.id]);
      }
    }
    if (profile && !(await profileMayConnect(profile))) {
      return res.redirect("/");
    }
    if (!profile) {
      if (!isPrivilegedCreatorEmail(email)) {
        return res.redirect(`/?error=${encodeURIComponent("Ce compte n'est pas enregistré dans Daylyx. Un compte Cegid ne suffit pas : la personne doit déjà figurer dans la base.")}`);
      }
      const created = await adminQuery(
        `insert into public.profiles (id, email, full_name, role, job_title, department, tabs_unlocked)
         values (gen_random_uuid(), $1, $2, 'creator', 'Administrateur', 'General', true)
         returning *`,
        [email, fullName || email]
      );
      profile = created.rows[0];
    }

    profile = await adoptImportedIdentity(profile, fullName);
    profile = await grantCreatorAccess(profile, email);
    const token = signUser(profile);
    setSessionCookie(res, token);
    if (stepUp) {
      const accessClaims = decodeJwtPayload(tokenJson.access_token);
      if (!tokenHasMfa(claims) && !tokenHasMfa(accessClaims)) {
        return res.redirect(`/${IBI_PAGE_SLUG}?stepup=required`);
      }
      setIbiStepUpCookie(res, profile.id);
      return res.redirect(`/${IBI_PAGE_SLUG}`);
    }
    res.redirect("/");
  } catch (error) {
    console.error(error);
    res.redirect("/?error=Connexion+Microsoft+impossible");
  }
}

export function sessionPayload(user, profile) {
  const expiresAt = sessionDeadlineMs(user);
  return {
    access_token: "cookie",
    token_type: "bearer",
    expires_at: expiresAt || undefined,
    user: {
      id: user.sub,
      email: user.email,
      role: profile?.role || user.role,
      user_metadata: { full_name: profile?.full_name || user.name || user.email }
    }
  };
}
