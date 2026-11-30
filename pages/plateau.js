/* Page Plateau : plan d'étage et affectation des places.
 * Étage 12 fourni. L'étage 13 s'ajoutera quand son plan sera disponible.
 */
(function (H) {
  "use strict";

  const FLOORS = [
    { id: "12", label: "Étage 12", plan: "assets/plateau-etage-12.png" },
    { id: "13", label: "Étage 13", plan: "" }
  ];

  const ZONES = [
    { id: "12-quadra", floor: "12", name: "Zone 2 - QUADRA", seats: 11, color: "#7AA2E3" },
    { id: "12-learning", floor: "12", name: "Zone 3 - LEARNING", seats: 11, color: "#8B7EC8" },
    { id: "12-cloud", floor: "12", name: "Zone 1 - CLOUD HIT", seats: 10, color: "#5B8DEF" },
    { id: "12-tax", floor: "12", name: "Zone 4 - TAX", seats: 8, color: "#6FA8A0" },
    { id: "12-xrp-sprint", floor: "12", name: "Zone 5 - XRP SPRINT", seats: 10, color: "#4C8DFF" },
    { id: "12-payroll", floor: "12", name: "Zone 6 - PAYROLL", seats: 12, color: "#3D7A72" },
    { id: "12-xrp", floor: "12", name: "Zone 7 - XRP ULTIMATE", seats: 8, color: "#2F6FED" },
    { id: "12-bankx", floor: "12", name: "Zone 8 - BANKX", seats: 8, color: "#6B7CFF" },
    { id: "12-cegid-rh", floor: "12", name: "Zone 9 - CEGID RH 2", seats: 12, color: "#5C6BC0" },
    { id: "12-fdrc", floor: "12", name: "Zone 10 - FDRC", seats: 6, color: "#7E8AA8" },
    { id: "12-plateforme", floor: "12", name: "Zone 11 - PLATEFORME", seats: 8, color: "#C4A35A" },
    { id: "12-compliance", floor: "12", name: "Zone 12 - COMPLIANCE", seats: 6, color: "#D4A017" },
    { id: "12-store", floor: "12", name: "Zone 13 - STORE DOMAIN", seats: 10, color: "#3CB371" },
    { id: "12-back", floor: "12", name: "Zone 14 - BACK DOMAIN", seats: 20, color: "#2E8B57" },
    { id: "12-rd-1", floor: "12", name: "DIRECTION R&D 1", seats: 2, color: "#4A90D9" },
    { id: "12-rd-2", floor: "12", name: "DIRECTION R&D 2", seats: 2, color: "#5C6B8A" },
    { id: "12-it", floor: "12", name: "EQUIPE IT", seats: 6, color: "#1F2A44" },
    { id: "13-direction", floor: "13", name: "DIRECTION CS", tint: "Lilas", seats: 8, color: "#C8A2C8" },
    { id: "13-src", floor: "13", name: "Zone 3 - SRC", tint: "Vert pistache", seats: 14, color: "#B5D68A" },
    { id: "13-xrp", floor: "13", name: "Zone 2 - XRP ULTIMATE", tint: "Turquoise clair", seats: 10, color: "#A8D5D5" },
    { id: "13-tax", floor: "13", name: "Zone 4 - TAX-FISCALITE", tint: "Vert", seats: 8, color: "#A8D0D8" },
    { id: "13-quadra", floor: "13", name: "Zone 5 - QUADRA", tint: "Bleu-gris", seats: 8, color: "#9AA0C8" },
    { id: "13-exabanque", floor: "13", name: "Zone 6 - EXABANQUE", tint: "Rose", seats: 12, color: "#E88A8A" },
    { id: "13-payroll", floor: "13", name: "Zone 7 - PAYROLL ULTIMATE", tint: "Rose", seats: 14, color: "#E88A8A" },
    { id: "13-talent", floor: "13", name: "Zone 1 - TALENT SOFT", tint: "Vert clair", seats: 8, color: "#B8E0A0" },
    { id: "13-peoplenet", floor: "13", name: "Zone 8 - PEOPLE NET", tint: "Vert menthe", seats: 18, color: "#A8F0C0" },
    { id: "13-accueil", floor: "13", name: "ACCUEIL", tint: "Lavande", seats: 2, color: "#B8A8F0" },
    { id: "13-dg", floor: "13", name: "BUREAU DG", tint: "Brun rosé", seats: 1, color: "#B88A80" },
    { id: "13-drh", floor: "13", name: "BUREAU DRH", tint: "Orchidée", seats: 1, color: "#C890C8" },
    { id: "13-recrutement", floor: "13", name: "EQUIPE RECRUTEMENT", tint: "Vert menthe", seats: 8, color: "#A8F0B8" },
    { id: "13-rh", floor: "13", name: "EQUIPE RH", tint: "Bleu lavande", seats: 4, color: "#A8A8D8" },
    { id: "13-finances", floor: "13", name: "FINANCES", tint: "Rose pâle", seats: 4, color: "#E8B8B8" },
    { id: "13-support", floor: "13", name: "SUPPORT DG", tint: "Olive", seats: 8, color: "#B8C888" },
    { id: "13-hr", floor: "13", name: "BUREAU HR", tint: "Vert sauge", seats: 6, color: "#C0C8A0" }
  ];

  let floorId = "12";
  let selectedId = "12-quadra";
  let view = "list";
  let plan = { floors: {} };
  let status = "idle";
  let saveError = "";

  function zonesOf(floor) {
    return ZONES.filter((zone) => zone.floor === floor);
  }

  function floorOf(id) {
    return FLOORS.find((floor) => floor.id === id) || FLOORS[0];
  }

  function zoneById(id) {
    return ZONES.find((zone) => zone.id === id) || null;
  }

  function emptyPlan() {
    return { floors: { "12": {}, "13": {} } };
  }

  function normalizePlan(raw) {
    const next = emptyPlan();
    const floors = raw && typeof raw === "object" ? raw.floors || raw : {};
    FLOORS.forEach((floor) => {
      const source = floors[floor.id] && typeof floors[floor.id] === "object" ? floors[floor.id] : {};
      const known = new Set();
      zonesOf(floor.id).forEach((zone) => {
        const ids = Array.isArray(source[zone.id]) ? source[zone.id] : [];
        const seats = [];
        ids.forEach((profileId) => {
          const id = String(profileId || "");
          if (!id || known.has(id) || seats.length >= zone.seats) return;
          if (!(H.appData.orgProfiles || []).some((profile) => profile.id === id)) return;
          known.add(id);
          seats.push(id);
        });
        next.floors[floor.id][zone.id] = seats;
      });
    });
    return next;
  }

  function seatsOf(zone) {
    return (plan.floors[zone.floor] && plan.floors[zone.floor][zone.id]) || [];
  }

  function placedOnFloor(floor) {
    const map = new Map();
    zonesOf(floor).forEach((zone) => {
      seatsOf(zone).forEach((profileId, index) => {
        map.set(profileId, { zone, place: index + 1 });
      });
    });
    return map;
  }

  function profiles() {
    return [...(H.appData.orgProfiles || [])].sort((a, b) =>
      String(a.full_name || "").localeCompare(String(b.full_name || ""), "fr")
    );
  }

  function ensurePlan() {
    if (status === "ready" || status === "pending") return;
    status = "pending";
    H.loadPlateauPlan().then((stored) => {
      plan = normalizePlan(stored);
      status = "ready";
      H.renderApp();
    }).catch(() => {
      plan = emptyPlan();
      status = "ready";
      H.renderApp();
    });
  }

  function plateauPage() {
    if (!H.isNavPageVisible("plateau")) {
      return `<article class="card"><p class="empty-state">L'onglet Plateau n'est pas disponible pour votre profil.</p></article>`;
    }
    ensurePlan();
    if (status !== "ready") {
      return `<div class="boot-message"><span class="loader" aria-hidden="true"></span>Lecture du plan...</div>`;
    }
    if (view === "plan") return planPage(floorOf(floorId));
    const selected = zoneById(selectedId) || ZONES[0];
    floorId = selected.floor;
    const canEdit = H.isAdmin();
    return `
      <article class="card table-card plateau-board">
        ${H.cardHeading("Casablanca — Cegid Atlas")}
        <p class="hierarchy-meta">Boulevard de l'Aéropostale, 20 Casablanca, Maroc</p>
        <div class="plateau-plan-actions">
          ${FLOORS.map((floor) => `<button type="button" class="outline-button" data-plateau-plan="${floor.id}">Plan ${H.escapeHtml(floor.id)}</button>`).join("")}
        </div>
        ${FLOORS.map((floor) => floorSection(floor, selected)).join("")}
        ${selected ? `<section class="plateau-assign">${zonePanel(selected, zonesOf(selected.floor), seatsOf(selected), profiles().filter((profile) => !placedOnFloor(selected.floor).has(profile.id)), canEdit)}</section>` : ""}
      </article>`;
  }

  function planPage(floor) {
    return `
      <article class="card table-card plateau-board">
        <div class="plateau-plan-actions">
          <button type="button" class="outline-button" data-plateau-back>Retour aux zones</button>
        </div>
        ${H.cardHeading(`Plan ${floor.id}`)}
        ${floor.plan
          ? `<div class="plateau-stage"><img src="${H.escapeHtml(floor.plan)}" alt="Plan de l'étage ${H.escapeHtml(floor.id)}"></div>`
          : `<p class="empty-state">Le plan de l'étage ${H.escapeHtml(floor.id)} sera ajouté quand le schéma sera disponible.</p>`}
      </article>`;
  }

  function floorSection(floor, selected) {
    const zones = zonesOf(floor.id);
    return `
      <section class="plateau-floor">
        <div class="plateau-floor-head">
          <h3>${H.escapeHtml(floor.label)}</h3>
          <span>${zones.length} zones</span>
        </div>
        <div class="plateau-grid">
          ${zones.map((zone) => zoneCard(zone, selected)).join("")}
        </div>
      </section>`;
  }

  function zoneCard(zone, selected) {
    const count = seatsOf(zone).length;
    return `
      <button type="button" class="plateau-card${selected && selected.id === zone.id ? " is-selected" : ""}" data-plateau-zone="${zone.id}">
        <span class="plateau-card-title"><span class="plateau-swatch" style="background:${zone.color}"></span>${H.escapeHtml(zone.name)}</span>
        <span class="plateau-card-meta"><span>${count} pers.</span><span>${zone.seats} places</span></span>
      </button>`;
  }

  function zonePanel(zone, zones, assigned, free, canEdit) {
    const people = profiles();
    return `
      <h3><span class="plateau-swatch" style="background:${zone.color}"></span>${H.escapeHtml(zone.name)}</h3>
      <p class="hierarchy-meta">${zone.tint ? `${H.escapeHtml(zone.tint)} · ` : ""}${assigned.length} place${assigned.length > 1 ? "s" : ""} occupée${assigned.length > 1 ? "s" : ""} sur ${zone.seats}</p>
      ${saveError ? `<p class="error-message">${H.escapeHtml(saveError)}</p>` : ""}
      <ul class="plateau-seats">
        ${assigned.length ? assigned.map((profileId, index) => {
          const profile = people.find((item) => item.id === profileId);
          return `
            <li>
              <span><strong>Place ${index + 1}</strong> ${H.escapeHtml(profile?.full_name || "Collaborateur")}</span>
              ${canEdit ? `<button type="button" class="outline-button" data-plateau-remove="${H.escapeHtml(profileId)}">Retirer</button>` : ""}
            </li>`;
        }).join("") : `<li class="empty-cell">Aucune personne dans cette zone.</li>`}
      </ul>
      ${canEdit ? `
        <form id="plateau-assign" class="feature-form">
          <label>Zone
            <select name="zone" required>
              ${zones.map((item) => `<option value="${H.escapeHtml(item.id)}"${item.id === zone.id ? " selected" : ""}>${H.escapeHtml(item.name)}</option>`).join("")}
            </select>
          </label>
          <label>Collaborateur
            <select name="profile" required>
              <option value="">Choisir une personne</option>
              ${free.map((profile) => `<option value="${H.escapeHtml(profile.id)}">${H.escapeHtml(profile.full_name || profile.email || "Collaborateur")}</option>`).join("")}
            </select>
          </label>
          <button type="submit" class="primary" ${assigned.length >= zone.seats || !free.length ? "disabled" : ""}>Affecter</button>
        </form>` : `<p class="hierarchy-meta">L'affectation des places est réservée aux administrateurs.</p>`}
    `;
  }

  function persist(next) {
    saveError = "";
    plan = next;
    H.renderApp();
    H.savePlateauPlan(next).catch((error) => {
      saveError = error?.message || "Enregistrement impossible.";
      H.renderApp();
    });
  }

  function assign(profileId, zoneId) {
    const zone = zoneById(zoneId || selectedId);
    if (!zone || zone.floor !== floorId) return;
    const next = normalizePlan(plan);
    const floor = next.floors[floorId];
    Object.keys(floor).forEach((zoneId) => {
      floor[zoneId] = floor[zoneId].filter((id) => id !== profileId);
    });
    const seats = floor[zone.id] || [];
    if (seats.length >= zone.seats || seats.includes(profileId)) {
      saveError = "Cette zone n'a plus de place libre.";
      H.renderApp();
      return;
    }
    seats.push(profileId);
    floor[zone.id] = seats;
    selectedId = zone.id;
    persist(next);
  }

  function unassign(profileId) {
    const next = normalizePlan(plan);
    const floor = next.floors[floorId] || {};
    Object.keys(floor).forEach((zoneId) => {
      floor[zoneId] = floor[zoneId].filter((id) => id !== profileId);
    });
    persist(next);
  }

  if (!window.__humanaPlateauBound) {
    window.__humanaPlateauBound = true;
    document.addEventListener("click", (event) => {
      const openPlan = event.target.closest?.("[data-plateau-plan]");
      if (openPlan) {
        floorId = openPlan.dataset.plateauPlan;
        view = "plan";
        H.renderApp();
        return;
      }
      if (event.target.closest?.("[data-plateau-back]")) {
        view = "list";
        H.renderApp();
        return;
      }
      const zone = event.target.closest?.("[data-plateau-zone]");
      if (zone) {
        const found = zoneById(zone.dataset.plateauZone);
        if (found) floorId = found.floor;
        selectedId = zone.dataset.plateauZone;
        saveError = "";
        H.renderApp();
        return;
      }
      const remove = event.target.closest?.("[data-plateau-remove]");
      if (remove) unassign(remove.dataset.plateauRemove);
    });
    document.addEventListener("change", (event) => {
      if (event.target?.name !== "zone" || !event.target.closest?.("#plateau-assign")) return;
      selectedId = String(event.target.value || "");
      const found = zoneById(selectedId);
      if (found) floorId = found.floor;
      saveError = "";
      H.renderApp();
    });
    document.addEventListener("submit", (event) => {
      if (event.target?.id !== "plateau-assign") return;
      event.preventDefault();
      const data = new FormData(event.target);
      const profileId = String(data.get("profile") || "");
      const zoneId = String(data.get("zone") || "");
      if (profileId) assign(profileId, zoneId);
    });
  }

  H.pages.plateau = plateauPage;
})(window.Humana);
