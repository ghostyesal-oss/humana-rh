/* Page "hierarchy" : frontière window.Humana (app.js).
 * Plus de dépendance au scope global. Source maintenue dans pages/.
 */
(function (H) {
  "use strict";

  function chainStepLabel(profile, index, total) {
    if (index === total - 1) return "Vous";
    if (index === 0 && total > 1) {
      const title = String(profile?.job_title || "").toLowerCase();
      if (/\bhead\b|ceo|pdg|président|president|directeur général|directrice générale|\bdg\b/.test(title)) {
        return "Head";
      }
      if (/directeur|directrice|director|codir/.test(title)) return "Direction";
    }
    if (index === total - 2) return "Manager";
    return `N+${total - 1 - index}`;
  }

  function hierarchyPage() {
    if (!H.isNavPageVisible("hierarchy")) {
      return `<article class="card"><p class="empty-state">L'onglet Hiérarchie n'est pas disponible pour votre profil.</p></article>`;
    }

    if (!H.usesDatabase() && !H.demoMode) {
      return `<article class="card"><p class="empty-state">Connectez-vous avec Microsoft pour afficher l'organigramme de l'entreprise.</p></article>`;
    }

    const profiles = H.hierarchyOrgProfiles();
    const chain = H.getManagerChain(profiles, H.session.user.id);
    const tree = H.buildOrgTree(profiles);
    const manager = chain.length > 1 ? chain[chain.length - 2] : null;
    const directReports = H.hierarchyDirectReports(H.appData.orgProfiles, H.session.user.id);
    const searchQuery = H.hierarchySearch.trim();
    const searching = Boolean(searchQuery);
    const displayTree = searching ? H.filterOrgTree(tree, searchQuery) : tree;
    if (searching) H.prepareOrgSearchView(displayTree, searchQuery);
    const visibleCount = H.countOrgNodes(displayTree);

    return `
      <section class="hierarchy-grid" data-guide="hierarchy-line">
        <article class="card hierarchy-line-card">
          ${H.cardHeading("Ma ligne hiérarchique")}
          <ol class="chain-list">
            ${chain.map((profile, index) => `
              <li class="chain-item ${profile.id === H.session.user.id ? "is-me" : ""}">
                ${H.avatarForProfile(profile, index, "org-avatar")}
                <div>
                  <small>${chainStepLabel(profile, index, chain.length)}</small>
                  <strong>${H.escapeHtml(profile.full_name)}</strong>
                  <span>${H.escapeHtml(profile.job_title || "Collaborateur")}</span>
                </div>
              </li>`).join("")}
          </ol>
          ${manager
            ? `<p class="hierarchy-meta">Votre manager : <strong>${H.escapeHtml(manager.full_name)}</strong></p>`
            : `<p class="hierarchy-meta">Vous n'avez pas de manager assigné.</p>`}
        </article>
        <article class="card hierarchy-team-card">
          <div class="card-heading">
            <h3>Mon équipe directe</h3>
            <span class="hierarchy-result-count">${directReports.length}</span>
          </div>
          <div class="team-grid">
            ${directReports.length
              ? directReports.map((profile, index) => `
                <div class="team-chip">
                  ${H.avatarForProfile(profile, index, "org-avatar")}
                  <div>
                    <strong>${H.escapeHtml(profile.full_name)}</strong>
                    <span>${H.escapeHtml(profile.job_title || profile.job_family || "Collaborateur")}</span>
                  </div>
                </div>`).join("")
              : `<p class="empty-inline">Aucun collaborateur rattaché pour le moment.</p>`}
          </div>
        </article>
      </section>
      <article class="card page-spacer hierarchy-org-card" data-guide="hierarchy-tree">
        <div class="card-heading hierarchy-org-heading">
          <h3>Arborescence</h3>
          <span class="hierarchy-result-count" id="hierarchy-result-count">${searching ? `${visibleCount} resultat${visibleCount > 1 ? "s" : ""}` : `${profiles.length} collaborateurs`}</span>
        </div>
        <label class="hierarchy-search" for="hierarchy-search">
          <span class="hierarchy-search-icon" aria-hidden="true"></span>
          <input
            type="search"
            id="hierarchy-search"
            placeholder="Nom, prénom, matricule"
            value="${H.escapeHtml(searchQuery)}"
            autocomplete="off"
          >
        </label>
        <div class="org-tree-actions">
          <button type="button" class="outline-button" id="org-expand-level">Développer un niveau</button>
          <button type="button" class="outline-button" id="org-collapse-all">Tout réduire</button>
        </div>
        <p class="hierarchy-meta" id="hierarchy-tree-hint">${searching ? "La recherche montre les managers au-dessus et toute l'équipe en dessous." : "L'arborescence part du sommet (Head, puis directeurs, puis managers). Développez une vignette pour afficher son équipe."}</p>
        <div class="org-tree" id="org-tree">
          ${displayTree.length
            ? displayTree.map((node) => H.renderOrgNode(node)).join("")
            : `<p class="empty-state">Aucun collaborateur ne correspond à votre recherche.</p>`}
        </div>
        <p class="hierarchy-meta">${H.isAdmin() ? "Les administrateurs peuvent modifier la hiérarchie dans Administration." : "Contactez un administrateur pour modifier la hiérarchie."}</p>
      </article>`;
  }

  (H.pages = H.pages || {})["hierarchy"] = hierarchyPage;
})(window.Humana);
