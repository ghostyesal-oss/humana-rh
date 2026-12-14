/* Présence direction : aujourd'hui, demain, semaine, mois. */
(function (H) {
  "use strict";

  const STATUSES = [
    { id: "onsite", label: "Sur site", short: "Site", icon: "building" },
    { id: "remote", label: "Télétravail", short: "TT", icon: "home" },
    { id: "leave", label: "Congé", short: "Congé", icon: "sun" },
    { id: "absent", label: "Absent", short: "Absent", icon: "ban" },
    { id: "travel", label: "Déplacement", short: "Dépl.", icon: "case" }
  ];
  const STATUS_IDS = new Set(STATUSES.map((item) => item.id));
  const WEEKDAYS = ["lun.", "mar.", "mer.", "jeu.", "ven."];
  const WEEKDAY_NAMES = ["lundi", "mardi", "mercredi", "jeudi", "vendredi"];

  function icon(name) {
    const paths = {
      building: '<path d="M3 21V5h7V3h4v2h7v16H3zm2-2h3v-3H5v3zm0-5h3v-3H5v3zm0-5h3V6H5v3zm5 10h4v-3h-4v3zm0-5h4v-3h-4v3zm0-5h4V6h-4v3zm5 10h3v-3h-3v3zm0-5h3v-3h-3v3zm0-5h3V6h-3v3z"/>',
      home: '<path d="M12 3.2 3 11h2v9h5.2v-5.2h3.6V20H19v-9h2L12 3.2z"/>',
      sun: '<circle cx="12" cy="12" r="3.2"/><path d="M11 2h2v3h-2zm0 17h2v3h-2zM2 11h3v2H2zm17 0h3v2h-3zM4.2 5.6l1.4-1.4 2.1 2.1-1.4 1.4zm12.1 12.1 1.4-1.4 2.1 2.1-1.4 1.4zM18.4 4.2l1.4 1.4-2.1 2.1-1.4-1.4zM6.3 16.3l1.4 1.4-2.1 2.1-1.4-1.4z"/>',
      ban: '<path d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm0 2c1.5 0 2.9.5 4 1.3L6.3 16A7 7 0 0 1 12 5zm0 14a7 7 0 0 1-4-1.3L17.7 8A7 7 0 0 1 12 19z"/>',
      case: '<path d="M9 7V5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5V7h4v13H5V7h4zm2 0h2V6h-2v1z"/>',
      check: '<path d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/>'
    };
    return `<svg class="presence-icon" viewBox="0 0 24 24" aria-hidden="true">${paths[name] || ""}</svg>`;
  }

  function statusOf(mode) {
    return STATUSES.find((item) => item.id === mode) || null;
  }

  function keyOf(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  function parseKey(value) {
    const [year, month, day] = String(value || "").split("-").map(Number);
    return new Date(year, (month || 1) - 1, day || 1);
  }

  function mondayOf(date) {
    const copy = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const day = copy.getDay();
    copy.setDate(copy.getDate() + (day === 0 ? -6 : 1 - day));
    return copy;
  }

  function isWeekend(date) {
    const day = date.getDay();
    return day === 0 || day === 6;
  }

  function isHoliday(dateKey) {
    return typeof H.isSharedOfficeHoliday === "function" && H.isSharedOfficeHoliday(dateKey);
  }

  function nextWeekday(date, step) {
    const cursor = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const direction = step < 0 ? -1 : 1;
    let left = Math.abs(step) || 1;
    while (left > 0) {
      cursor.setDate(cursor.getDate() + direction);
      if (!isWeekend(cursor)) left -= 1;
    }
    return cursor;
  }

  function viewId() {
    const view = H.appData.presenceView;
    return view === "tomorrow" || view === "week" || view === "month" ? view : "today";
  }

  function anchorDate() {
    const raw = String(H.appData.presenceAnchor || "");
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return parseKey(raw);
    const today = new Date();
    H.appData.presenceAnchor = keyOf(today);
    return today;
  }

  function weekDays(anchor) {
    const start = mondayOf(anchor);
    return WEEKDAYS.map((_, index) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + index));
  }

  function monthDays(anchor) {
    const start = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
    const end = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0);
    const days = [];
    const cursor = new Date(start);
    while (cursor <= end) {
      if (!isWeekend(cursor)) days.push(new Date(cursor));
      cursor.setDate(cursor.getDate() + 1);
    }
    return days;
  }

  function visibleDays() {
    const anchor = anchorDate();
    const view = viewId();
    if (view === "week") return weekDays(anchor);
    if (view === "month") return monthDays(anchor);
    const day = isWeekend(anchor) ? nextWeekday(anchor, 1) : anchor;
    return [day];
  }

  function focusKey(days) {
    const today = keyOf(new Date());
    const raw = String(H.appData.presenceFocus || "");
    if (days.some((date) => keyOf(date) === raw)) return raw;
    if (days.some((date) => keyOf(date) === today)) return today;
    return keyOf(days[0]);
  }

  function modeOf(rows, userId, dateKey) {
    const row = (rows || []).find((item) => item.user_id === userId && String(item.work_date || "").slice(0, 10) === dateKey);
    const mode = row?.presence_mode || "";
    return STATUS_IDS.has(mode) ? mode : "";
  }

  function destinationOf(rows, userId, dateKey) {
    const row = (rows || []).find((item) => item.user_id === userId && String(item.work_date || "").slice(0, 10) === dateKey);
    return String(row?.destination || "").trim();
  }

  function teamOf(profile) {
    return profile.division_name || profile.department || "Direction";
  }

  function dayTitle(date) {
    return date.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
  }

  function rangeLabel(days) {
    if (!days.length) return "";
    if (days.length === 1) return dayTitle(days[0]);
    const start = days[0].toLocaleDateString("fr-FR", { day: "numeric", month: "long" });
    const end = days[days.length - 1].toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" });
    return `${start} – ${end}`;
  }

  function periodLabel(days) {
    if (viewId() === "month" && days.length > 1) {
      const label = days[0].toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
      return label.charAt(0).toUpperCase() + label.slice(1);
    }
    return rangeLabel(days);
  }

  function isLate(userId, rows) {
    return deadlineCopy().late && !declaredOn(rows, userId, nextWeekDates());
  }

  function namesOf(people) {
    if (!people.length) return "Personne";
    const shown = people.slice(0, 3).map((profile) => profile.full_name);
    const extra = people.length - shown.length;
    return extra > 0 ? `${shown.join(", ")} +${extra}` : shown.join(", ");
  }

  function nextWeekDates() {
    const start = mondayOf(new Date());
    start.setDate(start.getDate() + 7);
    return weekDays(start);
  }

  function requiredKeys(dates) {
    return dates.map(keyOf).filter((dateKey) => !isHoliday(dateKey));
  }

  function declaredOn(rows, userId, dates) {
    const keys = requiredKeys(dates);
    return keys.length > 0 && keys.every((dateKey) => modeOf(rows, userId, dateKey));
  }

  function declaredStamp(rows, userId, dates) {
    const keys = new Set(requiredKeys(dates));
    const stamps = (rows || [])
      .filter((row) => row.user_id === userId && keys.has(String(row.work_date || "").slice(0, 10)) && row.updated_at)
      .map((row) => String(row.updated_at));
    return stamps.sort().pop() || "";
  }

  function fridayNoon() {
    const friday = mondayOf(new Date());
    friday.setDate(friday.getDate() + 4);
    friday.setHours(12, 0, 0, 0);
    return friday;
  }

  function deadlineCopy() {
    const left = fridayNoon().getTime() - Date.now();
    if (left <= 0) return { late: true, text: "Échéance dépassée · vendredi 12 h" };
    const hours = Math.max(1, Math.round(left / 3600000));
    if (hours >= 24) return { late: false, text: `Échéance vendredi 12 h · dans ${Math.round(hours / 24)} j` };
    return { late: false, text: `Échéance vendredi 12 h · dans ${hours} h` };
  }

  function habitOf(rows, userId) {
    const buckets = [[], [], [], [], []];
    (rows || []).forEach((row) => {
      if (row.user_id !== userId || !STATUS_IDS.has(row.presence_mode)) return;
      const date = parseKey(row.work_date);
      const day = date.getDay();
      if (day >= 1 && day <= 5) buckets[day - 1].push(row.presence_mode);
    });
    const parts = [];
    buckets.forEach((modes, index) => {
      if (modes.length < 2) return;
      const winner = STATUSES.map((item) => item.id).find((id) => modes.filter((mode) => mode === id).length >= 2 && modes.filter((mode) => mode === id).length === Math.max(...STATUSES.map((item) => modes.filter((mode) => mode === item.id).length)));
      if (!winner) return;
      parts.push({ day: index, mode: winner });
    });
    if (!parts.length) return null;
    const groups = new Map();
    parts.forEach((part) => {
      const list = groups.get(part.mode) || [];
      list.push(WEEKDAY_NAMES[part.day]);
      groups.set(part.mode, list);
    });
    const text = [...groups.entries()].map(([mode, days]) => {
      const label = statusOf(mode)?.label.toLowerCase() || mode;
      return `${days.join(" et ")} en ${label}`;
    }).join(", ");
    return { text, parts };
  }

  function cellMarkup({ profile, date, rows, mine, canEdit, compact }) {
    const dateKey = keyOf(date);
    const holiday = isHoliday(dateKey);
    const mode = holiday ? "" : modeOf(rows, profile.id, dateKey);
    const status = statusOf(mode);
    const destination = mode === "travel" ? destinationOf(rows, profile.id, dateKey) : "";
    const selected = dateKey === focusKey(visibleDays()) ? " is-selected" : "";
    const today = dateKey === keyOf(new Date()) ? " is-today" : "";
    const spoken = holiday
      ? `${profile.full_name}, ${dayTitle(date)}, jour férié`
      : `${profile.full_name}, ${dayTitle(date)}, ${status ? status.label : "non renseigné"}${destination ? `, ${destination}` : ""}`;
    const body = holiday
      ? `<span class="presence-cell-label">Férié</span>`
      : status
        ? `${icon(status.icon)}<span class="presence-cell-label">${H.escapeHtml(compact ? status.short : status.label)}</span>`
        : `<span class="presence-cell-label">—</span>`;
    const cls = `presence-cell is-${holiday ? "holiday" : (mode || "empty")}${compact ? " is-compact" : ""}`;
    if (holiday || !mine || !canEdit) {
      return `<td class="${selected}${today}"><span class="${cls}" title="${H.escapeHtml(spoken)}" aria-label="${H.escapeHtml(spoken)}">${body}</span></td>`;
    }
    const open = H.appData.presenceMenu === `${profile.id}|${dateKey}`;
    return `<td class="${selected}${today}"><button type="button" class="${cls}" data-presence-open="${H.escapeHtml(dateKey)}" title="${H.escapeHtml(spoken)}" aria-haspopup="dialog" aria-expanded="${open ? "true" : "false"}" aria-label="${H.escapeHtml(spoken)}">${body}</button></td>`;
  }

  function menuMarkup(dateKey) {
    const travel = H.appData.presenceMenuMode === "travel";
    const buttons = STATUSES.map((item) => `
      <button type="button" class="presence-choice is-${item.id}" data-presence-apply="${item.id}" data-presence-date="${dateKey}">
        ${icon(item.icon)}<span>${item.label}</span>
      </button>`).join("");
    return `<div class="presence-overlay">
      <div class="presence-dialog presence-menu" role="dialog" aria-modal="true" aria-label="Choisir un statut">
        <h3>${H.escapeHtml(dayTitle(parseKey(dateKey)))}</h3>
        ${buttons}
        ${travel ? `<label class="presence-destination">Destination<input type="text" data-presence-destination maxlength="80" placeholder="Facultatif"></label>
          <button type="button" class="primary" data-presence-travel="${dateKey}">Enregistrer</button>` : ""}
        <button type="button" class="presence-choice is-clear" data-presence-apply="" data-presence-date="${dateKey}">Effacer</button>
        <button type="button" class="outline-button" data-presence-menu-cancel>Annuler</button>
      </div>
    </div>`;
  }

  function personCell(profile, index, mine) {
    const meta = [profile.job_title, teamOf(profile)].filter(Boolean).join(" · ");
    const tip = profile.matricule ? `Matricule ${profile.matricule}` : (profile.email || "");
    const late = isLate(profile.id, H.directorBoard().rows || []);
    return `<th title="${H.escapeHtml(tip)}"><div class="presence-person">${H.avatarForProfile(profile, index)}<span><strong>${H.escapeHtml(profile.full_name || "Directeur")}</strong><small>${H.escapeHtml(meta || "Direction")}${mine ? " · Vous" : ""}</small>${late ? `<span class="presence-late">En retard</span>` : ""}</span></div></th>`;
  }

  function presencePage() {
    const board = H.directorBoard();
    const selfId = H.session?.user?.id || "";
    const canEdit = H.canWriteModule("presence");
    if (board.missing) {
      return `<article class="card error-card"><p class="error-message">La présence direction n'est pas encore disponible. Redémarrez l'API pour appliquer la mise à jour.</p></article>`;
    }

    const view = viewId();
    const days = visibleDays();
    const focus = focusKey(days);
    const focusDate = parseKey(focus);
    const compact = view === "month";
    const rows = board.rows || [];
    const roster = board.roster.slice().sort((left, right) => {
      if (left.id === selfId) return -1;
      if (right.id === selfId) return 1;
      return String(left.full_name || "").localeCompare(String(right.full_name || ""), "fr");
    });
    const teams = [...new Set(roster.map(teamOf))].sort((left, right) => left.localeCompare(right, "fr"));
    const teamFilter = teams.includes(H.appData.presenceTeam) ? H.appData.presenceTeam : "";
    const statusFilter = H.appData.presenceStatus === "empty" || STATUS_IDS.has(H.appData.presenceStatus) ? H.appData.presenceStatus : "";
    let filtered = H.filterTableRows("presence", roster, (profile) => H.profileSearchText(profile));
    if (teamFilter) filtered = filtered.filter((profile) => teamOf(profile) === teamFilter);
    if (statusFilter) {
      filtered = filtered.filter((profile) => {
        const mode = modeOf(rows, profile.id, focus);
        return statusFilter === "empty" ? !mode && !isHoliday(focus) : mode === statusFilter;
      });
    }

    const buckets = {
      onsite: roster.filter((profile) => modeOf(rows, profile.id, focus) === "onsite"),
      remote: roster.filter((profile) => modeOf(rows, profile.id, focus) === "remote"),
      leave: roster.filter((profile) => modeOf(rows, profile.id, focus) === "leave"),
      absent: roster.filter((profile) => modeOf(rows, profile.id, focus) === "absent"),
      travel: roster.filter((profile) => modeOf(rows, profile.id, focus) === "travel"),
      empty: roster.filter((profile) => !isHoliday(focus) && !modeOf(rows, profile.id, focus))
    };
    const counters = [
      ...STATUSES.map((item) => ({ ...item, people: buckets[item.id] })),
      { id: "empty", label: "Non indiqué", short: "—", people: buckets.empty }
    ];

    const upcoming = nextWeekDates();
    const deadline = deadlineCopy();
    const selfDeclared = declaredOn(rows, selfId, upcoming);
    const selfStamp = declaredStamp(rows, selfId, upcoming);
    const latePeople = roster.filter((profile) => !declaredOn(rows, profile.id, upcoming));
    const declaredCount = roster.length - latePeople.length;
    const showReminder = canEdit && !selfDeclared;
    const habit = habitOf(rows, selfId);
    const log = (H.appData.directorPresenceLog || []).filter((entry) => entry.user_id === selfId).slice(0, 8);

    const views = [
      ["today", "Aujourd'hui"],
      ["tomorrow", "Demain"],
      ["week", "Semaine"],
      ["month", "Mois"]
    ];
    const kpis = counters.map((item) => `
      <button type="button" class="presence-kpi is-${item.id}${statusFilter === item.id ? " is-on" : ""}" data-presence-filter="${item.id}">
        <span>${item.icon ? icon(item.icon) : ""}${H.escapeHtml(item.label)}</span>
        <strong>${item.people.length}</strong>
        <p>${H.escapeHtml(namesOf(item.people))}</p>
        <small>${H.escapeHtml(dayTitle(focusDate))}</small>
      </button>`).join("");

    const table = view === "today" || view === "tomorrow"
      ? dayList(filtered, rows, focus, selfId)
      : weekTable(filtered, rows, days, selfId, canEdit, compact);

    const suivi = `
      <article class="presence-suivi">
        <header>
          <h3>Suivi des déclarations</h3>
          <p>Semaine du ${H.escapeHtml(rangeLabel(upcoming))}. ${declaredCount} sur ${roster.length} ont déclaré.</p>
        </header>
        ${latePeople.length
          ? `<ul>${latePeople.map((profile) => `<li>${H.escapeHtml(profile.full_name || "Directeur")}${deadline.late ? `<span class="presence-late">En retard</span>` : ""}</li>`).join("")}</ul>`
          : `<p>Tout le monde a déclaré la semaine suivante.</p>`}
      </article>`;

    const banner = showReminder
      ? `<p class="presence-banner${deadline.late ? " is-late" : ""}" role="status">${deadline.late ? "Votre semaine suivante n'est pas déclarée. " : ""}${H.escapeHtml(deadline.text)}. Déclarez du lundi au vendredi.</p>`
      : "";

    return `
      <section class="presence-page">
        <header class="presence-head">
          <div>
            <h2>Présence direction</h2>
            <p>Qui est présent, et sous quel statut.</p>
          </div>
          ${canEdit ? `<button type="button" class="${selfDeclared ? "presence-declared" : "primary"}" data-presence-declare>${selfDeclared ? `${icon("check")} Planning déclaré le ${H.escapeHtml(formatStamp(selfStamp))}` : "Ma présence"}</button>` : ""}
        </header>
        <div class="presence-toolbar">
          <div class="presence-views" role="tablist">
            ${views.map(([id, label]) => `<button type="button" class="presence-view${view === id ? " is-active" : ""}" data-presence-view="${id}">${label}</button>`).join("")}
          </div>
          <div class="presence-nav">
            <button type="button" class="outline-button" data-presence-shift="-1" aria-label="Période précédente">Précédent</button>
            <p class="presence-range"><strong>${H.escapeHtml(periodLabel(days))}</strong><span>Jours ouvrés</span></p>
            <button type="button" class="outline-button" data-presence-shift="1" aria-label="Période suivante">Suivant</button>
          </div>
        </div>
        ${banner}
        <div class="presence-kpis" data-guide="presence-kpis">${kpis}</div>
        <div class="presence-filters">
          ${H.tableSearchBar("presence", "Nom, prénom, matricule")}
          <label>Équipe
            <select data-presence-team>
              <option value="">Toutes</option>
              ${teams.map((team) => `<option value="${H.escapeHtml(team)}"${team === teamFilter ? " selected" : ""}>${H.escapeHtml(team)}</option>`).join("")}
            </select>
          </label>
          ${view === "today" || view === "tomorrow" ? `<div class="presence-group">
            <button type="button" class="${H.appData.presenceGroup === "team" ? "" : "is-active"}" data-presence-group="status">Par statut</button>
            <button type="button" class="${H.appData.presenceGroup === "team" ? "is-active" : ""}" data-presence-group="team">Par équipe</button>
          </div>` : ""}
          <button type="button" class="outline-button" data-presence-remind>Relancer</button>
        </div>
        ${H.appData.presenceReminded ? `<p class="presence-hint">${H.escapeHtml(H.appData.presenceReminded)}</p>` : ""}
        <div class="presence-board${compact ? " is-month" : ""}" data-guide="presence-board">
          ${table}
        </div>
        ${suivi}
        ${canEdit ? `<p class="presence-hint">Cliquez une case de votre ligne, puis un statut. Une case vide signifie non renseigné, pas une absence. Les autres lignes sont en lecture seule.</p>` : `<p class="presence-hint">Lecture seule. L'écriture se donne dans Administration, module Présence direction.</p>`}
        ${H.appData.presenceMenu ? menuMarkup(String(H.appData.presenceMenu).split("|")[1] || "") : ""}
        ${H.appData.presenceDeclare ? declareMarkup(habit, log, upcoming) : ""}
      </section>`;
  }

  function formatStamp(value) {
    if (!value) return "aujourd'hui";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "aujourd'hui";
    return date.toLocaleDateString("fr-FR", { day: "numeric", month: "long" });
  }

  function dayList(people, rows, focus, selfId) {
    if (isHoliday(focus)) return `<p class="presence-empty">Jour férié. Rien à déclarer.</p>`;
    if (!people.length) return `<p class="presence-empty">Aucune personne pour ce filtre.</p>`;
    if (H.appData.presenceGroup === "team") {
      const teams = [...new Set(people.map(teamOf))];
      return teams.map((team) => `
        <section class="presence-group-block">
          <h3>${H.escapeHtml(team)}</h3>
          <ul>${people.filter((profile) => teamOf(profile) === team).map((profile) => personLine(profile, rows, focus, selfId)).join("")}</ul>
        </section>`).join("");
    }
    const order = [...STATUSES.map((item) => item.id), "empty"];
    return order.map((id) => {
      const group = id === "empty"
        ? people.filter((profile) => !modeOf(rows, profile.id, focus))
        : people.filter((profile) => modeOf(rows, profile.id, focus) === id);
      if (!group.length) return "";
      const status = statusOf(id);
      return `<section class="presence-group-block">
        <h3>${status ? `${icon(status.icon)} ${status.label}` : "Non indiqué"}</h3>
        <ul>${group.map((profile) => personLine(profile, rows, focus, selfId)).join("")}</ul>
      </section>`;
    }).join("");
  }

  function personLine(profile, rows, focus, selfId) {
    const mode = modeOf(rows, profile.id, focus);
    const status = statusOf(mode);
    const destination = mode === "travel" ? destinationOf(rows, profile.id, focus) : "";
    const mine = profile.id === selfId;
    const late = isLate(profile.id, rows);
    return `<li class="${mine ? "is-self" : ""}">
      <span>${H.escapeHtml(profile.full_name || "Directeur")}${late ? ` <span class="presence-late">En retard</span>` : ""}<small>${H.escapeHtml([profile.job_title, teamOf(profile)].filter(Boolean).join(" · "))}${mine ? " · Vous" : ""}</small></span>
      <span class="presence-cell is-${mode || "empty"}">${status ? `${icon(status.icon)}<span class="presence-cell-label">${status.label}</span>` : "<span class=\"presence-cell-label\">—</span>"}${destination ? `<small>${H.escapeHtml(destination)}</small>` : ""}</span>
    </li>`;
  }

  function weekTable(people, rows, days, selfId, canEdit, compact) {
    const head = days.map((date) => {
      const dateKey = keyOf(date);
      const selected = dateKey === focusKey(days) ? " is-selected" : "";
      const today = dateKey === keyOf(new Date()) ? " is-today" : "";
      const holiday = isHoliday(dateKey);
      return `<th class="${selected}${today}"><button type="button" class="presence-day" data-presence-focus="${dateKey}"><span>${WEEKDAYS[date.getDay() - 1] || WEEKDAYS[0]}</span><strong>${date.getDate()}</strong>${holiday ? "<small>Férié</small>" : ""}</button></th>`;
    }).join("");
    const body = people.length
      ? people.map((profile, index) => {
        const mine = profile.id === selfId;
        const cells = days.map((date) => cellMarkup({ profile, date, rows, mine, canEdit, compact })).join("");
        const badges = days.map((date) => cellMarkup({ profile, date, rows, mine, canEdit, compact: true })).join("");
        return `<tr class="${mine ? "is-self" : ""}">${personCell(profile, index, mine)}${cells}</tr>
          <tr class="presence-mobile-row ${mine ? "is-self" : ""}"><td colspan="${days.length + 1}"><div class="presence-mobile-card">${personCell(profile, index, mine).replace(/^<th/, "<div").replace(/<\/th>$/, "</div>")}<div class="presence-badges"><table><tr>${badges}</tr></table></div></div></td></tr>`;
      }).join("")
      : `<tr><td colspan="${days.length + 1}" class="presence-empty">${H.tableSearchQuery("presence").trim() ? "Aucun résultat pour cette recherche." : "Aucun directeur actif n'est identifié."}</td></tr>`;
    return `<table>
      <thead><tr><th>Directeur</th>${head}</tr></thead>
      <tbody>${body}</tbody>
    </table>`;
  }

  function declareMarkup(habit, log, upcoming) {
    const chips = upcoming.map((date) => {
      const dateKey = keyOf(date);
      if (isHoliday(dateKey)) return `<span class="presence-chip is-off">${WEEKDAYS[date.getDay() - 1]} férié</span>`;
      return `<label class="presence-chip"><input type="checkbox" name="day" value="${dateKey}"> ${WEEKDAYS[date.getDay() - 1]} ${date.getDate()}</label>`;
    }).join("");
    const history = log.length
      ? `<ul class="presence-history">${log.map((entry) => {
        const before = statusOf(entry.previous_mode)?.label || "Non renseigné";
        const after = statusOf(entry.next_mode)?.label || "Non renseigné";
        const day = /^\d{4}-\d{2}-\d{2}$/.test(String(entry.work_date || "").slice(0, 10))
          ? parseKey(entry.work_date).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" })
          : String(entry.work_date || "");
        return `<li>${H.escapeHtml(formatStamp(entry.changed_at))} · ${H.escapeHtml(day)} · ${H.escapeHtml(before)} → ${H.escapeHtml(after)}</li>`;
      }).join("")}</ul>`
      : `<p>Aucun changement enregistré.</p>`;
    return `<div class="presence-overlay" role="dialog" aria-modal="true" aria-labelledby="presence-declare-title">
      <form id="presence-declare-form" class="presence-dialog">
        <h3 id="presence-declare-title">Ma présence</h3>
        <p>Choisissez un statut, puis les jours. Les jours cochés priment sur la plage. Les week-ends ne sont pas pris.</p>
        <div class="presence-status-pick">
          ${STATUSES.map((item, index) => `<label class="presence-choice is-${item.id}"><input type="radio" name="mode" value="${item.id}"${index === 0 ? " required" : ""}> ${icon(item.icon)}<span>${item.label}</span></label>`).join("")}
        </div>
        ${habit ? `<p class="presence-hint">Habituel : ${H.escapeHtml(habit.text)}. <button type="button" class="outline-button" data-presence-habit>Appliquer à la semaine suivante</button></p>` : ""}
        <div class="presence-chips">${chips}</div>
        <div class="presence-range-fields">
          <label>Du<input type="date" name="start" value="${keyOf(upcoming[0])}"></label>
          <label>Au<input type="date" name="end" value="${keyOf(upcoming[4])}"></label>
        </div>
        <label class="presence-destination">Destination<input type="text" name="destination" maxlength="80" placeholder="Facultatif, pour un déplacement"></label>
        <h3>Historique</h3>
        ${history}
        <div class="presence-dialog-actions">
          <button type="button" class="outline-button" data-presence-close>Annuler</button>
          <button type="submit" class="primary">Valider</button>
        </div>
      </form>
    </div>`;
  }

  function weekdayKeys(startKey, endKey) {
    const start = parseKey(startKey);
    const end = parseKey(endKey);
    if (end < start) return [];
    const dates = [];
    const cursor = new Date(start.getFullYear(), start.getMonth(), start.getDate());
    while (cursor <= end && dates.length < 62) {
      const key = keyOf(cursor);
      if (!isWeekend(cursor) && !isHoliday(key)) dates.push(key);
      cursor.setDate(cursor.getDate() + 1);
    }
    return dates;
  }

  async function applyMode(dates, mode, destination) {
    const clean = (dates || []).filter((dateKey) => !isHoliday(dateKey));
    if (!clean.length) {
      alert("Aucun jour ouvré dans cette période.");
      return;
    }
    H.appData.presenceMenu = "";
    H.appData.presenceMenuMode = "";
    try {
      await H.setDirectorPresence({ dates: clean, mode, destination });
    } catch (error) {
      H.renderApp();
      alert(error?.message || "Enregistrement impossible.");
    }
  }

  function shiftAnchor(step) {
    const view = viewId();
    const anchor = anchorDate();
    if (view === "month") {
      const next = new Date(anchor.getFullYear(), anchor.getMonth() + step, 1);
      H.appData.presenceAnchor = keyOf(next);
    } else if (view === "week") {
      anchor.setDate(anchor.getDate() + (7 * step));
      H.appData.presenceAnchor = keyOf(anchor);
    } else {
      H.appData.presenceAnchor = keyOf(nextWeekday(anchor, step));
    }
    H.appData.presenceFocus = "";
    H.renderApp();
  }

  if (!document.documentElement.dataset.presenceBoundV2) {
    document.documentElement.dataset.presenceBoundV2 = "1";
    document.addEventListener("click", (event) => {
      if (document.body?.dataset?.page !== "presence") return;
      const view = event.target.closest("[data-presence-view]");
      if (view) {
        H.appData.presenceView = view.dataset.presenceView;
        if (view.dataset.presenceView === "today") H.appData.presenceAnchor = keyOf(new Date());
        if (view.dataset.presenceView === "tomorrow") H.appData.presenceAnchor = keyOf(nextWeekday(new Date(), 1));
        H.appData.presenceFocus = "";
        H.renderApp();
        return;
      }
      const shift = event.target.closest("[data-presence-shift]");
      if (shift) {
        shiftAnchor(Number(shift.dataset.presenceShift || 0));
        return;
      }
      const focus = event.target.closest("[data-presence-focus]");
      if (focus) {
        H.appData.presenceFocus = focus.dataset.presenceFocus;
        H.renderApp();
        return;
      }
      const filter = event.target.closest("[data-presence-filter]");
      if (filter) {
        H.appData.presenceStatus = H.appData.presenceStatus === filter.dataset.presenceFilter ? "" : filter.dataset.presenceFilter;
        H.renderApp();
        return;
      }
      const group = event.target.closest("[data-presence-group]");
      if (group) {
        H.appData.presenceGroup = group.dataset.presenceGroup === "team" ? "team" : "status";
        H.renderApp();
        return;
      }
      if (event.target.closest("[data-presence-remind]")) {
        const missing = (H.directorBoard().roster || []).filter((profile) => {
          const focusDay = focusKey(visibleDays());
          return !isHoliday(focusDay) && !modeOf(H.directorBoard().rows, profile.id, focusDay);
        });
        H.appData.presenceStatus = "empty";
        H.appData.presenceReminded = missing.length
          ? `${missing.length} personne${missing.length > 1 ? "s" : ""} sans déclaration. Le rappel s'affiche sur leur écran le jeudi et le vendredi.`
          : "Tout le monde a indiqué son statut pour ce jour.";
        H.renderApp();
        return;
      }
      if (event.target.closest("[data-presence-declare]")) {
        H.appData.presenceDeclare = true;
        H.appData.presenceMenu = "";
        H.appData.presenceMenuMode = "";
        H.renderApp();
        return;
      }
      if (event.target.closest("[data-presence-menu-cancel]")) {
        H.appData.presenceMenu = "";
        H.appData.presenceMenuMode = "";
        H.renderApp();
        return;
      }
      if (event.target.closest("[data-presence-close]")) {
        H.appData.presenceDeclare = false;
        H.renderApp();
        return;
      }
      const opener = event.target.closest("[data-presence-open]");
      if (opener) {
        const selfId = H.session?.user?.id || "";
        const key = `${selfId}|${opener.dataset.presenceOpen}`;
        H.appData.presenceMenu = H.appData.presenceMenu === key ? "" : key;
        H.appData.presenceMenuMode = "";
        H.renderApp();
        return;
      }
      const apply = event.target.closest("[data-presence-apply]");
      if (apply) {
        if (apply.dataset.presenceApply === "travel") {
          H.appData.presenceMenuMode = "travel";
          H.renderApp();
          document.querySelector("[data-presence-destination]")?.focus();
          return;
        }
        applyMode([apply.dataset.presenceDate], apply.dataset.presenceApply, "");
        return;
      }
      const travel = event.target.closest("[data-presence-travel]");
      if (travel) {
        const destination = document.querySelector("[data-presence-destination]")?.value || "";
        applyMode([travel.dataset.presenceTravel], "travel", destination);
        return;
      }
      const habit = event.target.closest("[data-presence-habit]");
      if (habit) {
        const pattern = habitOf(H.directorBoard().rows, H.session?.user?.id);
        document.querySelectorAll("#presence-declare-form input[name='day']").forEach((input) => {
          const date = parseKey(input.value);
          const match = pattern?.parts.find((part) => part.day === date.getDay() - 1);
          input.checked = Boolean(match);
          if (match) input.dataset.mode = match.mode;
          else delete input.dataset.mode;
        });
        return;
      }
      if (H.appData.presenceMenu && !event.target.closest(".presence-menu") && !event.target.closest("[data-presence-open]")) {
        H.appData.presenceMenu = "";
        H.appData.presenceMenuMode = "";
        H.renderApp();
      }
    });
    document.addEventListener("change", (event) => {
      if (document.body?.dataset?.page !== "presence") return;
      if (event.target.matches("#presence-declare-form input[name='mode']")) {
        document.querySelectorAll("#presence-declare-form input[name='day']").forEach((input) => { delete input.dataset.mode; });
        return;
      }
      const team = event.target.closest("[data-presence-team]");
      if (!team) return;
      H.appData.presenceTeam = team.value;
      H.renderApp();
    });
    document.addEventListener("submit", (event) => {
      const form = event.target.closest("#presence-declare-form");
      if (!form || document.body?.dataset?.page !== "presence") return;
      event.preventDefault();
      const data = new FormData(form);
      const mode = String(data.get("mode") || "");
      const destination = String(data.get("destination") || "");
      const picked = [...form.querySelectorAll("input[name='day']:checked")];
      const groups = new Map();
      if (picked.length) {
        picked.forEach((input) => {
          const dayMode = input.dataset.mode || mode;
          groups.set(dayMode, (groups.get(dayMode) || []).concat(input.value));
        });
      } else {
        groups.set(mode, weekdayKeys(data.get("start"), data.get("end")));
      }
      H.appData.presenceDeclare = false;
      (async () => {
        for (const [dayMode, dates] of groups) {
          await applyMode(dates, dayMode, dayMode === "travel" ? destination : "");
        }
      })();
    });
  }

  (H.pages = H.pages || {})["presence"] = presencePage;
})(window.Humana);
