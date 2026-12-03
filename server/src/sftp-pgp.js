import fs from "node:fs/promises";

const KEY_PATH = "/run/secrets/globalhr-export.asc";
let unlocked = null;

export function isEncryptedName(name) {
  return /\.asc$/i.test(String(name || ""));
}

function pgpError(message, status = 409) {
  const error = new Error(message);
  error.status = status;
  return error;
}

async function loadOpenPgp() {
  try {
    const loaded = await import("openpgp");
    return loaded.default || loaded;
  } catch {
    throw pgpError("Le déchiffrement PGP n'est pas installé. Reconstruisez l'API.", 503);
  }
}

export async function unlockPgp(env = process.env) {
  const passphrase = String(env.SFTP_PGP_PASSPHRASE || "");
  const keyPath = String(env.SFTP_PGP_KEY || KEY_PATH).trim() || KEY_PATH;
  if (!passphrase) throw pgpError("Mot de passe de la clé PGP manquant : SFTP_PGP_PASSPHRASE.");
  if (unlocked?.path === keyPath && unlocked.passphrase === passphrase) return unlocked.key;
  let armored = "";
  try {
    armored = await fs.readFile(keyPath, "utf8");
  } catch {
    throw pgpError("Clé PGP introuvable sur le serveur.");
  }
  if (!armored.includes("BEGIN PGP PRIVATE KEY BLOCK")) {
    throw pgpError("Le fichier de clé PGP n'est pas une clé privée.");
  }
  const openpgp = await loadOpenPgp();
  const parsed = await openpgp.key.readArmored(armored);
  const privateKey = parsed.keys?.[0];
  if (!privateKey) throw pgpError("Clé PGP illisible.");
  try {
    await privateKey.decrypt(passphrase);
  } catch {
    throw pgpError("Mot de passe de la clé PGP refusé.");
  }
  unlocked = { path: keyPath, passphrase, key: privateKey };
  return privateKey;
}

export async function decryptIfNeeded(name, buffer, env = process.env) {
  const raw = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || "");
  const head = raw.subarray(0, 80).toString("utf8");
  const armored = head.includes("-----BEGIN PGP MESSAGE-----");
  if (!isEncryptedName(name) && !armored) return raw;
  const privateKey = await unlockPgp(env);
  const openpgp = await loadOpenPgp();
  const message = armored
    ? await openpgp.message.readArmored(raw.toString("utf8"))
    : await openpgp.message.read(raw);
  try {
    const { data } = await openpgp.decrypt({
      message,
      privateKeys: [privateKey],
      format: "binary"
    });
    return Buffer.from(data);
  } catch {
    throw pgpError("Déchiffrement du fichier impossible.");
  }
}
