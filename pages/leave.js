/* Page "leave" : frontière window.Humana (app.js).
 * Plus de dépendance au scope global. Source maintenue dans pages/.
 */
(function (H) {
  "use strict";
  function leavePage() {
    if (!H.isNavPageVisible("leave")) {
      return `<article class="card"><p class="empty-state">L'onglet Congés n'est pas disponible pour votre profil.</p></article>`;
    }

    const requests = H.getLeaveRequests().filter((request) => H.isLeaveCalendarAbsence(request));
    const mineRequests = H.hasOrgWideAccess() || H.hasDirectReports()
      ? requests
      : requests.filter((request) => (request.userId || request.user_id) === H.session?.user?.id);
    const balances = H.getLeaveBalances();
    const pendingAll = H.pendingLeaveForValidator().filter((request) => H.isLeaveCalendarAbsence(request));
    const pendingPage = H.paginateList("leave-pending", H.filterTableRows("leave-pending", pendingAll, (request) => [
      request.name,
      H.profileSearchText(H.profileById(request.userId || request.user_id)),
      request.type,
      request.motif,
      request.comment,
      request.status
    ].join(" ")));
    const minePage = H.paginateList("leave-mine", H.filterTableRows("leave-mine", mineRequests, (request) => [
      H.profileSearchText(H.profileById(request.userId || request.user_id)),
      request.type,
      request.motif,
      request.comment,
      request.status
    ].join(" ")));
    const months = H.seniorityMonths();
    const carryFlag = balances[0] && balances[0].remaining > 3 && new Date().getMonth() === 11;

    return `
      ${carryFlag ? `<p class="data-note">Alerte de report : plus de 3 jours de CP restants au 31/12. Le solde non consommé est reportable une seule année.</p>` : ""}
      ${months < 6 && !H.hasOrgWideAccess() ? `<p class="data-note">Ancienneté : ${months} mois. La durée légale requise est de 6 mois, sauf dérogation RH.</p>` : ""}
      <section class="balance-grid" data-guide="leave-balances">
        ${balances.map((balance) => H.balanceCard(balance)).join("")}
      </section>
      ${H.renderLeaveCalendar()}
      ${pendingAll.length ? `
      <article class="card table-card page-spacer" data-guide="leave-pending">
        ${H.tableSearchBar("leave-pending")}
        <p class="hierarchy-meta">Après le N+1 (et le N+2 s'il existe), le Directeur ou le RH valide — un seul visa suffit.</p>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Collaborateur</th><th>Type</th><th>Période</th><th>Statut</th><th></th></tr></thead>
            <tbody>
              ${pendingPage.items.length ? pendingPage.items.map((request) => `
                <tr>
                  <td>${H.escapeHtml(request.name || H.profileById(request.userId || request.user_id)?.full_name || H.getUserName())}</td>
                  <td>${H.escapeHtml(request.type)}${request.motif ? `<br><small>${H.escapeHtml(request.motif)}</small>` : ""}</td>
                  <td>${H.formatDate(request.start)} - ${H.formatDate(request.end)} · ${H.leaveIsHoursUnit(request) ? `${request.hours || 0} h` : `${request.days || 0} j`}</td>
                  <td>${H.badge(request.status)}</td>
                  <td>
                    <button type="button" class="primary leave-approve" data-leave-id="${request.id}">Valider</button>
                    <button type="button" class="outline-button leave-reject" data-leave-id="${request.id}">Refuser</button>
                  </td>
                </tr>`).join("") : `<tr><td colspan="5" class="empty-cell">Aucun résultat pour cette recherche.</td></tr>`}
            </tbody>
          </table>
        </div>
        ${H.renderTablePager(pendingPage)}
      </article>` : ""}
      <article class="card table-card page-spacer" data-guide="leave-mine">
        ${H.tableSearchBar("leave-mine", "Type, période, statut…")}
        <div class="table-wrap">
          <table>
            <thead><tr><th>Type</th><th>Période</th><th>Durée</th><th>Justificatif</th><th>Statut</th></tr></thead>
            <tbody>${H.leaveRows(minePage.items)}</tbody>
          </table>
        </div>
        ${H.renderTablePager(minePage)}
      </article>`;
  }

  (H.pages = H.pages || {})["leave"] = leavePage;
})(window.Humana);
