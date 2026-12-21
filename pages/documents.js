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

    return `
      ${shareCard}
      <article class="card table-card${canShare ? " page-spacer" : ""}">
        <div class="toolbar"><h3>Documents partagés par la RH</h3></div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Document</th><th>Catégorie</th><th>Visibilité</th><th>Date</th><th>Fichier</th>${canShare ? "<th></th>" : ""}</tr></thead>
            <tbody>
              ${docsPage.items.length
                ? docsPage.items.map((doc) => `
                  <tr>
                    <td><strong>${H.escapeHtml(doc.title)}</strong><br><small>${H.escapeHtml(doc.description || "")}</small></td>
                    <td>${H.escapeHtml(doc.category || "General")}</td>
                    <td>${H.escapeHtml(H.eventVisibilityLabel(doc.visibility || "all"))}</td>
                    <td>${H.formatDate(doc.published_at)}</td>
                    <td><a ${H.privateFileLinkAttributes("hr-document", doc)} target="_blank" rel="noopener noreferrer">Ouvrir</a></td>
                    ${canShare ? `<td><button type="button" class="outline-button admin-delete-hr-doc" data-doc-id="${H.escapeHtml(doc.id)}" data-storage-path="${H.escapeHtml(doc.storage_path || "")}">Retirer</button></td>` : ""}
                  </tr>`).join("")
                : `<tr><td colspan="${canShare ? 6 : 5}" class="empty-cell">Aucun document partagé pour le moment.</td></tr>`}
            </tbody>
          </table>
        </div>
        ${H.renderTablePager(docsPage)}
      </article>`;
  }

  (H.pages = H.pages || {})["documents"] = documentsPage;
})(window.Humana);
