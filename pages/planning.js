/* Page "planning" : frontière window.Humana (app.js).
 * Plus de dépendance au scope global. Source maintenue dans pages/.
 */
(function (H) {
  "use strict";
  function planningPage() {
    if (!H.canViewPlanning()) {
      return `<article class="card"><p class="empty-state">L'onglet Planning n'est pas disponible pour votre profil.</p></article>`;
    }
    const model = H.filterPlanningModel(H.buildPlanningModel());
    const monthLabel = model.cursor.toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
    return `
      <div class="planning-toolbar" data-guide="planning-tools">
        <div class="segmented" role="tablist">
          <button type="button" class="planning-tab${H.planningState.tab === "grid" ? " is-active" : ""}" data-planning-tab="grid">Planning</button>
          <button type="button" class="planning-tab${H.planningState.tab === "log" ? " is-active" : ""}" data-planning-tab="log">Log</button>
          <button type="button" class="planning-tab${H.planningState.tab === "gaps" ? " is-active" : ""}" data-planning-tab="gaps">Écarts</button>
        </div>
        <div class="planning-filters">
          <label>
            Département
            <select id="planning-dept">
              ${(H.planningDeptOptions ? H.planningDeptOptions() : H.PLANNING_DEPTS).map((item) => `<option value="${item.id}"${item.id === model.dept ? " selected" : ""}>${item.label}</option>`).join("")}
            </select>
          </label>
          <div class="planning-month">
            <button type="button" class="outline-button" id="planning-prev">‹</button>
            <strong>${H.escapeHtml(monthLabel)}</strong>
            <button type="button" class="outline-button" id="planning-next">›</button>
          </div>
          ${H.canImportPlanning() ? `
          <button type="button" class="outline-button" id="planning-tt-rotate" title="R&D : 3 j. TT/semaine · CS et CES : 2 j. TT/semaine">Générer planning du mois</button>` : ""}
        </div>
      </div>
      ${H.canImportPlanning() ? `<p class="hierarchy-meta">Génération : la règle de télétravail de chaque personne (Aucun, 1, 2 ou 3 jours). Sans règle enregistrée : R&amp;D 3 jours, CS et CES 2 jours. Les semaines à cheval entre deux mois sont incluses. Le bureau n'est jamais vide.</p>` : ""}
      ${H.planningState.importNotice ? `<p class="planning-import-notice">${H.escapeHtml(H.planningState.importNotice)}</p>` : ""}
      ${H.renderPlanningAssignPanel()}
      ${H.renderPlanningDelayInbox(model)}
      ${H.renderJustifiedAbsenceInbox(model)}
      ${H.renderUnjustifiedAbsenceInbox(model)}
      ${H.renderPlanningPunchDetail(model)}
      ${H.tableSearchBar("planning", "Nom, matricule, équipe…", "planning,planning-log")}
      ${H.planningState.tab === "log" ? H.renderPlanningLog(model)
        : H.planningState.tab === "gaps" ? H.renderPlanningGaps(model)
        : H.renderPlanningGrid(model)}`;
  }

  (H.pages = H.pages || {})["planning"] = planningPage;
})(window.Humana);
