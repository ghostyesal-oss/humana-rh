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
    const tab = H.globalReportTab === "absenteisme" ? "absenteisme" : "synthese";
    const tabs = `
      <div class="segmented global-report-tabs" role="tablist" aria-label="Vues du rapport">
        <button type="button" class="planning-tab${tab === "synthese" ? " is-active" : ""}" data-global-tab="synthese" role="tab" aria-selected="${tab === "synthese" ? "true" : "false"}">Synthèse</button>
        <button type="button" class="planning-tab${tab === "absenteisme" ? " is-active" : ""}" data-global-tab="absenteisme" role="tab" aria-selected="${tab === "absenteisme" ? "true" : "false"}">Absentéisme</button>
      </div>`;

    if (tab === "absenteisme") {
      const data = H.buildAbsenteeismData();
      return `
        ${tabs}
        <p class="data-note">Absentéisme · Périmètre : ${H.escapeHtml(typeof H.absenteeismScopeLabel === "function" ? H.absenteeismScopeLabel() : "vue globale")} · ${data.profiles.length} collaborateur${data.profiles.length > 1 ? "s" : ""} · Du ${H.formatDate(data.range.start)} au ${H.formatDate(data.range.end)}.</p>
        ${H.renderAbsenteeismPanel(data)}`;
    }

    const data = H.buildGlobalDashboardData();
    const deptOptions = typeof H.planningDeptOptions === "function" ? H.planningDeptOptions() : H.PLANNING_DEPTS;
    const dept = data.dept || H.globalFilters.dept || "all";
    const scope = H.globalFilters.scope || "all";
    const scopeLabel = typeof H.globalScopeLabel === "function" ? H.globalScopeLabel() : "vue globale";
    const scopeReady = typeof H.globalScopeHasSelection === "function" ? H.globalScopeHasSelection() : true;

    return `
      ${tabs}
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
            ${scope !== "all" && typeof H.renderGlobalScopeMultiFilter === "function" ? H.renderGlobalScopeMultiFilter() : ""}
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
      ${scope !== "all" && !scopeReady
        ? `<article class="card"><p class="empty-state">Choisissez au moins une valeur dans la liste pour afficher les indicateurs.</p></article>`
            : `${H.renderGlobalKpiCards(data)}
      <div class="global-charts-grid" data-guide="global-charts">
        ${H.renderGlobalWeeklyAbsenceChart(data)}
        ${H.renderGlobalBuAbsenceChart(data)}
        ${H.renderGlobalTopDelays(data)}
        ${H.renderGlobalDepartments(data)}
      </div>
      ${H.renderGlobalAbsenceTable(data)}`}`;
  }

  (H.pages = H.pages || {})["global"] = globalPage;
})(window.Humana);
