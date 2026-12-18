import assert from "node:assert/strict";
import test from "node:test";
import { assertUploadContent } from "../src/upload-guard.js";

const pdf = Buffer.from("%PDF-1.4\n%");
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const html = Buffer.from("<html><script>alert(1)</script></html>");

test("un PDF de bulletin est accepté", () => {
  assert.doesNotThrow(() => assertUploadContent("hr-documents", "payslips/u1/bulletin.pdf", pdf));
});

test("une affiche JPEG est acceptée", () => {
  assert.doesNotThrow(() => assertUploadContent("event-posters", "posters/affiche.jpg", jpeg));
});

test("un HTML déguisé en PDF est refusé", () => {
  assert.throws(
    () => assertUploadContent("hr-documents", "docs/note.pdf", html),
    /Format de fichier non autorisé/
  );
});

test("un bulletin qui n'est pas un PDF est refusé", () => {
  assert.throws(
    () => assertUploadContent("hr-documents", "payslips/u1/bulletin.pdf", jpeg),
    /Format de fichier non autorisé/
  );
});
