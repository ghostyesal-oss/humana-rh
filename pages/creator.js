/* Page "creator" : frontière window.Humana (app.js).
 * Plus de dépendance au scope global. Source maintenue dans pages/.
 */
(function (H) {
  "use strict";
  function creatorPage() {
    if (!H.canAccessPage("creator")) {
      return `<article class="card"><p class="empty-state">Accès réservé au créateur de l'application.</p></article>`;
    }

    const creator = H.isCreator();
    const canSave = creator || H.isAdmin();
    const visibility = H.getNavVisibility();

    return `
      <article class="card form-card" data-guide="creator-matrix">
        <p class="creator-intro">Activez ou masquez chaque onglet pour chaque rôle. Les rôles Talent acquisition et Chargé de com suivent la colonne Collaborateur. Un collaborateur qui a une équipe suit la colonne Manager. Le créateur voit toujours tout. Les droits de sécurité propres à chaque onglet restent appliqués.</p>
        ${canSave ? "" : `<p class="data-note">Lecture seule : seul un administrateur ou le créateur peut enregistrer ces réglages.</p>`}
        <form id="creator-nav-form" class="feature-form creator-nav-form">
          <div class="table-wrap">
            <table class="creator-nav-table">
              <thead>
                <tr>
                  <th>Onglet</th>
                  ${H.NAV_VISIBILITY_AUDIENCES.map((audience) => `<th>${audience.label}</th>`).join("")}
                </tr>
              </thead>
              <tbody>
                ${H.NAV_VISIBILITY_PAGES.map((page) => `
                  <tr>
                    <td><strong>${page.label}</strong></td>
                    ${H.NAV_VISIBILITY_AUDIENCES.map((audience) => {
                      const locked = page.id === "reports" && audience.id === "employee";
                      const checked = !locked && visibility[page.id]?.[audience.id] !== false;
                      return `
                      <td>
                        <label class="creator-toggle">
                          <input
                            type="checkbox"
                            name="${page.id}_${audience.id}"
                            ${checked ? "checked" : ""}
                            ${locked || !canSave ? "disabled" : ""}
                          >
                          <span>${locked ? "Masqué" : "Visible"}</span>
                        </label>
                      </td>`;
                    }).join("")}
                  </tr>`).join("")}
              </tbody>
            </table>
          </div>
          ${canSave ? `<button type="submit" class="primary">Enregistrer les réglages</button>` : ""}
        </form>
      </article>
      ${creator ? `
      <article class="card form-card page-spacer">
        ${H.cardHeading("Accès IBI")}
        <p class="creator-intro">Le bouton Canva de l'en-tête reste masqué, sauf pour les deux ou trois adresses désignées ici. En mode démo, le bouton reste visible.</p>
        <form id="ibi-operators-form" class="feature-form">
          <div class="form-row">
            ${[0, 1, 2].map((index) => `
              <label>
                Personne ${index + 1}
                <input type="email" name="ibi_email_${index}" value="${H.escapeHtml(H.getIbiOperators()[index] || "")}" placeholder="prenom.nom@entreprise.fr">
              </label>`).join("")}
          </div>
          <button type="submit" class="primary">Enregistrer les accès IBI</button>
        </form>
        ${H.renderIbiAccessTable()}
      </article>
      ${H.renderCreatorAccountsSection()}` : ""}`;
  }

  (H.pages = H.pages || {})["creator"] = creatorPage;
})(window.Humana);
