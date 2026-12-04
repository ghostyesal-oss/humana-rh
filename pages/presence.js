/* Page "presence" : semaine de présence des administrateurs. */
(function (H) {
  "use strict";

  const WEEKDAYS = ["lun.", "mar.", "mer.", "jeu.", "ven."];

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

  function weekStart() {
    const raw = String(H.appData.presenceWeek || "");
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return mondayOf(parseKey(raw));
    const start = mondayOf(new Date());
    H.appData.presenceWeek = keyOf(start);
    return start;
  }

  function weekDays() {
    const start = weekStart();
    return WEEKDAYS.map((_, index) => {
      const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + index);
      return date;
    });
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
    return row?.presence_mode === "onsite" || row?.presence_mode === "remote" ? row.presence_mode : "";
  }

  function modeLabel(mode) {
    if (mode === "onsite") return "Sur site";
    if (mode === "remote") return "Télétravail";
    return "Non indiqué";
  }

  function shortLabel(mode) {
    if (mode === "onsite") return "Site";
    if (mode === "remote") return "TT";
    return "—";
  }

  function dayTitle(date) {
    return date.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
  }

  function namesOf(people) {
    if (!people.length) return "Aucun";
    const shown = people.slice(0, 4).map((profile) => profile.full_name);
    const extra = people.length - shown.length;
    return extra > 0 ? `${shown.join(" · ")} · +${extra}` : shown.join(" · ");
  }

  function presencePage() {
    const board = H.directorBoard();
    const selfId = H.session?.user?.id || "";
    const days = weekDays();
    const focus = focusKey(days);
    const focusDate = parseKey(focus);
    const startLabel = days[0].toLocaleDateString("fr-FR", { day: "numeric", month: "long" });
    const endLabel = days[4].toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" });

    if (board.missing) {
      return `<article class="card error-card"><p class="error-message">La présence direction n'est pas encore disponible. Redémarrez l'API pour appliquer la mise à jour.</p></article>`;
    }

    const canEdit = H.canWriteModule("presence");
    const roster = board.roster.slice().sort((left, right) => {
      if (left.id === selfId) return -1;
      if (right.id === selfId) return 1;
      return String(left.full_name || "").localeCompare(String(right.full_name || ""), "fr");
    });
    const tableRoster = H.filterTableRows("presence", roster, (profile) => H.profileSearchText(profile));

    const onsite = roster.filter((profile) => modeOf(board.rows, profile.id, focus) === "onsite");
    const remote = roster.filter((profile) => modeOf(board.rows, profile.id, focus) === "remote");
    const open = roster.filter((profile) => !modeOf(board.rows, profile.id, focus));

    const head = days.map((date) => {
      const dateKey = keyOf(date);
      const selected = dateKey === focus ? " is-selected" : "";
      const today = dateKey === keyOf(new Date()) ? " is-today" : "";
      return `<th class="${selected}${today}"><button type="button" class="presence-day" data-presence-focus="${dateKey}"><span>${WEEKDAYS[date.getDay() - 1] || WEEKDAYS[0]}</span><strong>${date.getDate()}</strong></button></th>`;
    }).join("");

    const body = tableRoster.length
      ? tableRoster.map((profile, index) => {
        const mine = profile.id === selfId;
        const meta = [profile.job_title, profile.division_name || profile.department].filter(Boolean).join(" · ");
        const cells = days.map((date) => {
          const dateKey = keyOf(date);
          const mode = modeOf(board.rows, profile.id, dateKey);
          const selected = dateKey === focus ? " is-selected" : "";
          const label = `${profile.full_name || "Administrateur"}, ${dayTitle(date)}, ${modeLabel(mode)}`;
          if (!mine || !canEdit) {
            return `<td class="${selected}"><span class="presence-cell is-${mode || "empty"}" aria-label="${H.escapeHtml(label)}">${shortLabel(mode)}</span></td>`;
          }
          return `<td class="${selected}"><button type="button" class="presence-cell is-${mode || "empty"}" data-presence-cycle="${dateKey}" aria-label="${H.escapeHtml(label)}">${shortLabel(mode)}</button></td>`;
        }).join("");
        return `<tr class="${mine ? "is-self" : ""}"><th><div class="presence-person">${H.avatarForProfile(profile, index)}<span><strong>${H.escapeHtml(profile.full_name || "Administrateur")}</strong><small>${H.escapeHtml(meta || "Administration")}${mine ? " · Vous" : ""}</small></span></div></th>${cells}</tr>`;
      }).join("")
      : `<tr><td colspan="6" class="presence-empty">${H.tableSearchQuery("presence").trim() ? "Aucun résultat pour cette recherche." : "Aucun administrateur actif n'est identifié."}</td></tr>`;

    return `
      <section class="presence-page">
        <div class="presence-toolbar">
          <div class="presence-nav">
            <button type="button" class="outline-button" data-presence-shift="-7">Semaine précédente</button>
            <button type="button" class="outline-button" data-presence-shift="7">Semaine suivante</button>
            <button type="button" class="outline-button" data-presence-today>Aujourd'hui</button>
          </div>
          <p class="presence-range"><strong>${H.escapeHtml(startLabel)} – ${H.escapeHtml(endLabel)}</strong><span>Lundi au vendredi</span></p>
          ${canEdit ? `<div class="presence-actions">
            <button type="button" class="primary" data-presence-week="onsite">Ma semaine sur site</button>
            <button type="button" class="outline-button" data-presence-week="remote">Ma semaine en télétravail</button>
          </div>` : ""}
        </div>
        <div class="presence-kpis" data-guide="presence-kpis">
          <article class="presence-kpi is-site"><span>Sur site</span><strong>${onsite.length}</strong><p>${H.escapeHtml(namesOf(onsite))}</p><small>${H.escapeHtml(dayTitle(focusDate))}</small></article>
          <article class="presence-kpi is-remote"><span>Télétravail</span><strong>${remote.length}</strong><p>${H.escapeHtml(namesOf(remote))}</p><small>${H.escapeHtml(dayTitle(focusDate))}</small></article>
          <article class="presence-kpi is-open"><span>Non indiqué</span><strong>${open.length}</strong><p>${H.escapeHtml(namesOf(open))}</p><small>${H.escapeHtml(dayTitle(focusDate))}</small></article>
        </div>
        <div class="presence-board" data-guide="presence-board">
          ${H.tableSearchBar("presence", "Nom, matricule, équipe…")}
          <table>
            <thead><tr><th>Administrateur</th>${head}</tr></thead>
            <tbody>${body}</tbody>
          </table>
        </div>
        ${canEdit ? `<form class="presence-range-form" id="presence-range-form">
          <div>
            <strong>Autre période</strong>
            <p>Les samedis et dimanches ne sont pas inscrits.</p>
          </div>
          <label>Du<input type="date" name="start" value="${keyOf(days[0])}" required></label>
          <label>Au<input type="date" name="end" value="${keyOf(days[4])}" required></label>
          <button type="submit" class="primary" name="mode" value="onsite">Sur site</button>
          <button type="submit" class="outline-button" name="mode" value="remote">Télétravail</button>
        </form>
        <p class="presence-hint">Cliquez un jour de votre ligne : Site, puis Télétravail, puis vide. Les autres lignes sont en lecture seule.</p>` : `<p class="presence-hint">Lecture seule. L'écriture se donne dans Administration, module Présence direction.</p>`}
      </section>`;
  }

  function weekdayKeys(startKey, endKey) {
    const start = parseKey(startKey);
    const end = parseKey(endKey);
    if (end < start) return [];
    const dates = [];
    const cursor = new Date(start.getFullYear(), start.getMonth(), start.getDate());
    while (cursor <= end && dates.length < 62) {
      const day = cursor.getDay();
      if (day !== 0 && day !== 6) dates.push(keyOf(cursor));
      cursor.setDate(cursor.getDate() + 1);
    }
    return dates;
  }

  async function applyMode(dates, mode) {
    if (!dates.length) {
      alert("Aucun jour ouvré dans cette période.");
      return;
    }
    try {
      await H.setDirectorPresence({ dates, mode });
    } catch (error) {
      alert(error?.message || "Enregistrement impossible.");
    }
  }

  if (!document.documentElement.dataset.presenceBound) {
    document.documentElement.dataset.presenceBound = "1";
    document.addEventListener("click", (event) => {
      if (document.body?.dataset?.page !== "presence") return;
      const shift = event.target.closest("[data-presence-shift]");
      if (shift) {
        const start = weekStart();
        start.setDate(start.getDate() + Number(shift.dataset.presenceShift || 0));
        H.appData.presenceWeek = keyOf(start);
        H.appData.presenceFocus = "";
        H.renderApp();
        return;
      }
      if (event.target.closest("[data-presence-today]")) {
        const start = mondayOf(new Date());
        H.appData.presenceWeek = keyOf(start);
        H.appData.presenceFocus = keyOf(new Date());
        H.renderApp();
        return;
      }
      const focus = event.target.closest("[data-presence-focus]");
      if (focus) {
        H.appData.presenceFocus = focus.dataset.presenceFocus;
        H.renderApp();
        return;
      }
      const week = event.target.closest("[data-presence-week]");
      if (week) {
        applyMode(weekDays().map(keyOf), week.dataset.presenceWeek);
        return;
      }
      const cell = event.target.closest("[data-presence-cycle]");
      if (!cell) return;
      const current = modeOf(H.directorBoard().rows, H.session?.user?.id, cell.dataset.presenceCycle);
      const next = current === "onsite" ? "remote" : current === "remote" ? "" : "onsite";
      applyMode([cell.dataset.presenceCycle], next);
    });
    document.addEventListener("submit", (event) => {
      const form = event.target.closest("#presence-range-form");
      if (!form || document.body?.dataset?.page !== "presence") return;
      event.preventDefault();
      const data = new FormData(form);
      const submitter = event.submitter;
      const mode = submitter?.value || data.get("mode");
      applyMode(weekdayKeys(data.get("start"), data.get("end")), mode === "remote" ? "remote" : "onsite");
    });
  }

  (H.pages = H.pages || {})["presence"] = presencePage;
})(window.Humana);
