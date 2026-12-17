import { spawn } from "node:child_process";
import fs from "node:fs/promises";

const KEY_PATH = "/run/secrets/globalhr-export.asc";
const HOME = "/tmp/humana-pgp";
let ready = "";

export function isEncryptedName(name) {
  return /\.asc$/i.test(String(name || ""));
}

function pgpError(message, status = 409) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function runGpg(args, passphrase, input) {
  return new Promise((resolve, reject) => {
    const child = spawn("gpg", [
      "--homedir", HOME,
      "--batch",
      "--yes",
      "--pinentry-mode", "loopback",
      "--passphrase-fd", "3",
      ...args
    ], { stdio: ["pipe", "pipe", "pipe", "pipe"] });
    const out = [];
    const err = [];
    child.stdout.on("data", (chunk) => out.push(chunk));
    child.stderr.on("data", (chunk) => err.push(chunk));
    child.on("error", (error) => {
      if (error?.code === "ENOENT") {
        reject(pgpError("gpg n'est pas installé dans l'API. Reconstruisez l'image.", 503));
        return;
      }
      reject(error);
    });
    child.stdio[3].end(`${passphrase}\n`);
    child.stdin.end(input || Buffer.alloc(0));
    child.on("close", (code) => {
      if (code === 0) {
        resolve(Buffer.concat(out));
        return;
      }
      const detail = Buffer.concat(err).toString("utf8").replace(/\s+/g, " ").slice(0, 180);
      if (/bad passphrase|bad session key/i.test(detail)) {
        reject(pgpError("Mot de passe de la clé PGP refusé."));
        return;
      }
      if (/no secret key/i.test(detail)) {
        reject(pgpError("Le fichier est chiffré avec une autre clé que celle du serveur. SFTP_PGP_PASSPHRASE ne suffit pas : il faut la clé privée prod dans /opt/humana/secrets/globalhr-export.asc (BEGIN PGP PRIVATE KEY BLOCK), celle qui correspond au fichier .asc du SFTP."));
        return;
      }
      reject(pgpError(detail ? `Déchiffrement du fichier impossible. ${detail}` : "Déchiffrement du fichier impossible."));
    });
  });
}

export async function unlockPgp(env = process.env) {
  const passphrase = String(env.SFTP_PGP_PASSPHRASE || "");
  const keyPath = String(env.SFTP_PGP_KEY || KEY_PATH).trim() || KEY_PATH;
  if (!passphrase) throw pgpError("Mot de passe de la clé PGP manquant : SFTP_PGP_PASSPHRASE.");
  if (ready === `${keyPath}\0${passphrase}`) return;
  let armored = "";
  try {
    armored = await fs.readFile(keyPath, "utf8");
  } catch {
    throw pgpError("Clé PGP introuvable sur le serveur.");
  }
  if (!armored.includes("BEGIN PGP PRIVATE KEY BLOCK")) {
    throw pgpError("Le fichier de clé PGP n'est pas une clé privée.");
  }
  await fs.rm(HOME, { recursive: true, force: true });
  await fs.mkdir(HOME, { mode: 0o700 });
  await runGpg(["--import", keyPath], passphrase);
  ready = `${keyPath}\0${passphrase}`;
}

export async function decryptIfNeeded(name, buffer, env = process.env) {
  const raw = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || "");
  const head = raw.subarray(0, 80).toString("utf8");
  const armored = head.includes("-----BEGIN PGP MESSAGE-----");
  if (!isEncryptedName(name) && !armored) return raw;
  await unlockPgp(env);
  return runGpg(["--decrypt"], String(env.SFTP_PGP_PASSPHRASE || ""), raw);
}
