import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.join(__dirname, "daylyx-alert-webhook.env");

function loadEnv(filePath) {
  const out = {};
  if (!fs.existsSync(filePath)) return out;
  for (const raw of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const k = line.slice(0, eq).trim();
    const v = line.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    out[k] = v;
  }
  return out;
}

const cfg = { ...loadEnv(envPath), ...process.env };
const PORT = Number(cfg.PORT || 9099);
const HOST = cfg.HOST || "127.0.0.1";

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatDate(iso) {
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) return new Date().toLocaleString("fr-FR");
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function buildEmailHtml(payload) {
  const isFiring = (payload.status || "firing") === "firing";
  const labels = payload.commonLabels || {};
  const annotations = payload.commonAnnotations || {};
  const firstAlert = (Array.isArray(payload.alerts) && payload.alerts[0]) || {};

  const alertName = esc(labels.alertname || "Serveur_KO");
  const instance = esc(labels.instance || "daylyx.com");
  const severity = esc(labels.severity || "critical");
  const folder = esc(labels.grafana_folder || "Daylyx Alertes");
  const startsAt = esc(formatDate(firstAlert.startsAt));
  const summary = esc(annotations.summary || (isFiring
    ? `La sonde sur ${labels.instance || "daylyx.com"} ne répond plus.`
    : `Le service ${labels.instance || "daylyx.com"} est de nouveau opérationnel.`));
  const description = annotations.description ? esc(annotations.description) : "";
  const grafanaUrl = esc(payload.externalURL || "http://localhost:3000/alerting/list");

  const badgeBg = isFiring ? "#fef3f2" : "#e8f7ef";
  const badgeColor = isFiring ? "#b42318" : "#1f7a46";
  const badgeText = isFiring ? "&#9679; CRITIQUE" : "&#10003; RESOLU";
  const heroKicker = isFiring ? "ALERTE ACTIVE" : "INCIDENT RESOLU";
  const availText = isFiring ? "Actuel : 0%" : "Actuel : 100%";
  const availColor = isFiring ? "#b42318" : "#1f7a46";

  // Gmail/Outlook-safe visual availability bar (no inline SVG stripped by Gmail)
  const barCells = isFiring
    ? `
      <td width="15%" style="background:#0046fe;height:8px;border-radius:4px 0 0 4px;"></td>
      <td width="15%" style="background:#0046fe;height:8px;"></td>
      <td width="15%" style="background:#0046fe;height:8px;"></td>
      <td width="15%" style="background:#0046fe;height:8px;"></td>
      <td width="15%" style="background:#0046fe;height:8px;"></td>
      <td width="25%" style="background:#b42318;height:8px;border-radius:0 4px 4px 0;"></td>
    `
    : `
      <td width="30%" style="background:#b42318;height:8px;border-radius:4px 0 0 4px;"></td>
      <td width="70%" style="background:#1f7a46;height:8px;border-radius:0 4px 4px 0;"></td>
    `;

  return `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Daylyx Supervision</title>
</head>
<body style="margin:0;padding:0;background:#f5f7fb;font-family:'Segoe UI',Helvetica,Arial,sans-serif;color:#0f172a;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f7fb;padding:32px 12px;">
  <tr><td align="center">
    <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:18px;overflow:hidden;border:1px solid #e2e8f0;">

      <!-- Hero Daylyx Navy -->
      <tr><td style="background:#022341;background-image:linear-gradient(145deg,#011a33 0%,#022341 65%,#0032b8 100%);padding:32px 34px 30px 34px;color:#ffffff;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          <tr>
            <td valign="middle">
              <table role="presentation" cellpadding="0" cellspacing="0"><tr>
                <td valign="middle" style="padding-right:12px;">
                  <div style="width:38px;height:38px;line-height:38px;text-align:center;background:#0046fe;border-radius:10px;color:#ffffff;font-size:17px;font-weight:800;letter-spacing:-0.5px;">DX</div>
                </td>
                <td valign="middle">
                  <div style="font-size:20px;font-weight:800;letter-spacing:0.3px;color:#ffffff;line-height:1.1;">Daylyx</div>
                  <div style="font-size:11px;color:#cfe0ff;letter-spacing:1.1px;text-transform:uppercase;margin-top:2px;">Supervision</div>
                </td>
              </tr></table>
            </td>
            <td align="right" valign="middle">
              <span style="display:inline-block;background:${badgeBg};color:${badgeColor};font-size:11px;font-weight:700;padding:6px 12px;border-radius:999px;">${badgeText}</span>
            </td>
          </tr>
        </table>

        <div style="margin-top:26px;">
          <div style="font-size:12px;font-weight:700;color:#cfe0ff;letter-spacing:1.2px;text-transform:uppercase;">${heroKicker} &bull; ${startsAt}</div>
          <h1 style="margin:8px 0 8px 0;font-size:32px;font-weight:800;line-height:1.15;color:#ffffff;">${alertName}</h1>
          <p style="margin:0 0 22px 0;font-size:15px;line-height:1.6;color:#dbeafe;">
            ${summary}${description ? `<br>${description}` : ""}
          </p>
          <a href="${grafanaUrl}" style="display:inline-block;background:#0046fe;color:#ffffff;text-decoration:none;font-size:14px;font-weight:700;padding:13px 26px;border-radius:10px;">Ouvrir Grafana &rarr;</a>
        </div>
      </td></tr>

      <!-- Barre de disponibilite compatible Gmail/Outlook -->
      <tr><td style="padding:26px 32px 10px 32px;">
        <div style="background:#edf3ff;border:1px solid #cfe0ff;border-radius:12px;padding:18px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
            <td style="font-size:12px;font-weight:700;color:#022341;text-transform:uppercase;letter-spacing:0.8px;">Disponibilite</td>
            <td align="right" style="font-size:12px;font-weight:700;color:${availColor};">${availText}</td>
          </tr></table>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:14px;background:#ffffff;border-radius:8px;padding:14px;">
            <tr><td>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="2"><tr>${barCells}</tr></table>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:8px;"><tr>
                <td style="font-size:11px;color:#64748b;">-15 min</td>
                <td align="right" style="font-size:11px;font-weight:700;color:${availColor};">${isFiring ? "KO détecté" : "Retour UP"}</td>
              </tr></table>
            </td></tr>
          </table>
        </div>
      </td></tr>

      <!-- 3 cartes -->
      <tr><td style="padding:18px 26px 28px 26px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
          <td width="33.33%" align="center" style="padding:0 6px;">
            <div style="background:#f5f7fb;border:1px solid #e2e8f0;border-radius:12px;padding:16px 10px;">
              <div style="font-size:11px;color:#64748b;font-weight:700;text-transform:uppercase;">Cible</div>
              <div style="font-size:15px;font-weight:800;color:#022341;margin-top:6px;">${instance}</div>
            </div>
          </td>
          <td width="33.33%" align="center" style="padding:0 6px;">
            <div style="background:#f5f7fb;border:1px solid #e2e8f0;border-radius:12px;padding:16px 10px;">
              <div style="font-size:11px;color:#64748b;font-weight:700;text-transform:uppercase;">Gravite</div>
              <div style="font-size:15px;font-weight:800;color:${availColor};margin-top:6px;">${severity}</div>
            </div>
          </td>
          <td width="33.33%" align="center" style="padding:0 6px;">
            <div style="background:#f5f7fb;border:1px solid #e2e8f0;border-radius:12px;padding:16px 10px;">
              <div style="font-size:11px;color:#64748b;font-weight:700;text-transform:uppercase;">Dossier</div>
              <div style="font-size:15px;font-weight:800;color:#0046fe;margin-top:6px;">${folder}</div>
            </div>
          </td>
        </tr></table>
      </td></tr>

      <!-- Pied -->
      <tr><td align="center" style="background:#011a33;padding:18px 32px;font-size:11px;color:#94a3b8;">
        Daylyx &bull; Notification automatique Grafana &bull; Ne pas repondre
      </td></tr>

    </table>
  </td></tr>
</table>
</body>
</html>`;
}

async function sendViaBrevo(payload) {
  const freshCfg = { ...loadEnv(envPath), ...process.env };
  const apiKey = freshCfg.BREVO_API_KEY;
  const senderEmail = freshCfg.BREVO_SENDER_EMAIL;
  const senderName = freshCfg.BREVO_SENDER_NAME || "Daylyx Supervision";
  const toList = (freshCfg.ALERT_TO || "")
    .split(/[;,]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((email) => ({ email }));

  if (!apiKey || apiKey.includes("COLLER_")) {
    throw new Error("BREVO_API_KEY manquante dans daylyx-alert-webhook.env");
  }
  if (!toList.length || String(freshCfg.ALERT_TO || "").includes("COLLER_")) {
    throw new Error("ALERT_TO manquant dans daylyx-alert-webhook.env");
  }
  if (!senderEmail || senderEmail.includes("COLLER_")) {
    throw new Error("BREVO_SENDER_EMAIL manquante dans daylyx-alert-webhook.env");
  }

  const isFiring = (payload.status || "firing") === "firing";
  const labels = payload.commonLabels || {};
  const subject = `${isFiring ? "[ALERTE CRITIQUE]" : "[RESOLU]"} ${labels.alertname || "Serveur_KO"} - ${labels.instance || "daylyx.com"}`;

  const res = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: {
      "api-key": apiKey,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({
      sender: { name: senderName, email: senderEmail },
      to: toList,
      subject,
      htmlContent: buildEmailHtml(payload),
    }),
  });

  const body = await res.text();
  if (!res.ok) {
    throw new Error(`Brevo HTTP ${res.status}: ${body}`);
  }
  return { status: res.status, body };
}

async function sendViaResend(payload) {
  const freshCfg = { ...loadEnv(envPath), ...process.env };
  const apiKey = freshCfg.RESEND_API_KEY;
  const from = freshCfg.RESEND_FROM || "Daylyx Supervision <onboarding@resend.dev>";
  const toList = (freshCfg.ALERT_TO || "")
    .split(/[;,]/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (!apiKey || apiKey.includes("COLLER_")) {
    throw new Error("RESEND_API_KEY manquante dans daylyx-alert-webhook.env");
  }
  if (!toList.length || String(freshCfg.ALERT_TO || "").includes("COLLER_")) {
    throw new Error("ALERT_TO manquant dans daylyx-alert-webhook.env");
  }

  const isFiring = (payload.status || "firing") === "firing";
  const labels = payload.commonLabels || {};
  const subject = `${isFiring ? "[ALERTE CRITIQUE]" : "[RESOLU]"} ${labels.alertname || "Serveur_KO"} - ${labels.instance || "daylyx.com"}`;

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: toList,
      subject,
      html: buildEmailHtml(payload),
    }),
  });

  const body = await res.text();
  if (!res.ok) {
    throw new Error(`Resend HTTP ${res.status}: ${body}`);
  }
  return { status: res.status, body };
}

const server = http.createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (req.method === "POST" && (req.url === "/grafana-alert" || req.url === "/test")) {
    const expectedSecret = ({ ...loadEnv(envPath), ...process.env }).WEBHOOK_SECRET || "";
    if (!expectedSecret || expectedSecret.includes("COLLER_")) {
      res.writeHead(503, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "WEBHOOK_SECRET manquant" }));
      return;
    }
    if (req.headers["x-webhook-secret"] !== expectedSecret) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }
    let raw = "";
    for await (const chunk of req) raw += chunk;
    let payload = {};
    if (req.url === "/test") {
      payload = {
        status: "firing",
        commonLabels: {
          alertname: "Serveur_KO",
          instance: "daylyx.com",
          severity: "critical",
          grafana_folder: "Daylyx Alertes",
        },
        commonAnnotations: {
          summary: "La sonde sur daylyx.com ne répond plus. La métrique up{job=\"daylyx-local\"} est passée à 0.",
        },
        alerts: [{ startsAt: new Date().toISOString() }],
        externalURL: "https://supervisor.daylyx.com/alerting/list",
      };
    } else {
      try {
        payload = raw ? JSON.parse(raw) : {};
      } catch {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Invalid JSON" }));
        return;
      }
    }

    try {
      const provider = ({ ...loadEnv(envPath), ...process.env }).MAIL_PROVIDER || "brevo";
      const result = provider === "brevo" ? await sendViaBrevo(payload) : await sendViaResend(payload);
      console.log(`[${new Date().toISOString()}] Mail Brevo envoyé (${result.status})`);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, brevo: result.status }));
    } catch (err) {
      console.error(`[${new Date().toISOString()}] Erreur Brevo:`, err.message);
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: err.message }));
    }
    return;
  }

  res.writeHead(404, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: "Not found" }));
});

server.listen(PORT, HOST, () => {
  console.log(`Daylyx Alert Webhook actif sur http://${HOST}:${PORT}`);
  console.log(`  - Grafana Webhook : POST http://${HOST}:${PORT}/grafana-alert`);
  console.log(`  - Test direct     : POST http://${HOST}:${PORT}/test`);
});
