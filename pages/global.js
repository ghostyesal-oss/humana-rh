/* Page "global" : frontière window.Humana (app.js).
 * Plus de dépendance au scope global. Source maintenue dans pages/.
 */
(function (H) {
  "use strict";
  function globalPage() {
    if (!H.canViewGlobal()) {
      return `<article class="card"><p class="empty-state">Accès au tableau de bord global réservé aux managers et administrateurs.</p></article>`;
    }
    if (!H.usesDatabase() && !H.demoMode) {
      return `<article class="card"><p class="empty-state">Connectez-vous avec Microsoft pour consulter le tableau de bord global.</p></article>`;
    }

    H.ensureGlobalFilters();
    const data = H.buildGlobalDashboardData();
    const deptOptions = typeof H.planningDeptOptions === "function" ? H.planningDeptOptions() : H.PLANNING_DEPTS;
    const dept = data.dept || H.globalFilters.dept || "all";
    const scope = H.globalFilters.scope || "all";
    const people = typeof H.globalCollaboratorOptions === "function" ? H.globalCollaboratorOptions() : [];
    const managers = typeof H.globalTeamManagerOptions === "function" ? H.globalTeamManagerOptions() : [];
    const scopeLabel = typeof H.globalScopeLabel === "function" ? H.globalScopeLabel() : "vue globale";
    const personId = H.globalFilters.personId || "";
    const managerId = H.globalFilters.managerId || "";
    const roles = typeof H.globalRoleOptions === "function" ? H.globalRoleOptions() : [];
    const role = H.globalFilters.role || "";

    return `
      <p class="data-note">Vacation : ${H.escapeHtml(data.deptLabel || "Tous")} · Périmètre : ${H.escapeHtml(scopeLabel)} · ${data.profiles.length} collaborateur${data.profiles.length > 1 ? "s" : ""} · Du ${H.formatDate(data.range.start)} au ${H.formatDate(data.range.end)}.</p>
      <details class="collapse-panel page-spacer"${H.isFilterPanelOpen("global") ? " open" : ""} data-filter-panel="global" data-guide="global-period">
        <summary>Filtres</summary>
        <form id="global-filter" class="feature-form team-punches-filter collapse-panel-form">
          <div class="form-row global-filter-fields">
            <label>
              Vacation
              <select id="global-dept" name="dept">
                ${deptOptions.map((item) => `<option value="${item.id}"${item.id === dept ? " selected" : ""}>${H.escapeHtml(item.label)}</option>`).join("")}
              </select>
            </label>
            <label>
              Périmètre
              <select id="global-scope" name="scope">
                <option value="all"${scope === "all" ? " selected" : ""}>Vue globale</option>
                <option value="person"${scope === "person" ? " selected" : ""}>Collaborateur</option>
                <option value="team"${scope === "team" ? " selected" : ""}>Équipe</option>
                <option value="role"${scope === "role" ? " selected" : ""}>Rôle</option>
              </select>
            </label>
            ${scope === "role" ? `
            <label>
              Rôle
              <select id="global-role" name="role">
                <option value="">Choisir un rôle</option>
                ${roles.length
                  ? roles.map((item) => `
                  <option value="${H.escapeHtml(item.id)}"${item.id === role ? " selected" : ""}>${H.escapeHtml(item.label)} (${item.count})</option>`).join("")
                  : `<option value="" disabled>Aucun rôle dans cette vacation</option>`}
              </select>
            </label>` : ""}
            ${scope === "person" ? `
            <label>
              Collaborateur
              <select id="global-person" name="personId">
                <option value="">Choisir un collaborateur</option>
                ${people.map((profile) => `
                  <option value="${profile.id}"${profile.id === personId ? " selected" : ""}>${H.escapeHtml(profile.full_name || "Sans nom")}</option>`).join("")}
              </select>
            </label>` : ""}
            ${scope === "team" ? `
            <label>
              Manager d'équipe
              <select id="global-manager" name="managerId">
                <option value="">Choisir un manager</option>
                ${managers.length
                  ? managers.map((profile) => `
                  <option value="${profile.id}"${profile.id === managerId ? " selected" : ""}>${H.escapeHtml(profile.full_name || "Sans nom")}</option>`).join("")
                  : `<option value="" disabled>Aucun manager dans cette vacation</option>`}
              </select>
            </label>` : ""}
            <label>
              Du
              <input type="date" name="start" value="${H.escapeHtml(data.range.start)}" required>
            </label>
            <label>
              Au
              <input type="date" name="end" value="${H.escapeHtml(data.range.end)}" required>
            </label>
          </div>
          <div class="team-punches-actions">
            <button type="submit" class="primary">Actualiser</button>
          </div>
        </form>
      </details>
      ${scope === "person" && !personId
        ? `<article class="card"><p class="empty-state">Choisissez un collaborateur pour afficher ses indicateurs.</p></article>`
        : scope === "team" && !managerId
          ? `<article class="card"><p class="empty-state">Choisissez un manager pour afficher le taux de son équipe.</p></article>`
          : scope === "role" && !role
            ? `<article class="card"><p class="empty-state">Choisissez un rôle pour afficher ses indicateurs.</p></article>`
            : `${H.renderGlobalKpiCards(data)}
      <div class="global-charts-grid" data-guide="global-charts">
        ${H.renderGlobalDailyChart(data)}
        ${H.renderGlobalDonut(data)}
        ${H.renderGlobalTopDelays(data)}
        ${H.renderGlobalDepartments(data)}
      </div>
      ${H.renderGlobalAbsenceTable(data)}`}`;
  }

  (H.pages = H.pages || {})["global"] = globalPage;
})(window.Humana);
