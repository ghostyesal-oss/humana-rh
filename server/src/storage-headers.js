export function storageDownloadHeaders(filePath) {
  const name = String(filePath || "").split("/").pop() || "document";
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "";
  const types = {
    pdf: "application/pdf",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
    txt: "text/plain; charset=utf-8",
    csv: "text/csv; charset=utf-8",
    doc: "application/msword",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xls: "application/vnd.ms-excel",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  };
  const inline = ["pdf", "png", "jpg", "jpeg", "webp"].includes(ext);
  const safeName = name.replace(/["\\\r\n]/g, "_");
  return {
    contentType: types[ext] || "application/octet-stream",
    disposition: `${inline ? "inline" : "attachment"}; filename="${safeName}"`
  };
}
