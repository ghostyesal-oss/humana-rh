/* Page IBI : RIB marocain, IBAN calculé dans Daylyx.
 * Frontière window.Humana (app.js). Aucun appel vers un site de calcul.
 */
(function (H) {
  "use strict";

  let records = Object.create(null);
  const filters = { query: "", status: "all" };
  let editingId = "";
  let tableView = "ibi";
  let seeded = false;
  let stepUp = { status: "unknown", at: 0 };
  let storeStatus = { status: "idle", error: "" };
  let detail = { id: "", status: "idle", error: "" };
  let payExtra = null;
  let importNotice = "";

  function stepUpGate() {
    const refused = new URLSearchParams(window.location.search).get("stepup") === "required";
    return `
      <article class="card form-card">
        ${H.cardHeading("Confirmation Microsoft")}
        ${refused ? `<p class="error-message">L'approbation Authenticator n'a pas été confirmée.</p><div class="team-punches-actions"><a class="primary" href="${H.ibiStepUpHref()}">Réessayer</a></div>` : ""}
      </article>`;
  }

  function digits(value, size) {
    return String(value || "").replace(/\D/g, "").slice(0, size);
  }

  function expectedRibKey(first22) {
    const mod = BigInt(first22) % 97n;
    return String(97n - mod).padStart(2, "0");
  }

  function ibanFromRib(rib24) {
    const converted = `${rib24}221000`;
    const check = 98n - (BigInt(converted) % 97n);
    return `MA${String(check).padStart(2, "0")}${rib24}`;
  }

  function recordOf(profileId) {
    return records[profileId] || null;
  }

  function ribDigits(record) {
    if (!record) return "";
    return `${record.bank}${record.city}${record.account}${record.key}`;
  }

  function analyze(record) {
    if (record && record.last4 && !record.bank) {
      return { status: "ready", label: "IBAN calculé", rib: record.last4, iban: record.last4 };
    }
    if (!record || !record.bank) {
      return { status: "missing", label: "À renseigner", rib: "", iban: "" };
    }
    const first = `${record.bank}${record.city}${record.account}`;
    const rib = `${first}${record.key}`;
    if (first.length !== 22 || record.key.length !== 2) {
      return { status: "invalid", label: "RIB incomplet", rib, iban: "" };
    }
    if (record.key !== expectedRibKey(first)) {
      return { status: "invalid", label: "Clé invalide", rib, iban: "" };
    }
    return { status: "ready", label: "IBAN calculé", rib, iban: ibanFromRib(rib) };
  }

  function maskAccount(value) {
    const raw = String(value || "");
    if (raw.length < 4) return "—";
    return `•••• ${raw.slice(-4)}`;
  }

  const PAY_COLUMNS = [
    ["matriculeRh", "Matricule RH"],
    ["cegidId", "Cegid ID"],
    ["statut", "STATUT"],
    ["civilite", "CIVILITE"],
    ["nom", "Nom"],
    ["prenom", "PRENOM"],
    ["nomPrenom", "NOM & PRENOM"],
    ["dateNaissance", "DATE NAISSANCE"],
    ["sexe", "SEXE"],
    ["age", "AGE"],
    ["lieuNaissance", "LIEU NAISSANCE"],
    ["nationalite", "NATIONALITE"],
    ["situationFamille", "SITUATION FAMILLE"],
    ["immatriculation", "N°D'IMMATRICULATION / N°PASSEPORT / CARTE DE SÉJOUR"],
    ["dateExpiration", "DATE D'EXPIRATION"],
    ["cin", "N°CIN"],
    ["dateExpirationCin", "DATE D'EXPIRATION C.I.N"],
    ["adresse", "ADRESSE"],
    ["ville", "VILLE"],
    ["pays", "PAYS"],
    ["telephone", "TELEPHONE"],
    ["numPro", "Num PRO"],
    ["email", "Email"],
    ["typeContrat", "TYPE CONTRAT"],
    ["dateRecrutement", "DATE DE RECRUTEMENT"],
    ["dateDepart", "DATE DEPART"],
    ["natureDepart", "NATURE DE DEPART"],
    ["motifDepart", "MOTIF DE DEPART"],
    ["dateAnciennete", "DATE ANCIENNETE"],
    ["categorieProf", "CATEGORIE PROF"],
    ["nominationCegid", "NOMINATION CEGID"],
    ["jobCode", "Job Code"],
    ["jobTitle", "JOB TITLE NV"],
    ["activite", "Activité"],
    ["direction", "DIRECTION"],
    ["matriculeManager", "Matricule Manager"],
    ["manager", "Manager"],
    ["salaireBrut", "Salaire Brut"],
    ["modePaiement", "MODE PAIEMENT"],
    ["banque", "BANQUE"],
    ["agence", "AGENCE"],
    ["noCompte", "NO COMPTE"],
    ["cnss", "N°CNSS"],
    ["matriculeMutuelle", "Matricule Mutuelle"],
    ["codeSwift", "CODE SWIFT"],
    ["bu", "BU"],
    ["subBu", "SUB BU"],
    ["job", "JOB"],
    ["profile", "PROFILE"],
    ["situationConjoint", "SITUATION CONJOINT (E) TRAVAIL"],
    ["nombreEnfants", "NOMBRE ENFANTS"],
    ["nombreDeductions", "NOMBRE DEDUCTIONS"],
    ["certifResidence", "Certif de Résidence"],
    ["respectPreavis", "RESPECT PREAVIS"],
    ["salaireBase", "SALAIRE DE BASE"],
    ["primeTransport", "PRIME TRANSPORT"],
    ["primePanier", "PRIME PANIER"],
    ["salaireNet", "SALAIRE NET"],
    ["statutCfc", "STATUT CFC"],
    ["primeProdCibleNet", "Prime Prod cible NET"],
    ["primeProdCibleBrut", "Prime Prod cible BRUT"],
    ["primeProjetBrut", "Prime Projet BRUT"],
    ["primeOtbBrut", "Prime OTB BRUT"],
    ["primeLangue", "Prime langue"],
    ["primeLangueBrut", "Prime langue BRUT"],
    ["retraitePp", "N°Retraite PP"],
    ["retraitePs", "N°Retraite PS"]
  ];

  const EDITABLE_PAY_KEYS = new Set([
    "situationConjoint",
    "nombreEnfants",
    "nombreDeductions",
    "certifResidence",
    "respectPreavis",
    "salaireBase",
    "primeTransport",
    "primePanier",
    "salaireNet",
    "statutCfc",
    "primeProdCibleNet",
    "primeProdCibleBrut",
    "primeProjetBrut",
    "primeOtbBrut",
    "primeLangue",
    "primeLangueBrut",
    "retraitePp",
    "retraitePs"
  ]);
  let editingPayId = "";

  function visibleProfiles() {
    return H.appData.orgProfiles || [];
  }

  function tableSwitch() {
    const ibi = tableView === "ibi" ? " is-active" : "";
    const pay = tableView === "pay" ? " is-active" : "";
    return `<div class="team-punches-actions">
      <div class="segmented" role="tablist">
        <button type="button" class="planning-tab${ibi}" data-canva-table="ibi">Informations bancaires</button>
        <button type="button" class="planning-tab${pay}" data-canva-table="pay">Information perso</button>
      </div>
      <button type="button" class="outline-button" id="canva-import">Importer</button>
      <input id="canva-import-file" type="file" accept=".csv,.xls,.xlsx,text/csv" hidden>
      <button type="button" class="outline-button" id="canva-export">Exporter Excel</button>
    </div>
    ${importNotice ? `<p class="hierarchy-meta">${H.escapeHtml(importNotice)}</p>` : ""}`;
  }

  function shown(value) {
    const text = String(value || "").trim();
    return text || "—";
  }

  function civilDate(value) {
    const match = String(value || "").slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return match ? `${match[3]}/${match[2]}/${match[1]}` : "";
  }

  function departureCivilDate(value) {
    const key = String(value || "").slice(0, 10);
    if (!key || key.startsWith("4000-") || key === "01/01/4000") return "";
    return civilDate(value) || (key === "4000-01-01" ? "" : key);
  }

  function ageFromBirth(value) {
    const match = String(value || "").slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return "";
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const today = new Date();
    let age = today.getFullYear() - year;
    const beforeBirthday = today.getMonth() + 1 < month || (today.getMonth() + 1 === month && today.getDate() < day);
    if (beforeBirthday) age -= 1;
    return age >= 0 && age < 120 ? String(age) : "";
  }

  function moneyCell(value) {
    if (value == null || String(value).trim() === "") return "";
    const amount = Number(value);
    if (!Number.isFinite(amount)) return "";
    return amount.toLocaleString("fr-FR", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  }

  function situationLabel(profile) {
    const status = profile.employment_status || "active";
    if (status === "leaving") return "Départ prévu";
    if (status === "departed") return "Démissionnaire";
    return profile.full_name ? "Actif" : "";
  }

  function payRecord(profile) {
    const parts = String(profile.full_name || "").trim().split(/\s+/).filter(Boolean);
    const prenom = parts.length > 1 ? parts.slice(0, -1).join(" ") : "";
    const nom = parts.length ? parts[parts.length - 1] : "";
    const manager = visibleProfiles().find((item) => item.id === profile.manager_id);
    const known = {
      bu: profile.division_name,
      subBu: profile.subdivision_name,
      job: profile.job_family,
      profile: profile.job_profile,
      cegidId: profile.hr_id,
      email: profile.email,
      jobTitle: profile.job_title,
      nominationCegid: profile.job_title,
      categorieProf: profile.job_category,
      manager: manager?.full_name,
      matriculeManager: manager?.matricule,
      matriculeRh: profile.matricule,
      nom,
      nomPrenom: profile.full_name,
      prenom,
      statut: situationLabel(profile),
      dateNaissance: civilDate(profile.birth_date),
      age: ageFromBirth(profile.birth_date),
      lieuNaissance: profile.birth_place,
      nationalite: profile.nationality,
      situationFamille: profile.marital_status,
      sexe: profile.gender,
      immatriculation: profile.identification_no,
      dateExpiration: civilDate(profile.identification_expires_at),
      cin: profile.cin_number,
      adresse: profile.address,
      ville: profile.city,
      pays: profile.address_country,
      telephone: profile.phone,
      typeContrat: profile.contract_type,
      dateRecrutement: civilDate(profile.hired_at),
      dateDepart: departureCivilDate(profile.left_at),
      natureDepart: profile.left_reason,
      motifDepart: profile.left_reason,
      dateAnciennete: civilDate(profile.seniority_date),
      salaireBrut: moneyCell(profile.salary),
      salaireBase: moneyCell(profile.fixed_gross_salary),
      cnss: profile.cnss_number,
      matriculeMutuelle: profile.mutuelle_number
    };
    const extra = extraMap()[profile.id] || {};
    PAY_COLUMNS.forEach(([key]) => {
      if (key === "cegidId" || key === "matriculeRh") return;
      const value = String(extra[key] || "").trim();
      if (value && value !== "—") known[key] = value;
    });
    return known;
  }

  function payCells(profile) {
    const known = payRecord(profile);
    return PAY_COLUMNS.map(([key]) => shown(known[key]));
  }

  function payStoreKey() {
    const email = H.appData.profile?.email || H.appData.sessionEmail || "demo";
    return `humana_${email}_canvaPayImport`;
  }

  function extraMap() {
    if (payExtra) return payExtra;
    try {
      const raw = JSON.parse(localStorage.getItem(payStoreKey()) || "{}");
      payExtra = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    } catch (_) {
      payExtra = {};
    }
    return payExtra;
  }

  function saveExtra(next) {
    payExtra = next;
    localStorage.setItem(payStoreKey(), JSON.stringify(next));
  }

  function foldToken(value) {
    return String(value || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "");
  }

  function headerKey(label) {
    const token = foldToken(label);
    if (!token) return "";
    const aliases = {
      divisionname: "bu",
      subdivisionname: "subBu",
      jobfamilyname: "job",
      jobprofilename: "profile",
      primepanier: "primePanier",
      gender: "sexe",
      gendername: "sexe",
      nombresexo: "sexe",
      sexo: "sexe",
      personalid: "cegidId",
      personid: "cegidId",
      hrid: "cegidId",
      externalid: "matriculeRh"
    };
    if (aliases[token]) return aliases[token];
    const found = PAY_COLUMNS.find(([key, title]) => foldToken(title) === token || foldToken(key) === token);
    return found ? found[0] : "";
  }

  function parseSpreadsheetMl(text) {
    const doc = new DOMParser().parseFromString(text, "application/xml");
    if (doc.querySelector("parsererror")) return [];
    return [...doc.getElementsByTagName("*")]
      .filter((node) => (node.localName || node.nodeName) === "Row")
      .map((row) => [...row.getElementsByTagName("*")]
        .filter((node) => (node.localName || node.nodeName) === "Cell")
        .map((cell) => {
          const data = [...cell.getElementsByTagName("*")].find((node) => (node.localName || node.nodeName) === "Data");
          return data ? data.textContent || "" : "";
        }));
  }

  async function readImportGrid(file) {
    const name = String(file.name || "").toLowerCase();
    if (name.endsWith(".xlsx")) return H.parseXlsxGrid(await file.arrayBuffer());
    const text = await file.text();
    if (text.includes("<Workbook") || text.includes("<Table")) {
      const grid = parseSpreadsheetMl(text);
      if (grid.length) return grid;
    }
    if (name.endsWith(".csv") || file.type === "text/csv" || text.includes(";") || text.includes(",")) {
      return H.parseCsvGrid(text);
    }
    throw new Error("Enregistrez le fichier en CSV ou en Excel (.xlsx), avec les titres des colonnes.");
  }

  function matchPayProfile(row) {
    const profiles = visibleProfiles();
    const matricule = foldToken(row.matriculeRh);
    if (matricule) {
      const hits = profiles.filter((profile) => foldToken(profile.matricule) === matricule);
      if (hits.length === 1) return hits[0];
    }
    const cegidId = foldToken(row.cegidId);
    if (cegidId) {
      const byPersonal = profiles.filter((profile) => foldToken(profile.hr_id) === cegidId);
      if (byPersonal.length === 1) return byPersonal[0];
      const byMatricule = profiles.filter((profile) => foldToken(profile.matricule) === cegidId);
      if (byMatricule.length === 1) return byMatricule[0];
    }
    const email = String(row.email || "").trim().toLowerCase();
    if (email) {
      const hits = profiles.filter((profile) => String(profile.email || "").trim().toLowerCase() === email);
      if (hits.length === 1) return hits[0];
    }
    const full = foldToken(row.nomPrenom);
    if (full) {
      const hits = profiles.filter((profile) => foldToken(profile.full_name) === full);
      if (hits.length === 1) return hits[0];
    }
    const nom = foldToken(row.nom);
    const prenom = foldToken(row.prenom);
    if (nom && prenom) {
      const hits = profiles.filter((profile) => {
        const parts = String(profile.full_name || "").trim().split(/\s+/).filter(Boolean);
        const profilePrenom = foldToken(parts.slice(0, -1).join(" "));
        const profileNom = foldToken(parts[parts.length - 1] || "");
        return profileNom === nom && profilePrenom === prenom;
      });
      if (hits.length === 1) return hits[0];
    }
    return null;
  }

  async function importPayFile(file) {
    try {
      const grid = await readImportGrid(file);
      if (!grid.length) throw new Error("Le fichier est vide.");
      const headers = (grid[0] || []).map(headerKey);
      if (!headers.some(Boolean)) {
        throw new Error("Aucune colonne reconnue. La première ligne doit reprendre les titres du tableau.");
      }
      const next = { ...extraMap() };
      let imported = 0;
      const unknown = [];
      grid.slice(1).forEach((cells, index) => {
        const row = {};
        headers.forEach((key, cellIndex) => {
          if (!key) return;
          const value = String(cells[cellIndex] ?? "").trim().replace(/^'(?=[=\-+@])/, "");
          if (value && value !== "—") row[key] = value;
        });
        if (!Object.keys(row).length) return;
        const profile = matchPayProfile(row);
        if (!profile) {
          unknown.push(row.matriculeRh || row.cegidId || row.nomPrenom || row.email || `ligne ${index + 2}`);
          return;
        }
        next[profile.id] = { ...(next[profile.id] || {}), ...row };
        imported += 1;
      });
      if (!imported) {
        throw new Error(unknown.length
          ? `Aucun collaborateur reconnu. Exemples : ${unknown.slice(0, 5).join(", ")}.`
          : "Le fichier ne contient aucune valeur à importer.");
      }
      saveExtra(next);
      tableView = "pay";
      importNotice = unknown.length
        ? `${imported} ligne${imported > 1 ? "s" : ""} importée${imported > 1 ? "s" : ""}. Non reconnues : ${unknown.slice(0, 5).join(", ")}.`
        : `${imported} ligne${imported > 1 ? "s" : ""} importée${imported > 1 ? "s" : ""}.`;
      H.renderApp();
    } catch (error) {
      importNotice = error?.message || "Import impossible.";
      H.renderApp();
    }
  }

  function payRows() {
    const query = filters.query.trim().toLowerCase();
    return visibleProfiles()
      .filter((profile) => {
        if (!query) return true;
        const haystack = `${profile.full_name || ""} ${profile.email || ""} ${profile.matricule || ""} ${profile.hr_id || ""} ${profile.department || ""}`.toLowerCase();
        return haystack.includes(query);
      })
      .sort((a, b) => String(a.full_name || "").localeCompare(String(b.full_name || ""), "fr"));
  }

  function excelText(value) {
    const text = String(value ?? "");
    return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  }

  function xmlCell(value) {
    const text = excelText(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
    return `<Cell><Data ss:Type="String">${text}</Data></Cell>`;
  }

  function worksheet(name, headers, dataRows) {
    const body = [headers, ...dataRows]
      .map((row) => `<Row>${row.map(xmlCell).join("")}</Row>`)
      .join("");
    return `<Worksheet ss:Name="${name}"><Table>${body}</Table></Worksheet>`;
  }

  function ibiExportRows() {
    return rows().map((row) => {
      const rib = row.analysis.rib && row.analysis.rib.length > 4
        ? row.analysis.rib
        : (row.analysis.rib ? `•••• ${String(row.analysis.rib).slice(-4)}` : "—");
      const iban = row.analysis.iban && row.analysis.iban.length > 4
        ? row.analysis.iban
        : (row.analysis.iban ? `•••• ${String(row.analysis.iban).slice(-4)}` : "—");
      return [
        shown(row.profile.matricule),
        shown(row.profile.full_name),
        shown(row.profile.department),
        rib,
        iban,
        shown(row.analysis.label)
      ];
    });
  }

  function downloadWorkbook(filename, sheets) {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
${sheets}
</Workbook>`;
    const blob = new Blob([xml], { type: "application/vnd.ms-excel" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    link.click();
    URL.revokeObjectURL(link.href);
  }

  function exportCanvaExcel() {
    const stamp = new Date().toISOString().slice(0, 10);
    if (tableView === "pay") {
      downloadWorkbook(
        `information-perso-${stamp}.xls`,
        worksheet("Information perso", PAY_COLUMNS.map(([, label]) => label), payRows().map(payCells))
      );
      return;
    }
    downloadWorkbook(
      `informations-bancaires-${stamp}.xls`,
      worksheet("Informations bancaires", ["Matricule", "Collaborateur", "Service", "RIB", "IBAN", "Statut"], ibiExportRows())
    );
  }

  function payEditForm() {
    if (!editingPayId) return "";
    const profile = visibleProfiles().find((item) => item.id === editingPayId);
    if (!profile) return "";
    const known = payRecord(profile);
    const fields = PAY_COLUMNS.filter(([key]) => EDITABLE_PAY_KEYS.has(key));
    return `
      <form id="pay-edit-form" class="feature-form page-spacer" data-profile-id="${H.escapeHtml(profile.id)}">
        <p class="hierarchy-meta">Modifier les colonnes en surbrillance pour ${H.escapeHtml(profile.full_name || "ce collaborateur")}.</p>
        <div class="form-row">
          ${fields.map(([key, label]) => `
            <label>${H.escapeHtml(label)}
              <input name="${H.escapeHtml(key)}" value="${H.escapeHtml(known[key] && known[key] !== "—" ? known[key] : "")}">
            </label>`).join("")}
        </div>
        <div class="team-punches-actions">
          <button type="submit" class="primary">Enregistrer</button>
          <button type="button" class="outline-button" id="pay-edit-cancel">Annuler</button>
        </div>
      </form>`;
  }

  function savePayEdit(profileId, form) {
    const data = new FormData(form);
    const next = { ...extraMap() };
    const row = { ...(next[profileId] || {}) };
    EDITABLE_PAY_KEYS.forEach((key) => {
      const value = String(data.get(key) || "").trim();
      if (value) row[key] = value;
      else delete row[key];
    });
    if (Object.keys(row).length) next[profileId] = row;
    else delete next[profileId];
    saveExtra(next);
  }

  function payTable() {
    const list = H.filterTableRows("canva-pay", payRows(), (profile) => H.profileSearchText(profile));
    const page = H.paginateList("pay", list);
    return `
      <article class="card table-card canva-board">
        ${H.cardHeading("Information perso")}
        <div class="page-spacer">${tableSwitch()}</div>
        <details class="collapse-panel" ${H.isFilterPanelOpen("pay") ? "open" : ""} data-filter-panel="pay">
          <summary>Filtres</summary>
          <form id="pay-filter" class="feature-form collapse-panel-form">
            <div class="form-row">
              <label>Recherche
                <input name="query" type="search" placeholder="Nom, prénom, matricule" value="${H.escapeHtml(filters.query)}">
              </label>
            </div>
            <div class="team-punches-actions">
              <button type="submit" class="primary">Filtrer</button>
              <button type="button" class="outline-button" id="pay-filter-reset">Réinitialiser</button>
            </div>
          </form>
        </details>
        ${H.tableSearchBar("canva-pay", "Nom, matricule, service…")}
        <div class="table-wrap">
          <table class="canva-pay-table">
            <thead>
              <tr>${PAY_COLUMNS.map(([key, label]) => `<th${EDITABLE_PAY_KEYS.has(key) ? ' class="canva-pay-editable"' : ""}>${H.escapeHtml(label)}</th>`).join("")}<th>Action</th></tr>
            </thead>
            <tbody>
              ${page.items.length ? page.items.map((profile) => `
                <tr>${payCells(profile).map((cell, index) => `<td${EDITABLE_PAY_KEYS.has(PAY_COLUMNS[index][0]) ? ' class="canva-pay-editable"' : ""}>${H.escapeHtml(cell)}</td>`).join("")}<td class="canva-pay-action"><button type="button" class="outline-button" data-pay-edit="${H.escapeHtml(profile.id)}">Modifier</button></td></tr>`).join("") : `<tr><td colspan="${PAY_COLUMNS.length + 1}" class="empty-cell">Aucune ligne de paie.</td></tr>`}
            </tbody>
          </table>
        </div>
        ${payEditForm()}
        ${H.renderTablePager(page)}
      </article>`;
  }

  function seedDemo() {
    if (seeded || !H.demoMode) return;
    seeded = true;
    const profiles = H.appData.orgProfiles || [];
    const samples = [
      ["007", "810", "0000000000000019"],
      ["011", "780", "0000000000000042"]
    ];
    profiles.slice(0, samples.length).forEach((profile, index) => {
      const [bank, city, account] = samples[index];
      records[profile.id] = {
        bank,
        city,
        account,
        key: expectedRibKey(`${bank}${city}${account}`),
        holder: profile.full_name || ""
      };
    });
  }

  function rows() {
    const query = filters.query.trim().toLowerCase();
    return visibleProfiles()
      .map((profile) => ({ profile, analysis: analyze(recordOf(profile.id)) }))
      .filter((row) => {
        if (filters.status !== "all" && row.analysis.status !== filters.status) return false;
        if (!query) return true;
        const haystack = `${row.profile.full_name || ""} ${row.profile.matricule || ""} ${row.profile.department || ""}`.toLowerCase();
        return haystack.includes(query);
      })
      .sort((a, b) => String(a.profile.full_name || "").localeCompare(String(b.profile.full_name || ""), "fr"));
  }

  function editForm(profile) {
    const record = recordOf(profile.id) || { bank: "", city: "", account: "", key: "" };
    const holder = String(record.holder || "").trim() || profile.full_name || "";
    const analysis = analyze(record.bank ? record : null);
    const preview = analysis.status === "ready"
      ? `IBAN calculé : ${H.escapeHtml(analysis.iban)}`
      : "Saisissez les 24 chiffres du RIB marocain. L'IBAN apparaît quand la clé est bonne.";
    return `
      <article class="card form-card page-spacer">
        ${H.cardHeading("Modifier le RIB")}
        <p class="data-note">${H.escapeHtml(profile.full_name || "Collaborateur")} — RIB marocain de 24 chiffres : banque (3), localité (3), compte (16) et clé (2). Daylyx calcule l'IBAN MA ici. Rien n'est envoyé vers un site de calcul.</p>
        <form id="bank-edit-form" class="feature-form" data-profile-id="${H.escapeHtml(profile.id)}">
          <div class="form-row">
            <label>Titulaire<input name="holder" maxlength="80" value="${H.escapeHtml(holder)}"></label>
            <label>Code banque<input name="bank" inputmode="numeric" maxlength="3" required value="${H.escapeHtml(record.bank || "")}"></label>
            <label>Code localité<input name="city" inputmode="numeric" maxlength="3" required value="${H.escapeHtml(record.city || "")}"></label>
          </div>
          <div class="form-row">
            <label>Numéro de compte<input name="account" inputmode="numeric" maxlength="16" required value="${H.escapeHtml(record.account || "")}"></label>
            <label>Clé RIB<input name="key" inputmode="numeric" maxlength="2" required value="${H.escapeHtml(record.key || "")}"></label>
          </div>
          <p id="bank-preview" class="data-note">${preview}</p>
          ${detail.error ? `<p class="error-message">${H.escapeHtml(detail.error)}</p>` : ""}
          <p id="bank-edit-error" class="error-message" hidden></p>
          <div class="team-punches-actions">
            <button type="submit" class="primary">Enregistrer</button>
            <button type="button" class="outline-button" id="bank-cancel">Annuler</button>
          </div>
        </form>
      </article>`;
  }

  function bankPage() {
    if (!H.canViewBank()) {
      return `<article class="card"><p class="empty-state">Les informations bancaires sont réservées aux personnes désignées.</p></article>`;
    }
    if (H.demoMode) {
      stepUp = { status: "ready", at: Date.now() };
    }
    const fresh = stepUp.status !== "unknown" && Date.now() - stepUp.at < 20000;
    if (!H.demoMode && (stepUp.status === "pending" || !fresh)) {
      if (stepUp.status !== "pending") {
        stepUp = { status: "pending", at: Date.now() };
        H.ensureIbiStepUp().then((ok) => {
          stepUp = { status: ok ? "ready" : "locked", at: Date.now() };
          H.renderApp();
        });
      }
      return `<div class="boot-message"><span class="loader" aria-hidden="true"></span>Vérification Microsoft...</div>`;
    }
    if (stepUp.status !== "ready") {
      if (new URLSearchParams(window.location.search).get("stepup") === "required") return stepUpGate();
      window.location.assign(H.ibiStepUpHref());
      return `<div class="boot-message"><span class="loader" aria-hidden="true"></span>Authentification Microsoft...</div>`;
    }
    if (!H.demoMode && storeStatus.status !== "ready") {
      if (storeStatus.status === "error") {
        return `<article class="card"><p class="error-message">${H.escapeHtml(storeStatus.error || "Lecture impossible.")}</p></article>`;
      }
      if (storeStatus.status !== "pending") {
        storeStatus = { status: "pending", error: "" };
        loadAccounts();
      }
      return `<div class="boot-message"><span class="loader" aria-hidden="true"></span>Lecture des comptes chiffrés...</div>`;
    }
    if (H.demoMode) seedDemo();
    if (tableView === "pay") return payTable();
    const list = H.filterTableRows("canva-bank", rows(), (row) => H.profileSearchText(row.profile || row));
    const page = H.paginateList("bank", list);
    const editing = editingId ? visibleProfiles().find((profile) => profile.id === editingId) : null;
    const counts = visibleProfiles().reduce((acc, profile) => {
      acc[analyze(recordOf(profile.id)).status] += 1;
      return acc;
    }, { ready: 0, missing: 0, invalid: 0 });
    return `
      ${editing ? (detail.status === "pending" ? `<div class="boot-message"><span class="loader" aria-hidden="true"></span>Déchiffrement du RIB...</div>` : editForm(editing)) : ""}
      <article class="card table-card canva-board">
        ${H.cardHeading("Informations bancaires")}
        <div class="page-spacer">${tableSwitch()}</div>
        ${H.demoMode ? `<p class="data-note">Lien de démo : ${H.escapeHtml(window.location.origin + H.ibiPagePath())}</p>` : ""}
        <section class="team-punches-summary page-spacer">
          <article class="hours-card team-punch-summary-card"><span>IBAN calculé</span><strong>${counts.ready}</strong></article>
          <article class="hours-card team-punch-summary-card"><span>À renseigner</span><strong>${counts.missing}</strong></article>
          <article class="hours-card team-punch-summary-card"><span>Clé invalide</span><strong>${counts.invalid}</strong></article>
        </section>
        <details class="collapse-panel" ${H.isFilterPanelOpen("bank") ? "open" : ""} data-filter-panel="bank">
          <summary>Filtres</summary>
          <form id="bank-filter" class="feature-form collapse-panel-form">
            <div class="form-row">
              <label>Recherche
                <input name="query" type="search" placeholder="Nom, prénom, matricule" value="${H.escapeHtml(filters.query)}">
              </label>
              <label>Statut
                <select name="status">
                  <option value="all"${filters.status === "all" ? " selected" : ""}>Tous</option>
                  <option value="ready"${filters.status === "ready" ? " selected" : ""}>IBAN calculé</option>
                  <option value="missing"${filters.status === "missing" ? " selected" : ""}>À renseigner</option>
                  <option value="invalid"${filters.status === "invalid" ? " selected" : ""}>Clé invalide</option>
                </select>
              </label>
            </div>
            <div class="team-punches-actions">
              <button type="submit" class="primary">Filtrer</button>
              <button type="button" class="outline-button" id="bank-filter-reset">Réinitialiser</button>
            </div>
          </form>
        </details>
        ${H.tableSearchBar("canva-bank", "Nom, matricule, service…")}
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Matricule</th>
                <th>Collaborateur</th>
                <th>Service</th>
                <th>RIB</th>
                <th>IBAN</th>
                <th>Statut</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              ${page.items.length ? page.items.map((row) => `
                <tr>
                  <td>${H.escapeHtml(row.profile.matricule || "—")}</td>
                  <td>${H.escapeHtml(row.profile.full_name || "—")}</td>
                  <td>${H.escapeHtml(row.profile.department || "—")}</td>
                  <td>${maskAccount(row.analysis.rib)}</td>
                  <td>${maskAccount(row.analysis.iban)}</td>
                  <td>${H.badge(row.analysis.label)}</td>
                  <td><button type="button" class="outline-button" data-bank-edit="${H.escapeHtml(row.profile.id)}">Modifier</button></td>
                </tr>`).join("") : `<tr><td colspan="7" class="empty-cell">Aucun compte ne correspond à la recherche.</td></tr>`}
            </tbody>
          </table>
        </div>
        ${H.renderTablePager(page)}
      </article>`;
  }

  function readForm(form) {
    return {
      holder: String(new FormData(form).get("holder") || "").trim().slice(0, 80),
      bank: digits(new FormData(form).get("bank"), 3),
      city: digits(new FormData(form).get("city"), 3),
      account: digits(new FormData(form).get("account"), 16),
      key: digits(new FormData(form).get("key"), 2)
    };
  }

  function showEditError(message) {
    const node = document.querySelector("#bank-edit-error");
    if (!node) return;
    node.hidden = !message;
    node.textContent = message || "";
  }

  function refreshPreview(form) {
    const preview = document.querySelector("#bank-preview");
    if (!form || !preview) return;
    const draft = readForm(form);
    const analysis = analyze(draft);
    if (analysis.status === "ready") {
      preview.textContent = `IBAN calculé : ${analysis.iban}`;
      showEditError("");
      return;
    }
    preview.textContent = analysis.status === "invalid"
      ? "La clé RIB ne correspond pas aux 22 premiers chiffres."
      : "Saisissez les 24 chiffres du RIB marocain. L'IBAN apparaît quand la clé est bonne.";
  }

  if (!window.__humanaBankBound) {
    window.__humanaBankBound = true;
    document.addEventListener("submit", (event) => {
      if (event.target?.id === "pay-filter") {
        event.preventDefault();
        filters.query = String(new FormData(event.target).get("query") || "");
        H.resetTablePage("pay");
        H.renderApp();
      }
      if (event.target?.id === "pay-edit-form") {
        event.preventDefault();
        savePayEdit(event.target.dataset.profileId, event.target);
        editingPayId = "";
        H.renderApp();
      }
      if (event.target?.id === "bank-filter") {
        event.preventDefault();
        const data = new FormData(event.target);
        filters.query = String(data.get("query") || "");
        filters.status = String(data.get("status") || "all");
        H.resetTablePage("bank");
        H.renderApp();
      }
      if (event.target?.id === "bank-edit-form") {
        event.preventDefault();
        const profileId = event.target.dataset.profileId;
        const draft = readForm(event.target);
        const analysis = analyze(draft);
        if (analysis.status !== "ready") {
          showEditError(analysis.label === "RIB incomplet"
            ? "Le RIB doit contenir 3 + 3 + 16 + 2 chiffres."
            : "La clé RIB est incorrecte. Vérifiez le relevé avant d'enregistrer.");
          refreshPreview(event.target);
          return;
        }
        if (H.demoMode) {
          records[profileId] = draft;
          editingId = "";
          H.renderApp();
          return;
        }
        saveAccount(profileId, draft, analysis.rib.slice(-4));
      }
    });
    document.addEventListener("click", (event) => {
      if (event.target?.id === "canva-export") {
        exportCanvaExcel();
        return;
      }
      if (event.target?.id === "canva-import") {
        document.querySelector("#canva-import-file")?.click();
        return;
      }
      const tab = event.target.closest?.("[data-canva-table]");
      if (tab) {
        tableView = tab.dataset.canvaTable === "pay" ? "pay" : "ibi";
        if (tableView !== "ibi") editingId = "";
        if (tableView !== "pay") editingPayId = "";
        H.renderApp();
        return;
      }
      const edit = event.target.closest?.("[data-bank-edit]");
      if (edit) {
        openEdit(edit.dataset.bankEdit);
        return;
      }
      if (event.target?.id === "bank-cancel") {
        if (!H.demoMode && editingId && records[editingId]?.bank) {
          records[editingId] = { last4: ribDigits(records[editingId]).slice(-4) };
        }
        editingId = "";
        H.renderApp();
        return;
      }
      if (event.target?.id === "pay-filter-reset") {
        filters.query = "";
        H.resetTablePage("pay");
        H.renderApp();
        return;
      }
      const payEdit = event.target.closest?.("[data-pay-edit]");
      if (payEdit) {
        editingPayId = payEdit.dataset.payEdit || "";
        tableView = "pay";
        H.renderApp();
        document.querySelector("#pay-edit-form")?.scrollIntoView({ block: "nearest" });
        return;
      }
      if (event.target?.id === "pay-edit-cancel") {
        editingPayId = "";
        H.renderApp();
        return;
      }
      if (event.target?.id === "bank-filter-reset") {
        filters.query = "";
        filters.status = "all";
        H.resetTablePage("bank");
        H.renderApp();
      }
    });
    document.addEventListener("input", (event) => {
      if (event.target?.closest?.("#bank-edit-form")) refreshPreview(event.target.form);
    });
    document.addEventListener("change", (event) => {
      if (event.target?.id !== "canva-import-file") return;
      const file = event.target.files && event.target.files[0];
      event.target.value = "";
      if (file) importPayFile(file);
    });
  }

  async function apiJson(path, options) {
    const method = options?.method || "GET";
    const headers = { Accept: "application/json" };
    if (method !== "GET") {
      const csrf = await fetch("/api/auth/csrf", { credentials: "include", headers: { Accept: "application/json" } });
      const token = await csrf.json();
      headers["Content-Type"] = "application/json";
      headers["X-CSRF-Token"] = token.csrfToken || "";
    }
    const response = await fetch(path, {
      method,
      credentials: "include",
      headers,
      body: options?.body
    });
    const json = await response.json().catch(() => ({}));
    return { ok: response.ok, status: response.status, json };
  }

  async function loadAccounts() {
    try {
      const result = await apiJson("/api/ibi/accounts");
      if (!result.ok) {
        storeStatus = { status: "error", error: result.json?.error?.message || "Lecture impossible." };
      } else {
        const next = Object.create(null);
        (result.json.data || []).forEach((row) => {
          next[row.profile_id] = { last4: String(row.last4 || "") };
        });
        records = next;
        storeStatus = { status: "ready", error: "" };
      }
    } catch (_) {
      storeStatus = { status: "error", error: "Lecture impossible." };
    }
    H.renderApp();
  }

  function openEdit(profileId) {
    editingId = profileId;
    const known = recordOf(profileId);
    if (H.demoMode || known?.bank) {
      detail = { id: profileId, status: "ready", error: "" };
      H.renderApp();
      return;
    }
    detail = { id: profileId, status: "pending", error: "" };
    H.renderApp();
    apiJson(`/api/ibi/accounts/${encodeURIComponent(profileId)}`).then((result) => {
      if (result.status === 404) {
        records[profileId] = { bank: "", city: "", account: "", key: "" };
        detail = { id: profileId, status: "ready", error: "" };
      } else if (!result.ok) {
        detail = { id: profileId, status: "ready", error: result.json?.error?.message || "Lecture impossible." };
      } else {
        records[profileId] = result.json.data || {};
        detail = { id: profileId, status: "ready", error: "" };
      }
      H.renderApp();
    }).catch(() => {
      detail = { id: profileId, status: "ready", error: "Lecture impossible." };
      H.renderApp();
    });
  }

  function saveAccount(profileId, draft, last4) {
    apiJson(`/api/ibi/accounts/${encodeURIComponent(profileId)}`, {
      method: "PUT",
      body: JSON.stringify(draft)
    }).then((result) => {
      if (!result.ok) {
        showEditError(result.json?.error?.message || "Enregistrement impossible.");
        return;
      }
      records[profileId] = { last4: result.json?.data?.last4 || last4 };
      editingId = "";
      H.renderApp();
    }).catch(() => {
      showEditError("Enregistrement impossible.");
    });
  }

  H.pages.bank = bankPage;
})(window.Humana);
