/* Page "documents" : frontière window.Humana (app.js).
 * Plus de dépendance au scope global. Source maintenue dans pages/.
 */
(function (H) {
  "use strict";
  function documentsPage() {
    if (!H.isNavPageVisible("documents")) {
      return `<article class="card"><p class="empty-state">L'onglet Documents partagés n'est pas disponible pour votre profil.</p></article>`;
    }

    const canShare = H.canShareHrDocuments();
    const docs = H.getHrDocuments();
    const preview = H.appData.documentPreview;
    const docsPage = H.paginateList("shared-docs", H.filterTableRows("shared-docs", docs, (doc) => [
      doc.title,
      doc.description,
      doc.category,
      doc.visibility
    ].join(" ")));

    const shareCard = canShare ? `
      <article class="card form-card">
        ${H.cardHeading("Partager un document")}
        <form id="admin-hr-doc-form" class="feature-form" enctype="multipart/form-data">
          <label>
            Titre
            <input type="text" name="title" maxlength="140" required placeholder="Ex. Règlement intérieur">
          </label>
          <label>
            Description
            <input type="text" name="description" maxlength="500" placeholder="Courte description">
          </label>
          <label>
            Catégorie
            <input type="text" name="category" maxlength="80" value="General">
          </label>
          <label>
            Visibilité
            <select name="visibility">
              ${H.EVENT_VISIBILITIES.map((vis) => `<option value="${vis.id}">${H.escapeHtml(vis.label)}</option>`).join("")}
            </select>
          </label>
          <label class="file-upload">
            Fichier à partager
            <input type="file" name="file" accept=".pdf,.doc,.docx,.xls,.xlsx,.png,.jpg,.jpeg,application/pdf" required>
            <span class="file-upload-hint">PDF, Word, Excel ou image — maximum 10 Mo</span>
          </label>
          <button type="submit" class="primary">Partager le document</button>
        </form>
        ${H.usesDatabase() ? "" : `<p class="hierarchy-meta">En démo, le document reste visible dans cette session.</p>`}
      </article>` : "";

    const previewCard = preview ? `
      <aside class="card documents-preview" aria-label="Aperçu du document">
        <div class="documents-preview-head">
          <h3>${H.escapeHtml(preview.title || "Document")}</h3>
          <button type="button" class="outline-button" data-close-hr-doc>Fermer</button>
        </div>
        ${preview.kind === "image"
          ? `<img class="documents-preview-image" src="${H.escapeHtml(preview.url)}" alt="${H.escapeHtml(preview.title || "Document")}">`
          : `<iframe class="documents-preview-frame" title="${H.escapeHtml(preview.title || "Document")}" src="${H.escapeHtml(preview.url)}"></iframe>`}
      </aside>` : "";

    return `
      <div class="documents-layout${preview ? " has-preview" : ""}">
        <div class="documents-main">
          ${shareCard}
          <article class="card table-card${canShare ? " page-spacer" : ""}">
            <div class="toolbar"><h3>Documents partagés par la RH</h3></div>
            <div class="table-wrap">
              <table>
                <thead><tr><th>Document</th><th>Catégorie</th><th>Visibilité</th><th>Date</th></tr></thead>
                <tbody>
                  ${docsPage.items.length
                    ? docsPage.items.map((doc) => `
                      <tr>
                        <td>
                          <strong>${H.escapeHtml(doc.title)}</strong><br>
                          <small>${H.escapeHtml(doc.description || "")}</small>
                          <div class="documents-row-actions">
                            <button type="button" class="outline-button" data-open-hr-doc="${H.escapeHtml(doc.id)}">Ouvrir</button>
                            ${canShare ? `<button type="button" class="outline-button admin-delete-hr-doc" data-doc-id="${H.escapeHtml(doc.id)}" data-storage-path="${H.escapeHtml(doc.storage_path || "")}">Retirer</button>` : ""}
                          </div>
                        </td>
                        <td>${H.escapeHtml(doc.category || "General")}</td>
                        <td>${H.escapeHtml(H.eventVisibilityLabel(doc.visibility || "all"))}</td>
                        <td>${H.formatDate(doc.published_at)}</td>
                      </tr>`).join("")
                    : `<tr><td colspan="4" class="empty-cell">Aucun document partagé pour le moment.</td></tr>`}
                </tbody>
              </table>
            </div>
            ${H.renderTablePager(docsPage)}
          </article>
        </div>
        ${previewCard}
      </div>`;
  }

  (H.pages = H.pages || {})["documents"] = documentsPage;
})(window.Humana);
