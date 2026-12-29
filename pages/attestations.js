/* Page "attestations" : frontière window.Humana (app.js).
 * Plus de dépendance au scope global. Source maintenue dans pages/.
 */
(function (H) {
  "use strict";
  const SHOW_NEW_ATTESTATION_CARD = false;
  function salaryAdvanceFormCard() {
    const quota = H.getSalaryAdvanceQuota();
    const blocked = !quota.ok;
    return `
        <article class="card form-card" data-guide="hr-advance">
          ${quota.reason ? `<p class="data-note">${H.escapeHtml(quota.reason)}</p>` : ""}
          <form id="salary-advance-form" class="feature-form">
            <label>
              Type d'avance
              <select name="advance_kind" required${blocked ? " disabled" : ""}>
                <option value="">Choisir</option>
                <option value="exceptionnelle">Exceptionnelle</option>
                <option value="normale">Standard</option>
              </select>
            </label>
            <label>
              Montant
              <input type="number" name="amount" min="1" step="0.01" required placeholder="..."${blocked ? " disabled" : ""}>
            </label>
            <label>
              Commentaire
              <textarea name="reason" rows="4" maxlength="400" placeholder="..." required${blocked ? " disabled" : ""}></textarea>
            </label>
            <button type="submit" class="primary"${blocked ? " disabled" : ""}>Envoyer la demande</button>
          </form>
        </article>`;
  }

  function leaveRequestFormCard() {
    const chain = H.getLeaveValidatorChain(H.session?.user?.id);
    const now = new Date();
    const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    return `
        <article class="card form-card" data-guide="leave-form">
          ${H.cardHeading("Demande absence")}
          <form id="leave-form" class="feature-form">
            <input type="hidden" name="type" value="DEPART">
            <label>
              Type
              <input type="text" value="Départ anticipé" readonly>
            </label>
            <label>
              Date
              <input type="date" name="start" value="${todayKey}" min="${todayKey}" max="${todayKey}" readonly required>
            </label>
            <label>
              Heure de départ
              <input type="time" name="depart_time" required>
            </label>
            <label>
              Commentaire
              <textarea name="comment" rows="3" maxlength="400" placeholder="Precisez le contexte si besoin..."></textarea>
            </label>
            <button type="submit" class="primary">Envoyer la demande</button>
          </form>
          <p class="hierarchy-meta">Validation : ${H.escapeHtml(H.leaveChainLabel(chain) || "N+1 → Directeur / RH")}. Directeur et RH sont interchangeables.</p>
        </article>`;
  }

  function hrTypeDropdown(placeholder, types, options = {}) {
    const single = Boolean(options.single);
    const inputType = single ? "radio" : "checkbox";
    const blocked = new Set(options.blockedTypes || []);
    return `
              <div class="hr-dropdown" data-hr-dropdown data-placeholder="${H.escapeHtml(placeholder)}"${single ? " data-hr-single" : ""}>
                <button type="button" class="hr-dropdown__toggle is-placeholder" data-hr-toggle aria-expanded="false" aria-haspopup="listbox">
                  <span data-hr-summary>${H.escapeHtml(placeholder)}</span>
                </button>
                <div class="hr-dropdown__menu" role="listbox" aria-multiselectable="${single ? "false" : "true"}">
                  ${single || !types.length ? "" : (H.renderMultiSelectAll ? H.renderMultiSelectAll(0, types.length) : "")}
                  ${types.map((type) => {
                    const used = blocked.has(type);
                    const next = options.blockedNext?.[type];
                    const hint = used
                      ? (next ? ` — disponible le ${next}` : " — déjà demandé il y a moins de 3 mois")
                      : "";
                    return `
                    <label${used ? ' class="is-disabled"' : ""}>
                      <input type="${inputType}" name="types" value="${H.escapeHtml(type)}"${used ? " disabled" : ""}>
                      <span>${H.escapeHtml(type)}${H.escapeHtml(hint)}</span>
                    </label>`;
                  }).join("")}
                </div>
              </div>`;
  }

  function attestationsPage() {
    if (!H.isNavPageVisible("attestations")) {
      return `<article class="card"><p class="empty-state">L'onglet Demande RH n'est pas disponible pour votre profil.</p></article>`;
    }

    const requestPage = H.paginateList("hr-mine", H.filterTableRows("hr-mine", H.getOwnHrRequests(), (request) => [
      request.kind,
      request.type,
      request.reason,
      request.amount,
      request.advanceKind,
      request.status,
      request.created
    ].join(" ")));
    const quota = SHOW_NEW_ATTESTATION_CARD ? H.getAttestationQuota() : null;
    const attestationBlocked = Boolean(quota?.allBlocked);

    return `
      ${H.renderHrValidationInbox()}
      ${H.renderHrTeamFollowup()}
      <div class="feature-grid feature-grid--hr">
        ${salaryAdvanceFormCard()}
        ${leaveRequestFormCard()}
        ${SHOW_NEW_ATTESTATION_CARD ? `<article class="card form-card">
          ${H.cardHeading("Nouvelle attestation")}
          <p class="data-note">Un même type d'attestation ne peut être demandé qu'une fois tous les ${quota.cooldownMonths} mois, à compter de la date de la dernière demande.</p>
          ${quota.blockedTypes.length ? `<p class="data-note">Déjà demandé : ${H.escapeHtml(quota.blockedTypes.map((type) => {
            const next = quota.byType[type]?.nextAvailableLabel;
            return next ? `${type} (prochaine le ${next})` : type;
          }).join(", "))}.</p>` : ""}
          <form id="attestation-form" class="feature-form">
            <label class="hr-select">
              Types de documents
              ${hrTypeDropdown("Choisir une ou plusieurs attestations", H.attestationTypes, { blockedTypes: quota.blockedTypes, blockedNext: quota.blockedNext })}
            </label>
            <label>
              Motif / précision
              <textarea name="reason" rows="4" maxlength="400" placeholder="Ex. dossier de location, banque, administration..." required${attestationBlocked ? " disabled" : ""}></textarea>
            </label>
            <button type="submit" class="primary"${attestationBlocked ? " disabled" : ""}>Envoyer la demande</button>
          </form>
        </article>` : ""}
        <article class="card form-card" data-guide="hr-other">
          <form id="other-request-form" class="feature-form">
            <label class="hr-select">
              Type de demande
              ${hrTypeDropdown("Choisir une demande", H.otherRequestTypes, { single: true })}
            </label>
            <label data-other-detail hidden>
              Précisez
              <input type="text" name="other_detail" maxlength="120" placeholder="Ex. mutuelle, prestataire, dossier...">
            </label>
            <label>
              Motif / précision
              <textarea name="reason" rows="4" maxlength="400" placeholder="Ex. erreur de bulletin, question mutuelle..." required></textarea>
            </label>
            <button type="submit" class="primary">Envoyer la demande</button>
          </form>
        </article>
      </div>
      <article class="card table-card page-spacer" data-guide="hr-mine">
        ${H.tableSearchBar("hr-mine", "Type, détail, statut…")}
        <p class="hierarchy-meta">Prise en charge (dépôt) → Validé ou Refusé par le RH ou le Directeur. Si le RH rectifie une avance, le montant retenu et le motif s'affichent ici.</p>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Type</th><th>Détail</th><th>Date</th><th>Statut</th></tr></thead>
            <tbody>${H.hrRequestRows(requestPage.items)}</tbody>
          </table>
        </div>
        ${H.renderTablePager(requestPage)}
      </article>`;
  }

  (H.pages = H.pages || {})["attestations"] = attestationsPage;
})(window.Humana);
