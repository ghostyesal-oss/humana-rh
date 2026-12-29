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
    const ownPlanning = typeof H.planningOwnView === "function" && H.planningOwnView();
    const tab = H.planningState.tab || "grid";
    const onGrid = tab === "grid";
    const onLog = tab === "log";
    const onGaps = tab === "gaps";
    const logPanels = onLog ? `
      ${H.renderUnjustifiedAbsenceInbox(model)}
      ${H.renderPlanningPunchDetail(model)}` : "";
    const gapPanels = onGaps ? `
      ${typeof H.renderPlanningCorrectionInbox === "function" ? H.renderPlanningCorrectionInbox(model) : ""}
      ${H.renderPlanningDelayInbox(model)}` : "";
    return `
      <div class="planning-toolbar" data-guide="planning-tools">
        <div class="segmented" role="tablist">
          <button type="button" class="planning-tab${onGrid ? " is-active" : ""}" data-planning-tab="grid">Planning</button>
          <button type="button" class="planning-tab${onLog ? " is-active" : ""}" data-planning-tab="log">Log</button>
          <button type="button" class="planning-tab${onGaps ? " is-active" : ""}" data-planning-tab="gaps">Écarts</button>
        </div>
        <div class="planning-filters">
          ${ownPlanning ? "" : (H.renderPlanningDeptFilter ? H.renderPlanningDeptFilter() : `<label>
            Département
            <select id="planning-dept">
              ${(H.planningDeptOptions ? H.planningDeptOptions() : H.PLANNING_DEPTS).map((item) => `<option value="${item.id}"${item.id === model.dept ? " selected" : ""}>${item.label}</option>`).join("")}
            </select>
          </label>`)}
          ${H.renderPlanningAbsenceFilter ? H.renderPlanningAbsenceFilter() : ""}
          <div class="planning-month">
            <button type="button" class="outline-button" id="planning-prev">‹</button>
            <strong>${H.escapeHtml(monthLabel)}</strong>
            <button type="button" class="outline-button" id="planning-next">›</button>
          </div>
          ${onGrid && H.canGeneratePlanning() ? `
          <button type="button" class="outline-button" id="planning-tt-rotate" title="R&D : 3 j. TT/semaine · CS, CES et Administration : 2 j. TT/semaine">Générer planning du mois</button>` : ""}
        </div>
      </div>
      ${onGrid && H.canGeneratePlanning() ? `<p class="hierarchy-meta">Génération réservée au RH, au traffic manager et au resource manager. Le mois affiché est recalculé en entier. Le quota est vérifié chaque semaine : 2 jours veulent dire 2 jours dans chaque semaine, pas un total du mois. Sans règle enregistrée : R&amp;D 3 jours, CS, CES et Administration 2 jours. Une semaine à cheval sur deux mois compte comme une seule semaine. Les absences validées sont conservées. Le bureau n'est jamais vide.</p>` : ""}
      ${H.planningState.importNotice ? `<p class="planning-import-notice">${H.escapeHtml(H.planningState.importNotice)}</p>` : ""}
      ${typeof H.planningPunchesPending === "function" && H.planningPunchesPending() ? `<p class="hierarchy-meta">Pointages du mois en cours de chargement…</p>` : ""}
      ${onGrid ? H.renderPlanningAssignPanel() : ""}
      ${logPanels}
      ${gapPanels}
      ${onGrid ? H.tableSearchBar("planning", "Nom, prénom, matricule", "planning") : ""}
      ${onLog || onGaps ? ""
        : `${ownPlanning ? "" : `<div class="planning-export-bar" style="display:flex;justify-content:flex-end;margin:12px 0">
            <button type="button" id="planning-export" class="outline-button">Exporter le planning</button>
          </div>`}
          ${H.renderPlanningGrid(model)}
          ${H.renderRndOnsiteCalendar(model)}`}`;
  }

  (H.pages = H.pages || {})["planning"] = planningPage;
})(window.Humana);
