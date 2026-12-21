import test from "node:test";
import assert from "node:assert/strict";
import { storageDownloadHeaders } from "../src/storage-headers.js";

test("un PDF partagé s'ouvre dans le navigateur", () => {
  const headers = storageDownloadHeaders("docs/1710000000-reglement.pdf");
  assert.equal(headers.contentType, "application/pdf");
  assert.match(headers.disposition, /^inline;/);
});

test("un fichier Word reste un téléchargement", () => {
  const headers = storageDownloadHeaders("docs/1710000000-note.docx");
  assert.equal(headers.contentType, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  assert.match(headers.disposition, /^attachment;/);
});
