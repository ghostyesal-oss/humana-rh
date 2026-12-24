#!/usr/bin/env node
/**
 * Remplace les ?v= manuels par un hash de contenu (?h=).
 * À lancer sur la copie déployée (Docker /srv), pas forcément le working tree.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const rootIdx = args.indexOf("--root");
const root = path.resolve(rootIdx >= 0 ? args[rootIdx + 1] : ".");

const HASH_LEN = 10;
const HASH_MARKER_START = "/* HUMANA_ASSET_HASHES_START */";
const HASH_MARKER_END = "/* HUMANA_ASSET_HASHES_END */";
const HASH_SENTINEL = "__humanaHashPending";

function sha(filePath) {
  const buf = fs.readFileSync(filePath);
  return createHash("sha256").update(buf).digest("hex").slice(0, HASH_LEN);
}

function relPosix(filePath) {
  return path.relative(root, filePath).split(path.sep).join("/");
}

function findObjectLiteral(src, fromIndex) {
  const start = src.lastIndexOf("{", fromIndex);
  if (start < 0) return null;
  let depth = 0;
  let quote = "";
  for (let i = start; i < src.length; i += 1) {
    const ch = src[i];
    const prev = i > 0 ? src[i - 1] : "";
    if (quote) {
      if (ch === quote && prev !== "\\") quote = "";
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return { start, end: i };
    }
  }
  return null;
}

function injectAssetHashes(appSrc, hashes) {
  const jsonPretty = JSON.stringify(hashes, null, 2);
  const start = appSrc.indexOf(HASH_MARKER_START);
  const end = appSrc.indexOf(HASH_MARKER_END);
  if (start >= 0 && end > start) {
    const block = `${HASH_MARKER_START}\nconst HUMANA_ASSET_HASHES = ${jsonPretty};\n${HASH_MARKER_END}`;
    return appSrc.slice(0, start) + block + appSrc.slice(end + HASH_MARKER_END.length);
  }

  const sentinelAt = appSrc.indexOf(HASH_SENTINEL);
  if (sentinelAt < 0) {
    throw new Error("Emplacement HUMANA_ASSET_HASHES introuvable dans js/app.js");
  }
  const literal = findObjectLiteral(appSrc, sentinelAt);
  if (!literal) {
    throw new Error("Objet HUMANA_ASSET_HASHES introuvable dans js/app.js minifié");
  }
  return appSrc.slice(0, literal.start) + JSON.stringify(hashes) + appSrc.slice(literal.end + 1);
}

function listFiles(dir, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listFiles(full, acc);
    else acc.push(full);
  }
  return acc;
}

const skipNames = new Set(["config.js", "asset-hashes.js", "stamp-assets.mjs"]);
const STAMP_EXT = new Set([".js", ".css", ".webmanifest"]);
const hashable = listFiles(root)
  .filter((file) => STAMP_EXT.has(path.extname(file).toLowerCase()))
  .filter((file) => !skipNames.has(path.basename(file)))
  .filter((file) => !file.includes(`${path.sep}node_modules${path.sep}`))
  .filter((file) => !file.includes(`${path.sep}server${path.sep}`))
  .filter((file) => !file.includes(`${path.sep}scripts${path.sep}`));

const hashes = {};
for (const file of hashable) {
  if (relPosix(file) === "js/app.js") continue;
  hashes[relPosix(file)] = sha(file);
}

const appPath = path.join(root, "js", "app.js");
if (fs.existsSync(appPath)) {
  let appSrc = fs.readFileSync(appPath, "utf8");
  appSrc = injectAssetHashes(appSrc, hashes);
  fs.writeFileSync(appPath, appSrc);
  hashes["js/app.js"] = sha(appPath);
}

function rewriteAttr(html, attr, name, hashedUrl) {
  const needles = [`${attr}="${name}"`, `${attr}="/${name}"`];
  for (const needle of needles) {
    html = html.split(needle).join(`${attr}="${hashedUrl}"`);
  }
  const prefix = `${attr}="/${name}?h=`;
  let index = 0;
  while ((index = html.indexOf(prefix, index)) !== -1) {
    const valueStart = index + `${attr}="`.length;
    const valueEnd = html.indexOf('"', valueStart);
    if (valueEnd < 0) break;
    html = html.slice(0, valueStart) + hashedUrl + html.slice(valueEnd);
    index = valueStart + hashedUrl.length;
  }
  return html;
}

const htmlFiles = listFiles(root).filter((file) => file.endsWith(".html"));
const names = Object.keys(hashes).sort((a, b) => b.length - a.length);
for (const htmlPath of htmlFiles) {
  let html = fs.readFileSync(htmlPath, "utf8");
  for (const name of names) {
    const hashedUrl = `/${name}?h=${hashes[name]}`;
    html = rewriteAttr(html, "src", name, hashedUrl);
    html = rewriteAttr(html, "href", name, hashedUrl);
  }
  fs.writeFileSync(htmlPath, html);
}

console.log(`Assets stampés (${Object.keys(hashes).length}) dans ${root}`);
