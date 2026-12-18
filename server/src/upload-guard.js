const POSTER_MAX = 5 * 1024 * 1024;
const DOCUMENT_MAX = 10 * 1024 * 1024;

function refuse(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

function startsWith(buffer, bytes) {
  if (buffer.length < bytes.length) return false;
  return bytes.every((byte, index) => buffer[index] === byte);
}

function extensionOf(filePath) {
  const name = String(filePath || "").split("/").pop() || "";
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
}

function isJpeg(buffer) {
  return startsWith(buffer, [0xff, 0xd8, 0xff]);
}

function isPng(buffer) {
  return startsWith(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
}

function isGif(buffer) {
  const head = buffer.subarray(0, 6).toString("ascii");
  return head === "GIF87a" || head === "GIF89a";
}

function isWebp(buffer) {
  return buffer.length >= 12
    && buffer.subarray(0, 4).toString("ascii") === "RIFF"
    && buffer.subarray(8, 12).toString("ascii") === "WEBP";
}

function isPdf(buffer) {
  return buffer.subarray(0, 5).toString("ascii") === "%PDF-";
}

function isOle(buffer) {
  return startsWith(buffer, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
}

function isZip(buffer) {
  return startsWith(buffer, [0x50, 0x4b, 0x03, 0x04])
    || startsWith(buffer, [0x50, 0x4b, 0x05, 0x06])
    || startsWith(buffer, [0x50, 0x4b, 0x07, 0x08]);
}

function isPlainText(buffer) {
  if (!buffer.length || buffer.includes(0)) return false;
  const sample = buffer.subarray(0, Math.min(buffer.length, 4096)).toString("utf8");
  return !sample.includes("\uFFFD");
}

function posterAllowed(buffer, ext) {
  if (ext === "jpg" || ext === "jpeg") return isJpeg(buffer);
  if (ext === "png") return isPng(buffer);
  if (ext === "gif") return isGif(buffer);
  if (ext === "webp") return isWebp(buffer);
  return false;
}

function documentAllowed(buffer, ext) {
  if (ext === "pdf") return isPdf(buffer);
  if (ext === "jpg" || ext === "jpeg") return isJpeg(buffer);
  if (ext === "png") return isPng(buffer);
  if (ext === "webp") return isWebp(buffer);
  if (ext === "doc" || ext === "xls") return isOle(buffer);
  if (ext === "docx" || ext === "xlsx") return isZip(buffer);
  if (ext === "txt" || ext === "csv") return isPlainText(buffer);
  return false;
}

export function assertUploadContent(bucket, filePath, buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) {
    throw refuse("Fichier manquant.");
  }
  const payslip = bucket === "hr-documents" && String(filePath || "").startsWith("payslips/");
  const max = bucket === "event-posters" ? POSTER_MAX : DOCUMENT_MAX;
  if (buffer.length > max) {
    const mb = Math.round(max / (1024 * 1024));
    throw refuse(`Fichier trop volumineux (max ${mb} Mo).`);
  }
  const ext = extensionOf(filePath);
  const ok = bucket === "event-posters"
    ? posterAllowed(buffer, ext)
    : payslip
      ? ext === "pdf" && isPdf(buffer)
      : bucket === "hr-documents" && documentAllowed(buffer, ext);
  if (!ok) throw refuse("Format de fichier non autorisé.");
}
