#!/usr/bin/env node
/**
 * Minifie JS et CSS de la copie déployée.
 * À lancer avant stamp-assets.mjs, sur /srv, pas sur le working tree.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");

const args = process.argv.slice(2);
const rootIdx = args.indexOf("--root");
const root = path.resolve(rootIdx >= 0 ? args[rootIdx + 1] : ".");
const here = path.dirname(fileURLToPath(import.meta.url));

function listFiles(dir, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listFiles(full, acc);
    else acc.push(full);
  }
  return acc;
}

const skipNames = new Set(["config.js"]);
const files = ["js", "pages", "css"]
  .flatMap((dir) => listFiles(path.join(root, dir)))
  .filter((file) => /\.(js|css)$/i.test(file))
  .filter((file) => !skipNames.has(path.basename(file)));

if (!files.length) {
  throw new Error(`Aucun fichier JS/CSS à minifier dans ${root}`);
}

for (const file of files) {
  const source = fs.readFileSync(file, "utf8");
  const loader = file.endsWith(".css") ? "css" : "js";
  const result = esbuild.transformSync(source, {
    loader,
    minify: true,
    legalComments: "none",
    target: loader === "js" ? "es2018" : undefined
  });
  fs.writeFileSync(file, result.code);
}

const appPath = path.join(root, "js", "app.js");
if (fs.existsSync(appPath)) {
  const appSrc = fs.readFileSync(appPath, "utf8");
  const hasMarkers = appSrc.includes("HUMANA_ASSET_HASHES_START") && appSrc.includes("HUMANA_ASSET_HASHES_END");
  const hasSentinel = appSrc.includes("__humanaHashPending");
  if (!hasMarkers && !hasSentinel) {
    throw new Error("La minification a retiré l'emplacement des hashes dans js/app.js");
  }
}

console.log(`Assets minifiés (${files.length}) dans ${root} depuis ${here}`);
