(function () {
  if (window.__humanaAppLoaded) return;
  window.__humanaAppLoaded = true;
  window.Humana = window.Humana || {};
  window.Humana.pages = window.Humana.pages || {};

let supabaseClient = null;
let app = null;
let session = null;
let demoMode = false;
let portalMode = false;
const SESSION_MAX_MS = 60 * 60 * 1000;
const IDLE_TOUCH_MS = 60 * 1000;
const DEMO_STARTED_KEY = "humana_demo_started_at";
const DEMO_PERSONA_KEY = "humana_demo_persona";
const SESSION_EXPIRED_KEY = "humana_session_expired";
let sessionExpiryTimer = 0;
let lastActivityAt = 0;
let lastIdleRefreshAt = 0;
let idleLogoutBound = false;
let signingOut = false;
// MPA mode : chaque HTML porte <body data-page="xxx">.
// Fallback SPA : index.html sans data-page → navigation interne classique.
const mpaMode = typeof document !== "undefined" && !!document.body?.dataset?.page;
let currentPage = (mpaMode && document.body.dataset.page) || "home";

const pageModulePromises = {};
let dataStamp = Object.create(null);
const DATA_TTL_MS = 5 * 60 * 1000;
const ANIM_PAGES = { home: true, events: true };

/* HUMANA_ASSET_HASHES_START */
const HUMANA_ASSET_HASHES = { __humanaHashPending: 1 };
/* HUMANA_ASSET_HASHES_END */

function assetUrl(path) {
  const clean = String(path || "").replace(/^\//, "");
  const hash = HUMANA_ASSET_HASHES[clean];
  return hash ? `/${clean}?h=${hash}` : `/${clean}`;
}

const PAGE_MODULE_REV = "h153";
const IBI_PAGE_SLUG = "c5343g868x23eymcdmzfve7keyjymoyy";
const IBI_OPERATOR_LIMIT = 3;

function pageModuleFile(page) {
  return page === "bank" ? IBI_PAGE_SLUG : page;
}

function ensurePageModule(page) {
  if (window.Humana?.pages?.[page]) return Promise.resolve();
  if (pageModulePromises[page]) return pageModulePromises[page];
  pageModulePromises[page] = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    let src = assetUrl(`pages/${pageModuleFile(page)}.js`);
    if (!/[?&]h=/.test(src)) src += (src.includes("?") ? "&" : "?") + "r=" + PAGE_MODULE_REV;
    script.src = src;
    script.charset = "UTF-8";
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`Module ${page} introuvable`));
    document.body.appendChild(script);
  });
  return pageModulePromises[page];
}

function ensureAnimations() {
  if (!ANIM_PAGES[currentPage]) return Promise.resolve();
  if (window.HumanaAnimations) return Promise.resolve();
  if (pageModulePromises.__animations) return pageModulePromises.__animations;
  pageModulePromises.__animations = new Promise((resolve) => {
    const script = document.createElement("script");
    script.src = assetUrl("js/animations.js");
    script.onload = () => resolve();
    script.onerror = () => resolve();
    document.body.appendChild(script);
  });
  return pageModulePromises.__animations;
}

function pageHref(page) {
  if (page === "bank") return `/${IBI_PAGE_SLUG}`;
  return `/${page}`;
}

function loginHref() {
  return "/";
}

function pageFromPath() {
  const file = String(window.location.pathname.split("/").pop() || "").replace(/\.html$/i, "");
  if (file === IBI_PAGE_SLUG) return "bank";
  if (file === "bank") return "home";
  if (file && Object.prototype.hasOwnProperty.call(pages, file)) return file;
  const fromBody = document.body?.dataset?.page;
  if (fromBody && Object.prototype.hasOwnProperty.call(pages, fromBody)) return fromBody;
  return "home";
}

function syncPageUrl(page) {
  if (!mpaMode) return;
  try {
    const next = pageHref(page);
    const current = String(window.location.pathname || "/").replace(/\/$/, "") || "/";
    if (current !== next) {
      window.history.pushState({ humanaPage: page }, "", next);
    }
    document.body.dataset.page = page;
    if (pages[page]) document.title = `${pages[page][0]} — Daylyx`;
  } catch (_) { /* ignore */ }
}

function navigateToPage(nextPage, options = {}) {
  const target = String(nextPage || "home");
  document.querySelector(".sidebar")?.classList.remove("open");
  if (currentPage === "journal" && target !== "journal") {
    try { closeJournalFullscreen(); } catch (_) { /* ok si non défini encore */ }
  }
  if (currentPage === "documents" && target !== "documents") closeHrDocumentPreview();
  currentPage = target;
  syncPageUrl(target);
  const pageContentNode = document.querySelector("#page-content");
  if (pageContentNode) {
    pageContentNode.innerHTML = `<div class="boot-message"><span class="loader" aria-hidden="true"></span>Chargement des données...</div>`;
  }
  return ensurePageModule(target)
    .then(() => loadPageDataWithRetry(target, { force: target === "journal" }))
    .then(() => ensureAnimations())
    .then(() => {
      if (options.render !== false) renderApp();
    })
    .catch((error) => {
      if (!window.Humana?.pages?.[target]) {
        window.location.href = pageHref(target);
        return;
      }
      appData.error = formatAppError(error);
      if (options.render !== false) renderApp();
    });
}

if (typeof window !== "undefined" && !window.__humanaPopstateBound) {
  window.__humanaPopstateBound = true;
  window.addEventListener("popstate", () => {
    if (!session?.user && !demoMode) return;
    const target = pageFromPath();
    currentPage = target;
    ensurePageModule(target)
      .then(() => loadPageDataWithRetry(target, { force: target === "journal" }))
      .then(() => ensureAnimations())
      .then(() => renderApp())
      .catch(() => {
        window.location.href = pageHref(target);
      });
  });
}
let bootstrapInFlight = null;
let hierarchySearch = "";
const expandedOrgNodes = new Set();
let teamPunchFilters = { start: "", end: "", userId: "", scope: "all", detailView: "punches" };
let globalFilters = { start: "", end: "", scope: "all", dept: "all", personId: "", managerId: "", role: "", personIds: [], managerIds: [], roles: [], scopeMenuOpen: false };
let globalReportTab = "synthese";
function defaultAbsenteeismFilters() {
  return { scope: "all", bus: [], managerIds: [], personIds: [], roles: [], scopeMenuOpen: false, group: "", types: [], typeMenuOpen: false };
}
let absenteeismFilters = defaultAbsenteeismFilters();
let dataRangeContext = "";
let edsFilters = { start: "", end: "" };
let teamPunchesInitialLoadDone = false;
let journalFilters = { start: "", end: "", userId: "", query: "" };
let journalSort = { key: "dateIn", dir: "desc" };
let journalAuditSort = { key: "at", dir: "desc" };
let journalColumnFilters = {};
let journalOpenColumn = "";
let journalPunchesInitialLoadDone = false;
let journalMetaColumnsEnabled = true;
let workLocationColumnEnabled = true;
let workStatusColumnEnabled = false;
let journalFullscreen = false;
let journalFullscreenListenerBound = false;
let leaveCalendarMonth = null;
let planningState = { tab: "grid", dept: "cs", deptMenuOpen: false, assignValueMenuOpen: false, cursor: null, importNotice: "", assignOpen: false, aiPage: 1, delaysOpen: false, correctionsOpen: true, justifiedOpen: false, aiOpen: false, detailOpen: false };
let planningLoadKey = "";
let planningDataScoped = false;
let teamLeaveLoadedRange = { start: "", end: "" };
let planningModelMemo = { key: "", model: null };
let planningPunchHydration = 0;
let planningPunchesPending = false;
let rndBuOverrides = null;
const AI_INBOX_PAGE_SIZE = 15;
const OWN_PUNCH_DAYS = 62;
const OWN_PUNCH_LIMIT = 1500;
const PRIVACY_PUNCH_DAYS = 1100;
const PRIVACY_PUNCH_LIMIT = 5000;
const OWN_LEAVE_MONTHS = 18;
const OWN_HR_LIMIT = 200;
const OWN_LEAVE_LIMIT = 2000;
const OWN_DOCS_LIMIT = 80;
const TEAM_PUNCH_LIMIT = 8000;
const TEAM_LEAVE_LIMIT = 20000;
const PLANNING_ENTRY_LIMIT = 15000;
const PLANNING_PUNCH_WINDOW_LIMIT = 20000;
const PUNCH_CORE_COLUMNS = "id, user_id, punch_type, punched_at, punch_date, work_location, work_status, disconnect_reason";
const PUNCH_TEAM_COLUMNS = `${PUNCH_CORE_COLUMNS}, profiles(full_name, email)`;
const PUNCH_JOURNAL_COLUMNS = `${PUNCH_CORE_COLUMNS}, connection_method, operating_system, browser_application, ip_address, network_type, profiles(full_name, email)`;
let adminUserQuery = "";
let adminUserFormOpen = false;
let adminAssignOpen = true;
let adminAssignNotice = "";
let adminAssignScope = "";
let adminAssignScopeQuery = "";
let adminAssignApplyModules = false;
let adminAssignModuleAccessCustomized = false;
const adminAssignScopeValues = new Set();
const hrInboxFilters = {
  bu: "",
  vacation: "",
  managerId: ""
};
const adminUserFilters = {
  role: "",
  managerId: "",
  department: "",
  division: "",
  leaveGrade: "",
  holidayCalendar: "",
  shiftCode: "",
  situation: ""
};
const filterPanelOpen = { journal: false, teamPunches: false, global: false, admin: false };

function isFilterPanelOpen(key) {
  return Boolean(filterPanelOpen[tablePageKey(key)]);
}

function bindFilterPanels() {
  document.querySelectorAll("[data-filter-panel]").forEach((panel) => {
    if (panel.dataset.humanaBound) return;
    panel.dataset.humanaBound = "1";
    panel.addEventListener("toggle", () => {
      const key = tablePageKey(panel.dataset.filterPanel);
      if (!key || key === "table") return;
      filterPanelOpen[key] = panel.open;
    });
  });
}
const TABLE_PAGE_SIZE = 5;
const JOURNAL_PAGE_SIZE = 15;
const PLANNING_GRID_PAGE_SIZE = 15;
const PLANNING_TABLE_PAGE_SIZE = 15;
const tablePageState = Object.create(null);
let initialAuthHandled = false;

function tablePageKey(key) {
  return String(key || "").replace(/[^a-z0-9_-]/gi, "").slice(0, 40) || "table";
}

function resetTablePage(key) {
  tablePageState[tablePageKey(key)] = 1;
}

const tableSearchState = Object.create(null);
let tableSearchCaret = null;

function tableSearchQuery(key) {
  return String(tableSearchState[tablePageKey(key)] || "");
}

function foldSearchText(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function rowMatchesSearch(query, text) {
  const needle = foldSearchText(query).trim();
  if (!needle) return true;
  const hay = foldSearchText(text);
  return needle.split(/\s+/).every((token) => hay.includes(token));
}

function profileSearchText(profile) {
  if (!profile) return "";
  return [
    profile.full_name,
    profile.email,
    profile.matricule,
    getProfileMatricule(profile.id),
    profile.hr_id,
    profile.department,
    profile.division_name,
    profile.subdivision_name,
    profile.job_title,
    profile.job_family,
    profile.job_profile
  ].filter(Boolean).join(" ");
}

function filterTableRows(key, rows, toText) {
  const query = tableSearchQuery(key).trim();
  if (!query) return rows || [];
  return (rows || []).filter((row) => rowMatchesSearch(query, typeof toText === "function" ? toText(row) : row));
}

function searchMissText(key, fallback) {
  return tableSearchQuery(key).trim() ? "Aucun résultat pour cette recherche." : fallback;
}

function tableSearchBar(key, placeholder = "Nom, prénom, matricule", pages = "") {
  return `
    <div class="table-search-bar">
      <label class="table-search">
        Recherche
        <input type="search" data-table-search="${escapeHtml(tablePageKey(key))}" data-table-search-pages="${escapeHtml(pages || key)}" value="${escapeHtml(tableSearchQuery(key))}" placeholder="${escapeHtml(placeholder)}" autocomplete="off">
      </label>
    </div>`;
}

function bindTableSearches() {
  document.querySelectorAll("[data-table-search]").forEach((input) => {
    const key = input.dataset.tableSearch;
    if (tableSearchCaret && tableSearchCaret.key === key) {
      input.focus();
      const pos = Math.min(tableSearchCaret.pos, input.value.length);
      try { input.setSelectionRange(pos, pos); } catch (error) { /* champ recherche */ }
    }
    if (input.dataset.humanaBound) return;
    input.dataset.humanaBound = "1";
    input.addEventListener("input", () => {
      tableSearchState[key] = input.value;
      tableSearchCaret = { key, pos: input.selectionStart ?? input.value.length };
      String(input.dataset.tableSearchPages || key).split(",").forEach((pageKey) => {
        tablePageState[tablePageKey(pageKey)] = 1;
      });
      if (key === "planning") planningState.aiPage = 1;
      refreshPageContent();
    });
  });
}

function paginateList(key, items, pageSize = TABLE_PAGE_SIZE) {
  const list = Array.isArray(items) ? items : [];
  const size = Math.max(1, Number(pageSize) || TABLE_PAGE_SIZE);
  const total = list.length;
  const pages = Math.max(1, Math.ceil(total / size) || 1);
  const id = tablePageKey(key);
  let page = Number(tablePageState[id]) || 1;
  if (page > pages) page = pages;
  if (page < 1) page = 1;
  tablePageState[id] = page;
  const start = total ? (page - 1) * size : 0;
  const end = Math.min(start + size, total);
  return {
    key: id,
    items: list.slice(start, end),
    page,
    pages,
    size,
    start,
    end,
    total,
    from: total ? start + 1 : 0,
    to: end
  };
}

function renderTablePager(page) {
  if (!page || page.total <= page.size) return "";
  return `
    <nav class="table-pager" data-table-pager="${escapeHtml(page.key)}" aria-label="Pagination du tableau">
      <button type="button" class="outline-button" data-table-page="${page.page - 1}"${page.page <= 1 ? " disabled" : ""}>Précédent</button>
      <span class="table-pager__status">${page.from}–${page.to} / ${page.total}</span>
      <button type="button" class="outline-button" data-table-page="${page.page + 1}"${page.page >= page.pages ? " disabled" : ""}>Suivant</button>
    </nav>`;
}

function bindTablePagers() {
  document.querySelectorAll("[data-table-pager]").forEach((nav) => {
    if (nav.dataset.humanaBound) return;
    nav.dataset.humanaBound = "1";
    nav.addEventListener("click", (event) => {
      const button = event.target.closest("[data-table-page]");
      if (!button || button.disabled || !nav.contains(button)) return;
      const next = Number(button.dataset.tablePage);
      if (!Number.isFinite(next) || next < 1) return;
      tablePageState[tablePageKey(nav.dataset.tablePager)] = next;
      refreshPageContent();
    });
  });
}

let appData = {
  loading: false,
  error: "",
  profile: null,
  punches: [],
  teamPunches: [],
  journalPunches: [],
  auditLog: [],
  journalAuditError: "",
  journalMetaMissing: false,
  teamLeaveRequests: [],
  leaveRequests: [],
  attestationRequests: [],
  salaryAdvanceRequests: [],
  salaryAdvanceTableMissing: false,
  salaryAdvanceQuota: null,
  orgProfiles: [],
  pendingInvites: [],
  hrDocuments: [],
  documentPreview: null,
  payslips: [],
  hrAlerts: [],
  profileNoticesOpen: false,
  birthdays: [],
  punchCorrections: [],
  overtimeRequests: [],
  activityEntries: [],
  navVisibility: null,
  studioCreators: [],
  ibiOperators: [],
  ibiAllowed: false,
  companyEvents: [],
  companyEventsTableMissing: false,
  eventEditingId: "",
  eventDetailId: "",
  adminEditingId: "",
  adminEditingInviteId: "",
  companyTimezone: "GMT+1",
  shiftHours: null,
  planningEntries: [],
  employeeImportNotice: "",
  edsPayroll: {},
  delayReviews: []
};

const roleLabels = {
  employee: "Standard (Collaborateur)",
  talent_acquisition: "Talent acquisition",
  charge_com: "Chargé de com",
  manager: "Manager",
  traffic: "Traffic manager",
  assistant_rh: "Assistant RH",
  admin: "Administrateur",
  admin_auto: "Administrateur (auto validation)",
  rh: "RH",
  support: "Support",
  creator: "Créateur"
};

const ASSIGNABLE_ROLES = ["employee", "talent_acquisition", "charge_com", "support", "manager", "traffic", "assistant_rh", "admin", "admin_auto"];

const SHOW_DEFERRED_ADMIN_CARDS = false;

const NAV_VISIBILITY_PAGES = [
  { id: "home", label: "Accueil" },
  { id: "pointeuse", label: "Mon Quotidien Atlas" },
  { id: "global", label: "Rapport" },
  { id: "team-punches", label: "Mon équipe" },
  { id: "reports", label: "Rapports EDS" },
  { id: "leave", label: "Congés" },
  { id: "attestations", label: "Demande RH" },
  { id: "documents", label: "Documents partagés" },
  { id: "planning", label: "Planning" },
  { id: "events", label: "Événements" },
  { id: "hierarchy", label: "Hiérarchie" },
  { id: "presence", label: "Présence direction" },
  { id: "journal", label: "Journal" },
  { id: "admin", label: "Administration" },
  { id: "creator", label: "Studio créateur" }
];

const NAV_VISIBILITY_AUDIENCES = [
  { id: "employee", label: "Collaborateur" },
  { id: "manager", label: "Manager" },
  { id: "traffic", label: "Traffic manager" },
  { id: "assistant_rh", label: "Assistant RH" },
  { id: "admin", label: "Administrateur" },
  { id: "admin_auto", label: "Administrateur (auto validation)" }
];

const NAV_ROLE_FALLBACK = { traffic: "manager", assistant_rh: "admin", admin_auto: "admin" };

function navKeyForRole(role, withReports = false) {
  const value = String(role || "employee").toLowerCase();
  if (value === "rh") return "assistant_rh";
  if (value === "creator") return "admin";
  if (NAV_VISIBILITY_AUDIENCES.some((item) => item.id === value) && value !== "employee") return value;
  return withReports ? "manager" : "employee";
}

function getDefaultNavVisibility() {
  return {
    home: { admin: true, manager: true, employee: true },
    pointeuse: { admin: true, manager: true, employee: true },
    global: { admin: true, manager: true, employee: false },
    "team-punches": { admin: true, manager: true, employee: false },
    reports: { admin: true, manager: false, employee: false },
    leave: { admin: true, manager: true, employee: true },
    attestations: { admin: true, manager: true, employee: true },
    documents: { admin: true, manager: true, employee: true },
    planning: { admin: true, manager: true, employee: true },
    events: { admin: true, manager: true, employee: true },
    hierarchy: { admin: true, manager: true, employee: true },
    presence: { admin: true, manager: false, employee: false },
    journal: { admin: true, manager: false, traffic: true, employee: false },
    admin: { admin: true, manager: false, employee: false },
    creator: { admin: false, manager: false, employee: false }
  };
}

const MODULE_ACCESS = [
  { id: "home", label: "Accueil", read: "always" },
  { id: "pointeuse", label: "Mon Quotidien Atlas", read: "always", write: "Enregistrer sa présence et demander une correction" },
  { id: "leave", label: "Congés", write: "Créer une demande" },
  { id: "attestations", label: "Demande RH", write: "Envoyer une demande" },
  { id: "documents", label: "Documents partagés", write: "Partager un document" },
  { id: "hierarchy", label: "Hiérarchie" },
  { id: "presence", label: "Présence direction", write: "Indiquer sa présence" },
  { id: "events", label: "Événements", write: "Publier" },
  { id: "planning", label: "Planning", write: "Importer ou modifier" },
  { id: "team-punches", label: "Mon équipe", write: "Valider et rectifier" },
  { id: "global", label: "Rapport" },
  { id: "reports", label: "Rapports EDS", write: "Saisir ou importer la paie" },
  { id: "journal", label: "Journal" },
  { id: "admin", label: "Administration", write: "Modifier les comptes et les droits" }
];

function hasDirectionJob(profile) {
  const title = String(profile?.job_title || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  return title.includes("directeur") || title.includes("directrice") || title.includes("director");
}

function applyDirectionPresenceAccess(access, profile) {
  if (!access || !hasDirectionJob(profile)) return access;
  access.presence = { visible: true, read: true, write: true };
  return access;
}

function moduleTemplateForRole(role, profile) {
  const value = String(role || "employee").toLowerCase();
  const audience = navKeyForRole(value);
  const nav = normalizeNavVisibility(null);
  const allWrites = MODULE_ACCESS.filter((mod) => mod.write).map((mod) => mod.id);
  const creatorWrites = allWrites.filter((id) => id !== "documents");
  const writes = {
    employee: ["pointeuse", "leave", "attestations"],
    talent_acquisition: ["pointeuse", "leave", "attestations"],
    charge_com: ["pointeuse", "leave", "attestations", "events"],
    support: ["pointeuse", "leave", "attestations"],
    manager: ["pointeuse", "leave", "attestations", "planning", "team-punches"],
    traffic: ["pointeuse", "leave", "attestations", "planning", "team-punches"],
    rh: ["pointeuse", "leave", "attestations", "documents", "planning", "team-punches", "reports", "events", "admin"],
    assistant_rh: ["pointeuse", "leave", "attestations", "documents", "planning", "team-punches", "reports", "events", "admin"],
    admin: allWrites,
    admin_auto: allWrites,
    creator: creatorWrites
  };
  const allowed = new Set(writes[value] || writes.employee);
  const access = {};
  MODULE_ACCESS.forEach((mod) => {
    const write = Boolean(mod.write) && allowed.has(mod.id);
    const managerAudience = audience === "manager" || audience === "traffic";
    const read = mod.id === "reports" && managerAudience
      ? false
      : mod.read === "always" || write || nav[mod.id]?.[audience] !== false;
    access[mod.id] = { visible: read, read, write };
  });
  return applyDirectionPresenceAccess(access, profile);
}

function firstLoginModuleAccess() {
  const access = {};
  MODULE_ACCESS.forEach((mod) => {
    const open = mod.id === "home" || mod.id === "pointeuse";
    access[mod.id] = {
      visible: open,
      read: open,
      write: mod.id === "pointeuse"
    };
  });
  return access;
}

function explicitModuleAccess(profile) {
  const raw = profile?.module_access;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const presenceFallback = moduleTemplateForRole(profile?.role || "employee", profile).presence || {};
  const access = {};
  MODULE_ACCESS.forEach((mod) => {
    const hasOwn = Object.prototype.hasOwnProperty.call(raw, mod.id);
    const item = hasOwn ? (raw[mod.id] || {}) : (mod.id === "presence" ? presenceFallback : {});
    const write = Boolean(mod.write) && Boolean(item.write);
    const read = mod.read === "always" || write || Boolean(item.read);
    const visible = mod.read === "always"
      || (Object.prototype.hasOwnProperty.call(item, "visible") ? Boolean(item.visible) : read);
    access[mod.id] = { visible, read, write };
  });
  return access;
}

function moduleAccessForForm(profile) {
  const explicit = explicitModuleAccess(profile);
  if (explicit) return explicit;
  if (profile && profile.tabs_unlocked === false && !isAdministratorRole(profile.role)) {
    return firstLoginModuleAccess();
  }
  return moduleTemplateForRole(profile?.role || "employee", profile);
}

function moduleAccessOpensTabs(access) {
  return MODULE_ACCESS.some((mod) => mod.id !== "home" && mod.id !== "pointeuse" && (access?.[mod.id]?.visible || access?.[mod.id]?.read || access?.[mod.id]?.write));
}

function readModuleAccessForm(data) {
  const access = {};
  MODULE_ACCESS.forEach((mod) => {
    const write = Boolean(mod.write) && data.get(`access_write_${mod.id}`) === "on";
    const read = mod.read === "always" || write || data.get(`access_read_${mod.id}`) === "on";
    const visible = mod.read === "always" || read || data.get(`access_visible_${mod.id}`) === "on";
    access[mod.id] = { visible, read: visible && read, write: visible && write };
  });
  return access;
}

function legacyModuleWrite(role, pageId) {
  const value = String(role || "employee").toLowerCase();
  if (value === "creator" || value === "admin" || value === "admin_auto") return true;
  if (pageId === "pointeuse" || pageId === "leave" || pageId === "attestations") return true;
  if (pageId === "planning" || pageId === "team-punches") {
    return ["manager", "traffic", "rh", "assistant_rh"].includes(value);
  }
  if (pageId === "events") return ["charge_com", "rh", "assistant_rh"].includes(value);
  if (pageId === "reports") return value === "rh" || value === "assistant_rh" || payrollEmails().includes(currentUserEmail());
  if (pageId === "admin") return value === "rh" || value === "assistant_rh";
  if (pageId === "documents") return ["rh", "assistant_rh", "admin", "admin_auto"].includes(value);
  return false;
}

function canHoldDocumentShare(profile) {
  return ["rh", "assistant_rh", "admin", "admin_auto"].includes(String(profile?.role || "").toLowerCase());
}

function canShareHrDocuments(profile = appData.profile) {
  return canWriteModule("documents", profile);
}

function canManageEvents(profile = appData.profile) {
  const role = String(profile?.role || "").toLowerCase();
  if (role === "creator") return true;
  if ((!profile?.id || profile.id === appData.profile?.id) && isCreator()) return true;
  return ["charge_com", "admin", "admin_auto", "rh", "assistant_rh"].includes(role);
}

function canWriteModule(pageId, profile = appData.profile) {
  if (pageId === "events") return canManageEvents(profile);
  if (pageId === "documents") {
    if (!canHoldDocumentShare(profile)) return false;
    const explicit = explicitModuleAccess(profile);
    if (explicit) return Boolean(explicit.documents?.write);
    return true;
  }
  if (pageId === "presence") {
    if (isCreator() && (!profile?.id || profile.id === appData.profile?.id)) return true;
    const explicit = explicitModuleAccess(profile);
    if (explicit) return Boolean(explicit.presence?.write);
    if (isAdministratorRole(profile?.role)) return true;
    return hasDirectionJob(profile);
  }
  if (isCreator()) return true;
  const explicit = explicitModuleAccess(profile);
  if (explicit) return Boolean(explicit[pageId]?.write);
  return legacyModuleWrite(profile?.role, pageId);
}

function canOpenAdmin() {
  if (isCreator() || isAdmin()) return true;
  const explicit = explicitModuleAccess(appData.profile);
  if (explicit) return Boolean(explicit.admin?.visible && explicit.admin?.read);
  return isHr();
}

function renderModuleAccessEditor(profile, options = {}) {
  const bulk = Boolean(options.bulk);
  const access = bulk ? moduleTemplateForRole("employee") : moduleAccessForForm(profile);
  const self = !bulk && Boolean(profile?.id && profile.id === session?.user?.id);
  const rows = MODULE_ACCESS.map((mod) => {
    const item = access[mod.id] || {};
    const lockVisible = mod.read === "always" || (self && mod.id === "admin");
    const lockRead = mod.read === "always" || (self && mod.id === "admin");
    const lockWrite = (self && mod.id === "admin")
      || (!bulk && mod.id === "documents" && !canHoldDocumentShare(profile));
    const visibleBox = `<input type="checkbox" name="access_visible_${mod.id}" ${item.visible || item.read ? "checked" : ""} ${lockVisible ? "disabled" : ""}>`;
    const readBox = `<input type="checkbox" name="access_read_${mod.id}" ${item.read ? "checked" : ""} ${lockRead ? "disabled" : ""}>`;
    const writeChecked = mod.id === "admin" && lockWrite ? true : Boolean(item.write);
    const writeBox = mod.write
      ? `<input type="checkbox" name="access_write_${mod.id}" ${writeChecked ? "checked" : ""} ${lockWrite ? "disabled" : ""}>`
      : "—";
    const hint = mod.write ? `<br><small>${escapeHtml(mod.write)}</small>` : "";
    return `<tr><td>${escapeHtml(mod.label)}${hint}</td><td>${visibleBox}</td><td>${readBox}</td><td>${writeBox}</td></tr>`;
  }).join("");
  return `
    <div class="module-access">
      <p class="hierarchy-meta">${bulk
        ? "Cochez Appliquer les droits pour enregistrer Visibilité / Lecture / Écriture sur le périmètre. Un rôle remplit d'abord ses droits, puis les cases restent modifiables. Décocher Visibilité retire l'onglet. Cocher Lecture ou Écriture affiche aussi l'onglet. Cocher Écriture coche aussi Lecture."
        : "Choisir un rôle applique automatiquement ses droits Visibilité / Lecture / Écriture. Les cases restent modifiables ensuite. Décocher Visibilité retire l'onglet. Cocher Lecture ou Écriture affiche aussi l'onglet. Cocher Écriture coche aussi Lecture."}</p>
      <div class="table-wrap">
        <table class="module-access-table">
          <thead><tr><th>Module</th><th>Visibilité</th><th>Lecture</th><th>Écriture</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </div>`;
}

function sanitizeAssignedModuleAccess(access, role, profile) {
  const next = {};
  MODULE_ACCESS.forEach((mod) => {
    const item = access?.[mod.id] || {};
    const write = Boolean(mod.write) && Boolean(item.write);
    const read = mod.read === "always" || write || Boolean(item.read);
    const visible = mod.read === "always" || read || Boolean(item.visible);
    next[mod.id] = { visible, read: visible && read, write: visible && write };
  });
  if (profile?.id && profile.id === session?.user?.id) {
    next.admin = { visible: true, read: true, write: true };
  }
  if (!canHoldDocumentShare({ role }) && next.documents) {
    next.documents = {
      visible: Boolean(next.documents.visible || next.documents.read),
      read: Boolean(next.documents.read),
      write: false
    };
  }
  return next;
}

function applyModuleAccessToForm(form, access) {
  if (!form || !access) return;
  MODULE_ACCESS.forEach((mod) => {
    const item = access[mod.id] || {};
    const visible = form.querySelector(`[name="access_visible_${mod.id}"]`);
    const read = form.querySelector(`[name="access_read_${mod.id}"]`);
    const write = form.querySelector(`[name="access_write_${mod.id}"]`);
    if (write && !write.disabled) write.checked = Boolean(item.write);
    if (read && !read.disabled) read.checked = Boolean(item.read || item.write);
    if (visible && !visible.disabled) visible.checked = Boolean(item.visible || item.read || item.write);
  });
}

let adminModuleAccessCustomized = false;


const pages = {
  home: ["Accueil", "Tout ce dont vous avez besoin, au même endroit."],
  pointeuse: ["Mon Quotidien Atlas", "Enregistrez vos arrivées et vos départs."],
  global: ["Rapport", "Synthèse des temps de travail : KPI, tendances, top retards."],
  journal: ["Journal", "Connexions et modifications des profils, du planning, des rôles, des onglets et de Canva."],
  leave: ["Congés", "Demandes, soldes, validations et justificatifs."],
  attestations: ["Demande RH", "Attestations et avance sur salaire."],
  documents: ["Documents partagés", "Documents mis à disposition par la RH."],
  planning: ["Planning", "Grille d'équipe, journal et écarts par département."],
  events: ["Événements", "Annonces, réunions et temps forts partagés par les administrateurs."],
  hierarchy: ["Hiérarchie", "Votre manager, votre équipe et l'organigramme."],
  presence: ["Présence direction", "Qui est présent, et sous quel statut."],
  plateau: ["Plateau", "Plan des étages et affectation des places."],
  bank: ["Informations bancaires", ""],
  "team-punches": ["Mon équipe", "Admin : tous les collaborateurs. Manager : toute sa hiérarchie (N-1, N-2, N-3…)."],
  reports: ["Rapports EDS", "Temps, absences, retards et export paie du 21 au 20."],
  admin: ["Administration", "Gestion des comptes et des accès."],
  creator: ["Studio créateur", "Contrôlez la visibilité des onglets par profil."],
  privacy: ["Mes données", "Consultez et exportez les informations vous concernant."]
};

const THEME_KEY = "humana-theme";
const MS_WELCOME_FLAG = "humana_ms_welcome";

function markMicrosoftWelcomePending() {
  try {
    sessionStorage.setItem(MS_WELCOME_FLAG, "1");
  } catch (_) {
    /* ignore */
  }
}

function maybeShowMicrosoftWelcome() {
  if (demoMode || portalMode || !session?.user || appData.error) return;
  try {
    if (sessionStorage.getItem(MS_WELCOME_FLAG) !== "1") return;
    sessionStorage.removeItem(MS_WELCOME_FLAG);
  } catch (_) {
    return;
  }
  showMicrosoftWelcomePopup();
}

function daylyxLockupMarkup(extraClass) {
  if (window.DaylyxMark && typeof window.DaylyxMark.html === "function") {
    return window.DaylyxMark.html(extraClass);
  }
  return `<div class="daylyx-lockup ${extraClass || ""} is-static" role="img" aria-label="Daylyx">Daylyx</div>`;
}

function showAuthBootScreen() {
  document.documentElement.classList.remove("daylyx-presenting");
  document.documentElement.classList.add("auth-booting");
  const bootScreen = document.getElementById("auth-boot-screen");
  if (bootScreen) {
    bootScreen.hidden = false;
    bootScreen.setAttribute("aria-hidden", "false");
    bootScreen.setAttribute("aria-busy", "true");
  }
  if (window.DaylyxMark) window.DaylyxMark.sync();
}

function hideAuthBootScreen() {
  const finish = () => {
    document.documentElement.classList.remove("auth-booting");
    const bootScreen = document.getElementById("auth-boot-screen");
    if (bootScreen) {
      bootScreen.hidden = true;
      bootScreen.setAttribute("aria-hidden", "true");
      bootScreen.setAttribute("aria-busy", "false");
    }
    try {
      sessionStorage.removeItem("humana_auth_boot");
    } catch (_) {
      /* ignore */
    }
  };
  if (!document.documentElement.classList.contains("auth-booting")) {
    finish();
    return;
  }
  if (window.DaylyxMark && typeof window.DaylyxMark.hideBootWithReveal === "function") {
    window.DaylyxMark.hideBootWithReveal(finish);
  } else {
    finish();
  }
}

function hasStoredSupabaseSession() {
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (!key || !key.includes("-auth-token")) continue;
      const value = localStorage.getItem(key);
      if (value && value.includes("access_token")) return true;
    }
  } catch (_) {
    /* ignore */
  }
  return false;
}

function shouldBootAuthenticatedUi() {
  if (isOAuthReturn()) return true;
  if (window.__pendingAuthSession) return true;
  try {
    if (sessionStorage.getItem("humana_auth_boot") === "1") return true;
  } catch (_) {
    /* ignore */
  }
  return hasStoredSupabaseSession();
}

function showMicrosoftWelcomePopup() {
  if (document.querySelector(".welcome-overlay")) return;

  const firstName = escapeHtml(getUserName().split(" ")[0] || "vous");
  const overlay = document.createElement("div");
  overlay.className = "welcome-overlay";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-labelledby", "welcome-title");
  overlay.innerHTML = `
    <div class="welcome-scene" aria-hidden="false">
      <div class="welcome-orb welcome-orb-1"></div>
      <div class="welcome-orb welcome-orb-2"></div>
      <article class="welcome-card">
        <div class="welcome-card-face">
          <div class="welcome-lockup">${daylyxLockupMarkup("is-compact is-static")}</div>
          <p class="welcome-eyebrow">Connexion réussie</p>
          <h2 id="welcome-title">${dayGreeting()}, <b>${firstName}</b></h2>
          <p class="welcome-text">Bienvenue sur Daylyx. Votre espace RH est prêt. Daylyx traite vos données de temps, d’absences et de paie pour votre employeur. <a href="/confidentialite">Politique de confidentialité</a></p>
          <button type="button" class="welcome-cta primary">Commencer</button>
        </div>
      </article>
    </div>`;

  const close = () => {
    if (overlay.classList.contains("is-closing")) return;
    overlay.classList.remove("is-visible");
    overlay.classList.add("is-closing");
    window.setTimeout(() => overlay.remove(), 520);
  };

  overlay.querySelector(".welcome-cta")?.addEventListener("click", close);
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) close();
  });

  const onKeyDown = (event) => {
    if (event.key === "Escape") {
      close();
      document.removeEventListener("keydown", onKeyDown);
    }
  };
  document.addEventListener("keydown", onKeyDown);

  document.body.appendChild(overlay);
  requestAnimationFrame(() => overlay.classList.add("is-visible"));
}

function getTheme() {
  return document.documentElement.getAttribute("data-theme") || "light";
}

function applyTheme(theme) {
  const next = theme === "dark" ? "dark" : "light";
  document.documentElement.setAttribute("data-theme", next);
  localStorage.setItem(THEME_KEY, next);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = next === "dark" ? "#0b1220" : "#022341";
}

function toggleTheme() {
  applyTheme(getTheme() === "dark" ? "light" : "dark");
}

function themeToggleMarkup() {
  return `<button type="button" class="theme-toggle" data-theme-toggle aria-label="Changer le thème">
    <span class="theme-toggle-track"><span class="theme-toggle-thumb"></span></span>
    <span class="theme-toggle-label" aria-hidden="true"></span>
  </button>`;
}

function bindThemeToggle() {
  document.querySelectorAll("[data-theme-toggle]").forEach((btn) => {
    if (btn.dataset.humanaBound) return;
    btn.dataset.humanaBound = "1";
    btn.addEventListener("click", toggleTheme);
  });
}

const navigation = [
  ["home", "Accueil"],
  ["pointeuse", "Mon Quotidien Atlas"],
  ["leave", "Congés"],
  ["attestations", "Demande RH"],
  ["documents", "Documents partagés"],
  ["planning", "Planning"],
  ["events", "Événements"],
  ["hierarchy", "Hiérarchie"]
];

const EVENT_TYPES = [
  { id: "general", label: "Annonce", icon: "📣" },
  { id: "meeting", label: "Réunion", icon: "🗓️" },
  { id: "celebration", label: "Célébration", icon: "🎉" },
  { id: "training", label: "Formation", icon: "🎓" },
  { id: "reminder", label: "Rappel", icon: "⏰" }
];

const EVENT_VISIBILITIES = [
  { id: "all", label: "Tous les collaborateurs" },
  { id: "managers", label: "Managers uniquement" },
  { id: "admins", label: "Administrateurs uniquement" }
];

const HR_DOCUMENTS_BUCKET = "hr-documents";
const EVENT_POSTERS_BUCKET = "event-posters";
const EVENT_POSTER_MAX_BYTES = 5 * 1024 * 1024;
const EVENT_POSTER_ACCEPTED_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
const HR_DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;
const PRIVATE_FILE_URL_TTL_SECONDS = 120;
const AUTO_CLOCK_OUT_REASON = "Déconnexion automatique";
const JOURNAL_META_FIELDS = [
  "connection_method",
  "operating_system",
  "browser_application",
  "ip_address",
  "network_type",
  "disconnect_reason"
];
const JOURNAL_COLUMNS = [
  { key: "sessionId", label: "ID_Session" },
  { key: "matricule", label: "Matricule" },
  { key: "name", label: "Nom_Collaborateur" },
  { key: "bu", label: "BU" },
  { key: "vacation", label: "Vacation" },
  { key: "dateIn", label: "Date_Connexion" },
  { key: "timeIn", label: "Heure_Connexion" },
  { key: "dateOut", label: "Date_Déconnexion" },
  { key: "timeOut", label: "Heure_Déconnexion" },
  { key: "duration", label: "Durée_Session" },
  { key: "status", label: "Statut_Connexion" },
  { key: "reason", label: "Raison_Déconnexion" }
];
const WORK_LOCATION_STORE_KEY = "workLocation";
const SHOW_WORK_LOCATION_UI = false;
const WORK_LOCATIONS = {
  onsite: "Sur site",
  remote: "Télétravail"
};

const ABSENCE_CODES = [
  { code: "Congés Payés", label: "Congés payés", key: "cp", group: "cp", attachment: false, grades: ["employee", "manager", "codir"] },
  { code: "Congés Payés Responsable Département", label: "Congés payés responsable département", key: "cp", group: "cp", attachment: false, grades: ["manager", "codir"] },
  { code: "Congés Payés Management", label: "Congés payés management", key: "cp", group: "cp", attachment: false, grades: ["codir"] },
  { code: "Récupération", label: "Récupération", key: "recup", group: "recup", attachment: false },
  { code: "Conge Maternite", label: "Congé maternité", key: "maternity", group: "family", attachment: true },
  { code: "Conges Paternite", label: "Congé paternité", key: "paternity", group: "family", attachment: true },
  { code: "Circoncision", label: "Circoncision", key: "special", group: "event", attachment: true },
  { code: "Décès 2 Jours", label: "Décès — 2 jours", key: "special", group: "event", attachment: true, fixedDays: 2 },
  { code: "Décès 3 Jours", label: "Décès — 3 jours", key: "special", group: "event", attachment: true, fixedDays: 3 },
  { code: "Mariage salarié", label: "Mariage du salarié", key: "special", group: "event", attachment: true },
  { code: "Opération conjoint / Enfant", label: "Opération du conjoint / enfant", key: "special", group: "event", attachment: true },
  { code: "Congé Sans Solde", label: "Congé sans solde", key: "unpaid", group: "unpaid", attachment: true },
  { code: "ABS JUSTTIFIER", label: "Absence justifiée", key: "justified", group: "admin", attachment: true },
  { code: "ABS INJUSTIFIER", label: "Absence injustifiée", key: "unjustified", group: "admin", attachment: false, adminOnly: true },
  { code: "Déplacement", label: "Déplacement", key: "travel", group: "work", attachment: false },
  { code: "RETARD", label: "Retard", key: "hours", group: "time", attachment: false, unit: "hours" },
  { code: "DEPART", label: "Départ anticipé", key: "hours", group: "time", attachment: false, unit: "hours" },
  { code: "MISE A PIED", label: "Mise à pied", key: "suspension", group: "admin", attachment: false, adminOnly: true }
];
const ABSENCE_GROUP_LABELS = {
  cp: "Congés payés",
  recup: "Récupération",
  family: "Familial",
  event: "Événements",
  unpaid: "Sans solde",
  admin: "Absences / mesures RH",
  work: "Déplacement",
  time: "Retard / départ"
};
const activityCategories = ["Production", "Réunion", "Formation", "Coaching", "Pause payée"];

const WORK_STATUSES = [
  { value: "production",  label: "Production",  color: "#1e3a8a" },
  { value: "reunion",     label: "Réunion",     color: "#7c3aed" },
  { value: "formation",   label: "Formation",   color: "#0891b2" },
  { value: "coaching",    label: "Coaching",     color: "#059669" },
  { value: "break",       label: "Break",       color: "#ea580c" }
];

function getCurrentWorkStatus() {
  try { return sessionStorage.getItem("humana_work_status") || "production"; } catch (_) { return "production"; }
}

function setCurrentWorkStatus(value) {
  const next = WORK_STATUSES.some((status) => status.value === value) ? value : "production";
  try { sessionStorage.setItem("humana_work_status", next); } catch (_) { /* ignore */ }
  return next;
}

function canChangeWorkStatus() {
  return Boolean(getClockState().isWorking);
}

function pctN(value) {
  return Math.max(0, Math.min(100, Math.round(Number.parseFloat(String(value)) || 0)));
}

function pctProps(map) {
  return Object.entries(map).map(([key, value]) => `data-${key}="${pctN(value)}"`).join(" ");
}

function workStatusDef(value) {
  return WORK_STATUSES.find((s) => s.value === value) || WORK_STATUSES[0];
}

function topbarTimelineMarkup() {
  return `<span class="dtl-elapsed" data-elapsed-clock aria-label="Temps écoulé">${formatElapsedHms(getTodayElapsedMs())}</span>`;
}

function workStatusPickerMarkup() {
  const enabled = canChangeWorkStatus();
  const current = workStatusDef(enabled ? getCurrentWorkStatus() : "production");
  const options = WORK_STATUSES.map((s) =>
    `<option value="${s.value}" ${s.value === current.value ? "selected" : ""}>${s.label}</option>`
  ).join("");
  const title = enabled
    ? "Production démarre à J'arrive et s'arrête à Je pars. Les autres statuts s'intercalent pendant le service."
    : "Le statut Production démarre lorsque vous cliquez sur J'arrive.";
  return `<div class="work-status-picker${enabled ? "" : " is-disabled"}" title="${escapeHtml(title)}">
    <span class="work-status-dot work-status-dot--${current.value}"></span>
    <select id="work-status-select" aria-label="Statut de travail"${enabled ? "" : " disabled"}>${options}</select>
  </div>`;
}

function bindWorkStatusPicker() {
  const select = document.getElementById("work-status-select");
  if (!select || select.dataset.humanaBound) return;
  select.dataset.humanaBound = "1";
  select.addEventListener("change", () => {
    const newStatus = select.value;
    const oldStatus = getCurrentWorkStatus();
    if (!canChangeWorkStatus()) {
      select.value = "production";
      return;
    }
    if (newStatus === oldStatus) return;
    withAction(async () => {
      setCurrentWorkStatus(newStatus);
      switchStatusClock(newStatus);
      const punchData = {
        type: "status_change",
        time: new Date().toISOString(),
        workStatus: newStatus,
        prevWorkStatus: oldStatus
      };
      if (usesDatabase()) {
        await insertTimePunch({
          user_id: session.user.id,
          punch_type: "status_change",
          punched_at: punchData.time,
          work_status: newStatus
        });
        appData.punches = [...(appData.punches || []), {
          user_id: session.user.id,
          punch_type: "status_change",
          punched_at: punchData.time,
          work_status: newStatus
        }];
      } else {
        const punches = loadStore("punches", []);
        punches.push(punchData);
        saveStore("punches", punches);
      }
    });
  });
}
const PUNCH_CORRECTION_QUOTA = 3;
const PUNCH_KIND_OPTIONS = [
  { value: "in", label: "Début de service (entrée)" },
  { value: "break_start", label: "Début de pause" },
  { value: "break_end", label: "Fin de pause (reprise)" },
  { value: "out", label: "Fin de service (sortie)" }
];
const PUNCH_CORRECTION_FIELDS = ["punch_kind", "reviewed_by", "reviewed_at"];
const SHIFT_PRESETS = {
  h7: {
    code: "h7",
    label: "07h–17h",
    start: "07:00",
    end: "17:00",
    lunchMin: 60,
    lunchFrom: "12:00",
    lunchTo: "14:00",
    plannedHours: 9,
    lateAfter: "07:15",
    earliestEnd: "17:00"
  },
  h8: {
    code: "h8",
    label: "08h–18h",
    start: "08:00",
    end: "18:00",
    lunchMin: 60,
    lunchFrom: "12:00",
    lunchTo: "14:00",
    plannedHours: 9,
    lateAfter: "08:15",
    earliestEnd: "18:00"
  },
  cs: {
    code: "cs",
    label: "CS · 08h–17h",
    start: "08:00",
    end: "17:00",
    lunchMin: 60,
    lunchFrom: "12:00",
    lunchTo: "14:00",
    plannedHours: 8,
    lateAfter: "08:15",
    earliestEnd: "17:00"
  },
  ces: {
    code: "ces",
    label: "CES · 08h–17h",
    start: "08:00",
    end: "17:00",
    lunchMin: 60,
    lunchFrom: "12:00",
    lunchTo: "14:00",
    plannedHours: 8,
    lateAfter: "08:15",
    earliestEnd: "17:00"
  },
  rnd: {
    code: "rnd",
    label: "R&D · arrivée 08h–09h",
    start: "08:00",
    end: "18:00",
    lunchMin: 60,
    lunchFrom: "12:00",
    lunchTo: "14:00",
    plannedHours: 8,
    delayAfter: "09:00",
    lateAfter: "09:00",
    earliestEnd: "18:00",
    flexible: true,
    flexArrival: true
  },
  adm: {
    code: "adm",
    label: "Administration / RH · 8h",
    start: "08:00",
    end: "18:00",
    lunchMin: 60,
    lunchFrom: "12:00",
    lunchTo: "14:00",
    plannedHours: 8,
    delayAfter: "09:00",
    lateAfter: "09:00",
    earliestEnd: "18:00",
    flexArrival: true
  }
};
const COMPANY_TIMEZONES = [
  { id: "GMT+1", label: "GMT+1 (UTC+1)", offsetMinutes: 60 },
  { id: "GMT", label: "GMT (UTC)", offsetMinutes: 0 }
];
const SHIFT_DEPT_META = [
  { code: "cs", name: "CS" },
  { code: "ces", name: "CES" },
  { code: "rnd", name: "R&D" },
  { code: "adm", name: "Administration / RH" }
];
const TIMELINE_LIMITS_MIN = [7 * 60, 17 * 60];

function normalizeHhmm(value, fallback = "08:00") {
  const match = String(value || "").trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return fallback;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes) || hours > 23 || minutes > 59) {
    return fallback;
  }
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

function hhmmToLabel(value) {
  const [hours, minutes] = normalizeHhmm(value).split(":");
  return minutes === "00" ? `${hours}h` : `${hours}h${minutes}`;
}

function defaultShiftHours() {
  return {
    cs: { start: SHIFT_PRESETS.cs.start, end: SHIFT_PRESETS.cs.end },
    ces: { start: SHIFT_PRESETS.ces.start, end: SHIFT_PRESETS.ces.end },
    rnd: { start: SHIFT_PRESETS.rnd.start, end: SHIFT_PRESETS.rnd.end },
    adm: { start: SHIFT_PRESETS.adm.start, end: SHIFT_PRESETS.adm.end }
  };
}

function normalizeShiftHours(raw) {
  const source = raw && typeof raw === "object" ? raw : {};
  const defaults = defaultShiftHours();
  const next = {};
  SHIFT_DEPT_META.forEach(({ code }) => {
    const row = source[code] && typeof source[code] === "object" ? source[code] : {};
    let start = normalizeHhmm(row.start, defaults[code].start);
    let end = normalizeHhmm(row.end, defaults[code].end);
    if (code === "rnd" && start === "09:00") start = "08:00";
    if (code === "adm" && end === "17:00") end = "18:00";
    next[code] = { start, end };
  });
  return next;
}

function getCompanyTimezoneId() {
  return appData.companyTimezone === "GMT" ? "GMT" : "GMT+1";
}

function getCompanyOffsetMinutes() {
  const found = COMPANY_TIMEZONES.find((entry) => entry.id === getCompanyTimezoneId());
  return found ? found.offsetMinutes : 60;
}

function toCompanyCivil(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  const shifted = new Date(date.getTime() + getCompanyOffsetMinutes() * 60000);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth(),
    day: shifted.getUTCDate(),
    hours: shifted.getUTCHours(),
    minutes: shifted.getUTCMinutes(),
    seconds: shifted.getUTCSeconds()
  };
}

function companyDateKey(value = new Date()) {
  const civil = toCompanyCivil(value);
  return `${civil.year}-${String(civil.month + 1).padStart(2, "0")}-${String(civil.day).padStart(2, "0")}`;
}

function companyMonthDay(dayOffset = 0) {
  const civil = toCompanyCivil(new Date());
  const shifted = new Date(Date.UTC(civil.year, civil.month, civil.day + dayOffset));
  return `${String(shifted.getUTCMonth() + 1).padStart(2, "0")}-${String(shifted.getUTCDate()).padStart(2, "0")}`;
}

function nameInitial(value) {
  const text = String(value || "").trim();
  if (!text || text === "—") return "";
  return Array.from(text)[0].toLocaleUpperCase("fr-FR");
}

function birthdayInitials(fullName) {
  const name = splitCollaboratorName(fullName);
  const letters = `${nameInitial(name.nom)}${nameInitial(name.prenom)}`;
  return letters || "?";
}

function collectBirthdayGroups() {
  const today = [];
  const tomorrow = [];
  const push = (fullName, slot) => {
    const name = String(fullName || "").trim();
    if (!name) return;
    (slot === "tomorrow" ? tomorrow : today).push(name);
  };
  if (usesDatabase()) {
    (appData.birthdays || []).forEach((row) => push(row.full_name, row.slot));
  } else {
    const todayKey = companyMonthDay(0);
    const tomorrowKey = companyMonthDay(1);
    (appData.orgProfiles || []).forEach((profile) => {
      if (profile.employment_status === "departed") return;
      const monthDay = String(profile.birth_date || "").slice(5, 10);
      if (monthDay === todayKey) push(profile.full_name, "today");
      else if (monthDay === tomorrowKey) push(profile.full_name, "tomorrow");
    });
  }
  const sortNames = (list) => list.sort((left, right) => left.localeCompare(right, "fr"));
  return { today: sortNames(today), tomorrow: sortNames(tomorrow) };
}

function companyMinutesOfDay(value = new Date()) {
  const civil = toCompanyCivil(value);
  return civil.hours * 60 + civil.minutes + civil.seconds / 60;
}

function formatShiftRange(start, end) {
  return `${hhmmToLabel(start)}–${hhmmToLabel(end)}`;
}

let configuredShiftHoursMemo = { ref: null, hours: null };

function getConfiguredShiftHours() {
  if (configuredShiftHoursMemo.ref === appData.shiftHours && configuredShiftHoursMemo.hours) {
    return configuredShiftHoursMemo.hours;
  }
  const hours = normalizeShiftHours(appData.shiftHours);
  configuredShiftHoursMemo = { ref: appData.shiftHours, hours };
  return hours;
}

function shiftArrivalLimit(shift) {
  return normalizeHhmm(shift?.delayAfter || shift?.start, "08:00");
}

function shiftArrivalLimitMin(shift) {
  return minutesFromHhmm(shiftArrivalLimit(shift));
}

function shiftArrivalWindowLabel(shift) {
  const limit = shiftArrivalLimit(shift);
  if (shift?.flexArrival && shift.start && shift.start !== limit) {
    return `${shift.start}–${limit}`;
  }
  return limit;
}

let shiftPresetMemo = { hoursRef: null, byCode: new Map() };

function resolveShiftPreset(code) {
  const key = String(code || "").toLowerCase();
  const hours = getConfiguredShiftHours();
  if (shiftPresetMemo.hoursRef !== hours) {
    shiftPresetMemo = { hoursRef: hours, byCode: new Map() };
  }
  if (shiftPresetMemo.byCode.has(key)) return { ...shiftPresetMemo.byCode.get(key) };
  const base = SHIFT_PRESETS[key] || SHIFT_PRESETS.cs;
  const configured = hours[base.code] || { start: base.start, end: base.end };
  const flexArrival = Boolean(base.flexArrival);
  let start = configured.start || base.start;
  if (flexArrival && base.code === "rnd" && start === "09:00") start = "08:00";
  let end = configured.end || base.end;
  if (flexArrival && base.code === "adm" && end === "17:00") end = "18:00";
  const startMin = minutesFromHhmm(start);
  const endMin = minutesFromHhmm(end);
  const lunchMin = Number(base.lunchMin) || 60;
  const span = Math.max(0, endMin - startMin);
  const plannedHours = flexArrival
    ? (Number(base.plannedHours) || 8)
    : Math.max(0, (span - lunchMin) / 60);
  const delayAfter = flexArrival ? (base.delayAfter || "09:00") : start;
  const lateAfterMin = flexArrival ? minutesFromHhmm(delayAfter) : startMin + 15;
  const lateAfter = `${String(Math.floor(lateAfterMin / 60) % 24).padStart(2, "0")}:${String(lateAfterMin % 60).padStart(2, "0")}`;
  const deptName = (SHIFT_DEPT_META.find((entry) => entry.code === base.code) || {}).name || base.code.toUpperCase();
  const preset = {
    ...base,
    start,
    end,
    plannedHours,
    delayAfter,
    lateAfter,
    earliestEnd: end,
    flexArrival,
    label: base.code === "adm"
      ? `${deptName} · arrivée ${formatShiftRange(start, delayAfter)} · ${plannedHours}h`
      : flexArrival
        ? `${deptName} · arrivée ${formatShiftRange(start, delayAfter)} · ${plannedHours}h`
        : `${deptName} · ${formatShiftRange(start, end)}`
  };
  shiftPresetMemo.byCode.set(key, preset);
  return { ...preset };
}

const VACATION_CODES = ["cs", "ces", "rnd", "adm"];

function normalizeVacationCodes(value, fallback = "cs") {
  const raw = Array.isArray(value)
    ? value
    : String(value || "").split(/[,;\s]+/);
  const codes = [...new Set(raw
    .map((item) => String(item || "").trim().toLowerCase())
    .filter((code) => VACATION_CODES.includes(code)))];
  if (codes.length) return codes;
  const next = String(fallback || "cs").trim().toLowerCase();
  return [VACATION_CODES.includes(next) ? next : "cs"];
}

function profileVacationCodes(profile) {
  return normalizeVacationCodes(profile?.vacation_codes, profile?.shift_code || planningDeptOf(profile || {}));
}

function profileUsesMultiVacation(profile, role = profile?.role) {
  const nextRole = String(role || "").toLowerCase();
  return nextRole === "manager" || nextRole === "traffic" || isResourceManagerProfile(profile);
}

function primaryVacationCode(codes, current) {
  const list = normalizeVacationCodes(codes, current);
  const keep = String(current || "").trim().toLowerCase();
  return list.includes(keep) ? keep : list[0];
}

function vacationCodesLabel(profile) {
  return profileVacationCodes(profile).map((code) => adminShiftLabel(code)).join(" · ");
}

function renderVacationPills(profile) {
  return profileVacationCodes(profile).map((code) => (
    `<span class="admin-shift-pill admin-shift-pill--${escapeHtml(code)}">${escapeHtml(adminShiftLabel(code))}</span>`
  )).join(" ");
}

function renderAdminVacationFields(editing) {
  const codes = profileVacationCodes(editing || { shift_code: "cs" });
  const multi = profileUsesMultiVacation(editing || {});
  return `
    <div data-vacation-single${multi ? " hidden" : ""}>
      <label>
        Vacation
        <select name="shift_code"${multi ? " disabled" : ""}>
          ${shiftSelectOptions(codes[0] || "cs")}
        </select>
      </label>
    </div>
    <div data-vacation-multi${multi ? "" : " hidden"}>
      <p class="admin-vacation-label">Vacation</p>
      <div class="vacation-multi" role="group" aria-label="Vacations">
        ${SHIFT_DEPT_META.map(({ code, name }) => `
          <label class="vacation-multi__item">
            <input type="checkbox" name="vacation_codes" value="${code}"${codes.includes(code) ? " checked" : ""}>
            ${escapeHtml(name)}
          </label>`).join("")}
      </div>
      <p class="hierarchy-meta">Cochez plusieurs vacations si ce manager, traffic manager ou resource manager couvre par exemple CS et CES.</p>
    </div>`;
}

function syncAdminVacationFields(form) {
  if (!form) return;
  const role = String(form.querySelector("[name='role']")?.value || "");
  const profileId = String(form.querySelector("[name='profile_id']")?.value || "");
  const inviteId = String(form.querySelector("[name='invite_id']")?.value || "");
  const profile = (appData.orgProfiles || []).find((item) => item.id === profileId)
    || (appData.pendingInvites || []).find((item) => item.id === inviteId)
    || {};
  const multi = profileUsesMultiVacation(profile, role);
  const single = form.querySelector("[data-vacation-single]");
  const group = form.querySelector("[data-vacation-multi]");
  const select = form.querySelector("[name='shift_code']");
  if (single) single.hidden = multi;
  if (group) group.hidden = !multi;
  if (select) select.disabled = multi;
}

function readAdminVacationPayload(data, role, existing) {
  const multi = profileUsesMultiVacation(existing || { role }, role);
  const selected = multi
    ? normalizeVacationCodes(data.getAll("vacation_codes"), existing?.shift_code || "cs")
    : normalizeVacationCodes([data.get("shift_code")], existing?.shift_code || "cs");
  if (multi && !data.getAll("vacation_codes").length) {
    throw new Error("Cochez au moins une vacation.");
  }
  const shift = primaryVacationCode(selected, existing?.shift_code);
  return {
    shift_code: shift,
    vacation_codes: multi ? selected : [shift]
  };
}

function shiftSelectOptions(selected) {
  const current = String(selected || "cs").toLowerCase();
  return SHIFT_DEPT_META.map(({ code }) => {
    const shift = resolveShiftPreset(code);
    const isSelected = current === code ? " selected" : "";
    return `<option value="${code}"${isSelected}>${escapeHtml(shift.label)}</option>`;
  }).join("");
}
const FR_HOLIDAYS_2026 = ["2026-01-01", "2026-04-06", "2026-05-01", "2026-05-08", "2026-05-14", "2026-05-25", "2026-07-14", "2026-08-15", "2026-11-01", "2026-11-11", "2026-12-25"];
const MA_HOLIDAYS_2026 = ["2026-01-01", "2026-01-11", "2026-05-01", "2026-07-30", "2026-08-14", "2026-08-20", "2026-08-21", "2026-11-06", "2026-11-18"];
const FR_HOLIDAYS_2027 = ["2027-01-01", "2027-03-29", "2027-05-01", "2027-05-06", "2027-05-08", "2027-05-17", "2027-07-14", "2027-08-15", "2027-11-01", "2027-11-11", "2027-12-25"];
const MA_HOLIDAYS_2027 = ["2027-01-01", "2027-01-11", "2027-05-01", "2027-07-30", "2027-08-14", "2027-08-20", "2027-08-21", "2027-11-06", "2027-11-18"];
const FR_HOLIDAYS = [...FR_HOLIDAYS_2026, ...FR_HOLIDAYS_2027];
const MA_HOLIDAYS = [...MA_HOLIDAYS_2026, ...MA_HOLIDAYS_2027];
const RAMADAN_2026 = { start: "2026-02-18", end: "2026-03-19" };
const LEAVE_ACCRUAL = { employee: 1.5, manager: 2, codir: 2.5 };
const ATTESTATION_COOLDOWN_MONTHS = 3;
const ATTESTATION_TYPE_LIMIT = 1;
const attestationTypes = [
  "Attestation de travail",
  "Attestation de salaire",
  "Domiciliation de salaire",
  "Attestation de titularisation",
  "Attestation de déclaration de salaire annuel",
  "Bulletins de paie cachetés"
];
const OTHER_REQUEST_CUSTOM = "Autres";
const otherRequestTypes = [
  "Assurances",
  "Transport",
  "Retraite",
  "Salaire",
  "BP",
  OTHER_REQUEST_CUSTOM
];
const LEGACY_OTHER_REQUEST_TYPES = [
  "Réclamation",
  "Info assurance",
  "Réclamation assurance",
  "Autre"
];

function isOtherHrType(type) {
  const value = String(type || "").trim();
  if (!value) return false;
  if (otherRequestTypes.includes(value)) return true;
  if (LEGACY_OTHER_REQUEST_TYPES.includes(value)) return true;
  return /^autres?(\s|:|$)/i.test(value);
}

function hrKindLabel(request) {
  if (request?.kind === "advance") {
    const kind = request.advanceKind === "exceptionnelle" ? "Exceptionnelle" : request.advanceKind === "normale" ? "Standard" : "";
    return kind ? `Avance ${kind.toLowerCase()}` : "Avance sur salaire";
  }
  if (request?.kind === "other") return "Autre demande";
  return "Attestation";
}

const avatarColors = ["violet", "blue", "orange", "green", "pink"];

function avatar(initials, color = "violet", extraClass = "") {
  const classes = ["avatar", color, extraClass].filter(Boolean).join(" ");
  return `<span class="${classes}">${escapeHtml(initials)}</span>`;
}

function profileInitials(name) {
  return (name || "CO").split(" ").map((part) => part[0]).slice(0, 2).join("").toUpperCase();
}

function avatarForProfile(profile, index = 0, extraClass = "") {
  return avatar(profileInitials(profile.full_name), avatarColors[index % avatarColors.length], extraClass);
}

function profileRoleLabel(profile) {
  const parts = [];
  if (profile.department) parts.push(profile.department);
  if (roleLabels[profile.role]) parts.push(roleLabels[profile.role]);
  return parts.join(" · ");
}

function renderProfilePyramidCard(profile, index, options = {}) {
  const {
    isMe = false,
    hasTeam = false,
    teamCount = 0,
    toggleId = "",
    collapsed = false
  } = options;
  const roleLabel = profileRoleLabel(profile);
  const expandControl = toggleId && hasTeam
    ? `<button type="button" class="org-expand" data-org-toggle="${toggleId}" aria-expanded="${!collapsed}" aria-label="Afficher ou masquer l'équipe de ${escapeHtml(profile.full_name || "ce manager")}">
        <span class="org-team-count">${teamCount}</span>
        <span class="org-toggle-icon" aria-hidden="true"></span>
      </button>`
    : hasTeam
      ? `<span class="org-team-count org-team-count-static">${teamCount}</span>`
      : "";

  return `
    <article class="org-pyramid-card ${isMe ? "is-me" : ""} ${hasTeam ? "has-team" : ""}">
      <div class="org-card-avatar">
        ${avatarForProfile(profile, index, "org-avatar")}
      </div>
      <div class="org-card-info">
        <strong>${escapeHtml(profile.full_name || "Sans nom")}</strong>
        <span>${escapeHtml(profile.job_title || "Collaborateur")}</span>
        ${roleLabel ? `<small>${escapeHtml(roleLabel)}</small>` : ""}
      </div>
      ${expandControl}
    </article>`;
}

function badge(value) {
  const normalized = String(value || "").toLowerCase();
  const isDone = normalized.includes("approuv") || normalized.includes("pret") || normalized.includes("termine")
    || normalized.includes("confirm") || normalized.includes("rectif")
    || normalized === "validé" || normalized.startsWith("validé");
  const isPending = normalized.includes("a valider") || normalized.includes("à valider")
    || normalized.includes("prise en charge") || normalized.includes("cours") || normalized.includes("attente");
  const tone = isDone ? "success" : isPending ? "warning" : "neutral";
  const displayValue = String(value || "")
    .replace(/^A valider\b/, "À valider")
    .replace(/^Approuve\b/, "Approuvé")
    .replace(/^Refuse\b/, "Refusé")
    .replace(/^Confirme\b/, "Confirmé")
    .replace(/^Rectifie\b/, "Rectifié");
  return `<span class="badge ${tone}">${escapeHtml(displayValue)}</span>`;
}

const cardHeading = (title, action = "") =>
  action
    ? `<div class="card-heading"><h3>${title}</h3><button type="button">${action}</button></div>`
    : `<div class="card-heading"><h3>${title}</h3></div>`;

function usesDatabase() {
  return Boolean(supabaseClient && session?.user?.id && !demoMode);
}

function isCreator() {
  if (appData.profile?.role === "creator") return true;
  const email = session?.user?.email?.toLowerCase();
  return Boolean(email && getStudioCreatorEmails().includes(email));
}

function isAdministratorRole(role) {
  return role === "admin" || role === "admin_auto" || role === "creator";
}

function isAutoValidationRole(role = appData.profile?.role) {
  return role === "admin_auto";
}

function isAdmin() {
  return isAdministratorRole(appData.profile?.role);
}

function isRhRole(role) {
  const value = String(role || "").toLowerCase();
  return value === "rh" || value === "assistant_rh" || value === "admin" || value === "admin_auto" || value === "creator";
}

function isHr() {
  return isRhRole(appData.profile?.role);
}

function hasOrgWideAccess() {
  return isAdmin() || isHr();
}

function isResourceManagerProfile(profile = appData.profile) {
  const text = `${profile?.job_title || ""} ${profile?.job_profile || ""} ${profile?.job_family || ""}`
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  return /(resource|ressource)/.test(text) && /(manager|responsable)/.test(text);
}

function isPlanningVacationLead() {
  const role = String(appData.profile?.role || "").toLowerCase();
  return role === "traffic" || isResourceManagerProfile();
}

function getStudioCreatorEmails() {
  return (appData.studioCreators || [])
    .map((email) => String(email || "").trim().toLowerCase())
    .filter(Boolean);
}

function normalizeStudioCreators(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((email) => String(email || "").trim().toLowerCase()).filter(Boolean))];
}

function isStudioCreatorEmail(email) {
  const normalized = String(email || "").trim().toLowerCase();
  return Boolean(normalized && getStudioCreatorEmails().includes(normalized));
}

function renderUserRolePills() {
  const pills = [];
  const role = appData.profile?.role;
  if (role === "assistant_rh") pills.push(`<span class="admin-pill">Assistant RH</span>`);
  else if (role === "rh" || (isHr() && !isAdmin() && !isCreator())) {
    pills.push(`<span class="admin-pill">RH</span>`);
  }
  if (role === "charge_com") pills.push(`<span class="admin-pill">Chargé de com</span>`);
  if (role === "support") pills.push(`<span class="admin-pill">Support</span>`);
  if (role === "traffic") pills.push(`<span class="admin-pill">Traffic manager</span>`);
  if (role === "manager") pills.push(`<span class="admin-pill">Manager</span>`);
  if (isAdmin()) pills.push(`<span class="admin-pill">Admin</span>`);
  if (isCreator()) pills.push(`<span class="creator-pill">Créateur</span>`);
  return pills.join("");
}

function getNavAudienceRole() {
  return navKeyForRole(appData.profile?.role, hasDirectReports());
}

function normalizeNavVisibility(raw) {
  const defaults = getDefaultNavVisibility();
  const base = {};
  NAV_VISIBILITY_PAGES.forEach(({ id }) => {
    const stored = raw?.[id] || {};
    base[id] = {};
    NAV_VISIBILITY_AUDIENCES.forEach(({ id: key }) => {
      const parent = NAV_ROLE_FALLBACK[key];
      const ownDefault = Object.prototype.hasOwnProperty.call(defaults[id] || {}, key);
      if (typeof stored[key] === "boolean") base[id][key] = stored[key];
      else if (ownDefault) base[id][key] = defaults[id][key] !== false;
      else if (parent && typeof stored[parent] === "boolean") base[id][key] = stored[parent];
      else base[id][key] = defaults[id]?.[parent || key] !== false;
    });
  });
  base.reports.employee = false;
  return base;
}

function getNavVisibility() {
  return normalizeNavVisibility(appData.navVisibility);
}

function hasFirstLoginTabs() {
  if (explicitModuleAccess(appData.profile)) return false;
  if (appData.profile?.tabs_unlocked !== false) return false;
  if (isCreator() || isAdmin()) return false;
  return true;
}

function isNavPageVisible(pageId) {
  if (hasFirstLoginTabs()) return pageId === "home" || pageId === "pointeuse";
  if (!NAV_VISIBILITY_PAGES.some((page) => page.id === pageId)) return true;
  if (isCreator()) return true;
  const explicit = explicitModuleAccess(appData.profile);
  if (explicit && explicit[pageId]) return Boolean(explicit[pageId].visible);
  if (!usesDatabase() && !demoMode) return true;
  const audience = getNavAudienceRole();
  return getNavVisibility()[pageId]?.[audience] !== false;
}

async function loadNavVisibility() {
  if (!usesDatabase()) {
    appData.navVisibility = normalizeNavVisibility(loadStore("navVisibility", null));
    return;
  }

  const { data, error } = await supabaseClient
    .from("app_settings")
    .select("value")
    .eq("key", "nav_visibility")
    .maybeSingle();

  if (error) {
    if (error.message.includes("does not exist") || error.message.includes("app_settings")) {
      appData.navVisibility = getDefaultNavVisibility();
      return;
    }
    throw error;
  }

  appData.navVisibility = normalizeNavVisibility(data?.value || null);
}

async function saveNavVisibility(settings) {
  if (usesDatabase() && !isCreator()) {
    throw new Error("Seul un créateur peut modifier la visibilité des onglets.");
  }
  const normalized = normalizeNavVisibility(settings);
  if (!usesDatabase()) {
    saveStore("navVisibility", normalized);
    appData.navVisibility = normalized;
    recordLocalAudit("settings.tabs", "Visibilité des onglets mise à jour");
    return;
  }

  const { error } = await supabaseClient
    .from("app_settings")
    .upsert({ key: "nav_visibility", value: normalized }, { onConflict: "key" });
  if (error) throw error;
  appData.navVisibility = normalized;
}

async function loadPlateauPlan() {
  if (!usesDatabase()) return loadStore("plateauPlan", null);
  const { data, error } = await supabaseClient
    .from("app_settings")
    .select("value")
    .eq("key", "plateau_plan")
    .maybeSingle();
  if (error) return null;
  const value = data?.value;
  return value && typeof value === "object" ? value : null;
}

async function savePlateauPlan(plan) {
  if (!isAdmin()) throw new Error("Seul un administrateur peut affecter les places.");
  if (!usesDatabase()) {
    saveStore("plateauPlan", plan);
    return;
  }
  const { error } = await supabaseClient
    .from("app_settings")
    .upsert({ key: "plateau_plan", value: plan }, { onConflict: "key" });
  if (error) throw error;
}

async function loadStudioCreators() {
  if (!usesDatabase()) {
    appData.studioCreators = normalizeStudioCreators(loadStore("studioCreators", []));
    return;
  }

  const { data, error } = await supabaseClient
    .from("app_settings")
    .select("value")
    .eq("key", "studio_creators")
    .maybeSingle();

  if (error) {
    if (error.message.includes("does not exist") || error.message.includes("app_settings")) {
      appData.studioCreators = [];
      return;
    }
    throw error;
  }

  appData.studioCreators = normalizeStudioCreators(data?.value || []);
}

async function saveStudioCreators(emails) {
  if (usesDatabase() && !isCreator()) {
    throw new Error("Seul un créateur peut modifier les comptes créateur.");
  }
  const normalized = normalizeStudioCreators(emails);
  if (!usesDatabase()) {
    saveStore("studioCreators", normalized);
    appData.studioCreators = normalized;
    recordLocalAudit("settings.studio", "Comptes créateur mis à jour");
    return;
  }

  const { error } = await supabaseClient
    .from("app_settings")
    .upsert({ key: "studio_creators", value: normalized }, { onConflict: "key" });
  if (error) throw error;
  appData.studioCreators = normalized;
}

async function loadIbiOperators() {
  if (!usesDatabase()) {
    appData.ibiOperators = normalizeIbiOperators(loadStore("ibiOperators", []));
    appData.ibiAllowed = false;
    return;
  }
  if (!(isAdmin() || isCreator())) {
    appData.ibiOperators = [];
    try {
      const { data, error } = await supabaseClient.rpc("ibi_access", {});
      appData.ibiAllowed = !error && Boolean(data?.allowed);
    } catch (_) {
      appData.ibiAllowed = false;
    }
    return;
  }
  const { data, error } = await supabaseClient
    .from("app_settings")
    .select("value")
    .eq("key", "ibi_operators")
    .maybeSingle();
  appData.ibiAllowed = false;
  if (error) {
    appData.ibiOperators = [];
    return;
  }
  appData.ibiOperators = normalizeIbiOperators(data?.value || []);
}

async function saveIbiOperators(emails) {
  if (usesDatabase() && !isCreator()) {
    throw new Error("Seul un créateur peut désigner les accès IBI.");
  }
  const normalized = normalizeIbiOperators(emails);
  if (!usesDatabase()) {
    saveStore("ibiOperators", normalized);
    appData.ibiOperators = normalized;
    appData.ibiAllowed = false;
    recordLocalAudit("settings.canva", "Accès Canva mis à jour");
    return;
  }
  const { error } = await supabaseClient
    .from("app_settings")
    .upsert({ key: "ibi_operators", value: normalized }, { onConflict: "key" });
  if (error) throw error;
  appData.ibiOperators = normalized;
  appData.ibiAllowed = false;
}

async function loadGtaSettings() {
  const fallbackTimezone = "GMT+1";
  const fallbackHours = defaultShiftHours();
  if (!usesDatabase()) {
    appData.companyTimezone = loadStore("companyTimezone", fallbackTimezone) === "GMT" ? "GMT" : "GMT+1";
    appData.shiftHours = normalizeShiftHours(loadStore("shiftHours", fallbackHours));
    return;
  }

  const { data, error } = await supabaseClient
    .from("app_settings")
    .select("key, value")
    .in("key", ["company_timezone", "gta_shifts"]);

  if (error) {
    if (error.message.includes("does not exist") || error.message.includes("app_settings")) {
      appData.companyTimezone = fallbackTimezone;
      appData.shiftHours = fallbackHours;
    return;
  }
    throw error;
  }

  const rows = data || [];
  const timezoneRow = rows.find((row) => row.key === "company_timezone");
  const shiftsRow = rows.find((row) => row.key === "gta_shifts");
  const timezoneValue = typeof timezoneRow?.value === "string"
    ? timezoneRow.value
    : timezoneRow?.value?.id || timezoneRow?.value?.timezone;
  appData.companyTimezone = timezoneValue === "GMT" ? "GMT" : "GMT+1";
  appData.shiftHours = normalizeShiftHours(shiftsRow?.value);
}

async function saveGtaSettings({ timezone, shiftHours }) {
  if (!isAdmin()) {
    throw new Error("Seul un administrateur peut modifier le paramétrage GTA.");
  }
  const nextTimezone = timezone === "GMT" ? "GMT" : "GMT+1";
  const nextHours = normalizeShiftHours(shiftHours);
  if (!usesDatabase()) {
    saveStore("companyTimezone", nextTimezone);
    saveStore("shiftHours", nextHours);
    appData.companyTimezone = nextTimezone;
    appData.shiftHours = nextHours;
    return;
  }

  const { error: timezoneError } = await supabaseClient
    .from("app_settings")
    .upsert({ key: "company_timezone", value: nextTimezone }, { onConflict: "key" });
  if (timezoneError) throw timezoneError;
  const { error: hoursError } = await supabaseClient
    .from("app_settings")
    .upsert({ key: "gta_shifts", value: nextHours }, { onConflict: "key" });
  if (hoursError) throw hoursError;
  appData.companyTimezone = nextTimezone;
  appData.shiftHours = nextHours;
}

function ensureAccessiblePage() {
  if (canAccessPage(currentPage)) return true;
  const fallbackPage = getFirstAccessiblePage();
  if (mpaMode) {
    window.location.replace(`${fallbackPage}.html`);
    return false;
  }
  currentPage = fallbackPage;
  return true;
}

function hasDirectReports() {
  return appData.orgProfiles.some((profile) => profile.manager_id === session?.user?.id);
}

function canViewJournal() {
  const explicit = isCreator() ? null : explicitModuleAccess(appData.profile);
  if (explicit) return Boolean(explicit.journal?.visible && explicit.journal?.read);
  return Boolean(session?.user) && isNavPageVisible("journal");
}

function canViewJournalAudit() {
  return isAdmin() && canViewJournal();
}

function normalizeIbiOperators(value) {
  const source = Array.isArray(value) ? value : [];
  const emails = [];
  source.forEach((item) => {
    const email = String(item || "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return;
    if (!emails.includes(email)) emails.push(email);
  });
  return emails.slice(0, IBI_OPERATOR_LIMIT);
}

function getIbiOperators() {
  return normalizeIbiOperators(appData.ibiOperators);
}

function renderIbiAccessTable() {
  const rows = getIbiOperators().map((email) => {
    const profile = (appData.orgProfiles || []).find((item) => String(item.email || "").trim().toLowerCase() === email);
    return {
      email,
      name: profile?.full_name || "—",
      matricule: profile ? (getProfileMatricule(profile.id) || "—") : "—",
      job: profile?.job_title || "—"
    };
  });
  return `
    <div class="table-wrap page-spacer">
      <table>
        <thead>
          <tr><th>Nom</th><th>Matricule</th><th>Email</th><th>Poste</th><th></th></tr>
        </thead>
        <tbody>
          ${rows.length
            ? rows.map((row) => `
              <tr>
                <td><strong>${escapeHtml(row.name)}</strong></td>
                <td>${escapeHtml(row.matricule)}</td>
                <td>${escapeHtml(row.email)}</td>
                <td>${escapeHtml(row.job)}</td>
                <td><button type="button" class="outline-button danger" data-ibi-remove="${escapeHtml(row.email)}">Retirer</button></td>
              </tr>`).join("")
            : `<tr><td colspan="5" class="empty-cell">Aucune personne n'a accès à Canva IBI.</td></tr>`}
        </tbody>
      </table>
    </div>`;
}

function ibiPagePath() {
  return `/${IBI_PAGE_SLUG}`;
}

function ibiStepUpHref() {
  return "/api/auth/microsoft?next=ibi";
}

async function ensureIbiStepUp() {
  try {
    const response = await fetch("/api/auth/ibi-stepup", {
      credentials: "include",
      headers: { Accept: "application/json" }
    });
    const json = await response.json();
    return Boolean(json?.data?.ok);
  } catch (_) {
    return false;
  }
}

async function startPayrollStepUp() {
  if (demoMode) {
    navigateToPage("bank");
    return;
  }
  const ok = await ensureIbiStepUp();
  if (ok) {
    navigateToPage("bank");
    return;
  }
  window.location.assign(ibiStepUpHref());
}

function canViewBank() {
  if (demoMode && session?.user) return isAdmin() || isCreator();
  const email = String(session?.user?.email || "").trim().toLowerCase();
  if (!email) return false;
  if (getIbiOperators().includes(email)) return true;
  return appData.ibiAllowed === true;
}

function canViewTeamPunches() {
  if (!isNavPageVisible("team-punches")) return false;
  const explicit = isCreator() ? null : explicitModuleAccess(appData.profile);
  if (explicit) return Boolean(explicit["team-punches"]?.visible && explicit["team-punches"]?.read);
  return (demoMode || usesDatabase())
    && (hasOrgWideAccess() || hasDirectReports());
}

function canViewGlobal() {
  const explicit = isCreator() ? null : explicitModuleAccess(appData.profile);
  if (explicit) return Boolean(explicit.global?.visible && explicit.global?.read);
  return isNavPageVisible("global")
    && (demoMode || usesDatabase())
    && (hasOrgWideAccess() || hasDirectReports() || isPlanningVacationLead());
}

function canLoadGlobalPunches() {
  return currentPage === "global" && canViewGlobal();
}

function canViewReports() {
  const explicit = isCreator() ? null : explicitModuleAccess(appData.profile);
  if (explicit) return Boolean(explicit.reports?.visible && explicit.reports?.read);
  if (payrollEmails().includes(currentUserEmail())) return Boolean(session?.user);
  const role = String(appData.profile?.role || "employee").toLowerCase();
  if (role === "employee" || role === "support" || role === "manager" || role === "traffic") return false;
  return Boolean(session?.user) && isNavPageVisible("reports");
}

function canViewPlanning() {
  const explicit = isCreator() ? null : explicitModuleAccess(appData.profile);
  if (explicit) return Boolean(explicit.planning?.visible && explicit.planning?.read);
  return Boolean(session?.user) && isNavPageVisible("planning");
}

function canImportPlanning() {
  return canViewPlanning() && canWriteModule("planning");
}

function canAssignPlanningMass() {
  if (!canImportPlanning()) return false;
  const role = String(appData.profile?.role || "").toLowerCase();
  if (role === "manager" && !isPlanningVacationLead() && !hasOrgWideAccess()) return false;
  return true;
}

function canGeneratePlanning() {
  return canViewPlanning() && (isHr() || isPlanningVacationLead());
}

function canViewPrivacy() {
  return Boolean(session?.user) && !demoMode;
}

function canAccessPage(pageId) {
  if (pageId === "plateau") return false;

  if (hasFirstLoginTabs()) return pageId === "home" || pageId === "pointeuse";
  if (pageId === "privacy") return canViewPrivacy();
  if (pageId === "creator") return isCreator() || (Boolean(session?.user || demoMode) && isNavPageVisible("creator"));
  if (pageId === "admin") {
    const explicit = isCreator() ? null : explicitModuleAccess(appData.profile);
    if (explicit) return Boolean(explicit.admin?.visible && explicit.admin?.read);
    return (isAdmin() || isHr()) && isNavPageVisible("admin");
  }
  if (pageId === "global") return canViewGlobal();
  if (pageId === "team-punches") return canViewTeamPunches();
  if (pageId === "reports") return canViewReports();
  if (pageId === "journal") return canViewJournal();
  if (pageId === "bank") return canViewBank();
  if (pageId === "planning") return canViewPlanning();
  if (pageId === "presence") {
    if (isCreator()) return true;
    const presenceAccess = explicitModuleAccess(appData.profile);
    if (presenceAccess) return Boolean(presenceAccess.presence?.visible && presenceAccess.presence?.read);
    if (isAdmin() || hasDirectionJob(appData.profile)) return true;
    return isNavPageVisible("presence");
  }
  const explicit = isCreator() ? null : explicitModuleAccess(appData.profile);
  if (explicit) return Boolean(pages[pageId]) && Boolean(explicit[pageId]?.visible && explicit[pageId]?.read);
  return Boolean(pages[pageId]) && isNavPageVisible(pageId);
}

function getFirstAccessiblePage() {
  const preferredOrder = [
    "home",
    "pointeuse",
    "events",
    "leave",
    "attestations",
    "documents",
    "planning",
    "hierarchy",
    "global",
    "team-punches",
    "reports",
    "journal",
    "privacy",
    "admin",
    "creator"
  ];
  return preferredOrder.find((pageId) => canAccessPage(pageId)) || "home";
}

function canViewTeamLeaveCalendar() {
  return canAccessPage("leave") && usesDatabase() && (hasOrgWideAccess() || hasDirectReports() || isPlanningVacationLead());
}

function getDirectReportProfiles() {
  return appData.orgProfiles.filter((profile) => profile.manager_id === session?.user?.id);
}

function getDescendantProfiles(rootId = session?.user?.id) {
  const children = new Map();
  (appData.orgProfiles || []).forEach((profile) => {
    const managerId = profile?.manager_id;
    if (!managerId || !profile?.id) return;
    const list = children.get(managerId) || [];
    list.push(profile);
    children.set(managerId, list);
  });
  const found = [];
  const seen = new Set(rootId ? [rootId] : []);
  const queue = [...(children.get(rootId) || [])];
  while (queue.length) {
    const profile = queue.shift();
    if (!profile?.id || seen.has(profile.id)) continue;
    seen.add(profile.id);
    found.push(profile);
    (children.get(profile.id) || []).forEach((child) => queue.push(child));
  }
  return found;
}

function getTeamPunchScope() {
  if (!hasOrgWideAccess()) return "team";
  return teamPunchFilters.scope === "team" ? "team" : "all";
}

function ensureGlobalFilters() {
  if (!globalFilters.start || !globalFilters.end) {
    const range = getDefaultTeamPunchRange();
    globalFilters.start = range.start;
    globalFilters.end = range.end;
  }
  globalFilters.scope = normalizeGlobalScope(globalFilters.scope);
  globalFilters.dept = normalizeGlobalDept(globalFilters.dept);
  globalFilters.personIds = normalizeGlobalIdList(globalFilters.personIds, globalFilters.personId);
  globalFilters.managerIds = normalizeGlobalIdList(globalFilters.managerIds, globalFilters.managerId);
  globalFilters.roles = normalizeGlobalIdList(globalFilters.roles, globalFilters.role).map((item) => item.toLowerCase());
  globalFilters.personId = globalFilters.personIds[0] || "";
  globalFilters.managerId = globalFilters.managerIds[0] || "";
  globalFilters.role = globalFilters.roles[0] || "";
  globalFilters.scopeMenuOpen = Boolean(globalFilters.scopeMenuOpen);
  return globalFilters;
}

function normalizeGlobalIdList(list, fallback) {
  const values = Array.isArray(list) ? list : [];
  const normalized = [...new Set(values.map((item) => String(item || "").trim()).filter(Boolean))];
  if (normalized.length) return normalized;
  const single = String(fallback || "").trim();
  return single ? [single] : [];
}

function globalScopeHasSelection() {
  const filters = ensureGlobalFilters();
  if (filters.scope === "person") return filters.personIds.length > 0;
  if (filters.scope === "team") return filters.managerIds.length > 0;
  if (filters.scope === "role") return filters.roles.length > 0;
  return true;
}

function fillGlobalScopeSelection(scope = ensureGlobalFilters().scope) {
  if (scope === "person") {
    globalFilters.personIds = globalCollaboratorOptions().map((profile) => profile.id);
  } else if (scope === "team") {
    globalFilters.managerIds = globalTeamManagerOptions().map((profile) => profile.id);
  } else if (scope === "role") {
    globalFilters.roles = globalRoleOptions().map((item) => item.id);
  }
  globalFilters.personId = globalFilters.personIds[0] || "";
  globalFilters.managerId = globalFilters.managerIds[0] || "";
  globalFilters.role = globalFilters.roles[0] || "";
}

function normalizeGlobalScope(value) {
  const id = String(value || "all").toLowerCase();
  if (id === "person" || id === "collaborateur") return "person";
  if (id === "team" || id === "equipe" || id === "équipe") return "team";
  if (id === "role" || id === "rôle") return "role";
  return "all";
}

function getGlobalScope() {
  return ensureGlobalFilters().scope;
}

function getGlobalFilterRange() {
  const filters = ensureGlobalFilters();
  return { start: filters.start, end: filters.end };
}

function normalizeGlobalDept(value) {
  const locked = trafficVacationDept();
  if (locked) return locked;
  const id = String(value || "all").toLowerCase();
  const allowed = trafficVacationDepts();
  if (allowed.length > 1) {
    if (id === "all" || allowed.includes(id)) return id;
    return "all";
  }
  if (id === "all" || PLANNING_DEPTS.some((item) => item.id === id)) return id;
  return "all";
}

function getGlobalDept() {
  return ensureGlobalFilters().dept;
}

function globalDeptLabel(dept = getGlobalDept()) {
  return PLANNING_DEPTS.find((item) => item.id === dept)?.label || "Tous";
}

function getGlobalBaseProfiles() {
  let profiles = hasOrgWideAccess() || isPlanningVacationLead()
    ? [...(appData.orgProfiles || [])]
    : getDescendantProfiles();
  const locked = trafficVacationDepts();
  if (locked.length) profiles = profiles.filter((profile) => locked.includes(planningDeptOf(profile)));
  return profiles;
}

function getGlobalPoolProfiles() {
  const range = getGlobalFilterRange();
  let profiles = getGlobalBaseProfiles();
  const dept = getGlobalDept();
  if (dept !== "all") profiles = profiles.filter((profile) => planningDeptOf(profile) === dept);
  profiles = profiles.filter((profile) => profileVisibleInRange(profile, range));
  return profiles.sort((a, b) => (a.full_name || "").localeCompare(b.full_name || "", "fr"));
}

function globalCollaboratorOptions() {
  return getGlobalPoolProfiles();
}

function globalTeamManagerOptions() {
  const pool = getGlobalPoolProfiles();
  const seen = new Map();
  pool.forEach((profile) => {
    const managerId = String(profile.manager_id || "");
    if (!managerId || seen.has(managerId)) return;
    const manager = profileById(managerId);
    if (manager) seen.set(managerId, manager);
  });
  return [...seen.values()].sort((a, b) => (a.full_name || "").localeCompare(b.full_name || "", "fr"));
}

function getGlobalDashboardProfiles() {
  const pool = getGlobalPoolProfiles();
  const scope = getGlobalScope();
  if (scope === "person") {
    const ids = new Set(ensureGlobalFilters().personIds);
    return ids.size ? pool.filter((profile) => ids.has(profile.id)) : [];
  }
  if (scope === "team") {
    const managerIds = ensureGlobalFilters().managerIds;
    if (!managerIds.length) return [];
    const selected = new Set(managerIds);
    return pool.filter((profile) => selected.has(profile.id) || selected.has(profile.manager_id));
  }
  if (scope === "role") {
    const roles = new Set(ensureGlobalFilters().roles);
    return roles.size ? pool.filter((profile) => roles.has(globalProfileRole(profile))) : [];
  }
  return pool;
}

function globalScopeLabel() {
  const scope = getGlobalScope();
  if (scope === "person") {
    const names = ensureGlobalFilters().personIds.map((id) => profileById(id)?.full_name).filter(Boolean);
    if (!names.length) return "collaborateur";
    return names.length === 1 ? `collaborateur · ${names[0]}` : `${names.length} collaborateurs`;
  }
  if (scope === "team") {
    const names = ensureGlobalFilters().managerIds.map((id) => profileById(id)?.full_name).filter(Boolean);
    if (!names.length) return "équipe";
    return names.length === 1 ? `équipe de ${names[0]}` : `${names.length} équipes`;
  }
  if (scope === "role") {
    const roles = ensureGlobalFilters().roles;
    if (!roles.length) return "rôle";
    return roles.length === 1 ? `rôle · ${globalRoleLabel(roles[0])}` : `${roles.length} rôles`;
  }
  return "vue globale";
}

function globalScopeMultiLabel(scope = getGlobalScope()) {
  const filters = ensureGlobalFilters();
  if (scope === "person") {
    const total = globalCollaboratorOptions().length;
    if (!filters.personIds.length) return "Choisir des collaborateurs";
    if (filters.personIds.length === total) return "Tous les collaborateurs";
    if (filters.personIds.length === 1) return profileById(filters.personIds[0])?.full_name || "1 collaborateur";
    return `${filters.personIds.length} collaborateurs`;
  }
  if (scope === "team") {
    const total = globalTeamManagerOptions().length;
    if (!filters.managerIds.length) return "Choisir des équipes";
    if (filters.managerIds.length === total) return "Toutes les équipes";
    if (filters.managerIds.length === 1) return profileById(filters.managerIds[0])?.full_name || "1 équipe";
    return `${filters.managerIds.length} équipes`;
  }
  if (scope === "role") {
    const total = globalRoleOptions().length;
    if (!filters.roles.length) return "Choisir des rôles";
    if (filters.roles.length === total) return "Tous les rôles";
    if (filters.roles.length === 1) return globalRoleLabel(filters.roles[0]);
    return `${filters.roles.length} rôles`;
  }
  return "";
}

function renderMultiSelectAll(selectedCount, total) {
  if (!total) return "";
  const all = selectedCount === total;
  return `
    <label class="hr-dropdown__select-all">
      <input type="checkbox" data-multi-select-all${all ? " checked" : ""}>
      <span>Tout sélectionner</span>
    </label>`;
}

function syncMultiSelectAll(root) {
  const box = root?.querySelector("[data-multi-select-all]");
  if (!box) return;
  const items = [...root.querySelectorAll('input[type="checkbox"]:not([data-multi-select-all]):not(:disabled)')];
  const checked = items.filter((input) => input.checked).length;
  box.checked = items.length > 0 && checked === items.length;
  box.indeterminate = checked > 0 && checked < items.length;
}

function applyMultiSelectAllChange(root, event) {
  const box = event.target;
  if (!box || !box.matches?.("[data-multi-select-all]")) return false;
  root.querySelectorAll('input[type="checkbox"]:not([data-multi-select-all]):not(:disabled)').forEach((input) => {
    input.checked = box.checked;
  });
  box.indeterminate = false;
  return true;
}

function renderGlobalScopeMultiFilter() {
  const scope = getGlobalScope();
  if (scope === "all") return "";
  const open = Boolean(ensureGlobalFilters().scopeMenuOpen);
  const title = scope === "person" ? "Collaborateur" : scope === "team" ? "Manager d'équipe" : "Rôle";
  const name = scope === "person" ? "personIds" : scope === "team" ? "managerIds" : "roles";
  const selected = new Set(scope === "person" ? globalFilters.personIds : scope === "team" ? globalFilters.managerIds : globalFilters.roles);
  const options = scope === "person"
    ? globalCollaboratorOptions().map((profile) => ({ id: profile.id, label: profile.full_name || "Sans nom" }))
    : scope === "team"
      ? globalTeamManagerOptions().map((profile) => ({ id: profile.id, label: profile.full_name || "Sans nom" }))
      : globalRoleOptions().map((item) => ({ id: item.id, label: `${item.label} (${item.count})` }));
  return `
    <label class="planning-dept-filter">
      ${title}
      <div class="hr-dropdown planning-dept-dropdown${open ? " is-open" : ""}" data-global-scope-dropdown>
        <button type="button" class="hr-dropdown__toggle" data-global-scope-toggle aria-expanded="${open ? "true" : "false"}" aria-haspopup="listbox">
          <span>${escapeHtml(globalScopeMultiLabel(scope))}</span>
        </button>
        <div class="hr-dropdown__menu" role="listbox" aria-multiselectable="true">
          ${options.length ? `${renderMultiSelectAll(options.filter((item) => selected.has(item.id)).length, options.length)}${options.map((item) => `
            <label>
              <input type="checkbox" name="${name}" value="${escapeHtml(item.id)}"${selected.has(item.id) ? " checked" : ""}>
              <span>${escapeHtml(item.label)}</span>
            </label>`).join("")}` : `<p class="hierarchy-meta">Aucune valeur dans cette vacation</p>`}
        </div>
      </div>
    </label>`;
}

function globalProfileRole(profile) {
  return String(profile?.role || "employee").toLowerCase();
}

function globalRoleLabel(role) {
  return roleLabels[role] || role;
}

function globalRoleOptions() {
  const counts = new Map();
  getGlobalPoolProfiles().forEach((profile) => {
    const role = globalProfileRole(profile);
    counts.set(role, (counts.get(role) || 0) + 1);
  });
  return [...counts.entries()]
    .map(([id, count]) => ({ id, label: globalRoleLabel(id), count }))
    .sort((a, b) => a.label.localeCompare(b.label, "fr"));
}

function getTeamPunchProfiles(scope = getTeamPunchScope()) {
  let profiles = scope === "team"
    ? getDescendantProfiles()
    : appData.orgProfiles;
  const depts = trafficVacationDepts();
  if (depts.length && scope !== "team") {
    profiles = profiles.filter((profile) => depts.includes(planningDeptOf(profile)));
  }
  // Même règle que le planning : démissionnaire visible seulement tant que la période couvre left_at.
  const range = teamPunchFilters?.start && teamPunchFilters?.end
    ? { start: teamPunchFilters.start, end: teamPunchFilters.end }
    : getDefaultTeamPunchRange();
  profiles = (profiles || []).filter((profile) => profileVisibleInRange(profile, range));
  return [...profiles].sort((a, b) => (a.full_name || "").localeCompare(b.full_name || "", "fr"));
}

function getDefaultTeamPunchRange() {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), 1);
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  return {
    start: toDateKey(start),
    end: toDateKey(end)
  };
}

let profileByIdMemo = { ref: null, size: -1, map: new Map() };

function profileById(profileId) {
  const list = appData.orgProfiles || [];
  if (profileByIdMemo.ref !== list || profileByIdMemo.size !== list.length) {
    const map = new Map();
    list.forEach((profile) => {
      if (profile?.id) map.set(profile.id, profile);
    });
    profileByIdMemo = { ref: list, size: list.length, map };
  }
  return profileByIdMemo.map.get(profileId);
}

function getManagerNameForProfile(userId) {
  const profile = profileById(userId);
  if (!profile?.manager_id) return "";
  return profileById(profile.manager_id)?.full_name || "";
}

function getProfileMatricule(userId) {
  const matricule = profileById(userId)?.matricule;
  return matricule == null ? "" : String(matricule);
}

function getTeamDayWorkLocation(userId, dayKey) {
  if (!userId || !dayKey || !appData.teamPunches?.length) return null;

  const rows = appData.teamPunches
    .filter((row) => row.user_id === userId && row.punch_type === "in")
    .filter((row) => toDateKey(new Date(row.punched_at)) === dayKey)
    .sort((a, b) => new Date(a.punched_at) - new Date(b.punched_at));

  for (const row of rows) {
    if (row.work_location) return row.work_location;
  }
  return null;
}

function resolveDailyRowWorkLocation(row) {
  if (row.workLocation) return row.workLocation;
  const fromPunches = getDayWorkLocation(row.punches || []);
  if (fromPunches) return fromPunches;
  return getTeamDayWorkLocation(row.userId, row.dayKey);
}

function resolveWorkLocationLabel(row) {
  return workLocationLabel(resolveDailyRowWorkLocation(row));
}

function isMissingColumnError(error) {
  const message = (error?.message || error?.details || "").toLowerCase();
  return message.includes("does not exist")
    || message.includes("schema cache")
    || message.includes("could not find the")
    || (message.includes("column") && message.includes("time_punches"));
}

function isMissingWorkLocationColumnError(error) {
  const message = (error?.message || "").toLowerCase();
  return message.includes("work_location") && isMissingColumnError(error);
}

function isMissingJournalColumnError(error) {
  const message = (error?.message || error?.details || "").toLowerCase();
  return JOURNAL_META_FIELDS.some((field) => message.includes(field));
}

function stripJournalMetaFields(payload) {
  const next = { ...payload };
  JOURNAL_META_FIELDS.forEach((field) => {
    delete next[field];
  });
  return next;
}

function optionalPunchFields() {
  return ["work_location", "work_status", ...JOURNAL_META_FIELDS];
}

function stripOptionalPunchFields(payload) {
  return stripFields(payload, optionalPunchFields());
}

function disableOptionalPunchField(field) {
  if (field === "work_location") workLocationColumnEnabled = false;
  if (field === "work_status") workStatusColumnEnabled = false;
  if (JOURNAL_META_FIELDS.includes(field)) {
    journalMetaColumnsEnabled = false;
    appData.journalMetaMissing = true;
  }
}

function preparePunchPayload(payload) {
  let next = { ...payload };
  if (!journalMetaColumnsEnabled) next = stripJournalMetaFields(next);
  if (!workLocationColumnEnabled) delete next.work_location;
  if (!workStatusColumnEnabled) delete next.work_status;
  return next;
}

function corePunchPayload(payload) {
  return {
    user_id: payload.user_id,
    punch_type: payload.punch_type,
    punched_at: payload.punched_at
  };
}

async function insertTimePunch(payload) {
  const full = preparePunchPayload(payload);
  const attempts = [full, stripOptionalPunchFields(full), corePunchPayload(payload)];
  const seen = new Set();
  let lastError = null;

  for (const attempt of attempts) {
    const key = JSON.stringify(attempt);
    if (seen.has(key)) continue;
    seen.add(key);

    const { error } = await supabaseClient.from("time_punches").insert(attempt);
    if (!error) {
      optionalPunchFields().forEach((field) => {
        if (full[field] !== undefined && attempt[field] === undefined) {
          disableOptionalPunchField(field);
        }
      });
      return;
    }

    lastError = error;
    const message = (error?.message || error?.details || error?.code || "").toLowerCase();
    const schemaIssue = isMissingColumnError(error)
      || optionalPunchFields().some((field) => message.includes(field))
      || message.includes("pgrst")
      || message.includes("42703");
    if (!schemaIssue) throw error;
  }

  throw lastError;
}

const LEAVE_GTA_FIELDS = ["unit", "half_day", "hours", "motif", "attachment_name", "workflow_step"];
const PROFILE_GTA_FIELDS = ["hired_at", "shift_code", "vacation_codes", "leave_grade", "holiday_calendar", "telework_days"];
const PROFILE_DIRECTORY_FIELDS = [
  "id",
  "email",
  "full_name",
  "job_title",
  "department",
  "division_name",
  "subdivision_name",
  "job_family",
  "job_profile",
  "role",
  "manager_id",
  "shift_code",
  "vacation_codes",
  "leave_grade",
  "holiday_calendar",
  "telework_days",
  "matricule",
  "hired_at",
  "tabs_unlocked",
  "left_at",
  "employment_status",
  "left_reason"
];
const PROFILE_REPORT_FIELDS = ["id", "gender", "city", "org_unit_name", "hr_id"];
const PROFILE_ADMIN_FIELDS = [
  ...PROFILE_DIRECTORY_FIELDS,
  "module_access",
  "phone",
  "avatar_url",
  "created_at",
  "updated_at",
  "leave_balance_cp",
  "leave_balance_rtt",
  "leave_balance_recup",
  "hr_id",
  "birth_date",
  "birth_country",
  "birth_region",
  "birth_town_id",
  "birth_place",
  "nationality",
  "marital_status",
  "gender",
  "identification_no",
  "identification_expires_at",
  "document_type",
  "cin_number",
  "address",
  "city",
  "address_country",
  "personal_email",
  "contract_type",
  "seniority_date",
  "job_category",
  "fixed_gross_salary",
  "variable_gross_salary",
  "cnss_number",
  "mutuelle_number",
  "record_modified_at",
  "treatment_name",
  "org_unit_name",
  "employee_age",
  "cin_expires_at",
  "product_line",
  "salary",
  "remuneration_base",
  "remuneration_base_name"
];
const HR_DOCUMENT_OPTIONAL_FIELDS = ["visibility"];
const GTA_KINDS = {
  corrections: { store: "punchCorrections", table: "punch_corrections" },
  overtime: { store: "overtimeRequests", table: "overtime_requests" },
  activity: { store: "activityEntries", table: "activity_entries" },
  delayReviews: { store: "delayReviews", table: "delay_reviews" }
};

function isMissingDbObjectError(error) {
  const message = (error?.message || error?.details || "").toLowerCase();
  return message.includes("does not exist")
    || message.includes("schema cache")
    || message.includes("could not find the table")
    || (message.includes("could not find the") && message.includes("column"));
}

function errorMentionsAny(error, fields) {
  const message = (error?.message || error?.details || "").toLowerCase();
  return fields.some((field) => message.includes(String(field).toLowerCase()));
}

function stripFields(payload, fields) {
  const next = { ...payload };
  fields.forEach((field) => {
    delete next[field];
  });
  return next;
}

async function insertLeaveRequestRow(row) {
  const { error } = await supabaseClient.from("leave_requests").insert(row);
  if (!error) return;
  if (errorMentionsAny(error, LEAVE_GTA_FIELDS)) {
    const retry = await supabaseClient.from("leave_requests").insert(stripFields(row, LEAVE_GTA_FIELDS));
    if (!retry.error) return;
    throw retry.error;
  }
  throw error;
}

async function insertPunchCorrectionRow(row) {
  const { error } = await supabaseClient.from("punch_corrections").insert(row);
  if (!error) return;
  if (errorMentionsAny(error, PUNCH_CORRECTION_FIELDS)) {
    const retry = await supabaseClient.from("punch_corrections").insert(stripFields(row, PUNCH_CORRECTION_FIELDS));
    if (!retry.error) return;
    throw retry.error;
  }
  throw error;
}

async function updateWithOptionalFields(table, payload, matchColumn, matchValue, optionalFields) {
  const { error } = await supabaseClient.from(table).update(payload).eq(matchColumn, matchValue);
  if (!error) return;
  if (errorMentionsAny(error, optionalFields)) {
    const retry = await supabaseClient.from(table).update(stripFields(payload, optionalFields)).eq(matchColumn, matchValue);
    if (!retry.error) return;
    throw retry.error;
  }
  throw error;
}

function gtaItemUserId(item) {
  return item?.userId || item?.user_id || "";
}

function gtaItemDate(item) {
  const raw = item?.date || item?.punch_date || item?.work_date || "";
  if (!raw) return "";
  const text = raw instanceof Date ? raw.toISOString() : String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  if (/^\d{4}-\d{2}-\d{2}T00:00:00(?:\.000)?Z$/.test(text)) return text.slice(0, 10);
  const key = companyDateKey(text);
  return /^\d{4}-\d{2}-\d{2}$/.test(key) ? key : text.slice(0, 10);
}

function gtaItemCreated(item) {
  return item?.created || item?.created_at || "";
}

function isPunchReviewReadOnly() {
  const role = String(appData.profile?.role || "").toLowerCase();
  return role === "manager" && !isPlanningVacationLead() && !hasOrgWideAccess();
}

function canSeeTeamPunchReview(userId) {
  if (!userId || userId === session?.user?.id) return false;
  return getDescendantProfiles().some((profile) => profile.id === userId);
}

function canManageGtaItem(item) {
  if (isPunchReviewReadOnly()) return false;
  const userId = gtaItemUserId(item);
  if (!userId) return false;
  if (userId === session?.user?.id && !isAdmin()) return false;
  if (hasOrgWideAccess()) return true;
  return getDirectReportProfiles().some((profile) => profile.id === userId);
}

function pendingGtaItems(list) {
  return (list || []).filter((item) => String(item.status || "").toLowerCase().includes("valider"));
}

function normalizeTeamPunchRow(row) {
  const profile = row.profiles || profileById(row.user_id);
  const time = row.punched_at || row.time;
  return {
    id: row.id,
    userId: row.user_id,
    type: row.punch_type || row.type,
    time,
    punchDate: punchWorkDayKey({ ...row, time, punch_date: row.punch_date }),
    disconnectReason: row.disconnect_reason || row.disconnectReason || null,
    workLocation: row.work_location || row.workLocation || null,
    workStatus: row.work_status || row.workStatus || null,
    name: profile?.full_name || "Collaborateur",
    email: profile?.email || ""
  };
}

function fromCompanyCivil(year, month, day, hours, minutes, seconds = 0) {
  const utc = Date.UTC(year, month, day, hours, minutes, seconds);
  return new Date(utc - getCompanyOffsetMinutes() * 60000);
}

function companyDateTimeIso(dayKey, hhmm) {
  const [year, month, day] = String(dayKey || "").split("-").map(Number);
  const [hours, minutes] = String(hhmm || "").split(":").map(Number);
  if (![year, month, day, hours, minutes].every((value) => Number.isFinite(value))) return "";
  return fromCompanyCivil(year, month - 1, day, hours, minutes, 0).toISOString();
}

function companyDayUtcRange(dayKey) {
  const [year, month, day] = String(dayKey || "").split("-").map(Number);
  if (![year, month, day].every((value) => Number.isFinite(value))) return null;
  return {
    start: fromCompanyCivil(year, month - 1, day, 0, 0, 0).toISOString(),
    end: fromCompanyCivil(year, month - 1, day + 1, 0, 0, 0).toISOString()
  };
}

function isAutoClockOutPunch(punch) {
  const type = punch?.type || punch?.punch_type;
  if (type && type !== "out") return false;
  const reason = String(punch?.disconnect_reason || punch?.disconnectReason || "").toLowerCase();
  return reason.includes("automat");
}

function isMidnightAutoOut(punch) {
  if (!isAutoClockOutPunch(punch)) return false;
  const civil = toCompanyCivil(punch.time || punch.punched_at);
  return civil.hours === 0 && civil.minutes === 0;
}

function previousCompanyDayKey(dayKey) {
  const [year, month, day] = String(dayKey || "").split("-").map(Number);
  if (![year, month, day].every((value) => Number.isFinite(value))) return dayKey;
  const shifted = new Date(Date.UTC(year, month - 1, day - 1));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}-${String(shifted.getUTCDate()).padStart(2, "0")}`;
}

function punchWorkDayKey(punch) {
  const time = punch?.time || punch?.punched_at;
  const timeKey = time ? companyDateKey(time) : "";
  if (isMidnightAutoOut(punch) && timeKey) return previousCompanyDayKey(timeKey);
  const stored = punch?.punchDate || punch?.punch_date;
  if (stored) return String(stored).slice(0, 10);
  return timeKey;
}

function shiftEndMsForDay(profile, dayKey) {
  const shift = getActiveShift(profile || appData.profile, dayKey);
  const iso = companyDateTimeIso(dayKey, shift.end);
  const ms = iso ? new Date(iso).getTime() : NaN;
  return Number.isFinite(ms) ? ms : NaN;
}

function forgottenSessionEndMs(startMs, rawEndMs, profile) {
  const dayKey = companyDateKey(startMs);
  const shiftEnd = shiftEndMsForDay(profile, dayKey);
  if (!Number.isFinite(shiftEnd)) return rawEndMs;
  return Math.min(rawEndMs, Math.max(startMs, shiftEnd));
}

function sessionNeedsVacationCap() {
  return true;
}

function parseHhmm(value) {
  const match = String(value || "").trim().match(/^([01]\d|2[0-3]):([0-5]\d)$/);
  return match ? `${match[1]}:${match[2]}` : "";
}

function hhmmToMinutes(value) {
  const hhmm = parseHhmm(value);
  if (!hhmm) return null;
  const [hours, minutes] = hhmm.split(":").map(Number);
  return hours * 60 + minutes;
}

function canRectifyCollaboratorPunches(userId) {
  if (!userId || !canWriteModule("team-punches")) return false;
  if (!canViewTeamPunches() && !isAdmin()) return false;
  return canManageGtaItem({ user_id: userId });
}

function getDelayReviews() {
  if (usesDatabase()) return appData.delayReviews || [];
  return loadStore("delayReviews", []);
}

function delayReviewUserId(row) {
  return row?.user_id || row?.userId || "";
}

function delayReviewDate(row) {
  return String(row?.work_date || row?.workDate || row?.date || "").slice(0, 10);
}

function delayReviewKind(row) {
  const kind = String(row?.delay_kind || row?.delayKind || "").toLowerCase();
  return kind === "start" || kind === "lunch" ? kind : "day";
}

function delayKindLabel(kind) {
  return kind === "lunch" ? "Retard pause déjeuner" : "Retard d'arrivée";
}

function delayKindFromPunchKind(punchKind) {
  const kind = String(punchKind || "in");
  if (kind === "in") return "start";
  if (kind === "break_start" || kind === "break_end") return "lunch";
  return "";
}

function punchKindsForDelayKind(delayKind) {
  return delayKind === "lunch" ? ["break_start", "break_end"] : ["in"];
}

function delayReviewsForDay(userId, dayKey) {
  const dateKey = String(dayKey || "").slice(0, 10);
  return getDelayReviews().filter((row) => delayReviewUserId(row) === userId && delayReviewDate(row) === dateKey);
}

function delayReviewRecord(userId, dayKey, delayKind) {
  const rows = delayReviewsForDay(userId, dayKey);
  if (!delayKind) return rows[0] || null;
  return rows.find((row) => {
    const kind = delayReviewKind(row);
    return kind === "day" || kind === delayKind;
  }) || null;
}

function delayKindReviewed(userId, dayKey, delayKind) {
  return Boolean(delayReviewRecord(userId, dayKey, delayKind));
}

function delayDayAwaitingReview(userId, dayKey, stats) {
  const startPending = Number(stats?.startDelayMin) > 0 && !delayKindReviewed(userId, dayKey, "start");
  const lunchPending = Number(stats?.lunchDelayMin) > 0 && !delayKindReviewed(userId, dayKey, "lunch");
  return startPending || lunchPending;
}

function delayDayReviewStatus(userId, dayKey) {
  const rows = delayReviewsForDay(userId, dayKey);
  if (!rows.length) return "";
  if (rows.every((row) => String(row.status || "") === "Rectifie")) return "Rectifie";
  return rows.find((row) => row.status)?.status || "Confirme";
}

function minutesToHhmm(total) {
  const minutes = Math.max(0, Math.round(Number(total) || 0));
  const hours = Math.floor(minutes / 60) % 24;
  const mins = minutes % 60;
  return `${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}`;
}

function delayInboxTimes(row, stats, delayKind) {
  if (delayKind === "lunch") {
    const punches = [...(row?.punches || [])].sort((left, right) => new Date(left.time) - new Date(right.time));
    const interval = latestBreakInterval(punches);
    const lunchMin = Number(stats?.shift?.lunchMin) || 60;
    const planned = interval.breakStart
      ? minutesToHhmm(Math.floor(companyMinutesOfDay(interval.breakStart)) + lunchMin)
      : (stats?.shift?.lunchTo || "");
    const actual = interval.breakEnd
      ? formatTime(interval.breakEnd)
      : (interval.onBreak ? "en cours" : "—");
    return { planned, actual };
  }
  return {
    planned: shiftArrivalLimit(stats?.shift) || stats?.shift?.start || "",
    actual: row?.startTime ? formatTime(row.startTime) : "—"
  };
}

function countPendingDelays() {
  if (!canViewTeamPunches()) return 0;
  const range = teamPunchFilters.start && teamPunchFilters.end
    ? teamPunchFilters
    : getDefaultTeamPunchRange();
  const dailyRows = summarizeTeamPunchesByDay(appData.teamPunches || [], range.start, range.end);
  return collectDelayInboxItems(dailyRows, range).length;
}

function formatDelayCell(userId, dayKey, delayMin, canManage, stats) {
  if (!delayMin) return "—";
  const minutes = `${delayMin} min`;
  if (stats && delayDayAwaitingReview(userId, dayKey, stats)) {
    if (canManage) return `${minutes} ${badge("A valider")}`;
    return minutes;
  }
  const status = delayDayReviewStatus(userId, dayKey);
  if (status) return `${minutes} ${badge(status)}`;
  if (canManage) return `${minutes} ${badge("A valider")}`;
  return minutes;
}

function delayReviewAlertBody(dayKey, delayKind, status) {
  const label = delayKind === "lunch" || delayKind === "start" ? delayKindLabel(delayKind).toLowerCase() : "retard";
  return `Votre ${label} du ${formatDate(dayKey)} a été ${status === "Rectifie" ? "rectifié" : "validé"}.`;
}

async function upsertDelayReview({ userId, dayKey, delayMin, status, delayKind }) {
  if (!canReviewDelay(userId)) {
    throw new Error("Seul le manager, le traffic manager, le resource manager ou le RH peut traiter le retard d'un collaborateur.");
  }
  const nextStatus = status === "Rectifie" ? "Rectifie" : "Confirme";
  const minutes = Math.max(0, Math.min(1440, Math.round(Number(delayMin) || 0)));
  const kind = delayKind === "lunch" || delayKind === "start" ? delayKind : "day";
  const payload = {
    user_id: userId,
    work_date: dayKey,
    delay_min: minutes,
    delay_kind: kind,
    status: nextStatus,
    reviewed_by: session?.user?.id || null,
    reviewed_at: new Date().toISOString()
  };
  const sameReview = (row) => delayReviewUserId(row) === userId
    && delayReviewDate(row) === dayKey
    && (kind === "day" || delayReviewKind(row) === "day" || delayReviewKind(row) === kind);
  if (usesDatabase()) {
    let error = (await supabaseClient.from("delay_reviews").upsert(payload, { onConflict: "user_id,work_date,delay_kind" })).error;
    if (error && (errorMentionsAny(error, ["delay_kind"]) || isMissingDbObjectError(error))) {
      const fallback = stripFields(payload, ["delay_kind"]);
      error = (await supabaseClient.from("delay_reviews").upsert(fallback, { onConflict: "user_id,work_date" })).error;
      if (!error) {
        appData.delayReviews = [...getDelayReviews().filter((row) => !(delayReviewUserId(row) === userId && delayReviewDate(row) === dayKey)), fallback];
      }
    } else if (!error) {
      appData.delayReviews = [...getDelayReviews().filter((row) => !sameReview(row)), payload];
    }
    if (error) {
      if (isMissingDbObjectError(error)) {
        throw new Error("La revue des retards n'est pas encore déployée. Relancez les migrations, puis réessayez.");
      }
      throw error;
    }
    pushDemoHrAlert({
      recipientId: userId,
      title: nextStatus === "Rectifie" ? "Retard rectifié" : "Retard validé",
      body: delayReviewAlertBody(dayKey, kind, nextStatus),
      kind: "modification",
      page: "pointeuse",
      dedupe: `delay-${userId}-${dayKey}-${kind}-${nextStatus}`
    });
    return;
  }
  const rows = loadStore("delayReviews", []);
  const next = {
    id: `${userId}-${dayKey}-${kind}`,
    userId,
    workDate: dayKey,
    delayMin: minutes,
    delayKind: kind,
    status: nextStatus,
    reviewedBy: session?.user?.id,
    reviewedByName: getUserName(),
    reviewedAt: payload.reviewed_at
  };
  const index = rows.findIndex((row) => sameReview(row));
  if (index >= 0) rows[index] = { ...rows[index], ...next };
  else rows.unshift(next);
  saveStore("delayReviews", rows);
  appData.delayReviews = rows;
  pushDemoHrAlert({
    recipientId: userId,
    title: nextStatus === "Rectifie" ? "Retard rectifié" : "Retard validé",
    body: delayReviewAlertBody(dayKey, kind, nextStatus),
    kind: "modification",
    page: "pointeuse",
    dedupe: `delay-${userId}-${dayKey}-${kind}-${nextStatus}`
  });
}

function delayCorrectionForDay(userId, dayKey, delayKind) {
  const kinds = punchKindsForDelayKind(delayKind);
  return getPunchCorrections()
    .filter((item) => gtaItemUserId(item) === userId && String(gtaItemDate(item)).slice(0, 10) === dayKey)
    .filter((item) => kinds.includes(item.punch_kind || item.punchKind || "in"))
    .sort((left, right) => String(gtaItemCreated(right)).localeCompare(String(gtaItemCreated(left))))[0] || null;
}

function punchCorrectionForKind(userId, dayKey, punchKind) {
  return getPunchCorrections()
    .filter((item) => gtaItemUserId(item) === userId && String(gtaItemDate(item)).slice(0, 10) === dayKey)
    .filter((item) => (item.punch_kind || item.punchKind || "in") === punchKind)
    .sort((left, right) => String(gtaItemCreated(right)).localeCompare(String(gtaItemCreated(left))))[0] || null;
}

function correctionStillPending(item) {
  return String(item?.status || "").toLowerCase().includes("valider");
}

function collectDelayInboxItems(dailyRows, range, canReview = canRectifyCollaboratorPunches) {
  const items = [];
  const seen = new Set();
  const pushItem = (row, profile, stats, kind, request) => {
    const userId = row.userId;
    const dayKey = row.dayKey;
    if (!userId || !dayKey || !kind) return;
    if (delayKindReviewed(userId, dayKey, kind)) return;
    const key = `${userId}|${dayKey}|${kind}`;
    if (seen.has(key)) {
      const existing = items.find((item) => `${item.row.userId}|${item.row.dayKey}|${item.kind}` === key);
      if (existing && request && (!existing.request || String(gtaItemCreated(request)).localeCompare(String(gtaItemCreated(existing.request))) > 0)) {
        existing.request = request;
      }
      return;
    }
    seen.add(key);
    const times = delayInboxTimes(row, stats, kind);
    items.push({
      row,
      profile,
      stats,
      kind,
      delayMin: kind === "lunch" ? Number(stats.lunchDelayMin) || 0 : Number(stats.startDelayMin) || 0,
      request: request || delayCorrectionForDay(userId, dayKey, kind),
      planned: times.planned,
      actual: times.actual
    });
  };

  (dailyRows || []).forEach((row) => {
    if (!canReview(row.userId)) return;
    const profile = profileById(row.userId) || { full_name: row.name, id: row.userId };
    if (adminVacationInternalDay(profile, row)) return;
    const stats = analyzeWorkedDay(row, profile);
    if (stats.startDelayMin > 0) pushItem(row, profile, stats, "start", delayCorrectionForDay(row.userId, row.dayKey, "start"));
    if (stats.lunchDelayMin > 0) pushItem(row, profile, stats, "lunch", delayCorrectionForDay(row.userId, row.dayKey, "lunch"));
  });

  getPunchCorrections().forEach((request) => {
    if (!correctionStillPending(request)) return;
    const kind = delayKindFromPunchKind(request.punch_kind || request.punchKind);
    if (!kind) return;
    const userId = gtaItemUserId(request);
    const dayKey = String(gtaItemDate(request)).slice(0, 10);
    if (!userId || !dayKey) return;
    if (range?.start && range?.end && (dayKey < range.start || dayKey > range.end)) return;
    if (!canReview(userId)) return;
    const profile = profileById(userId) || { id: userId, full_name: "Collaborateur" };
    const dayRow = (dailyRows || []).find((row) => row.userId === userId && row.dayKey === dayKey);
    if (adminVacationInternalDay(profile, dayRow)) return;
    const row = dayRow || { userId, name: profile.full_name, dayKey, startTime: null, punches: [] };
    pushItem(row, profile, analyzeWorkedDay(row, profile), kind, request);
  });

  return items.sort((left, right) => {
    const dayCmp = String(right.row.dayKey).localeCompare(String(left.row.dayKey));
    if (dayCmp) return dayCmp;
    const nameCmp = String(left.row.name || "").localeCompare(String(right.row.name || ""), "fr");
    if (nameCmp) return nameCmp;
    return left.kind === right.kind ? 0 : (left.kind === "start" ? -1 : 1);
  });
}

async function closeDelayCorrections(userId, dayKey, delayKind, status) {
  const kinds = delayKind ? punchKindsForDelayKind(delayKind) : ["in", "break_start", "break_end"];
  const pending = getPunchCorrections().filter((item) => (
    gtaItemUserId(item) === userId
    && String(gtaItemDate(item)).slice(0, 10) === dayKey
    && kinds.includes(item.punch_kind || item.punchKind || "in")
    && correctionStillPending(item)
  ));
  if (!pending.length) return;
  const ids = new Set(pending.map((item) => String(item.id)));
  if (usesDatabase()) {
    for (const request of pending) {
      if (!request?.id) continue;
      await updateWithOptionalFields("punch_corrections", { status }, "id", request.id, []);
    }
  }
  const next = getPunchCorrections().map((item) => (
    ids.has(String(item.id)) ? { ...item, status } : item
  ));
  if (usesDatabase()) appData.punchCorrections = next;
  else saveGtaStore("punchCorrections", next);
}

function canSeePunchCorrectionRequest(userId) {
  if (!userId) return false;
  if (userId === session?.user?.id && !hasOrgWideAccess()) return false;
  if (hasOrgWideAccess()) return true;
  if (isPlanningVacationLead() && getPlanningProfiles("all").some((profile) => profile.id === userId)) return true;
  return canSeeTeamPunchReview(userId);
}

function canActOnPunchCorrection(item) {
  if (isPunchReviewReadOnly()) return false;
  return canReviewDelay(gtaItemUserId(item));
}

function collectPunchCorrectionInbox(range, userIds) {
  return getPunchCorrections()
    .filter((item) => correctionStillPending(item))
    .filter((item) => {
      const userId = gtaItemUserId(item);
      const dayKey = String(gtaItemDate(item) || "").slice(0, 10);
      if (!canSeePunchCorrectionRequest(userId)) return false;
      if (userIds && !userIds.has(userId)) return false;
      if (range?.start && dayKey && dayKey < range.start) return false;
      if (range?.end && dayKey && dayKey > range.end) return false;
      return true;
    })
    .sort((left, right) => {
      const dayCmp = String(gtaItemDate(right) || "").localeCompare(String(gtaItemDate(left) || ""));
      if (dayCmp) return dayCmp;
      const leftName = profileById(gtaItemUserId(left))?.full_name || "";
      const rightName = profileById(gtaItemUserId(right))?.full_name || "";
      return leftName.localeCompare(rightName, "fr");
    });
}

function renderPunchCorrectionInbox(options = {}) {
  if (!(hasOrgWideAccess() || hasDirectReports() || isPlanningVacationLead())) return "";
  const range = options.range || (teamPunchFilters.start && teamPunchFilters.end
    ? teamPunchFilters
    : getDefaultTeamPunchRange());
  const readOnly = isPunchReviewReadOnly();
  const pending = collectPunchCorrectionInbox(range, options.userIds);
  const filtered = filterTableRows("correction-inbox", pending, (item) => [
    profileById(gtaItemUserId(item))?.full_name,
    profileSearchText(profileById(gtaItemUserId(item))),
    gtaItemDate(item),
    formatPunchKind(item.punch_kind || item.punchKind || "in"),
    item.reason
  ].join(" "));
  const sorted = options.sortable
    ? sortedTableRows(filtered, "correction-inbox", (item, key) => {
      const profile = profileById(gtaItemUserId(item));
      if (key === "name") return profile?.full_name || "";
      if (key === "created") return gtaItemCreated(item) ? new Date(gtaItemCreated(item)).getTime() : 0;
      if (key === "date") return gtaItemDate(item) || "";
      if (key === "kind") return formatPunchKind(item.punch_kind || item.punchKind || "in");
      if (key === "time") return item.time || item.requested_time || "";
      if (key === "reason") return item.reason || "";
      if (key === "status") return item.status || "A valider";
      return "";
    })
    : filtered;
  const page = paginateList("correction-inbox", sorted, options.pageSize);
  const countLabel = `${filtered.length} demande${filtered.length > 1 ? "s" : ""}`;
  const body = `
      ${tableSearchBar("correction-inbox", "Nom, prénom, matricule")}
      <p class="hierarchy-meta">${readOnly
        ? "Demandes de rectification de votre équipe. La validation est faite par le traffic manager, le resource manager ou les RH."
        : (options.intro || "Demandes de correction d'entrée, de pause ou de sortie envoyées par les collaborateurs. Validez la demande pour appliquer l'horaire, refusez-la, ou rectifiez l'heure.")}</p>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              ${options.sortable ? `
              ${renderSortableTh("Collaborateur", "name", "correction-inbox", { pageKey: "correction-inbox" })}
              ${renderSortableTh("Date de demande", "created", "correction-inbox", { pageKey: "correction-inbox", firstDir: "desc" })}
              ${renderSortableTh("Date à corriger", "date", "correction-inbox", { pageKey: "correction-inbox", firstDir: "desc" })}
              ${renderSortableTh("Pointage", "kind", "correction-inbox", { pageKey: "correction-inbox" })}
              ${renderSortableTh("Heure demandée", "time", "correction-inbox", { pageKey: "correction-inbox" })}
              ${renderSortableTh("Motif", "reason", "correction-inbox", { pageKey: "correction-inbox" })}
              ${renderSortableTh("Statut", "status", "correction-inbox", { pageKey: "correction-inbox" })}` : `
              <th>Collaborateur</th>
              <th>Date de demande</th>
              <th>Date à corriger</th>
              <th>Pointage</th>
              <th>Heure demandée</th>
              <th>Motif</th>
              <th>Statut</th>`}
              ${readOnly ? "" : "<th></th>"}
            </tr>
          </thead>
          <tbody>
            ${page.items.length
              ? page.items.map((item) => {
                const userId = gtaItemUserId(item);
                const profile = profileById(userId);
                const created = gtaItemCreated(item);
                const canAct = canActOnPunchCorrection(item);
                return `
                <tr>
                  <td><strong>${escapeHtml(profile?.full_name || "Collaborateur")}</strong></td>
                  <td>${created ? formatDate(created) : "—"}</td>
                  <td>${formatDate(gtaItemDate(item))}</td>
                  <td>${escapeHtml(formatPunchKind(item.punch_kind || item.punchKind || "in"))}</td>
                  <td>${escapeHtml(item.time || item.requested_time || "—")}</td>
                  <td>${escapeHtml(item.reason || "—")}</td>
                  <td>${badge(item.status || "A valider")}</td>
                  ${readOnly ? "" : `<td class="delay-review-actions">${canAct
                    ? `<button type="button" class="primary gta-approve" data-gta-kind="corrections" data-gta-id="${escapeHtml(String(item.id))}">Valider</button>
                       <button type="button" class="outline-button gta-reject" data-gta-kind="corrections" data-gta-id="${escapeHtml(String(item.id))}">Refuser</button>
                       <button type="button" class="outline-button punch-rectify-btn" data-punch-rectify data-user-id="${escapeHtml(userId)}" data-day-key="${escapeHtml(String(gtaItemDate(item) || "").slice(0, 10))}" data-correction-id="${escapeHtml(String(item.id))}" data-punch-kind="${escapeHtml(item.punch_kind || item.punchKind || "in")}" data-requested-time="${escapeHtml(item.time || item.requested_time || "")}" data-reason="${escapeHtml(item.reason || "")}">Rectifier</button>`
                    : ""}</td>`}
                </tr>`;
              }).join("")
              : `<tr><td colspan="${readOnly ? 7 : 8}" class="empty-cell">${searchMissText("correction-inbox", "Aucune demande de rectification sur cette période.")}</td></tr>`}
          </tbody>
        </table>
      </div>
      ${renderTablePager(page)}`;
  if (options.fold) {
    return `
    <details class="planning-fold" data-planning-fold="corrections" data-guide="${options.guide || "planning-corrections"}"${planningState.correctionsOpen ? " open" : ""}>
      <summary>Demandes de rectification <span class="hierarchy-result-count">${countLabel}</span></summary>
      <div class="planning-fold-body">${body}</div>
    </details>`;
  }
  return `
    <article class="card table-card page-spacer" data-guide="${options.guide || "team-corrections"}">
      <div class="toolbar">
        <h3>Demandes de rectification</h3>
        <span class="hierarchy-result-count">${countLabel}</span>
      </div>
      ${body}
    </article>`;
}

function renderPendingDelayInbox(dailyRows, options = {}) {
  const range = options.range || (teamPunchFilters.start && teamPunchFilters.end
    ? teamPunchFilters
    : getDefaultTeamPunchRange());
  const readOnly = isPunchReviewReadOnly();
  const canReview = readOnly ? canSeeTeamPunchReview : (options.canReview || canRectifyCollaboratorPunches);
  let pending = collectDelayInboxItems(dailyRows, range, canReview);
  if (readOnly) pending = pending.filter((item) => item.request);
  if (options.userIds) pending = pending.filter((item) => options.userIds.has(item.row.userId));
  const filtered = filterTableRows("delay-inbox", pending, (item) => [
    item.row?.name,
    profileSearchText(item.profile),
    item.row?.dayKey,
    delayKindLabel(item.kind),
    item.request?.reason
  ].join(" "));
  const sorted = options.sortable
    ? sortedTableRows(filtered, "delay-inbox", (item, key) => {
      const created = gtaItemCreated(item.request) || (item.kind === "lunch" ? "" : item.row?.startTime) || "";
      if (key === "name") return item.row?.name || "";
      if (key === "created") return created ? new Date(created).getTime() : 0;
      if (key === "date") return item.row?.dayKey || "";
      if (key === "kind") return delayKindLabel(item.kind);
      if (key === "planned") return item.planned || "";
      if (key === "actual") return item.actual || "";
      if (key === "reason") return item.request?.reason || "";
      if (key === "delay") return Number(item.delayMin) || 0;
      if (key === "request") return item.request ? `Oui ${item.request.status || "A valider"}` : "Non";
      if (key === "status") return item.request?.status || "A valider";
      return "";
    })
    : filtered;
  const page = paginateList("delay-inbox", sorted, options.pageSize);
  const delayCount = `${filtered.length} retard${filtered.length > 1 ? "s" : ""}`;
  const inboxTitle = "Retards à valider";
  const delayBody = `
      ${tableSearchBar("delay-inbox", "Nom, prénom, matricule")}
      <p class="hierarchy-meta">${readOnly
        ? "Consultation : retards de votre équipe ayant fait l'objet d'une demande de rectification, d'arrivée ou de pause déjeuner. La validation et la rectification sont faites par le traffic manager, le resource manager ou les RH."
        : options.intro || "Chaque ligne distingue le retard d'arrivée et le retard de pause déjeuner. Une demande de correction d'entrée ou de reprise de pause apparaît sur le type correspondant. Validez le retard s'il est réel, ou rectifiez l'horaire concerné."}</p>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              ${options.sortable ? `
              ${renderSortableTh("Collaborateur", "name", "delay-inbox", { pageKey: "delay-inbox" })}
              ${renderSortableTh("Date de demande", "created", "delay-inbox", { pageKey: "delay-inbox", firstDir: "desc" })}
              ${renderSortableTh("Date à corriger", "date", "delay-inbox", { pageKey: "delay-inbox", firstDir: "desc" })}
              ${renderSortableTh("Type de retard", "kind", "delay-inbox", { pageKey: "delay-inbox" })}
              ${renderSortableTh("Heure prévue", "planned", "delay-inbox", { pageKey: "delay-inbox" })}
              ${renderSortableTh("Heure effective", "actual", "delay-inbox", { pageKey: "delay-inbox" })}
              ${renderSortableTh("Motif", "reason", "delay-inbox", { pageKey: "delay-inbox" })}
              ${renderSortableTh("Retard", "delay", "delay-inbox", { pageKey: "delay-inbox", firstDir: "desc" })}
              ${renderSortableTh("Demande de correction", "request", "delay-inbox", { pageKey: "delay-inbox" })}
              ${renderSortableTh("Statut", "status", "delay-inbox", { pageKey: "delay-inbox" })}` : `
              <th>Collaborateur</th>
              <th>Date de demande</th>
              <th>Date à corriger</th>
              <th>Type de retard</th>
              <th>Heure prévue</th>
              <th>Heure effective</th>
              <th>Motif</th>
              <th>Retard</th>
              <th>Demande de correction</th>
              <th>Statut</th>`}
              ${readOnly ? "" : "<th></th>"}
            </tr>
          </thead>
          <tbody>
            ${page.items.length
              ? page.items.map(({ row, kind, delayMin, request, planned, actual }) => {
                const created = gtaItemCreated(request) || (kind === "lunch" ? "" : row.startTime) || "";
                const motif = request?.reason || "";
                return `
                <tr>
                  <td><strong>${escapeHtml(row.name)}</strong></td>
                  <td>${created ? formatDate(created) : "—"}</td>
                  <td>${formatDate(row.dayKey)}</td>
                  <td>${escapeHtml(delayKindLabel(kind))}</td>
                  <td>${escapeHtml(planned || "—")}</td>
                  <td>${escapeHtml(actual || "—")}</td>
                  <td>${escapeHtml(motif || "—")}</td>
                  <td><strong>${delayMin} min</strong></td>
                  <td>${request ? `Oui ${badge(request.status || "A valider")}` : "Non"}</td>
                  <td>${badge(request?.status || "A valider")}</td>
                  ${readOnly ? "" : `<td class="delay-review-actions">
                    <button type="button" class="primary" data-delay-confirm data-user-id="${escapeHtml(row.userId)}" data-day-key="${escapeHtml(row.dayKey)}" data-delay-kind="${escapeHtml(kind)}" data-delay-min="${delayMin}">Valider</button>
                    <button type="button" class="outline-button punch-rectify-btn" data-punch-rectify data-user-id="${escapeHtml(row.userId)}" data-day-key="${escapeHtml(row.dayKey)}">Rectifier</button>
                  </td>`}
                </tr>`;
              }).join("")
              : `<tr><td colspan="${readOnly ? 10 : 11}" class="empty-cell">${searchMissText("delay-inbox", readOnly ? "Aucune demande de rectification sur cette période." : "Aucun retard à valider sur cette période.")}</td></tr>`}
          </tbody>
        </table>
      </div>
      ${renderTablePager(page)}`;
  if (options.fold) {
    return `
    <details class="planning-fold" data-planning-fold="delays" data-guide="${options.guide || "planning-delays"}"${planningState.delaysOpen ? " open" : ""}>
      <summary>${inboxTitle} <span class="hierarchy-result-count">${delayCount}</span></summary>
      <div class="planning-fold-body">${delayBody}</div>
    </details>`;
  }
  return `
    <article class="card table-card page-spacer" data-guide="${options.guide || "team-delays"}">
      <div class="toolbar">
        <h3>${inboxTitle}</h3>
        <span class="hierarchy-result-count">${delayCount}</span>
      </div>
      ${delayBody}
    </article>`;
}

function sanitizePunchReason(value) {
  return String(value || "").replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim().slice(0, 400);
}

function pickPunchOfKind(rows, kind) {
  const matches = (rows || []).filter((row) => {
    const type = row.punch_type || row.type;
    return type === kind;
  }).sort((a, b) => new Date(a.punched_at || a.time) - new Date(b.punched_at || b.time));
  if (!matches.length) return null;
  return kind === "out" ? matches[matches.length - 1] : matches[0];
}

function currentPunchTimesForDay(rows) {
  const times = {};
  PUNCH_KIND_OPTIONS.forEach(({ value }) => {
    const punch = pickPunchOfKind(rows, value);
    times[value] = punch ? formatTime(punch.punched_at || punch.time) : "";
  });
  return times;
}

function assertPunchTimesOrder(times) {
  const sequence = ["in", "break_start", "break_end", "out"]
    .map((kind) => ({ kind, minutes: hhmmToMinutes(times[kind]) }))
    .filter((item) => item.minutes != null);
  for (let index = 1; index < sequence.length; index += 1) {
    if (sequence[index].minutes < sequence[index - 1].minutes) {
      throw new Error("Les heures doivent se suivre : entrée, pause, reprise, puis sortie.");
    }
  }
}

async function loadPunchesForUserDay(userId, dayKey) {
  if (!usesDatabase()) {
    return (appData.teamPunches || []).filter((row) => {
      const normalized = normalizeTeamPunchRow(row);
      return normalized.userId === userId && normalized.punchDate === dayKey;
    });
  }
  const range = companyDayUtcRange(dayKey);
  if (!range) return [];
  const { data, error } = await supabaseClient
    .from("time_punches")
    .select(PUNCH_CORE_COLUMNS)
    .eq("user_id", userId)
    .gte("punched_at", range.start)
    .lte("punched_at", range.end)
    .order("punched_at", { ascending: true });
  if (error) throw error;
  return data || [];
}

async function upsertPunchAt(userId, dayKey, kind, hhmm, existingRows = []) {
  if (!PUNCH_KIND_OPTIONS.some((item) => item.value === kind)) {
    throw new Error("Type de pointage invalide.");
  }
  const time = parseHhmm(hhmm);
  if (!time) return null;
  const punchedAt = companyDateTimeIso(dayKey, time);
  if (!punchedAt) throw new Error("Heure invalide.");
  const matches = (existingRows || []).filter((row) => punchKindOf(row) === kind);
  const current = pickPunchOfKind(existingRows, kind);
  if (usesDatabase()) {
    if (matches.length) {
      for (const row of matches) {
        if (!row?.id) continue;
        const { error } = await supabaseClient
          .from("time_punches")
          .update({ punched_at: punchedAt })
          .eq("id", row.id);
        if (error) throw error;
        row.punched_at = punchedAt;
        row.punch_type = kind;
        if (row.time) row.time = punchedAt;
      }
      noteTeamPunchesChanged();
      return { id: current?.id, action: "update" };
    }
    await insertTimePunch({
      user_id: userId,
      punch_type: kind,
      punched_at: punchedAt
    });
    noteTeamPunchesChanged();
    return { action: "insert" };
  }
  const punches = appData.teamPunches || [];
  if (matches.length) {
    matches.forEach((row) => {
      row.punched_at = punchedAt;
      row.punch_type = kind;
      if (row.time) row.time = punchedAt;
    });
  } else {
    const profile = profileById(userId);
    punches.push({
      id: `demo-${userId}-${kind}-${dayKey}`,
      user_id: userId,
      punch_type: kind,
      punched_at: punchedAt,
      punch_date: dayKey,
      profiles: { full_name: profile?.full_name, email: profile?.email }
    });
    appData.teamPunches = punches;
  }
  noteTeamPunchesChanged();
  return { action: current ? "update" : "insert" };
}

async function recordPunchRectification({ userId, dayKey, kind, time, reason }) {
  const payload = {
    user_id: userId,
    punch_date: dayKey,
    requested_time: time,
    punch_kind: kind,
    reason,
    status: "Approuve",
    reviewed_by: session?.user?.id || null,
    reviewed_at: new Date().toISOString()
  };
  if (usesDatabase()) {
    await insertPunchCorrectionRow(payload);
    return;
  }
  const rows = getPunchCorrections();
  rows.unshift({
    id: Date.now(),
    userId,
    date: dayKey,
    time,
    punchKind: kind,
    reason,
    status: "Approuve",
    reviewedBy: session?.user?.id,
    reviewedByName: getUserName(),
    created: new Date().toISOString()
  });
  saveGtaStore("punchCorrections", rows);
}

async function applyApprovedPunchCorrection(item) {
  const userId = gtaItemUserId(item);
  const dayKey = gtaItemDate(item);
  const kind = item.punch_kind || item.punchKind || "in";
  const time = parseHhmm(item.time || item.requested_time);
  if (!userId || !dayKey || !time) return;
  if (!canReviewDelay(userId)) {
    throw new Error("Vous ne pouvez pas modifier ces horaires.");
  }
  const existing = await loadPunchesForUserDay(userId, dayKey);
  await upsertPunchAt(userId, dayKey, kind, time, existing);
}

async function rectifyCollaboratorPunchDay({ userId, dayKey, times, reason }) {
  if (!canWriteModule("team-punches") && !isPlanningVacationLead()) {
    throw new Error("Droit d'écriture manquant sur Mon équipe.");
  }
  if (!canReviewDelay(userId)) {
    throw new Error("Seul le manager, le traffic manager, le resource manager ou le RH peut rectifier le pointage d'un collaborateur.");
  }
  const motif = sanitizePunchReason(reason);
  if (motif.length < 4) throw new Error("Indiquez un motif (au moins 4 caractères).");
  const existing = await loadPunchesForUserDay(userId, dayKey);
  const currentTimes = currentPunchTimesForDay(existing);
  const nextTimes = { ...currentTimes };
  const changed = [];
  PUNCH_KIND_OPTIONS.forEach(({ value }) => {
    const next = parseHhmm(times[value]);
    if (!next) return;
    nextTimes[value] = next;
    if (next !== currentTimes[value]) changed.push({ kind: value, time: next });
  });
  if (!changed.length) throw new Error("Aucune heure n'a été modifiée.");
  assertPunchTimesOrder(nextTimes);
  for (const item of changed) {
    const rows = await loadPunchesForUserDay(userId, dayKey);
    await upsertPunchAt(userId, dayKey, item.kind, item.time, rows);
    await recordPunchRectification({
      userId,
      dayKey,
      kind: item.kind,
      time: item.time,
      reason: motif
    });
  }
  await closeDelayCorrections(userId, dayKey, "", "Approuve");
  const stats = await dayStatsFromPunches(userId, dayKey);
  try {
    await upsertDelayReview({
      userId,
      dayKey,
      delayMin: stats.startDelayMin,
      status: "Rectifie",
      delayKind: "start"
    });
    await upsertDelayReview({
      userId,
      dayKey,
      delayMin: stats.lunchDelayMin,
      status: "Rectifie",
      delayKind: "lunch"
    });
  } catch (error) {
    if (!isMissingDbObjectError(error) && !String(error.message || "").includes("n'est pas encore déployée")) {
      throw error;
    }
  }
}

async function closeOnePunchCorrection(correctionId, status) {
  const item = getPunchCorrections().find((row) => String(row.id) === String(correctionId));
  if (!item) return;
  if (usesDatabase() && item.id) {
    await updateWithOptionalFields("punch_corrections", { status }, "id", item.id, []);
  }
  const next = getPunchCorrections().map((row) => (
    String(row.id) === String(correctionId) ? { ...row, status } : row
  ));
  if (usesDatabase()) appData.punchCorrections = next;
  else saveGtaStore("punchCorrections", next);
}

async function settleRectifiedDelayKinds(userId, dayKey, punchKinds) {
  const delayKinds = [...new Set((punchKinds || []).map((kind) => delayKindFromPunchKind(kind)).filter(Boolean))];
  if (!delayKinds.length) return;
  const stats = await dayStatsFromPunches(userId, dayKey);
  for (const delayKind of delayKinds) {
    await closeDelayCorrections(userId, dayKey, delayKind, "Approuve");
    await upsertDelayReview({
      userId,
      dayKey,
      delayMin: delayKind === "lunch" ? stats.lunchDelayMin : stats.startDelayMin,
      status: "Rectifie",
      delayKind
    });
  }
}

async function rectifyFromCorrectionRequest({ correctionId, userId, dayKey, times, reason }) {
  if (!canWriteModule("team-punches") && !isPlanningVacationLead()) {
    throw new Error("Droit d'écriture manquant sur Mon équipe.");
  }
  if (!canReviewDelay(userId)) {
    throw new Error("Seul le manager, le traffic manager, le resource manager ou le RH peut rectifier le pointage d'un collaborateur.");
  }
  const item = getPunchCorrections().find((row) => String(row.id) === String(correctionId));
  if (!item) throw new Error("Demande de rectification introuvable.");
  const motif = sanitizePunchReason(reason);
  if (motif.length < 4) throw new Error("Indiquez un motif (au moins 4 caractères).");
  const existing = await loadPunchesForUserDay(userId, dayKey);
  const currentTimes = currentPunchTimesForDay(existing);
  const nextTimes = { ...currentTimes };
  const changed = [];
  PUNCH_KIND_OPTIONS.forEach(({ value }) => {
    const next = parseHhmm(times[value]);
    if (!next) return;
    nextTimes[value] = next;
    if (next !== currentTimes[value]) changed.push({ kind: value, time: next });
  });
  if (changed.length) assertPunchTimesOrder(nextTimes);
  for (const punch of changed) {
    const rows = await loadPunchesForUserDay(userId, dayKey);
    await upsertPunchAt(userId, dayKey, punch.kind, punch.time, rows);
    await recordPunchRectification({
      userId,
      dayKey,
      kind: punch.kind,
      time: punch.time,
      reason: motif
    });
  }
  const requestKind = item.punch_kind || item.punchKind || "in";
  const settledKinds = [...new Set([requestKind, ...changed.map((punch) => punch.kind)])];
  await settleRectifiedDelayKinds(userId, dayKey, settledKinds);
  if (!delayKindFromPunchKind(requestKind)) await closeOnePunchCorrection(correctionId, "Approuve");
}

async function dayStatsFromPunches(userId, dayKey) {
  const refreshed = await loadPunchesForUserDay(userId, dayKey);
  const punches = refreshed.map((row) => ({
    type: row.punch_type || row.type,
    time: row.punched_at || row.time,
    workLocation: row.work_location || row.workLocation || null,
    disconnect_reason: row.disconnect_reason || null
  }));
  const summary = getDayShiftSummaryFromPunches(punches, profileById(userId));
  return analyzeWorkedDay({ ...summary, userId, dayKey, punches }, profileById(userId));
}

function knownPunchTimesForDay(userId, dayKey) {
  return currentPunchTimesForDay((appData.teamPunches || []).filter((row) => {
    const normalized = normalizeTeamPunchRow(row);
    return normalized.userId === userId && normalized.punchDate === dayKey;
  }));
}

function manualDelayMinutes({ userId, dayKey, kind, time, breakStart }) {
  const end = hhmmToMinutes(time);
  if (end == null) return 0;
  const shift = getActiveShift(profileById(userId), dayKey);
  if (kind === "lunch") {
    const start = hhmmToMinutes(breakStart);
    if (start == null) return 0;
    return end - start - (Number(shift.lunchMin) || 60);
  }
  return end - shiftArrivalLimitMin(shift);
}

function manualDelayProblem(input) {
  const { userId, dayKey, kind, time, breakStart, reason } = input;
  if (!canReviewDelay(userId)) {
    return "Seul le manager, le traffic manager, le resource manager ou le RH peut ajouter un retard.";
  }
  if (dayKey > toDateKey(new Date())) return "On ne peut pas ajouter un retard sur une date future.";
  const imported = importedPlannedHours(userId, dayKey);
  const planned = imported == null ? isWorkingDayKey(dayKey, profileById(userId)) : imported > 0;
  if (!planned) return "Aucune heure n'est prévue ce jour-là : pas de retard possible.";
  const shift = getActiveShift(profileById(userId), dayKey);
  if (kind === "lunch") {
    if (!parseHhmm(breakStart)) return "Choisissez l'heure de début de la pause.";
    if (!parseHhmm(time)) return "Choisissez l'heure de retour de pause.";
  } else if (!parseHhmm(time)) {
    return "Choisissez l'heure d'arrivée.";
  }
  if (sanitizePunchReason(reason).length < 4) return "Indiquez un motif (au moins 4 caractères).";
  if (!(manualDelayMinutes(input) > 0)) {
    if (kind === "lunch") {
      const lunch = Number(shift.lunchMin) || 60;
      const limit = hhmmToMinutes(breakStart) + lunch;
      const limitText = `${String(Math.floor(limit / 60) % 24).padStart(2, "0")}:${String(limit % 60).padStart(2, "0")}`;
      return `La pause déjeuner autorisée est de ${lunch} min : avec un début à ${parseHhmm(breakStart)}, le retour doit être après ${limitText}.`;
    }
    return `L'heure d'arrivée doit être après ${shiftArrivalLimit(shift)} pour compter un retard.`;
  }
  return "";
}

async function addManualDelay(input) {
  const problem = manualDelayProblem(input);
  if (problem) throw new Error(problem);
  const { userId, dayKey, kind, reason } = input;
  const times = kind === "lunch"
    ? { break_start: parseHhmm(input.breakStart), break_end: parseHhmm(input.time) }
    : { in: parseHhmm(input.time) };
  const current = currentPunchTimesForDay(await loadPunchesForUserDay(userId, dayKey));
  if (Object.entries(times).some(([key, value]) => current[key] !== value)) {
    await rectifyCollaboratorPunchDay({ userId, dayKey, times, reason });
  }
  const stats = await dayStatsFromPunches(userId, dayKey);
  const delayKind = kind === "lunch" ? "lunch" : "start";
  const kindDelay = delayKind === "lunch" ? stats.lunchDelayMin : stats.startDelayMin;
  const delayMin = Math.max(kindDelay, manualDelayMinutes(input));
  await upsertDelayReview({ userId, dayKey, delayMin, status: "Confirme", delayKind });
}

function renderManualDelayBlock(userId, dayKey, { withButton = true, hidden = false } = {}) {
  if (!canReviewDelay(userId) || dayKey > toDateKey(new Date())) return "";
  const known = knownPunchTimesForDay(userId, dayKey);
  const [breakHour, breakMinute] = String(known.break_start || "").split(":");
  return `
      <div class="planning-delay-add" data-manual-delay${hidden ? " hidden" : ""}>
        <h4>Ajouter un retard</h4>
        <p class="hierarchy-meta">Pour un retard que l'arrivée n'a pas remonté, en début de service ou au retour de la pause déjeuner. L'heure saisie remplace l'horaire et le retard est enregistré comme confirmé.</p>
        <label>Type de retard
          <select name="delay_kind">
            <option value="start">Début de service</option>
            <option value="lunch">Retour de pause déjeuner</option>
          </select>
        </label>
        <label data-delay-break-start hidden>Début de la pause
          <span class="time-24">
            ${time24Select("delay_break_hour", "Heure", 23, false, breakHour)}
            <span aria-hidden="true">:</span>
            ${time24Select("delay_break_minute", "Minute", 59, false, breakMinute)}
          </span>
        </label>
        <label><span data-delay-time-label>Heure d'arrivée</span>
          <span class="time-24">
            ${time24Select("delay_hour", "Heure", 23, false)}
            <span aria-hidden="true">:</span>
            ${time24Select("delay_minute", "Minute", 59, false)}
          </span>
        </label>
        <label>Motif <textarea name="delay_reason" rows="2" maxlength="240" placeholder="commentaire..."></textarea></label>
        <p class="data-note" data-planning-delay-error role="alert" hidden></p>
        ${withButton ? `
        <div class="punch-rectify-actions">
          <button type="button" class="outline-button" data-planning-delay-add>Ajouter le retard</button>
        </div>` : ""}
      </div>`;
}

function readManualDelayForm(root, userId, dayKey) {
  const value = (name) => root.querySelector(`[name='${name}']`)?.value || "";
  const join = (hour, minute) => (hour && minute ? `${hour}:${minute}` : "");
  return {
    userId,
    dayKey,
    kind: value("delay_kind") === "lunch" ? "lunch" : "start",
    time: join(value("delay_hour"), value("delay_minute")),
    breakStart: join(value("delay_break_hour"), value("delay_break_minute")),
    reason: value("delay_reason")
  };
}

function submitManualDelay(root, userId, dayKey, onDone) {
  const input = readManualDelayForm(root, userId, dayKey);
  const problem = manualDelayProblem(input);
  const errorBox = root.querySelector("[data-planning-delay-error]");
  if (errorBox) {
    errorBox.textContent = problem;
    errorBox.hidden = !problem;
  }
  if (problem) return;
  withAction(async () => {
    await addManualDelay(input);
    onDone();
    if (usesDatabase()) {
      dataStamp.teamPunches = 0;
      dataStamp.gta = 0;
    }
  });
}

function bindManualDelayBlock(root, userId, dayKey, onDone) {
  root.querySelector("[name='delay_kind']")?.addEventListener("change", (event) => {
    const lunch = event.currentTarget.value === "lunch";
    root.querySelector("[data-delay-break-start]").hidden = !lunch;
    root.querySelector("[data-delay-time-label]").textContent = lunch ? "Heure de retour de pause" : "Heure d'arrivée";
  });
  root.querySelector("[data-planning-delay-add]")?.addEventListener("click", () => {
    submitManualDelay(root, userId, dayKey, onDone);
  });
}

function closePunchRectifyDialog() {
  document.removeEventListener("keydown", onPunchRectifyKeydown);
  document.getElementById("punch-rectify-overlay")?.remove();
}

function onPunchRectifyKeydown(event) {
  if (event.key === "Escape") closePunchRectifyDialog();
}

function openPunchRectifyDialog(userId, dayKey, preset = {}) {
  if (!canReviewDelay(userId)) return;
  closePunchRectifyDialog();
  const profile = profileById(userId);
  const rows = (appData.teamPunches || []).filter((row) => {
    const normalized = normalizeTeamPunchRow(row);
    return normalized.userId === userId && normalized.punchDate === dayKey;
  });
  const times = currentPunchTimesForDay(rows);
  const punchKind = String(preset.punchKind || "");
  const requestedTime = parseHhmm(preset.requestedTime);
  if (punchKind && requestedTime && Object.prototype.hasOwnProperty.call(times, punchKind)) {
    times[punchKind] = requestedTime;
  }
  const correctionId = String(preset.correctionId || "");
  const presetReason = String(preset.reason || "");
  const overlay = document.createElement("div");
  overlay.id = "punch-rectify-overlay";
  overlay.className = "punch-rectify-overlay";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-labelledby", "punch-rectify-title");
  overlay.innerHTML = `
    <form id="punch-rectify-form" class="punch-rectify-card">
      <h3 id="punch-rectify-title">Rectifier les horaires</h3>
      <p class="hierarchy-meta">${escapeHtml(profile?.full_name || "Collaborateur")} · ${escapeHtml(formatDate(dayKey))}</p>
      <p class="data-note">Utilisez cette correction lorsque le retard affiché n'est pas réel (oubli de badge, pause non enregistrée, heure erronée). Les heures EDS / retards sont recalculées.</p>
      <div class="form-row">
        <label>Entrée <input type="time" name="in" value="${escapeHtml(times.in)}"></label>
        <label>Sortie <input type="time" name="out" value="${escapeHtml(times.out)}"></label>
      </div>
      <div class="form-row">
        <label>Début pause <input type="time" name="break_start" value="${escapeHtml(times.break_start)}"></label>
        <label>Fin pause <input type="time" name="break_end" value="${escapeHtml(times.break_end)}"></label>
      </div>
      <label class="popup-comment-field">
        Commentaire
        <textarea name="reason" rows="6" required minlength="4" maxlength="400" placeholder="Ex. : arrivée à l'heure, oubli d'enregistrer">${escapeHtml(presetReason)}</textarea>
      </label>
      <input type="hidden" name="userId" value="${escapeHtml(userId)}">
      <input type="hidden" name="dayKey" value="${escapeHtml(dayKey)}">
      <input type="hidden" name="correctionId" value="${escapeHtml(correctionId)}">
      <div class="punch-rectify-actions">
        <button type="button" class="outline-button" data-punch-rectify-close>Annuler</button>
        <button type="submit" class="primary">Enregistrer</button>
      </div>
      ${renderManualDelayBlock(userId, dayKey)}
    </form>`;
  const close = () => closePunchRectifyDialog();
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) close();
  });
  overlay.querySelector("[data-punch-rectify-close]")?.addEventListener("click", close);
  bindManualDelayBlock(overlay, userId, dayKey, close);
  overlay.querySelector("#punch-rectify-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const targetUserId = String(data.get("userId") || "");
    const targetDay = String(data.get("dayKey") || "");
    withAction(async () => {
      const correctionId = String(data.get("correctionId") || "");
      const times = {
        in: data.get("in"),
        out: data.get("out"),
        break_start: data.get("break_start"),
        break_end: data.get("break_end")
      };
      if (correctionId) {
        await rectifyFromCorrectionRequest({
          correctionId,
          userId: targetUserId,
          dayKey: targetDay,
          times,
          reason: data.get("reason")
        });
      } else {
        await rectifyCollaboratorPunchDay({
          userId: targetUserId,
          dayKey: targetDay,
          times,
          reason: data.get("reason")
        });
      }
      closePunchRectifyDialog();
      if (usesDatabase()) {
        dataStamp.teamPunches = 0;
        dataStamp.gta = 0;
      }
    });
  });
  document.body.appendChild(overlay);
  overlay.querySelector("textarea[name='reason']")?.focus();
  document.addEventListener("keydown", onPunchRectifyKeydown);
}

function punchKindOf(punch) {
  return String(punch?.type || punch?.punch_type || "");
}

function punchCalcDayKey(punch) {
  return punchWorkDayKey(punch) || companyDateKey(punch?.time || punch?.punched_at) || "";
}

function punchCalcTimeMs(punch, dayKey) {
  if (!punch) return NaN;
  if (isMidnightAutoOut(punch)) return punchTimeMs(punch);
  const key = dayKey || punchCalcDayKey(punch);
  const raw = punch.time || punch.punched_at;
  if (!key || !raw) return punchTimeMs(punch);
  const hhmm = formatTime(raw);
  if (!/^\d{2}:\d{2}$/.test(hhmm)) return punchTimeMs(punch);
  const iso = companyDateTimeIso(key, hhmm);
  const ms = iso ? new Date(iso).getTime() : NaN;
  return Number.isFinite(ms) ? ms : punchTimeMs(punch);
}

function canonicalDayPunches(punches) {
  const list = [...(punches || [])].sort((left, right) => punchTimeMs(left) - punchTimeMs(right));
  const firstOf = (kind) => list.find((punch) => punchKindOf(punch) === kind) || null;
  const lastOut = [...list].reverse().find((punch) => punchKindOf(punch) === "out") || null;
  return [firstOf("in"), firstOf("break_start"), firstOf("break_end"), lastOut]
    .filter(Boolean)
    .sort((left, right) => punchCalcTimeMs(left) - punchCalcTimeMs(right));
}

function groupPunchesByWorkDay(punches) {
  const groups = new Map();
  (punches || []).forEach((punch) => {
    const dayKey = punchCalcDayKey(punch);
    if (!dayKey) return;
    const bucket = groups.get(dayKey) || [];
    bucket.push(punch);
    groups.set(dayKey, bucket);
  });
  return groups;
}

function companyRangeBounds(startStr, endStr) {
  const start = companyDayUtcRange(startStr);
  const end = companyDayUtcRange(endStr);
  return {
    start: start ? new Date(start.start).getTime() : new Date(`${startStr}T00:00:00`).getTime(),
    end: end ? new Date(end.end).getTime() - 1 : new Date(`${endStr}T23:59:59`).getTime()
  };
}

function computeWorkedMsInRange(punches, startStr, endStr, profile = appData.profile) {
  const bounds = companyRangeBounds(startStr, endStr);
  const now = Date.now();
  let total = 0;
  groupPunchesByWorkDay(punches).forEach((dayPunches, dayKey) => {
    if (dayKey < startStr || dayKey > endStr) return;
    const sorted = canonicalDayPunches(dayPunches);
    let workStart = null;
    const closeSegment = (rawEnd, punch) => {
      if (workStart === null) return;
      let sessionEnd = Math.min(rawEnd, bounds.end, now);
      if (sessionNeedsVacationCap(workStart, punch, now)) {
        sessionEnd = forgottenSessionEndMs(workStart, sessionEnd, profile);
      }
      const sessionStart = Math.max(workStart, bounds.start);
      if (sessionEnd > sessionStart) total += sessionEnd - sessionStart;
      workStart = null;
    };
    sorted.forEach((punch) => {
      const time = punchCalcTimeMs(punch, dayKey);
      if (!Number.isFinite(time) || time > now + PUNCH_FUTURE_SLACK_MS) return;
      const kind = punchKindOf(punch);
      if (kind === "in" || kind === "break_end") {
        workStart = time;
        return;
      }
      if (kind === "break_start" && workStart !== null) {
        closeSegment(time, null);
        return;
      }
      if (kind === "out" && workStart !== null) {
        closeSegment(time, punch);
      }
    });
    if (workStart !== null) closeSegment(now, null);
  });
  return total;
}

function splitCollaboratorName(fullName) {
  const parts = String(fullName || "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return { prenom: "—", nom: "—" };
  if (parts.length === 1) return { prenom: parts[0], nom: "—" };
  return { prenom: parts[0], nom: parts.slice(1).join(" ") };
}

function collaboratorIsLogged(userId) {
  const today = companyDateKey();
  const punches = (appData.teamPunches || [])
    .filter((row) => row.user_id === userId && companyDateKey(row.punched_at || row.time) === today)
    .map((row) => ({ type: row.punch_type || row.type, time: row.punched_at || row.time }))
    .sort((a, b) => new Date(a.time) - new Date(b.time));
  const last = [...punches].reverse().find((punch) => punch.type && punch.type !== "status_change");
  return Boolean(last && last.type !== "out");
}

function rectificationCountForUser(userId, start, end) {
  return getPunchCorrections().filter((item) => {
    const id = item.userId || item.user_id;
    if (id !== userId) return false;
    const day = String(item.date || item.punch_date || "").slice(0, 10);
    if (start && end && day) return day >= start && day <= end;
    return true;
  }).length;
}

function renderTeamPunchRoster(profiles, range) {
  const rows = profiles || [];
  if (!rows.length) {
    return `<article class="card"><p class="empty-state">Aucun collaborateur dans votre périmètre.</p></article>`;
  }
  const filtered = filterTableRows("team-roster", rows, (profile) => [
    profileSearchText(profile),
    getManagerNameForProfile(profile.id)
  ].join(" "));
  const page = paginateList("team-roster", filtered);
  return `
    <article class="card table-card page-spacer" data-guide="team-roster">
      <div class="toolbar"><h3>Collaborateurs</h3></div>
      ${tableSearchBar("team-roster")}
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Matricule</th>
              <th>Manager</th>
              <th>Nom</th>
              <th>Prénom</th>
              <th>BU</th>
              <th>Logué</th>
              <th>Demandes de rectification</th>
            </tr>
          </thead>
          <tbody>
            ${page.items.length ? page.items.map((profile) => {
              const name = splitCollaboratorName(profile.full_name);
              const logged = collaboratorIsLogged(profile.id);
              const count = rectificationCountForUser(profile.id, range?.start, range?.end);
              const manager = getManagerNameForProfile(profile.id) || "—";
              return `<tr>
                <td>${escapeHtml(getProfileMatricule(profile.id) || "—")}</td>
                <td>${escapeHtml(manager)}</td>
                <td>${escapeHtml(name.nom)}</td>
                <td>${escapeHtml(name.prenom)}</td>
                <td>${escapeHtml(profile.division_name || "—")}</td>
                <td>${logged ? badge("Oui") : badge("Non")}</td>
                <td>${count}</td>
              </tr>`;
            }).join("") : `<tr><td colspan="7" class="empty-cell">${searchMissText("team-roster", "Aucun collaborateur dans votre périmètre.")}</td></tr>`}
          </tbody>
        </table>
      </div>
      ${renderTablePager(page)}
    </article>`;
}

function summarizeTeamPunchesByUser(punches, profiles, startStr, endStr) {
  const byUser = new Map();
  punches.forEach((row) => {
    if (!byUser.has(row.user_id)) byUser.set(row.user_id, []);
    byUser.get(row.user_id).push({
      type: row.punch_type,
      time: row.punched_at,
      disconnect_reason: row.disconnect_reason || row.disconnectReason || null
    });
  });

  return profiles.map((profile) => {
    const userPunches = byUser.get(profile.id) || [];
    let workedMs = computeWorkedMsInRange(userPunches, startStr, endStr, profile);
    if (isAdminVacationProfile(profile)) {
      const punchedDays = new Set(userPunches.map((punch) => companyDateKey(punch.time)).filter(Boolean));
      eachDateKey(startStr, endStr, (dayKey) => {
        if (punchedDays.has(dayKey)) return;
        if (!shouldCreditAdminVacationDay(profile, dayKey, null)) return;
        workedMs += (Number(getActiveShift(profile, dayKey).plannedHours) || 8) * 3600000;
      });
    }
    return {
      profile,
      punchCount: userPunches.length,
      workedMs
    };
  });
}

function getDayShiftSummaryFromPunches(punches, profile = appData.profile) {
  const sorted = [...punches].sort((a, b) => new Date(a.time) - new Date(b.time));
  const startPunch = sorted.find((punch) => punch.type === "in");
  const endPunch = [...sorted].reverse().find((punch) => punch.type === "out");
  const lastPunch = sorted[sorted.length - 1];
  const dayKey = sorted.length ? punchWorkDayKey(sorted[0]) || companyDateKey(sorted[0].time) : "";
  const isToday = Boolean(dayKey) && dayKey === companyDateKey();

  return {
    startTime: startPunch?.time || null,
    endTime: endPunch?.time || null,
    autoOut: isAutoClockOutPunch(endPunch),
    breakDurationMs: computeBreakDuration(sorted, null, profile),
    workedMs: dayKey ? computeWorkedMsInRange(sorted, dayKey, dayKey, profile) : 0,
    workLocation: getDayWorkLocation(sorted),
    isDayClosed: lastPunch?.type === "out",
    hasStarted: Boolean(startPunch),
    isToday
  };
}

function formatDayEndTime(summary) {
  if (summary.autoOut && isMidnightAutoOut({ type: "out", time: summary.endTime, disconnect_reason: AUTO_CLOCK_OUT_REASON })) return "00:00";
  if (summary.endTime) return formatTime(summary.endTime);
  if (summary.hasStarted && !summary.isDayClosed) return "En cours";
  return "—";
}

function summarizeTeamPunchesByDay(teamPunchesRows, startStr, endStr) {
  const byUserDay = new Map();

  teamPunchesRows.forEach((row) => {
    const normalized = normalizeTeamPunchRow(row);
    const dayKey = normalized.punchDate || companyDateKey(normalized.time);
    if (!dayKey || dayKey < startStr || dayKey > endStr) return;

    const mapKey = `${normalized.userId}|${dayKey}`;
    if (!byUserDay.has(mapKey)) {
      byUserDay.set(mapKey, {
        userId: normalized.userId,
        name: normalized.name,
        email: normalized.email,
        dayKey,
        punches: []
      });
    }
    byUserDay.get(mapKey).punches.push({
      id: normalized.id,
      type: normalized.type,
      time: normalized.time,
      workLocation: normalized.workLocation,
      workStatus: normalized.workStatus,
      disconnect_reason: normalized.disconnectReason || null
    });
  });

  const summarized = [...byUserDay.values()]
    .map((entry) => {
      const summary = getDayShiftSummaryFromPunches(entry.punches, profileById(entry.userId));
      const workLocation = summary.workLocation
        || getDayWorkLocation(entry.punches)
        || getTeamDayWorkLocation(entry.userId, entry.dayKey);
      return {
        ...entry,
        ...summary,
        workLocation,
        matricule: getProfileMatricule(entry.userId),
        managerName: getManagerNameForProfile(entry.userId)
      };
    });
  return appendAdminVacationCreditDays(summarized, teamPunchesRows, startStr, endStr)
    .sort((a, b) => {
      const dayCmp = b.dayKey.localeCompare(a.dayKey);
      if (dayCmp !== 0) return dayCmp;
      return (a.name || "").localeCompare(b.name || "", "fr");
    });
}

function downloadCsv(filename, headers, rows) {
  const sep = ";";
  const CSV_FORMULA_TRIGGERS = /^[=+\-@\t\r]/;
  const escapeCell = (value) => {
    let text = String(value ?? "");
    if (CSV_FORMULA_TRIGGERS.test(text) && !/^-\d+(?:[.,]\d+)?$/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  };
  const lines = [
    headers.map(escapeCell).join(sep),
    ...rows.map((row) => row.map(escapeCell).join(sep))
  ];
  const blob = new Blob([`\uFEFF${lines.join("\n")}`], { type: "text/csv;charset=utf-8;" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

function currentTabLabel() {
  const extra = {
    bank: "Informations bancaires",
    plateau: "Plateau",
    privacy: "Confidentialité"
  };
  const found = NAV_VISIBILITY_PAGES.find((item) => item.id === currentPage);
  return found?.label || extra[currentPage] || "Application";
}

function auditReportExport(action, range, count, file = "") {
  const filename = String(file || "").trim();
  const tab = currentTabLabel();
  const detail = auditExportDetail({
    action,
    meta: { count: Number(count) || 0, start: range?.start || "", end: range?.end || "", file: filename, tab }
  });
  if (!usesDatabase()) {
    recordLocalAudit(action, detail, filename || "Fichier exporté", {
      count: Number(count) || 0,
      start: range?.start || "",
      end: range?.end || "",
      file: filename,
      tab,
      kind: "Export de fichier"
    });
    return;
  }
  if (!supabaseClient?.rpc) return;
  supabaseClient.rpc("audit_personal_export", {
    action,
    count: Number(count) || 0,
    start: range?.start || "",
    end: range?.end || "",
    file: filename,
    tab
  }).catch(() => {});
}

function exportPunchDetailCsv(dailyRows, range, kind, filenamePrefix, options = {}) {
  if (!dailyRows.length) {
    alert(kind === "status" ? "Aucun statut à exporter pour cette période." : "Aucun pointage à exporter pour cette période.");
    return;
  }
  const prefix = filenamePrefix || (kind === "status" ? "statuts-equipe" : "pointages-equipe");
  const filename = `${prefix}_${range.start}_${range.end}.csv`;
  auditReportExport(kind === "status" ? "export.team.status" : "export.team", range, dailyRows.length, filename);

  if (kind === "status") {
    downloadCsv(
      filename,
      ["Matricule", "Nom", "E-mail", "Date", ...WORK_STATUSES.map((status) => status.label), "Pause déjeuner", "Durée totale"],
      dailyRows.map((row) => {
        const durations = computeDayStatusDurations(row.punches, row.dayKey);
        return [
          row.matricule,
          row.name,
          row.email,
          formatDate(row.dayKey),
          ...WORK_STATUSES.map((status) => formatDuration(durations[status.value] || 0)),
          formatDuration(durations.lunch || 0),
          formatDuration(totalStatusDurationMs(durations))
        ];
      })
    );
    return;
  }

  const delayBreakdown = Boolean(options.delayBreakdown);
  downloadCsv(
    filename,
    delayBreakdown
      ? ["Matricule", "Nom", "E-mail", "Manager", "Date", "Lieu", "Début", "Fin", "Pause déjeuner", "Planifié", "Réalisé", "Retard d'arrivée (min)", "Retard pause déj. (min)", "Cumul des retards (min)", "Manquant", "HS payables", "Journal du service", "Heure rectifiée", "Modifié par", "Motif"]
      : ["Matricule", "Nom", "E-mail", "Manager", "Date", "Lieu", "Début", "Fin", "Pause déjeuner", "Planifié", "Réalisé", "Retard (min)", "Manquant", "HS payables", "Journal du service", "Heure rectifiée", "Modifié par", "Motif"],
    dailyRows.map((row) => {
      const stats = analyzeWorkedDay(row, profileById(row.userId) || {});
      const correction = formatDayCorrectionSummary(row.userId, row.dayKey);
      return [
        row.matricule,
        row.name,
        row.email,
        row.managerName,
        formatDate(row.dayKey),
        resolveWorkLocationLabel(row),
        row.startTime ? formatTime(row.startTime) : "",
        row.endTime ? formatTime(row.endTime) : (row.hasStarted && !row.isDayClosed ? "En cours" : ""),
        formatDuration(row.breakDurationMs),
        formatDuration(stats.plannedMs),
        formatDuration(stats.realizedMs),
        ...(delayBreakdown ? [stats.startDelayMin, stats.lunchDelayMin, stats.delayMin] : [stats.delayMin]),
        formatDuration(stats.missingMs),
        formatDuration(stats.payableOtMs),
        formatDayPunchLogText(row),
        correction.rectified,
        correction.who,
        correction.motif
      ];
    })
  );
}

function exportTeamPunchesCsv() {
  const range = teamPunchFilters.start && teamPunchFilters.end
    ? teamPunchFilters
    : getDefaultTeamPunchRange();
  const dailyRows = summarizeTeamPunchesByDay(appData.teamPunches, range.start, range.end);
  exportPunchDetailCsv(dailyRows, range, getTeamPunchDetailView());
}

function canLoadPlanningPunches() {
  return canViewPlanning() && (isPlanningVacationLead() || hasOrgWideAccess() || hasDirectReports() || canViewTeamPunches());
}

function planningDeptChoiceIds() {
  const allowed = trafficVacationDepts();
  const ids = PLANNING_DEPTS.map((item) => item.id).filter((id) => id !== "all");
  return allowed.length ? ids.filter((id) => allowed.includes(id)) : ids;
}

function parsePlanningDeptSelection(value) {
  const allowed = planningDeptChoiceIds();
  const raw = Array.isArray(value)
    ? value
    : String(value || "").split(/[,+\s]+/);
  return [...new Set(raw
    .map((item) => String(item || "").trim().toLowerCase())
    .filter((id) => allowed.includes(id)))];
}

function planningDeptSelectionKey(codes) {
  const allowed = planningDeptChoiceIds();
  const selected = parsePlanningDeptSelection(codes);
  if (!selected.length || (allowed.length && selected.length >= allowed.length)) return "all";
  return allowed.filter((id) => selected.includes(id)).join(",");
}

function planningSelectedDeptCodes(value = planningState.dept) {
  const key = String(value || "").trim().toLowerCase();
  if (!key || key === "all" || key === "own") return [];
  return parsePlanningDeptSelection(key);
}

function planningDeptFilterLabel(value = planningState.dept) {
  const selected = planningSelectedDeptCodes(value);
  if (!selected.length) return "Tous";
  return selected.map((id) => PLANNING_DEPTS.find((item) => item.id === id)?.label || id.toUpperCase()).join(" · ");
}

function planningProfileMatchesDept(profile, value = planningState.dept) {
  const selected = planningSelectedDeptCodes(value);
  if (!selected.length) return true;
  return selected.includes(planningDeptOf(profile));
}

function planningIncludesRnd(value = planningState.dept) {
  const selected = planningSelectedDeptCodes(value);
  return selected.length === 1 && selected[0] === "rnd";
}

function syncPlanningDeptFilter() {
  const forced = trafficVacationDept();
  if (forced) {
    planningState.dept = forced;
    return;
  }
  if (planningOwnView()) {
    planningState.dept = planningDeptOf(appData.profile || {});
    return;
  }
  planningState.dept = planningDeptSelectionKey(planningState.dept || "cs");
}

function currentPlanningLoadKey() {
  syncPlanningDeptFilter();
  const range = planningMonthRange();
  const dept = planningOwnView() ? "own" : (planningState.dept || "cs");
  return `${range.start}|${range.end}|${dept}`;
}

function planningScopeUserIds() {
  currentPlanningLoadKey();
  if (planningOwnView()) return [session?.user?.id].filter(Boolean);
  if (!planningSelectedDeptCodes().length) return null;
  return getPlanningProfiles(planningState.dept).map((profile) => profile.id);
}

async function mapPool(items, concurrency, worker) {
  const list = items || [];
  const out = new Array(list.length);
  let next = 0;
  const run = async () => {
    while (next < list.length) {
      const index = next;
      next += 1;
      out[index] = await worker(list[index], index);
    }
  };
  const size = Math.max(1, Math.min(concurrency, list.length || 1));
  await Promise.all(Array.from({ length: list.length ? size : 0 }, run));
  return out;
}

function planningDateWindows(range) {
  const windows = [];
  const end = parseLocalDate(range?.end);
  let cursor = parseLocalDate(range?.start);
  if (Number.isNaN(cursor.getTime()) || Number.isNaN(end.getTime()) || end < cursor) {
    return range?.start && range?.end ? [{ start: range.start, end: range.end }] : [];
  }
  while (cursor <= end) {
    const startKey = toDateKey(cursor);
    const sliceEnd = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() + 6);
    const endKey = toDateKey(sliceEnd > end ? end : sliceEnd);
    windows.push({ start: startKey, end: endKey });
    cursor = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() + 7);
  }
  return windows;
}

async function fetchPlanningRows(createQuery, userIds, limit) {
  let truncated = false;
  const run = async (query) => {
    const response = await query;
    if (response.error) throw response.error;
    const data = response.data || [];
    if (data.length >= limit) truncated = true;
    return data;
  };
  if (!userIds || userIds.length <= 80) {
    const rows = await run(userIds ? createQuery().in("user_id", userIds) : createQuery());
    return { rows, truncated };
  }
  const slices = [];
  for (let index = 0; index < userIds.length; index += 80) {
    slices.push(userIds.slice(index, index + 80));
  }
  const parts = await mapPool(slices, 2, (slice) => run(createQuery().in("user_id", slice)));
  return { rows: parts.flat(), truncated };
}

async function loadPlanningRangeRows(loadRange, range, limit) {
  const result = await loadRange(range);
  const rows = Array.isArray(result) ? result : (result?.rows || []);
  const truncated = Array.isArray(result) ? rows.length >= limit : Boolean(result?.truncated);
  if (!truncated || !range?.start || range.start === range.end) return rows;
  const start = parseLocalDate(range.start);
  const end = parseLocalDate(range.end);
  const spanDays = Math.round((end.getTime() - start.getTime()) / 86400000);
  if (!Number.isFinite(spanDays) || spanDays < 1) return rows;
  const mid = new Date(start.getFullYear(), start.getMonth(), start.getDate() + Math.floor(spanDays / 2));
  const midKey = toDateKey(mid);
  const nextKey = shiftDateKey(midKey, 1);
  const [left, right] = await Promise.all([
    loadPlanningRangeRows(loadRange, { start: range.start, end: midKey }, limit),
    loadPlanningRangeRows(loadRange, { start: nextKey, end: range.end }, limit)
  ]);
  return left.concat(right);
}

async function fetchRowsInUserChunks(createQuery, userIds) {
  const run = async (query) => {
    const response = await query;
    if (response.error) throw response.error;
    return response.data || [];
  };
  if (!userIds || userIds.length <= 80) {
    return run(userIds ? createQuery().in("user_id", userIds) : createQuery());
  }
  const slices = [];
  for (let index = 0; index < userIds.length; index += 80) {
    slices.push(userIds.slice(index, index + 80));
  }
  const parts = await mapPool(slices, 2, (slice) => run(createQuery().in("user_id", slice)));
  return parts.flat();
}

async function loadPlanningPunches() {
  const range = planningMonthRange();
  const ids = planningScopeUserIds();
  if (ids && !ids.length) {
    appData.teamPunches = [];
    return [];
  }
  if (!usesDatabase() || !supabaseClient) return appData.teamPunches || [];
  const columns = PUNCH_CORE_COLUMNS;
  const windows = planningDateWindows(range);
  const parts = await mapPool(windows, 2, (windowRange) => loadPlanningRangeRows(
    (slice) => fetchPlanningRows(
      () => supabaseClient
        .from("time_punches")
        .select(columns)
        .gte("punched_at", `${slice.start}T00:00:00`)
        .lte("punched_at", `${shiftDateKey(slice.end, 1)}T00:01:00`)
        .order("punched_at", { ascending: false })
        .limit(PLANNING_PUNCH_WINDOW_LIMIT),
      ids,
      PLANNING_PUNCH_WINDOW_LIMIT
    ),
    windowRange,
    PLANNING_PUNCH_WINDOW_LIMIT
  ));
  const seen = new Set();
  const rows = [];
  parts.flat().forEach((row) => {
    const key = row?.id || `${row?.user_id}|${row?.punched_at}|${row?.punch_type}`;
    if (seen.has(key)) return;
    seen.add(key);
    rows.push(row);
  });
  appData.teamPunches = rows;
  return rows;
}

function schedulePlanningPunchHydration() {
  if (!usesDatabase() || !session?.user || currentPage !== "planning") return;
  const token = ++planningPunchHydration;
  const loadKey = currentPlanningLoadKey();
  planningPunchesPending = true;
  teamPunchesInitialLoadDone = true;
  Promise.resolve()
    .then(() => loadCollection("teamPunches", { force: true }))
    .then(() => {
      if (token !== planningPunchHydration) return;
      if (currentPage !== "planning") {
        planningPunchesPending = false;
        return;
      }
      if (currentPlanningLoadKey() !== loadKey) {
        schedulePlanningPunchHydration();
        return;
      }
      planningPunchesPending = false;
      planningModelMemo = { key: "", model: null };
      refreshAfterAction();
    })
    .catch((error) => {
      if (token !== planningPunchHydration) return;
      planningPunchesPending = false;
      console.warn("Pointages planning:", error?.message || error);
      if (currentPage === "planning") refreshAfterAction();
    });
}

async function loadTeamPunches(filters) {
  if (!filters && currentPage === "planning" && canLoadPlanningPunches()) {
    return loadPlanningPunches();
  }
  const planningWide = currentPage === "planning" && canLoadPlanningPunches();
  const globalPage = (!filters || filters === globalFilters) && canLoadGlobalPunches();
  if (!canViewTeamPunches() && !planningWide && !globalPage) {
    appData.teamPunches = [];
    return [];
  }

  const resolved = filters || (currentPage === "global" ? ensureGlobalFilters() : teamPunchFilters);
  const globalBase = globalPage && !isAdmin();
  const scope = globalBase
    ? "vacation"
    : resolved.scope === "team"
      ? "team"
      : resolved.scope === "vacation"
        ? "vacation"
        : (isAdmin() || hasOrgWideAccess() || (currentPage === "planning" && isPlanningVacationLead()) ? "all" : "team");
  const profiles = globalBase
    ? getGlobalBaseProfiles()
    : scope === "vacation"
      ? getPlanningProfiles("all")
      : getTeamPunchProfiles(scope === "all" ? "all" : "team");
  const userIds = resolved.userId
    ? [resolved.userId]
    : profiles.map((profile) => profile.id);

  if (!userIds.length) {
    appData.teamPunches = [];
    return [];
  }

  if (!usesDatabase() || !supabaseClient) return appData.teamPunches || [];

  const baseRange = {
    start: resolved.start || getDefaultTeamPunchRange().start,
    end: resolved.end || getDefaultTeamPunchRange().end
  };
  const range = currentPage === "global" ? globalMetricsSpan(baseRange) : baseRange;
  if (currentPage === "global") {
    const rows = await withSupabaseRetry(() => loadPlanningRangeRows(
      (slice) => fetchPlanningRows(
        () => supabaseClient
          .from("time_punches")
          .select(PUNCH_TEAM_COLUMNS)
          .gte("punched_at", `${slice.start}T00:00:00`)
          .lte("punched_at", `${shiftDateKey(slice.end, 1)}T00:01:00`)
          .order("punched_at", { ascending: false })
          .limit(PLANNING_PUNCH_WINDOW_LIMIT),
        resolved.userId ? [resolved.userId] : userIds,
        PLANNING_PUNCH_WINDOW_LIMIT
      ),
      { start: range.start, end: range.end },
      PLANNING_PUNCH_WINDOW_LIMIT
    ));
    const seen = new Set();
    appData.teamPunches = [];
    (rows || []).forEach((row) => {
      const key = row?.id || `${row?.user_id}|${row?.punched_at}|${row?.punch_type}`;
      if (seen.has(key)) return;
      seen.add(key);
      appData.teamPunches.push(row);
    });
    return appData.teamPunches;
  }

  let query = supabaseClient
    .from("time_punches")
    .select(PUNCH_TEAM_COLUMNS)
    .gte("punched_at", `${range.start}T00:00:00`)
    .lte("punched_at", `${shiftDateKey(range.end, 1)}T00:01:00`)
    .order("punched_at", { ascending: false })
    .limit(TEAM_PUNCH_LIMIT);

  if (resolved.userId) {
    query = query.eq("user_id", resolved.userId);
  } else {
    query = query.in("user_id", userIds);
  }

  const result = await withSupabaseRetry(async () => {
    const response = await query;
    if (response.error) throw response.error;
    return response.data;
  });
  appData.teamPunches = result || [];
  return appData.teamPunches;
}

function getLeaveCalendarMonth() {
  if (!leaveCalendarMonth) {
    const now = new Date();
    leaveCalendarMonth = { year: now.getFullYear(), month: now.getMonth() };
  }
  return leaveCalendarMonth;
}

function toDateKey(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function leaveDateKey(value) {
  if (!value) return "";
  if (value instanceof Date && !Number.isNaN(value.getTime())) return companyDateKey(value);
  const text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  if (/^\d{4}-\d{2}-\d{2}T/.test(text)) {
    const parsed = new Date(text);
    if (!Number.isNaN(parsed.getTime())) return companyDateKey(parsed);
  }
  const match = text.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : "";
}

function parseLocalDate(dateStr) {
  const key = leaveDateKey(dateStr);
  if (key) {
    const [year, month, day] = key.split("-").map(Number);
    return new Date(year, month - 1, day);
  }
  const [year, month, day] = String(dateStr || "").split("-").map(Number);
  return new Date(year, month - 1, day);
}

function isLeaveStatusVisible(status) {
  const normalized = (status || "").toLowerCase();
  return !normalized.includes("refus") && !normalized.includes("rejet");
}

function normalizeTeamLeaveRequest(row) {
  return {
    id: row.id,
    userId: row.user_id || row.userId,
    type: row.leave_type || row.type,
    start: leaveDateKey(row.start_date || row.start),
    end: leaveDateKey(row.end_date || row.end || row.start_date || row.start),
    days: row.days,
    hours: row.hours,
    unit: row.unit,
    halfDay: row.half_day || row.halfDay || "",
    motif: row.motif,
    attachmentName: row.attachment_name || row.attachmentName,
    workflowStep: row.workflow_step || row.workflowStep || 1,
    comment: row.comment || "",
    status: row.status,
    created: row.created_at || row.created,
    name: row.profiles?.full_name || row.name || profileById(row.user_id || row.userId)?.full_name || "Collaborateur"
  };
}

function leaveQueryRange(monthRef = getLeaveCalendarMonth()) {
  if (monthRef?.start && monthRef?.end) {
    return { start: monthRef.start, end: monthRef.end };
  }
  const year = Number(monthRef?.year);
  const month = Number(monthRef?.month);
  const cursor = Number.isFinite(year) && Number.isFinite(month)
    ? { year, month }
    : getLeaveCalendarMonth();
  const monthStart = `${cursor.year}-${String(cursor.month + 1).padStart(2, "0")}-01`;
  const lastDay = new Date(cursor.year, cursor.month + 1, 0).getDate();
  const monthEnd = `${cursor.year}-${String(cursor.month + 1).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
  return { start: monthStart, end: monthEnd };
}

async function loadTeamLeaveRequests(monthRef = getLeaveCalendarMonth(), userIdsOverride) {
  if (!canViewTeamLeaveCalendar()) {
    appData.teamLeaveRequests = [];
    teamLeaveLoadedRange = { start: "", end: "" };
    return [];
  }

  const { start: monthStart, end: monthEnd } = leaveQueryRange(monthRef);

  const userIds = userIdsOverride === null
    ? null
    : Array.isArray(userIdsOverride)
      ? userIdsOverride
      : hasOrgWideAccess()
        ? appData.orgProfiles.map((profile) => profile.id)
        : getDescendantProfiles().map((profile) => profile.id);

  if (Array.isArray(userIds) && !userIds.length) {
    appData.teamLeaveRequests = [];
    teamLeaveLoadedRange = { start: "", end: "" };
    return [];
  }

  const result = await withSupabaseRetry(async () => {
    const fullSelect = "id, user_id, leave_type, start_date, end_date, days, hours, unit, motif, attachment_name, workflow_step, comment, status, created_at";
    const baseSelect = "id, user_id, leave_type, start_date, end_date, days, comment, status, created_at";
    const leaveQuery = (columns, ids) => {
      let query = supabaseClient
        .from("leave_requests")
        .select(columns)
        .lte("start_date", monthEnd)
        .gte("end_date", monthStart)
        .order("start_date", { ascending: true })
        .limit(TEAM_LEAVE_LIMIT);
      if (Array.isArray(ids)) query = query.in("user_id", ids);
      return query;
    };
    const runLeaveQuery = async (columns) => {
      if (!Array.isArray(userIds) || userIds.length <= 80) {
        const response = await leaveQuery(columns, userIds);
        if (response.error) throw response.error;
        return response.data || [];
      }
      return fetchRowsInUserChunks((ids) => leaveQuery(columns, ids), userIds);
    };
    try {
      return await runLeaveQuery(fullSelect);
    } catch (error) {
      if (!errorMentionsAny(error, LEAVE_GTA_FIELDS)) throw error;
      return runLeaveQuery(baseSelect);
    }
  });

  appData.teamLeaveRequests = result || [];
  teamLeaveLoadedRange = { start: monthStart, end: monthEnd };
  return appData.teamLeaveRequests;
}

function leaveRequestDedupeKey(request) {
  const id = request?.id != null && String(request.id).trim() !== "" ? String(request.id) : "";
  if (id) return `id:${id}`;
  const userId = request?.userId || request?.user_id || "";
  const start = leaveDateKey(request?.start || request?.start_date) || "";
  const end = leaveDateKey(request?.end || request?.end_date || start) || start;
  const type = String(request?.type || request?.leave_type || "").trim().toLowerCase();
  return `fp:${userId}|${start}|${end}|${type}`;
}

/** Fusionne demandes perso + équipe sans doubler le même congé (évite x2 sur EDS). */
function mergeLeaveRequestLists(ownList, teamList) {
  const merged = new Map();
  [...(ownList || []), ...(teamList || [])].forEach((request) => {
    if (!request) return;
    const normalized = request.type || request.start || request.userId
      ? request
      : normalizeTeamLeaveRequest(request);
    const key = leaveRequestDedupeKey(normalized);
    if (!merged.has(key)) merged.set(key, normalized);
  });
  return [...merged.values()];
}

let mergedLeaveMemo = { ownSrc: null, teamSrc: null, rows: null };
let planningLeavesMemo = { merged: null, rows: null };

function getMergedLeaveRequests() {
  const ownSrc = usesDatabase() ? appData.leaveRequests : getLeaveRequests();
  const teamSrc = appData.teamLeaveRequests || [];
  if (mergedLeaveMemo.rows && mergedLeaveMemo.ownSrc === ownSrc && mergedLeaveMemo.teamSrc === teamSrc) {
    return mergedLeaveMemo.rows;
  }
  const own = usesDatabase() ? getLeaveRequests() : ownSrc;
  const team = teamSrc.map((row) => (row.type ? row : normalizeTeamLeaveRequest(row)));
  const rows = mergeLeaveRequestLists(own, team);
  mergedLeaveMemo = { ownSrc, teamSrc, rows };
  return rows;
}

function getCalendarLeaveRequests() {
  const stored = getLeaveRequests();
  const visibleToMe = hasOrgWideAccess() || hasDirectReports()
    ? stored
    : stored.filter((request) => (request.userId || request.user_id) === session?.user?.id);
  const own = visibleToMe
    .filter((request) => isLeaveStatusVisible(request.status))
    .map((request) => {
      const userId = request.userId || request.user_id || session?.user?.id;
      return {
        ...request,
        userId,
        start: leaveDateKey(request.start || request.start_date),
        end: leaveDateKey(request.end || request.end_date || request.start || request.start_date),
        name: request.name || profileById(userId)?.full_name || (userId === session?.user?.id ? getUserName() : "Collaborateur")
      };
    });

  if (!canViewTeamLeaveCalendar()) return own.filter(isLeaveCalendarAbsence);

  const team = (appData.teamLeaveRequests || [])
    .map(normalizeTeamLeaveRequest)
    .filter((request) => isLeaveStatusVisible(request.status));

  return mergeLeaveRequestLists(own, team).filter(isLeaveCalendarAbsence);
}

function isLeaveCalendarAbsence(request) {
  const key = leaveTypeKey(request?.type || request?.leave_type);
  return key === "cp" || key === "unpaid" || key === "recup" || key === "maternity" || key === "paternity";
}

function isDateInLeaveRange(dayKey, start, end) {
  const day = leaveDateKey(dayKey);
  const from = leaveDateKey(start);
  const to = leaveDateKey(end) || from;
  return Boolean(day && from && to && day >= from && day <= to);
}

function getLeaveEventsForDay(dayKey, requests) {
  return requests.filter((request) => isDateInLeaveRange(dayKey, request.start, request.end));
}

function leaveCalendarLastName(event) {
  const profile = profileById(event?.userId || event?.user_id);
  const stored = String(profile?.last_name || profile?.lastName || "").trim();
  if (stored) return stored;
  const parts = splitFullName(event?.name || profile?.full_name || "");
  return parts.last || parts.first || "Congé";
}

function leaveCalendarDurationLabel(event) {
  if (leaveIsHoursUnit(event)) return `${event.hours || 0} h`;
  const days = Number(event?.days);
  if (Number.isFinite(days) && days > 0) return `${days} j`;
  return "";
}

function leaveCalendarDayTipHtml(dayKey, events) {
  const rows = (events || []).map((event) => {
    const duration = leaveCalendarDurationLabel(event);
    const period = `${formatDate(event.start)} – ${formatDate(event.end)}`;
    return `
      <div class="leave-cal-tip-row">
        <strong>${escapeHtml(leaveCalendarLastName(event))}</strong>
        <span>${escapeHtml(event.type || "Congé")}</span>
        <span>${escapeHtml(period)}${duration ? ` · ${escapeHtml(duration)}` : ""}</span>
        <span>${escapeHtml(event.status || "")}</span>
        ${event.motif ? `<span>${escapeHtml(event.motif)}</span>` : ""}
      </div>`;
  }).join("");
  return `<strong class="leave-cal-tip-date">${escapeHtml(formatDate(dayKey))}</strong><div class="leave-cal-tip-list">${rows}</div>`;
}

let leaveCalendarTipPinned = false;

function hideLeaveCalendarTip(force = false) {
  if (leaveCalendarTipPinned && !force) return;
  const tip = document.querySelector(".leave-cal-tip");
  if (tip) {
    tip.hidden = true;
    tip.classList.remove("is-pinned");
    tip.dataset.date = "";
  }
  leaveCalendarTipPinned = false;
}

function openLeaveCalendarDay(cell, pinned) {
  const dayKey = cell.getAttribute("data-date");
  const events = getLeaveEventsForDay(dayKey, getCalendarLeaveRequests());
  const tip = document.querySelector(".leave-cal-tip");
  if (!tip) return;
  if (!events.length) {
    hideLeaveCalendarTip(true);
    return;
  }
  tip.innerHTML = leaveCalendarDayTipHtml(dayKey, events);
  tip.hidden = false;
  tip.dataset.date = dayKey;
  tip.classList.toggle("is-pinned", pinned);
  leaveCalendarTipPinned = pinned;
  placeLeaveCalendarTip(tip, cell);
}

function placeLeaveCalendarTip(tip, cell) {
  const rect = cell.getBoundingClientRect();
  const width = tip.offsetWidth || 240;
  const height = tip.offsetHeight || 80;
  let left = rect.left;
  let top = rect.bottom + 6;
  if (left + width > window.innerWidth - 8) left = window.innerWidth - width - 8;
  if (left < 8) left = 8;
  if (top + height > window.innerHeight - 8) top = rect.top - height - 6;
  if (top < 8) top = 8;
  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(top)}px`;
}

function bindLeaveCalendarHover() {
  hideLeaveCalendarTip(true);
  const cells = document.querySelectorAll(".leave-cal-cell[data-date]");
  if (!cells.length) return;
  let tip = document.querySelector(".leave-cal-tip");
  if (!tip) {
    tip = document.createElement("div");
    tip.className = "leave-cal-tip";
    tip.hidden = true;
    tip.setAttribute("role", "tooltip");
    document.body.appendChild(tip);
  }
  if (!tip.dataset.bound) {
    tip.dataset.bound = "1";
    document.addEventListener("click", (event) => {
      if (!leaveCalendarTipPinned) return;
      if (event.target.closest(".leave-cal-tip, .leave-cal-cell[data-date]")) return;
      hideLeaveCalendarTip(true);
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") hideLeaveCalendarTip(true);
    });
  }
  cells.forEach((cell) => {
    cell.addEventListener("mouseenter", () => {
      if (leaveCalendarTipPinned) return;
      openLeaveCalendarDay(cell, false);
    });
    cell.addEventListener("mouseleave", () => hideLeaveCalendarTip());
    cell.addEventListener("click", (event) => {
      event.stopPropagation();
      const dayKey = cell.getAttribute("data-date");
      const events = getLeaveEventsForDay(dayKey, getCalendarLeaveRequests());
      if (!events.length) {
        hideLeaveCalendarTip(true);
        return;
      }
      if (leaveCalendarTipPinned && tip.dataset.date === dayKey) {
        hideLeaveCalendarTip(true);
        return;
      }
      openLeaveCalendarDay(cell, true);
    });
    cell.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      cell.click();
    });
  });
}

function leaveTypeColorClass(type) {
  const key = leaveTypeKey(type);
  if (key === "recup") return "leave-type-rtt";
  if (key === "justified" || key === "maternity" || key === "paternity") return "leave-type-sick";
  if (key === "unpaid" || key === "suspension") return "leave-type-unpaid";
  if (key === "special") return "leave-type-special";
  if (key === "unjustified") return "leave-type-unjustified";
  if (key === "travel") return "leave-type-travel";
  if (key === "hours") return "leave-type-hours";
  return "leave-type-cp";
}

function buildLeaveCalendarDays(year, month) {
  const firstDay = new Date(year, month, 1);
  const startPad = (firstDay.getDay() + 6) % 7;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cells = [];

  for (let index = 0; index < startPad; index += 1) cells.push(null);
  for (let day = 1; day <= daysInMonth; day += 1) {
    cells.push(new Date(year, month, day));
  }
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

function renderLeaveCalendar() {
  const { year, month } = getLeaveCalendarMonth();
  const requests = getCalendarLeaveRequests();
  const cells = buildLeaveCalendarDays(year, month);
  const monthLabel = new Date(year, month, 1).toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
  const weekdays = ["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"];
  const todayKey = toDateKey(new Date());
  const teamScope = canViewTeamLeaveCalendar();
  const teamLabel = isAdmin() ? "toute l'organisation" : "votre équipe";

  const dayCells = cells.map((date) => {
    if (!date) return `<div class="leave-cal-cell leave-cal-cell--empty" aria-hidden="true"></div>`;

    const key = toDateKey(date);
    const events = getLeaveEventsForDay(key, requests);
    const hasConflict = teamScope && events.length >= 2;
    const isToday = key === todayKey;
    const isWeekend = date.getDay() === 0 || date.getDay() === 6;
    const isHoliday = isHolidayKey(key);

    return `
      <div class="leave-cal-cell${isToday ? " is-today" : ""}${hasConflict ? " has-conflict" : ""}${isWeekend ? " is-weekend" : ""}${isHoliday ? " is-holiday" : ""}${events.length ? " has-absences" : ""}" data-date="${key}"${events.length ? ` role="button" tabindex="0" aria-label="${escapeHtml(`${formatDate(key)} · ${events.length} absence${events.length > 1 ? "s" : ""}`)}"` : ""}>
        <span class="leave-cal-day">${date.getDate()}</span>
        <div class="leave-cal-events">
          ${events.slice(0, 3).map((event) => `
            <span class="leave-cal-event ${leaveTypeColorClass(event.type)}${event.status === "A valider" ? " is-pending" : ""}">
              ${escapeHtml(leaveCalendarLastName(event))}
            </span>`).join("")}
          ${events.length > 3 ? `<span class="leave-cal-more">+${events.length - 3}</span>` : ""}
        </div>
      </div>`;
  }).join("");

  return `
    <article class="card leave-calendar-card page-spacer" data-guide="leave-calendar">
      <div class="card-heading leave-cal-heading">
        <h3>${teamScope ? `Calendrier des congés — ${teamLabel}` : "Calendrier des congés"}</h3>
        <div class="leave-cal-nav">
          <button type="button" class="outline-button leave-cal-prev" aria-label="Mois précédent">‹</button>
          <strong class="leave-cal-month">${monthLabel}</strong>
          <button type="button" class="outline-button leave-cal-next" aria-label="Mois suivant">›</button>
          <button type="button" class="outline-button leave-cal-today">Aujourd'hui</button>
        </div>
      </div>
      ${teamScope
        ? `<p class="leave-cal-note">Les jours en surbrillance signalent plusieurs absences simultanées afin d'anticiper les conflits.</p>`
        : ""}
      <div class="leave-cal-grid" role="grid" aria-label="Calendrier des congés">
        ${weekdays.map((weekday) => `<div class="leave-cal-weekday" role="columnheader">${weekday}</div>`).join("")}
        ${dayCells}
      </div>
      <div class="leave-cal-legend">
        <span class="leave-cal-legend-item"><i class="leave-type-cp"></i> Congés payés</span>
        <span class="leave-cal-legend-item"><i class="leave-type-rtt"></i> Récupération</span>
        <span class="leave-cal-legend-item"><i class="leave-type-unpaid"></i> Congé sans solde</span>
        <span class="leave-cal-legend-item"><i class="leave-type-sick"></i> Maternité / paternité</span>
        <span class="leave-cal-legend-item leave-cal-legend-pending"><i></i> En attente</span>
        ${teamScope ? `<span class="leave-cal-legend-item leave-cal-legend-conflict"><i></i> Conflit d'équipe</span>` : ""}
        <span class="leave-cal-legend-item leave-cal-legend-holiday"><i></i> Férié (${escapeHtml(holidayCalendarLabel(getHolidayCalendar()))})</span>
      </div>
    </article>`;
}

async function reloadLeavePageContent() {
  if (currentPage !== "leave") return;
  const content = document.querySelector("#page-content");
  if (!content) return;
  content.innerHTML = pageContent();
  bindPageEvents();
  if (guideActive) syncFirstLoginGuide();
}

async function shiftLeaveCalendarMonth(delta) {
  const current = getLeaveCalendarMonth();
  const next = new Date(current.year, current.month + delta, 1);
  leaveCalendarMonth = { year: next.getFullYear(), month: next.getMonth() };
  try {
    if (canViewTeamLeaveCalendar()) await loadTeamLeaveRequests(leaveCalendarMonth);
    await reloadLeavePageContent();
  } catch (error) {
    appData.error = formatAppError(error);
    renderApp();
  }
}

async function resetLeaveCalendarToToday() {
  const now = new Date();
  leaveCalendarMonth = { year: now.getFullYear(), month: now.getMonth() };
  try {
    if (canViewTeamLeaveCalendar()) await loadTeamLeaveRequests(leaveCalendarMonth);
    await reloadLeavePageContent();
  } catch (error) {
    appData.error = formatAppError(error);
    renderApp();
  }
}

function canViewHrAlerts() {
  return usesDatabase() && (hasOrgWideAccess() || hasDirectReports());
}

function countUnreadHrAlerts() {
  return (appData.hrAlerts || []).filter((alert) => !alert.read_at).length;
}

function getFirstInOfOpenSession(punches) {
  const sorted = [...punches].sort((a, b) => new Date(a.time) - new Date(b.time));
  let firstIn = null;
  sorted.forEach((punch) => {
    if (punch.type === "in") firstIn = punch;
    if (punch.type === "out") firstIn = null;
  });
  return firstIn;
}

function companyMidnightAfterDay(dayKey) {
  const [year, month, day] = String(dayKey || "").split("-").map(Number);
  if (![year, month, day].every((value) => Number.isFinite(value))) return null;
  return fromCompanyCivil(year, month - 1, day + 1, 0, 0, 0);
}

function closeForgottenDemoSessions() {
  const punches = loadStore("punches", []);
  const today = companyDateKey();
  const sorted = [...punches].sort((a, b) => new Date(a.time) - new Date(b.time));
  let open = null;
  let changed = false;

  const closeOpen = () => {
    if (!open) return;
    const dayKey = companyDateKey(open.time);
    const midnight = companyMidnightAfterDay(dayKey);
    if (!midnight || dayKey >= today || midnight.getTime() > Date.now()) {
      open = null;
      return;
    }
    if (open.lastType === "break_start") {
      punches.push({
        type: "break_end",
        time: new Date(midnight.getTime() - 1000).toISOString()
      });
    }
    punches.push({
      type: "out",
      time: midnight.toISOString(),
      disconnect_reason: AUTO_CLOCK_OUT_REASON
    });
    changed = true;
    open = null;
  };

  sorted.forEach((punch) => {
    if (punch.type === "in") {
      closeOpen();
      open = { time: punch.time, lastType: "in" };
      return;
    }
    if (!open) return;
    if (punch.type === "out") {
      open = null;
      return;
    }
    if (punch.type === "break_start" || punch.type === "break_end") open.lastType = punch.type;
  });
  closeOpen();
  if (changed) saveStore("punches", punches);
  return changed;
}

async function runAutoClockOutChecks() {
  if (!session?.user?.id) return;
  if (!usesDatabase()) {
    closeForgottenDemoSessions();
    return;
  }

  try {
    const { error } = await supabaseClient.rpc("process_auto_clock_outs");
    if (error) console.warn("process_auto_clock_outs:", error.message);
  } catch (error) {
    console.warn("runAutoClockOutChecks:", error.message || error);
  }

  await loadOwnPunches();
}

function profileDateKey(value) {
  const text = String(value || "").trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : "";
}

/** Actif ce jour-là : la date de départ reste incluse. */
function profileActiveOnDay(profile, dayKey) {
  if (!profile?.id) return false;
  const day = profileDateKey(dayKey);
  if (!day) return false;
  const hired = profileDateKey(profile.hired_at);
  if (hired && day < hired) return false;
  const left = profileDateKey(profile.left_at);
  if (left && day > left) return false;
  return true;
}

/**
 * Visible sur un mois / une période planning ou KPI.
 * Ex. départ le 15/12 → affiché en décembre et avant, masqué dès janvier.
 */
function profileVisibleInRange(profile, range) {
  if (!profile?.id) return false;
  const start = profileDateKey(range?.start);
  const end = profileDateKey(range?.end);
  const left = profileDateKey(profile.left_at);
  if (left) {
    if (start && left < start) return false;
  } else if ((profile.employment_status || "active") === "departed") {
    return false;
  }
  const hired = profileDateKey(profile.hired_at);
  if (hired && end && hired > end) return false;
  return true;
}

function isCurrentCollaborator(profile) {
  if (!profile?.id) return false;
  if ((profile.employment_status || "active") === "departed") return false;
  const left = profileDateKey(profile.left_at);
  return !left || left > toDateKey(new Date());
}

function directorRosterFromProfiles(profiles) {
  return (profiles || [])
    .filter((profile) => hasDirectionJob(profile) && isCurrentCollaborator(profile))
    .sort((left, right) => String(left.full_name || "").localeCompare(String(right.full_name || ""), "fr"));
}

function placeSelfOnPresenceRoster(roster) {
  const self = appData.profile;
  const next = (roster || []).slice();
  if (hasDirectionJob(self) && canWriteModule("presence") && self?.id && isCurrentCollaborator(self) && !next.some((profile) => profile.id === self.id)) next.unshift(self);
  return next;
}

function directorBoard() {
  if (!canAccessPage("presence")) return { roster: [], rows: [], missing: false };
  if (!usesDatabase()) {
    appData.directorPresenceLog = loadStore("directorPresenceLog", []);
    return { roster: placeSelfOnPresenceRoster(directorRosterFromProfiles(appData.orgProfiles)), rows: loadStore("directorPresence", []), missing: false };
  }
  return {
    roster: placeSelfOnPresenceRoster(directorRosterFromProfiles(appData.directorRoster || [])),
    rows: Array.isArray(appData.directorPresence) ? appData.directorPresence : [],
    missing: Boolean(appData.directorBoardMissing)
  };
}

async function loadDirectorBoard() {
  if (!canAccessPage("presence")) {
    appData.directorRoster = [];
    appData.directorPresence = [];
    appData.directorBoardMissing = false;
    return;
  }
  if (!usesDatabase()) {
    appData.directorRoster = directorRosterFromProfiles(appData.orgProfiles);
    appData.directorPresence = loadStore("directorPresence", []);
    appData.directorPresenceLog = loadStore("directorPresenceLog", []);
    appData.directorBoardMissing = false;
    return;
  }
  const rosterRes = await supabaseClient
    .from("director_directory")
    .select("id,full_name,job_title,department,division_name,leave_grade,email,role")
    .order("full_name")
    .limit(200);
  const presenceRes = await supabaseClient
    .from("director_presence")
    .select("id,user_id,work_date,presence_mode,destination,updated_at")
    .order("work_date", { ascending: false })
    .limit(2000);
  const missing = [rosterRes.error, presenceRes.error].some((error) => /does not exist|relation|director_/i.test(String(error?.message || "")));
  if (missing) {
    appData.directorBoardMissing = true;
    appData.directorRoster = [];
    appData.directorPresence = [];
    return;
  }
  if (rosterRes.error) throw rosterRes.error;
  if (presenceRes.error) throw presenceRes.error;
  appData.directorBoardMissing = false;
  appData.directorRoster = rosterRes.data || [];
  appData.directorPresence = presenceRes.data || [];
  const logRes = await supabaseClient
    .from("director_presence_log")
    .select("id,user_id,work_date,previous_mode,next_mode,previous_destination,next_destination,changed_by,changed_at")
    .order("changed_at", { ascending: false })
    .limit(200);
  if (!logRes.error) appData.directorPresenceLog = logRes.data || [];
}

const PRESENCE_MODES = new Set(["onsite", "remote", "leave", "absent", "travel"]);

function isSharedOfficeHoliday(dayKey) {
  const key = String(dayKey || "").slice(0, 10);
  return FR_HOLIDAYS.includes(key) || MA_HOLIDAYS.includes(key) || key.slice(5) === "01-01";
}

function rememberPresenceChange(userId, dates, mode, destination, previous) {
  const now = new Date().toISOString();
  const log = Array.isArray(appData.directorPresenceLog) ? appData.directorPresenceLog.slice() : loadStore("directorPresenceLog", []);
  dates.forEach((date) => {
    const before = (previous || []).find((row) => row.user_id === userId && String(row.work_date || "").slice(0, 10) === date);
    const previousMode = before?.presence_mode || "";
    const previousDestination = before?.destination || "";
    if (previousMode === mode && previousDestination === destination) return;
    log.unshift({
      id: `pl-${userId}-${date}-${now}`,
      user_id: userId,
      work_date: date,
      previous_mode: previousMode,
      next_mode: mode,
      previous_destination: previousDestination,
      next_destination: destination,
      changed_by: userId,
      changed_at: now
    });
  });
  appData.directorPresenceLog = log.slice(0, 200);
  if (!usesDatabase()) saveStore("directorPresenceLog", appData.directorPresenceLog);
}

async function setDirectorPresence(input) {
  const userId = session?.user?.id;
  if (!userId || !canWriteModule("presence")) throw new Error("Droit d'écriture manquant sur Présence direction.");
  const mode = PRESENCE_MODES.has(input?.mode) ? input.mode : "";
  const destination = mode === "travel" ? String(input?.destination || "").trim().slice(0, 80) : "";
  const dates = [...new Set((Array.isArray(input?.dates) ? input.dates : [input?.date])
    .map((value) => String(value || "").slice(0, 10))
    .filter((value) => /^\d{4}-\d{2}-\d{2}$/.test(value)))]
    .filter((value) => {
      const day = parseLocalDate(value).getDay();
      return day !== 0 && day !== 6 && !isSharedOfficeHoliday(value);
    })
    .slice(0, 62);
  if (!dates.length) throw new Error("Choisissez au moins un jour ouvré.");
  const previous = Array.isArray(appData.directorPresence) ? appData.directorPresence : [];
  if (!usesDatabase()) {
    const rows = loadStore("directorPresence", []).filter((row) => !(row.user_id === userId && dates.includes(String(row.work_date).slice(0, 10))));
    const now = new Date().toISOString();
    if (mode) {
      dates.forEach((date) => rows.push({
        id: `dp-${userId}-${date}`,
        user_id: userId,
        work_date: date,
        presence_mode: mode,
        destination,
        updated_at: now
      }));
    }
    saveStore("directorPresence", rows);
    appData.directorPresence = rows;
    rememberPresenceChange(userId, dates, mode, destination, previous);
    renderApp();
    return;
  }
  if (!mode) {
    for (const date of dates) {
      const { error } = await supabaseClient.from("director_presence").delete().eq("user_id", userId).eq("work_date", date);
      if (error) throw error;
    }
  } else {
    const now = new Date().toISOString();
    const { error } = await supabaseClient.from("director_presence").upsert(dates.map((date) => ({
      user_id: userId,
      work_date: date,
      presence_mode: mode,
      destination,
      updated_by: userId,
      updated_at: now
    })), { onConflict: "user_id,work_date" });
    if (error) throw error;
  }
  rememberPresenceChange(userId, dates, mode, destination, previous);
  await loadDirectorBoard();
  renderApp();
}

async function loadCompanyEvents() {
  if (!usesDatabase() || !canAccessPage("events")) {
    appData.companyEvents = [];
    return;
  }
  const { data, error } = await supabaseClient
    .from("company_events")
    .select("*")
    .order("starts_at", { ascending: false })
    .limit(200);
  if (error) {
    const message = (error.message || "").toLowerCase();
    if (message.includes("does not exist") || message.includes("company_events") || message.includes("relation")) {
      appData.companyEvents = [];
      appData.companyEventsTableMissing = true;
      return;
    }
    console.warn("[humana] company_events load failed", error);
    appData.companyEvents = [];
    return;
  }
  appData.companyEventsTableMissing = false;
  appData.companyEvents = data || [];
}

function getCompanyEvents() {
  const events = Array.isArray(appData.companyEvents) ? appData.companyEvents : [];
  return events.filter((event) => canSeeVisibility(event.visibility));
}

function getUpcomingCompanyEvents(limit = 3) {
  const now = Date.now();
  return getCompanyEvents()
    .filter((event) => {
      const end = event.ends_at ? new Date(event.ends_at).getTime() : new Date(event.starts_at).getTime();
      return Number.isFinite(end) && end >= now;
    })
    .sort((a, b) => new Date(a.starts_at) - new Date(b.starts_at))
    .slice(0, limit);
}

function eventTypeMeta(typeId) {
  return EVENT_TYPES.find((entry) => entry.id === typeId) || EVENT_TYPES[0];
}

function eventVisibilityLabel(visibilityId) {
  return (EVENT_VISIBILITIES.find((entry) => entry.id === visibilityId) || EVENT_VISIBILITIES[0]).label;
}

function formatDateTimeShort(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("fr-FR", {
    weekday: "short",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function formatDateOnly(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString("fr-FR", {
    weekday: "short",
    day: "2-digit",
    month: "short",
    year: "numeric"
  });
}

function formatEventWhen(event) {
  if (!event?.starts_at) return "";
  const start = new Date(event.starts_at);
  const end = event.ends_at ? new Date(event.ends_at) : null;
  if (event.all_day) {
    return end && end.toDateString() !== start.toDateString()
      ? `${formatDateOnly(start)} → ${formatDateOnly(end)} · Toute la journée`
      : `${formatDateOnly(start)} · Toute la journée`;
  }
  if (!end) return formatDateTimeShort(start);
  const sameDay = start.toDateString() === end.toDateString();
  if (sameDay) {
    const endTime = end.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
    return `${formatDateTimeShort(start)} → ${endTime}`;
  }
  return `${formatDateTimeShort(start)} → ${formatDateTimeShort(end)}`;
}

function eventLocalDateTimeValue(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

async function loadHrAlerts(userId) {
  const { data, error } = await supabaseClient
    .from("hr_alerts")
    .select("*")
    .eq("recipient_id", userId)
    .order("created_at", { ascending: false })
    .limit(40);
  if (error) {
    if (error.message.includes("does not exist") || error.message.includes("hr_alerts")) {
      appData.hrAlerts = [];
      return;
    }
    throw error;
  }
  appData.hrAlerts = data || [];
}

function birthdayChip(fullName) {
  return `<span class="birthday-person" title="${escapeHtml(fullName)}">
    <span class="birthday-initials">${escapeHtml(birthdayInitials(fullName))}</span>
  </span>`;
}

function birthdayLine(label, people) {
  const names = people.length
    ? people.map((fullName) => birthdayChip(fullName)).join("")
    : `<em>Pas d'anniversaire prévu</em>`;
  return `<p class="birthday-line"><span>${escapeHtml(label)}</span>${names}</p>`;
}

function renderHomeBirthdayCard() {
  const groups = collectBirthdayGroups();
  const body = !groups.today.length && !groups.tomorrow.length
    ? `<p class="birthday-empty">Pas d'anniversaire prévu</p>`
    : `${birthdayLine("Aujourd'hui", groups.today)}${birthdayLine("Demain", groups.tomorrow)}`;
  return `
    <article class="card page-spacer home-birthday" data-guide="events-birthdays">
      <img class="birthday-logo" src="assets/birthday-cake.png" alt="">
      <div class="birthday-copy">
        <h3>Souhaitons-leur un joyeux anniversaire !</h3>
        ${body}
      </div>
    </article>`;
}

async function loadUpcomingBirthdays() {
  try {
    const { data, error } = await supabaseClient.rpc("upcoming_birthdays", {});
    appData.birthdays = !error && Array.isArray(data) ? data : [];
  } catch (_) {
    appData.birthdays = [];
  }
}

function renderHomeEventsCard() {
  const events = getUpcomingCompanyEvents(3);
  if (!events.length) return "";
  return `
    <article class="card home-widget home-events-widget">
      <div class="card-heading">
        <h3>Prochains événements</h3>
        <button type="button" class="home-link" data-goto-page="events">Tout voir</button>
      </div>
      <div class="home-event-list">
        ${events.map((event) => {
          const meta = eventTypeMeta(event.event_type);
          const posterUrl = sanitizeEventPosterUrl(event);
          const thumb = posterUrl
            ? `<span class="home-event-thumb" aria-hidden="true"><img src="${escapeHtml(posterUrl)}" alt=""></span>`
            : `<span class="home-event-icon event-type--${meta.id}" aria-hidden="true">${meta.icon}</span>`;
          return `
            <button type="button" class="home-event-item" data-goto-page="events">
              ${thumb}
              <div>
                <strong>${escapeHtml(event.title)}</strong>
                <span>${escapeHtml(formatEventWhen(event))}${event.location ? ` · ${escapeHtml(event.location)}` : ""}</span>
              </div>
            </button>`;
        }).join("")}
      </div>
    </article>`;
}

function renderHrAlertsCard() {
  if (!canViewHrAlerts()) return "";

  const alerts = appData.hrAlerts || [];
  const unread = countUnreadHrAlerts();

  return `
    <article class="card home-widget home-alerts-widget">
      <div class="card-heading">
        <h3>Alertes RH${unread ? ` <span class="nav-badge">${unread}</span>` : ""}</h3>
        <div class="hr-alert-heading-actions">
          ${unread ? `<button type="button" class="home-link" id="mark-all-alerts-read">Tout marquer lu</button>` : ""}
          ${alerts.length ? `<button type="button" class="home-link hr-alert-delete-all" id="delete-all-alerts">Tout supprimer</button>` : ""}
        </div>
      </div>
      <div class="hr-alert-list">
        ${alerts.length
          ? alerts.slice(0, 6).map((alert) => {
            const subjectName = escapeHtml(profileById(alert.subject_user_id)?.full_name || "Collaborateur");
            return `
              <div class="hr-alert-item ${alert.read_at ? "is-read" : "is-unread"}">
                <div>
                  <strong>${subjectName}</strong>
                  <p>${escapeHtml(alert.message)}</p>
                  <small>${formatDate(alert.created_at)} · ${formatTime(alert.created_at)}</small>
                </div>
                <div class="hr-alert-actions">
                  ${alert.read_at
                    ? ""
                    : `<button type="button" class="outline-button" data-alert-read="${alert.id}">Lu</button>`}
                  <button type="button" class="outline-button hr-alert-delete-btn" data-alert-delete="${alert.id}" aria-label="Supprimer l'alerte">Supprimer</button>
                </div>
              </div>`;
          }).join("")
          : `<p class="empty-state">Aucune alerte pour le moment.</p>`}
      </div>
    </article>`;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeExternalUrl(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  try {
    const url = new URL(raw, window.location.origin);
    if (url.protocol === "http:" || url.protocol === "https:" || url.protocol === "mailto:" || url.protocol === "tel:") {
      return url.toString();
    }
  } catch (_) { /* fall-through */ }
  return "";
}

function payrollHeaderButton() {
  if (!canViewBank()) return "";
  const active = currentPage === "bank" ? " is-active" : "";
  return `<button type="button" class="payroll-header-button${active}" id="payroll-stepup">Canva</button>`;
}

function getNavigationItems() {
  const items = navigation.filter(([pageId]) => isNavPageVisible(pageId));
  const pointeuseIndex = items.findIndex(([pageId]) => pageId === "pointeuse");
  if (canViewGlobal()) {
    items.splice(pointeuseIndex + 1, 0, ["global", "Rapport"]);
  }
  if (canViewTeamPunches()) {
    const insertAfter = items.findIndex(([pageId]) => pageId === "global");
    items.splice((insertAfter >= 0 ? insertAfter : pointeuseIndex) + 1, 0, ["team-punches", "Mon équipe"]);
  }
  if (canViewReports()) {
    const teamIndex = items.findIndex(([pageId]) => pageId === "team-punches");
    const after = teamIndex >= 0 ? teamIndex : items.findIndex(([pageId]) => pageId === "pointeuse");
    items.splice((after >= 0 ? after : items.length - 1) + 1, 0, ["reports", "Rapports EDS"]);
  }
  if (canViewPrivacy()) {
    items.push(["privacy", "Mes données"]);
  }
  if (canViewJournal()) {
    items.push(["journal", "Journal"]);
  }
  if (canAccessPage("presence")) {
    const hierarchyIndex = items.findIndex(([pageId]) => pageId === "hierarchy");
    items.splice(hierarchyIndex >= 0 ? hierarchyIndex + 1 : items.length, 0, ["presence", "Présence direction"]);
  }
  if (canAccessPage("admin")) {
    items.push(["admin", "Administration"]);
  }
  if (canAccessPage("creator")) items.push(["creator", "Studio créateur"]);
  return items;
}

function managerName(managerId) {
  if (!managerId) return "—";
  const manager = appData.orgProfiles.find((profile) => profile.id === managerId);
  return manager?.full_name || "—";
}

function managerOptions(selectedId = "", excludeId = "") {
  const options = [`<option value="">Aucun manager</option>`];
  appData.orgProfiles
    .filter((profile) => profile.id !== excludeId)
    .forEach((profile) => {
      const selected = profile.id === selectedId ? " selected" : "";
      options.push(`<option value="${profile.id}"${selected}>${escapeHtml(profile.full_name)}</option>`);
    });
  return options.join("");
}

function roleOptions(selectedRole = "employee") {
  const roles = [...ASSIGNABLE_ROLES];
  return roles.map((role) => {
    const selected = role === selectedRole ? " selected" : "";
    return `<option value="${role}"${selected}>${roleLabels[role] || role}</option>`;
  }).join("");
}

function getUserAccountEditing() {
  return {
    editingId: appData.adminEditingId || "",
    editingInviteId: appData.adminEditingInviteId || ""
  };
}

function clearUserAccountEditing() {
  appData.adminEditingId = "";
  appData.adminEditingInviteId = "";
  adminUserFormOpen = false;
}

function setUserAccountEditing({ profileId = "", inviteId = "" }) {
  appData.adminEditingId = profileId;
  appData.adminEditingInviteId = inviteId;
  adminUserFormOpen = true;
}

function getCreatorProfiles() {
  return appData.orgProfiles.filter((profile) =>
    profile.role === "creator" || isStudioCreatorEmail(profile.email)
  );
}

function getPendingCreatorInvites() {
  return appData.pendingInvites.filter((invite) =>
    invite.role === "creator" || isStudioCreatorEmail(invite.email)
  );
}

async function persistCreatorAccount({ email, fullName }) {
  if (usesDatabase() && !isCreator()) {
    throw new Error("Seul un créateur peut ajouter un compte créateur.");
  }
  const normalizedEmail = String(email || "").trim().toLowerCase();
  const payload = {
    full_name: fullName,
    job_title: "Administrateur",
    department: "General",
    role: "admin",
    manager_id: null,
    leave_balance_cp: 25,
    leave_balance_rtt: 8
  };

  const existing = appData.orgProfiles.find((profile) => profile.email?.toLowerCase() === normalizedEmail);
  if (!existing) {
    throw new Error("Cette personne n'est pas dans la base Daylyx. Un compte absent de la base ne peut pas se connecter.");
  }
  if (existing.role === "creator" || isStudioCreatorEmail(existing.email)) {
    throw new Error("Cette personne est déjà créateur.");
  }
  if (!usesDatabase()) {
    existing.role = "admin";
  } else {
    const { error } = await supabaseClient.from("profiles").update(payload).eq("id", existing.id);
    if (error) throw error;
  }

  await saveStudioCreators([...getStudioCreatorEmails(), normalizedEmail]);
}

function renderCreatorAccountsSection() {
  if (!isCreator()) return "";
  const creators = getCreatorProfiles();
  const pendingCreators = getPendingCreatorInvites();

  return `
    <article class="card form-card page-spacer">
      ${cardHeading("Comptes créateur")}
      <div class="table-wrap">
        <table>
          <thead><tr><th>Nom</th><th>Email</th><th>Statut</th></tr></thead>
          <tbody>
            ${creators.length
              ? creators.map((profile) => `
                <tr>
                  <td><strong>${escapeHtml(profile.full_name)}</strong>${profile.id === session.user.id ? ` <span class="creator-pill">Vous</span>` : ""}</td>
                  <td>${escapeHtml(profile.email)}</td>
                  <td>${badge("Actif")}</td>
                </tr>`).join("")
              : ""}
            ${pendingCreators.map((invite) => `
              <tr>
                <td><strong>${escapeHtml(invite.full_name || "—")}</strong></td>
                <td>${escapeHtml(invite.email)}</td>
                <td>${badge("En attente")}</td>
              </tr>`).join("")}
            ${!creators.length && !pendingCreators.length
              ? `<tr><td colspan="3" class="empty-cell">Aucun compte créateur pour le moment.</td></tr>`
              : ""}
          </tbody>
        </table>
      </div>
      <form id="creator-account-form" class="feature-form creator-account-form">
        <div class="form-row">
          <label>
            Adresse e-mail
            <input type="email" name="email" required placeholder="nouveau.createur@entreprise.fr">
          </label>
          <label>
            Nom complet
            <input type="text" name="full_name" required placeholder="Prénom Nom">
          </label>
        </div>
        <button type="submit" class="primary">Ajouter un compte créateur</button>
      </form>
    </article>`;
}

function bindCreatorAccountsSection() {
  document.querySelector("#creator-account-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const email = String(data.get("email") || "").trim().toLowerCase();
    const fullName = String(data.get("full_name") || "").trim();

    if (!email || !fullName) {
      alert("L'e-mail et le nom complet sont obligatoires.");
      return;
    }

    if (email === session.user.email?.toLowerCase()) {
      alert("Votre compte est déjà créateur.");
      return;
    }

    withAction(async () => {
      await persistCreatorAccount({ email, fullName });
      form.reset();
      currentPage = "creator";
    });
  });
}

function parseUserAccountForm(data) {
  const requestedRole = String(data.get("role") || "employee");
  const role = ASSIGNABLE_ROLES.includes(requestedRole)
    ? requestedRole
    : "employee";
  const profileId = String(data.get("profile_id") || "");
  const existing = profileId
    ? (appData.orgProfiles || []).find((profile) => profile.id === profileId)
    : null;
  const roleChanged = Boolean(existing && String(existing.role || "") !== role);
  const moduleAccess = roleChanged && !adminModuleAccessCustomized
    ? moduleTemplateForRole(role, existing)
    : readModuleAccessForm(data);
  if (profileId && profileId === session?.user?.id) moduleAccess.admin = { visible: true, read: true, write: true };
  if (!["rh", "assistant_rh", "admin", "admin_auto"].includes(role) && moduleAccess.documents) {
    moduleAccess.documents = {
      visible: Boolean(moduleAccess.documents.visible || moduleAccess.documents.read),
      read: Boolean(moduleAccess.documents.read),
      write: false
    };
  }
  return {
    email: String(data.get("email") || "").trim().toLowerCase(),
    profileId,
    inviteId: String(data.get("invite_id") || ""),
    payload: {
      ...(profileId ? {} : {
      full_name: String(data.get("full_name") || "").trim(),
        job_title: "Collaborateur",
        department: "General",
        leave_balance_cp: 25,
        leave_balance_rtt: 0,
        hired_at: null,
        leave_grade: "employee"
      }),
      role,
      manager_id: String(data.get("manager_id") || "") || null,
      ...readAdminVacationPayload(data, role, existing),
      holiday_calendar: normalizeHolidayCalendar(data.get("holiday_calendar"), primaryVacationCode(
        profileUsesMultiVacation(existing || { role }, role)
          ? data.getAll("vacation_codes")
          : [data.get("shift_code")],
        existing?.shift_code
      )),
      telework_days: normalizeTeleworkDays(data.get("telework_days")),
      module_access: moduleAccess,
      tabs_unlocked: moduleAccessOpensTabs(moduleAccess)
    }
  };
}

async function persistWithGtaFallback(action, payload) {
  let next = payload;
  let result = await action(next);
  if (!result.error) return;
  if (errorMentionsAny(result.error, ["tabs_unlocked"])) {
    next = stripFields(next, ["tabs_unlocked"]);
    result = await action(next);
    if (!result.error) return;
  }
  if (errorMentionsAny(result.error, ["module_access"])) {
    throw result.error;
  }
  if (!errorMentionsAny(result.error, PROFILE_GTA_FIELDS)) throw result.error;
  const retry = await action(stripFields(next, PROFILE_GTA_FIELDS));
  if (retry.error) throw retry.error;
}

async function persistUserAccount({ email, profileId, inviteId, payload }) {
  if (usesDatabase() && !canWriteModule("admin")) {
    throw new Error("Droit d'écriture manquant sur Administration.");
  }
  if (!usesDatabase()) {
    if (profileId) {
      const profile = appData.orgProfiles.find((item) => item.id === profileId);
      const next = { ...payload };
      const detail = auditProfileDetail(profile || {}, payload);
      if (profile) Object.assign(profile, next, { email: email || profile.email });
      if (appData.profile?.id === profileId) Object.assign(appData.profile, next);
      recordLocalAudit("account.update", detail || "Profil", profile?.full_name || email);
      pushDemoHrAlert({
        recipientId: profileId,
        title: "Profil modifié",
        body: `Votre profil a été modifié. ${detail || "Profil"}.`,
        kind: "modification",
        page: "home",
        dedupe: `profile-${profileId}-${Date.now()}`
      });
      return;
    }
    if (inviteId) {
      const invite = appData.pendingInvites.find((item) => item.id === inviteId);
      if (invite) Object.assign(invite, payload, { email });
      return;
    }
    const existing = appData.orgProfiles.find((profile) => profile.email?.toLowerCase() === email);
    if (existing) {
      Object.assign(existing, payload);
      return;
    }
    appData.pendingInvites.push({
      id: `invite-${Date.now()}`,
      email,
      ...payload,
      created_by: session.user.id
    });
    return;
  }
  if (profileId) {
    if (profileId === session.user.id && !isAdministratorRole(payload.role) && isAdministratorRole(appData.profile?.role)) {
      const adminCount = countAdmins();
      if (adminCount <= 1) {
        throw new Error("Vous êtes le dernier administrateur. Ajoutez un autre admin avant de modifier votre rôle.");
      }
    }
    await persistWithGtaFallback((row) => supabaseClient.from("profiles").update(row).eq("id", profileId), {
      ...payload,
      tabs_unlocked: payload.tabs_unlocked !== false
    });
    return;
  }

  if (inviteId) {
    const inviteRow = { ...payload };
    delete inviteRow.module_access;
    delete inviteRow.tabs_unlocked;
    await persistWithGtaFallback((row) => supabaseClient.from("pending_invites").update({
      email,
      ...row,
      created_by: session.user.id
    }).eq("id", inviteId), inviteRow);
    return;
  }

  const existing = appData.orgProfiles.find((profile) => profile.email?.toLowerCase() === email);
  if (existing) {
    await persistWithGtaFallback((row) => supabaseClient.from("profiles").update(row).eq("id", existing.id), {
      ...payload,
      tabs_unlocked: payload.tabs_unlocked !== false
    });
    return;
  }

  const inviteRow = { ...payload };
  delete inviteRow.module_access;
  delete inviteRow.tabs_unlocked;
  await persistWithGtaFallback((row) => supabaseClient.from("pending_invites").upsert({
    email,
    ...row,
    created_by: session.user.id
  }, { onConflict: "email" }), inviteRow);
}

function adminDepartmentList() {
  return [...new Set((appData.orgProfiles || [])
    .map((profile) => String(profile.department || "").trim())
    .filter(Boolean))]
    .sort((left, right) => left.localeCompare(right, "fr"));
}

function adminDivisionList() {
  return [...new Set((appData.orgProfiles || [])
    .map((profile) => String(profile.division_name || "").trim())
    .filter(Boolean))]
    .sort((left, right) => left.localeCompare(right, "fr"));
}

function adminShiftLabel(code) {
  const key = String(code || "cs").toLowerCase();
  return (SHIFT_DEPT_META.find((item) => item.code === key) || {}).name || key.toUpperCase();
}

function adminRoleChoices() {
  const roles = [...ASSIGNABLE_ROLES];
  (appData.orgProfiles || []).forEach((profile) => {
    if (profile.role && roleLabels[profile.role] && !roles.includes(profile.role)) roles.push(profile.role);
  });
  return roles;
}

function hasAdminUserFilters() {
  return Boolean(
    adminUserQuery
    || adminUserFilters.role
    || adminUserFilters.managerId
    || adminUserFilters.department
    || adminUserFilters.division
    || adminUserFilters.leaveGrade
    || adminUserFilters.holidayCalendar
    || adminUserFilters.shiftCode
    || adminUserFilters.situation
  );
}

function getFilteredAdminProfiles() {
  let list = [...(appData.orgProfiles || [])]
    .filter(Boolean)
    .sort((a, b) => (a.full_name || "").localeCompare(b.full_name || "", "fr"));
  const query = foldPlanningToken(adminUserQuery);
  if (query) {
    list = list.filter((profile) => foldPlanningToken(
      `${profile.full_name || ""} ${profile.email || ""} ${profile.matricule || ""} ${profile.job_title || ""} ${profile.department || ""} ${profile.division_name || ""}`
    ).includes(query));
  }
  if (adminUserFilters.role) {
    list = list.filter((profile) => profile.role === adminUserFilters.role);
  }
  if (adminUserFilters.managerId) {
    list = list.filter((profile) => adminUserFilters.managerId === "__none__"
      ? !profile.manager_id
      : profile.manager_id === adminUserFilters.managerId);
  }
  if (adminUserFilters.department) {
    list = list.filter((profile) => String(profile.department || "") === adminUserFilters.department);
  }
  if (adminUserFilters.division) {
    list = list.filter((profile) => adminUserFilters.division === "__none__"
      ? !String(profile.division_name || "").trim()
      : String(profile.division_name || "") === adminUserFilters.division);
  }
  if (adminUserFilters.leaveGrade) {
    list = list.filter((profile) => getLeaveGrade(profile) === adminUserFilters.leaveGrade);
  }
  if (adminUserFilters.holidayCalendar) {
    list = list.filter((profile) => getHolidayCalendar(profile) === adminUserFilters.holidayCalendar);
  }
  if (adminUserFilters.shiftCode) {
    list = list.filter((profile) => profileVacationCodes(profile).includes(adminUserFilters.shiftCode));
  }
  if (adminUserFilters.situation) {
    list = list.filter((profile) => (profile.employment_status || "active") === adminUserFilters.situation);
  }
  return list;
}

function isAdminDepartedProfile(profile) {
  return (profile?.employment_status || "active") === "departed";
}

function getFilteredAdminStaffProfiles() {
  return getFilteredAdminProfiles().filter((profile) => !isAdminDepartedProfile(profile));
}

function getFilteredAdminDepartedProfiles() {
  return getFilteredAdminProfiles().filter((profile) => isAdminDepartedProfile(profile));
}

function ageFromBirth(value) {
  const key = String(value || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return "";
  const [year, month, day] = key.split("-").map(Number);
  const today = new Date();
  let age = today.getFullYear() - year;
  const beforeBirthday = today.getMonth() + 1 < month || (today.getMonth() + 1 === month && today.getDate() < day);
  if (beforeBirthday) age -= 1;
  return age >= 0 && age < 120 ? String(age) : "";
}

function coreDossierLines(profile) {
  if (!profile) return [];
  const birth = profile.birth_date ? formatDate(String(profile.birth_date).slice(0, 10)) : "";
  const age = ageFromBirth(profile.birth_date);
  const lines = [
    ["Date de naissance", birth ? `${birth}${age ? ` · ${age} ans` : ""}` : ""],
    ["Pays de naissance", profile.birth_country],
    ["Région", profile.birth_region],
    ["Lieu de naissance", [profile.birth_place, profile.birth_town_id].filter(Boolean).join(" · ")],
    ["Nationalité", profile.nationality],
    ["Situation familiale", profile.marital_status],
    ["Sexe", profile.gender],
    ["Type de document", profile.document_type],
    ["N° d'identification", profile.identification_no],
    ["Expiration du document", profile.identification_expires_at ? formatDate(String(profile.identification_expires_at).slice(0, 10)) : ""],
    ["CIN", profile.cin_number],
    ["Adresse", [profile.address, profile.city, profile.address_country].filter(Boolean).join(", ")],
    ["Téléphone", profile.phone],
    ["E-mail personnel", profile.personal_email],
    ["Contrat", profile.contract_type],
    ["Date d'ancienneté", profile.seniority_date ? formatDate(String(profile.seniority_date).slice(0, 10)) : ""],
    ["Catégorie d'emploi", profile.job_category],
    ["Base de rémunération", profile.remuneration_base],
    ["Nom de la base", profile.remuneration_base_name],
    ["CNSS", profile.cnss_number],
    ["Mutuelle", profile.mutuelle_number],
    ["Civilité", profile.treatment_name],
    ["Âge", profile.employee_age == null || profile.employee_age === "" ? "" : String(profile.employee_age)],
    ["Expiration CIN", profile.cin_expires_at ? formatDate(String(profile.cin_expires_at).slice(0, 10)) : ""],
    ["Unité d'organisation", profile.org_unit_name],
    ["Product line", profile.product_line],
    ["Date de modification", profile.record_modified_at ? formatDate(String(profile.record_modified_at).slice(0, 10)) : ""]
  ];
  return lines.filter(([, value]) => String(value || "").trim());
}

function departureLabel(profile) {
  const status = profile?.employment_status || "active";
  const date = profile?.left_at ? formatDate(String(profile.left_at).slice(0, 10)) : "";
  const reason = profile?.left_reason ? ` · ${profile.left_reason}` : "";
  if (status === "departed") return `Démissionnaire${date ? ` · ${date}` : ""}${reason}`;
  if (status === "leaving") return `Départ prévu${date ? ` · ${date}` : ""}${reason}`;
  return "";
}

function renderAdminUserRows(profiles, emptyLabel) {
  if (!profiles.length) {
    const fallback = hasAdminUserFilters() ? "Aucun utilisateur ne correspond aux filtres." : "Aucun utilisateur actif.";
    return `<tr><td colspan="6" class="empty-cell">${escapeHtml(emptyLabel || fallback)}</td></tr>`;
  }
  return profiles.map((profile) => `
    <tr>
      <td><strong>${escapeHtml(profile.full_name)}</strong><br><small>${escapeHtml(profile.job_title || "")}${profile.matricule ? ` · ${escapeHtml(profile.matricule)}` : ""}</small>${departureLabel(profile) ? `<br><small>${escapeHtml(departureLabel(profile))}</small>` : ""}</td>
      <td>${escapeHtml(profile.division_name || "—")}</td>
      <td>${renderVacationPills(profile)}</td>
      <td>${badge(roleLabels[profile.role] || profile.role)}${profile.tabs_unlocked === false ? `<br><small>Première connexion — Accueil et Mon Quotidien Atlas</small>` : ""}</td>
      <td>${escapeHtml(managerName(profile.manager_id))}</td>
      <td class="admin-row-actions">
        <button type="button" class="outline-button admin-edit-profile" data-profile-id="${profile.id}">Gérer</button>
        ${isAdmin() && canDeleteAdminProfile(profile) ? `<button type="button" class="outline-button danger admin-delete-profile" data-profile-id="${profile.id}">Supprimer</button>` : ""}
      </td>
    </tr>`).join("");
}

function renderUserAccountSection() {
  const { editingId, editingInviteId } = getUserAccountEditing();
  const editingProfile = appData.orgProfiles.find((profile) => profile.id === editingId);
  const editingInvite = appData.pendingInvites.find((invite) => invite.id === editingInviteId);
  const editing = editingProfile || editingInvite;
  const isInvite = Boolean(editingInvite && !editingProfile);
  const userPage = paginateList("admin-users", getFilteredAdminStaffProfiles());
  const departedPage = paginateList("admin-departed", getFilteredAdminDepartedProfiles());
  const staffTotal = (appData.orgProfiles || []).filter((profile) => profile && !isAdminDepartedProfile(profile)).length;
  const departedTotal = (appData.orgProfiles || []).filter((profile) => profile && isAdminDepartedProfile(profile)).length;
  const invitePage = SHOW_DEFERRED_ADMIN_CARDS ? paginateList("admin-invites", appData.pendingInvites) : null;
  const formTitle = isInvite ? "Invitation en attente" : "Modifier un utilisateur";

  return `
    <div class="feature-grid admin-user-stack">
      ${editing ? `
      <details class="admin-user-assign" open>
        <summary>${formTitle}</summary>
        <form id="admin-user-form" class="feature-form admin-user-assign-form">
          <input type="hidden" name="profile_id" value="${editingProfile?.id || ""}">
          <input type="hidden" name="invite_id" value="${editingInvite?.id || ""}">
          <p class="hierarchy-meta">L'adresse, le nom, le poste, la BU, le solde de congés, la date d'entrée et le grade viennent de Core RH. Ils ne se modifient pas ici.</p>
          <label>
            Adresse e-mail
            <input type="email" name="email" required value="${escapeHtml(editing?.email || "")}" ${editingProfile ? "readonly" : ""}>
          </label>
          <label>
            Nom complet
            <input type="text" name="full_name" ${editingProfile ? "readonly" : "required"} value="${escapeHtml(editing?.full_name || "")}">
          </label>
          <div class="form-row">
            <label>
              Poste
              <input type="text" value="${escapeHtml(editing?.job_title || "—")}" readonly>
            </label>
            <label>
              BU
              <input type="text" value="${escapeHtml(editing?.division_name || "—")}" readonly>
            </label>
          </div>
          <div class="form-row">
            <label>
              Solde de congés payés (jours)
              <input type="text" value="${escapeHtml(editing?.leave_balance_cp ?? "—")}" readonly>
            </label>
            <label>
              Date d'entrée
              <input type="text" value="${escapeHtml(editing?.hired_at ? formatDate(editing.hired_at) : "—")}" readonly>
            </label>
          </div>
            <label>
            Grade de congés
            <input type="text" value="${escapeHtml(leaveGradeLabel(editing?.leave_grade))}" readonly>
            </label>
          <div class="form-row">
            <label>
              Rôle
              <select name="role" required>${roleOptions(editing?.role || "employee")}</select>
            </label>
            <label>
              Manager
              <select name="manager_id">${managerOptions(editing?.manager_id || "", editingProfile?.id || "")}</select>
            </label>
          </div>
          <div class="form-row">
            ${renderAdminVacationFields(editing)}
            <label>
              Jours fériés
              <select name="holiday_calendar">
                ${holidayCalendarOptions(editing?.holiday_calendar, { shiftCode: editing?.shift_code || "cs" })}
              </select>
            </label>
          </div>
          <label>
            Règle de télétravail
            <select name="telework_days">
              ${teleworkDaysOptions(editing?.telework_days, editing)}
            </select>
          </label>
          <p class="hierarchy-meta">Aucun, 1, 2 ou 3 jours par semaine. Sans règle enregistrée, R&amp;D reste à 3 jours et CS / CES / Administration à 2 jours. CS / CES chôment les jours fériés français, R&amp;D et Administration les jours fériés marocains.</p>
          ${renderModuleAccessEditor(editingProfile || editing)}
          ${editingProfile && coreDossierLines(editingProfile).length ? `
            <p class="hierarchy-meta">Dossier Core RH, repris du fichier employés. Une case vide du fichier ne l'efface pas.</p>
            <ul class="hierarchy-meta">
              ${coreDossierLines(editingProfile).map(([label, value]) => `<li><strong>${escapeHtml(label)}.</strong> ${escapeHtml(value)}</li>`).join("")}
            </ul>` : ""}
          <div class="admin-form-actions">
            <button type="submit" class="primary">Enregistrer</button>
            ${editing ? `<button type="button" id="admin-cancel-edit" class="outline-button">Annuler</button>` : ""}
          </div>
        </form>
      </details>` : ""}
      ${renderAdminAssignPanel(userPage.total)}
      <article class="card admin-sftp-card">
        <h3>Récupération Core RH</h3>
        <p class="hierarchy-meta">Trois familles : employés (EMP), managers (MNG), absences (VAL_ABS), en .csv ou .csv.asc déchiffré. Chaque famille est lue de la plus ancienne à la plus récente, dans le dossier et ses sous-dossiers. Tous les fichiers de chaque famille sont lus. Chaque ligne lit Cutoff Date, Start Date et End Date. Chaque période du fichier reste une ligne, même si le numéro d'incident est le même. Deux absences le même jour restent deux lignes. Une absence déjà connue est remplacée par la dernière valeur récupérée, y compris si le type a changé. Une ligne Record Type Delete retire l'absence du planning. Une ligne déjà identique est ignorée. Une personne inactive ou avec une date de sortie est conservée. Une case vide n'efface pas une valeur déjà connue. Ce bouton sert à un essai ou à un rattrapage.</p>
        <p class="hierarchy-meta" id="admin-sftp-status">Lecture du réglage…</p>
        <div class="admin-sftp-actions">
          <button type="button" class="outline-button" id="admin-sftp-run">Récupérer maintenant</button>
          ${adminSftpLastReport?.ok && adminSftpLastReport?.summary ? `<button type="button" class="primary" id="admin-sftp-report">Voir le bilan</button>` : ""}
        </div>
      </article>
      <article class="card table-card admin-user-list" data-guide="admin-users">
        <div class="toolbar">
          <h3>Utilisateurs <span id="admin-user-count" class="admin-user-count">${userPage.total} / ${staffTotal}</span></h3>
          <label class="admin-user-search">
            Rechercher
            <input type="search" id="admin-user-search" value="${escapeHtml(adminUserQuery)}" placeholder="Nom, prénom, matricule">
          </label>
        </div>
        ${renderAdminUserFilterPanel()}
        <div class="table-wrap">
          <table>
            <thead><tr><th>Nom</th><th>BU</th><th>Vacation</th><th>Rôle</th><th>Manager</th><th></th></tr></thead>
            <tbody id="admin-user-tbody">
              ${renderAdminUserRows(userPage.items)}
            </tbody>
          </table>
        </div>
        <div data-table-pager-host="admin-users">${renderTablePager(userPage)}</div>
      </article>
      <article class="card table-card admin-user-list" data-guide="admin-departed">
        <div class="toolbar">
          <h3>Démissionnaires <span id="admin-departed-count" class="admin-user-count">${departedPage.total} / ${departedTotal}</span></h3>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Nom</th><th>BU</th><th>Vacation</th><th>Rôle</th><th>Manager</th><th></th></tr></thead>
            <tbody id="admin-departed-tbody">
              ${renderAdminUserRows(departedPage.items, hasAdminUserFilters() ? "Aucun démissionnaire ne correspond aux filtres." : "Aucun démissionnaire.")}
            </tbody>
          </table>
        </div>
        <div data-table-pager-host="admin-departed">${renderTablePager(departedPage)}</div>
      </article>
    </div>
    ${SHOW_DEFERRED_ADMIN_CARDS ? `<article class="card table-card page-spacer">
      <div class="toolbar"><h3>Invitations en attente</h3></div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>E-mail</th><th>Nom</th><th>Rôle</th><th>Manager</th><th></th></tr></thead>
          <tbody>
            ${invitePage.items.length
              ? invitePage.items.map((invite) => `
                <tr>
                  <td>${escapeHtml(invite.email)}</td>
                  <td>${escapeHtml(invite.full_name)}</td>
                  <td>${badge(roleLabels[invite.role] || invite.role)}</td>
                  <td>${escapeHtml(managerName(invite.manager_id))}</td>
                  <td class="admin-row-actions">
                    <button type="button" class="outline-button admin-edit-invite" data-invite-id="${invite.id}">Gérer</button>
                    <button type="button" class="outline-button admin-delete-invite" data-invite-id="${invite.id}">Supprimer</button>
                  </td>
                </tr>`).join("")
              : `<tr><td colspan="5" class="empty-cell">Aucune invitation en attente.</td></tr>`}
          </tbody>
        </table>
      </div>
      ${renderTablePager(invitePage)}
    </article>` : ""}`;
}

function leaveGradeLabel(grade) {
  if (grade === "manager") return "Responsable — 2 j/mois";
  if (grade === "codir") return "CODIR — 2,5 j/mois";
  return grade ? "Collaborateur — 1,5 j/mois" : "—";
}

function normalizeTeleworkDays(value) {
  if (value == null || value === "") return null;
  const days = Number(value);
  return days === 0 || days === 1 || days === 2 || days === 3 ? days : null;
}

function teleworkDaysOptions(selected, profile, { emptyLabel } = {}) {
  const stored = normalizeTeleworkDays(selected);
  const current = stored == null && profile ? effectiveTeleworkDays(profile) : stored;
  const empty = emptyLabel ? `<option value="">${escapeHtml(emptyLabel)}</option>` : "";
  const options = [
    [0, "Aucun"],
    [1, "1 jour"],
    [2, "2 jours"],
    [3, "3 jours"]
  ];
  return `
    ${empty}
    ${options.map(([value, label]) => `<option value="${value}"${current === value ? " selected" : ""}>${label}</option>`).join("")}`;
}

function effectiveTeleworkDays(profile) {
  const stored = normalizeTeleworkDays(profile?.telework_days);
  if (stored != null) return stored;
  const dept = planningDeptOf(profile || {});
  return ttQuotaForDept(dept);
}

function holidayCalendarLabel(calendar) {
  return String(calendar || "").toLowerCase() === "ma" ? "Maroc" : "France";
}

function holidayCalendarOptions(selected, { emptyLabel, shiftCode } = {}) {
  const current = emptyLabel && (selected == null || selected === "")
    ? ""
    : normalizeHolidayCalendar(selected, shiftCode);
  const empty = emptyLabel ? `<option value="">${escapeHtml(emptyLabel)}</option>` : "";
  return `
    ${empty}
    <option value="ma"${current === "ma" ? " selected" : ""}>Maroc</option>
    <option value="fr"${current === "fr" ? " selected" : ""}>France</option>`;
}

function adminFilterSelect(name, label, optionsHtml) {
  return `
    <label>
      ${label}
      <select data-admin-user-filter="${name}">
        ${optionsHtml}
      </select>
    </label>`;
}

function renderAdminUserFilterPanel() {
  const managers = (appData.orgProfiles || [])
    .filter((profile) => (appData.orgProfiles || []).some((item) => item.manager_id === profile.id))
    .sort((left, right) => String(left.full_name || "").localeCompare(String(right.full_name || ""), "fr"));
  const roleFilter = `
    <option value="">Tous</option>
    ${ASSIGNABLE_ROLES.map((role) => `<option value="${role}"${adminUserFilters.role === role ? " selected" : ""}>${escapeHtml(roleLabels[role])}</option>`).join("")}`;
  const managerFilter = `
    <option value="">Tous</option>
    <option value="__none__"${adminUserFilters.managerId === "__none__" ? " selected" : ""}>Sans manager</option>
    ${managers.map((profile) => `<option value="${profile.id}"${adminUserFilters.managerId === profile.id ? " selected" : ""}>${escapeHtml(profile.full_name)}</option>`).join("")}`;
  const deptFilter = `
    <option value="">Toutes</option>
    ${adminDepartmentList().map((dept) => `<option value="${escapeHtml(dept)}"${adminUserFilters.department === dept ? " selected" : ""}>${escapeHtml(dept)}</option>`).join("")}`;
  const gradeFilter = `
    <option value="">Tous</option>
    <option value="employee"${adminUserFilters.leaveGrade === "employee" ? " selected" : ""}>Collaborateur</option>
    <option value="manager"${adminUserFilters.leaveGrade === "manager" ? " selected" : ""}>Responsable</option>
    <option value="codir"${adminUserFilters.leaveGrade === "codir" ? " selected" : ""}>CODIR</option>`;
  const shiftFilter = `
    <option value="">Toutes</option>
    ${SHIFT_DEPT_META.map(({ code, name }) => `<option value="${code}"${adminUserFilters.shiftCode === code ? " selected" : ""}>${escapeHtml(name)}</option>`).join("")}`;
  return `
    <details class="collapse-panel"${isFilterPanelOpen("admin") ? " open" : ""} data-filter-panel="admin">
      <summary>Filtres</summary>
      <div class="feature-form collapse-panel-form admin-user-filters">
        <div class="form-row">
          ${adminFilterSelect("role", "Rôle", roleFilter)}
          ${adminFilterSelect("managerId", "Manager", managerFilter)}
        </div>
        <div class="form-row">
          ${adminFilterSelect("division", "BU", `
            <option value="">Toutes</option>
            ${adminDivisionList().map((bu) => `<option value="${escapeHtml(bu)}"${adminUserFilters.division === bu ? " selected" : ""}>${escapeHtml(bu)}</option>`).join("")}
            <option value="__none__"${adminUserFilters.division === "__none__" ? " selected" : ""}>Sans BU</option>`)}
          ${adminFilterSelect("department", "Équipe", deptFilter)}
        </div>
        <div class="form-row">
          ${adminFilterSelect("leaveGrade", "Grade de congés", gradeFilter)}
        </div>
        <div class="form-row">
          ${adminFilterSelect("holidayCalendar", "Jours fériés", holidayCalendarOptions(adminUserFilters.holidayCalendar, { emptyLabel: "Tous" }))}
          ${adminFilterSelect("shiftCode", "Vacation", shiftFilter)}
        </div>
        <div class="form-row">
          ${adminFilterSelect("situation", "Situation", `
            <option value="">Toutes</option>
            <option value="active"${adminUserFilters.situation === "active" ? " selected" : ""}>En poste</option>
            <option value="leaving"${adminUserFilters.situation === "leaving" ? " selected" : ""}>Départ prévu</option>
            <option value="departed"${adminUserFilters.situation === "departed" ? " selected" : ""}>Démissionnaire</option>`)}
        </div>
      </div>
    </details>`;
}

function adminAssignScopeChoices(scope = adminAssignScope) {
  const profiles = appData.orgProfiles || [];
  if (scope === "division") {
    const choices = adminDivisionList().map((value) => ({ value, label: value }));
    if (profiles.some((profile) => !String(profile.division_name || "").trim())) {
      choices.push({ value: "__none__", label: "Sans BU" });
    }
    return choices;
  }
  if (scope === "manager") {
    const managers = profiles
      .filter((profile) => profiles.some((item) => item.manager_id === profile.id))
      .sort((left, right) => String(left.full_name || "").localeCompare(String(right.full_name || ""), "fr"))
      .map((profile) => ({ value: profile.id, label: profile.full_name || "Collaborateur", detail: "" }));
    if (profiles.some((profile) => !profile.manager_id)) managers.push({ value: "__none__", label: "Sans manager", detail: "" });
    return managers;
  }
  if (scope === "person") {
    return [...profiles]
      .sort((left, right) => String(left.full_name || "").localeCompare(String(right.full_name || ""), "fr"))
      .map((profile) => ({
        value: profile.id,
        label: profile.full_name || "Collaborateur",
        detail: [profile.matricule, profile.division_name].filter(Boolean).join(" · ")
      }));
  }
  if (scope === "shift") {
    return SHIFT_DEPT_META.map(({ code, name }) => ({ value: code, label: name }));
  }
  if (scope === "role") {
    const roles = adminRoleChoices();
    profiles.forEach((profile) => {
      const role = String(profile.role || "").trim();
      if (role && !roles.includes(role)) roles.push(role);
    });
    return roles.map((role) => ({ value: role, label: roleLabels[role] || role }));
  }
  return [];
}

function adminAssignScopeKey(profile, scope = adminAssignScope) {
  if (scope === "division") return String(profile.division_name || "").trim() || "__none__";
  if (scope === "manager") return profile.manager_id || "__none__";
  if (scope === "person") return profile.id || "";
  if (scope === "shift") return profileVacationCodes(profile)[0] || "cs";
  if (scope === "role") return String(profile.role || "employee").trim() || "employee";
  return "";
}

function adminAssignScopeSearchable(scope = adminAssignScope) {
  return scope === "manager" || scope === "person";
}

function adminAssignVisibleChoices() {
  const choices = adminAssignScopeChoices();
  if (!adminAssignScopeSearchable()) return choices;
  const query = foldPlanningToken(adminAssignScopeQuery);
  if (!query) return choices;
  return choices.filter((choice) => foldPlanningToken(`${choice.label || ""} ${choice.detail || ""}`).includes(query));
}

function profileMatchesAssignScope(profile) {
  if (adminAssignScope === "shift") {
    return profileVacationCodes(profile).some((code) => adminAssignScopeValues.has(code));
  }
  return adminAssignScopeValues.has(adminAssignScopeKey(profile));
}

function profilesMatchingAssignScope() {
  if (!adminAssignScope || !adminAssignScopeValues.size) return [];
  return (appData.orgProfiles || []).filter((profile) => profileMatchesAssignScope(profile));
}

function adminAssignPreviewText() {
  if (!adminAssignScope) return "Choisissez d'abord un périmètre.";
  const checked = adminAssignScopeValues.size;
  if (!checked) return "Cochez une ou plusieurs valeurs dans la liste.";
  const count = profilesMatchingAssignScope().length;
  const values = checked > 1 ? `${checked} valeurs cochées` : "1 valeur cochée";
  if (!count) return `${values} · aucune personne correspondante.`;
  if (count === 1) return `${values} · 1 personne sera mise à jour.`;
  return `${values} · ${count} personnes seront mises à jour.`;
}

function renderAdminScopeResults() {
  const choices = adminAssignVisibleChoices();
  if (!adminAssignScopeChoices().length) return `<p class="hierarchy-meta">Aucune valeur pour ce périmètre.</p>`;
  if (!choices.length) return `<p class="hierarchy-meta">Aucun résultat pour cette recherche.</p>`;
  const counts = new Map();
  (appData.orgProfiles || []).forEach((profile) => {
    const keys = adminAssignScope === "shift" ? profileVacationCodes(profile) : [adminAssignScopeKey(profile)];
    keys.forEach((key) => counts.set(key, (counts.get(key) || 0) + 1));
  });
  return `
    <div class="admin-scope-tools">
      <button type="button" class="outline-button" id="admin-scope-all">Tout cocher</button>
      <button type="button" class="outline-button" id="admin-scope-none">Tout décocher</button>
    </div>
    <div class="admin-scope-list" role="group" aria-label="Valeurs du périmètre">
      ${choices.map((choice) => `
        <label class="admin-scope-item">
          <input type="checkbox" data-admin-scope-value="${escapeHtml(choice.value)}" ${adminAssignScopeValues.has(choice.value) ? "checked" : ""}>
          <span>${escapeHtml(choice.label)}${choice.detail ? `<small class="admin-scope-detail">${escapeHtml(choice.detail)}</small>` : ""}</span>
          <small>${adminAssignScope === "person" ? "" : (counts.get(choice.value) || 0)}</small>
        </label>`).join("")}
    </div>`;
}

function renderAdminScopeChoices() {
  if (!adminAssignScope) {
    return `<p class="hierarchy-meta">La liste apparaît après le choix du périmètre.</p>`;
  }
  const search = adminAssignScopeSearchable()
    ? `<label class="admin-scope-search">
        Rechercher
        <input type="search" id="admin-scope-search" value="${escapeHtml(adminAssignScopeQuery)}" placeholder="Nom, prénom" autocomplete="off">
      </label>`
    : "";
  return `${search}<div id="admin-scope-results">${renderAdminScopeResults()}</div>`;
}

function renderAdminAssignPanel() {
  return `
    <details class="card admin-assign-board" id="admin-assign-panel"${adminAssignOpen ? " open" : ""}>
      <summary>Affectation en masse</summary>
      <div class="admin-assign-body">
      <p class="hierarchy-meta">Choisissez le périmètre, cochez une ou plusieurs valeurs, puis le rôle, la vacation ou un autre réglage à appliquer.</p>
      ${adminAssignNotice ? `<p class="planning-import-notice">${escapeHtml(adminAssignNotice)}</p>` : ""}
      <form id="admin-assign-form" class="feature-form admin-assign-actions">
        <label>
          Périmètre
          <select id="admin-assign-scope" name="scope">
            <option value=""${!adminAssignScope ? " selected" : ""}>Choisir…</option>
            <option value="shift"${adminAssignScope === "shift" ? " selected" : ""}>Vacation</option>
            <option value="manager"${adminAssignScope === "manager" ? " selected" : ""}>Manager</option>
            <option value="person"${adminAssignScope === "person" ? " selected" : ""}>Collaborateur</option>
            <option value="division"${adminAssignScope === "division" ? " selected" : ""}>BU</option>
            <option value="role"${adminAssignScope === "role" ? " selected" : ""}>Rôle</option>
          </select>
        </label>
        <div id="admin-scope-host">${renderAdminScopeChoices()}</div>
        <p class="hierarchy-meta" id="admin-assign-preview">${escapeHtml(adminAssignPreviewText())}</p>
        <div class="form-row">
          <label>
            Rôle à appliquer
            <select name="role">
              <option value="">Inchangé</option>
              ${ASSIGNABLE_ROLES.map((role) => `<option value="${role}">${escapeHtml(roleLabels[role])}</option>`).join("")}
            </select>
          </label>
          <label>
            Vacation à appliquer
            <select name="shift_code">
              <option value="">Inchangée</option>
              ${SHIFT_DEPT_META.map(({ code, name }) => `<option value="${code}">${escapeHtml(name)}</option>`).join("")}
            </select>
          </label>
        </div>
        <div class="form-row">
          <label>
            Manager à appliquer
            <select name="manager_id">
              <option value="">Inchangé</option>
              <option value="__none__">Aucun manager</option>
              ${(appData.orgProfiles || []).map((profile) => `<option value="${profile.id}">${escapeHtml(profile.full_name)}</option>`).join("")}
            </select>
          </label>
          <label>
            Jours fériés
            <select name="holiday_calendar">
              ${holidayCalendarOptions("", { emptyLabel: "Inchangés" })}
            </select>
          </label>
        </div>
        <label>
          Règle de télétravail
          <select name="telework_days">
            ${teleworkDaysOptions(null, null, { emptyLabel: "Inchangée" })}
          </select>
        </label>
        <div class="admin-assign-modules">
          <label class="admin-assign-modules-toggle">
            <input type="checkbox" name="apply_module_access"${adminAssignApplyModules ? " checked" : ""}>
            Appliquer les droits des onglets
          </label>
          ${renderModuleAccessEditor({ role: "employee" }, { bulk: true })}
        </div>
        <p class="hierarchy-meta">Un rôle applique les droits Visibilité / Lecture / Écriture de ce rôle. CS et CES suivent les jours fériés français, R&amp;D et Administration / RH les jours fériés marocains.</p>
        <button type="submit" class="primary" id="admin-assign-submit">Appliquer au périmètre</button>
      </form>
      </div>
    </details>`;
}

function parseAdminAssignPatch(data) {
  const patch = {};
  const role = String(data.get("role") || "");
  const applyModules = data.get("apply_module_access") === "on" || adminAssignApplyModules;
  if (ASSIGNABLE_ROLES.includes(role)) {
    patch.role = role;
  }
  if (applyModules && (adminAssignModuleAccessCustomized || !ASSIGNABLE_ROLES.includes(role))) {
    patch.module_access = readModuleAccessForm(data);
    patch.moduleAccessFromForm = true;
    patch.tabs_unlocked = moduleAccessOpensTabs(patch.module_access);
  } else if (ASSIGNABLE_ROLES.includes(role)) {
    patch.module_access = moduleTemplateForRole(role);
    patch.tabs_unlocked = moduleAccessOpensTabs(patch.module_access);
  }
  const managerId = String(data.get("manager_id") || "");
  if (managerId === "__none__") patch.manager_id = null;
  else if (managerId) patch.manager_id = managerId;
  const telework = normalizeTeleworkDays(data.get("telework_days"));
  if (telework != null && String(data.get("telework_days") || "") !== "") patch.telework_days = telework;
  const holiday = String(data.get("holiday_calendar") || "");
  if (holiday === "ma" || holiday === "fr") patch.holiday_calendar = holiday;
  const shift = String(data.get("shift_code") || "").toLowerCase();
  if (["cs", "ces", "rnd", "adm"].includes(shift)) {
    patch.shift_code = shift;
    patch.vacation_codes = [shift];
    if (!patch.holiday_calendar) patch.holiday_calendar = defaultHolidayCalendarForShift(shift);
  }
  return patch;
}

function countAdmins() {
  return (appData.orgProfiles || []).filter((profile) => isAdministratorRole(profile.role)).length;
}

function canDeleteAdminProfile(profile) {
  if (!profile?.id || profile.id === session?.user?.id) return false;
  if (isAdministratorRole(profile.role)) return countAdmins() > 1;
  return true;
}

async function deleteAdminProfile(profile) {
  if (!canDeleteAdminProfile(profile)) {
    throw new Error("Ce compte ne peut pas être supprimé.");
  }
  if (usesDatabase() && !isAdmin()) {
    throw new Error("Seul un administrateur ou un créateur peut supprimer un compte.");
  }
  if (!usesDatabase()) {
    appData.orgProfiles = (appData.orgProfiles || []).filter((item) => item.id !== profile.id);
    appData.orgProfiles.forEach((item) => {
      if (item.manager_id === profile.id) item.manager_id = null;
    });
    return;
  }
  const cleared = await supabaseClient.from("profiles").update({ manager_id: null }).eq("manager_id", profile.id);
  if (cleared.error) throw cleared.error;
  const { error } = await supabaseClient.from("profiles").delete().eq("id", profile.id);
  if (error) throw error;
}

function applyAdminAssignLocally(profiles, changed) {
  profiles.forEach((profile) => {
    Object.assign(profile, changed);
    if (appData.profile?.id === profile.id) Object.assign(appData.profile, changed);
  });
}

async function persistAdminAssign(profiles, patch) {
  const keys = Object.keys(patch);
  if (!keys.length) throw new Error("Choisissez au moins un champ à modifier.");
  if (!profiles.length) throw new Error("Aucune personne ne correspond au périmètre coché.");
  let remainingAdmins = countAdmins();
  let updated = 0;
  let skipped = 0;
  const groups = new Map();
  for (const profile of profiles) {
    const next = { ...patch };
    if (next.manager_id === profile.id) delete next.manager_id;
    if (next.role) {
      const wasAdmin = isAdministratorRole(profile.role);
      const staysAdmin = isAdministratorRole(next.role);
      if (profile.role === "creator" || (wasAdmin && !staysAdmin && remainingAdmins <= 1)) {
        delete next.role;
      } else if (wasAdmin && !staysAdmin) {
        remainingAdmins -= 1;
      }
    }
    if (next.moduleAccessFromForm && next.module_access) {
      next.module_access = sanitizeAssignedModuleAccess(next.module_access, next.role || profile.role, profile);
      next.tabs_unlocked = moduleAccessOpensTabs(next.module_access);
    } else if (next.role) {
      next.module_access = moduleTemplateForRole(next.role, profile);
      next.tabs_unlocked = moduleAccessOpensTabs(next.module_access);
    }
    delete next.moduleAccessFromForm;
    const changed = {};
    Object.entries(next).forEach(([key, value]) => {
      if (key === "module_access") {
        if (JSON.stringify(profile.module_access || null) !== JSON.stringify(value || null)) changed[key] = value;
        return;
      }
      if (profile[key] !== value) changed[key] = value;
    });
    if (!Object.keys(changed).length) {
      skipped += 1;
      continue;
    }
    const signature = JSON.stringify(changed);
    if (!groups.has(signature)) groups.set(signature, { changed, profiles: [] });
    groups.get(signature).profiles.push(profile);
  }
  if (!usesDatabase()) {
    groups.forEach((group) => {
      applyAdminAssignLocally(group.profiles, group.changed);
      updated += group.profiles.length;
      group.profiles.forEach((profile) => {
        pushDemoHrAlert({
          recipientId: profile.id,
          title: "Profil modifié",
          body: "Votre profil a été modifié. Affectation groupée.",
          kind: "modification",
          page: "home",
          dedupe: `profile-${profile.id}-${Date.now()}`
        });
      });
    });
    if (updated) {
      recordLocalAudit("account.update", "Affectation groupée sur les profils", `${updated} profil${updated > 1 ? "s" : ""}`);
    }
    return { updated, skipped };
  }
  for (const group of groups.values()) {
    for (let index = 0; index < group.profiles.length; index += 80) {
      const slice = group.profiles.slice(index, index + 80);
      await persistWithGtaFallback(
        (row) => supabaseClient.from("profiles").update(row).in("id", slice.map((profile) => profile.id)),
        group.changed
      );
      applyAdminAssignLocally(slice, group.changed);
      updated += slice.length;
    }
  }
  return { updated, skipped };
}

function syncAdminFilterControls() {
  document.querySelectorAll("[data-admin-user-filter]").forEach((select) => {
    const key = select.dataset.adminUserFilter;
    if (Object.prototype.hasOwnProperty.call(adminUserFilters, key)) select.value = adminUserFilters[key] || "";
  });
}

function refreshAdminScopePreview() {
  const preview = document.querySelector("#admin-assign-preview");
  if (preview) preview.textContent = adminAssignPreviewText();
}

function refreshAdminScopeResults() {
  const host = document.querySelector("#admin-scope-results");
  if (host) host.innerHTML = renderAdminScopeResults();
  refreshAdminScopePreview();
  bindAdminScopeChoices();
}

function refreshAdminScopeList() {
  const host = document.querySelector("#admin-scope-host");
  if (host) host.innerHTML = renderAdminScopeChoices();
  refreshAdminScopePreview();
  bindAdminScopeSearch();
  bindAdminScopeChoices();
}

function bindAdminScopeSearch() {
  const input = document.querySelector("#admin-scope-search");
  if (!input || input.dataset.humanaBound) return;
  input.dataset.humanaBound = "1";
  input.addEventListener("input", () => {
    adminAssignScopeQuery = input.value;
    refreshAdminScopeResults();
  });
}

function bindAdminScopeChoices() {
  document.querySelectorAll("[data-admin-scope-value]").forEach((input) => {
    if (input.dataset.humanaBound) return;
    input.dataset.humanaBound = "1";
    input.addEventListener("change", () => {
      const value = input.dataset.adminScopeValue || "";
      if (!value) return;
      if (input.checked) adminAssignScopeValues.add(value);
      else adminAssignScopeValues.delete(value);
      refreshAdminScopePreview();
    });
  });
  document.querySelector("#admin-scope-all")?.addEventListener("click", () => {
    adminAssignVisibleChoices().forEach((choice) => adminAssignScopeValues.add(choice.value));
    refreshAdminScopeResults();
  });
  document.querySelector("#admin-scope-none")?.addEventListener("click", () => {
    adminAssignVisibleChoices().forEach((choice) => adminAssignScopeValues.delete(choice.value));
    refreshAdminScopeResults();
  });
}

function refreshAdminUserTable() {
  resetTablePage("admin-users");
  resetTablePage("admin-departed");
  const page = paginateList("admin-users", getFilteredAdminStaffProfiles());
  const departedPage = paginateList("admin-departed", getFilteredAdminDepartedProfiles());
  const staffTotal = (appData.orgProfiles || []).filter((profile) => profile && !isAdminDepartedProfile(profile)).length;
  const departedTotal = (appData.orgProfiles || []).filter((profile) => profile && isAdminDepartedProfile(profile)).length;
  const tbody = document.querySelector("#admin-user-tbody");
  const count = document.querySelector("#admin-user-count");
  const host = document.querySelector("[data-table-pager-host='admin-users']");
  const departedBody = document.querySelector("#admin-departed-tbody");
  const departedCount = document.querySelector("#admin-departed-count");
  const departedHost = document.querySelector("[data-table-pager-host='admin-departed']");
  if (tbody) tbody.innerHTML = renderAdminUserRows(page.items);
  if (count) count.textContent = `${page.total} / ${staffTotal}`;
  if (host) host.innerHTML = renderTablePager(page);
  if (departedBody) {
    departedBody.innerHTML = renderAdminUserRows(
      departedPage.items,
      hasAdminUserFilters() ? "Aucun démissionnaire ne correspond aux filtres." : "Aucun démissionnaire."
    );
  }
  if (departedCount) departedCount.textContent = `${departedPage.total} / ${departedTotal}`;
  if (departedHost) departedHost.innerHTML = renderTablePager(departedPage);
  syncAdminFilterControls();
  bindAdminProfileRowActions();
  bindTablePagers();
}

function bindAdminProfileRowActions() {
  document.querySelectorAll(".admin-edit-profile").forEach((button) => {
    if (button.dataset.humanaBound) return;
    button.dataset.humanaBound = "1";
    button.addEventListener("click", () => {
      setUserAccountEditing({ profileId: button.dataset.profileId, inviteId: "" });
      renderApp();
    });
  });
  document.querySelectorAll(".admin-delete-profile").forEach((button) => {
    if (button.dataset.humanaBound) return;
    button.dataset.humanaBound = "1";
    button.addEventListener("click", () => {
      const profile = appData.orgProfiles.find((item) => item.id === button.dataset.profileId);
      if (!profile || !canDeleteAdminProfile(profile)) return;
      const name = profile.full_name || profile.email || "ce compte";
      if (!confirm(`Supprimer le compte de ${name} ?`)) return;
      withAction(async () => {
        await deleteAdminProfile(profile);
        if (getUserAccountEditing().editingId === profile.id) clearUserAccountEditing();
        currentPage = "admin";
      });
    });
  });
}

let adminSftpNotice = "";
let adminSftpLastReport = null;

function sftpStatusText(data) {
  if (!data?.enabled) {
    return "Récupération automatique arrêtée. Sur le serveur : SFTP_ENABLED=true, plus l'hôte, le compte et le mot de passe.";
  }
  if (data.missing?.length) return `Il manque ${data.missing.join(", ")} dans la configuration du serveur.`;
  const last = data.last?.message ? ` Dernier passage : ${data.last.message}` : "";
  return `Automatique à ${data.schedule}. Fichier : ${data.file}.${last}`;
}

async function refreshAdminSftpStatus() {
  const node = document.querySelector("#admin-sftp-status");
  if (!node) return;
  if (!usesDatabase()) {
    node.textContent = adminSftpNotice || "La démonstration locale ne contacte pas Core RH. Le passage automatique est sur le serveur.";
    return;
  }
  try {
    const response = await fetch("/api/sftp/employees/status", {
      credentials: "include",
      headers: { Accept: "application/json" }
    });
    const json = await response.json();
    if (!response.ok) throw new Error(json.error?.message || "Statut indisponible.");
    node.textContent = sftpStatusText(json.data);
  } catch (error) {
    node.textContent = error.message || "Statut indisponible.";
  }
}

function closeAdminSftpReport() {
  document.removeEventListener("keydown", onAdminSftpReportKey);
  document.getElementById("admin-sftp-report-overlay")?.remove();
}

function onAdminSftpReportKey(event) {
  if (event.key === "Escape") closeAdminSftpReport();
}

function sftpReportList(items, empty) {
  const list = (items || []).filter(Boolean);
  if (!list.length) return `<p class="hierarchy-meta">${escapeHtml(empty)}</p>`;
  return `<ul>${list.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`;
}

function exportAdminSftpMergedCsv() {
  const profiles = [...(appData.orgProfiles || [])].sort((left, right) =>
    String(left.full_name || "").localeCompare(String(right.full_name || ""), "fr")
  );
  const payroll = typeof canEditEdsPayroll === "function" && canEditEdsPayroll();
  const headers = [
    "Matricule", "Nom", "E-mail", "Poste", "Département", "Division", "Manager",
    "Statut", "Entrée", "Sortie", "Téléphone", "Ville", "Contrat"
  ];
  if (payroll) headers.push("Salaire brut fixe", "Salaire brut variable");
  const rows = profiles.map((profile) => {
    const row = [
      profile.matricule || "",
      profile.full_name || "",
      profile.email || "",
      profile.job_title || "",
      profile.department || "",
      profile.division_name || "",
      managerName(profile.manager_id),
      profile.employment_status || "",
      profile.hired_at || "",
      profile.left_at || "",
      profile.phone || "",
      profile.city || "",
      profile.contract_type || ""
    ];
    if (payroll) row.push(profile.fixed_gross_salary || "", profile.variable_gross_salary || "");
    return row;
  });
  const stamp = new Date().toISOString().slice(0, 10);
  const filename = `core-rh-fusion-${stamp}.csv`;
  downloadCsv(filename, headers, rows);
  auditReportExport("sftp.merged_export", { start: stamp, end: stamp }, rows.length, filename);
}

function openAdminSftpReport(report) {
  const data = report || adminSftpLastReport;
  if (!data?.ok) return;
  closeAdminSftpReport();
  const s = data.summary || {};
  const when = data.at ? formatDateTimeShort(data.at) : "";
  const overlay = document.createElement("div");
  overlay.id = "admin-sftp-report-overlay";
  overlay.className = "punch-rectify-overlay";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.innerHTML = `
    <div class="punch-rectify-card admin-sftp-report-card">
      <h3>Bilan de la récupération</h3>
      <p class="hierarchy-meta">${escapeHtml(when ? `Terminé le ${when}` : "Récupération terminée.")} ${escapeHtml(data.message || "")}</p>
      <h4>Fichiers pris en compte</h4>
      ${sftpReportList(s.files, "Aucun fichier EMP / MNG / VAL_ABS.")}
      <h4>Ignorés sur le serveur de fichiers</h4>
      ${sftpReportList(s.ignoredFiles, "Rien d'ignoré (xlsx, txt, ou autre hors EMP / MNG / VAL_ABS).")}
      <h4>Employés</h4>
      <p class="hierarchy-meta">${Number(s.read) || 0} lignes lues · ${Number(s.inserted) || 0} ajoutées · ${Number(s.updated) || 0} mises à jour · ${Number(s.skipped) || 0} inchangées (ignorées) · ${Number(s.left) || 0} départs conservés.</p>
      <h4>Managers</h4>
      <p class="hierarchy-meta">${Number(s.managerUpdated) || 0} liens mis à jour · ${Number(s.managerSkipped) || 0} déjà à jour · ${Number(s.managerUnknown) || 0} sans personne connue.</p>
      <h4>Absences</h4>
      <p class="hierarchy-meta">${Number(s.absenceRows) || 0} lignes lues · ${Number(s.absenceInserted) || 0} ajoutées · ${Number(s.absenceUpdated) || 0} mises à jour · ${Number(s.absenceSkipped) || 0} inchangées · ${Number(s.absenceUnknown) || 0} sans personne connue · ${Number(s.absenceDropped) || 0} illisibles · ${Number(s.absenceFailed) || 0} en erreur.</p>
      <div class="punch-rectify-actions">
        <button type="button" class="outline-button" data-sftp-report-close>Fermer</button>
        <button type="button" class="primary" data-sftp-report-export>Exporter les données fusionnées</button>
      </div>
    </div>`;
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) closeAdminSftpReport();
  });
  overlay.querySelector("[data-sftp-report-close]")?.addEventListener("click", closeAdminSftpReport);
  overlay.querySelector("[data-sftp-report-export]")?.addEventListener("click", () => {
    exportAdminSftpMergedCsv();
  });
  document.body.appendChild(overlay);
  overlay.querySelector("[data-sftp-report-export]")?.focus();
  document.addEventListener("keydown", onAdminSftpReportKey);
}

async function postAdminSftpSync() {
  const csrf = await fetch("/api/auth/csrf", {
    credentials: "include",
    headers: { Accept: "application/json" }
  });
  const token = await csrf.json();
  const response = await fetch("/api/sftp/employees/sync", {
    method: "POST",
    credentials: "include",
    headers: {
      Accept: "application/json",
      "X-CSRF-Token": token.csrfToken || ""
    }
  });
  const json = await response.json();
  if (!response.ok) throw new Error(json.error?.message || "Récupération impossible.");
  return json.data;
}

function bindUserAccountSection() {
  document.querySelector(".admin-user-assign")?.addEventListener("toggle", (event) => {
    adminUserFormOpen = event.currentTarget.open;
  });
  document.querySelector("#admin-assign-panel")?.addEventListener("toggle", (event) => {
    adminAssignOpen = event.currentTarget.open;
  });
  syncAdminFilterControls();
  bindAdminScopeSearch();
  bindAdminScopeChoices();
  document.querySelector("#admin-assign-scope")?.addEventListener("change", (event) => {
    adminAssignScope = String(event.currentTarget.value || "");
    adminAssignScopeQuery = "";
    adminAssignScopeValues.clear();
    refreshAdminScopeList();
  });
  const assignForm = document.querySelector("#admin-assign-form");
  const assignApply = assignForm?.querySelector("[name='apply_module_access']");
  assignApply?.addEventListener("change", () => {
    adminAssignApplyModules = Boolean(assignApply.checked);
  });
  assignForm?.querySelector("[name='role']")?.addEventListener("change", (event) => {
    const role = String(event.currentTarget.value || "");
    if (!ASSIGNABLE_ROLES.includes(role)) return;
    applyModuleAccessToForm(assignForm, moduleTemplateForRole(role));
    adminAssignModuleAccessCustomized = false;
    adminAssignApplyModules = true;
    if (assignApply) assignApply.checked = true;
  });
  assignForm?.addEventListener("change", (event) => {
    const target = event.target;
    if (!target?.name) return;
    if (target.name.startsWith("access_write_") || target.name.startsWith("access_read_") || target.name.startsWith("access_visible_")) {
      adminAssignModuleAccessCustomized = true;
      adminAssignApplyModules = true;
      if (assignApply) assignApply.checked = true;
    }
    if (target.name.startsWith("access_write_") && target.checked) {
      const moduleId = target.name.slice("access_write_".length);
      const read = assignForm.querySelector('[name="access_read_' + moduleId + '"]');
      const visible = assignForm.querySelector('[name="access_visible_' + moduleId + '"]');
      if (read && !read.disabled) read.checked = true;
      if (visible && !visible.disabled) visible.checked = true;
    }
    if (target.name.startsWith("access_read_") && target.checked) {
      const visible = assignForm.querySelector('[name="access_visible_' + target.name.slice("access_read_".length) + '"]');
      if (visible && !visible.disabled) visible.checked = true;
    }
    if (target.name.startsWith("access_read_") && !target.checked) {
      const write = assignForm.querySelector('[name="access_write_' + target.name.slice("access_read_".length) + '"]');
      if (write && !write.disabled) write.checked = false;
    }
    if (target.name.startsWith("access_visible_") && !target.checked) {
      const moduleId = target.name.slice("access_visible_".length);
      const read = assignForm.querySelector('[name="access_read_' + moduleId + '"]');
      const write = assignForm.querySelector('[name="access_write_' + moduleId + '"]');
      if (read && !read.disabled) read.checked = false;
      if (write && !write.disabled) write.checked = false;
    }
  });

  const userForm = document.querySelector("#admin-user-form");
  const shiftSelect = userForm?.querySelector("[name='shift_code']");
  const holidaySelect = userForm?.querySelector("[name='holiday_calendar']");
  if (shiftSelect && holidaySelect) {
    shiftSelect.addEventListener("change", () => {
      holidaySelect.value = defaultHolidayCalendarForShift(shiftSelect.value);
    });
  }
  userForm?.querySelectorAll("[name='vacation_codes']").forEach((input) => {
    input.addEventListener("change", () => {
      if (!holidaySelect) return;
      const selected = [...userForm.querySelectorAll("[name='vacation_codes']:checked")].map((item) => item.value);
      if (!selected.length) {
        input.checked = true;
        return;
      }
      holidaySelect.value = defaultHolidayCalendarForShift(primaryVacationCode(selected, shiftSelect?.value));
    });
  });
  syncAdminVacationFields(userForm);
  adminModuleAccessCustomized = false;
  const applyRoleAccess = (role) => {
    const profileId = String(userForm?.querySelector("[name='profile_id']")?.value || "");
    const profile = (appData.orgProfiles || []).find((item) => item.id === profileId);
    applyModuleAccessToForm(userForm, moduleTemplateForRole(role, profile));
    adminModuleAccessCustomized = false;
  };
  userForm?.querySelector("[name='role']")?.addEventListener("change", (event) => {
    applyRoleAccess(event.currentTarget.value);
    syncAdminVacationFields(userForm);
  });
  userForm?.querySelector("[name='role']")?.addEventListener("input", (event) => {
    applyRoleAccess(event.currentTarget.value);
    syncAdminVacationFields(userForm);
  });
  userForm?.addEventListener("change", (event) => {
    const target = event.target;
    if (!target?.name) return;
    if (target.name.startsWith("access_write_") || target.name.startsWith("access_read_") || target.name.startsWith("access_visible_")) {
      adminModuleAccessCustomized = true;
    }
    if (target.name.startsWith("access_write_") && target.checked) {
      const moduleId = target.name.slice("access_write_".length);
      const read = userForm.querySelector('[name="access_read_' + moduleId + '"]');
      const visible = userForm.querySelector('[name="access_visible_' + moduleId + '"]');
      if (read && !read.disabled) read.checked = true;
      if (visible && !visible.disabled) visible.checked = true;
    }
    if (target.name.startsWith("access_read_") && target.checked) {
      const visible = userForm.querySelector('[name="access_visible_' + target.name.slice("access_read_".length) + '"]');
      if (visible && !visible.disabled) visible.checked = true;
    }
    if (target.name.startsWith("access_read_") && !target.checked) {
      const write = userForm.querySelector('[name="access_write_' + target.name.slice("access_read_".length) + '"]');
      if (write && !write.disabled) write.checked = false;
    }
    if (target.name.startsWith("access_visible_") && !target.checked) {
      const moduleId = target.name.slice("access_visible_".length);
      const read = userForm.querySelector('[name="access_read_' + moduleId + '"]');
      const write = userForm.querySelector('[name="access_write_' + moduleId + '"]');
      if (read && !read.disabled) read.checked = false;
      if (write && !write.disabled) write.checked = false;
    }
  });

  document.querySelector("#admin-user-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    let parsed;
    try {
      parsed = parseUserAccountForm(new FormData(form));
    } catch (error) {
      alert(error.message || "Impossible d'enregistrer ce compte.");
      return;
    }

    if (!parsed.email) {
      alert("L'adresse e-mail est obligatoire.");
      return;
    }

    withAction(async () => {
      await persistUserAccount(parsed);
      clearUserAccountEditing();
      form.reset();
      currentPage = "admin";
    });
  });

  refreshAdminSftpStatus();
  document.querySelector("#admin-sftp-report")?.addEventListener("click", () => {
    openAdminSftpReport(adminSftpLastReport);
  });
  document.querySelector("#admin-sftp-run")?.addEventListener("click", () => {
    const node = document.querySelector("#admin-sftp-status");
    if (!usesDatabase()) {
      adminSftpNotice = "La démonstration locale ne contacte pas Core RH. Le bouton agit sur le serveur.";
      if (node) node.textContent = adminSftpNotice;
      return;
    }
    if (node) node.textContent = "Récupération en cours…";
    postAdminSftpSync()
      .then(async (data) => {
        adminSftpLastReport = data;
        if (node) node.textContent = data?.message || "Récupération terminée.";
        if (usesDatabase()) await loadPageData("admin", { force: true });
        currentPage = "admin";
        renderApp();
      })
      .catch((error) => {
        const message = error?.message || "Récupération impossible.";
        if (node) node.textContent = message;
        appData.error = message;
        renderApp();
      });
  });


  document.querySelector("#admin-cancel-edit")?.addEventListener("click", () => {
    clearUserAccountEditing();
    renderApp();
  });

  bindAdminProfileRowActions();

  document.querySelector("#admin-user-search")?.addEventListener("input", (event) => {
    adminUserQuery = event.currentTarget.value;
    refreshAdminUserTable();
  });

  document.querySelectorAll("[data-admin-user-filter]").forEach((select) => {
    select.addEventListener("change", () => {
      const key = select.dataset.adminUserFilter;
      if (!Object.prototype.hasOwnProperty.call(adminUserFilters, key)) return;
      adminUserFilters[key] = select.value;
      refreshAdminUserTable();
    });
  });

  document.querySelector("#admin-assign-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const patch = parseAdminAssignPatch(new FormData(event.currentTarget));
    if (!adminAssignScope) {
      alert("Choisissez d'abord un périmètre.");
      return;
    }
    if (!adminAssignScopeValues.size) {
      alert("Cochez au moins une valeur dans la liste.");
      return;
    }
    const profiles = profilesMatchingAssignScope();
    if (!Object.keys(patch).length) {
      alert("Choisissez un rôle, une vacation, les droits des onglets, ou un autre réglage.");
      return;
    }
    if (!profiles.length) {
      alert("Aucune personne ne correspond aux cases cochées.");
      return;
    }
    if (profiles.length > 1 && !confirm(`Appliquer cette affectation à ${profiles.length} personnes ?`)) return;
    adminAssignOpen = true;
    withAction(async () => {
      const result = await persistAdminAssign(profiles, patch);
      adminAssignApplyModules = false;
      adminAssignModuleAccessCustomized = false;
      adminAssignNotice = `${result.updated} mise${result.updated > 1 ? "s" : ""} à jour${result.skipped ? ` · ${result.skipped} inchangé${result.skipped > 1 ? "s" : ""}` : ""}.`;
      currentPage = "admin";
    }, 60000);
  });

  document.querySelectorAll(".admin-edit-invite").forEach((button) => {
    button.addEventListener("click", () => {
      setUserAccountEditing({ profileId: "", inviteId: button.dataset.inviteId });
      renderApp();
    });
  });

  document.querySelectorAll(".admin-delete-invite").forEach((button) => {
    button.addEventListener("click", () => {
      if (!confirm("Supprimer cette invitation ?")) return;
      withAction(async () => {
        const { error } = await supabaseClient
          .from("pending_invites")
          .delete()
          .eq("id", button.dataset.inviteId);
        if (error) throw error;
        clearUserAccountEditing();
        currentPage = "admin";
      });
    });
  });

  document.querySelector("#admin-gta-settings-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const shiftHours = {};
    SHIFT_DEPT_META.forEach(({ code }) => {
      shiftHours[code] = {
        start: normalizeHhmm(data.get(`start_${code}`), defaultShiftHours()[code].start),
        end: normalizeHhmm(data.get(`end_${code}`), defaultShiftHours()[code].end)
      };
    });
    withAction(async () => {
      await saveGtaSettings({
        timezone: String(data.get("timezone") || "GMT+1"),
        shiftHours
      });
      currentPage = "admin";
    });
  });
}

function storagePrefix() {
  return `humana_${session?.user?.email || "demo"}_`;
}

function loadStore(key, fallback) {
  try {
    const raw = localStorage.getItem(storagePrefix() + key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function saveStore(key, value) {
  if (key === "leaveRequests") demoLeaveRequestsMemo = { key: "", rows: null };
  if (key === "overtimeRequests" || key === "punchCorrections" || key === "activityEntries") {
    demoGtaStoreMemo.delete(`${storagePrefix()}|${key}`);
  }
  localStorage.setItem(storagePrefix() + key, JSON.stringify(value));
}

function getUserName() {
  const metadata = session?.user?.user_metadata || {};
  return appData.profile?.full_name || metadata.full_name || metadata.name || session?.user?.email?.split("@")[0] || "Collaborateur";
}

function formatDate(value) {
  return new Date(value).toLocaleDateString("fr-FR", {
    day: "2-digit",
    month: "short",
    year: "numeric"
  });
}

function formatMad(amount) {
  const value = Number(amount);
  if (!Number.isFinite(value)) return "—";
  return `${value.toLocaleString("fr-FR", { minimumFractionDigits: 0, maximumFractionDigits: 2 })} MAD`;
}

function isHrRequestPending(status) {
  const value = String(status || "").toLowerCase();
  return value.includes("attente") || value.includes("valider") || value.includes("prise en charge");
}

function formatTime(value) {
  const civil = toCompanyCivil(value);
  return `${String(civil.hours).padStart(2, "0")}:${String(civil.minutes).padStart(2, "0")}`;
}

function formatTimeSeconds(value) {
  if (!value) return "—";
  const civil = toCompanyCivil(value);
  return `${String(civil.hours).padStart(2, "0")}:${String(civil.minutes).padStart(2, "0")}:${String(civil.seconds).padStart(2, "0")}`;
}

function getPunches() {
  if (usesDatabase()) {
    const fromDb = (appData.punches || []).map((punch) => ({
      type: punch.punch_type,
      time: punch.punched_at,
      workLocation: punch.work_location || null,
      workStatus: punch.work_status || punch.workStatus || null,
      disconnect_reason: punch.disconnect_reason || null
    }));
    const localStatus = loadStore("workStatusPunches", []);
    return [...fromDb, ...localStatus].sort((a, b) => new Date(a.time) - new Date(b.time));
  }
  return loadStore("punches", []);
}

let demoLeaveRequestsMemo = { key: "", rows: null };

function getLeaveRequests() {
  if (usesDatabase()) {
    return appData.leaveRequests.map((request) => ({
      id: request.id,
      userId: request.user_id,
      type: request.leave_type,
      start: leaveDateKey(request.start_date),
      end: leaveDateKey(request.end_date || request.start_date),
      days: request.days,
      hours: request.hours,
      unit: request.unit,
      halfDay: request.half_day,
      motif: request.motif,
      attachmentName: request.attachment_name,
      workflowStep: request.workflow_step || 1,
      comment: request.comment,
      status: request.status,
      created: request.created_at
    }));
  }
  const key = storagePrefix();
  if (demoLeaveRequestsMemo.rows && demoLeaveRequestsMemo.key === key) return demoLeaveRequestsMemo.rows;
  const rows = loadStore("leaveRequests", []);
  demoLeaveRequestsMemo = { key, rows };
  return rows;
}

function getAttestationRequests() {
  if (usesDatabase()) {
    return appData.attestationRequests.map((request) => ({
      id: request.id,
      userId: request.user_id,
      kind: isOtherHrType(request.document_type) ? "other" : "attestation",
      type: request.document_type,
      reason: request.reason,
      status: request.status,
      created: request.created_at
    }));
  }
  return loadStore("attestationRequests", []).map((request) => ({
    ...request,
    kind: request.kind || (isOtherHrType(request.type) ? "other" : "attestation")
  }));
}

function getSalaryAdvanceRequests() {
  if (usesDatabase()) {
    return (appData.salaryAdvanceRequests || []).map((request) => ({
      id: request.id,
      userId: request.user_id,
      kind: "advance",
      amount: request.amount,
      requestedAmount: request.requested_amount ?? request.requestedAmount ?? request.amount,
      reason: request.reason,
      advanceKind: request.advance_kind || request.advanceKind || "",
      reviewComment: request.review_comment || request.reviewComment || "",
      status: request.status,
      created: request.created_at
    }));
  }
  return loadStore("salaryAdvanceRequests", []).map((request) => ({ ...request, kind: "advance" }));
}

const ADVANCE_CUTOFF_DAY = 6;
const ADVANCE_YEAR_LIMIT = 4;
const ADVANCE_NET_RATIO = 0.3;

function isCadreForAdvance(profile = appData.profile) {
  if (isDirecteurLike(profile)) return true;
  if (["manager", "codir"].includes(String(profile?.leave_grade || "").toLowerCase())) return true;
  const role = String(profile?.role || "").toLowerCase();
  return role === "manager" || role === "admin" || role === "admin_auto" || role === "creator";
}

function minAdvanceMonths(profile = appData.profile) {
  return isCadreForAdvance(profile) ? 3 : 6;
}

function addMonthsToIso(iso, months) {
  const [year, month, day] = String(iso || "").slice(0, 10).split("-").map(Number);
  if (!year || !month || !day) return null;
  return new Date(year, month - 1 + months, day);
}

function hasAdvanceSeniority(profile = appData.profile, at = new Date()) {
  const hired = getHiredAt(profile);
  if (!hired) return false;
  const eligible = addMonthsToIso(hired, minAdvanceMonths(profile));
  return Boolean(eligible) && at.getTime() >= eligible.getTime();
}

function latestEdsNetSalary(userId = session?.user?.id) {
  const cycles = edsPayrollState();
  let bestStart = "";
  let best = null;
  Object.entries(cycles).forEach(([cycle, users]) => {
    const start = String(cycle).split("_")[0] || "";
    const net = Number(String(users?.[userId]?.salaireNet ?? "").replace(",", "."));
    if (!Number.isFinite(net) || net <= 0) return;
    if (start >= bestStart) {
      bestStart = start;
      best = net;
    }
  });
  return best;
}

function computeSalaryAdvanceQuota(userId = session?.user?.id) {
  const profile = profileById(userId) || appData.profile || {};
  const civil = toCompanyCivil(new Date());
  const year = civil.year;
  const used = getSalaryAdvanceRequests().filter((row) => {
    if ((row.userId || session?.user?.id) !== userId) return false;
    const status = String(row.status || "").toLowerCase();
    if (status.includes("refus") || status.includes("rejet")) return false;
    const stamp = new Date(row.created || row.created_at || Date.now());
    return stamp.getFullYear() === year;
  }).length;
  const windowOpen = civil.day < ADVANCE_CUTOFF_DAY;
  const eligible = hasAdvanceSeniority(profile);
  const cadre = isCadreForAdvance(profile);
  const minMonths = minAdvanceMonths(profile);
  let reason = null;
  if (!windowOpen) reason = `Les demandes d'avance sont bloquées à partir du ${ADVANCE_CUTOFF_DAY} du mois.`;
  else if (!eligible) reason = `L'avance est possible après ${minMonths} mois d'ancienneté (${cadre ? "cadre" : "collaborateur"}).`;
  else if (used >= ADVANCE_YEAR_LIMIT) reason = `Quatre avances maximum par an (${used}/${ADVANCE_YEAR_LIMIT}).`;
  return {
    ok: !reason,
    reason,
    windowOpen,
    cutoffDay: ADVANCE_CUTOFF_DAY,
    companyDay: civil.day,
    year,
    eligible,
    cadre,
    minMonths,
    yearUsed: used,
    yearLimit: ADVANCE_YEAR_LIMIT,
    yearRemaining: Math.max(0, ADVANCE_YEAR_LIMIT - used)
  };
}

function getSalaryAdvanceQuota() {
  return appData.salaryAdvanceQuota && typeof appData.salaryAdvanceQuota === "object"
    ? appData.salaryAdvanceQuota
    : computeSalaryAdvanceQuota();
}

function countsTowardAttestationQuota(status) {
  const value = String(status || "").toLowerCase();
  if (value.includes("refus") || value.includes("rejet")) return false;
  return true;
}

function addMonthsToDateKey(dateKey, months) {
  const [year, month, day] = String(dateKey || "").slice(0, 10).split("-").map(Number);
  if (!year || !month || !day) return null;
  return new Date(Date.UTC(year, month - 1 + months, day)).toISOString().slice(0, 10);
}

function formatDateKeyFr(dateKey) {
  const [year, month, day] = String(dateKey || "").split("-");
  if (!year || !month || !day) return "";
  return `${day}/${month}/${year}`;
}

function computeAttestationQuota(userId = session?.user?.id) {
  const todayKey = companyDateKey(new Date());
  const lastByType = {};
  getAttestationRequests().forEach((row) => {
    if ((row.userId || session?.user?.id) !== userId) return;
    if (row.kind && row.kind !== "attestation") return;
    const type = String(row.type || "").trim();
    if (!attestationTypes.includes(type)) return;
    if (!countsTowardAttestationQuota(row.status)) return;
    const dateKey = companyDateKey(row.created || row.created_at || Date.now());
    if (!lastByType[type] || dateKey > lastByType[type]) lastByType[type] = dateKey;
  });
  const byType = {};
  const blockedTypes = [];
  const availableTypes = [];
  const blockedNext = {};
  attestationTypes.forEach((type) => {
    const lastDate = lastByType[type] || null;
    const next = lastDate ? addMonthsToDateKey(lastDate, ATTESTATION_COOLDOWN_MONTHS) : null;
    const blocked = Boolean(next && todayKey < next);
    const nextLabel = next ? formatDateKeyFr(next) : "";
    byType[type] = {
      used: blocked ? 1 : 0,
      limit: ATTESTATION_TYPE_LIMIT,
      remaining: blocked ? 0 : 1,
      lastDate,
      lastDateLabel: lastDate ? formatDateKeyFr(lastDate) : "",
      nextAvailable: next,
      nextAvailableLabel: nextLabel
    };
    if (blocked) {
      blockedTypes.push(type);
      blockedNext[type] = nextLabel;
    } else {
      availableTypes.push(type);
    }
  });
  return {
    cooldownMonths: ATTESTATION_COOLDOWN_MONTHS,
    byType,
    blockedTypes,
    blockedNext,
    availableTypes,
    allBlocked: availableTypes.length === 0
  };
}

function getAttestationQuota() {
  return computeAttestationQuota();
}

function advanceStatusLabel(status) {
  const value = String(status || "");
  if (/^A valider/i.test(value) || /prise en charge/i.test(value)) return "Prise en charge";
  if (/^Approuve/i.test(value) || /^Valid/i.test(value)) return "Validé";
  if (/^Refuse/i.test(value)) return "Refusé";
  return value;
}

function hrStatusBadge(request) {
  if (request?.kind === "advance" || request?.kind === "attestation" || request?.kind === "other") {
    return badge(advanceStatusLabel(request.status));
  }
  return badge(request?.status);
}

function hrShowsProgress(request) {
  return request?.kind === "advance" || request?.kind === "attestation" || request?.kind === "other";
}

function hrAdvanceProgress(request) {
  const label = advanceStatusLabel(request.status);
  const refused = label === "Refusé";
  const done = label === "Validé";
  return `<ol class="hr-progress" aria-label="Avancement">
    <li class="is-done">Prise en charge</li>
    <li class="${done ? "is-done" : refused ? "is-rejected" : "is-current"}">${done ? "Validé" : refused ? "Refusé" : "En cours"}</li>
  </ol>`;
}

function getHrRequests() {
  return [...getSalaryAdvanceRequests(), ...getAttestationRequests()]
    .sort((a, b) => new Date(b.created || 0) - new Date(a.created || 0));
}

function getOwnHrRequests() {
  const me = session?.user?.id;
  return getHrRequests().filter((request) => !request.userId || request.userId === me);
}

function canApproveHrRequests() {
  return isHr() || isDirecteurLike(appData.profile);
}

function canValidateHrRequest(request) {
  if (!canApproveHrRequests()) return false;
  const userId = request?.userId;
  return Boolean(userId && userId !== session?.user?.id);
}

function getTeamHrRequests() {
  const me = session?.user?.id;
  const reportIds = new Set(getDescendantProfiles().map((profile) => profile.id));
  return getHrRequests().filter((request) => {
    const userId = request?.userId;
    if (!userId || userId === me) return false;
    if (hasOrgWideAccess()) return true;
    return reportIds.has(userId);
  });
}

function canFollowTeamHrRequests() {
  return hasDirectReports() && !canApproveHrRequests();
}

function pendingHrForValidator() {
  return getHrRequests().filter((request) => isHrRequestPending(request.status) && canValidateHrRequest(request));
}

function countPendingLeave() {
  return getLeaveRequests().filter((item) => isLeaveCalendarAbsence(item) && String(item.status || "").toLowerCase().includes("valider")).length;
}

function countPendingHrRequests() {
  return pendingHrForValidator().length;
}

function noticeIsRecent(value) {
  const time = new Date(value || 0).getTime();
  return Number.isFinite(time) && time > 0 && Date.now() - time < 14 * 24 * 60 * 60 * 1000;
}

function noticeState() {
  const state = loadStore("profileNoticeState", null);
  const read = state?.read && typeof state.read === "object" ? state.read : {};
  const dismissed = state?.dismissed && typeof state.dismissed === "object" ? state.dismissed : {};
  return { read, dismissed };
}

function saveNoticeState(state) {
  saveStore("profileNoticeState", { read: state.read, dismissed: state.dismissed });
}

function noticeAgo(value) {
  const time = new Date(value || 0).getTime();
  if (!Number.isFinite(time) || time <= 0) return "";
  const minutes = Math.max(0, Math.round((Date.now() - time) / 60000));
  if (minutes < 1) return "À l'instant";
  if (minutes < 60) return `Il y a ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `Il y a ${hours} h`;
  const days = Math.round(hours / 24);
  return days <= 1 ? "Il y a 1 jour" : `Il y a ${days} jours`;
}

function noticeIcon(tone) {
  const paths = {
    validation: '<path d="M20 6L9 17l-5-5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>',
    modification: '<path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>',
    autre: '<path d="M6 9a6 6 0 0 1 12 0c0 7 3 7 3 9H3c0-2 3-2 3-9" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M10 21a2 2 0 0 0 4 0" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>'
  };
  return `<svg class="profile-notice-glyph" viewBox="0 0 24 24" aria-hidden="true">${paths[tone] || paths.autre}</svg>`;
}

const DEMO_HR_ALERTS_KEY = "humana_demo_hr_alerts";

function loadDemoHrAlerts() {
  try {
    const rows = JSON.parse(localStorage.getItem(DEMO_HR_ALERTS_KEY) || "[]");
    return Array.isArray(rows) ? rows : [];
  } catch (_) {
    return [];
  }
}

function demoHrAlertsFor(userId) {
  return loadDemoHrAlerts().filter((row) => row.recipient_id === userId);
}

function pushDemoHrAlert({ recipientId, title, body, kind, page, dedupe }) {
  if (usesDatabase() || !recipientId || !title) return;
  if (session?.user?.id && String(recipientId) === String(session.user.id)) return;
  const row = {
    id: `demo-alert-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
    recipient_id: recipientId,
    title,
    body: body || "",
    kind: kind || "autre",
    payload: { page: page || "home", dedupe: dedupe || "" },
    subject_user_id: recipientId,
    created_at: new Date().toISOString(),
    read_at: null
  };
  try {
    localStorage.setItem(DEMO_HR_ALERTS_KEY, JSON.stringify([row, ...loadDemoHrAlerts()].slice(0, 200)));
  } catch (_) { /* ignore quota */ }
  if (session?.user?.id === recipientId) appData.hrAlerts = demoHrAlertsFor(recipientId);
}

function alertPayload(alert) {
  const raw = alert?.payload;
  if (raw && typeof raw === "object") return raw;
  if (typeof raw === "string") {
    try { return JSON.parse(raw); } catch (_) { return {}; }
  }
  return {};
}

function profileNotices() {
  const me = session?.user?.id;
  if (!me) return [];
  const dismissed = noticeState().dismissed;
  const items = [];
  const alertKeys = new Set((appData.hrAlerts || []).map((alert) => String(alertPayload(alert).dedupe || "")).filter(Boolean));
  const hasAlert = (prefix) => [...alertKeys].some((key) => key.startsWith(prefix));
  const push = (item) => {
    if (!dismissed[item.id]) items.push(item);
  };
  pendingLeaveForValidator().forEach((request) => {
    const who = request.name || profileById(request.userId)?.full_name || "Un collaborateur";
    const type = request.type || "Congé";
    push({
      id: `leave-todo-${request.id}`,
      tone: "validation",
      text: `${who} a une demande de congé à valider. ${type}`,
      at: request.created,
      page: "leave"
    });
  });
  pendingHrForValidator().forEach((request) => {
    const who = profileById(request.userId)?.full_name || "Un collaborateur";
    const label = request.kind === "advance" ? "Avance sur salaire" : (request.type || "Demande RH");
    push({
      id: `hr-todo-${request.id}`,
      tone: "validation",
      text: `${who} a une demande à valider. ${label}`,
      at: request.created,
      page: "attestations"
    });
  });
  getLeaveRequests().forEach((request) => {
    if (request.userId !== me || !noticeIsRecent(request.created)) return;
    const status = String(request.status || "");
    const type = request.type || "Congé";
    if (status.toLowerCase().includes("valider")) {
      const stepped = Number(request.workflowStep || request.workflow_step || 1) > 1;
      if (stepped && hasAlert(`leave-${request.id}-`)) return;
      const wait = status.replace(/^A valider\s*[—-]\s*/i, "").trim();
      push({
        id: `leave-wait-${request.id}-${request.workflowStep || 1}`,
        tone: "validation",
        text: stepped
          ? `Votre demande de congé a avancé. ${type}.${wait && wait.toLowerCase() !== "a valider" ? ` En attente : ${wait}.` : ""}`
          : `Votre demande de congé est en attente. ${type}`,
        at: request.created,
        page: "leave"
      });
      return;
    }
    if (!/approuv|valid|refus/i.test(status)) return;
    if (hasAlert(`leave-${request.id}-`)) return;
    const refused = /refus/i.test(status);
    push({
      id: `leave-done-${request.id}`,
      tone: "validation",
      text: refused ? `Votre demande de congé a été refusée. ${type}` : `Votre demande de congé a été acceptée. ${type}`,
      at: request.created,
      page: "leave"
    });
  });
  getOwnHrRequests().forEach((request) => {
    if (!noticeIsRecent(request.created)) return;
    const label = advanceStatusLabel(request.status);
    if (label !== "Refusé" && label !== "Validé" && label !== "Prise en charge") return;
    if (hasAlert(`hr-${request.id}-`)) return;
    const type = request.type || "Demande RH";
    const text = label === "Refusé"
      ? `Votre demande a été refusée. ${type}`
      : label === "Validé" && request.kind === "advance" && advanceWasRectified(request)
        ? `Votre avance a été validée à ${formatMad(request.amount)} au lieu de ${formatMad(advanceRequestedAmount(request))}.`
        : label === "Validé"
        ? `Votre demande a été acceptée. ${type}`
        : `Votre demande a été prise en charge. ${type}`;
    push({
      id: `hr-mine-${request.id}`,
      tone: label === "Prise en charge" ? "autre" : "validation",
      text,
      at: request.created,
      page: "attestations"
    });
  });
  const corrections = usesDatabase() ? (appData.punchCorrections || []) : loadStore("punchCorrections", []);
  corrections.forEach((item) => {
    const userId = item.userId || item.user_id;
    const at = item.created || item.created_at;
    if (userId !== me || !noticeIsRecent(at)) return;
    const status = String(item.status || "");
    if (hasAlert(`corr-${item.id}-`)) return;
    if (/refus/i.test(status)) {
      push({
        id: `corr-refuse-${item.id}`,
        tone: "modification",
        text: `Votre correction d'horaires a été refusée. ${item.reason || ""}`.trim(),
        at: item.reviewed_at || item.reviewedAt || at,
        page: "pointeuse"
      });
      return;
    }
    if (!/approuv|valid|rectif/i.test(status)) return;
    push({
      id: `corr-${item.id}`,
      tone: "modification",
      text: `Vos horaires de travail ont été modifiés. ${item.reason || "Correction validée"}`,
      at: item.reviewed_at || item.reviewedAt || at,
      page: "pointeuse"
    });
  });
  getDelayReviews().forEach((item) => {
    const userId = delayReviewUserId(item);
    const day = delayReviewDate(item);
    const at = item.reviewedAt || item.reviewed_at;
    if (userId !== me || !noticeIsRecent(at)) return;
    if (hasAlert(`delay-${userId}-${day}-`)) return;
    const rectified = /rectif/i.test(String(item.status || ""));
    push({
      id: `delay-${userId}-${day}-${item.status || ""}`,
      tone: "modification",
      text: `Votre retard du ${formatDate(day)} a été ${rectified ? "rectifié" : "validé"}.`,
      at,
      page: "pointeuse"
    });
  });
  (appData.hrAlerts || []).filter((alert) => !alert.read_at).forEach((alert) => {
    const title = alert.title || "Alerte";
    const body = alert.message || alert.body || "";
    const payload = alertPayload(alert);
    const tone = alert.kind === "modification" ? "modification" : (alert.kind === "validation" ? "validation" : "autre");
    push({
      id: `alert-${alert.id}`,
      tone,
      text: body ? `${title}. ${body}` : title,
      at: alert.created_at,
      page: payload.page || "home"
    });
  });
  return items.slice(0, 20);
}

function profileNoticeMarkup(initials) {
  const notices = profileNotices();
  if (!notices.length) {
    return `<span class="avatar avatar-sidebar-user" aria-hidden="true">${initials}</span>`;
  }
  const open = Boolean(appData.profileNoticesOpen);
  const read = noticeState().read;
  const unread = notices.filter((item) => !read[item.id]).length;
  const badge = unread ? `<span class="profile-notice-badge">${unread > 9 ? "9+" : unread}</span>` : "";
  const label = unread
    ? `${unread} notification${unread > 1 ? "s" : ""}`
    : "Notifications";
  const rows = notices.map((item) => `<li class="profile-notice${read[item.id] ? "" : " is-unread"}">
      <span class="profile-notice-icon">${noticeIcon(item.tone)}</span>
      <button type="button" class="profile-notice-open" data-profile-notice="${escapeHtml(item.page)}">
        <span class="profile-notice-text">${escapeHtml(item.text)}</span>
        <small>${escapeHtml(noticeAgo(item.at))}</small>
      </button>
      <button type="button" class="profile-notice-trash" data-notice-dismiss="${escapeHtml(item.id)}" aria-label="Supprimer la notification">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V5h6v2M8 7l1 12h6l1-12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </button>
      <span class="profile-notice-dot" aria-hidden="true"></span>
    </li>`).join("");
  const list = open ? `<div class="profile-notices" role="dialog" aria-label="Mes notifications">
    <div class="profile-notices-head">
      <strong>Mes notifications</strong>
      <button type="button" class="profile-notices-read" data-notices-read>Tout marquer comme lu</button>
      <button type="button" class="profile-notices-iconbtn" data-notices-refresh aria-label="Actualiser">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.2-5.5M20 4v6h-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </button>
      <button type="button" class="profile-notices-iconbtn" data-notices-close aria-label="Fermer">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
      </button>
    </div>
    <ul class="profile-notices-list">${rows}</ul>
  </div>` : "";
  return `<div class="profile-notice-wrap">
    <button type="button" class="avatar avatar-sidebar-user profile-notice-btn" id="profile-notices" aria-expanded="${open ? "true" : "false"}" aria-label="${label}">${initials}${badge}</button>
    ${list}
  </div>`;
}

function navBadge(page) {
  if (page === "home" && canViewHrAlerts() && countUnreadHrAlerts()) {
    return `<span class="nav-badge">${countUnreadHrAlerts()}</span>`;
  }
  if (page === "leave" && countPendingLeave()) return `<span class="nav-badge">${countPendingLeave()}</span>`;
  if (page === "attestations" && countPendingHrRequests()) return `<span class="nav-badge">${countPendingHrRequests()}</span>`;
  if (page === "team-punches") {
    const pendingDelays = countPendingDelays();
    if (pendingDelays) return `<span class="nav-badge">${pendingDelays}</span>`;
  }
  if (page === "planning") {
    const pendingAbsences = countPendingUnjustifiedAbsences();
    if (pendingAbsences) return `<span class="nav-badge">${pendingAbsences}</span>`;
  }
  return "";
}

function parseClientEnvironment() {
  const uaData = navigator.userAgentData;
  const ua = navigator.userAgent || "";
  const method = /Mobi|Android|iPhone|iPad/i.test(ua) || uaData?.mobile
    ? "Web mobile"
    : "Web";
  return { method };
}

async function collectJournalMeta() {
  return { ...parseClientEnvironment(), ip: "" };
}

function applyJournalMetaToPayload(payload, meta, punchType) {
  if (!meta || !journalMetaColumnsEnabled) return payload;
  if (punchType === "in") {
    payload.connection_method = meta.method;
    payload.operating_system = null;
    payload.browser_application = null;
    payload.network_type = null;
  }
  if (punchType === "out") {
    payload.disconnect_reason = payload.disconnect_reason || "Sortie manuelle";
  }
  return payload;
}

function applyJournalMetaToDemoPunch(punch, meta, punchType) {
  if (!meta) return punch;
  if (punchType === "in") {
    punch.connection_method = meta.method;
    punch.operating_system = null;
    punch.browser_application = null;
    punch.ip_address = "";
    punch.network_type = null;
    punch.method = meta.method;
    punch.os = null;
    punch.browser = null;
    punch.ip = "";
    punch.network = null;
  }
  if (punchType === "out") punch.disconnect_reason = "Sortie manuelle";
  return punch;
}

function formatDuration(ms) {
  const totalMinutes = Math.max(0, Math.round(ms / 60000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours}h${String(minutes).padStart(2, "0")}`;
}

function formatElapsedHms(ms) {
  const total = Math.max(0, Math.floor(Number(ms) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

let elapsedClockTimer = null;
const STATUS_CLOCK_KEY = "humana_status_clock";

function statusClockDayKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function isStatusClockFromToday(data) {
  if (!data || typeof data !== "object") return false;
  const today = statusClockDayKey();
  if (data.day && data.day !== today) return false;
  if (data.start) {
    const started = new Date(Number(data.start));
    if (!Number.isNaN(started.getTime()) && statusClockDayKey(started) !== today) return false;
  }
  return true;
}

function readStatusClock() {
  try {
    const data = JSON.parse(sessionStorage.getItem(STATUS_CLOCK_KEY) || "null");
    if (!data) return null;
    if (!isStatusClockFromToday(data)) {
      sessionStorage.removeItem(STATUS_CLOCK_KEY);
      return null;
    }
    return data;
  } catch (_) {
    return null;
  }
}

function writeStatusClock(data) {
  try {
    sessionStorage.setItem(STATUS_CLOCK_KEY, JSON.stringify({
      ...data,
      day: statusClockDayKey()
    }));
  } catch (_) {
    /* ignore */
  }
}

function pauseStatusClock() {
  const data = readStatusClock();
  if (!data) return;
  const totals = { ...(data.totals || {}) };
  if (data.running && data.start && data.status) {
    totals[data.status] = (Number(totals[data.status]) || 0) + Math.max(0, Date.now() - Number(data.start));
  }
  writeStatusClock({ totals, status: data.status || getCurrentWorkStatus(), start: null, running: false });
}

function switchStatusClock(newStatus, startedAt = Date.now()) {
  const status = String(newStatus || getCurrentWorkStatus() || "production");
  const data = readStatusClock() || { totals: {} };
  const totals = { ...(data.totals || {}) };
  if (data.running && data.start && data.status) {
    totals[data.status] = (Number(totals[data.status]) || 0) + Math.max(0, Date.now() - Number(data.start));
  }
  const start = Number(startedAt);
  writeStatusClock({
    totals,
    status,
    start: Number.isFinite(start) ? start : Date.now(),
    running: true
  });
}

function lastOpenWorkSegmentStartMs() {
  const sorted = [...getTodayPunches()].sort((a, b) => new Date(a.time) - new Date(b.time));
  let start = null;
  sorted.forEach((punch) => {
    const time = new Date(punch.time).getTime();
    if (!Number.isFinite(time)) return;
    if (punch.type === "in" || punch.type === "break_end" || punch.type === "status_change") start = time;
    if (punch.type === "break_start" || punch.type === "out") start = null;
  });
  return start;
}

function activeWorkStatusFromPunches() {
  const sorted = [...getTodayPunches()].sort((a, b) => new Date(a.time) - new Date(b.time));
  let status = "production";
  sorted.forEach((punch) => {
    if (punch.type === "in" || punch.type === "status_change" || punch.type === "break_end") {
      status = resolvePunchWorkStatus(punch, status);
    }
  });
  return status;
}

function ensureStatusClockFromShift() {
  const { isWorking, onBreak, isOut } = getClockState();
  if (isOut) {
    const data = readStatusClock();
    if (data?.running) pauseStatusClock();
    setCurrentWorkStatus("production");
    return;
  }
  if (onBreak) {
    const data = readStatusClock();
    if (data?.running) pauseStatusClock();
    return;
  }
  if (!isWorking) return;
  const status = activeWorkStatusFromPunches();
  setCurrentWorkStatus(status);
  const data = readStatusClock();
  if (data?.running && String(data.status) === status) return;
  switchStatusClock(status, lastOpenWorkSegmentStartMs() || Date.now());
}

function getTodayElapsedMs() {
  const punches = getTodayPunches();
  if (punches.length) {
    const durations = computeDayStatusDurations(punches, companyDateKey());
    if (getClockState().onBreak) return Number(durations?.lunch) || 0;
    const status = String(getCurrentWorkStatus() || "production");
    return Number(durations?.[status]) || 0;
  }
  const status = String(getCurrentWorkStatus() || "production");
  const data = readStatusClock();
  if (!data) return 0;
  let ms = Number(data.totals?.[status]) || 0;
  if (data.running && data.start && String(data.status) === status) {
    ms += Math.max(0, Date.now() - Number(data.start));
  }
  return ms;
}

function updateElapsedClocks() {
  const label = formatElapsedHms(getTodayElapsedMs());
  document.querySelectorAll("[data-elapsed-clock]").forEach((el) => {
    el.textContent = label;
  });

  const summary = getTodayShiftSummary();
  const now = new Date();
  document.querySelectorAll("[data-break-live]").forEach((el) => {
    el.textContent = formatBreakSummary(summary, now);
  });
  document.querySelectorAll("[data-break-duration-live]").forEach((el) => {
    el.textContent = formatElapsedHms(Number(summary.breakDurationMs) || 0);
  });
  const overdue = lunchBreakIsOverdue();
  const lunchLabel = formatElapsedHms(currentLunchBreakMs());
  document.querySelectorAll("[data-lunch-resume-timer]").forEach((el) => {
    el.textContent = lunchLabel;
  });
  document.querySelectorAll(".lunch-resume-card").forEach((card) => {
    card.classList.toggle("is-overdue", overdue);
  });
  if (lunchPipWindow && !lunchPipWindow.closed) {
    lunchPipWindow.document.querySelectorAll("[data-lunch-resume-timer]").forEach((el) => {
      el.textContent = lunchLabel;
    });
    lunchPipWindow.document.querySelectorAll(".lunch-resume-card").forEach((card) => {
      card.classList.toggle("is-overdue", overdue);
    });
  }
}

function bindElapsedClock() {
  ensureStatusClockFromShift();
  updateElapsedClocks();
  if (window.__humanaElapsedClock) return;
  window.__humanaElapsedClock = setInterval(updateElapsedClocks, 200);
  elapsedClockTimer = window.__humanaElapsedClock;
}

function punchTypeLabel(type) {
  switch (type) {
    case "in": return "Début de service";
    case "out": return "Fin de service";
    case "break_start": return "Début de pause";
    case "break_end": return "Fin de pause";
    case "status_change": return "Chgmt activité";
    default: return type || "Autre";
  }
}

function formatPunchKind(kind) {
  const option = PUNCH_KIND_OPTIONS.find((item) => item.value === kind);
  if (option) return option.label;
  return punchTypeLabel(kind);
}

function formatDayPunchLog(row) {
  const punches = [...(row.punches || [])].sort((a, b) => new Date(a.time) - new Date(b.time));
  const pick = (type) => punches.find((punch) => punch.type === type);
  const lastOut = [...punches].reverse().find((punch) => punch.type === "out");
  const lines = [
    ["Début", pick("in")],
    ["Pause in", pick("break_start")],
    ["Pause out", pick("break_end")],
    ["Sortie", lastOut]
  ];
  return `<div class="punch-log">${lines.map(([label, punch]) => (
    `<span><b>${label}</b> ${punch ? formatTime(punch.time) : (label === "Sortie" && row.hasStarted && !row.isDayClosed ? "en cours" : "—")}</span>`
  )).join("")}</div>`;
}

function formatDayPunchLogText(row) {
  const punches = [...(row.punches || [])].sort((a, b) => new Date(a.time) - new Date(b.time));
  const pick = (type) => punches.find((punch) => punch.type === type);
  const lastOut = [...punches].reverse().find((punch) => punch.type === "out");
  return [
    `Début ${pick("in") ? formatTime(pick("in").time) : "—"}`,
    `Pause in ${pick("break_start") ? formatTime(pick("break_start").time) : "—"}`,
    `Pause out ${pick("break_end") ? formatTime(pick("break_end").time) : "—"}`,
    `Sortie ${lastOut ? formatTime(lastOut.time) : (row.hasStarted && !row.isDayClosed ? "en cours" : "—")}`
  ].join(" | ");
}

function getDayPunchCorrections(userId, dayKey) {
  return getPunchCorrections().filter((item) => gtaItemUserId(item) === userId && gtaItemDate(item) === dayKey);
}

function wrapPlanningCell(value) {
  const text = String(value || "—").trim() || "—";
  if (text === "—") return "—";
  return `<span class="planning-cell-wrap">${text.split(/\s*\|\s*/).map((part) => escapeHtml(part)).join("<br>")}</span>`;
}

function formatDayCorrectionSummary(userId, dayKey) {
  const items = getDayPunchCorrections(userId, dayKey);
  if (!items.length) {
    return { rectified: "Non", who: "—", motif: "—" };
  }
  const approved = items.filter((item) => String(item.status || "").toLowerCase().includes("approuv"));
  const pending = items.filter((item) => String(item.status || "").toLowerCase().includes("valider"));
  const source = approved.length ? approved : items;
  const who = source.map((item) => {
    const reviewerId = item.reviewed_by || item.reviewedBy;
    if (reviewerId && reviewerId === session?.user?.id) return getUserName();
    if (reviewerId) return profileById(reviewerId)?.full_name || item.reviewedByName || "Valideur";
    if (item.reviewedByName) return item.reviewedByName;
    if (approved.length) return getUserName();
    return `Demande : ${profileById(gtaItemUserId(item))?.full_name || "collaborateur"}`;
  }).filter((value, index, list) => value && list.indexOf(value) === index).join(", ");
  const hours = source.map((item) => {
    const kind = formatPunchKind(item.punch_kind || item.punchKind || item.kind || "");
    const time = String(item.time || item.requested_time || "").slice(0, 5);
    return [kind, time].filter(Boolean).join(" ");
  }).filter(Boolean).join(" | ");
  const motif = source.map((item) => String(item.reason || "").trim()).filter(Boolean)
    .filter((value, index, list) => list.indexOf(value) === index)
    .join(" | ");
  const state = approved.length ? "Oui" : (pending.length ? "En attente" : "Non");
  return {
    rectified: hours ? `${state} · ${hours}` : state,
    who: who || "—",
    motif: motif || "—"
  };
}

function getPreferredWorkLocation() {
  const stored = loadStore(WORK_LOCATION_STORE_KEY, "onsite");
  return stored === "remote" ? "remote" : "onsite";
}

function savePreferredWorkLocation(location) {
  saveStore(WORK_LOCATION_STORE_KEY, location === "remote" ? "remote" : "onsite");
}

function getWorkLocationFromPunch(punch) {
  return punch?.workLocation || punch?.work_location || null;
}

function workLocationLabel(location) {
  if (!location) return "—";
  return WORK_LOCATIONS[location] || "—";
}

function getDayWorkLocation(punches) {
  const sorted = [...punches].sort((a, b) => new Date(a.time) - new Date(b.time));
  for (const punch of sorted) {
    if (punch.type !== "in") continue;
    const location = getWorkLocationFromPunch(punch);
    if (location) return location;
  }
  const firstIn = sorted.find((punch) => punch.type === "in");
  return getWorkLocationFromPunch(firstIn);
}

function getActiveSessionWorkLocation(punches = getPunches()) {
  const sorted = [...punches].sort((a, b) => new Date(a.time) - new Date(b.time));
  let sessionIn = null;
  sorted.forEach((punch) => {
    if (punch.type === "in") sessionIn = punch;
    if (punch.type === "out") sessionIn = null;
  });
  if (sessionIn) return getWorkLocationFromPunch(sessionIn);
  return getDayWorkLocation(getTodayPunches(punches)) || getPreferredWorkLocation();
}

function renderWorkLocationBadge(location) {
  if (!location) return "";
  return `<span class="work-location-badge work-location-badge--${location}">${workLocationLabel(location)}</span>`;
}

function renderWorkLocationSelector(punches = getPunches()) {
  if (!SHOW_WORK_LOCATION_UI) return "";
  const { isOut } = getClockState();
  const currentLocation = getActiveSessionWorkLocation(punches);
  const selected = isOut ? getPreferredWorkLocation() : currentLocation;

  if (!isOut) {
    return `
      <div class="work-location-panel work-location-panel--readonly" aria-label="Lieu de travail">
        <span class="work-location-label">Lieu de travail</span>
        ${renderWorkLocationBadge(currentLocation || "onsite")}
      </div>`;
  }

  return `
    <div class="work-location-panel" role="group" aria-label="Choisir le lieu de travail">
      <span class="work-location-label">Lieu de travail</span>
      <div class="work-location-toggle">
        <button type="button" class="work-location-option${selected === "onsite" ? " is-active" : ""}" data-work-location="onsite">Sur site</button>
        <button type="button" class="work-location-option${selected === "remote" ? " is-active" : ""}" data-work-location="remote">Télétravail</button>
      </div>
    </div>`;
}

function buildClockPunchPayload(punchType) {
  const payload = {
    user_id: session.user.id,
    punch_type: punchType,
    punched_at: new Date().toISOString()
  };
  if (punchType === "in") {
    payload.work_location = getPreferredWorkLocation();
    payload.work_status = "production";
  } else {
    payload.work_status = getCurrentWorkStatus();
  }
  return payload;
}

function buildDemoClockPunch(punchType) {
  const punch = { type: punchType, time: new Date().toISOString() };
  if (punchType === "in") {
    punch.workLocation = getPreferredWorkLocation();
    punch.workStatus = "production";
  } else {
    punch.workStatus = getCurrentWorkStatus();
  }
  return punch;
}

const PUNCH_FUTURE_SLACK_MS = 2000;

function punchTimeMs(punch) {
  const time = new Date(punch?.time || punch?.punched_at || "").getTime();
  return Number.isFinite(time) ? time : NaN;
}

function isFuturePunch(punch, now = Date.now()) {
  const time = punchTimeMs(punch);
  return Number.isFinite(time) && time > now + PUNCH_FUTURE_SLACK_MS;
}

function punchesObservedUntil(punches, now = Date.now()) {
  return (punches || []).filter((punch) => !isFuturePunch(punch, now));
}

function computeWorkedHours(punches, profile = appData.profile) {
  const now = Date.now();
  const sessions = [];
  groupPunchesByWorkDay(punches).forEach((dayPunches, dayKey) => {
    const sorted = canonicalDayPunches(dayPunches);
    let workStart = null;
    const pushSession = (rawEnd, punch) => {
      if (workStart === null) return;
      let end = Math.min(rawEnd, now);
      if (sessionNeedsVacationCap(workStart, punch, now)) {
        end = forgottenSessionEndMs(workStart, end, profile);
      }
      if (end > workStart) sessions.push({ start: workStart, end });
      workStart = null;
    };
    sorted.forEach((punch) => {
      const time = punchCalcTimeMs(punch, dayKey);
      if (!Number.isFinite(time) || time > now + PUNCH_FUTURE_SLACK_MS) return;
      const kind = punchKindOf(punch);
      if (kind === "in" || kind === "break_end") {
        workStart = time;
        return;
      }
      if (kind === "break_start" && workStart !== null) {
        pushSession(time, null);
        return;
      }
      if (kind === "out" && workStart !== null) {
        pushSession(time, punch);
      }
    });
    if (workStart !== null && now > workStart) {
      pushSession(now, null);
    }
  });

  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const weekStart = new Date(todayStart);
  const day = weekStart.getDay() || 7;
  weekStart.setDate(weekStart.getDate() - (day - 1));
  const monthStart = new Date(todayStart.getFullYear(), todayStart.getMonth(), 1);

  const sumFrom = (fromTime) => sessions
    .filter((session) => session.start >= fromTime.getTime())
    .reduce((total, session) => total + (session.end - session.start), 0);

  const totals = {
    today: sumFrom(todayStart),
    week: sumFrom(weekStart),
    month: sumFrom(monthStart)
  };
  if (!isAdminVacationProfile(profile)) return totals;
  const punchedDays = new Set((punches || []).map((punch) => companyDateKey(punch.time || punch.punched_at)).filter(Boolean));
  const addCredit = (fromDate) => {
    let extra = 0;
    eachDateKey(toDateKey(fromDate), companyDateKey(), (dayKey) => {
      if (punchedDays.has(dayKey)) return;
      if (!shouldCreditAdminVacationDay(profile, dayKey, null)) return;
      extra += (Number(getActiveShift(profile, dayKey).plannedHours) || 8) * 3600000;
    });
    return extra;
  };
  totals.today += addCredit(todayStart);
  totals.week += addCredit(weekStart);
  totals.month += addCredit(monthStart);
  return totals;
}

function computeBreakDuration(punches, fromTime = null, profile = appData.profile) {
  const now = Date.now();
  const fromMs = fromTime ? new Date(fromTime).getTime() : 0;
  let total = 0;
  groupPunchesByWorkDay(punches).forEach((dayPunches, dayKey) => {
    const sorted = canonicalDayPunches(dayPunches);
    let breakStart = null;
    sorted.forEach((punch, index) => {
      const time = punchCalcTimeMs(punch, dayKey);
      if (!Number.isFinite(time) || time < fromMs || time > now + PUNCH_FUTURE_SLACK_MS) return;
      const kind = punchKindOf(punch);
      if (kind === "break_start") {
        breakStart = time;
        return;
      }
      if ((kind === "break_end" || kind === "out") && breakStart !== null) {
        let end = Math.min(time, now);
        const nextOut = kind === "out" ? punch : sorted.slice(index + 1).find((row) => punchKindOf(row) === "out");
        if (sessionNeedsVacationCap(breakStart, nextOut && isAutoClockOutPunch(nextOut) ? nextOut : (kind === "out" ? punch : null), now)) {
          end = forgottenSessionEndMs(breakStart, end, profile);
        }
        total += Math.max(0, end - breakStart);
        breakStart = null;
      }
    });
    if (breakStart !== null) {
      let end = now;
      if (sessionNeedsVacationCap(breakStart, null, now)) end = forgottenSessionEndMs(breakStart, end, profile);
      total += Math.max(0, end - breakStart);
    }
  });
  return total;
}

let lunchPipWindow = null;
let lunchResumeUiBound = false;
let lunchResumePinArmed = false;
let lunchPipPending = false;

function lunchPipSupported() {
  if (/Electron/i.test(navigator.userAgent || "")) return false;
  return Boolean(window.documentPictureInPicture && typeof window.documentPictureInPicture.requestWindow === "function");
}

function lunchPipIsOpen() {
  return Boolean(lunchPipWindow && !lunchPipWindow.closed);
}

function currentLunchBreakMs() {
  const summary = getTodayShiftSummary();
  const startMs = summary.breakStart ? new Date(summary.breakStart).getTime() : NaN;
  if (!summary.onBreak || Number.isNaN(startMs)) return 0;
  return Math.max(0, Date.now() - startMs);
}

function lunchBreakIsOverdue() {
  const allowedMs = (Number(getActiveShift()?.lunchMin) || 60) * 60000;
  return currentLunchBreakMs() > allowedMs;
}

function lunchResumeHint() {
  return lunchBreakIsOverdue()
    ? "La pause prévue est dépassée. Cliquez sur Reprise après déjeuner."
    : "La pause est en cours. Cliquez sur Reprise après déjeuner au retour.";
}

function lunchResumeCardMarkup({ pip = false } = {}) {
  const overdue = lunchBreakIsOverdue();
  return `
    <div class="lunch-resume-card${overdue ? " is-overdue" : ""}${pip ? " lunch-resume-card--pip" : ""}">
      <div class="lunch-resume-copy">
        <strong>Pause déjeuner</strong>
        <span data-lunch-resume-timer>${formatElapsedHms(currentLunchBreakMs())}</span>
        <small>${lunchResumeHint()}</small>
      </div>
      <div class="lunch-resume-actions">
        <button type="button" class="clock-button break-end" data-lunch-resume>Reprise après déjeuner</button>
      </div>
    </div>`;
}

function closeLunchResumePip() {
  const pip = lunchPipWindow;
  lunchPipWindow = null;
  try { pip?.close(); } catch (_) { /* ignore */ }
}

function syncLunchPipWindow() {
  const pip = lunchPipWindow;
  if (!pip || pip.closed) {
    lunchPipWindow = null;
    return;
  }
  if (!session?.user || (!getClockState().onBreak && !lunchPipPending)) {
    closeLunchResumePip();
    return;
  }
  const host = pip.document.querySelector("#lunch-resume-pip");
  if (!host) return;
  host.innerHTML = lunchResumeCardMarkup({ pip: true });
  pip.document.querySelector("[data-lunch-resume]")?.addEventListener("click", () => {
    resumeLunchFromReminder();
  });
}

function mountLunchPip(pip) {
  lunchPipWindow = pip;
  const theme = document.documentElement.getAttribute("data-theme");
  if (theme) pip.document.documentElement.setAttribute("data-theme", theme);
  pip.document.documentElement.lang = "fr";
  const link = pip.document.createElement("link");
  link.rel = "stylesheet";
  link.href = "/css/style.css";
  pip.document.head.append(link);
  pip.document.title = "Reprise après déjeuner — Daylyx";
  pip.document.body.className = "lunch-pip-body";
  pip.document.body.innerHTML = `<div id="lunch-resume-pip"></div>`;
  const forget = () => {
    if (lunchPipWindow === pip) lunchPipWindow = null;
  };
  pip.addEventListener("pagehide", forget);
  pip.addEventListener("unload", forget);
  syncLunchPipWindow();
}

function openLunchResumePip() {
  if (!session?.user) return Promise.resolve(null);
  if (lunchPipIsOpen()) {
    try { lunchPipWindow.focus(); } catch (_) { /* ignore */ }
    syncLunchPipWindow();
    return Promise.resolve(lunchPipWindow);
  }
  if (!lunchPipSupported()) return Promise.resolve(null);
  try {
    return window.documentPictureInPicture.requestWindow({ width: 276, height: 148 })
      .then((pip) => {
        mountLunchPip(pip);
        syncLunchResumeUi();
        return pip;
      })
      .catch(() => null);
  } catch (_) {
    return Promise.resolve(null);
  }
}

function armLunchResumeAutoPin() {
  if (lunchResumePinArmed) return;
  lunchResumePinArmed = true;
  const pin = () => {
    if (!session?.user || portalMode || !getClockState().onBreak || lunchPipIsOpen()) return;
    openLunchResumePip();
  };
  document.addEventListener("pointerdown", pin, { capture: true });
}

function syncLunchResumeUi() {
  bindLunchResumeUi();
  armLunchResumeAutoPin();
  const onBreak = Boolean(session?.user) && !portalMode && (getClockState().onBreak || lunchPipPending);
  let host = document.getElementById("lunch-resume-float");
  if (!onBreak) {
    host?.remove();
    closeLunchResumePip();
    return;
  }
  if (lunchPipIsOpen()) {
    host?.remove();
    syncLunchPipWindow();
    return;
  }
  if (!host) {
    host = document.createElement("aside");
    host.id = "lunch-resume-float";
    host.className = "lunch-resume-float";
    host.setAttribute("role", "status");
    host.setAttribute("aria-live", "polite");
    document.body.append(host);
  }
  host.innerHTML = lunchResumeCardMarkup();
}

async function recordOwnBreakPunch(resuming) {
  if (!canWriteModule("pointeuse")) {
    throw new Error("Droit d'écriture manquant sur Mon Quotidien Atlas.");
  }
  const punchType = resuming ? "break_end" : "break_start";
  const ws = getCurrentWorkStatus();
  if (usesDatabase()) {
    await insertTimePunch({
      user_id: session.user.id,
      punch_type: punchType,
      punched_at: new Date().toISOString(),
      work_status: ws
    });
  } else {
    const punches = loadStore("punches", []);
    punches.push({ type: punchType, time: new Date().toISOString(), workStatus: ws });
    saveStore("punches", punches);
  }
  if (resuming) switchStatusClock(ws);
  else pauseStatusClock();
}

function resumeLunchFromReminder() {
  if (!getClockState().onBreak) return;
  withAction(async () => {
    await recordOwnBreakPunch(true);
  });
}

function bindLunchResumeUi() {
  if (lunchResumeUiBound) return;
  lunchResumeUiBound = true;
  document.addEventListener("click", (event) => {
    const resume = event.target.closest?.("[data-lunch-resume]");
    if (!resume) return;
    event.preventDefault();
    resumeLunchFromReminder();
  });
}

function emptyStatusDurations() {
  const totals = { lunch: 0 };
  WORK_STATUSES.forEach((status) => {
    totals[status.value] = 0;
  });
  return totals;
}

function resolvePunchWorkStatus(punch, fallback = "production") {
  const value = String(punch?.workStatus || punch?.work_status || "").trim().toLowerCase();
  if (WORK_STATUSES.some((status) => status.value === value)) return value;
  return fallback;
}

function computeDayStatusDurations(punches, dayKey) {
  const totals = emptyStatusDurations();
  const sorted = [...(punches || [])].sort((a, b) => new Date(a.time) - new Date(b.time));
  if (!sorted.length) return totals;

  const isToday = companyDateKey(dayKey) === companyDateKey();
  const lastTime = punchTimeMs(sorted[sorted.length - 1]);
  const cap = isToday ? Date.now() : lastTime;
  let workStart = null;
  let lunchStart = null;
  let currentStatus = "production";

  const closeWork = (at) => {
    if (workStart == null) return;
    const end = Math.max(workStart, Number(at) || workStart);
    totals[currentStatus] = (Number(totals[currentStatus]) || 0) + Math.max(0, end - workStart);
    workStart = null;
  };
  const closeLunch = (at) => {
    if (lunchStart == null) return;
    const end = Math.max(lunchStart, Number(at) || lunchStart);
    totals.lunch += Math.max(0, end - lunchStart);
    lunchStart = null;
  };

  sorted.forEach((punch) => {
    const time = punchTimeMs(punch);
    if (!Number.isFinite(time) || time > cap + PUNCH_FUTURE_SLACK_MS) return;
    if (punch.type === "in") {
      closeLunch(time);
      currentStatus = resolvePunchWorkStatus(punch, "production");
      workStart = time;
      return;
    }
    if (punch.type === "status_change") {
      if (workStart != null) {
        closeWork(time);
        currentStatus = resolvePunchWorkStatus(punch, currentStatus);
        workStart = time;
      } else {
        currentStatus = resolvePunchWorkStatus(punch, currentStatus);
      }
      return;
    }
    if (punch.type === "break_start") {
      closeWork(time);
      lunchStart = time;
      return;
    }
    if (punch.type === "break_end") {
      closeLunch(time);
      currentStatus = resolvePunchWorkStatus(punch, currentStatus);
      workStart = time;
      return;
    }
    if (punch.type === "out") {
      closeLunch(time);
      closeWork(time);
    }
  });

  closeLunch(cap);
  closeWork(cap);
  return totals;
}

function formatStatusDurationCell(ms) {
  return Number(ms) > 0 ? formatDuration(ms) : "—";
}

function totalStatusDurationMs(durations) {
  const workMs = WORK_STATUSES.reduce((sum, status) => sum + (Number(durations?.[status.value]) || 0), 0);
  return workMs + (Number(durations?.lunch) || 0);
}

function getTeamPunchDetailView() {
  return teamPunchFilters.detailView === "status" ? "status" : "punches";
}

function renderTeamPunchDetailViewToggle() {
  const view = getTeamPunchDetailView();
  return `
    <div class="segmented team-detail-toggle" role="tablist" aria-label="Type de détail">
      <button type="button" class="planning-tab${view === "punches" ? " is-active" : ""}" data-team-detail-view="punches" role="tab" aria-selected="${view === "punches" ? "true" : "false"}">Consulter les temps de travail</button>
      <button type="button" class="planning-tab${view === "status" ? " is-active" : ""}" data-team-detail-view="status" role="tab" aria-selected="${view === "status" ? "true" : "false"}">Détail des statuts</button>
    </div>`;
}

function formatDelayMinutes(delayMin) {
  return delayMin ? `${delayMin} min` : "—";
}

function renderTeamPunchRows(dailyRows, options = {}) {
  const searchKey = options.searchKey || "team-detail";
  const canRectifyOf = typeof options.canRectify === "function" ? options.canRectify : canRectifyCollaboratorPunches;
  const showDelayBreakdown = Boolean(options.showDelayBreakdown);
  const hideServiceLog = Boolean(options.hideServiceLog);
  const wrapNotes = Boolean(options.wrapNotes);
  const colCount = (showDelayBreakdown ? 18 : 16) - (hideServiceLog ? 1 : 0);
  if (!dailyRows.length) {
    return `<tr><td colspan="${colCount}" class="empty-cell">${searchMissText(searchKey, "Aucune activité enregistrée sur cette période. Ajustez les filtres, puis actualisez.")}</td></tr>`;
  }
  return dailyRows.map((row) => {
    const profile = profileById(row.userId) || { full_name: row.name, id: row.userId };
    const stats = analyzeWorkedDay(row, profile);
    const correction = formatDayCorrectionSummary(row.userId, row.dayKey);
    const canRectify = canRectifyOf(row.userId);
    return `
      <tr${canRectify ? ` class="punch-day-row" data-punch-day-row data-user-id="${escapeHtml(row.userId)}" data-day-key="${escapeHtml(row.dayKey)}" title="Cliquer pour rectifier ou ajouter un retard"` : ""}>
        <td><strong>${escapeHtml(row.name)}</strong></td>
        <td>${formatDate(row.dayKey)}</td>
        <td>${resolveWorkLocationLabel(row)}</td>
        <td>${row.startTime ? formatTime(row.startTime) : "—"}</td>
        <td>${formatDayEndTime(row)}</td>
        <td>${row.breakDurationMs ? formatDuration(row.breakDurationMs) : "—"}</td>
        <td>${formatDuration(stats.plannedMs)}</td>
        <td><strong>${formatDuration(stats.realizedMs)}</strong></td>
        ${showDelayBreakdown ? `
        <td>${formatDelayMinutes(stats.startDelayMin)}</td>
        <td>${formatDelayMinutes(stats.lunchDelayMin)}</td>
        <td>${formatDelayCell(row.userId, row.dayKey, stats.delayMin, canRectify, stats)}</td>` : `
        <td>${formatDelayCell(row.userId, row.dayKey, stats.delayMin, canRectify, stats)}</td>`}
        <td>${stats.missingMs ? formatDuration(stats.missingMs) : "—"}</td>
        <td>${stats.payableOtMs ? formatDuration(stats.payableOtMs) : "—"}</td>
        ${hideServiceLog ? "" : `<td>${formatDayPunchLog(row)}</td>`}
        <td>${wrapNotes ? wrapPlanningCell(correction.rectified) : (correction.rectified === "Oui" ? badge("Oui") : escapeHtml(correction.rectified))}</td>
        <td>${escapeHtml(correction.who)}</td>
        <td>${wrapNotes ? wrapPlanningCell(correction.motif) : escapeHtml(correction.motif)}</td>
        <td>${canRectify
          ? `<button type="button" class="outline-button punch-rectify-btn" data-punch-rectify data-user-id="${escapeHtml(row.userId)}" data-day-key="${escapeHtml(row.dayKey)}">Rectifier</button>`
          : ""}</td>
      </tr>`;
  }).join("");
}

function renderTeamStatusRows(dailyRows, options = {}) {
  const searchKey = options.searchKey || "team-detail";
  const statusCols = WORK_STATUSES.length + 4;
  if (!dailyRows.length) {
    return `<tr><td colspan="${statusCols}" class="empty-cell">${searchMissText(searchKey, "Aucun statut pour cette période. Ajustez les filtres, puis actualisez.")}</td></tr>`;
  }
  return dailyRows.map((row) => {
    const durations = computeDayStatusDurations(row.punches, row.dayKey);
    return `
      <tr>
        <td><strong>${escapeHtml(row.name)}</strong></td>
        <td>${formatDate(row.dayKey)}</td>
        ${WORK_STATUSES.map((status) => `<td>${formatStatusDurationCell(durations[status.value])}</td>`).join("")}
        <td>${formatStatusDurationCell(durations.lunch)}</td>
        <td><strong>${formatStatusDurationCell(totalStatusDurationMs(durations))}</strong></td>
      </tr>`;
  }).join("");
}

function teamPunchSortValue(row, key) {
  const profile = profileById(row.userId) || { full_name: row.name, id: row.userId };
  const stats = analyzeWorkedDay(row, profile);
  const correction = formatDayCorrectionSummary(row.userId, row.dayKey);
  if (key === "name") return row.name || "";
  if (key === "dayKey") return row.dayKey || "";
  if (key === "location") return resolveWorkLocationLabel(row);
  if (key === "start") return row.startTime ? new Date(row.startTime).getTime() : 0;
  if (key === "end") return row.endTime ? new Date(row.endTime).getTime() : 0;
  if (key === "break") return Number(row.breakDurationMs) || 0;
  if (key === "planned") return Number(stats.plannedMs) || 0;
  if (key === "realized") return Number(stats.realizedMs) || 0;
  if (key === "startDelay") return Number(stats.startDelayMin) || 0;
  if (key === "lunchDelay") return Number(stats.lunchDelayMin) || 0;
  if (key === "delay") return Number(stats.delayMin) || 0;
  if (key === "missing") return Number(stats.missingMs) || 0;
  if (key === "overtime") return Number(stats.payableOtMs) || 0;
  if (key === "rectified") return correction.rectified || "";
  if (key === "who") return correction.who || "";
  if (key === "motif") return correction.motif || "";
  return "";
}

function teamStatusSortValue(row, key) {
  if (key === "name") return row.name || "";
  if (key === "dayKey") return row.dayKey || "";
  const durations = computeDayStatusDurations(row.punches, row.dayKey);
  if (key === "lunch") return Number(durations.lunch) || 0;
  if (key === "total") return totalStatusDurationMs(durations);
  return Number(durations[key]) || 0;
}

function renderTeamPunchDetailCard(dailyRows, options = {}) {
  const view = getTeamPunchDetailView();
  const showLocationHint = Boolean(options.showLocationHint);
  const searchKey = options.searchKey || "team-detail";
  const punchPageKey = options.pageKey || "team-punches";
  const statusPageKey = options.statusPageKey || (options.pageKey ? `${options.pageKey}-status` : "team-status");
  const showDelayBreakdown = Boolean(options.showDelayBreakdown);
  const hideServiceLog = Boolean(options.hideServiceLog);
  const wrapNotes = Boolean(options.wrapNotes);
  const rowOptions = { searchKey, canRectify: options.canRectify, showDelayBreakdown, hideServiceLog, wrapNotes };
  const filtered = filterTableRows(searchKey, dailyRows, (row) => {
    const profile = profileById(row.userId);
    return [row.name, profileSearchText(profile), row.dayKey].join(" ");
  });
  const sortKey = view === "status" ? statusPageKey : punchPageKey;
  const sorted = options.sortable
    ? sortedTableRows(filtered, sortKey, view === "status" ? teamStatusSortValue : teamPunchSortValue)
    : filtered;
  const page = paginateList(view === "status" ? statusPageKey : punchPageKey, sorted, options.pageSize);
  const shell = options.embedded ? "div" : "article";
  const shellClass = options.embedded ? "team-detail-embedded" : "card table-card page-spacer";
  if (view === "status") {
    return `
      <${shell} class="${shellClass}" data-guide="team-detail">
        <div class="toolbar">
          <h3>Détail des statuts</h3>
          <div class="toolbar-actions">
            ${renderTeamPunchDetailViewToggle()}
            <span class="hierarchy-result-count">${filtered.length} jour${filtered.length > 1 ? "s" : ""}</span>
          </div>
        </div>
        ${tableSearchBar(searchKey, "Nom, prénom, matricule", `${punchPageKey},${statusPageKey}`)}
        <p class="hierarchy-meta">Temps passé en production, réunion, formation, coaching, break et pause déjeuner, d'après les pointages et les changements d'activité.</p>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                ${options.sortable ? `
                ${renderSortableTh("Collaborateur", "name", statusPageKey, { pageKey: statusPageKey })}
                ${renderSortableTh("Date", "dayKey", statusPageKey, { pageKey: statusPageKey, firstDir: "desc" })}
                ${WORK_STATUSES.map((status) => renderSortableTh(status.label, status.value, statusPageKey, { pageKey: statusPageKey, firstDir: "desc" })).join("")}
                ${renderSortableTh("Pause déjeuner", "lunch", statusPageKey, { pageKey: statusPageKey, firstDir: "desc" })}
                ${renderSortableTh("Durée totale", "total", statusPageKey, { pageKey: statusPageKey, firstDir: "desc" })}` : `
                <th>Collaborateur</th>
                <th>Date</th>
                ${WORK_STATUSES.map((status) => `<th>${escapeHtml(status.label)}</th>`).join("")}
                <th>Pause déjeuner</th>
                <th>Durée totale</th>`}
              </tr>
            </thead>
            <tbody>${renderTeamStatusRows(page.items, rowOptions)}</tbody>
          </table>
        </div>
        ${renderTablePager(page)}
      </${shell}>`;
  }
  return `
    <${shell} class="${shellClass}" data-guide="team-detail">
      <div class="toolbar">
        <h3>Consulter les temps de travail</h3>
        <div class="toolbar-actions">
          ${renderTeamPunchDetailViewToggle()}
          <span class="hierarchy-result-count">${filtered.length} jour${filtered.length > 1 ? "s" : ""}</span>
        </div>
      </div>
      ${tableSearchBar(searchKey, "Nom, prénom, matricule", `${punchPageKey},${statusPageKey}`)}
      ${showLocationHint ? `<p class="data-note">Le lieu n'est renseigné que sur les pointages d'entrée. S'il reste vide après un nouveau pointage, redémarrez l'API pour appliquer les migrations.</p>` : ""}
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              ${options.sortable ? `
              ${renderSortableTh("Collaborateur", "name", punchPageKey, { pageKey: punchPageKey })}
              ${renderSortableTh("Date", "dayKey", punchPageKey, { pageKey: punchPageKey, firstDir: "desc" })}
              ${renderSortableTh("Lieu", "location", punchPageKey, { pageKey: punchPageKey })}
              ${renderSortableTh("Début", "start", punchPageKey, { pageKey: punchPageKey })}
              ${renderSortableTh("Fin", "end", punchPageKey, { pageKey: punchPageKey })}
              ${renderSortableTh("Pause déjeuner", "break", punchPageKey, { pageKey: punchPageKey, firstDir: "desc" })}
              ${renderSortableTh("Heures planifiées", "planned", punchPageKey, { pageKey: punchPageKey, firstDir: "desc" })}
              ${renderSortableTh("Heures réalisées", "realized", punchPageKey, { pageKey: punchPageKey, firstDir: "desc" })}
              ${showDelayBreakdown ? `
              ${renderSortableTh("Retard d'arrivée", "startDelay", punchPageKey, { pageKey: punchPageKey, firstDir: "desc" })}
              ${renderSortableTh("Retard pause déj.", "lunchDelay", punchPageKey, { pageKey: punchPageKey, firstDir: "desc" })}
              ${renderSortableTh("Cumul des retards", "delay", punchPageKey, { pageKey: punchPageKey, firstDir: "desc" })}` : `
              ${renderSortableTh("Retard", "delay", punchPageKey, { pageKey: punchPageKey, firstDir: "desc" })}`}
              ${renderSortableTh("Heures manquantes", "missing", punchPageKey, { pageKey: punchPageKey, firstDir: "desc" })}
              ${renderSortableTh("HS payables", "overtime", punchPageKey, { pageKey: punchPageKey, firstDir: "desc" })}
              ${hideServiceLog ? "" : renderSortableTh("Journal du service", "service", punchPageKey, { pageKey: punchPageKey })}
              ${renderSortableTh("Heure rectifiée", "rectified", punchPageKey, { pageKey: punchPageKey })}
              ${renderSortableTh("Modifié par", "who", punchPageKey, { pageKey: punchPageKey })}
              ${renderSortableTh("Motif", "motif", punchPageKey, { pageKey: punchPageKey })}` : `
              <th>Collaborateur</th>
              <th>Date</th>
              <th>Lieu</th>
              <th>Début</th>
              <th>Fin</th>
              <th>Pause déjeuner</th>
              <th>Heures planifiées</th>
              <th>Heures réalisées</th>
              ${showDelayBreakdown ? `
              <th>Retard d'arrivée</th>
              <th>Retard pause déj.</th>
              <th>Cumul des retards</th>` : `
              <th>Retard</th>`}
              <th>Heures manquantes</th>
              <th>HS payables</th>
              ${hideServiceLog ? "" : "<th>Journal du service</th>"}
              <th>Heure rectifiée</th>
              <th>Modifié par</th>
              <th>Motif</th>`}
              <th></th>
            </tr>
          </thead>
          <tbody>${renderTeamPunchRows(page.items, rowOptions)}</tbody>
        </table>
      </div>
      ${renderTablePager(page)}
    </${shell}>`;
}

function lastMeaningfulPunch(sorted) {
  return [...sorted].reverse().find((punch) => punch.type !== "status_change") || null;
}

function latestBreakInterval(sorted) {
  let breakStart = null;
  let breakEnd = null;
  sorted.forEach((punch) => {
    if (punch.type === "break_start") {
      breakStart = punch.time;
      breakEnd = null;
      return;
    }
    if (punch.type === "break_end" && breakStart) {
      breakEnd = punch.time;
    }
  });
  const last = lastMeaningfulPunch(sorted);
  return {
    breakStart,
    breakEnd,
    onBreak: last?.type === "break_start"
  };
}

function getTodayShiftSummary(punches = getPunches()) {
  const todayPunches = getTodayPunches(punches);
  const sorted = [...todayPunches].sort((a, b) => new Date(a.time) - new Date(b.time));
  const startPunch = sorted.find((punch) => punch.type === "in");
  const breakInterval = latestBreakInterval(sorted);
  const endPunch = [...sorted].reverse().find((punch) => punch.type === "out");
  const lastToday = lastMeaningfulPunch(sorted);

  return {
    startTime: startPunch?.time || null,
    breakStart: breakInterval.breakStart,
    breakEnd: breakInterval.breakEnd,
    endTime: endPunch?.time || null,
    autoOut: isAutoClockOutPunch(endPunch),
    breakDurationMs: computeBreakDuration(todayPunches),
    onBreak: breakInterval.onBreak,
    isWorking: lastToday?.type === "in" || lastToday?.type === "break_end",
    isDayClosed: lastToday?.type === "out",
    hasStarted: Boolean(startPunch)
  };
}

function formatShiftTime(value) {
  return value ? formatTime(value) : "—";
}

function formatBreakSummary(summary, now = new Date()) {
  if (!summary.breakStart) return "—";
  const startMs = new Date(summary.breakStart).getTime();
  if (Number.isNaN(startMs)) return "—";

  if (summary.onBreak) {
    const elapsed = Math.max(0, now.getTime() - startMs);
    return `${formatTime(summary.breakStart)} – en cours · ${formatElapsedHms(elapsed)}`;
  }

  if (summary.breakEnd) {
    const endMs = new Date(summary.breakEnd).getTime();
    const elapsed = Math.max(0, Number.isNaN(endMs) ? 0 : endMs - startMs);
    const sameMinute = formatTime(summary.breakStart) === formatTime(summary.breakEnd);
    const startLabel = sameMinute ? formatTimeSeconds(summary.breakStart) : formatTime(summary.breakStart);
    const endLabel = sameMinute ? formatTimeSeconds(summary.breakEnd) : formatTime(summary.breakEnd);
    if (elapsed < 120000) {
      return `${startLabel} – ${endLabel} · ${formatElapsedHms(elapsed)}`;
    }
    return `${startLabel} – ${endLabel}`;
  }

  return formatTime(summary.breakStart);
}

function formatEndShiftSummary(summary) {
  if (summary.autoOut && isMidnightAutoOut({ type: "out", time: summary.endTime, disconnect_reason: AUTO_CLOCK_OUT_REASON })) return "00:00";
  if (summary.endTime) return formatTime(summary.endTime);
  if (summary.hasStarted && !summary.isDayClosed) return "En cours";
  return "—";
}

function renderHomeShiftSummary(punches = getPunches()) {
  const summary = getTodayShiftSummary(punches);

  return `
    <div class="home-shift-summary" aria-label="Résumé de la journée">
      <div class="home-shift-item">
        <span>Début</span>
        <strong>${formatShiftTime(summary.startTime)}</strong>
      </div>
      <div class="home-shift-item">
        <span>Pause déjeuner</span>
        <strong data-break-live>${formatBreakSummary(summary)}</strong>
      </div>
      <div class="home-shift-item">
        <span>Fin de service</span>
        <strong>${formatEndShiftSummary(summary)}</strong>
      </div>
    </div>`;
}

/* ──────────────────────────────────────────────────────────
   TIMELINE JOURNEE — barre visuelle type "filmstrip"
   ────────────────────────────────────────────────────────── */
function renderDayTimeline(punches, profile, options = {}) {
  const opts = options === true ? { compact: true } : (options || {});
  const compact = Boolean(opts.compact);
  const variant = opts.variant || (compact ? "compact" : "full");
  const sorted = [...punches].sort((a, b) => new Date(a.time) - new Date(b.time));
  if (!sorted.length && variant === "history") return "";

  const shift = getActiveShift(profile);
  const lateAfterMin  = shiftArrivalLimitMin(shift);

  // Plage commune : 6h → 21h (prises de poste 7h / 8h / 9h, journée 10h dont 1h de pause)
  const dispStart = 6 * 60;
  const dispEnd   = 21 * 60;
  const dispRange = dispEnd - dispStart;

  const toPercent = (min) => `${Math.min(100, Math.max(0, ((min - dispStart) / dispRange) * 100)).toFixed(3)}%`;

  // Convertit un timestamp en minute de la journée
  const toMin = (t) => companyMinutesOfDay(t);

  const now = new Date();
  const nowMin = opts.asOfMin != null
    ? Number(opts.asOfMin)
    : companyMinutesOfDay(now);
  const dayLocation = getDayWorkLocation(sorted);
  const statusAt = (min) => {
    let status = null;
    sorted.forEach((punch) => {
      if (toMin(punch.time) - min > 0.01) return;
      const ws = punch.workStatus || punch.work_status;
      if (ws) status = ws;
    });
    return status;
  };

  /* ------ Construire les segments ------- */
  const segments = [];

  // Heure off : de dispStart jusqu'au premier IN
  const inPunch = sorted.find((p) => p.type === "in");
  const inMin   = inPunch ? toMin(inPunch.time) : nowMin;

  // Avant arrivée
  if (inPunch) {
    segments.push({ from: dispStart, to: inMin, type: "off" });
  }

  // Retard si arrivée après lateAfter
  if (inPunch && inMin > lateAfterMin) {
    // On corrige : la partie "off" s'arrête à lateAfter, le retard commence là
    const lastOff = segments.pop();
    segments.push({ from: dispStart, to: lateAfterMin, type: "off" });
    segments.push({ from: lateAfterMin, to: inMin, type: "late" });
  }

  // Parcourir les pointages pour construire les segments de travail et de pause
  let workStart = inPunch ? inMin : null;
  let breakStart = null;

  sorted.forEach((p) => {
    const min = toMin(p.time);
    if (p.type === "in") { workStart = min; }
    else if (p.type === "break_start" && workStart !== null) {
      segments.push({ from: workStart, to: min, type: "work" });
      breakStart = min;
      workStart = null;
    } else if ((p.type === "break_end") && breakStart !== null) {
      segments.push({ from: breakStart, to: min, type: "lunch" });
      breakStart = null;
      workStart = min;
    } else if (p.type === "out") {
      const endMin = Math.min(min, minutesFromHhmm(shift.end));
      if (breakStart !== null) {
        segments.push({ from: breakStart, to: endMin, type: "lunch" });
        breakStart = null;
      } else if (workStart !== null) {
        segments.push({ from: workStart, to: endMin, type: "work" });
        workStart = null;
      }
      segments.push({ from: endMin, to: dispEnd, type: "off" });
    }
  });

  // Si la journée est encore ouverte
  const liveEndMin = Math.min(nowMin, minutesFromHhmm(shift.end));
  if (workStart !== null) {
    segments.push({ from: workStart, to: liveEndMin, type: "work" });
    segments.push({ from: liveEndMin, to: dispEnd, type: "future" });
  } else if (breakStart !== null) {
    segments.push({ from: breakStart, to: liveEndMin, type: "lunch" });
    segments.push({ from: liveEndMin, to: dispEnd, type: "future" });
  }

  // Fusionner les segments adjacents de même type
  const merged = [];
  segments.forEach((seg) => {
    if (seg.from >= seg.to) return;
    const last = merged[merged.length - 1];
    if (last && last.type === seg.type && last.to === seg.from) {
      last.to = seg.to;
    } else {
      merged.push({ ...seg });
    }
  });

  /* ------ Markers horaires ------- */
  // Afficher des repères toutes les heures entre dispStart et dispEnd
  const markerMins = [];
  const firstHour = Math.ceil(dispStart / 60) * 60;
  for (let m = firstHour; m <= dispEnd; m += 60) {
    markerMins.push(m);
  }

  /* ------ Statistiques résumées ------- */
  const workMs    = merged.filter((s) => s.type === "work").reduce((sum, s) => sum + (s.to - s.from) * 60000, 0);
  const lunchMs   = merged.filter((s) => s.type === "lunch").reduce((sum, s) => sum + (s.to - s.from) * 60000, 0);
  const lateMs    = merged.filter((s) => s.type === "late").reduce((sum, s) => sum + (s.to - s.from) * 60000, 0);
  const lateMin   = Math.round(lateMs / 60000);

  const fmtMs = (ms) => {
    const total = Math.round(ms / 60000);
    const h = Math.floor(total / 60);
    const m = total % 60;
    return h > 0 ? `${h}h${String(m).padStart(2, "0")}` : `${m}min`;
  };

  const typeLabels = {
    work: "En poste",
    lunch: "Pause déjeuner",
    off: "Hors poste",
    late: "Retard",
    future: "Non écoulé"
  };

  const formatClock = (min) => {
    const rounded = Math.max(0, Math.round(min));
    const h = Math.floor(rounded / 60) % 24;
    const m = rounded % 60;
    return `${String(h).padStart(2, "0")}h${String(m).padStart(2, "0")}`;
  };

  const expectedArrivalLabel = formatClock(lateAfterMin);
  const actualArrivalLabel = inPunch ? formatClock(inMin) : "non renseignée";

  const segmentTip = (s) => {
    const label = typeLabels[s.type] || s.type;
    const duration = fmtMs((s.to - s.from) * 60000);
    const lines = [
      `<b>${escapeHtml(label)}</b>`,
      `${escapeHtml(formatClock(s.from))} → ${escapeHtml(formatClock(s.to))} · ${escapeHtml(duration)}`,
      `Heure max attendue : ${escapeHtml(expectedArrivalLabel)}`,
      `Arrivée : ${escapeHtml(actualArrivalLabel)}`
    ];
    if (s.type === "late" && inPunch && inMin > lateAfterMin) {
      lines.push(`Retard : ${escapeHtml(fmtMs((inMin - lateAfterMin) * 60000))}`);
    }
    if (s.type === "work" || s.type === "late") {
      const loc = workLocationLabel(dayLocation);
      if (SHOW_WORK_LOCATION_UI && loc && loc !== "—") lines.push(escapeHtml(loc));
    }
    if (s.type === "work") {
      const status = statusAt(s.from);
      if (status) lines.push(escapeHtml(workStatusDef(status).label));
    }
    return lines.join("<br>");
  };

  const segmentMarkup = merged.map((s) => {
    const left = toPercent(s.from);
    const width = `${((s.to - s.from) / dispRange * 100).toFixed(3)}%`;
    return `<div class="dtl-seg dtl-seg--${s.type}" ${pctProps({ l: left, w: width })}></div>`;
  }).join("");

  const hitMarkup = merged.map((s) => {
    const left = toPercent(s.from);
    const width = `${((s.to - s.from) / dispRange * 100).toFixed(3)}%`;
    const tip = segmentTip(s);
    const aria = escapeHtml(tip.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
    return `<div class="dtl-seg dtl-hit" ${pctProps({ l: left, w: width })} aria-label="${aria}"><span class="dtl-tip">${tip}</span></div>`;
  }).join("");

  const markerMarkup = markerMins.map((m) => {
    const h = Math.floor(m / 60);
    const label = `${h}h`;
    return `<div class="dtl-marker" ${pctProps({ l: toPercent(m) })}><span>${label}</span></div>`;
  }).join("");

  const limitMarkup = TIMELINE_LIMITS_MIN.map((min) => {
    const label = `${Math.floor(min / 60)}h`;
    return `<div class="dtl-limit" ${pctProps({ l: toPercent(min) })} data-label="${label}" title="Limite ${label}"></div>`;
  }).join("");
  const liveLunchMs = computeBreakDuration(sorted);
  const lateBlock  = lateMin > 0 ? `<div class="dtl-stat dtl-stat--late">Retard : <strong>${fmtMs(lateMs)}</strong></div>` : "";
  const lunchBlock = (liveLunchMs > 0 || lunchMs > 0)
    ? `<div class="dtl-stat dtl-stat--lunch">Durée pause déjeuner : <strong data-break-duration-live>${formatElapsedHms(liveLunchMs)}</strong></div>`
    : "";
  const workBlock  = workMs > 0  ? `<div class="dtl-stat">Durée de travail <strong>${fmtMs(workMs)}</strong></div>` : "";

  if (compact || variant === "compact") {
    return `
      <div class="topbar-timeline" aria-label="Chronologie du jour" title="Chronologie du jour">
        <div class="dtl-bar">${segmentMarkup}</div>
        <span class="dtl-elapsed" data-elapsed-clock>${formatElapsedHms(workMs)}</span>
      </div>`;
  }

  if (variant === "history") {
    return `
      <div class="day-timeline day-timeline--history" aria-label="Chronologie">
        <div class="dtl-bar-wrap dtl-bar-wrap--history">
          <div class="dtl-bar">${segmentMarkup}</div>
          ${limitMarkup}
          <div class="dtl-hit-row">${hitMarkup}</div>
          ${opts.showMarkers ? `<div class="dtl-markers-row">${markerMarkup}</div>` : ""}
        </div>
      </div>`;
  }

  return `
    <div class="day-timeline" aria-label="Chronologie de la journée">
      <div class="dtl-bar-wrap">
        <div class="dtl-bar">${segmentMarkup}</div>
        ${limitMarkup}
        <div class="dtl-hit-row">${hitMarkup}</div>
        <div class="dtl-markers-row">${markerMarkup}</div>
      </div>
      <div class="dtl-legend">
        <span class="dtl-legend-item dtl-legend--work">En poste</span>
        <span class="dtl-legend-item dtl-legend--lunch">Pause dej</span>
        <span class="dtl-legend-item dtl-legend--off">Hors poste</span>
        ${lateMin > 0 ? `<span class="dtl-legend-item dtl-legend--late">Retard</span>` : ""}
      </div>
      <div class="dtl-stats">
        ${lateBlock}
        ${lunchBlock}
        ${workBlock}
      </div>
    </div>`;
}

function groupPunchesByDay(punches) {
  const groups = new Map();
  [...punches]
    .sort((a, b) => new Date(a.time) - new Date(b.time))
    .forEach((punch) => {
      const key = punchWorkDayKey(punch) || companyDateKey(punch.time);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(punch);
    });
  return [...groups.entries()].sort((a, b) => b[0].localeCompare(a[0]));
}

function formatHistoryDateLabel(dayKey) {
  const [year, month, day] = String(dayKey).split("-");
  if (!year || !month || !day) return String(dayKey);
  return `${day.padStart(2, "0")}/${month.padStart(2, "0")}/${year}`;
}

function historyAsOfMin(dayPunches, dayKey, profile) {
  if (dayKey === toDateKey(new Date())) return null;
  if (dayPunches.some((punch) => punch.type === "out")) return null;
  const shift = getActiveShift(profile);
  const endMin = minutesFromHhmm(shift.end || "18:00");
  const lastMin = Math.max(...dayPunches.map((punch) => companyMinutesOfDay(punch.time)));
  return Math.max(endMin, lastMin);
}

function buildPunchHistoryRows(punches = getPunches()) {
  const sorted = [...punches].sort((a, b) => new Date(a.time) - new Date(b.time));
  return sorted.map((punch, index) => {
    const next = sorted[index + 1];
    const durationMs = next
      ? new Date(next.time) - new Date(punch.time)
      : (punch.type === "out" ? 0 : Date.now() - new Date(punch.time));
    const wsKey = punch.workStatus || punch.work_status || null;
    return [
      formatDate(punch.time),
      punchTypeLabel(punch.type),
      punch.type === "in" ? workLocationLabel(punch.workLocation || punch.work_location) : "—",
      formatTime(punch.time),
      wsKey && punch.type !== "out" ? workStatusDef(wsKey).label : "—",
      punch.type !== "out" && durationMs > 0 ? formatDuration(durationMs) : "—"
    ];
  });
}

function exportPunchHistoryExcel() {
  const rows = buildPunchHistoryRows();
  if (!rows.length) {
    alert("Aucun pointage à extraire.");
    return;
  }
  const day = toDateKey(new Date());
  const filename = `historique-pointages_${day}.csv`;
  downloadCsv(
    filename,
    ["Date", "Type", "Lieu", "Heure", "Activité", "Durée activité"],
    rows
  );
  auditReportExport("export.punches", { start: day, end: day }, rows.length, filename);
}

function renderHistoryHourScale() {
  const dispStart = 6 * 60;
  const dispEnd = 21 * 60;
  const dispRange = dispEnd - dispStart;
  const toPercent = (min) => `${(((min - dispStart) / dispRange) * 100).toFixed(3)}%`;
  const markers = [];
  for (let m = Math.ceil(dispStart / 60) * 60; m <= dispEnd; m += 60) {
    markers.push(`<div class="dtl-marker" ${pctProps({ l: toPercent(m) })}><span>${Math.floor(m / 60)}h</span></div>`);
  }
  return `
    <div class="dtl-history-scale" aria-hidden="true">
      <div class="dtl-history-date"></div>
      <div class="dtl-markers-row">${markers.join("")}</div>
    </div>`;
}

function renderPunchHistory(punches, profile) {
  const groups = groupPunchesByDay(punches).slice(0, 14);
  if (!groups.length) {
    return `<p class="empty-state">Aucun historique pour le moment.</p>`;
  }
  return `
    <div class="punch-history-body">
    <div class="dtl-history-legend">
      <span class="dtl-legend-item dtl-legend--work">En poste</span>
      <span class="dtl-legend-item dtl-legend--lunch">Pause dej</span>
      <span class="dtl-legend-item dtl-legend--off">Hors poste</span>
      <span class="dtl-legend-item dtl-legend--late">Retard</span>
    </div>
      ${renderHistoryHourScale()}
    <div class="punch-history-list">
        ${groups.map(([dayKey, dayPunches]) => `
        <div class="dtl-history-row">
          <div class="dtl-history-date">
            <strong>${escapeHtml(formatHistoryDateLabel(dayKey))}</strong>
          </div>
          ${renderDayTimeline(dayPunches, profile, {
            variant: "history",
            asOfMin: historyAsOfMin(dayPunches, dayKey, profile)
          })}
        </div>`).join("")}
      </div>
    </div>`;
}

function foldAbsenceText(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/justtifier/g, "justifiee")
    .replace(/injustifier/g, "injustifiee")
    .replace(/_/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function getAbsenceDef(type) {
  const needle = foldAbsenceText(type);
  if (!needle) return null;
  const exact = ABSENCE_CODES.find((item) => foldAbsenceText(item.code) === needle || foldAbsenceText(item.label) === needle);
  if (exact) return exact;
  return [...ABSENCE_CODES]
    .sort((a, b) => foldAbsenceText(b.code).length - foldAbsenceText(a.code).length)
    .find((item) => needle.includes(foldAbsenceText(item.code)) || foldAbsenceText(item.code).includes(needle)) || null;
}

function visibleAbsenceCodes() {
  const grade = getLeaveGrade();
  const admin = isAdmin();
  return ABSENCE_CODES.filter((item) => {
    if (item.adminOnly && !admin) return false;
    if (item.grades && !admin && !item.grades.includes(grade)) return false;
    return true;
  });
}

function leaveTypeOptionsHtml() {
  return visibleAbsenceCodes()
    .filter((item) => item.code === "RETARD" || item.code === "DEPART")
    .map((item) => `<option value="${escapeHtml(item.code)}">${escapeHtml(item.label)}</option>`)
    .join("");
}

function addWorkingDaysKey(start, count, profile = appData.profile) {
  const cursor = parseLocalDate(start);
  if (Number.isNaN(cursor.getTime()) || count < 1) return start;
  let remaining = count;
  while (!isWorkingDayKey(toDateKey(cursor), profile)) {
    cursor.setDate(cursor.getDate() + 1);
  }
  remaining -= 1;
  while (remaining > 0) {
    cursor.setDate(cursor.getDate() + 1);
    if (isWorkingDayKey(toDateKey(cursor), profile)) remaining -= 1;
  }
  return toDateKey(cursor);
}

function leaveTypeKey(type) {
  const def = getAbsenceDef(type);
  if (def?.key) return def.key;
  const normalized = foldAbsenceText(type);
  if (normalized.includes("rtt")) return "rtt";
  if (normalized.includes("recup") || normalized.includes("recovery")) return "recup";
  if (normalized.includes("special") || normalized.includes("deces") || normalized.includes("death") || normalized.includes("mariage") || normalized.includes("circoncision") || normalized.includes("operation conjoint")) return "special";
  if (normalized.includes("maladie") || normalized.includes("sick") || normalized.includes("justifi") || normalized.includes("permission")) return "justified";
  if (normalized.includes("injustifi")) return "unjustified";
  if (normalized.includes("retard") || normalized.includes("depart")) return "hours";
  if (normalized.includes("sans solde")) return "unpaid";
  if (normalized.includes("matern")) return "maternity";
  if (normalized.includes("patern")) return "paternity";
  if (normalized.includes("paye") || normalized.includes("conges payes") || normalized.includes("paid leave")) return "cp";
  if (normalized.includes("deplacement") || normalized.includes("travel")) return "travel";
  if (normalized.includes("mise a pied") || normalized.includes("suspension")) return "suspension";
  return null;
}

function getLeaveBalances() {
  const allRequests = getLeaveRequests();
  const requests = hasOrgWideAccess() || hasDirectReports()
    ? allRequests
    : allRequests.filter((request) => (request.userId || request.user_id) === session?.user?.id);
  const profile = appData.profile;
  const accruedCp = accruedLeaveDays(profile);
  const recup = recoveryDaysForYear(new Date().getFullYear(), profile);
  const stored = usesDatabase()
    ? {
        cp: Number(profile?.leave_balance_cp ?? accruedCp),
        recup: Number(profile?.leave_balance_recup ?? recup)
      }
    : loadStore("leaveBalances", { cp: accruedCp, recup });
  const totals = {
    cp: Math.max(Number(stored.cp) || 0, accruedCp),
    recup: Number(stored.recup) || recup
  };

  const used = { cp: 0, recup: 0 };
  const pending = { cp: 0, recup: 0 };

  requests.forEach((request) => {
    const key = leaveTypeKey(request.type);
    if (!key || !["cp", "recup"].includes(key)) return;
    const amount = Number(request.days || request.hours / 8 || 0);
    const status = String(request.status || "").toLowerCase();
    if (status.includes("refus")) return;
    const bucket = status.includes("approuv") ? used : pending;
    if (status.includes("valider") || status.includes("approuv")) bucket[key] += amount;
  });

  const remainingCp = Math.max(0, totals.cp - used.cp - pending.cp);
  return [
    {
      label: "Congés payés",
      total: totals.cp,
      used: used.cp,
      pending: pending.cp,
      remaining: remainingCp,
      hint: `${LEAVE_ACCRUAL[getLeaveGrade(profile)]} j / mois · ${getLeaveGrade(profile)}`
    },
    {
      label: "Récupération",
      total: totals.recup,
      used: used.recup,
      pending: pending.recup,
      remaining: Math.max(0, totals.recup - used.recup - pending.recup),
      hint: getHolidayCalendar(profile) === "ma"
        ? "Jours fériés France non chômés"
        : "Jours fériés Maroc non chômés"
    }
  ];
}

function balanceCard(balance) {
  const usedPercent = balance.total ? Math.min(100, Math.round((balance.used / balance.total) * 100)) : 0;
  return `
    <article class="balance-card">
      <div class="balance-head">
        <strong>${balance.label}</strong>
        <span>${balance.remaining} j restants</span>
      </div>
      <div class="balance-track"><i ${pctProps({ w: usedPercent })}></i></div>
      <div class="balance-meta">
        <span>Alloué : <b>${balance.total} j</b></span>
        <span>Utilisé : <b>${balance.used} j</b></span>
        <span>En attente : <b>${balance.pending} j</b></span>
      </div>
      ${balance.hint ? `<small class="hierarchy-meta">${escapeHtml(balance.hint)}</small>` : ""}
    </article>`;
}

function hoursCard(label, value, options = {}) {
  const liveBreak = Boolean(options.liveBreak);
  const text = liveBreak ? formatElapsedHms(value) : formatDuration(value);
  const attr = liveBreak ? " data-break-duration-live" : "";
  return `
    <article class="hours-card">
      <span class="hours-label">${label}</span>
      <strong${attr}>${text}</strong>
    </article>`;
}

function getClockState() {
  const punches = punchesObservedUntil(getPunches());
  const last = [...punches].reverse().find((p) => p.type !== "status_change") || punches[punches.length - 1];
  const lastType = last?.type;
  const onBreak = lastType === "break_start";
  const isWorking = lastType === "in" || lastType === "break_end";
  const isDayOpen = lastType === "in" || lastType === "break_start" || lastType === "break_end";
  return {
    punches,
    isIn: isDayOpen,
    isWorking,
    onBreak,
    isOut: !isDayOpen
  };
}

function getTodayPunches(punches = getPunches()) {
  const today = companyDateKey();
  const now = Date.now();
  return punches.filter((punch) => (punchWorkDayKey(punch) || companyDateKey(punch.time)) === today && !isFuturePunch(punch, now));
}

const LATE_REMINDER_OFFSET_MIN = 3;
const LATE_REMINDER_STORE_KEY = "humana_late_reminder_shown";
const GTA_NOTIF_STORE_KEY = "humana_gta_notif";
let lateReminderWatcher = null;
let lateReminderPopupOpen = false;
let lateReminderNotificationRequested = false;
let pendingDesktopNotif = null;
let serviceWorkerBound = false;

function gtaNotifStorageKey(kind, extra = "") {
  const dayKey = toDateKey(new Date());
  const userId = session?.user?.id || "self";
  return `${GTA_NOTIF_STORE_KEY}:${kind}:${userId}:${dayKey}${extra ? `:${extra}` : ""}`;
}

function gtaNotifAlreadyShown(key) {
  return sessionStorage.getItem(key) === "shown";
}

function gtaNotifMarkShown(key) {
  sessionStorage.setItem(key, "shown");
}

function formatNotifClock(date = new Date()) {
  const civil = toCompanyCivil(date);
  return `${String(civil.hours).padStart(2, "0")}h${String(civil.minutes).padStart(2, "0")}`;
}

function formatNotifMinutes(totalMin) {
  const minutes = Math.max(0, Math.round(Number(totalMin) || 0));
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours > 0) return `${hours}h${String(rest).padStart(2, "0")}`;
  return `${minutes} min`;
}

function desktopNotificationPermission() {
  if (typeof Notification === "undefined") return "unsupported";
  return Notification.permission;
}

function getNotificationIcon() {
  try {
    return new URL("/assets/favicon-192.png", window.location.origin).href;
  } catch (_) {
    return undefined;
  }
}

function withTimeout(promise, ms) {
  if (!promise || typeof promise.then !== "function") {
    return Promise.reject(new Error("unavailable"));
  }
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      setTimeout(() => reject(new Error("timeout")), ms);
    })
  ]);
}

async function requestDesktopNotificationPermission(options = {}) {
  const fromGesture = Boolean(options.userGesture);
  if (typeof Notification === "undefined") return "unsupported";
  if (Notification.permission === "granted") {
    ensureServiceWorkerAndPush();
    return "granted";
  }
  if (Notification.permission === "denied") return "denied";
  if (!fromGesture) {
    if (lateReminderNotificationRequested) return Notification.permission;
    lateReminderNotificationRequested = true;
  }
  try {
    const permission = await Notification.requestPermission();
    if (permission === "granted") {
      ensureServiceWorkerAndPush();
      await flushPendingDesktopNotifications();
    }
    return permission;
  } catch (_) {
    return Notification.permission;
  }
}

function requestLateReminderPermission() {
  requestDesktopNotificationPermission({ userGesture: true });
}

async function flushPendingDesktopNotifications() {
  const payload = pendingDesktopNotif;
  if (!payload) return false;
  pendingDesktopNotif = null;
  return fireWindowsNotification(payload);
}

async function fireWindowsNotification({ title, body, tag, page = "pointeuse" }) {
  const payload = { title, body, tag, page };
  if (typeof Notification === "undefined") return false;
  if (Notification.permission !== "granted") {
    pendingDesktopNotif = payload;
    return false;
  }
  const icon = getNotificationIcon();
  const options = {
    body,
    tag: tag || "humana-gta",
    renotify: true,
    requireInteraction: true,
    silent: false,
    data: { url: "/", page }
  };
  if (icon) {
    options.icon = icon;
    options.badge = icon;
  }

  try {
    const notif = new Notification(title, options);
    notif.onclick = () => {
      window.focus();
      if (page && Object.prototype.hasOwnProperty.call(pages, page)) navigateToPage(page);
      notif.close();
    };
    return true;
  } catch (error) {
    console.warn("[humana] notification failed", error);
  }

  try {
    const registration = await withTimeout(navigator.serviceWorker?.ready, 1200);
    if (registration?.showNotification) {
      await registration.showNotification(title, options);
      return true;
    }
  } catch (error) {
    console.warn("[humana] sw notification failed", error);
  }
  return false;
}

function shouldTriggerLateReminder() {
  if (portalMode || !session?.user) return null;
  const now = new Date();
  const dayKey = toDateKey(now);
  if (!isWorkingDayKey(dayKey)) return null;
  if (isAdminVacationProfile(appData.profile)) return null;

  const shift = getActiveShift();
  const startMin = shiftArrivalLimitMin(shift);
  const nowMin = companyMinutesOfDay(now);
  const triggerMin = startMin + LATE_REMINDER_OFFSET_MIN;
  if (nowMin < triggerMin) return null;

  const todayIn = getTodayPunches().some((punch) => punch.type === "in");
  if (todayIn) return null;

  const storeKey = `${LATE_REMINDER_STORE_KEY}:${session.user.id || "self"}:${dayKey}`;
  if (sessionStorage.getItem(storeKey) === "shown") return null;

  return {
    delayMinutes: Math.round(nowMin - startMin),
    shift,
    triggerLabel: `${String(Math.floor(triggerMin / 60)).padStart(2, "0")}:${String(triggerMin % 60).padStart(2, "0")}`,
    storeKey
  };
}

function shouldTriggerOvertimeNotice() {
  return null;
}

function shouldTriggerLongBreakNotice() {
  if (portalMode || !session?.user) return null;
  if (!getClockState().onBreak) return null;
  const shift = getActiveShift();
  const allowedMin = Number(shift.lunchMin) || 60;
  const breakMin = Math.round(computeBreakDuration(getTodayPunches()) / 60000);
  if (breakMin <= allowedMin + 2) return null;
  const bucket = Math.floor(Math.max(0, breakMin - allowedMin) / 15);
  const storeKey = gtaNotifStorageKey("long-break", String(bucket));
  if (gtaNotifAlreadyShown(storeKey)) return null;
  return { breakMin, allowedMin, storeKey };
}

function notifyLateArrivalIfNeeded() {
  const shift = getActiveShift();
  const now = new Date();
  const nowMin = companyMinutesOfDay(now);
  const lateAfterMin = shiftArrivalLimitMin(shift);
  const delayMin = nowMin - lateAfterMin;
  if (delayMin <= 0) return;
  const storeKey = gtaNotifStorageKey("late-arrival");
  if (gtaNotifAlreadyShown(storeKey)) return;
  gtaNotifMarkShown(storeKey);
  fireWindowsNotification({
    title: "Retard enregistré",
    body: `Arrivée ${formatNotifClock(now)} — limite d'arrivée ${String(shiftArrivalLimit(shift)).replace(":", "h")} (retard ${formatNotifMinutes(delayMin)}).`,
    tag: "humana-late-arrival",
    page: "pointeuse"
  });
}

function notifyOvertimeOnExitIfNeeded() {
  return;
}

function fireBrowserLateNotification(info) {
  fireWindowsNotification({
    title: "Présence non enregistrée",
    body: `Il est ${info.triggerLabel} passé et votre arrivée n'est pas encore indiquée. Retard : ${formatNotifMinutes(info.delayMinutes)}.`,
      tag: "humana-late-reminder",
    page: "pointeuse"
  });
}

function closeLateReminderPopup() {
  const overlay = document.getElementById("late-reminder-overlay");
  overlay?.remove();
  lateReminderPopupOpen = false;
}

function lateReminderWindowsMarkup() {
  const permission = desktopNotificationPermission();
  if (permission === "granted" || permission === "unsupported") return "";
  if (permission === "denied") {
    return `<p class="late-reminder-hint">Les notifications Windows sont bloquées. Cliquez sur le cadenas dans la barre d'adresse, autorisez ce site, puis rechargez.</p>`;
  }
  return `<button type="button" class="outline-button" id="late-reminder-windows">Activer l'alerte Windows</button>`;
}

function showLateReminderPopup(info) {
  if (lateReminderPopupOpen) return;
  lateReminderPopupOpen = true;
  const existing = document.getElementById("late-reminder-overlay");
  existing?.remove();

  const overlay = document.createElement("div");
  overlay.id = "late-reminder-overlay";
  overlay.className = "late-reminder-overlay";
  overlay.innerHTML = `
    <div class="late-reminder-card" role="alertdialog" aria-live="assertive" aria-labelledby="late-reminder-title">
      <div class="late-reminder-mascot" aria-hidden="true">
        <span class="late-mascot-wing late-mascot-wing-left"></span>
        <span class="late-mascot-wing late-mascot-wing-right"></span>
        <span class="late-mascot-eye late-mascot-eye-left"><i></i></span>
        <span class="late-mascot-eye late-mascot-eye-right"><i></i></span>
        <span class="late-mascot-beak"></span>
        <span class="late-mascot-foot late-mascot-foot-left"></span>
        <span class="late-mascot-foot late-mascot-foot-right"></span>
      </div>
      <h3 id="late-reminder-title">Votre présence n'est pas encore indiquée</h3>
      <p class="late-reminder-body">
        Il est déjà passé <strong>${info.triggerLabel}</strong>. Votre retard atteint <strong>${info.delayMinutes} min</strong>. Indiquez votre arrivée dès maintenant pour éviter un décompte au-delà de l'heure limite (${info.shift.lateAfter}).
      </p>
      <div class="late-reminder-actions">
        <button type="button" class="primary" id="late-reminder-clock">Ma présence</button>
        <button type="button" class="outline-button" id="late-reminder-snooze">Me rappeler dans 5 min</button>
        ${lateReminderWindowsMarkup()}
        <button type="button" class="outline-button" id="late-reminder-close" aria-label="Fermer">Fermer</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);

  const snoozeUntil = new Date();
  snoozeUntil.setMinutes(snoozeUntil.getMinutes() + 5);

  overlay.querySelector("#late-reminder-clock")?.addEventListener("click", () => {
    closeLateReminderPopup();
    sessionStorage.setItem(info.storeKey, "shown");
    navigateToPage("pointeuse").then(() => {
      try {
        if (getClockState().isOut) document.querySelector("#clock-toggle")?.click();
      } catch (_) { /* ignore */ }
    });
  });

  overlay.querySelector("#late-reminder-snooze")?.addEventListener("click", () => {
    closeLateReminderPopup();
    sessionStorage.setItem(info.storeKey, "shown");
    setTimeout(() => {
      sessionStorage.removeItem(info.storeKey);
    }, 5 * 60 * 1000);
  });

  overlay.querySelector("#late-reminder-close")?.addEventListener("click", () => {
    closeLateReminderPopup();
    sessionStorage.setItem(info.storeKey, "shown");
  });

  overlay.querySelector("#late-reminder-windows")?.addEventListener("click", async () => {
    const permission = await requestDesktopNotificationPermission({ userGesture: true });
    const btn = overlay.querySelector("#late-reminder-windows");
    if (permission === "granted") {
      await fireWindowsNotification({
        title: "Présence non enregistrée",
        body: `Il est ${info.triggerLabel} passé et votre arrivée n'est pas encore indiquée. Retard : ${formatNotifMinutes(info.delayMinutes)}.`,
        tag: "humana-late-reminder",
        page: "pointeuse"
      });
      const hint = document.createElement("p");
      hint.className = "late-reminder-hint";
      hint.textContent = "Alerte Windows activée : regardez aussi la barre de notifications.";
      btn?.replaceWith(hint);
      return;
    }
    if (permission === "denied") {
      const hint = document.createElement("p");
      hint.className = "late-reminder-hint";
      hint.textContent = "Notifications Windows bloquées. Cliquez sur le cadenas dans la barre d'adresse, autorisez ce site, puis rechargez.";
      btn?.replaceWith(hint);
    }
  });
}

function checkLateReminder() {
  const info = shouldTriggerLateReminder();
  if (!info) return;
  showLateReminderPopup(info);
  fireBrowserLateNotification(info);
  sessionStorage.setItem(info.storeKey, "shown");
}

function checkGtaDesktopAlerts() {
  try { checkLateReminder(); } catch (error) {
    console.warn("[humana] late reminder check failed", error);
  }
  try {
    const longBreak = shouldTriggerLongBreakNotice();
    if (longBreak) {
      gtaNotifMarkShown(longBreak.storeKey);
      fireWindowsNotification({
        title: "Pause déjeuner dépassée",
        body: `Pause en cours depuis ${formatNotifMinutes(longBreak.breakMin)} (prévu : ${formatNotifMinutes(longBreak.allowedMin)}).`,
        tag: "humana-long-break",
        page: "pointeuse"
      });
    }
  } catch (error) {
    console.warn("[humana] long break notice failed", error);
  }
}

function startLateReminderWatcher() {
  ensureServiceWorkerAndPush();
  if (lateReminderWatcher) return;
  lateReminderWatcher = setInterval(() => {
    checkGtaDesktopAlerts();
    runAutoClockOutChecks().catch(() => {});
  }, 60 * 1000);
  setTimeout(() => {
    checkGtaDesktopAlerts();
  }, 2500);
}

function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
  return output;
}

async function ensureServiceWorkerAndPush() {
  if (!("serviceWorker" in navigator)) return;
  try {
    const swUrl = new URL(assetUrl("sw.js"), window.location.href).href;
    const registration = await navigator.serviceWorker.register(swUrl);
    const onWorkerMessage = function (event) {
      if (event.origin !== location.origin) {
        return;
      }
      if (!event.data || event.data.type !== "humana:open-page" || !event.data.page) {
        return;
      }
      const requestedPage = String(event.data.page);
      if (!Object.prototype.hasOwnProperty.call(pages, requestedPage)) {
        return;
      }
      navigateToPage(requestedPage);
    };
    if (!serviceWorkerBound) {
      serviceWorkerBound = true;
      navigator.serviceWorker.addEventListener("message", onWorkerMessage);
      window.addEventListener("message", onWorkerMessage);
    }

    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    if (!session?.user?.id || !usesDatabase() || !supabaseClient) return;
    if (!("PushManager" in window)) return;

    const vapidPublic = (window.HUMANA_CONFIG || {}).VAPID_PUBLIC_KEY || "";
    if (!vapidPublic) return;

    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidPublic)
      });
    }

    const raw = subscription.toJSON();
    if (!raw?.keys?.p256dh || !raw?.keys?.auth) return;

    await supabaseClient.from("push_subscriptions").upsert({
      user_id: session.user.id,
      endpoint: raw.endpoint,
      p256dh: raw.keys.p256dh,
      auth: raw.keys.auth,
      user_agent: "web",
      last_seen_at: new Date().toISOString()
    }, { onConflict: "endpoint" });
  } catch (error) {
    console.warn("[humana] push subscription failed", error);
  }
}

function stopLateReminderWatcher() {
  if (lateReminderWatcher) {
    clearInterval(lateReminderWatcher);
    lateReminderWatcher = null;
  }
  closeLateReminderPopup();
}

function getClockStatusCopy() {
  const { isWorking, onBreak } = getClockState();
  const hasToday = getTodayPunches().length > 0;

  if (onBreak) {
    return {
      title: "Pause déjeuner",
      hint: "Votre pause est enregistrée. Cliquez sur « Reprise après déjeuner » pour continuer.",
      tone: "break",
      homeLine: "En pause déjeuner"
    };
  }

  if (isWorking) {
    const status = workStatusDef(getCurrentWorkStatus());
    const inProduction = status.value === "production";
    return {
      title: inProduction ? "Vous êtes en production" : `Vous êtes en ${status.label.toLowerCase()}`,
      hint: inProduction
        ? "Le statut Production a commencé à l'arrivée. Il s'arrête lorsque vous cliquez sur « Je pars »."
        : "Vous pouvez revenir en Production à tout moment, jusqu'à la fin de service.",
      tone: "in",
      homeLine: inProduction ? "Vous êtes en production" : `En ${status.label.toLowerCase()}`
    };
  }

  if (hasToday) {
    return {
      title: "Hors poste",
      hint: "Votre présence du jour est enregistrée.",
      tone: "done",
      homeLine: "Présence enregistrée aujourd'hui"
    };
  }

  return {
    title: "Présence non indiquée",
    hint: "Un clic pour signaler votre arrivée.",
    tone: "out",
    homeLine: "Votre présence n'est pas encore indiquée aujourd'hui"
  };
}

function renderClockActions() {
  const { isWorking, onBreak, isOut } = getClockState();

  if (isOut) {
    return `
      <div class="clock-actions">
        <button type="button" id="clock-toggle" class="clock-button in">J'arrive</button>
        <button type="button" class="clock-button break-start" disabled aria-disabled="true" title="Indiquez d'abord votre arrivée">Pause déjeuner</button>
      </div>`;
  }

  if (onBreak) {
    return `
      <div class="clock-actions">
        <button type="button" id="break-toggle" class="clock-button break-end">Reprise après déjeuner</button>
        <button type="button" class="clock-button out clock-button-secondary" disabled aria-disabled="true" title="Terminez d'abord votre pause déjeuner">Je pars</button>
      </div>`;
  }

  return `
    <div class="clock-actions">
      <button type="button" id="break-toggle" class="clock-button break-start">Pause déjeuner</button>
      <button type="button" id="clock-toggle" class="clock-button out">Je pars</button>
    </div>`;
}

function renderClockStatus(clockStatus, extraClass = "") {
  return `
    <div class="clock-status ${extraClass} ${clockStatus.tone}" role="status" aria-live="polite">
      <span class="clock-status-dot" aria-hidden="true"></span>
      <div class="clock-status-body">
        <strong>${clockStatus.title}</strong>
        <span>${clockStatus.hint}</span>
      </div>
    </div>`;
}

function profileMatchesSearch(profile, query) {
  if (!query) return true;
  const normalize = (value) => String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  const haystack = normalize(`${profile.full_name} ${profile.email} ${profile.matricule} ${profile.job_title} ${profile.job_family} ${profile.division_name} ${profile.department} ${profile.role}`);
  return haystack.includes(normalize(query));
}

function filterOrgTree(nodes, query) {
  if (!query) return nodes;

  const visit = (node) => {
    if (profileMatchesSearch(node, query)) return node;
    const children = node.children.map(visit).filter(Boolean);
    if (!children.length) return null;
    return { ...node, children };
  };

  return nodes.map(visit).filter(Boolean);
}

function countOrgNodes(nodes) {
  return nodes.reduce((total, node) => total + 1 + countOrgNodes(node.children), 0);
}

function buildDemoPayslips() {
  const items = [];
  const now = new Date();
  for (let index = 1; index <= 6; index += 1) {
    const date = new Date(now.getFullYear(), now.getMonth() - index, 1);
    items.push({
      id: `demo-${index}`,
      period_label: date.toLocaleDateString("fr-FR", { month: "long", year: "numeric" }),
      period_year: date.getFullYear(),
      period_month: date.getMonth() + 1,
      file_url: "#",
      published_at: date.toISOString()
    });
  }
  return items;
}

const demoHrDocuments = [
  { id: "d1", title: "Règlement intérieur", description: "Version 2026", category: "Politique", file_url: "#", file_name: "reglement-interieur.pdf", published_at: "2026-01-15" },
  { id: "d2", title: "Charte du télétravail", description: "Politique hybride", category: "Politique", file_url: "#", file_name: "charte-teletravail.pdf", published_at: "2026-02-01" },
  { id: "d3", title: "Guide des congés", description: "CP, RTT et absences", category: "Congés", file_url: "#", file_name: "guide-conges.pdf", published_at: "2026-02-10" },
  { id: "d4", title: "Note de service Q1", description: "Actualités RH", category: "Communication", file_url: "#", file_name: "note-service-q1.pdf", published_at: "2026-03-01" }
];
const demoHrDocumentBlobs = new Map();

function canSeeVisibility(visibility) {
  const vis = String(visibility || "all");
  if (vis === "admins") return isAdmin();
  if (vis === "managers") {
    return hasOrgWideAccess() || appData.profile?.role === "manager" || hasDirectReports();
  }
  return true;
}

function canSeeHrDocument(doc) {
  if (isAdmin() || canShareHrDocuments()) return true;
  return canSeeVisibility(doc?.visibility);
}

function getHrDocuments() {
  const docs = usesDatabase()
    ? (appData.hrDocuments || [])
    : loadStore("hrDocuments", demoHrDocuments);
  return docs.filter(canSeeHrDocument);
}

function getPrivateStoragePath(fileRecord) {
  const storedPath = String(fileRecord?.storage_path || "").trim();
  if (storedPath) return storedPath;

  const legacyUrl = String(fileRecord?.file_url || "").trim();
  if (!legacyUrl) return "";
  const markers = [
    `/object/public/${HR_DOCUMENTS_BUCKET}/`,
    `/object/sign/${HR_DOCUMENTS_BUCKET}/`
  ];
  const marker = markers.find((candidate) => legacyUrl.includes(candidate));
  if (!marker) return "";

  const encodedPath = legacyUrl.split(marker)[1]?.split("?")[0] || "";
  try {
    return decodeURIComponent(encodedPath);
  } catch {
    return encodedPath;
  }
}

async function createPrivateFileUrl(fileRecord) {
  const storagePath = getPrivateStoragePath(fileRecord);
  if (!storagePath) {
    throw new Error("Chemin du fichier introuvable. Renseignez storage_path pour cet ancien document.");
  }
  const { data, error } = await supabaseClient.storage
    .from(HR_DOCUMENTS_BUCKET)
    .createSignedUrl(storagePath, PRIVATE_FILE_URL_TTL_SECONDS);
  if (error) throw error;
  if (!data?.signedUrl) throw new Error("Impossible de générer le lien temporaire.");
  return data.signedUrl;
}

function hrDocumentFileName(fileRecord) {
  const stored = String(fileRecord?.file_name || "").trim();
  if (stored) return stored;
  const path = String(fileRecord?.storage_path || "");
  const base = path.split("/").pop() || "";
  return base || `${sanitizeFileName(fileRecord?.title || "document")}.pdf`;
}

function isPdfDocument(fileRecord, blob) {
  const type = String(blob?.type || "").toLowerCase();
  if (type.includes("pdf")) return true;
  return /\.pdf$/i.test(hrDocumentFileName(fileRecord));
}

function demoPdfBlob(title) {
  const label = String(title || "Document Daylyx").replace(/[()\\]/g, " ").slice(0, 80);
  const stream = `BT /F1 18 Tf 72 720 Td (${label}) Tj ET`;
  const objects = [
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n",
    `4 0 obj << /Length ${stream.length} >> stream\n${stream}\nendstream endobj\n`,
    "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n"
  ];
  let body = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object) => {
    offsets.push(body.length);
    body += object;
  });
  const xref = body.length;
  body += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}`;
  body += `trailer << /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new Blob([body], { type: "application/pdf" });
}

function apiStorageUrl(storagePath) {
  const base = String(window.HUMANA_CONFIG?.API_URL || "").replace(/\/$/, "");
  return `${base}/api/storage/${HR_DOCUMENTS_BUCKET}?path=${encodeURIComponent(storagePath)}`;
}

async function fetchPrivateFileBlob(fileRecord) {
  if (!usesDatabase()) {
    const stored = demoHrDocumentBlobs.get(String(fileRecord?.id || ""));
    if (stored) return stored;
    return demoPdfBlob(fileRecord?.title || "Document");
  }
  const storagePath = getPrivateStoragePath(fileRecord);
  if (!storagePath) {
    throw new Error("Chemin du fichier introuvable. Renseignez storage_path pour cet ancien document.");
  }
  const response = await fetch(apiStorageUrl(storagePath), { credentials: "include" });
  if (!response.ok) {
    let message = "Impossible d'ouvrir le fichier.";
    try {
      const json = await response.json();
      message = json?.error?.message || message;
    } catch (_) { /* réponse non JSON */ }
    throw new Error(message);
  }
  const blob = await response.blob();
  if (isPdfDocument(fileRecord, blob) && blob.type !== "application/pdf") {
    return new Blob([blob], { type: "application/pdf" });
  }
  return blob;
}

function closeHrDocumentPreview() {
  const current = appData.documentPreview;
  if (current?.url) URL.revokeObjectURL(current.url);
  appData.documentPreview = null;
}

function downloadBlobFile(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName || "document";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function openHrDocument(fileRecord) {
  const blob = await fetchPrivateFileBlob(fileRecord);
  if (isPdfDocument(fileRecord, blob) || String(blob.type || "").startsWith("image/")) {
    closeHrDocumentPreview();
    appData.documentPreview = {
      id: fileRecord.id,
      title: fileRecord.title || hrDocumentFileName(fileRecord),
      url: URL.createObjectURL(blob),
      kind: isPdfDocument(fileRecord, blob) ? "pdf" : "image"
    };
    currentPage = "documents";
    renderApp();
    return;
  }
  downloadBlobFile(blob, hrDocumentFileName(fileRecord));
}

function privateFileLinkAttributes(kind, fileRecord) {
  if (!usesDatabase()) {
    const url = String(fileRecord?.file_url || "#");
    return `href="${escapeHtml(/^https?:\/\//i.test(url) ? url : "#")}"`;
  }
  return `href="#" data-private-file-kind="${kind}" data-private-file-id="${escapeHtml(fileRecord?.id || "")}"`;
}

function sanitizeFileName(name) {
  return String(name || "document")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/_+/g, "_")
    .slice(0, 80) || "document";
}

async function uploadEventPosterFile(file) {
  if (!EVENT_POSTER_ACCEPTED_TYPES.includes(file.type)) {
    throw new Error("Format d'affiche non supporté (JPG, PNG, WEBP ou GIF).");
  }
  if (file.size > EVENT_POSTER_MAX_BYTES) {
    throw new Error("L'affiche dépasse 5 Mo. Compressez l'image avant l'upload.");
  }
  const safeName = sanitizeFileName(file.name);
  const storagePath = `posters/${Date.now()}-${safeName}`;
  const { error } = await supabaseClient.storage
    .from(EVENT_POSTERS_BUCKET)
    .upload(storagePath, file, {
      cacheControl: "3600",
      upsert: false,
      contentType: file.type || "image/jpeg"
    });
  if (error) throw error;
  const { data } = supabaseClient.storage
    .from(EVENT_POSTERS_BUCKET)
    .getPublicUrl(storagePath);
  return { storagePath, publicUrl: data?.publicUrl || "" };
}

async function deleteEventPosterFile(storagePath) {
  if (!storagePath) return;
  try {
    await supabaseClient.storage.from(EVENT_POSTERS_BUCKET).remove([storagePath]);
  } catch (error) {
    console.warn("[humana] event poster cleanup failed", error);
  }
}

const HR_DOCUMENT_ACCEPTED_TYPES = [
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "text/plain",
  "text/csv"
];
const PAYSLIP_MAX_BYTES = 10 * 1024 * 1024;
const PAYSLIP_ACCEPTED_TYPES = ["application/pdf"];

function assertUploadAllowed(file, { types, maxBytes, label }) {
  if (!file || typeof file.size !== "number") {
    throw new Error(`${label} : fichier invalide.`);
  }
  if (file.size <= 0) {
    throw new Error(`${label} : fichier vide.`);
  }
  if (file.size > maxBytes) {
    const mb = Math.round(maxBytes / (1024 * 1024));
    throw new Error(`${label} : fichier trop volumineux (max ${mb} Mo).`);
  }
  if (types && types.length && !types.includes(file.type)) {
    throw new Error(`${label} : format non autorisé.`);
  }
}

async function uploadHrDocumentFile(file) {
  assertUploadAllowed(file, {
    types: HR_DOCUMENT_ACCEPTED_TYPES,
    maxBytes: HR_DOCUMENT_MAX_BYTES,
    label: "Document RH"
  });
  const safeName = sanitizeFileName(file.name);
  const storagePath = `docs/${Date.now()}-${safeName}`;
  const { error } = await supabaseClient.storage
    .from(HR_DOCUMENTS_BUCKET)
    .upload(storagePath, file, {
      cacheControl: "3600",
      upsert: false,
      contentType: file.type || "application/octet-stream"
    });
  if (error) throw error;
  return { storagePath };
}

async function uploadPayslipFile(file, userId) {
  assertUploadAllowed(file, {
    types: PAYSLIP_ACCEPTED_TYPES,
    maxBytes: PAYSLIP_MAX_BYTES,
    label: "Bulletin de paie"
  });
  const safeName = sanitizeFileName(file.name);
  const storagePath = `payslips/${userId}/${Date.now()}-${safeName}`;
  const { error } = await supabaseClient.storage
    .from(HR_DOCUMENTS_BUCKET)
    .upload(storagePath, file, {
      cacheControl: "3600",
      upsert: false,
      contentType: file.type || "application/pdf"
    });
  if (error) throw error;
  return { storagePath };
}

function getPayslips() {
  if (usesDatabase()) return appData.payslips || [];
  return loadStore("payslips", buildDemoPayslips());
}

function homeBalanceSummary(balance) {
  const usedPercent = balance.total ? Math.min(100, Math.round(((balance.used + balance.pending) / balance.total) * 100)) : 0;
  return `
    <div class="home-balance-item">
      <div class="home-balance-head">
        <span>${balance.label}</span>
        <strong>${balance.remaining} j</strong>
      </div>
      <div class="balance-track"><i ${pctProps({ w: usedPercent })}></i></div>
      <small>${balance.used} j utilises · ${balance.pending} j en attente</small>
    </div>`;
}

function dayGreeting() {
  const hour = new Date().getHours();
  if (hour < 12) return "Bonjour";
  if (hour < 18) return "Bon après-midi";
  return "Bonsoir";
}

/* homePage() moved to pages/home.js */

function punchClockOnDay(dayKey, kind) {
  const rows = getPunches().filter((punch) => (punchWorkDayKey(punch) || companyDateKey(punch.time)) === dayKey);
  const punch = pickPunchOfKind(rows, kind);
  return punch ? formatTime(punch.time) : "";
}

function ownDelayChoices() {
  const userId = session?.user?.id;
  const profile = appData.profile;
  if (!userId || !profile) return [];
  const end = companyDateKey();
  const startDate = parseLocalDate(end);
  if (Number.isNaN(startDate.getTime())) return [];
  startDate.setDate(startDate.getDate() - OWN_PUNCH_DAYS);
  const punches = getPunches().map((punch) => ({
    user_id: userId,
    punch_type: punch.type || punch.punch_type,
    punched_at: punch.time || punch.punched_at
  }));
  return summarizeTeamPunchesByDay(punches, toDateKey(startDate), end)
    .map((row) => {
      const stats = analyzeWorkedDay({ ...row, userId }, profile);
      const kinds = [];
      if (stats.startDelayMin > 0 && !delayKindReviewed(userId, row.dayKey, "start")) {
        kinds.push({ kind: "start", delayMin: stats.startDelayMin });
      }
      if (stats.lunchDelayMin > 0 && !delayKindReviewed(userId, row.dayKey, "lunch")) {
        kinds.push({ kind: "lunch", delayMin: stats.lunchDelayMin });
      }
      return kinds.map((item) => {
        const times = delayInboxTimes({ ...row, userId }, stats, item.kind);
        return {
          dayKey: row.dayKey,
          kind: item.kind,
          delayMin: item.delayMin,
          planned: times.planned,
          actual: times.actual,
          requested: Boolean(delayCorrectionForDay(userId, row.dayKey, item.kind) && correctionStillPending(delayCorrectionForDay(userId, row.dayKey, item.kind)))
        };
      });
    })
    .flat()
    .filter(Boolean);
}

function ownDelayOptionsHtml(punchKind = "in") {
  const delayKind = delayKindFromPunchKind(punchKind) || "start";
  const choices = ownDelayChoices().filter((item) => item.kind === delayKind);
  if (!choices.length) return `<option value="">Aucun retard à rectifier</option>`;
  return [
    `<option value="">Choisir un retard</option>`,
    ...choices.map((item) => {
      const when = item.kind === "lunch"
        ? `reprise prévue ${item.planned || "—"} · reprise ${item.actual || "—"}`
        : `prévu ${item.planned || "—"} · arrivée ${item.actual || "—"}`;
      const label = `${formatDate(item.dayKey)} · ${delayKindLabel(item.kind)} · ${item.delayMin} min · ${when}${item.requested ? " · demande déjà envoyée" : ""}`;
      return `<option value="${escapeHtml(item.dayKey)}"${item.requested ? " disabled" : ""}>${escapeHtml(label)}</option>`;
    })
  ].join("");
}

function punchCorrectionContextText(dayKey, kind, requested) {
  const shift = getActiveShift(appData.profile, dayKey || toDateKey(new Date()));
  const asked = String(requested || "").trim();
  const shown = (value) => value || "—";
  if (kind === "in") {
    return shift.flexArrival
      ? `Arrivée possible de ${shown(shift.start)} à ${shown(shiftArrivalLimit(shift))}. Heure de connexion : ${shown(punchClockOnDay(dayKey, "in"))}.`
      : `Heure prévue : ${shown(shift.start)}. Heure de connexion : ${shown(punchClockOnDay(dayKey, "in"))}.`;
  }
  if (kind === "out") {
    return `Heure prévue : ${shown(shift.end)}. Heure de sortie : ${shown(punchClockOnDay(dayKey, "out"))}.`;
  }
  return `Heure de départ : ${shown(punchClockOnDay(dayKey, "break_start"))}. Heure de reprise : ${shown(punchClockOnDay(dayKey, "break_end"))}. Heure demandée : ${shown(asked)}.`;
}

function time24Select(name, label, max, required = true, selected = "") {
  const options = [`<option value="" disabled${selected ? "" : " selected"}>${label}</option>`];
  for (let value = 0; value <= max; value += 1) {
    const text = String(value).padStart(2, "0");
    options.push(`<option value="${text}"${text === selected ? " selected" : ""}>${text}</option>`);
  }
  return `<select name="${name}" aria-label="${label}"${required ? " required" : ""}>${options.join("")}</select>`;
}

function requestedTimeValue(data) {
  const hour = String(data.get("hour") || "");
  const minute = String(data.get("minute") || "");
  if (!/^(?:[01]\d|2[0-3])$/.test(hour) || !/^[0-5]\d$/.test(minute)) return "";
  return `${hour}:${minute}`;
}

function renderGtaClockTools() {
  const used = correctionsThisMonth().length;
  const remaining = Math.max(0, PUNCH_CORRECTION_QUOTA - used);
  const today = toDateKey(new Date());
  const stats = analyzeWorkedDay({
    userId: session?.user?.id,
    dayKey: today,
    startTime: getTodayPunches().find((punch) => punch.type === "in")?.time,
    workedMs: computeWorkedHours(getPunches()).today,
    breakDurationMs: computeBreakDuration(getTodayPunches())
  }, appData.profile);
  return `
    <section class="hours-grid gta-hours-grid">
      ${hoursCard("Planifié", stats.plannedMs)}
      ${hoursCard("Manquant", stats.missingMs)}
      ${hoursCard("HS payables", stats.payableOtMs)}
    </section>
    <div class="feature-grid page-spacer">
      <article class="card form-card">
        ${cardHeading("Demande de correction")}
        <p class="hierarchy-meta">Quota : ${remaining}/${PUNCH_CORRECTION_QUOTA} demandes ce mois. Après validation du manager, l'heure d'entrée, de pause ou de sortie est réellement mise à jour (le retard EDS est recalculé).</p>
        <form id="punch-correction-form" class="feature-form">
          <label>Date <input type="date" name="date" value="${today}" required></label>
          <label>slot à rectifier
            <select name="punch_kind" required>
              ${PUNCH_KIND_OPTIONS.map((item) => `<option value="${item.value}">${item.label}</option>`).join("")}
            </select>
          </label>
          <label id="punch-delay-wrap">Retard à rectifier
            <select name="delay_day" id="punch-delay-day">${ownDelayOptionsHtml("in")}</select>
          </label>
          <p id="punch-correction-context" class="hierarchy-meta"></p>
          <label>Heure demandée
            <span class="time-24">
              ${time24Select("hour", "Heure", 23)}
              <span aria-hidden="true">:</span>
              ${time24Select("minute", "Minute", 59)}
            </span>
          </label>
          <label>Motif <textarea name="reason" rows="2" maxlength="400" required placeholder="commentaire..."></textarea></label>
          <button type="submit" class="primary" ${remaining ? "" : "disabled"}>Signaler l'anomalie</button>
        </form>
      </article>
      <article class="card form-card">
        ${cardHeading("Heures supplémentaires")}
        <p class="hierarchy-meta">La validation des heures supplémentaires est temporairement indisponible.</p>
        <form id="overtime-form" class="feature-form">
          <label>Date <input type="date" name="date" value="${today}" disabled></label>
          <label>Heures <input type="number" name="hours" min="0.5" step="0.5" value="1" disabled></label>
          <label>Motif <textarea name="reason" rows="2" disabled></textarea></label>
          <button type="submit" class="primary" disabled>Demander validation</button>
        </form>
      </article>
      <!-- Feuille de temps retirée — statut déplacé dans la topbar -->
    </div>
    ${renderGtaOwnLists()}`;
}

function renderGtaStatusRows(items, emptyLabel, extraCell) {
  const rows = items;
  if (!rows.length) {
    return `<tr><td colspan="5" class="empty-cell">${emptyLabel}</td></tr>`;
  }
  return rows.map((item) => `
    <tr>
      <td>${escapeHtml(profileById(gtaItemUserId(item))?.full_name || getUserName())}</td>
      <td>${formatDate(gtaItemDate(item))}</td>
      <td>${escapeHtml(extraCell(item))}</td>
      <td>${badge(item.status)}</td>
      <td>${item._kind !== "overtime" && canManageGtaItem(item) && String(item.status || "").toLowerCase().includes("valider")
        ? `<button type="button" class="primary gta-approve" data-gta-kind="${item._kind}" data-gta-id="${item.id}">Valider</button>
           <button type="button" class="outline-button gta-reject" data-gta-kind="${item._kind}" data-gta-id="${item.id}">Refuser</button>`
        : ""}</td>
    </tr>`).join("");
}

function withGtaKind(list, kind) {
  return (list || []).map((item) => ({ ...item, _kind: kind }));
}

function renderGtaOwnLists() {
  const mine = (list) => (list || []).filter((item) => gtaItemUserId(item) === session?.user?.id);
  const rows = [
              ...mine(getPunchCorrections()).map((item) => ({ kind: formatPunchKind(item.punch_kind || item.punchKind || "in"), date: gtaItemDate(item), detail: `${item.time || item.requested_time || ""} — ${item.reason || ""}`, status: item.status })),
    ...mine(getOvertimeRequests()).map((item) => ({ kind: "Heures supp.", date: gtaItemDate(item), detail: `${item.hours || 0} h`, status: item.status })),
    ...mine(getActivityEntries()).map((item) => ({ kind: "Activite", date: gtaItemDate(item), detail: item.category || item.comment || "", status: item.status }))
  ];
  const filtered = filterTableRows("gta-own", rows, (row) => [row.kind, row.date, row.detail, row.status].join(" "));
  const page = paginateList("gta-own", filtered);
  return `
    <article class="card table-card page-spacer">
      <div class="toolbar"><h3>Mes demandes GTA</h3></div>
      ${tableSearchBar("gta-own", "Type, date, motif…")}
      <div class="table-wrap">
        <table>
          <thead><tr><th>Type</th><th>Date</th><th>Détail</th><th>Statut</th></tr></thead>
          <tbody>
            ${page.items.length
              ? page.items.map((row) => `
                <tr>
                  <td>${escapeHtml(row.kind)}</td>
                  <td>${formatDate(row.date)}</td>
                  <td>${escapeHtml(row.detail)}</td>
                  <td>${badge(row.status)}</td>
                </tr>`).join("")
              : `<tr><td colspan="4" class="empty-cell">${searchMissText("gta-own", "Aucune demande de correction, d'heures supplémentaires ou d'activité.")}</td></tr>`}
          </tbody>
        </table>
      </div>
      ${renderTablePager(page)}
    </article>`;
}

function renderGtaTeamInbox() {
  if (!canViewTeamPunches() && !isAdmin()) return "";
  const pending = [
    ...withGtaKind(pendingGtaItems(getPunchCorrections()), "corrections"),
    ...withGtaKind(pendingGtaItems(getOvertimeRequests()), "overtime"),
    ...withGtaKind(pendingGtaItems(getActivityEntries()), "activity")
  ].filter(canManageGtaItem);
  if (!pending.length) return "";
  const filtered = filterTableRows("gta-inbox", pending, (item) => [
    profileSearchText(profileById(gtaItemUserId(item))),
    gtaItemDate(item),
    item.reason,
    item.status,
    item.category
  ].join(" "));
  const page = paginateList("gta-inbox", filtered);
  return `
    <article class="card table-card page-spacer" data-guide="eds-inbox">
      <div class="toolbar"><h3>Validations GTA</h3></div>
      ${tableSearchBar("gta-inbox")}
      <p class="hierarchy-meta">Demandes de correction, heures supplémentaires et feuilles de temps.</p>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Collaborateur</th><th>Date</th><th>Demande</th><th>Statut</th><th></th></tr></thead>
          <tbody>
            ${renderGtaStatusRows(page.items, searchMissText("gta-inbox", "Aucune demande à valider."), (item) => {
              if (item._kind === "corrections") return `${formatPunchKind(item.punch_kind || item.punchKind)} ${item.time || item.requested_time || ""} — ${item.reason || ""}`;
              if (item._kind === "overtime") return `HS ${item.hours || 0} h — ${item.reason || ""}`;
              return `${item.category || "Activite"} · ${item.hours || 0} h`;
            })}
          </tbody>
        </table>
      </div>
      ${renderTablePager(page)}
    </article>`;
}

/* pointeusePage() moved to pages/pointeuse.js */

function canViewJournalTeam() {
  return hasOrgWideAccess() || hasDirectReports();
}

function getJournalProfiles() {
  if (hasOrgWideAccess()) return getTeamPunchProfiles("all");
  const vacationLead = isPlanningVacationLead();
  if (vacationLead || hasDirectReports()) {
    const self = profileById(session?.user?.id);
    const seen = new Set();
    const vacation = vacationLead ? getTeamPunchProfiles("all") : [];
    return [self, ...vacation, ...getDescendantProfiles()].filter((profile) => {
      if (!profile?.id || seen.has(profile.id)) return false;
      seen.add(profile.id);
      return true;
    });
  }
  const self = appData.profile || profileById(session?.user?.id);
  return self ? [self] : [];
}

function shiftDateKey(dateStr, days) {
  const date = parseLocalDate(dateStr);
  date.setDate(date.getDate() + days);
  return toDateKey(date);
}

function mapPunchToJournalRow(row, fallbackUserId) {
  const userId = row.user_id || row.userId || fallbackUserId;
  const type = row.punch_type || row.type;
  const time = row.punched_at || row.time;
  const profile = row.profiles || profileById(userId);
  return {
    id: row.id || `local-${userId}-${time}-${type}`,
    user_id: userId,
    punch_type: type,
    punched_at: time,
    work_location: row.work_location || row.workLocation || null,
    connection_method: row.connection_method || row.method || null,
    operating_system: row.operating_system || row.os || null,
    browser_application: row.browser_application || row.browser || null,
    ip_address: row.ip_address || row.ip || null,
    network_type: row.network_type || row.network || null,
    disconnect_reason: row.disconnect_reason || null,
    profiles: profile ? { full_name: profile.full_name, email: profile.email } : row.profiles
  };
}

function buildSeedJournalRows(userId) {
  const profile = profileById(userId) || appData.profile || {};
  const meta = parseClientEnvironment();
  const now = Date.now();
  const rows = [];
  const samples = [
    { daysAgo: 0, inHour: 8, inMin: 42, outHour: null, location: "onsite", statusOpen: true },
    { daysAgo: 1, inHour: 9, inMin: 5, outHour: 18, outMin: 12, location: "onsite" },
    { daysAgo: 2, inHour: 8, inMin: 57, outHour: 17, outMin: 48, location: "remote" },
    { daysAgo: 3, inHour: 9, inMin: 14, outHour: 18, outMin: 3, location: "onsite", autoOut: true }
  ];

  samples.forEach((sample, index) => {
    const day = new Date(now);
    day.setDate(day.getDate() - sample.daysAgo);
    const inTime = new Date(day);
    inTime.setHours(sample.inHour, sample.inMin, 12 + index, 0);
    const inId = `SESDEMO${index}IN`;
    rows.push({
      id: inId,
      user_id: userId,
      punch_type: "in",
      punched_at: inTime.toISOString(),
      work_location: sample.location,
      connection_method: meta.method,
      operating_system: null,
      browser_application: null,
      ip_address: null,
      network_type: null,
      profiles: { full_name: profile.full_name || getUserName(), email: profile.email || "" }
    });
    if (sample.statusOpen) return;
    const outTime = new Date(day);
    outTime.setHours(sample.outHour, sample.outMin || 0, 40, 0);
    rows.push({
      id: `SESDEMO${index}OUT`,
      user_id: userId,
      punch_type: "out",
      punched_at: outTime.toISOString(),
      disconnect_reason: sample.autoOut ? "Déconnexion automatique" : "Sortie manuelle",
      profiles: { full_name: profile.full_name || getUserName(), email: profile.email || "" }
    });
  });
  return rows;
}

function getJournalPunchSource() {
  const userId = session?.user?.id || "demo-user";
  if (!usesDatabase()) {
    const local = loadStore("punches", []).map((punch) => mapPunchToJournalRow(punch, userId));
    return local.length ? local : buildSeedJournalRows(userId);
  }
  const source = journalPunchesInitialLoadDone
    ? (appData.journalPunches || [])
    : (appData.punches || []);
  return source.map((row) => mapPunchToJournalRow(row, row.user_id || userId));
}

function makeSessionId(inRow) {
  const raw = String(inRow.id || `${inRow.user_id}-${inRow.punched_at}`).replace(/-/g, "").toUpperCase();
  const token = raw.slice(0, 12) || String(Date.now());
  return token.startsWith("SES") ? token : `SES-${token}`;
}

function displayOrDash(value) {
  const text = String(value ?? "").trim();
  return text ? text : "—";
}

function finalizeJournalSession(open, outRow) {
  const profile = profileById(open.userId) || open.inRow.profiles || appData.profile || {};
  const inTime = open.inRow.punched_at;
  const outTime = outRow?.punched_at || null;
  const profileForShift = profileById(open.userId) || open.inRow.profiles || appData.profile || {};
  const rawEndMs = outTime ? new Date(outTime).getTime() : Date.now();
  const countedEndMs = forgottenSessionEndMs(new Date(inTime).getTime(), rawEndMs, profileForShift);
  const durationMs = countedEndMs - new Date(inTime).getTime();
  const storedReason = outRow?.disconnect_reason || "";
  const autoOut = Boolean(outTime) && storedReason.toLowerCase().includes("automat");
  const displayOut = outTime;
  const status = outTime ? "Déconnecté" : "Connecté";
  const reason = !outTime ? "—" : (autoOut ? "Déconnexion automatique" : (storedReason || "Sortie manuelle"));
  const locationValue = open.inRow.work_location;
  return {
    sessionId: makeSessionId(open.inRow),
    matricule: displayOrDash(getProfileMatricule(open.userId)),
    name: profile.full_name || "Collaborateur",
    bu: displayOrDash(profile.division_name),
    vacation: displayOrDash(vacationCodesLabel(profile)),
    connectedAt: inTime,
    disconnectedAt: displayOut,
    dateIn: formatDate(inTime),
    timeIn: formatTimeSeconds(inTime),
    dateOut: displayOut ? formatDate(displayOut) : "—",
    timeOut: displayOut ? (isMidnightAutoOut({ ...outRow, type: "out", time: displayOut, punched_at: displayOut }) ? "00:00:00" : formatTimeSeconds(displayOut)) : "—",
    duration: formatDuration(durationMs),
    durationMs,
    method: displayOrDash(open.inRow.connection_method),
    os: displayOrDash(open.inRow.operating_system),
    browser: displayOrDash(open.inRow.browser_application),
    ip: displayOrDash(open.inRow.ip_address),
    network: displayOrDash(open.inRow.network_type),
    location: locationValue ? workLocationLabel(locationValue) : "—",
    status,
    reason,
    userId: open.userId
  };
}

function buildPunchSessions(punchRows) {
  const byUser = new Map();
  punchRows.forEach((row) => {
    if (!row?.user_id || !row.punched_at) return;
    if (!byUser.has(row.user_id)) byUser.set(row.user_id, []);
    byUser.get(row.user_id).push(row);
  });

  const sessions = [];
  byUser.forEach((rows, userId) => {
    const sorted = [...rows].sort((a, b) => new Date(a.punched_at) - new Date(b.punched_at));
    let open = null;
    sorted.forEach((row) => {
      if (row.punch_type === "in") {
        if (open) {
          const openDay = companyDateKey(open.inRow.punched_at);
          const nextDay = companyDateKey(row.punched_at);
          if (openDay && nextDay && openDay === nextDay) return;
          sessions.push(finalizeJournalSession(open, null));
        }
        open = { inRow: row, userId };
        return;
      }
      if (row.punch_type === "out" && open) {
        sessions.push(finalizeJournalSession(open, row));
        open = null;
      }
    });
    if (open) sessions.push(finalizeJournalSession(open, null));
  });
  return sessions;
}

function getJournalRange() {
  return journalFilters.start && journalFilters.end
    ? journalFilters
    : getDefaultTeamPunchRange();
}

function getUnfilteredJournalSessions() {
  const range = getJournalRange();
  return buildPunchSessions(getJournalPunchSource()).filter((session) => {
    const dayKey = toDateKey(new Date(session.connectedAt));
    if (dayKey < range.start || dayKey > range.end) return false;
    if (journalFilters.userId && session.userId !== journalFilters.userId) return false;
    return true;
  });
}

function getJournalSessions() {
  const query = (journalFilters.query || "").trim().toLowerCase();
  let sessions = getUnfilteredJournalSessions();

  if (query) {
    sessions = sessions.filter((session) => JOURNAL_COLUMNS.some((column) =>
      String(session[column.key] || "").toLowerCase().includes(query)
    ));
  }

  Object.entries(journalColumnFilters).forEach(([key, value]) => {
    if (!value) return;
    sessions = sessions.filter((session) => String(session[key] || "") === value);
  });

  const dir = journalSort.dir === "asc" ? 1 : -1;
  const key = journalSort.key || "dateIn";
  sessions.sort((a, b) => {
    if (key === "connectedAt" || key === "dateIn" || key === "timeIn") {
      const aTime = a.connectedAt ? new Date(a.connectedAt).getTime() : 0;
      const bTime = b.connectedAt ? new Date(b.connectedAt).getTime() : 0;
      return (aTime - bTime) * dir;
    }
    if (key === "disconnectedAt" || key === "dateOut" || key === "timeOut") {
      const aTime = a.disconnectedAt ? new Date(a.disconnectedAt).getTime() : 0;
      const bTime = b.disconnectedAt ? new Date(b.disconnectedAt).getTime() : 0;
      return (aTime - bTime) * dir;
    }
    if (key === "duration") return ((a.durationMs || 0) - (b.durationMs || 0)) * dir;
    return String(a[key] || "").localeCompare(String(b[key] || ""), "fr", { numeric: true }) * dir;
  });
  return sessions;
}

function journalColumnSortDir(columnKey) {
  const key = journalSort.key === "connectedAt" ? "dateIn"
    : journalSort.key === "disconnectedAt" ? "dateOut"
    : journalSort.key;
  return key === columnKey ? journalSort.dir : "";
}

function renderTableSortArrow(dir) {
  const state = dir === "asc" || dir === "desc" ? ` is-${dir}` : "";
  return `<span class="table-sort-arrow${state}" aria-hidden="true"></span>`;
}

const tableSortState = Object.create(null);

function tableSortDir(tableKey, column) {
  const sort = tableSortState[tableKey];
  return sort?.key === column ? sort.dir : "";
}

function renderSortableTh(label, column, tableKey, options = {}) {
  if (!label) return "<th></th>";
  const dir = tableSortDir(tableKey, column);
  const first = options.firstDir === "desc" ? "desc" : "asc";
  const page = options.pageKey || "";
  return `<th aria-sort="${dir === "asc" ? "ascending" : dir === "desc" ? "descending" : "none"}"><button type="button" class="table-sort-btn${dir ? ` is-sorted is-${dir}` : ""}" data-table-sort="${escapeHtml(tableKey)}" data-table-sort-col="${escapeHtml(column)}" data-table-sort-first="${first}" data-table-sort-page="${escapeHtml(page)}" title="Trier ${escapeHtml(label)}"><span>${escapeHtml(label)}</span>${renderTableSortArrow(dir)}</button></th>`;
}

function sortedTableRows(rows, tableKey, valueOf) {
  const sort = tableSortState[tableKey];
  const list = Array.isArray(rows) ? rows : [];
  if (!sort?.key) return list;
  const dir = sort.dir === "asc" ? 1 : -1;
  return [...list].sort((left, right) => {
    const a = valueOf(left, sort.key);
    const b = valueOf(right, sort.key);
    if (typeof a === "number" && typeof b === "number") return ((a || 0) - (b || 0)) * dir;
    return String(a ?? "").localeCompare(String(b ?? ""), "fr", { numeric: true }) * dir;
  });
}

function journalAuditSortValue(row, key) {
  if (key === "at") return row?.at ? new Date(row.at).getTime() : 0;
  if (key === "actor") return row?.actor_email || "";
  if (key === "target") return auditTargetText(row);
  if (key === "tab") return auditTabText(row);
  if (key === "kind") return auditKindText(row);
  if (key === "place") return AUDIT_PLACE[row?.action] || row?.action || "";
  if (key === "detail") return auditDetailText(row);
  return "";
}

function uniqueJournalValues(key) {
  return [...new Set(getUnfilteredJournalSessions().map((session) => String(session[key] || "—")))]
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b, "fr", { numeric: true }));
}

function auditProfileDetail(before, payload) {
  const labels = {
    role: "Rôle",
    manager_id: "Manager",
    shift_code: "Vacation",
    vacation_codes: "Vacations",
    holiday_calendar: "Jours fériés",
    telework_days: "Télétravail",
    module_access: "Droits des onglets"
  };
  const blank = (value) => (value === "" || value === undefined ? null : value);
  const shown = (key, value) => {
    if (value === null || value === undefined || value === "") return "—";
    if (key === "role") return (roleLabels[value] || value);
    return String(value);
  };
  const previous = (key) => {
    if (key === "module_access" && !before?.module_access) return moduleTemplateForRole(before?.role, before);
    if (key === "telework_days" && blank(before?.telework_days) === null) return effectiveTeleworkDays(before);
    return blank(before?.[key]);
  };
  const changes = Object.keys(labels)
    .filter((key) => Object.prototype.hasOwnProperty.call(payload || {}, key))
    .filter((key) => JSON.stringify(previous(key)) !== JSON.stringify(blank(payload[key])))
    .map((key) => (key === "module_access" || key === "manager_id"
      ? labels[key]
      : `${labels[key]} ${shown(key, previous(key))} → ${shown(key, payload[key])}`));
  return changes.join(", ");
}

function loadDemoAuditLog() {
  try {
    const raw = localStorage.getItem("humana_org_auditLog");
    const shared = raw ? JSON.parse(raw) : null;
    if (Array.isArray(shared) && shared.length) return shared;
  } catch (_) { /* ignore */ }
  const local = loadStore("auditLog", []);
  if (local.length) {
    try { localStorage.setItem("humana_org_auditLog", JSON.stringify(local)); } catch (_) { /* ignore */ }
  }
  return local;
}

function saveDemoAuditLog(rows) {
  localStorage.setItem("humana_org_auditLog", JSON.stringify(rows));
  saveStore("auditLog", rows);
}

function recordLocalAudit(action, detail, target = "", extra = {}) {
  if (usesDatabase()) return;
  const extraMeta = extra && typeof extra === "object" ? extra : {};
  const rows = [{
    id: `local-${Date.now()}`,
    at: new Date().toISOString(),
    actor_email: session?.user?.email || getUserName(),
    action,
    meta: { detail, target, tab: extraMeta.tab || currentTabLabel(), ...extraMeta }
  }, ...loadDemoAuditLog()].slice(0, 200);
  saveDemoAuditLog(rows);
  appData.auditLog = rows;
}

function journalAuditDay(value) {
  if (!value) return "";
  const parsed = value instanceof Date ? value : new Date(value);
  if (!Number.isNaN(parsed.getTime())) return companyDateKey(parsed);
  return String(value).slice(0, 10);
}

function journalAuditBound(day, endOfDay) {
  const offset = getCompanyOffsetMinutes();
  const sign = offset >= 0 ? "+" : "-";
  const abs = Math.abs(offset);
  const hh = String(Math.floor(abs / 60)).padStart(2, "0");
  const mm = String(abs % 60).padStart(2, "0");
  return `${day}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}${sign}${hh}:${mm}`;
}

const AUDIT_PLACE = {
  "role.change": "Rôle",
  "account.update": "Profil",
  "account.create": "Profil",
  "account.delete": "Profil",
  "account.import": "Import Core RH",
  "planning.change": "Planning",
  "settings.tabs": "Onglets",
  "settings.studio": "Studio créateur",
  "settings.canva": "Accès Canva",
  "settings.change": "Réglage",
  "payroll.import": "EDS",
  "leave.create": "Congé",
  "leave.decide": "Congé",
  "absence.justify": "Absence",
  "delay.review": "Retard",
  "punch.correct": "Pointage",
  "bank.write": "Coordonnées bancaires"
};

const AUDIT_TAB = {
  "role.change": "Administration",
  "account.update": "Administration",
  "account.create": "Administration",
  "account.delete": "Administration",
  "account.import": "Administration",
  "planning.change": "Planning",
  "settings.tabs": "Administration",
  "settings.studio": "Studio créateur",
  "settings.canva": "Administration",
  "settings.change": "Administration",
  "payroll.import": "Rapports EDS",
  "leave.create": "Congés",
  "leave.decide": "Congés",
  "absence.justify": "Congés",
  "delay.review": "Mon équipe",
  "punch.correct": "Mon équipe",
  "bank.write": "Informations bancaires",
  "export.eds": "Rapports EDS",
  "export.absences": "Rapports EDS",
  "export.delays": "Rapports EDS",
  "export.eds.template": "Rapports EDS",
  "export.team": "Mon équipe",
  "export.team.status": "Mon équipe",
  "export.planning": "Planning",
  "export.global.absences": "Rapport",
  "export.global.absenteeism": "Rapport",
  "export.journal": "Journal",
  "export.punches": "Mon Quotidien Atlas",
  "sftp.merged_export": "Administration"
};

const AUDIT_KIND = {
  "role.change": "Changement de rôle",
  "account.update": "Modification de profil",
  "account.create": "Création de compte",
  "account.delete": "Suppression de compte",
  "account.import": "Import Core RH",
  "planning.change": "Modification du planning",
  "settings.tabs": "Visibilité des onglets",
  "settings.studio": "Accès Studio créateur",
  "settings.canva": "Accès Canva",
  "settings.change": "Réglage",
  "payroll.import": "Import de paie",
  "leave.create": "Demande de congé",
  "leave.decide": "Décision de congé",
  "absence.justify": "Justification d'absence",
  "delay.review": "Revue de retard",
  "punch.correct": "Correction de pointage",
  "bank.write": "Coordonnées bancaires"
};

const AUDIT_EXPORT_FILE = {
  "export.eds": "eds",
  "export.absences": "absences",
  "export.delays": "retards",
  "export.eds.template": "modele-elements-paie.csv",
  "export.team": "pointages-equipe",
  "export.team.status": "statuts-equipe",
  "export.planning": "planning",
  "export.global.absences": "absences-retards",
  "export.global.absenteeism": "absenteisme",
  "export.journal": "journal",
  "export.punches": "historique-pointages",
  "sftp.merged_export": "core-rh-fusion"
};

function auditIsExport(row) {
  const action = String(row?.action || "");
  return action.startsWith("export.") || action === "sftp.merged_export";
}

const AUDIT_SETTING_TAB = {
  nav_visibility: "Administration",
  company_timezone: "Administration",
  gta_shifts: "Administration",
  ibi_operators: "Administration",
  studio_creators: "Studio créateur",
  eds_payroll: "Rapports EDS",
  plateau_plan: "Plateau",
  rnd_bu_calendar: "Planning"
};

const AUDIT_SETTING_KIND = {
  company_timezone: "Fuseau horaire",
  gta_shifts: "Horaires",
  plateau_plan: "Plan plateau",
  rnd_bu_calendar: "Calendrier R&D"
};

const AUDIT_SETTING_TARGET = {
  company_timezone: "Fuseau horaire",
  gta_shifts: "Horaires",
  plateau_plan: "Plan plateau",
  rnd_bu_calendar: "Calendrier R&D"
};

const AUDIT_SETTING_DETAIL = {
  nav_visibility: "Visibilité des onglets mise à jour",
  studio_creators: "Comptes Studio créateur mis à jour",
  ibi_operators: "Accès Canva mis à jour",
  eds_payroll: "Import des éléments de paie",
  company_timezone: "Fuseau horaire mis à jour",
  gta_shifts: "Horaires mis à jour",
  plateau_plan: "Plan plateau mis à jour",
  rnd_bu_calendar: "Calendrier R&D mis à jour"
};

function auditSettingKey(row) {
  const meta = row?.meta && typeof row.meta === "object" ? row.meta : {};
  if (meta.key) return String(meta.key);
  const detail = String(meta.detail || "");
  const match = detail.match(/rnd_bu_calendar|company_timezone|gta_shifts|plateau_plan|nav_visibility|studio_creators|ibi_operators|eds_payroll/);
  return match ? match[0] : "";
}

function auditGenericSettingDetail(detail, key) {
  const text = String(detail || "").trim();
  if (!key) return false;
  return text === `Réglage ${key}` || text === `Réglage ${key} mis à jour`;
}

function auditTabText(row) {
  const meta = row?.meta && typeof row.meta === "object" ? row.meta : {};
  if (meta.tab) return String(meta.tab);
  const key = auditSettingKey(row);
  if (key && AUDIT_SETTING_TAB[key]) return AUDIT_SETTING_TAB[key];
  return AUDIT_TAB[row?.action] || AUDIT_PLACE[row?.action] || "Application";
}

function auditKindText(row) {
  const meta = row?.meta && typeof row.meta === "object" ? row.meta : {};
  if (meta.kind) return meta.kind === "Export" ? "Export de fichier" : String(meta.kind);
  if (auditIsExport(row)) return "Export de fichier";
  const key = auditSettingKey(row);
  if (key && AUDIT_SETTING_KIND[key]) return AUDIT_SETTING_KIND[key];
  return AUDIT_KIND[row?.action] || "Modification";
}

function auditExportFileName(row) {
  const meta = row?.meta && typeof row.meta === "object" ? row.meta : {};
  if (meta.file) return String(meta.file);
  const stem = AUDIT_EXPORT_FILE[row?.action] || "export";
  if (stem.endsWith(".csv")) return stem;
  const start = String(meta.start || "").slice(0, 10);
  const end = String(meta.end || "").slice(0, 10);
  if (row?.action === "export.planning" && start) return `${stem}-${start.slice(0, 7)}.csv`;
  if (row?.action === "sftp.merged_export" && start) return `${stem}-${start}.csv`;
  if (start && end) return `${stem}_${start}_${end}.csv`;
  if (start) return `${stem}_${start}.csv`;
  return `${stem}.csv`;
}

function auditExportDetail(row) {
  const meta = row?.meta && typeof row.meta === "object" ? row.meta : {};
  const file = auditExportFileName(row);
  const count = Number(meta.count);
  const start = String(meta.start || "").slice(0, 10);
  const end = String(meta.end || "").slice(0, 10);
  const parts = [`Fichier ${file}`];
  if (Number.isFinite(count)) parts.push(`${count} ligne${count > 1 ? "s" : ""}`);
  if (start && end && start === end) parts.push(`le ${start}`);
  else if (start && end) parts.push(`du ${start} au ${end}`);
  else if (start) parts.push(`à partir du ${start}`);
  return parts.join(" · ");
}

function auditDetailText(row) {
  const meta = row?.meta && typeof row.meta === "object" ? row.meta : {};
  if (auditIsExport(row)) return auditExportDetail(row);
  const settingKey = auditSettingKey(row);
  if (settingKey && AUDIT_SETTING_DETAIL[settingKey] && (!meta.detail || auditGenericSettingDetail(meta.detail, settingKey))) {
    return AUDIT_SETTING_DETAIL[settingKey];
  }
  if (meta.detail) return String(meta.detail);
  if (Array.isArray(meta.fields) && meta.fields.length) return meta.fields.join(", ");
  if (row?.action === "role.change") {
    return `${meta.from ? (roleLabels[meta.from] || meta.from) : "—"} → ${meta.to ? (roleLabels[meta.to] || meta.to) : "—"}`;
  }
  if (meta.from || meta.to) return `${meta.from || "—"} → ${meta.to || "—"}`;
  if (row?.action === "planning.change") {
    const span = meta.from && meta.to ? `, du ${meta.from} au ${meta.to}` : "";
    const replaced = Number(meta.replaced) ? `, ${Number(meta.replaced)} remplacée(s)` : "";
    return `${Number(meta.imported) || 0} ligne(s)${span}${replaced}`;
  }
  if (row?.action === "account.import") {
    return `${Number(meta.created) || 0} créé(s), ${Number(meta.updated) || 0} mis à jour, ${Number(meta.managersLinked) || 0} manager(s) lié(s)`;
  }
  if (row?.action === "account.create") return "Compte créé";
  if (row?.action === "account.delete") return "Compte supprimé";
  if (row?.action === "settings.tabs") return "Visibilité des onglets mise à jour";
  if (row?.action === "settings.studio") return "Comptes Studio créateur mis à jour";
  if (row?.action === "settings.canva") return "Accès Canva mis à jour";
  if (row?.action === "payroll.import") return "Import des éléments de paie";
  if (row?.action === "bank.write") return "Coordonnées bancaires mises à jour";
  if (meta.leaveType || meta.status) return [meta.leaveType, meta.status].filter(Boolean).join(" · ");
  if (meta.status) return String(meta.status);
  if (meta.key) return AUDIT_SETTING_DETAIL[meta.key] || `Réglage ${meta.key}`;
  return "Modification enregistrée";
}

const AUDIT_ALL_PROFILES = new Set(["settings.tabs", "settings.studio", "settings.canva", "settings.change", "payroll.import"]);

function auditTargetText(row) {
  const meta = row?.meta && typeof row.meta === "object" ? row.meta : {};
  const userId = row?.target_user_id || "";
  const named = meta.target
    || row?.target_name
    || meta.name
    || (userId ? profileById(userId)?.full_name : "")
    || row?.target_email;
  if (named) return String(named);
  if (auditIsExport(row)) return auditExportFileName(row);
  const settingKey = auditSettingKey(row);
  if (settingKey && AUDIT_SETTING_TARGET[settingKey]) return AUDIT_SETTING_TARGET[settingKey];
  if (Number(meta.users) > 1) return `${meta.users} profils`;
  if (AUDIT_ALL_PROFILES.has(row?.action)) return "Tous les profils";
  return "—";
}

function getJournalAuditRows() {
  const range = journalFilters.start && journalFilters.end ? journalFilters : getDefaultTeamPunchRange();
  const source = usesDatabase() ? (appData.auditLog || []) : loadDemoAuditLog();
  return source.filter((row) => {
    const day = journalAuditDay(row.at);
    if (range.start && day && day < range.start) return false;
    if (range.end && day && day > range.end) return false;
    return !String(row.action || "").endsWith(".read");
  });
}

function renderJournalAuditCard() {
  if (!canViewJournalAudit()) return "";
  const rows = filterTableRows("journal-audit", getJournalAuditRows(), (row) => [
    row.actor_email,
    auditTargetText(row),
    auditTabText(row),
    auditKindText(row),
    auditDetailText(row)
  ].join(" "));
  const auditDir = journalAuditSort.dir === "asc" ? 1 : -1;
  const auditKey = journalAuditSort.key || "at";
  rows.sort((left, right) => {
    const a = journalAuditSortValue(left, auditKey);
    const b = journalAuditSortValue(right, auditKey);
    if (typeof a === "number" && typeof b === "number") return (a - b) * auditDir;
    return String(a).localeCompare(String(b), "fr", { numeric: true }) * auditDir;
  });
  const page = paginateList("journal-audit", rows);
  const auditColumns = [
    { key: "at", label: "Quand" },
    { key: "actor", label: "Qui" },
    { key: "tab", label: "Onglet" },
    { key: "kind", label: "Type" },
    { key: "target", label: "Profil ou fichier" },
    { key: "detail", label: "Détail" }
  ];
  return `
    <article class="card table-card page-spacer" data-guide="journal-audit">
      <div class="toolbar">
        <h3>Modifications</h3>
        <span class="hierarchy-result-count">${rows.length} ligne${rows.length > 1 ? "s" : ""}</span>
      </div>
        <p class="hierarchy-meta">Qui a modifié un profil, un rôle, le planning, les onglets, un congé ou un pointage, et qui a exporté un fichier.</p>
      ${appData.journalAuditError ? `<p class="data-note">${escapeHtml(appData.journalAuditError)}</p>` : ""}
      ${tableSearchBar("journal-audit", "Nom, prénom, matricule", "journal-audit")}
      <div class="table-wrap">
        <table>
          <thead><tr>${auditColumns.map((column) => {
            const dir = journalAuditSort.key === column.key ? journalAuditSort.dir : "";
            return `<th aria-sort="${dir === "asc" ? "ascending" : dir === "desc" ? "descending" : "none"}"><button type="button" class="table-sort-btn${dir ? ` is-sorted is-${dir}` : ""}" data-journal-audit-sort="${column.key}" title="Trier ${escapeHtml(column.label)}"><span>${escapeHtml(column.label)}</span>${renderTableSortArrow(dir)}</button></th>`;
          }).join("")}</tr></thead>
          <tbody>
            ${page.items.length
              ? page.items.map((row) => `
                <tr>
                  <td>${escapeHtml(formatDate(row.at))} ${escapeHtml(formatTime(row.at))}</td>
                  <td><strong>${escapeHtml(row.actor_email || "—")}</strong></td>
                  <td>${escapeHtml(auditTabText(row))}</td>
                  <td>${escapeHtml(auditKindText(row))}</td>
                  <td>${escapeHtml(auditTargetText(row))}</td>
                  <td>${escapeHtml(auditDetailText(row))}</td>
                </tr>`).join("")
              : `<tr><td colspan="6" class="empty-cell">${searchMissText("journal-audit", appData.journalAuditError || "Aucune modification sur cette période.")}</td></tr>`}
          </tbody>
        </table>
      </div>
      ${renderTablePager(page)}
    </article>`;
}

async function loadJournalAudit() {
  if (!canViewJournalAudit()) {
    appData.auditLog = [];
    appData.journalAuditError = "";
    return;
  }
  if (!usesDatabase()) return;
  const range = journalFilters.start && journalFilters.end ? journalFilters : getDefaultTeamPunchRange();
  try {
    const { data, error } = await supabaseClient
      .from("audit_log")
      .select("id, at, actor_email, action, target_table, target_user_id, meta")
      .gte("at", journalAuditBound(range.start, false))
      .lte("at", journalAuditBound(range.end, true))
      .order("at", { ascending: false })
      .limit(400);
    if (error) throw error;
    appData.auditLog = Array.isArray(data) ? data : [];
    appData.journalAuditError = "";
  } catch (error) {
    appData.auditLog = appData.auditLog || [];
    appData.journalAuditError = formatAppError(error) || "Impossible de charger les modifications.";
  }
}

async function loadJournalPunches(filters = journalFilters) {
  if (!canViewJournal() || !usesDatabase()) {
    appData.journalPunches = [];
    return [];
  }

  const range = filters.start && filters.end ? filters : getDefaultTeamPunchRange();
  const profiles = getJournalProfiles();
  const userIds = filters.userId
    ? [filters.userId]
    : profiles.map((profile) => profile.id);

  let query = supabaseClient
    .from("time_punches")
    .select(PUNCH_JOURNAL_COLUMNS)
    .gte("punched_at", `${shiftDateKey(range.start, -1)}T00:00:00`)
    .lte("punched_at", `${shiftDateKey(range.end, 1)}T00:01:00`)
    .order("punched_at", { ascending: false })
    .limit(TEAM_PUNCH_LIMIT);

  if (filters.userId) {
    query = query.eq("user_id", filters.userId);
  } else if (!isAdmin()) {
    const scopedIds = userIds.length ? userIds : [session.user.id];
    if (!scopedIds.includes(session.user.id)) scopedIds.push(session.user.id);
    query = query.in("user_id", scopedIds);
  }

  const result = await withSupabaseRetry(async () => {
    const response = await query;
    if (response.error) throw response.error;
    return response.data;
  });
  appData.journalPunches = result || [];
  if (appData.journalPunches.length && !Object.prototype.hasOwnProperty.call(appData.journalPunches[0], "connection_method")) {
    appData.journalMetaMissing = true;
  }
  return appData.journalPunches;
}

function getJournalFsRoot() {
  let root = document.getElementById("journal-fs-root");
  if (!root) {
    root = document.createElement("div");
    root.id = "journal-fs-root";
    root.className = "journal-fs-root";
    root.hidden = true;
    document.body.appendChild(root);
  }
  return root;
}

function clearJournalFsRoot() {
  const root = document.getElementById("journal-fs-root");
  if (!root) return;
  root.replaceChildren();
  root.hidden = true;
}

function refreshPageContent() {
  clearJournalFsRoot();
  const content = document.querySelector("#page-content");
  if (!content) return;
  content.innerHTML = pageContent();
  bindPageEvents();
  syncLunchResumeUi();
  if (guideActive) syncFirstLoginGuide();
}

/** Collections à recharger après une action (évite force:true sur toute la page). */
const ACTION_RELOAD_BY_PAGE = {
  home: ["punches", "events", "hrAlerts"],
  pointeuse: ["punches", "gta"],
  leave: ["leave", "teamLeave"],
  attestations: ["attestations", "documents"],
  documents: ["documents"],
  events: ["events", "birthdays"],
  hierarchy: ["org"],
  presence: ["org", "directorBoard"],
  admin: ["orgFull", "invites"],
  creator: ["settings"],
  journal: ["journal"],
  "team-punches": ["teamPunches", "gta", "planningEntries"],
  reports: ["leave", "teamLeave", "teamPunches", "planningEntries", "edsPayroll"],
  global: ["teamPunches", "planningEntries", "leave", "teamLeave"],
  planning: ["teamPunches", "gta", "planningEntries", "teamLeave"],
  privacy: ["punches", "leave", "attestations", "documents"],
  bank: ["orgFull"]
};

function invalidateDataKeys(keys) {
  (keys || []).forEach((key) => {
    if (key) dataStamp[key] = 0;
  });
  if ((keys || []).some((key) => key === "teamPunches" || key === "teamLeave" || key === "planningEntries")) {
    planningModelMemo = { key: "", model: null };
  }
}

function noteTeamPunchesChanged() {
  dataStamp.teamPunches = Date.now();
  planningModelMemo = { key: "", model: null };
  globalDashboardMemo = { key: "", data: null };
  absenteeismMemo = { key: "", data: null };
}

function resolveActionReloadKeys(reload, page = currentPage) {
  if (reload === false) return [];
  if (Array.isArray(reload)) return reload.filter(Boolean);
  return (ACTION_RELOAD_BY_PAGE[page] || PAGE_COLLECTIONS[page] || []).slice();
}

function setPageBusy(on) {
  const content = document.querySelector("#page-content");
  const shell = document.querySelector(".app-shell");
  content?.classList.toggle("is-busy", Boolean(on));
  shell?.classList.toggle("is-page-busy", Boolean(on));
  if (content) {
    if (on) content.setAttribute("aria-busy", "true");
    else content.removeAttribute("aria-busy");
  }
}

function refreshNavBadges() {
  document.querySelectorAll(".sidebar nav [data-page]").forEach((button) => {
    const pageId = button.dataset.page;
    const clone = button.cloneNode(true);
    clone.querySelectorAll(".nav-badge").forEach((node) => node.remove());
    const label = clone.textContent.trim()
      || navigation.find((item) => item[0] === pageId)?.[1]
      || pageId;
    button.innerHTML = `${escapeHtml(label)}${navBadge(pageId)}`;
  });
}

function refreshAfterAction({ full = false } = {}) {
  if (full || !document.querySelector("#page-content") || !document.querySelector(".app-shell")) {
    renderApp();
    return;
  }
  refreshPageContent();
  refreshNavBadges();
}

async function withSoftPageReload(task, { timeoutMs = 180000, label = "Chargement" } = {}) {
  const soft = Boolean(document.querySelector("#page-content"));
  try {
    appData.error = "";
    if (soft) setPageBusy(true);
    else {
      appData.loading = true;
      renderApp();
    }
    await withTimeout(Promise.resolve().then(() => task()), timeoutMs, label);
  } catch (error) {
    appData.error = formatAppError(error);
  } finally {
    if (soft) setPageBusy(false);
    appData.loading = false;
    refreshAfterAction({ full: Boolean(appData.error) || !soft });
  }
}

function applyJournalFullscreenUi() {
  const root = getJournalFsRoot();
  const host = document.querySelector(".journal-table-host");
  const card = root.querySelector(".journal-card") || document.querySelector(".journal-card");
  const button = card?.querySelector("#journal-fullscreen");
  const active = Boolean(journalFullscreen && card);

  document.body.classList.toggle("journal-expanded-open", active);
  card?.classList.toggle("is-journal-expanded", active);

  if (active) {
    root.hidden = false;
    if (card.parentElement !== root) root.appendChild(card);
  } else {
    root.hidden = true;
    if (card && host && card.parentElement !== host) host.appendChild(card);
  }

  if (button) {
    button.textContent = active ? "Fermer le plein écran" : "Ouvrir en plein écran";
    button.setAttribute("aria-pressed", active ? "true" : "false");
  }
}

function closeJournalFullscreen() {
  journalFullscreen = false;
  applyJournalFullscreenUi();
}

function bindJournalFullscreen() {
  const card = document.querySelector(".journal-card");
  const button = document.querySelector("#journal-fullscreen");
  if (!card || !button) {
    if (currentPage !== "journal") closeJournalFullscreen();
    return;
  }

  applyJournalFullscreenUi();

  button.addEventListener("click", () => {
    journalFullscreen = !journalFullscreen;
    applyJournalFullscreenUi();
  });

  if (journalFullscreenListenerBound) return;
  journalFullscreenListenerBound = true;
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !journalFullscreen) return;
    closeJournalFullscreen();
  });
}

function exportJournalCsv() {
  const sessions = getJournalSessions();
  if (!sessions.length) {
    alert("Aucune session à exporter pour cette période.");
    return;
  }
  const range = getJournalRange();
  const filename = `journal_${range.start}_${range.end}.csv`;
  downloadCsv(
    filename,
    JOURNAL_COLUMNS.map((column) => column.label),
    sessions.map((session) => JOURNAL_COLUMNS.map((column) => session[column.key]))
  );
  auditReportExport("export.journal", range, sessions.length, filename);
}

function renderJournalStatus(status) {
  const tone = status === "Connecté" ? "on" : "off";
  return `<span class="journal-status journal-status--${tone}">${escapeHtml(status)}</span>`;
}

function renderJournalColumnMenu(column) {
  if (journalOpenColumn !== column.key) return "";
  const values = uniqueJournalValues(column.key);
  const selected = journalColumnFilters[column.key] || "";
  return `
    <div class="journal-col-menu" role="menu">
      <button type="button" class="journal-col-sort" data-journal-sort="${column.key}" data-journal-dir="asc">Trier A → Z</button>
      <button type="button" class="journal-col-sort" data-journal-sort="${column.key}" data-journal-dir="desc">Trier Z → A</button>
      <div class="journal-col-divider"></div>
      <button type="button" class="journal-col-option${selected ? "" : " is-active"}" data-journal-filter-col="${column.key}" data-journal-filter-value="">Tous</button>
      ${values.slice(0, 40).map((value) => `
        <button type="button" class="journal-col-option${selected === value ? " is-active" : ""}" data-journal-filter-col="${column.key}" data-journal-filter-value="${escapeHtml(value)}">${escapeHtml(value)}</button>
      `).join("")}
    </div>`;
}

/* journalPage() moved to pages/journal.js */

/* teamPunchesPage() moved to pages/team-punches.js */

/* leavePage() moved to pages/leave.js */

function leaveRows(requests) {
  if (!requests.length) {
    return `<tr><td colspan="5" class="empty-cell">${searchMissText("leave-mine", "Aucune demande de congé pour le moment.")}</td></tr>`;
  }
  return requests.map((request) => {
    const typeLabel = escapeHtml(request.type || "Congé");
    const motif = request.motif ? `<br><small>${escapeHtml(request.motif)}</small>` : "";
    const departure = String(request.motif || request.comment || "").match(/\b(\d{2}:\d{2})\b/);
    const quantity = leaveIsHoursUnit(request)
      ? (departure ? escapeHtml(departure[1]) : `${escapeHtml(String(request.hours || 0))} h`)
      : `${escapeHtml(String(request.days ?? 0))} jour${Number(request.days) > 1 ? "s" : ""} ouvré${Number(request.days) > 1 ? "s" : ""}`;
    const sameDay = request.start && request.start === request.end;
    const period = sameDay && leaveIsHoursUnit(request)
      ? escapeHtml(formatDate(request.start))
      : `${escapeHtml(formatDate(request.start))} - ${escapeHtml(formatDate(request.end))}`;
    return `
    <tr>
      <td>${typeLabel}${motif}</td>
      <td>${period}</td>
      <td>${quantity}</td>
      <td>${escapeHtml(request.attachment_name || request.attachmentName || "—")}</td>
      <td>${badge(request.status)}</td>
    </tr>`;
  }).join("");
}

function formatCountdown(startsAt) {
  const start = new Date(startsAt).getTime();
  const diff = start - Date.now();
  if (!Number.isFinite(diff)) return "";
  if (diff <= 0) return "En cours";
  const minutes = Math.round(diff / 60000);
  if (minutes < 60) return `Dans ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `Dans ${hours} h`;
  const days = Math.round(hours / 24);
  if (days < 14) return `Dans ${days} jour${days > 1 ? "s" : ""}`;
  const weeks = Math.round(days / 7);
  if (weeks < 8) return `Dans ${weeks} semaine${weeks > 1 ? "s" : ""}`;
  const months = Math.round(days / 30);
  return `Dans ${months} mois`;
}

function formatEventTimeShort(event) {
  const start = new Date(event.starts_at);
  if (Number.isNaN(start.getTime())) return "";
  if (event.all_day) return "Toute la journée";
  const startTime = start.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  if (!event.ends_at) return startTime;
  const end = new Date(event.ends_at);
  if (Number.isNaN(end.getTime())) return startTime;
  if (start.toDateString() === end.toDateString()) {
    const endTime = end.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
    return `${startTime} → ${endTime}`;
  }
  return `${startTime} · sur plusieurs jours`;
}

function renderDateBadge(startsAt) {
  const date = new Date(startsAt);
  if (Number.isNaN(date.getTime())) return "";
  const day = date.getDate();
  const month = date.toLocaleDateString("fr-FR", { month: "short" }).replace(".", "");
  const weekday = date.toLocaleDateString("fr-FR", { weekday: "short" }).replace(".", "");
  return `
    <span class="event-date-badge" aria-hidden="true">
      <span class="event-date-badge__weekday">${weekday}</span>
      <span class="event-date-badge__day">${day}</span>
      <span class="event-date-badge__month">${month}</span>
    </span>`;
}

function sanitizeEventPosterUrl(event) {
  return event?.poster_url ? safeExternalUrl(event.poster_url) : "";
}

/* eventsPage() moved to pages/events.js */

function renderEventDetailOverlay(events, admin) {
  const id = appData.eventDetailId || "";
  if (!id) return "";
  const event = events.find((entry) => String(entry.id) === String(id));
  if (!event) return "";
  const meta = eventTypeMeta(event.event_type);
  const author = profileById(event.created_by)?.full_name || "";
  const countdown = formatCountdown(event.starts_at);
  const posterUrl = sanitizeEventPosterUrl(event);

  return `
    <div class="event-detail-overlay" data-event-close role="dialog" aria-modal="true" aria-label="Détail de l'événement">
      <button type="button" class="event-detail-close" data-event-close aria-label="Fermer">×</button>
      <div class="event-detail" role="document">
        ${posterUrl ? `
          <a class="event-detail__poster-wrap" href="${escapeHtml(posterUrl)}" target="_blank" rel="noopener noreferrer" title="Ouvrir l'image originale">
            <img class="event-detail__poster" src="${escapeHtml(posterUrl)}" alt="Affiche ${escapeHtml(event.title)}">
          </a>` : `
          <div class="event-detail__poster-placeholder event-card--${meta.id}"><span>${meta.icon}</span></div>`}
        <div class="event-detail__panel">
          <div class="event-detail__head">
            <span class="event-type-pill event-type--${meta.id}">${meta.icon} ${meta.label}</span>
            ${countdown ? `<span class="event-detail__countdown">${escapeHtml(countdown)}</span>` : ""}
          </div>
          <h2 class="event-detail__title">${escapeHtml(event.title)}</h2>
          <dl class="event-detail__facts">
            <div><dt>Quand</dt><dd>${escapeHtml(formatEventWhen(event))}</dd></div>
            ${event.location ? `<div><dt>Lieu</dt><dd>${escapeHtml(event.location)}</dd></div>` : ""}
            <div><dt>Visibilité</dt><dd>${escapeHtml(eventVisibilityLabel(event.visibility))}</dd></div>
            ${author ? `<div><dt>Publié par</dt><dd>${escapeHtml(author)}</dd></div>` : ""}
          </dl>
          ${event.description ? `<div class="event-detail__desc">${escapeHtml(event.description).replace(/\n/g, "<br>")}</div>` : ""}
          ${admin ? `
            <div class="event-detail__actions">
              <button type="button" class="outline-button" data-event-edit="${event.id}">Modifier</button>
              <button type="button" class="outline-button danger" data-event-delete="${event.id}">Supprimer</button>
            </div>` : ""}
        </div>
      </div>
    </div>`;
}

/* attestationsPage() moved to pages/attestations.js */

function advanceRequestedAmount(request) {
  const requested = Number(request?.requestedAmount ?? request?.requested_amount);
  if (Number.isFinite(requested) && requested > 0) return requested;
  const amount = Number(request?.amount);
  return Number.isFinite(amount) ? amount : null;
}

function advanceWasRectified(request) {
  const requested = advanceRequestedAmount(request);
  const amount = Number(request?.amount);
  return Number.isFinite(requested) && Number.isFinite(amount) && requested !== amount;
}

function hrRequestDetail(request) {
  if (request.kind === "advance") {
    const amount = Number(request.amount);
    const requested = advanceRequestedAmount(request);
    const comment = String(request.reviewComment || request.review_comment || "").trim();
    const parts = [];
    if (advanceWasRectified(request)) parts.push(`${formatMad(requested)} → ${formatMad(amount)}`);
    else parts.push(formatMad(amount));
    if (request.reason) parts.push(request.reason);
    if (comment) parts.push(`Rectification RH : ${comment}`);
    return parts.join(" · ");
  }
  const fallback = request.kind === "other" ? "Autre demande" : "Attestation";
  return `${request.type || fallback}${request.reason ? ` · ${request.reason}` : ""}`;
}

function hrRequestRows(requests) {
  if (!requests.length) {
    return `<tr><td colspan="4" class="empty-cell">${searchMissText("hr-mine", "Aucune demande RH pour le moment.")}</td></tr>`;
  }
  return requests.map((request) => {
    return `
    <tr>
      <td><strong>${escapeHtml(hrKindLabel(request))}</strong></td>
      <td>${escapeHtml(hrRequestDetail(request))}</td>
      <td>${formatDate(request.created)}</td>
      <td>${hrStatusBadge(request)}${hrShowsProgress(request) ? hrAdvanceProgress(request) : ""}</td>
    </tr>`;
  }).join("");
}

function hrTeamRequestRows(requests) {
  if (!requests.length) {
    return `<tr><td colspan="5" class="empty-cell">${searchMissText("hr-team", "Aucune demande RH d'équipe pour le moment.")}</td></tr>`;
  }
  return requests.map((request) => {
    return `
    <tr>
      <td>${escapeHtml(profileById(request.userId)?.full_name || "Collaborateur")}</td>
      <td><strong>${escapeHtml(hrKindLabel(request))}</strong></td>
      <td>${escapeHtml(hrRequestDetail(request))}</td>
      <td>${formatDate(request.created)}</td>
      <td>${hrStatusBadge(request)}${hrShowsProgress(request) ? hrAdvanceProgress(request) : ""}</td>
    </tr>`;
  }).join("");
}

function hrInboxProfile(request) {
  return profileById(request?.userId || request?.user_id);
}

function hrInboxFilterActive() {
  return Boolean(hrInboxFilters.bu || hrInboxFilters.vacation || hrInboxFilters.managerId);
}

function hrInboxMatchesOrgFilters(request) {
  const profile = hrInboxProfile(request);
  if (hrInboxFilters.bu && String(profile?.division_name || "") !== hrInboxFilters.bu) return false;
  if (hrInboxFilters.vacation && !profileVacationCodes(profile || {}).includes(hrInboxFilters.vacation)) return false;
  if (hrInboxFilters.managerId) {
    const teamIds = new Set(getDescendantProfiles(hrInboxFilters.managerId).map((item) => item.id));
    if (!teamIds.has(profile?.id)) return false;
  }
  return true;
}

function hrInboxFilterMarkup() {
  const managers = (appData.orgProfiles || [])
    .filter((profile) => (appData.orgProfiles || []).some((item) => item.manager_id === profile.id && !isDepartedProfile(item)))
    .filter((profile) => !isDepartedProfile(profile))
    .sort((left, right) => String(left.full_name || "").localeCompare(String(right.full_name || ""), "fr"));
  const buOptions = adminDivisionList()
    .map((bu) => `<option value="${escapeHtml(bu)}"${hrInboxFilters.bu === bu ? " selected" : ""}>${escapeHtml(bu)}</option>`)
    .join("");
  const vacationOptions = SHIFT_DEPT_META
    .map(({ code, name }) => `<option value="${code}"${hrInboxFilters.vacation === code ? " selected" : ""}>${escapeHtml(name)}</option>`)
    .join("");
  const managerOptions = managers
    .map((profile) => `<option value="${escapeHtml(profile.id)}"${hrInboxFilters.managerId === profile.id ? " selected" : ""}>${escapeHtml(profile.full_name)}</option>`)
    .join("");
  return `
    <div class="hr-inbox-filters">
      <label>
        BU
        <select data-hr-inbox-filter="bu">
          <option value="">Toutes</option>
          ${buOptions}
        </select>
      </label>
      <label>
        Vacation
        <select data-hr-inbox-filter="vacation">
          <option value="">Toutes</option>
          ${vacationOptions}
        </select>
      </label>
      <label>
        Équipe du manager
        <select data-hr-inbox-filter="managerId">
          <option value="">Toutes</option>
          ${managerOptions}
        </select>
      </label>
    </div>`;
}

function renderHrValidationInbox() {
  const pending = pendingHrForValidator();
  if (!pending.length) return "";
  const scoped = pending.filter(hrInboxMatchesOrgFilters);
  const filtered = filterTableRows("hr-inbox", scoped, (request) => {
    const profile = hrInboxProfile(request);
    return [
      profileSearchText(profile),
      vacationCodesLabel(profile || {}),
      profile?.division_name,
      hrKindLabel(request),
      hrRequestDetail(request),
      request.status
    ].join(" ");
  });
  const page = paginateList("hr-inbox", filtered);
  const emptyLabel = tableSearchQuery("hr-inbox").trim()
    ? "Aucun résultat pour cette recherche."
    : (hrInboxFilterActive() ? "Aucune demande ne correspond aux filtres." : "Aucune demande à valider.");
  return `
    <article class="card table-card page-spacer hr-validation-inbox" data-guide="hr-inbox">
      <div class="toolbar"><h3>Demandes RH à valider</h3></div>
      ${hrInboxFilterMarkup()}
      ${tableSearchBar("hr-inbox")}
      <p class="hierarchy-meta">Visa RH ou Directeur. Un seul visa suffit. Pour une avance, le RH peut valider, refuser, ou rectifier le montant avec un commentaire.</p>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Collaborateur</th><th>Vacation</th><th>BU</th><th>Type</th><th>Détail</th><th>Statut</th><th></th></tr></thead>
          <tbody>
            ${page.items.length ? page.items.map((request) => {
              const profile = hrInboxProfile(request);
              return `
                <tr>
                  <td>${escapeHtml(profile?.full_name || "Collaborateur")}</td>
                  <td>${profile ? renderVacationPills(profile) : "—"}</td>
                  <td>${escapeHtml(profile?.division_name || "—")}</td>
                  <td>${escapeHtml(hrKindLabel(request))}</td>
                  <td>${escapeHtml(hrRequestDetail(request))}</td>
                  <td>${hrStatusBadge(request)}</td>
                  <td class="hr-inbox-actions">
                    <button type="button" class="primary hr-approve" data-hr-kind="${request.kind}" data-hr-id="${request.id}">Valider</button>
                    <button type="button" class="outline-button hr-reject" data-hr-kind="${request.kind}" data-hr-id="${request.id}">Refuser</button>
                    ${request.kind === "advance" ? `<button type="button" class="outline-button hr-rectify" data-hr-id="${request.id}">Rectifier</button>` : ""}
                  </td>
                </tr>`;
            }).join("") : `<tr><td colspan="7" class="empty-cell">${emptyLabel}</td></tr>`}
          </tbody>
        </table>
      </div>
      ${renderTablePager(page)}
    </article>`;
}

function renderHrTeamFollowup() {
  if (!canFollowTeamHrRequests()) return "";
  const filtered = filterTableRows("hr-team", getTeamHrRequests(), (request) => [
    profileSearchText(profileById(request.userId || request.user_id)),
    hrKindLabel(request),
    hrRequestDetail(request),
    request.status,
    request.created
  ].join(" "));
  const page = paginateList("hr-team", filtered);
  return `
    <article class="card table-card page-spacer" data-guide="hr-team">
      ${tableSearchBar("hr-team")}
      <p class="hierarchy-meta">Suivi des avances et attestations de votre équipe. La validation et le refus sont réservés au RH.</p>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Collaborateur</th><th>Type</th><th>Détail</th><th>Date</th><th>Statut</th></tr></thead>
          <tbody>${hrTeamRequestRows(page.items)}</tbody>
        </table>
      </div>
      ${renderTablePager(page)}
    </article>`;
}

function isDepartedProfile(profile) {
  return (profile?.employment_status || "active") === "departed";
}

function profileAccessClosed(profile) {
  if (!profile) return false;
  if (isDepartedProfile(profile)) return true;
  const left = String(profile.left_at || "").slice(0, 10);
  return Boolean(left && left < companyDateKey());
}

function hierarchyOrgProfiles(source) {
  const profiles = source || appData.orgProfiles || [];
  const selfId = session?.user?.id || "";
  const visible = profiles.filter((profile) => profile?.id && (!isDepartedProfile(profile) || profile.id === selfId));
  const visibleIds = new Set(visible.map((profile) => profile.id));
  const byId = new Map(profiles.filter((profile) => profile?.id).map((profile) => [profile.id, profile]));
  return visible.map((profile) => {
    let managerId = profile.manager_id || "";
    const seen = new Set([profile.id]);
    while (managerId && !visibleIds.has(managerId) && !seen.has(managerId)) {
      seen.add(managerId);
      managerId = byId.get(managerId)?.manager_id || "";
    }
    if (!visibleIds.has(managerId)) managerId = "";
    if (managerId === (profile.manager_id || "")) return profile;
    return { ...profile, manager_id: managerId || null };
  });
}

function hierarchyVisibleProfiles(source) {
  const profiles = hierarchyOrgProfiles(source);
  if (hasOrgWideAccess()) return profiles;
  const selfId = session?.user?.id || "";
  if (!selfId) return [];
  const byId = new Map(profiles.map((profile) => [profile.id, profile]));
  const keep = new Set([selfId]);
  let current = byId.get(selfId);
  for (let depth = 0; depth < 2 && current?.manager_id; depth += 1) {
    const manager = byId.get(current.manager_id);
    if (!manager || keep.has(manager.id)) break;
    keep.add(manager.id);
    current = manager;
  }
  const children = new Map();
  profiles.forEach((profile) => {
    if (!profile.manager_id) return;
    const list = children.get(profile.manager_id) || [];
    list.push(profile.id);
    children.set(profile.manager_id, list);
  });
  const stack = [selfId];
  while (stack.length) {
    const id = stack.pop();
    (children.get(id) || []).forEach((childId) => {
      if (keep.has(childId)) return;
      keep.add(childId);
      stack.push(childId);
    });
  }
  return profiles.filter((profile) => keep.has(profile.id));
}

function hierarchyDirectReports(source, userId) {
  return (source || appData.orgProfiles || []).filter((profile) =>
    profile?.manager_id === userId && !isDepartedProfile(profile)
  );
}

function foldOrgTitle(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function isHeadLike(profile) {
  const title = foldOrgTitle(profile?.job_title || profile?.job_profile || "");
  if (!title) return false;
  if (/\b(head|ceo|pdg|president|presidente|chairman|managing director)\b/.test(title)) return true;
  if (/\b(directeur general|directrice generale|country manager|general manager|chief)\b/.test(title)) return true;
  if (title === "dg" || title.startsWith("dg ") || title.endsWith(" dg")) return true;
  return false;
}

function orgHierarchyRank(profile) {
  const title = foldOrgTitle(profile?.job_title || profile?.job_profile || "");
  const grade = String(profile?.leave_grade || "").toLowerCase();
  const role = String(profile?.role || "").toLowerCase();
  if (isHeadLike(profile)) return 0;
  if (
    grade === "codir"
    || /\b(directeur|directrice|director|codir|vice president|vp)\b/.test(title)
  ) return 1;
  if (
    grade === "manager"
    || /\b(manager|responsable|chef|lead|traffic|resource)\b/.test(title)
    || ["manager", "traffic", "rh", "assistant_rh"].includes(role)
  ) return 2;
  if (["admin", "admin_auto", "creator"].includes(role)) return 2;
  return 3;
}

function countOrgDescendants(node) {
  return (node?.children || []).reduce(
    (total, child) => total + 1 + countOrgDescendants(child),
    0
  );
}

function compareOrgNodes(a, b) {
  const rankDiff = orgHierarchyRank(a) - orgHierarchyRank(b);
  if (rankDiff) return rankDiff;
  const teamDiff = countOrgDescendants(b) - countOrgDescendants(a);
  if (teamDiff) return teamDiff;
  return String(a.full_name || "").localeCompare(String(b.full_name || ""), "fr");
}

function buildOrgTree(profiles) {
  const nodes = new Map(profiles.map((profile, index) => [
    profile.id,
    { ...profile, children: [], index }
  ]));
  const roots = [];

  nodes.forEach((node) => {
    if (node.manager_id && nodes.has(node.manager_id) && node.manager_id !== node.id) {
      nodes.get(node.manager_id).children.push(node);
    } else {
      roots.push(node);
    }
  });

  const sortNodes = (list) => {
    list.sort(compareOrgNodes);
    list.forEach((node) => sortNodes(node.children));
  };
  sortNodes(roots);
  return roots;
}

function getManagerChain(profiles, userId) {
  const byId = new Map(profiles.map((profile) => [profile.id, profile]));
  const chain = [];
  let current = byId.get(userId);
  const guard = new Set();

  while (current && !guard.has(current.id)) {
    chain.unshift(current);
    guard.add(current.id);
    current = current.manager_id ? byId.get(current.manager_id) : null;
  }
  return chain;
}

function renderOrgVignette(profile, options = {}) {
  const {
    isMe = false,
    isMatch = false,
    hasTeam = false,
    teamCount = 0,
    collapsed = false
  } = options;
  const name = splitCollaboratorName(profile.full_name);
  const matricule = profile.matricule == null || profile.matricule === "" ? "—" : String(profile.matricule);
  const job = profile.job_title || profile.job_family || "—";
  const bu = profile.division_name || "—";
  const toggle = hasTeam
    ? `<button type="button" class="org-expand org-vignette-toggle" data-org-toggle="${profile.id}" aria-expanded="${collapsed ? "false" : "true"}">
        <span class="org-team-count">${teamCount}</span>
        <span>${collapsed ? "Développer" : "Réduire"}</span>
      </button>`
    : "";

  return `
    <article class="org-vignette ${isMe ? "is-me" : ""} ${isMatch ? "is-search-match" : ""} ${hasTeam ? "has-team" : ""}" title="${escapeHtml(`${profile.full_name} · ${job} · ${matricule} · ${bu}`)}">
      <span class="org-vignette-badge" aria-hidden="true"><svg viewBox="0 0 24 24" focusable="false"><circle cx="12" cy="8" r="4.2"/><path d="M3.8 21.5c0-4.6 3.7-7.6 8.2-7.6s8.2 3 8.2 7.6z"/></svg></span>
      <div class="org-vignette-name">
        <strong>${escapeHtml(name.nom)}</strong>
        <span>${escapeHtml(name.prenom)}</span>
      </div>
      <dl class="org-vignette-facts">
        <div><dt>Matricule</dt><dd>${escapeHtml(matricule)}</dd></div>
        <div><dt>Job</dt><dd>${escapeHtml(job)}</dd></div>
        <div><dt>BU</dt><dd>${escapeHtml(bu)}</dd></div>
      </dl>
      ${toggle}
    </article>`;
}

function renderOrgNode(node, options = {}) {
  const { depth = 0 } = options;
  const isMe = node.id === session?.user?.id;
  const query = String(hierarchySearch || "").trim();
  const isMatch = Boolean(query) && profileMatchesSearch(node, query);
  const hasChildren = node.children.length > 0;
  const isCollapsed = hasChildren && !expandedOrgNodes.has(node.id);

  return `
    <div class="org-branch ${isCollapsed ? "is-collapsed" : ""}" data-org-id="${node.id}" data-depth="${depth}">
      <div class="org-node">
        ${renderOrgVignette(node, {
          isMe,
          isMatch,
          hasTeam: hasChildren,
          teamCount: node.children.length,
          collapsed: isCollapsed
        })}
      </div>
      ${hasChildren && !isCollapsed
        ? `<div class="org-children">${node.children.map((child) => renderOrgNode(child, { depth: depth + 1 })).join("")}</div>`
        : ""}
    </div>`;
}

function expandVisibleOrgLevel(nodes) {
  (nodes || []).forEach((node) => {
    if (!node.children?.length) return;
    if (expandedOrgNodes.has(node.id)) expandVisibleOrgLevel(node.children);
    else expandedOrgNodes.add(node.id);
  });
}

function expandOrgBranch(nodes) {
  (nodes || []).forEach((node) => {
    if (!node.children?.length) return;
    expandedOrgNodes.add(node.id);
    expandOrgBranch(node.children);
  });
}

function openOrgSearchPath(nodes, query) {
  (nodes || []).forEach((node) => {
    if (profileMatchesSearch(node, query)) {
      expandOrgBranch([node]);
      return;
    }
    if (!node.children?.length) return;
    expandedOrgNodes.add(node.id);
    openOrgSearchPath(node.children, query);
  });
}

function prepareOrgSearchView(nodes, query) {
  expandedOrgNodes.clear();
  if (String(query || "").trim()) openOrgSearchPath(nodes, query);
}

function revealOrgSearchMatch() {
  const match = document.querySelector("#org-tree .org-vignette.is-search-match");
  const branch = match?.closest(".org-branch");
  (branch || match)?.scrollIntoView({ block: "center", inline: "center" });
}

function syncHierarchyTreeHint(query) {
  const hint = document.querySelector("#hierarchy-tree-hint");
  if (!hint) return;
  hint.textContent = query
    ? "La recherche montre les managers au-dessus et toute l'équipe en dessous."
    : hasOrgWideAccess()
      ? "L'arborescence part du sommet (Head, puis directeurs, puis managers). Développez une vignette pour afficher son équipe."
      : "L'arborescence montre votre N+2, votre N+1 et votre équipe. Développez une vignette pour afficher son équipe.";
}

function refreshOrgTree() {
  const tree = document.querySelector("#org-tree");
  const count = document.querySelector("#hierarchy-result-count");
  if (!tree || !count) return;
  const profiles = hierarchyVisibleProfiles();
  const fullTree = buildOrgTree(profiles);
  const query = hierarchySearch.trim();
  const displayTree = query ? filterOrgTree(fullTree, query) : fullTree;
  const visibleCount = countOrgNodes(displayTree);
  count.textContent = query
    ? `${visibleCount} resultat${visibleCount > 1 ? "s" : ""}`
    : `${profiles.length} collaborateurs`;
  tree.innerHTML = displayTree.length
    ? displayTree.map((node) => renderOrgNode(node)).join("")
    : `<p class="empty-state">Aucun collaborateur ne correspond à votre recherche.</p>`;
  syncHierarchyTreeHint(query);
  bindHierarchyOrgEvents();
}

/* hierarchyPage() moved to pages/hierarchy.js */

/* creatorPage() moved to pages/creator.js */

function renderGtaSettingsSection() {
  const timezone = getCompanyTimezoneId();
  const hours = getConfiguredShiftHours();
  return `
    <article class="card form-card page-spacer" data-guide="admin-hours">
      <form id="admin-gta-settings-form" class="feature-form">
        <label>
          Fuseau horaire de l'entreprise
          <select name="timezone">
            ${COMPANY_TIMEZONES.map((entry) => `
              <option value="${entry.id}"${timezone === entry.id ? " selected" : ""}>${escapeHtml(entry.label)}</option>`).join("")}
          </select>
      </label>
        <p class="hierarchy-meta">Les heures de pointage et la chronologie s'affichent dans ce fuseau, quel que soit le fuseau du navigateur. R&amp;D : arrivée possible de 08:00 à 09:00, 8 h de travail, retard à partir de 09:01. Administration / RH et les postes Directeur / Directrice : s'ils cliquent sur J'arrive, le compteur et les retards suivent le pointage ; sinon la règle interne applique 8 h en fin de vacation, sans retard.</p>
        <div class="table-wrap">
          <table class="gta-shift-table">
            <thead>
              <tr>
                <th>Département</th>
                <th>Heure d'entrée</th>
                <th>Heure de sortie</th>
              </tr>
            </thead>
            <tbody>
              ${SHIFT_DEPT_META.map(({ code, name }) => `
                <tr>
                  <td><strong>${escapeHtml(name)}</strong></td>
                  <td><input type="time" name="start_${code}" value="${escapeHtml(hours[code].start)}" required></td>
                  <td><input type="time" name="end_${code}" value="${escapeHtml(hours[code].end)}" required></td>
                </tr>`).join("")}
            </tbody>
          </table>
        </div>
        <button type="submit" class="primary">Enregistrer les horaires</button>
      </form>
    </article>`;
}

/* adminPage() moved to pages/admin.js */

function getReportProfiles() {
  if (hasOrgWideAccess()) return appData.orgProfiles.filter(Boolean);
  if (hasDirectReports()) {
    const self = profileById(session?.user?.id) || appData.profile;
    const team = getDescendantProfiles();
    if (!self) return team;
    return [self, ...team.filter((profile) => profile.id !== self.id)];
  }
  return appData.profile ? [appData.profile] : [];
}

function getReportPunches() {
  if (appData.teamPunches?.length) return appData.teamPunches;
  const profile = appData.profile;
  const punches = usesDatabase() ? (appData.punches || []) : getPunches();
  return punches.map((punch) => ({
    user_id: punch.user_id || profile?.id || session?.user?.id,
    punch_type: punch.punch_type || punch.type,
    punched_at: punch.punched_at || punch.time,
    work_location: punch.work_location || punch.workLocation || null,
    profiles: {
      full_name: profile?.full_name || getUserName(),
      email: profile?.email || session?.user?.email || ""
    }
  }));
}

function splitFullName(fullName) {
  const parts = String(fullName || "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return { first: "", last: "" };
  if (parts.length === 1) return { first: parts[0], last: "" };
  return { first: parts[0], last: parts.slice(1).join(" ") };
}

function edsLeaveOverlaps(item, range) {
  const start = leaveDateKey(item.start || item.start_date);
  const end = leaveDateKey(item.end || item.end_date || item.start || item.start_date) || start;
  if (!start) return false;
  return start <= range.end && end >= range.start;
}

function edsLeaveApproved(item) {
  const status = foldAbsenceText(item.status);
  if (!status || status.includes("refus") || status.includes("rejet")) return false;
  if (status.startsWith("a valider") || status.includes("prise en charge")) return false;
  return status.startsWith("approuv") || status.startsWith("valid");
}

function leaveUnitIsHours(item) {
  const unit = String(item?.unit || "").toLowerCase();
  if (unit === "hours") return true;
  if (unit === "days" || unit === "half") return false;
  return leaveIsHoursUnit(item?.type || item?.leave_type || item);
}

function edsBalanceLeaveRange() {
  const today = companyDateKey();
  const eds = getEdsRange();
  return { start: "2000-01-01", end: eds.end > today ? eds.end : today };
}

function edsPaidLeaveTakenByUser(leaves, asOf) {
  const taken = new Map();
  (leaves || []).forEach((item) => {
    const userId = item.userId || item.user_id;
    if (!userId || !edsLeaveApproved(item)) return;
    if (leaveTypeKey(item.type || item.leave_type) !== "cp") return;
    const start = leaveDateKey(item.start || item.start_date);
    if (!start || start > asOf) return;
    const days = edsLeaveDays(item, { start: "1970-01-01", end: asOf });
    if (!(days > 0)) return;
    taken.set(userId, (taken.get(userId) || 0) + days);
  });
  return taken;
}

function edsLeaveDays(item, range) {
  if (leaveUnitIsHours(item)) {
    const hours = Number(item.hours);
    if (hours > 0) {
      if (!range) return hours / 8;
      const allKeys = leaveCoveredDayKeys(item);
      const inRange = leaveCoveredDayKeys(item, range);
      if (allKeys.length > 0 && inRange.length < allKeys.length) {
        return (hours * (inRange.length / allKeys.length)) / 8;
      }
      return hours / 8;
    }
    return Number(item.days) || 0;
  }
  const storedDays = Number(item.days) || 0;
  if (range) {
    const start = leaveDateKey(item.start || item.start_date);
    const end = leaveDateKey(item.end || item.end_date || item.start || item.start_date) || start;
    const fullyInside = Boolean(start && end && start >= range.start && end <= range.end);
    if (fullyInside && storedDays > 0) return storedDays;
    const keys = leaveCoveredDayKeys(item, range).filter((key) => {
      const date = parseLocalDate(key);
      if (Number.isNaN(date.getTime())) return false;
      const weekday = date.getDay();
      return weekday !== 0 && weekday !== 6;
    });
    if (keys.length) return keys.length;
  }
  if (storedDays > 0) return storedDays;
  return Number(item.hours || 0) / 8;
}

function edsLeaveHours(item) {
  if (leaveUnitIsHours(item)) return Number(item.hours) || 0;
  if (Number(item.hours)) return Number(item.hours);
  return Number(item.days || 0) * 8;
}

function leaveCoveredDayKeys(item, range) {
  const start = leaveDateKey(item.start || item.start_date);
  const end = leaveDateKey(item.end || item.end_date || item.start || item.start_date) || start;
  if (!start) return [];
  const from = range?.start && start < range.start ? range.start : start;
  const to = range?.end && end > range.end ? range.end : end;
  if (!from || !to || to < from) return [];
  const keys = [];
  const cursor = parseLocalDate(from);
  const last = parseLocalDate(to);
  if (Number.isNaN(cursor.getTime()) || Number.isNaN(last.getTime())) return [];
  while (cursor <= last) {
    keys.push(toDateKey(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }
  return keys;
}

function importedLeaveHoursByDay(items, range) {
  const map = new Map();
  (items || []).forEach((item) => {
    const days = leaveCoveredDayKeys(item, range);
    if (!days.length) return;
    const share = edsLeaveHours(item) / days.length;
    if (!(share > 0)) return;
    days.forEach((day) => map.set(day, (map.get(day) || 0) + share));
  });
  return map;
}

function edsQty(value) {
  const n = Number(value) || 0;
  if (!n) return 0;
  return Math.round(n * 100) / 100;
}

function edsPayrollOrRecovered(saved, recovered) {
  if (saved != null && String(saved).trim() !== "") return saved;
  if (recovered == null || String(recovered).trim() === "") return "";
  const amount = Number(recovered);
  return Number.isFinite(amount) ? Math.round(amount * 100) / 100 : "";
}

function edsDescription(items) {
  return items.map((item) => {
    const when = item.start ? formatDate(item.start) : "";
    const motif = String(item.motif || item.comment || item.type || "").trim();
    return [when, motif].filter(Boolean).join(" — ");
  }).filter(Boolean).join(" | ");
}

function countComputedUnjustifiedDays(profile, range, daily, leaves) {
  let qty = 0;
  const labels = [];
  const start = parseLocalDate(range?.start);
  const end = parseLocalDate(range?.end);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return { qty: 0, desc: "" };
  const cursor = new Date(start);
  while (cursor <= end) {
    const key = toDateKey(cursor);
    const dayRow = (daily || []).find((row) => row.userId === profile.id && row.dayKey === key) || null;
    const dayLeaves = (leaves || []).filter((item) => leaveCoversPlanningDay(item, key));
    if (isUnjustifiedAbsenceDay(profile, key, { dayRow, dayLeaves })) {
      qty += 1;
      labels.push(formatDate(key));
    }
    cursor.setDate(cursor.getDate() + 1);
  }
  return { qty, desc: labels.join(" | ") };
}

function edsBucketForLeave(type) {
  const normalized = foldAbsenceText(type);
  if (normalized.includes("accident")) return "accident";
  if (normalized.includes("depart")) return "early";
  if (normalized.includes("retard")) return "late";
  const key = leaveTypeKey(type);
  if (key === "hours") return "late";
  if (key === "justified" || key === "maladie") return "justified";
  if (key === "unjustified") return "unjustified";
  if (key === "paternity") return "special";
  if (key === "suspension") return "unjustified";
  return key;
}

function earlyLeaveMinutes(row, profile) {
  if (row?.adminVacationCredit) return 0;
  if (!row.endTime) return 0;
  const importedHours = importedPlannedHours(profile?.id || row.userId, row.dayKey);
  if (importedHours === 0) return 0;
  const shift = getActiveShift(profile, row.dayKey);
  const endMin = Math.floor(companyMinutesOfDay(row.endTime));
  const expected = minutesFromHhmm(shift.earliestEnd || shift.end);
  return Math.max(0, expected - endMin);
}

function currentUserEmail() {
  return String(session?.user?.email || appData.profile?.email || "").trim().toLowerCase();
}

function payrollEmails() {
  const cfg = window.HUMANA_CONFIG || {};
  const list = Array.isArray(cfg.PAYROLL_EMAILS) ? cfg.PAYROLL_EMAILS : [];
  return list.map((item) => String(item || "").trim().toLowerCase()).filter(Boolean);
}

function canViewEdsPayrollColumns() {
  if (isHr()) return true;
  return payrollEmails().includes(currentUserEmail());
}

function canImportEdsPayroll() {
  return canViewReports() && canWriteModule("reports") && (isHr() || canViewEdsPayrollColumns() || explicitModuleAccess(appData.profile));
}

function canEditEdsPayroll() {
  if (!canViewReports() || !canWriteModule("reports")) return false;
  return canViewEdsPayrollColumns() || Boolean(explicitModuleAccess(appData.profile));
}

function edsOffsetMinutes() {
  return appData.companyTimezone === "GMT" ? 0 : 60;
}

function edsClockMonth(now = new Date()) {
  const shifted = new Date(now.getTime() + edsOffsetMinutes() * 60000);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

function edsPeriodIsOpen(range = getEdsRange(), now = new Date()) {
  const end = String(range?.end || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(end)) return false;
  return end.slice(0, 7) >= edsClockMonth(now);
}

function canModifyCurrentEds(range = getEdsRange()) {
  return canEditEdsPayroll() && edsPeriodIsOpen(range);
}

function assertEdsPeriodOpen(range = getEdsRange()) {
  if (!edsPeriodIsOpen(range)) {
    throw new Error("Cette période EDS est close. La modification s'arrête à minuit le dernier jour du mois.");
  }
}

function edsPayrollTouchesClosed(previous, next, now = new Date()) {
  const month = edsClockMonth(now);
  const before = previous && typeof previous === "object" ? previous : {};
  const after = next && typeof next === "object" ? next : {};
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of keys) {
    const end = String(key).split("_").pop() || "";
    const cycleMonth = /^\d{4}-\d{2}-\d{2}$/.test(end) ? end.slice(0, 7) : "";
    if (cycleMonth && cycleMonth >= month) continue;
    if (JSON.stringify(before[key] ?? null) !== JSON.stringify(after[key] ?? null)) return true;
  }
  return false;
}

function edsPayrollFields() {
  return EDS_COLUMNS.filter((col) => col.payroll);
}

function getEdsCycleKey(range = getEdsRange()) {
  return `${range.start}_${range.end}`;
}

function edsPayrollState() {
  const value = appData.edsPayroll;
  return value && typeof value === "object" ? value : {};
}

function getEdsPayrollEntry(userId, range = getEdsRange()) {
  const cycle = edsPayrollState()[getEdsCycleKey(range)];
  const row = cycle && userId ? cycle[userId] : null;
  return row && typeof row === "object" ? row : {};
}

function sanitizeEdsPayrollValue(raw) {
  const text = String(raw ?? "").trim().replace(",", ".");
  if (!text) return "";
  const number = Number(text);
  if (!Number.isFinite(number) || Math.abs(number) > 1e9) return "";
  return String(number);
}

function readEdsPayrollForm(form) {
  const payload = {};
  edsPayrollFields().forEach((field) => {
    const input = form.querySelector(`[name="${field.key}"]`);
    if (!input) return;
    const value = sanitizeEdsPayrollValue(input.value);
    if (value !== "") payload[field.key] = value;
  });
  return payload;
}

async function loadEdsPayroll() {
  if (!usesDatabase()) {
    appData.edsPayroll = loadStore("edsPayroll", {});
    return;
  }
  const { data, error } = await supabaseClient
    .from("app_settings")
    .select("value")
    .eq("key", "eds_payroll")
    .maybeSingle();
  if (error) {
    if (String(error.message || "").includes("does not exist") || String(error.message || "").includes("app_settings")) {
      appData.edsPayroll = {};
      return;
    }
    throw error;
  }
  appData.edsPayroll = data?.value && typeof data.value === "object" && !Array.isArray(data.value)
    ? data.value
    : {};
}

async function saveEdsPayroll(next) {
  if (!canWriteModule("reports")) throw new Error("Droit d'écriture manquant sur Rapports EDS.");
  const value = next && typeof next === "object" ? next : {};
  if (edsPayrollTouchesClosed(edsPayrollState(), value)) {
    throw new Error("Cette période EDS est close. La modification s'arrête à minuit le dernier jour du mois.");
  }
  if (!usesDatabase()) {
    saveStore("edsPayroll", value);
    appData.edsPayroll = value;
    return;
  }
  const { error } = await supabaseClient
    .from("app_settings")
    .upsert({ key: "eds_payroll", value }, { onConflict: "key" });
  if (error) throw error;
  appData.edsPayroll = value;
}

function edsPayrollImports(range = getEdsRange()) {
  const cycle = edsPayrollState()[getEdsCycleKey(range)];
  const list = cycle && cycle._meta && Array.isArray(cycle._meta.imports) ? cycle._meta.imports : [];
  return list;
}

function edsPayrollImportMarkup() {
  if (!canImportEdsPayroll()) return "";
  const range = getEdsRange();
  if (!edsPeriodIsOpen(range)) {
    const imports = edsPayrollImports(range);
    const history = imports.length
      ? `<ul class="eds-import-history">${imports.slice().reverse().map((item) => `
        <li>Période ${escapeHtml(item.period || edsPeriodLabel(range))} · ${escapeHtml(item.fileName || "fichier")} · ${Number(item.matched) || 0} collaborateur${Number(item.matched) > 1 ? "s" : ""}</li>`).join("")}</ul>`
      : `<p class="hierarchy-meta">Aucun fichier de primes enregistré sur cette période.</p>`;
    return `
    <article class="card form-card page-spacer">
      ${cardHeading("Import des éléments de paie")}
      <p class="data-note">Cette période est close. Les éléments de paie ne peuvent plus être modifiés après minuit le dernier jour du mois.</p>
      ${history}
    </article>`;
  }
  const imports = edsPayrollImports(range);
  const history = imports.length
    ? `<ul class="eds-import-history">${imports.slice().reverse().map((item) => `
        <li>Période ${escapeHtml(item.period || edsPeriodLabel(range))} · ${escapeHtml(item.fileName || "fichier")} · ${Number(item.matched) || 0} collaborateur${Number(item.matched) > 1 ? "s" : ""}</li>`).join("")}</ul>`
    : `<p class="hierarchy-meta">Aucun fichier de primes enregistré sur cette période.</p>`;
  return `
    <article class="card form-card page-spacer">
      ${cardHeading("Import des éléments de paie")}
      <form id="eds-payroll-import" class="feature-form">
        <div class="form-row">
          <label>
            Début de la période de paie
            <input type="date" name="start" value="${escapeHtml(range.start)}" required>
          </label>
          <label>
            Fin de la période de paie
            <input type="date" name="end" value="${escapeHtml(range.end)}" required>
          </label>
          <label>
            Fichier
            <input type="file" name="file" accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" required>
          </label>
        </div>
        <div class="team-punches-actions">
          <button type="submit" class="primary">Importer les primes</button>
          <button type="button" id="eds-payroll-template" class="outline-button">Télécharger le modèle</button>
        </div>
        <p id="eds-import-result" class="hierarchy-meta" hidden></p>
      </form>
      ${history}
    </article>`;
}

function mapEdsImportHeaders(rawHeaders) {
  const used = new Set();
  return rawHeaders.map((raw) => {
    const text = foldPlanningToken(raw);
    if (!text) return "";
    if (!used.has("prenom") && text.includes("prenom")) {
      used.add("prenom");
      return "prenom";
    }
    if (!used.has("matricule") && (text.includes("matricule") || text.includes("cegid") || (text.includes("id") && text.includes("employ")))) {
      used.add("matricule");
      return "matricule";
    }
    if (!used.has("nom") && (text === "nom" || text === "name")) {
      used.add("nom");
      return "nom";
    }
    const field = edsPayrollFields().find((col) => !used.has(col.key) && (foldPlanningToken(col.label) === text || col.key === text));
    if (!field) return "";
    used.add(field.key);
    return field.key;
  });
}

function parseEdsImportAmount(raw) {
  return sanitizeEdsPayrollValue(String(raw ?? "").replace(/\s/g, ""));
}

function matchEdsImportProfile(row) {
  const profiles = getReportProfiles();
  const matricule = String(row.matricule || "").replace(/\s+/g, "").toLowerCase();
  if (matricule) {
    const hits = profiles.filter((profile) => String(getProfileMatricule(profile.id) || profile.matricule || "").replace(/\s+/g, "").toLowerCase() === matricule);
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) return null;
  }
  const nom = foldPlanningToken(row.nom);
  const prenom = foldPlanningToken(row.prenom);
  if (!nom || !prenom) return null;
  const named = profiles.filter((profile) => {
    const names = splitFullName(profile.full_name);
    return foldPlanningToken(names.last) === nom && foldPlanningToken(names.first) === prenom;
  });
  return named.length === 1 ? named[0] : null;
}

async function readEdsImportGrid(file) {
  const name = String(file?.name || "").toLowerCase();
  if (name.endsWith(".csv") || file?.type === "text/csv") {
    return parseCsvGrid(await file.text());
  }
  return parseXlsxGrid(await file.arrayBuffer());
}

async function importEdsPayrollFile(file, range) {
  assertEdsPeriodOpen(range);
  const grid = await readEdsImportGrid(file);
  if (!grid.length) throw new Error("Le fichier est vide.");
  const headers = mapEdsImportHeaders(grid[0] || []);
  const payrollKeys = headers.filter((key) => edsPayrollFields().some((field) => field.key === key));
  if (!headers.includes("matricule") && !(headers.includes("nom") && headers.includes("prenom"))) {
    throw new Error("Le fichier doit contenir une colonne Matricule, ou les colonnes Nom et Prénom.");
  }
  if (!payrollKeys.length) {
    throw new Error("Aucune colonne de prime reconnue. Utilisez le modèle ou les titres des colonnes en jaune.");
  }
  const unmatched = [];
  const updates = [];
  grid.slice(1).forEach((cells, index) => {
    const row = {};
    headers.forEach((key, cellIndex) => {
      if (key) row[key] = cells[cellIndex];
    });
    const values = {};
    payrollKeys.forEach((key) => {
      const value = parseEdsImportAmount(row[key]);
      if (value !== "") values[key] = value;
    });
    if (!Object.keys(values).length && !String(row.matricule || row.nom || row.prenom || "").trim()) return;
    const profile = matchEdsImportProfile(row);
    if (!profile) {
      const label = [row.matricule, row.nom, row.prenom].map((part) => String(part || "").trim()).filter(Boolean).join(" ");
      unmatched.push(label || `ligne ${index + 2}`);
      return;
    }
    if (!Object.keys(values).length) return;
    updates.push({ id: profile.id, values });
  });
  if (!updates.length) {
    throw new Error(unmatched.length
      ? `Aucun collaborateur reconnu. Exemples : ${unmatched.slice(0, 5).join(", ")}.`
      : "Le fichier ne contient aucune prime à enregistrer.");
  }
  const cycleKey = getEdsCycleKey(range);
  const next = { ...edsPayrollState() };
  const cycle = { ...(next[cycleKey] || {}) };
  updates.forEach((item) => {
    cycle[item.id] = { ...(cycle[item.id] || {}), ...item.values };
  });
  const previousMeta = cycle._meta && typeof cycle._meta === "object" ? cycle._meta : {};
  const imports = Array.isArray(previousMeta.imports) ? previousMeta.imports.slice() : [];
  imports.push({
    period: edsPeriodLabel(range),
    start: range.start,
    end: range.end,
    fileName: String(file.name || "fichier").slice(0, 180),
    at: new Date().toISOString(),
    matched: updates.length,
    unmatched: unmatched.slice(0, 30)
  });
  cycle._meta = { ...previousMeta, imports };
  next[cycleKey] = cycle;
  await saveEdsPayroll(next);
  return { matched: updates.length, unmatched };
}

function closeEdsPayrollDialog() {
  document.removeEventListener("keydown", onEdsPayrollKeydown);
  document.getElementById("eds-payroll-overlay")?.remove();
}

function onEdsPayrollKeydown(event) {
  if (event.key === "Escape") closeEdsPayrollDialog();
}

function edsPayrollFilterValues(form) {
  return {
    managerId: String(form?.querySelector('select[name="managerId"]')?.value || ""),
    department: String(form?.querySelector('select[name="department"]')?.value || ""),
    query: String(form?.querySelector('input[name="query"]')?.value || "")
  };
}

function filterEdsPayrollProfiles({ managerId = "", department = "", query = "" } = {}) {
  const needle = String(query || "").trim().toLowerCase();
  const dept = String(department || "").trim().toLowerCase();
  return getReportProfiles().filter((profile) => {
    if (managerId && String(profile.manager_id || "") !== managerId) return false;
    if (dept && String(profile.department || "").trim().toLowerCase() !== dept) return false;
    if (!needle) return true;
    const hay = `${profile.full_name || ""} ${profile.email || ""} ${getProfileMatricule(profile.id) || profile.matricule || ""} ${profile.department || ""} ${managerName(profile.manager_id)}`.toLowerCase();
    return hay.includes(needle);
  });
}

function edsPayrollDepartmentOptions(selected = "") {
  const departments = [...new Set(getReportProfiles()
    .map((profile) => String(profile.department || "").trim())
    .filter(Boolean))]
    .sort((left, right) => left.localeCompare(right, "fr"));
  return [`<option value="">Tous les départements</option>`]
    .concat(departments.map((name) => `<option value="${escapeHtml(name)}"${name === selected ? " selected" : ""}>${escapeHtml(name)}</option>`))
    .join("");
}

function edsPayrollManagerOptions(selected = "") {
  const managerIds = [...new Set(getReportProfiles().map((profile) => profile.manager_id).filter(Boolean))];
  const managers = managerIds
    .map((id) => profileById(id))
    .filter(Boolean)
    .sort((left, right) => String(left.full_name || "").localeCompare(String(right.full_name || ""), "fr"));
  return [`<option value="">Tous les managers</option>`]
    .concat(managers.map((manager) => `<option value="${escapeHtml(manager.id)}"${manager.id === selected ? " selected" : ""}>${escapeHtml(manager.full_name || manager.email || manager.id)}</option>`))
    .join("");
}

function edsPayrollUserOptions(selectedId, filters) {
  const profiles = filterEdsPayrollProfiles(filters);
  if (!profiles.length) return `<option value="">Aucun collaborateur</option>`;
  const current = profiles.some((profile) => profile.id === selectedId) ? selectedId : profiles[0].id;
  return profiles.map((profile) => {
    const extra = [getProfileMatricule(profile.id), profile.department].filter(Boolean).join(" · ");
    const label = extra
      ? `${profile.full_name || profile.email || profile.id} · ${extra}`
      : (profile.full_name || profile.email || profile.id);
    return `<option value="${escapeHtml(profile.id)}"${profile.id === current ? " selected" : ""}>${escapeHtml(label)}</option>`;
  }).join("");
}

function edsPayrollPeopleMarkup(selectedIds, filters = {}) {
  const selected = selectedIds instanceof Set
    ? selectedIds
    : new Set(Array.isArray(selectedIds) ? selectedIds : selectedIds ? [selectedIds] : []);
  const profiles = filterEdsPayrollProfiles(filters);
  if (!profiles.length) return `<p class="empty-state">Aucun collaborateur.</p>`;
  return profiles.map((profile) => {
    const extra = [getProfileMatricule(profile.id), profile.department, managerName(profile.manager_id)]
      .filter((item) => item && item !== "—")
      .join(" · ");
    return `
    <label class="eds-payroll-person">
      <input type="checkbox" name="people" value="${escapeHtml(profile.id)}"${selected.has(profile.id) ? " checked" : ""}>
      <span>
        <strong>${escapeHtml(profile.full_name || "Collaborateur")}</strong>
        <small>${escapeHtml(extra || profile.email || "")}</small>
      </span>
    </label>`;
  }).join("");
}

function edsPayrollFieldsMarkup(values) {
  return edsPayrollFields().map((field) => {
    const current = values[field.key] ?? "";
    return `
      <label>
        ${escapeHtml(field.label)}
        <input type="text" inputmode="decimal" name="${escapeHtml(field.key)}" value="${escapeHtml(current)}" autocomplete="off">
      </label>`;
  }).join("");
}

function openEdsPayrollDialog(mode = "one") {
  if (!canModifyCurrentEds()) return;
  closeEdsPayrollDialog();
  const range = getEdsRange();
  const profiles = getReportProfiles();
  const firstId = profiles[0]?.id || "";
  const overlay = document.createElement("div");
  overlay.id = "eds-payroll-overlay";
  overlay.className = "eds-payroll-overlay";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-labelledby", "eds-payroll-title");
  overlay.innerHTML = `
    <form id="eds-payroll-form" class="eds-payroll-card">
      <div class="eds-payroll-head">
        <div>
          <h3 id="eds-payroll-title">Éléments de paie</h3>
          <p class="hierarchy-meta">Cycle du ${escapeHtml(formatDate(range.start))} au ${escapeHtml(formatDate(range.end))}. Les heures calculées (retards, HS) restent issues des pointages.</p>
        </div>
        <button type="button" class="outline-button" data-eds-payroll-close>Fermer</button>
      </div>
      <div class="eds-payroll-tabs" role="tablist">
        <button type="button" class="eds-payroll-tab${mode === "one" ? " is-active" : ""}" data-eds-mode="one" aria-pressed="${mode === "one" ? "true" : "false"}">Individuel</button>
        <button type="button" class="eds-payroll-tab${mode === "mass" ? " is-active" : ""}" data-eds-mode="mass" aria-pressed="${mode === "mass" ? "true" : "false"}">En masse</button>
      </div>
      <div class="form-row eds-payroll-org-filters">
        <label>
          Manager
          <select name="managerId">${edsPayrollManagerOptions()}</select>
        </label>
        <label>
          Département
          <select name="department">${edsPayrollDepartmentOptions()}</select>
        </label>
      </div>
      <div class="eds-payroll-pane" data-eds-pane="one"${mode === "one" ? "" : " hidden"}>
        <label>
          Collaborateur
          <select name="userId">${edsPayrollUserOptions(firstId, {})}</select>
        </label>
      </div>
      <div class="eds-payroll-pane" data-eds-pane="mass"${mode === "mass" ? "" : " hidden"}>
        <div class="eds-payroll-mass-tools">
          <input type="search" name="query" placeholder="Nom, prénom, matricule" autocomplete="off">
          <button type="button" class="outline-button" data-eds-select-all>Tout cocher</button>
          <button type="button" class="outline-button" data-eds-select-none>Tout décocher</button>
        </div>
        <p class="data-note">Cochez les personnes, puis saisissez uniquement les champs à appliquer (les cases vides n'écrasent rien).</p>
        <div class="eds-payroll-people" id="eds-payroll-people">${edsPayrollPeopleMarkup("", {})}</div>
      </div>
      <div class="eds-payroll-fields" id="eds-payroll-fields">${edsPayrollFieldsMarkup(mode === "mass" ? {} : (firstId ? getEdsPayrollEntry(firstId, range) : {}))}</div>
      <div class="eds-payroll-actions">
        <button type="button" class="outline-button" data-eds-payroll-close>Annuler</button>
        <button type="submit" class="primary">Enregistrer</button>
      </div>
    </form>`;
  document.body.appendChild(overlay);
  document.addEventListener("keydown", onEdsPayrollKeydown);
  bindEdsPayrollDialog(overlay, range);
}

function bindEdsPayrollDialog(overlay, range) {
  const form = overlay.querySelector("#eds-payroll-form");
  const peopleBox = overlay.querySelector("#eds-payroll-people");
  const selected = new Set();
  overlay.edsSelected = selected;
  const close = () => closeEdsPayrollDialog();
  const refreshFilteredPeople = () => {
    const filters = edsPayrollFilterValues(form);
    const userSelect = form?.querySelector('select[name="userId"]');
    const previous = String(userSelect?.value || "");
    if (userSelect) userSelect.innerHTML = edsPayrollUserOptions(previous, filters);
    if (peopleBox) peopleBox.innerHTML = edsPayrollPeopleMarkup(selected, filters);
    const oneVisible = overlay.querySelector('[data-eds-pane="one"]') && !overlay.querySelector('[data-eds-pane="one"]').hidden;
    if (oneVisible) {
      const userId = String(userSelect?.value || "");
      const fields = overlay.querySelector("#eds-payroll-fields");
      if (fields && userId !== previous) {
        fields.innerHTML = edsPayrollFieldsMarkup(userId ? getEdsPayrollEntry(userId, range) : {});
      }
    }
  };
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) close();
  });
  overlay.querySelectorAll("[data-eds-payroll-close]").forEach((button) => {
    button.addEventListener("click", close);
  });
  overlay.querySelectorAll("[data-eds-mode]").forEach((button) => {
    button.addEventListener("click", () => {
      const mode = button.dataset.edsMode;
      overlay.querySelectorAll("[data-eds-mode]").forEach((tab) => {
        const active = tab.dataset.edsMode === mode;
        tab.classList.toggle("is-active", active);
        tab.setAttribute("aria-pressed", active ? "true" : "false");
      });
      overlay.querySelectorAll("[data-eds-pane]").forEach((pane) => {
        pane.hidden = pane.dataset.edsPane !== mode;
      });
      const fields = overlay.querySelector("#eds-payroll-fields");
      if (mode === "one") {
        refreshFilteredPeople();
        const userId = String(form?.querySelector('select[name="userId"]')?.value || "");
        if (fields) fields.innerHTML = edsPayrollFieldsMarkup(userId ? getEdsPayrollEntry(userId, range) : {});
      } else if (mode === "mass" && fields) {
        refreshFilteredPeople();
        fields.innerHTML = edsPayrollFieldsMarkup({});
      }
    });
  });
  form?.querySelector('select[name="userId"]')?.addEventListener("change", (event) => {
    const userId = event.currentTarget.value;
    const fields = overlay.querySelector("#eds-payroll-fields");
    if (fields) fields.innerHTML = edsPayrollFieldsMarkup(userId ? getEdsPayrollEntry(userId, range) : {});
  });
  const queryInput = form?.querySelector('input[name="query"]');
  peopleBox?.addEventListener("change", (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.name !== "people") return;
    if (input.checked) selected.add(input.value);
    else selected.delete(input.value);
  });
  queryInput?.addEventListener("input", refreshFilteredPeople);
  form?.querySelector('select[name="managerId"]')?.addEventListener("change", refreshFilteredPeople);
  form?.querySelector('select[name="department"]')?.addEventListener("change", refreshFilteredPeople);
  overlay.querySelector("[data-eds-select-all]")?.addEventListener("click", () => {
    overlay.querySelectorAll('#eds-payroll-people input[name="people"]').forEach((input) => {
      input.checked = true;
      selected.add(input.value);
    });
  });
  overlay.querySelector("[data-eds-select-none]")?.addEventListener("click", () => {
    selected.clear();
    overlay.querySelectorAll('#eds-payroll-people input[name="people"]').forEach((input) => { input.checked = false; });
  });
  form?.addEventListener("submit", (event) => {
    event.preventDefault();
    const massVisible = overlay.querySelector('[data-eds-pane="mass"]') && !overlay.querySelector('[data-eds-pane="mass"]').hidden;
    const payload = readEdsPayrollForm(form);
    let userIds = [];
    if (massVisible) {
      userIds = [...selected];
      if (!userIds.length) {
        alert("Cochez au moins un collaborateur.");
        return;
      }
      if (!Object.keys(payload).length) {
        alert("Saisissez au moins un élément de paie à appliquer.");
        return;
      }
    } else {
      const userId = String(form.querySelector('select[name="userId"]')?.value || "");
      if (!userId) {
        alert("Choisissez un collaborateur.");
        return;
      }
      userIds = [userId];
    }
    const allowed = new Set(getReportProfiles().map((profile) => profile.id));
    userIds = userIds.filter((id) => allowed.has(id));
    if (!userIds.length) {
      alert("Aucun collaborateur autorisé.");
      return;
    }
    const cycleKey = getEdsCycleKey(range);
    const next = { ...edsPayrollState() };
    const cycle = { ...(next[cycleKey] || {}) };
    userIds.forEach((userId) => {
      if (massVisible) {
        cycle[userId] = { ...(cycle[userId] || {}), ...payload };
        return;
      }
      const previous = { ...(cycle[userId] || {}) };
      edsPayrollFields().forEach((field) => {
        const input = form.querySelector(`[name="${field.key}"]`);
        if (!input) return;
        const value = sanitizeEdsPayrollValue(input.value);
        if (value === "") delete previous[field.key];
        else previous[field.key] = value;
      });
      cycle[userId] = previous;
    });
    next[cycleKey] = cycle;
    const submit = form.querySelector('button[type="submit"]');
    if (submit) submit.disabled = true;
    Promise.resolve(saveEdsPayroll(next))
      .then(() => {
        closeEdsPayrollDialog();
        if (currentPage === "reports") refreshPageContent();
      })
      .catch((error) => {
        if (submit) submit.disabled = false;
        alert(formatAppError(error) || "Impossible d'enregistrer les éléments de paie.");
      });
  });
}

function edsPayrollDateLabel(range = getEdsRange()) {
  const end = String(range?.end || "");
  const match = /^(\d{4})-(\d{2})-\d{2}$/.exec(end);
  if (!match) return "";
  return `${match[2]}-${match[1]}`;
}

const EDS_COLUMNS = [
  { key: "datePaie", label: "Date" },
  { key: "statut", label: "Statut" },
  { key: "nom", label: "Nom" },
  { key: "prenom", label: "Prénom" },
  { key: "matricule", label: "Matricule" },
  { key: "departement", label: "Département" },
  { key: "dateAnciennete", label: "Date d'ancienneté" },
  { key: "profil", label: "Profil" },
  { key: "dateEntree", label: "Date d'entrée" },
  { key: "dateSortie", label: "Date de sortie" },
  { key: "departAnticipe", label: "Départ anticipé" },
  { key: "departAnticipeDesc", label: "Départ anticipé Description" },
  { key: "retard", label: "Retard" },
  { key: "retardDesc", label: "Retard Description" },
  { key: "absInjust", label: "Absence injustifiée" },
  { key: "absInjustDesc", label: "Absence injustifiée Description" },
  { key: "absJust", label: "Absences justifiées" },
  { key: "absJustDesc", label: "Absences justifiées Description" },
  { key: "accident", label: "Accident du travail" },
  { key: "accidentDesc", label: "Accident du travail Description" },
  { key: "cp", label: "Congés payés" },
  { key: "cpDesc", label: "Congés payés Description" },
  { key: "special", label: "Congés spéciaux" },
  { key: "specialDesc", label: "Congés spéciaux Description" },
  { key: "unpaid", label: "Congés sans solde" },
  { key: "unpaidDesc", label: "Congés sans solde Description" },
  { key: "maternity", label: "Maternité" },
  { key: "maternityDesc", label: "Maternité Description" },
  { key: "recup", label: "Récupération" },
  { key: "recupDesc", label: "Récupération Description" },
  { key: "primesExcept", label: "Primes except", payroll: true },
  { key: "primeOutbound", label: "Prime outbound", payroll: true },
  { key: "primeProjet", label: "Prime projet", payroll: true },
  { key: "primeChallenge", label: "Prime challenge", payroll: true },
  { key: "primeEid", label: "Prime Eid - Exonérée", payroll: true },
  { key: "primeParrainage", label: "Prime parrainage", payroll: true },
  { key: "primeLangue", label: "Prime langue", payroll: true },
  { key: "primeProd", label: "Prime productivité", payroll: true },
  { key: "regulM1", label: "Régul M-1", payroll: true },
  { key: "primeAnciennete", label: "Prime ancienneté", payroll: true },
  { key: "hs100", label: "Heures sup 100%", payroll: true },
  { key: "hs125", label: "Heures sup 125% (entre 5h et 20h)", payroll: true },
  { key: "hs150", label: "Heures sup 150% (entre 20h et 5h)", payroll: true },
  { key: "avance", label: "Avance (à déduire)", payroll: true },
  { key: "preavis", label: "Retenues préavis (Jrs)", payroll: true },
  { key: "chifaa", label: "Chifaa Monde", payroll: true },
  { key: "retraiteSal", label: "% Retraite salariale", payroll: true },
  { key: "retraitePat", label: "% Retraite patronale", payroll: true },
  { key: "salaireBrut", label: "Salaire mensuel brut", payroll: true },
  { key: "salaireNet", label: "Salaire mensuel net", payroll: true },
  { key: "soldeConge", label: "Solde de congé" },
  { key: "totalHeuresAbs", label: "Total Heures Absences" },
  { key: "joursTravailles", label: "Jours travaillés" },
  { key: "primesFixesPror", label: "Primes fixes pror.", payroll: true },
  { key: "variablePror", label: "Variable Pror.", payroll: true },
  { key: "salaireEstime", label: "Salaire estimé", payroll: true },
  { key: "commentaires", label: "Commentaires" },
  { key: "absHorsRetard", label: "Absences Hors Retard" },
  { key: "unpaidHours", label: "Congé Sans Solde H" },
  { key: "totalAbsJut", label: "Total ABS JUT" },
  { key: "primeProjet2", label: "Prime Projet", payroll: true },
  { key: "primeOutbound2", label: "Prime Outbound", payroll: true }
];

function visibleEdsColumns() {
  const showPayroll = canViewEdsPayrollColumns();
  return EDS_COLUMNS.filter((col) => !col.payroll || showPayroll);
}

function buildEdsRows() {
  const range = getEdsRange();
  const profiles = getReportProfiles().filter((profile) => profileVisibleInRange(profile, range));
  const punches = getReportPunches();
  const daily = summarizeTeamPunchesByDay(punches, range.start, range.end);
  const leaves = getMergedLeaveRequests();
  const asOf = companyDateKey();
  const cpTakenByUser = edsPaidLeaveTakenByUser(leaves, asOf);
  return profiles.map((profile) => {
    const days = daily.filter((row) => row.userId === profile.id && profileActiveOnDay(profile, row.dayKey));
    let planned = 0;
    let realized = 0;
    let delayMin = 0;
    let earlyMin = 0;
    let missing = 0;
    let otMs = 0;
    let workedDays = 0;
    const delayDays = [];
    const earlyDays = [];
    const mine = leaves.filter((item) => (
      (item.userId || item.user_id || session?.user?.id) === profile.id
      && edsLeaveApproved(item)
      && edsLeaveOverlaps(item, range)
    ));
    const byBucket = (bucket) => mine.filter((item) => edsBucketForLeave(item.type) === bucket);
    const pack = (bucket, unit = "days") => {
      const items = byBucket(bucket);
      const qty = items.reduce((sum, item) => sum + (unit === "hours" ? edsLeaveHours(item) : edsLeaveDays(item, range)), 0);
      return { qty: edsQty(qty), desc: edsDescription(items) };
    };

    const lateLeave = pack("late", "hours");
    const earlyLeave = pack("early", "hours");
    const importedLateByDay = importedLeaveHoursByDay(byBucket("late"), range);
    const importedEarlyByDay = importedLeaveHoursByDay(byBucket("early"), range);
    days.forEach((row) => {
      const stats = analyzeWorkedDay(row, profile);
      planned += stats.plannedMs;
      realized += stats.realizedMs;
      missing += stats.missingMs;
      otMs += stats.payableOtMs;
      if (stats.realizedMs > 0) workedDays += 1;
      if (!(importedLateByDay.get(row.dayKey) > 0) && stats.delayMin > 0) {
        delayMin += stats.delayMin;
        delayDays.push(`${formatDate(row.dayKey)} — ${stats.delayMin} min`);
      }
      if (!(importedEarlyByDay.get(row.dayKey) > 0)) {
        const early = earlyLeaveMinutes(row, profile);
        if (early > 0) {
          earlyMin += early;
          earlyDays.push(`${formatDate(row.dayKey)} — ${early} min`);
        }
      }
    });
    const unjustLeave = pack("unjustified");
    const computedUnjust = countComputedUnjustifiedDays(profile, range, days, mine);
    const unjust = {
      qty: edsQty(unjustLeave.qty + computedUnjust.qty),
      desc: [unjustLeave.desc, computedUnjust.desc].filter(Boolean).join(" | ")
    };
    const just = pack("justified");
    const accident = pack("accident");
    const cp = pack("cp");
    const special = pack("special");
    const unpaid = pack("unpaid");
    const maternity = pack("maternity");
    const recup = pack("recup");

    const retardHours = edsQty(delayMin / 60 + lateLeave.qty);
    const earlyHours = edsQty(earlyMin / 60 + earlyLeave.qty);
    const names = splitFullName(profile.full_name);
    const hired = getHiredAt(profile);
    const hiredKey = hired ? String(hired).slice(0, 10) : "";
    const employment = profile.employment_status || "active";
    const statut = employment === "departed"
      ? "Démissionnaire"
      : employment === "leaving"
        ? "Départ prévu"
        : hiredKey && hiredKey > range.end
          ? "Non entré"
          : "Actif";
    const seniority = profile.seniority_date || hired;
    const shift = getProfileShift(profile);
    const cpBalance = Math.max(0, accruedLeaveDays(profile) - (cpTakenByUser.get(profile.id) || 0));
    const absenceDays = unjust.qty + just.qty + accident.qty + cp.qty + special.qty + unpaid.qty + maternity.qty + recup.qty;
    const totalHeuresAbs = edsQty(absenceDays * 8 + earlyHours + retardHours);
    const absHorsRetard = edsQty(absenceDays * 8 + earlyHours);
    const hsHours = edsQty(otMs / 3600000);
    const showPayroll = canViewEdsPayrollColumns();

    const row = {
      datePaie: edsPayrollDateLabel(range),
      statut,
      nom: names.last,
      prenom: names.first,
      matricule: getProfileMatricule(profile.id),
      departement: profile.department || "",
      dateAnciennete: seniority ? formatDate(seniority) : "",
      profil: profile.job_title || shift.label || "",
      dateEntree: hired ? formatDate(hired) : "",
      dateSortie: profile.left_at ? formatDate(profile.left_at) : "",
      departAnticipe: earlyHours,
      departAnticipeDesc: [earlyLeave.desc, earlyDays.join(" | ")].filter(Boolean).join(" | "),
      retard: retardHours,
      retardDesc: [lateLeave.desc, delayDays.join(" | ")].filter(Boolean).join(" | "),
      absInjust: unjust.qty,
      absInjustDesc: unjust.desc,
      absJust: just.qty,
      absJustDesc: just.desc,
      accident: accident.qty,
      accidentDesc: accident.desc,
      cp: cp.qty,
      cpDesc: cp.desc,
      special: special.qty,
      specialDesc: special.desc,
      unpaid: unpaid.qty,
      unpaidDesc: unpaid.desc,
      maternity: maternity.qty,
      maternityDesc: maternity.desc,
      recup: recup.qty,
      recupDesc: recup.desc,
      soldeConge: edsQty(cpBalance),
      totalHeuresAbs,
      joursTravailles: workedDays,
      commentaires: "",
      absHorsRetard,
      unpaidHours: edsQty(unpaid.qty * 8),
      totalAbsJut: just.qty,
      planned,
      realized,
      missing,
      range
    };
    if (showPayroll) {
      const saved = getEdsPayrollEntry(profile.id, range);
      Object.assign(row, {
        primesExcept: saved.primesExcept ?? 0,
        primeOutbound: saved.primeOutbound ?? 0,
        primeProjet: saved.primeProjet ?? 0,
        primeChallenge: saved.primeChallenge ?? 0,
        primeEid: saved.primeEid ?? 0,
        primeParrainage: saved.primeParrainage ?? 0,
        primeLangue: saved.primeLangue ?? 0,
        primeProd: saved.primeProd ?? 0,
        regulM1: saved.regulM1 ?? 0,
        primeAnciennete: saved.primeAnciennete ?? 0,
        hs100: saved.hs100 ?? 0,
        hs125: saved.hs125 ?? hsHours,
        hs150: saved.hs150 ?? 0,
        avance: saved.avance ?? 0,
        preavis: saved.preavis ?? 0,
        chifaa: saved.chifaa ?? 0,
        retraiteSal: saved.retraiteSal ?? "",
        retraitePat: saved.retraitePat ?? "",
        salaireBrut: edsPayrollOrRecovered(saved.salaireBrut, profile.fixed_gross_salary),
        salaireNet: saved.salaireNet ?? "",
        primesFixesPror: saved.primesFixesPror ?? 0,
        variablePror: saved.variablePror ?? 0,
        salaireEstime: saved.salaireEstime ?? "",
        primeProjet2: saved.primeProjet2 ?? 0,
        primeOutbound2: saved.primeOutbound2 ?? 0
      });
    }
    return row;
  });
}

function edsRowCells(row, columns = visibleEdsColumns()) {
  return columns.map((col) => row[col.key] ?? "");
}

const PLANNING_DEPTS = [
  { id: "all", label: "Tous", hint: "Tous les agents du périmètre, y compris le planning importé." },
  { id: "rnd", label: "R&D", hint: "Arrivée 08h–09h · 8h de travail · retard après 09h · 3 j. de télétravail par semaine." },
  { id: "cs", label: "CS", hint: "08h–17h · 2 j. de télétravail par semaine." },
  { id: "ces", label: "CES", hint: "08h–17h · 2 j. de télétravail par semaine." },
  { id: "adm", label: "Administration", hint: "8h de travail · J'arrive = compteur et retards · sans clic = règle interne · 2 j. de télétravail par semaine." }
];

const PLANNING_CODES = [
  { code: "PR", label: "Présent sur site" },
  { code: "TT", label: "Télétravail" },
  { code: "RE", label: "Retard" },
  { code: "DP", label: "Départ anticipé" },
  { code: "AJ", label: "Absence justifiée" },
  { code: "AI", label: "Absence injustifiée" },
  { code: "CP", label: "Congés payés" },
  { code: "MA", label: "Maternité" },
  { code: "PA", label: "Paternité" },
  { code: "SS", label: "Sans solde" },
  { code: "RC", label: "Récupération" },
  { code: "DE", label: "Déplacement" },
  { code: "MP", label: "Mise à pied" },
  { code: "SP", label: "Congé spécial" },
  { code: "EC", label: "Écart d'heures (R&D)" },
  { code: "AB", label: "Horaires non renseignés" },
  { code: "FER", label: "Jour férié" }
];

const PLANNING_COMPUTED_CODES = new Set(["RE", "DP", "EC", "AB"]);
const PLANNING_ABSENCE_CODES = new Set(["CP", "AJ", "AI", "MA", "PA", "SS", "RC", "MP", "SP", "FER"]);
const PLANNING_MANUAL_CODES = PLANNING_CODES.filter((item) => item.code === "PR" || item.code === "TT" || item.code === "DP");
const PLANNING_HYBRID_DAYS = [
  { id: "1", label: "Lundi" },
  { id: "2", label: "Mardi" },
  { id: "3", label: "Mercredi" },
  { id: "4", label: "Jeudi" },
  { id: "5", label: "Vendredi" },
  { id: "6", label: "Samedi" },
  { id: "0", label: "Dimanche" }
];

const PLANNING_KIND_MAP = {
  P: "PR", PRES: "PR", PRESENT: "PR", PRESENCE: "PR", PR: "PR",
  TT: "TT", TELETRAVAIL: "TT", REMOTE: "TT",
  RE: "RE", RETARD: "RE",
  DP: "DP", DEPART: "DP",
  AJ: "AJ", AI: "AI",
  CP: "CP", CONGES: "CP",
  MA: "MA", MATERNITE: "MA",
  PA: "PA", PATERNITE: "PA",
  SS: "SS",
  RC: "RC", RTT: "RC", RECUP: "RC",
  DE: "DE",
  MP: "MP",
  SP: "SP",
  EC: "EC",
  AB: "AB",
  FER: "FER", FERIE: "FER", JF: "FER"
};

const FR_PLANNING_MONTHS = {
  janvier: 0, fevrier: 1, mars: 2, avril: 3, mai: 4, juin: 5,
  juillet: 6, aout: 7, septembre: 8, octobre: 9, novembre: 10, decembre: 11
};

function foldPlanningToken(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function normalizeMatriculeId(value) {
  const text = String(value ?? "").trim().replace(/\s+/g, "");
  if (!text || text === "-" || text === "0") return "";
  if (/^\d+(\.0+)?$/.test(text)) return String(Math.round(Number(text)));
  return text.toUpperCase();
}

function parseFrenchPlanningDate(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
  const slash = text.match(/^(\d{1,2})[/.](\d{1,2})[/.](\d{2,4})$/);
  if (slash) {
    const year = slash[3].length === 2 ? `20${slash[3]}` : slash[3];
    return `${year}-${slash[2].padStart(2, "0")}-${slash[1].padStart(2, "0")}`;
  }
  const folded = foldPlanningToken(text);
  const named = folded.match(/(\d{1,2})\s+([a-z]+)\s+(\d{4})/);
  if (named && Object.prototype.hasOwnProperty.call(FR_PLANNING_MONTHS, named[2])) {
    const month = FR_PLANNING_MONTHS[named[2]] + 1;
    return `${named[3]}-${String(month).padStart(2, "0")}-${named[1].padStart(2, "0")}`;
  }
  const serial = Number(text);
  if (Number.isFinite(serial) && serial > 20000 && serial < 90000) {
    const utc = new Date(Date.UTC(1899, 11, 30) + Math.round(serial) * 86400000);
    return utc.toISOString().slice(0, 10);
  }
  return "";
}

function parsePlanningHoursValue(value) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  if (/^\d+([.,]\d+)?$/.test(text)) {
    const n = Number(text.replace(",", "."));
    return Number.isFinite(n) ? Math.max(0, n) : null;
  }
  const clock = text.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!clock) return null;
  return Math.round((Number(clock[1]) + Number(clock[2]) / 60 + Number(clock[3] || 0) / 3600) * 100) / 100;
}

function mapPlanningHeader(raw) {
  const text = foldPlanningToken(raw);
  if (!text) return "";
  if (text.includes("cegid") || text.includes("matricule") || (text.includes("id") && text.includes("employ"))) return "matricule";
  if (text.includes("nomferie") || text.includes("ferie")) return "holiday";
  if (text.includes("location") || text === "lieu") return "location";
  if ((text.includes("heure") && text.includes("plann")) || text === "heureplanning") return "duration";
  if (text === "heures" || text === "heure") return "hoursCol";
  if (text === "valeur" || text === "code" || text === "type") return "value";
  if (text.includes("departement") || text === "dept") return "department";
  if (text.includes("structure")) return "structure";
  if (text === "nom" || text === "agent" || text.includes("collaborateur") || text === "employe") return "agent";
  if (text === "date" || text.startsWith("jour")) return "date";
  return "";
}

function mapPlanningKind(value, location, holiday) {
  if (String(holiday || "").trim()) return "FER";
  const loc = foldPlanningToken(location);
  if (loc && (loc.includes("teletravail") || loc === "tt" || loc.includes("remote") || loc.includes("domicile"))) return "TT";
  const token = foldPlanningToken(value).replace(/\s+/g, "").toUpperCase();
  return PLANNING_KIND_MAP[token] || (token ? "PR" : "PR");
}

function decodePlanningXml(value) {
  return String(value || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function splitPlanningCsvLine(line, delimiter) {
  const out = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        quoted = !quoted;
      }
    } else if (ch === delimiter && !quoted) {
      out.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  out.push(current);
  return out;
}

function detectCsvDelimiter(line) {
  const tab = String(line || "").split("\t").length;
  const semi = String(line || "").split(";").length;
  const comma = String(line || "").split(",").length;
  if (tab >= 8 || (tab > semi && tab > comma)) return "\t";
  if (semi > comma) return ";";
  return ",";
}

function parseCsvGrid(text) {
  const raw = String(text || "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = raw.split("\n").filter((line) => line.trim());
  if (!lines.length) return [];
  const delimiter = detectCsvDelimiter(lines[0]);
  return lines.map((line) => splitPlanningCsvLine(line, delimiter));
}

function mapGridToRows(grid, mapHeader) {
  if (!grid.length) return [];
  const headers = (grid[0] || []).map(mapHeader);
  return grid.slice(1).map((cells) => {
    const row = {};
    headers.forEach((key, index) => {
      if (!key) return;
      const value = cells[index] == null ? "" : String(cells[index]).trim();
      if (row[key] && !value) return;
      row[key] = value;
    });
    return row;
  });
}

function parsePlanningCsvText(text) {
  return mapGridToRows(parseCsvGrid(text), mapPlanningHeader)
    .filter((row) => row.date || row.agent || row.matricule);
}

function planningColRow(ref) {
  const match = String(ref || "").match(/^([A-Z]+)(\d+)$/i);
  if (!match) return { col: 0, row: 0 };
  let col = 0;
  for (const ch of match[1].toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
  return { col: col - 1, row: Number(match[2]) - 1 };
}

function parseZipCentral(buffer) {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("Fichier Excel invalide (ZIP).");
  const count = view.getUint16(eocd + 10, true);
  let pointer = view.getUint32(eocd + 16, true);
  const files = {};
  for (let n = 0; n < count; n += 1) {
    if (view.getUint32(pointer, true) !== 0x02014b50) break;
    const method = view.getUint16(pointer + 10, true);
    const compSize = view.getUint32(pointer + 20, true);
    const nameLen = view.getUint16(pointer + 28, true);
    const extraLen = view.getUint16(pointer + 30, true);
    const commentLen = view.getUint16(pointer + 32, true);
    const localOff = view.getUint32(pointer + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(pointer + 46, pointer + 46 + nameLen));
    const localNameLen = view.getUint16(localOff + 26, true);
    const localExtra = view.getUint16(localOff + 28, true);
    const dataStart = localOff + 30 + localNameLen + localExtra;
    files[name] = { method, bytes: bytes.subarray(dataStart, dataStart + compSize) };
    pointer += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

async function inflatePlanningZipEntry(entry) {
  if (!entry) return "";
  if (entry.method === 0) return new TextDecoder("utf-8").decode(entry.bytes);
  if (entry.method !== 8) throw new Error("Compression Excel non supportée. Enregistrez le fichier en .xlsx ou .csv.");
  const stream = new Blob([entry.bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new TextDecoder("utf-8").decode(await new Response(stream).arrayBuffer());
}

function parseSharedStringsXml(xml) {
  const out = [];
  const block = /<(?:[\w.-]+:)?si\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?si>/g;
  let match;
  while ((match = block.exec(xml))) {
    const texts = [];
    const token = /<(?:[\w.-]+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w.-]+:)?t>/g;
    let inner;
    while ((inner = token.exec(match[1]))) texts.push(decodePlanningXml(inner[1]));
    out.push(texts.join(""));
  }
  return out;
}

function parseSheetRowsXml(xml, shared) {
  const byIndex = new Map();
  const rowRe = /<(?:[\w.-]+:)?row\b([^>]*)>([\s\S]*?)<\/(?:[\w.-]+:)?row>/g;
  let rowMatch;
  let fallback = 0;
  while ((rowMatch = rowRe.exec(xml))) {
    const cells = [];
    const rowNum = Number((String(rowMatch[1] || "").match(/\br="(\d+)"/i) || [])[1] || 0);
    const idx = rowNum > 0 ? rowNum - 1 : fallback;
    fallback += 1;
    const cellRe = /<(?:[\w.-]+:)?c\b([^/>]*)(?:\/>|>([\s\S]*?)<\/(?:[\w.-]+:)?c>)/g;
    let cellMatch;
    let seq = 0;
    while ((cellMatch = cellRe.exec(rowMatch[2] || ""))) {
      const attrs = cellMatch[1] || "";
      const ref = (attrs.match(/\br="([^"]+)"/) || [])[1] || "";
      const type = (attrs.match(/\bt="([^"]+)"/) || [])[1] || "";
      const parsed = ref ? planningColRow(ref) : { col: seq };
      const col = Number.isFinite(parsed.col) ? parsed.col : seq;
      seq += 1;
      let value = "";
      const inner = cellMatch[2] || "";
      const is = inner.match(/<(?:[\w.-]+:)?is>[\s\S]*?<(?:[\w.-]+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w.-]+:)?t>/);
      const v = inner.match(/<(?:[\w.-]+:)?v[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?v>/);
      if (is) value = decodePlanningXml(is[1]);
      else if (v) {
        const raw = decodePlanningXml(v[1]);
        value = type === "s" ? (shared[Number(raw)] || "") : raw;
      }
      cells[col] = value;
    }
    byIndex.set(idx, cells);
  }
  const max = byIndex.size ? Math.max(...byIndex.keys()) : -1;
  const rows = [];
  for (let i = 0; i <= max; i += 1) rows.push(byIndex.get(i) || []);
  return rows;
}

function zipFileLookup(files, name) {
  if (files[name]) return files[name];
  const wanted = String(name || "").replace(/\\/g, "/").toLowerCase();
  const key = Object.keys(files || {}).find((item) => item.replace(/\\/g, "/").toLowerCase() === wanted);
  return key ? files[key] : null;
}

function parseWorkbookSheetList(workbook, rels) {
  const out = [];
  const sheetRe = /<sheet\b([^>]*)\/?>/gi;
  let match;
  while ((match = sheetRe.exec(workbook || ""))) {
    const attrs = match[1];
    const name = ((attrs.match(/\bname="([^"]+)"/i) || [])[1] || "").trim();
    const rid = ((attrs.match(/\br:id="([^"]+)"/i) || [])[1] || "").trim();
    const hidden = /state="hidden"/i.test(attrs) || /state="veryHidden"/i.test(attrs);
    let target = "";
    if (rid && rels) {
      const rel = rels.match(new RegExp(`Id="${rid}"[^>]*Target="([^"]+)"`, "i"))
        || rels.match(new RegExp(`Target="([^"]+)"[^>]*Id="${rid}"`, "i"));
      target = rel ? rel[1].replace(/^\//, "") : "";
    }
    out.push({
      name,
      hidden,
      sheetPath: target ? (target.startsWith("xl/") ? target : `xl/${target}`) : ""
    });
  }
  return out;
}

async function parseXlsxSheets(buffer) {
  const files = parseZipCentral(buffer);
  const sharedXml = await inflatePlanningZipEntry(zipFileLookup(files, "xl/sharedStrings.xml"));
  const shared = sharedXml ? parseSharedStringsXml(sharedXml) : [];
  const workbook = await inflatePlanningZipEntry(zipFileLookup(files, "xl/workbook.xml"));
  const rels = await inflatePlanningZipEntry(zipFileLookup(files, "xl/_rels/workbook.xml.rels"));
  const listed = parseWorkbookSheetList(workbook, rels);
  const sheets = [];
  for (const item of listed) {
    const entry = zipFileLookup(files, item.sheetPath) || zipFileLookup(files, "xl/worksheets/sheet1.xml");
    const xml = await inflatePlanningZipEntry(entry);
    if (!xml) continue;
    sheets.push({ name: item.name || "Feuille", hidden: item.hidden, rows: parseSheetRowsXml(xml, shared) });
  }
  if (!sheets.length) {
    const fallback = await inflatePlanningZipEntry(zipFileLookup(files, "xl/worksheets/sheet1.xml"));
    if (fallback) sheets.push({ name: "sheet1", hidden: false, rows: parseSheetRowsXml(fallback, shared) });
  }
  return sheets;
}

async function parseXlsxGrid(buffer) {
  const sheets = await parseXlsxSheets(buffer);
  if (!sheets.length) throw new Error("Feuille Excel introuvable.");
  return sheets[0].rows;
}

async function parsePlanningXlsx(buffer) {
  const grid = await parseXlsxGrid(buffer);
  return mapGridToRows(grid, mapPlanningHeader)
    .filter((row) => row.date || row.agent || row.matricule);
}

function mapEmployeeHeader(raw) {
  const text = foldPlanningToken(raw);
  if (!text) return "";
  if ((text.includes("matricule") && text.includes("manager")) || text === "matricule manager") return "managerMatricule";
  if (text === "manager" || (text.includes("manager") && !text.includes("matricule"))) return "managerName";
  if (text.includes("statut") || text === "stat" || text === "status") return "status";
  if (text.includes("cegid") || (text.includes("id") && text.includes("employ"))) return "empId";
  if (text.includes("matricule") && (text.includes("rh") || text.includes("hr"))) return "matriculeRh";
  if (text.includes("civil")) return "civility";
  if (text.includes("prenom")) return "firstName";
  if (text === "nom" || text === "name") return "lastName";
  if (text.includes("recrut") || text.includes("embauche") || (text.includes("date") && (text.includes("entree") || text.includes("debut")))) return "hiredAt";
  if (text.includes("nature") && text.includes("depart")) return "leftReason";
  if (text.includes("depart") && text.includes("date")) return "leftAt";
  if (text === "bu" || text === "departement" || text === "department") return "bu";
  if ((text.includes("sub") && text.includes("bu")) || text.includes("sous bu") || text === "sub bu") return "subBu";
  if (text === "job" || text.includes("poste") || text.includes("emploi") || text.includes("intitule")) return "job";
  if (text === "profile" || text === "profil") return "profileLabel";
  if (text.includes("mail") || text === "email") return "email";
  return "";
}

function mapEmployeeHeaders(rawHeaders) {
  let seenEmpId = false;
  return rawHeaders.map((raw) => {
    const key = mapEmployeeHeader(raw);
    if (key !== "empId") return key;
    if (seenEmpId) return "empIdAlt";
    seenEmpId = true;
    return "empId";
  });
}

function parseHrDate(value) {
  const text = String(value || "").trim();
  if (!text || text === "-") return "";
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
  const slash = text.match(/^(\d{1,2})[/.](\d{1,2})[/.](\d{2,4})$/);
  if (slash) {
    const year = slash[3].length === 2 ? `20${slash[3]}` : slash[3];
    const y = Number(year);
    if (y < 1990 || y > 2100) return "";
    return `${year}-${slash[2].padStart(2, "0")}-${slash[1].padStart(2, "0")}`;
  }
  const serial = Number(text);
  if (Number.isFinite(serial) && serial >= 36526 && serial < 90000) {
    const utc = new Date(Date.UTC(1899, 11, 30) + Math.round(serial) * 86400000);
    return utc.toISOString().slice(0, 10);
  }
  return "";
}

function employeeStatusIsInactive(status) {
  const parts = foldPlanningToken(status).split(" ").filter(Boolean);
  return parts.some((part) => (
    part === "inactif" || part === "inactive" || part === "sorti" || part === "out"
    || part === "licencie" || part === "demissionnaire"
  ));
}

function employeeHasLeft(row) {
  if (employeeStatusIsInactive(row.status)) return true;
  const left = parseHrDate(row.leftAt);
  return Boolean(left && left <= toDateKey(new Date()));
}

function mapCellsToEmployeeRow(cells, keys) {
  const row = {};
  keys.forEach((key, index) => {
    if (!key) return;
    const value = cells[index] == null ? "" : String(cells[index]).trim();
    if (row[key] && !value) return;
    row[key] = value;
  });
  return row;
}

function findEmployeeHeaderIndex(grid) {
  let best = 0;
  let bestScore = -1;
  const max = Math.min(grid.length, 40);
  for (let i = 0; i < max; i += 1) {
    const keys = mapEmployeeHeaders(grid[i] || []);
    const unique = new Set(keys.filter(Boolean));
    let score = unique.size;
    if (keys.includes("empId")) score += 8;
    if (keys.includes("status")) score += 5;
    if (keys.includes("lastName") && keys.includes("firstName")) score += 6;
    if (keys.includes("managerName")) score += 2;
    if (keys.includes("hiredAt")) score += 1;
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return bestScore >= 8 ? best : 0;
}

function scoreEmployeeGrid(grid) {
  const headerIdx = findEmployeeHeaderIndex(grid);
  const keys = mapEmployeeHeaders(grid[headerIdx] || []);
  let score = new Set(keys.filter(Boolean)).size;
  if (keys.includes("empId")) score += 8;
  if (keys.includes("status")) score += 5;
  if (keys.includes("lastName") && keys.includes("firstName")) score += 6;
  grid.slice(headerIdx + 1).forEach((cells) => {
    const row = mapCellsToEmployeeRow(cells, keys);
    if (normalizeMatriculeId(row.empId) || normalizeMatriculeId(row.empIdAlt) || String(row.lastName || "").trim()) {
      score += 1;
    }
  });
  return { score, headerIdx, grid };
}

async function parseSpreadsheetGrid(file) {
  const name = String(file?.name || "").toLowerCase();
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (name.endsWith(".xls") && !isZip) {
    throw new Error("Le .xls ancien n'est pas lu. Enregistrez le fichier en .xlsx ou .csv.");
  }
  let grid;
  if (isZip || name.endsWith(".xlsx")) {
    const sheets = await parseXlsxSheets(buffer);
    if (!sheets.length) throw new Error("Feuille Excel introuvable.");
    let best = null;
    sheets.forEach((sheet) => {
      const scored = scoreEmployeeGrid(sheet.rows || []);
      if (!best || scored.score > best.score) best = scored;
    });
    grid = best ? best.grid : sheets[0].rows;
  } else {
    grid = parseCsvGrid(new TextDecoder("utf-8").decode(bytes));
  }
  const headerIdx = findEmployeeHeaderIndex(grid);
  return grid.slice(headerIdx);
}

function planningHoursFromRow(row) {
  const fromHours = parsePlanningHoursValue(row.hoursCol);
  const fromDuration = parsePlanningHoursValue(row.duration);
  if (fromHours > 0) return fromHours;
  if (fromDuration > 0) return fromDuration;
  if (fromHours === 0 || fromDuration === 0) return 0;
  return 0;
}

function planningNameTokens(value) {
  return foldPlanningToken(value).split(" ").filter((token) => token.length >= 2);
}

function planningTokensClose(left, right) {
  if (left === right) return true;
  if (left.length >= 3 && right.startsWith(left)) return true;
  if (right.length >= 3 && left.startsWith(right)) return true;
  return false;
}

function planningTokenSetsMatch(left, right) {
  if (!left.length || !right.length) return false;
  const everyLeft = left.every((token) => right.some((item) => planningTokensClose(token, item)));
  const everyRight = right.every((token) => left.some((item) => planningTokensClose(token, item)));
  return everyLeft && everyRight;
}

function normalizeMatriculeDigits(value) {
  return String(value ?? "").replace(/\D/g, "").replace(/^0+/, "");
}

function matchPlanningProfileByMatricule(row, profiles) {
  const matriculeId = normalizeMatriculeId(row.matricule);
  const digits = normalizeMatriculeDigits(row.matricule);
  if (!matriculeId && !digits) return null;
  const hits = profiles.filter((profile) => {
    const mat = normalizeMatriculeId(profile.matricule);
    if (matriculeId && mat && mat === matriculeId) return true;
    const profileDigits = normalizeMatriculeDigits(profile.matricule);
    return Boolean(digits && profileDigits && profileDigits === digits);
  });
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) {
    const named = hits.filter((profile) => foldPlanningToken(profile.full_name) === foldPlanningToken(row.agent));
    return named[0] || hits[0];
  }
  return null;
}

function matchPlanningProfileByName(row, profiles) {
  const tokens = planningNameTokens(row.agent);
  if (!tokens.length) return null;
  const exact = profiles.filter((profile) => foldPlanningToken(profile.full_name) === foldPlanningToken(row.agent));
  if (exact.length === 1) return exact[0];
  const scored = profiles.map((profile) => {
    const other = planningNameTokens(profile.full_name);
    if (!other.length) return null;
    if (planningTokenSetsMatch(tokens, other)) return { profile, score: 90 };
    const lastName = tokens[0];
    const given = tokens.slice(1);
    const hasLast = other.some((token) => token === lastName);
    const hasGiven = given.some((name) => other.some((token) => planningTokensClose(name, token)));
    if (hasLast && hasGiven) return { profile, score: 70 };
    return null;
  }).filter(Boolean);
  scored.sort((left, right) => right.score - left.score);
  if (!scored.length) return null;
  const best = scored.filter((item) => item.score === scored[0].score);
  return best.length === 1 ? best[0].profile : null;
}

function matchPlanningProfile(row, profiles) {
  return matchPlanningProfileByMatricule(row, profiles) || matchPlanningProfileByName(row, profiles);
}

function buildPlanningImportEntries(rawRows, profiles) {
  const unmatched = [];
  const grouped = new Map();
  let skippedEmptyMatricule = 0;
  const fileHasMatricule = rawRows.some((row) => Boolean(normalizeMatriculeId(row.matricule)));
  rawRows.forEach((row) => {
    const workDate = parseFrenchPlanningDate(row.date);
    if (!workDate) return;
    const matriculeId = normalizeMatriculeId(row.matricule);
    let profile = null;
    if (matriculeId) {
      profile = matchPlanningProfileByMatricule(row, profiles);
      if (!profile) profile = matchPlanningProfileByName(row, profiles);
      if (!profile) {
        unmatched.push(`${row.agent || "?"} · ${matriculeId}`);
        return;
      }
    } else if (fileHasMatricule) {
      profile = matchPlanningProfileByName(row, profiles);
      if (!profile) {
        skippedEmptyMatricule += 1;
        return;
      }
    } else {
      profile = matchPlanningProfileByName(row, profiles);
      if (!profile) {
        unmatched.push(row.agent || "?");
        return;
      }
    }
    const hours = planningHoursFromRow(row);
    const kind = mapPlanningKind(row.value, row.location, row.holiday);
    const key = `${profile.id}|${workDate}`;
    const list = grouped.get(key) || [];
    list.push({
      user_id: profile.id,
      work_date: workDate,
      kind: hours <= 0 && kind === "PR" && !String(row.holiday || "").trim() ? "PR" : kind,
      hours,
      department: row.department || "",
      structure: row.structure || "",
      location: row.location || "",
      note: [row.value, row.holiday].filter(Boolean).join(" · "),
      source: "import",
      matricule: matriculeId
    });
    grouped.set(key, list);
  });
  const entries = [];
  grouped.forEach((list) => {
    const slots = list.slice(0, 2);
    slots.forEach((item, index) => {
      entries.push({ ...item, slot: index + 1 });
    });
  });
  entries.sort((a, b) => String(a.work_date).localeCompare(b.work_date) || String(a.user_id).localeCompare(b.user_id) || a.slot - b.slot);
  return { entries, unmatched: [...new Set(unmatched)], skippedEmptyMatricule };
}

function getPlanningEntries() {
  return appData.planningEntries || [];
}

function planningEditorName(userId) {
  const id = String(userId || "");
  if (!id) return "";
  if (id === session?.user?.id) {
    return appData.profile?.full_name || session?.user?.email || "Vous";
  }
  return profileById(id)?.full_name || "";
}

function planningSourceLabel(source) {
  const key = String(source || "").toLowerCase();
  if (key === "manual") return "saisie";
  if (key === "assign") return "affectation";
  if (key === "tt-rotation") return "rotation TT";
  if (key === "import" || key === "cegid") return "import";
  return key;
}

function planningSlotsEditor(slots) {
  const list = Array.isArray(slots) ? slots : [];
  const latest = [...list].sort((left, right) => String(right.created_at || "").localeCompare(String(left.created_at || "")))[0];
  if (!latest) return { name: "", at: "", source: "", label: "" };
  const name = planningEditorName(latest.created_by);
  const at = latest.created_at ? formatDateTimeShort(latest.created_at) : "";
  const source = planningSourceLabel(latest.source);
  const parts = [name, at, source].filter(Boolean);
  return {
    name,
    at,
    source,
    label: parts.length ? `Modifié par ${parts.join(" · ")}` : ""
  };
}

function planningDaySlots(userId, dayKey) {
  return planningSlotsByUserDay().get(`${userId}|${dayKey}`) || [];
}

function planningSlotsByUserDay() {
  const list = getPlanningEntries();
  if (planningSlotsByUserDay.cacheRef === list) return planningSlotsByUserDay.cacheMap;
  const map = new Map();
  list.forEach((row) => {
    const userId = row.user_id || row.userId;
    const dayKey = String(row.work_date || row.workDate || "").slice(0, 10);
    if (!userId || !dayKey) return;
    const key = `${userId}|${dayKey}`;
    const slots = map.get(key) || [];
    slots.push({
      slot: Number(row.slot) === 2 ? 2 : 1,
      kind: String(row.kind || "PR").toUpperCase(),
      hours: Number(row.hours || 0),
      location: row.location || "",
      note: row.note || "",
      matricule: row.matricule || "",
      source: row.source || "",
      created_by: row.created_by || row.createdBy || "",
      created_at: row.created_at || row.createdAt || ""
    });
    map.set(key, slots);
  });
  planningSlotsByUserDay.cacheRef = list;
  planningSlotsByUserDay.cacheMap = map;
  return map;
}

function planningSlotsHaveDepart(slots) {
  return (slots || []).some((item) => String(item.kind || "").toUpperCase() === "DP");
}

function planningShiftPlannedHours(userId, dayKey) {
  const profile = profileById(userId);
  return Math.max(0, Number(getActiveShift(profile, dayKey).plannedHours || 0));
}

function planningSlotsPlannedHours(slots, userId, dayKey) {
  if (!slots) return null;
  const stored = slots.reduce((total, item) => total + Number(item.hours || 0), 0);
  if (!planningSlotsHaveDepart(slots)) return stored;
  return Math.max(stored, planningShiftPlannedHours(userId, dayKey));
}

function importedPlannedHours(userId, dayKey) {
  return planningSlotsPlannedHours(planningSlotsByUserDay().get(`${userId}|${dayKey}`), userId, dayKey);
}

function plannedPresenceHours(userId, dayKey) {
  const slots = planningSlotsByUserDay().get(`${userId}|${dayKey}`);
  if (!slots) return null;
  if (planningSlotsHaveDepart(slots)) return Math.max(0, Number(importedPlannedHours(userId, dayKey)) || 0);
  return slots.reduce((total, item) => {
    const kind = String(item.kind || "PR").toUpperCase();
    if (kind !== "TT" && kind !== "PR") return total;
    return total + Math.max(0, Number(item.hours) || 0);
  }, 0);
}

function planningPreservedDayHours(profile, dayKey, existing) {
  const presenceHours = (existing || [])
    .filter((row) => {
      const kind = String(row.kind || "").toUpperCase();
      return kind === "PR" || kind === "TT";
    })
    .reduce((total, row) => total + Math.max(0, Number(row.hours || 0)), 0);
  if (presenceHours > 0) return presenceHours;
  return Math.max(0, Number(getActiveShift(profile, dayKey).plannedHours || 8));
}

function planningDepartGapHours(slot, profile, dayKey) {
  const shift = getActiveShift(profile, dayKey);
  const planned = Math.max(0, Number(shift?.plannedHours || 8));
  const depart = planningDepartTimeFromNote(slot?.note);
  if (!depart) return 0;
  const until = planningHoursUntilEnd(depart, shift);
  return Math.max(0, Math.round((planned - until) * 100) / 100);
}

function planningDayDepartGapHours(profile, dayKey, slots) {
  const slot = (slots || []).find((item) => String(item.kind || "").toUpperCase() === "DP");
  if (!slot || !profile) return 0;
  return planningDepartGapHours(slot, profile, dayKey);
}

function planningEntriesRange() {
  const month = planningMonthRange();
  if (currentPage === "planning") return { start: month.start, end: month.end };
  let start = month.start;
  let end = month.end;
  const eds = getEdsRange();
  if (eds.start < start) start = eds.start;
  if (eds.end > end) end = eds.end;
  if (currentPage === "global") {
    const span = globalMetricsSpan(getGlobalFilterRange());
    if (span.start < start) start = span.start;
    if (span.end > end) end = span.end;
  } else {
    if (teamPunchFilters?.start && teamPunchFilters.start < start) start = teamPunchFilters.start;
    if (teamPunchFilters?.end && teamPunchFilters.end > end) end = teamPunchFilters.end;
  }
  return { start, end };
}

async function loadPlanningEntries(options = {}) {
  if (!usesDatabase() || !session?.user) {
    appData.planningEntries = appData.planningEntries || [];
    return appData.planningEntries;
  }
  const range = options.range || planningEntriesRange();
  const ids = options.userIds !== undefined
    ? options.userIds
    : (currentPage === "planning" ? planningScopeUserIds() : null);
  if (currentPage === "planning" && ids && !ids.length) {
    appData.planningEntries = [];
    return [];
  }
  let data = [];
  let error = null;
  try {
    const windows = currentPage === "planning" ? planningDateWindows(range) : [range];
    const parts = await mapPool(windows, 2, (windowRange) => loadPlanningRangeRows(
      (slice) => fetchPlanningRows(
        () => supabaseClient
          .from("planning_entries")
          .select("id, user_id, work_date, slot, kind, hours, department, structure, location, note, source, matricule, created_by, created_at")
          .gte("work_date", slice.start)
          .lte("work_date", slice.end)
          .limit(PLANNING_ENTRY_LIMIT),
        ids,
        PLANNING_ENTRY_LIMIT
      ),
      windowRange,
      PLANNING_ENTRY_LIMIT
    ));
    const seen = new Set();
    data = [];
    parts.flat().forEach((row) => {
      const key = row?.id || `${row?.user_id}|${row?.work_date}|${row?.slot}`;
      if (seen.has(key)) return;
      seen.add(key);
      data.push(row);
    });
  } catch (caught) {
    error = caught;
  }
  if (error) {
    const message = String(error.message || "");
    if (message.includes("does not exist") || message.includes("planning_entries")) {
      appData.planningEntries = [];
      return [];
    }
    throw error;
  }
  appData.planningEntries = data || [];
  return appData.planningEntries;
}

function chunkPlanningEntries(list, size = 1500) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

async function parsePlanningFile(file) {
  const name = String(file?.name || "").toLowerCase();
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (name.endsWith(".xls") && !isZip) {
    throw new Error("Le .xls ancien n'est pas lu. Enregistrez le fichier en .xlsx ou .csv.");
  }
  if (isZip || name.endsWith(".xlsx")) return parsePlanningXlsx(buffer);
  const text = new TextDecoder("utf-8").decode(bytes);
  return parsePlanningCsvText(text);
}

async function importPlanningFromFile(file) {
  const roster = planningRosterProfiles();
  const profiles = roster.length ? roster : (appData.orgProfiles || []).filter(Boolean);
  const pool = profiles.length ? profiles : getReportProfiles();
  const rawRows = await parsePlanningFile(file);
  if (!rawRows.length) throw new Error("Aucune ligne de planning n'a été lue.");
  const { entries, unmatched, skippedEmptyMatricule } = buildPlanningImportEntries(rawRows, pool);
  if (!entries.length) {
    throw new Error(unmatched.length
      ? `Aucun agent reconnu : les matricules (${unmatched[0].split(" · ").pop() || ""}) ne correspondent pas aux fiches Daylyx, et les noms du fichier ne matchent pas. Ex. : ${unmatched.slice(0, 3).join(" · ")}`
      : "Aucun agent reconnu dans le fichier (les lignes sans matricule sont ignorées).");
  }
  const dates = entries.map((row) => row.work_date).sort();
  const replaceFrom = dates[0];
  const replaceTo = dates[dates.length - 1];
  const userIds = [...new Set(entries.map((row) => row.user_id))];
  await savePlanningEntries(entries, { replaceFrom, replaceTo, userIds });
  planningState.dept = trafficVacationDept() || "all";
  const sample = unmatched.slice(0, 4).join(" · ");
  const skipped = skippedEmptyMatricule ? ` · ${skippedEmptyMatricule} ligne${skippedEmptyMatricule > 1 ? "s" : ""} sans matricule ignorée${skippedEmptyMatricule > 1 ? "s" : ""}` : "";
  planningState.importNotice = `${entries.length} créneau${entries.length > 1 ? "x" : ""} importé${entries.length > 1 ? "s" : ""} · ${userIds.length} agent${userIds.length > 1 ? "s" : ""} · identifiant = matricule · heures prévues pour le calcul${skipped}${unmatched.length ? ` · ${unmatched.length} non reconnu${unmatched.length > 1 ? "s" : ""}${sample ? ` (${sample})` : ""}` : ""}.`;
}

function employeeNamesMatch(left, right) {
  const a = [...planningNameTokens(left)].sort();
  const b = [...planningNameTokens(right)].sort();
  if (a.length < 2 || a.length !== b.length) return false;
  return a.every((token, index) => token === b[index]);
}

function isPersonManagerName(value) {
  const tokens = planningNameTokens(value);
  if (tokens.length < 2) return false;
  const folded = foldPlanningToken(value);
  return !/^(oui|non|yes|no|n a|na|aucun|sans|x|manager|responsable)$/.test(folded);
}

function findProfileByEmployeeName(name, profiles) {
  if (!isPersonManagerName(name) && !planningNameTokens(name).length) return null;
  const hits = (profiles || []).filter((profile) => employeeNamesMatch(profile.full_name, name));
  return hits.length === 1 ? hits[0] : null;
}

function mapEmployeeRole(profileLabel, job, bu) {
  const text = foldPlanningToken([profileLabel, job, bu].join(" "));
  if (/(directeur|direction|codir|dirigeant)/.test(text)) return { role: "manager", leave_grade: "codir" };
  if (/(ops manager|operations manager|manager|responsable|chef de|head of)/.test(text)) return { role: "manager", leave_grade: "manager" };
  return { role: "employee", leave_grade: "employee" };
}

function mapEmployeeShift(bu, subBu, job) {
  const text = foldPlanningToken([bu, subBu, job].join(" "));
  if (/(r d|r&d|\brnd\b|recherche)/.test(text)) return "rnd";
  if (/\bces\b/.test(text)) return "ces";
  if (/administration|administratif/.test(text)) return "adm";
  return "cs";
}

function buildEmployeeImportRows(rawRows) {
  const employees = [];
  let skippedLeft = 0;
  let skippedEmpty = 0;
  rawRows.forEach((row) => {
    const matriculeId = normalizeMatriculeId(row.empId) || normalizeMatriculeId(row.empIdAlt);
    const firstName = String(row.firstName || "").trim();
    const lastName = String(row.lastName || "").trim();
    const fullName = [firstName, lastName].filter(Boolean).join(" ").trim()
      || [lastName, firstName].filter(Boolean).join(" ").trim();
    if (!matriculeId && !fullName) {
      skippedEmpty += 1;
      return;
    }
    if (employeeHasLeft(row)) {
      skippedLeft += 1;
      return;
    }
    const ranks = mapEmployeeRole(row.profileLabel, row.job, row.bu);
    const department = [row.bu, row.subBu].map((item) => String(item || "").trim()).filter(Boolean).join(" / ") || "General";
    const managerName = isPersonManagerName(row.managerName) ? String(row.managerName).trim() : "";
    employees.push({
      matricule: matriculeId,
      full_name: fullName || matriculeId,
      email: String(row.email || "").trim().toLowerCase(),
      job_title: String(row.job || row.profileLabel || "Collaborateur").trim() || "Collaborateur",
      department,
      role: ranks.role,
      leave_grade: ranks.leave_grade,
      shift_code: mapEmployeeShift(row.bu, row.subBu, row.job),
      hired_at: parseHrDate(row.hiredAt) || "",
      manager_matricule: normalizeMatriculeId(row.managerMatricule),
      manager_name: managerName
    });
  });
  const seen = new Set();
  const unique = [];
  employees.forEach((row) => {
    const key = normalizeMatriculeDigits(row.matricule) || foldPlanningToken(row.full_name);
    if (!key || seen.has(key)) return;
    seen.add(key);
    unique.push(row);
  });
  const managerNames = unique.map((row) => row.manager_name).filter(Boolean);
  unique.forEach((row) => {
    if (row.role !== "employee") return;
    if (managerNames.some((name) => employeeNamesMatch(row.full_name, name))) {
      row.role = "manager";
      row.leave_grade = "manager";
    }
  });
  return { employees: unique, skippedLeft, skippedEmpty };
}

async function importEmployeesFromFile(file) {
  if (!isAdmin() && !demoMode) throw new Error("Seul un administrateur peut importer les employés.");
  const grid = await parseSpreadsheetGrid(file);
  if (!grid.length) throw new Error("Aucune ligne n'a été lue.");
  const headerKeys = mapEmployeeHeaders(grid[0] || []);
  const rawRows = grid.slice(1).map((cells) => {
    const row = {};
    headerKeys.forEach((key, index) => {
      if (!key) return;
      const value = cells[index] == null ? "" : String(cells[index]).trim();
      if (row[key] && !value) return;
      row[key] = value;
    });
    return row;
  });
  const { employees, skippedLeft, skippedEmpty } = buildEmployeeImportRows(rawRows);
  if (!employees.length) {
    throw new Error("Aucun employé actif à importer. Vérifiez les colonnes Nom / PRENOM / identifiant, et les dates de départ.");
  }
  let created = 0;
  let updated = 0;
  let managersLinked = 0;
  let total = 0;
  if (demoMode || !usesDatabase()) {
    const byMatricule = new Map((appData.orgProfiles || []).map((profile) => {
      const digits = normalizeMatriculeDigits(profile.matricule);
      return [digits || normalizeMatriculeId(profile.matricule), profile];
    }));
    employees.forEach((row) => {
      const existing = (row.matricule && (byMatricule.get(normalizeMatriculeDigits(row.matricule)) || byMatricule.get(row.matricule)))
        || findProfileByEmployeeName(row.full_name, appData.orgProfiles);
      if (existing) {
        Object.assign(existing, {
          full_name: row.full_name || existing.full_name,
          job_title: row.job_title,
          department: row.department,
          matricule: row.matricule || existing.matricule,
          shift_code: row.shift_code,
          leave_grade: row.leave_grade,
          holiday_calendar: defaultHolidayCalendarForShift(row.shift_code),
          hired_at: row.hired_at || existing.hired_at,
          role: existing.role === "creator" || existing.role === "admin" ? existing.role : row.role
        });
        updated += 1;
      } else {
        const profile = {
          id: `import-${row.matricule || Date.now()}-${created}`,
          email: row.email || "",
          full_name: row.full_name,
          job_title: row.job_title,
          department: row.department,
          role: row.role,
          manager_id: "",
          matricule: row.matricule,
          shift_code: row.shift_code,
          leave_grade: row.leave_grade,
          holiday_calendar: defaultHolidayCalendarForShift(row.shift_code),
          hired_at: row.hired_at
        };
        appData.orgProfiles.push(profile);
        byMatricule.set(normalizeMatriculeDigits(row.matricule) || row.matricule, profile);
        created += 1;
      }
    });
    employees.forEach((row) => {
      if (!row.manager_matricule && !row.manager_name) return;
      const profile = (appData.orgProfiles || []).find((item) => (
        (row.matricule && (normalizeMatriculeDigits(item.matricule) === normalizeMatriculeDigits(row.matricule) || normalizeMatriculeId(item.matricule) === row.matricule))
        || employeeNamesMatch(item.full_name, row.full_name)
      ));
      const manager = (appData.orgProfiles || []).find((item) => (
        (row.manager_matricule && (normalizeMatriculeDigits(item.matricule) === normalizeMatriculeDigits(row.manager_matricule) || normalizeMatriculeId(item.matricule) === row.manager_matricule))
        || (row.manager_name && employeeNamesMatch(item.full_name, row.manager_name))
      ));
      if (profile && manager && manager.id !== profile.id) {
        profile.manager_id = manager.id;
        if (manager.role === "employee") {
          manager.role = "manager";
          manager.leave_grade = manager.leave_grade === "codir" ? "codir" : "manager";
        }
        managersLinked += 1;
      }
    });
  } else {
    const chunks = chunkPlanningEntries(employees, 400);
    for (const chunk of chunks) {
      const { data, error } = await supabaseClient.rpc("import_employees", { employees: chunk });
      if (error) throw error;
      if (data && data.error) throw new Error(data.error.message || "Import employés refusé.");
      created += Number(data?.created || 0);
      updated += Number(data?.updated || 0);
      managersLinked += Number(data?.managersLinked || data?.managers_linked || 0);
      total = Number(data?.total || 0) || total;
    }
    dataStamp.org = 0;
    dataStamp.orgFull = 0;
    dataStamp.orgReport = 0;
    await loadOrgProfilesFull();
  }
  const visible = (appData.orgProfiles || []).length;
  appData.employeeImportNotice = `${employees.length} actif${employees.length > 1 ? "s" : ""} importé${employees.length > 1 ? "s" : ""} · ${created} créé${created > 1 ? "s" : ""} · ${updated} mis à jour · ${visible} fiches visibles${total ? ` · ${total} en base` : ""} · identifiant = matricule${skippedLeft ? ` · ${skippedLeft} Inactif/départ ignoré${skippedLeft > 1 ? "s" : ""}` : ""}${skippedEmpty ? ` · ${skippedEmpty} ligne${skippedEmpty > 1 ? "s" : ""} vide${skippedEmpty > 1 ? "s" : ""}` : ""}.`;
}

function getPlanningCursor() {
  if (planningState.cursor instanceof Date && !Number.isNaN(planningState.cursor.getTime())) {
    return new Date(planningState.cursor.getFullYear(), planningState.cursor.getMonth(), 1);
  }
  const now = new Date();
  planningState.cursor = new Date(now.getFullYear(), now.getMonth(), 1);
  return new Date(planningState.cursor);
}

function planningMonthRange(cursor = getPlanningCursor()) {
  const start = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
  const end = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0);
  return { start: toDateKey(start), end: toDateKey(end), startDate: start, endDate: end };
}

function planningDaysOfMonth(cursor = getPlanningCursor()) {
  const { startDate, endDate } = planningMonthRange(cursor);
  const days = [];
  const cursorDay = new Date(startDate);
  while (cursorDay <= endDate) {
    days.push(toDateKey(cursorDay));
    cursorDay.setDate(cursorDay.getDate() + 1);
  }
  return days;
}

function planningDeptOf(profile) {
  const code = String(profile?.shift_code || "").toLowerCase();
  if (code === "rnd" || code === "ces" || code === "cs" || code === "adm") return code;
  const dept = String(profile?.department || profile?.job_title || "").toLowerCase();
  if (dept.includes("r&d") || dept.includes("r et d") || /(recherche|\brnd\b|\brd\b)/.test(dept)) return "rnd";
  if (/\bces\b/.test(dept)) return "ces";
  if (/administration|administratif|ressources?\s+humaines?|\brh\b/.test(dept)) return "adm";
  return "cs";
}

function trafficVacationDepts() {
  if (!isPlanningVacationLead()) return [];
  return profileVacationCodes(appData.profile || {});
}

function trafficVacationDept() {
  const depts = trafficVacationDepts();
  return depts.length === 1 ? depts[0] : "";
}

function planningDeptOptions() {
  const depts = trafficVacationDepts();
  if (!depts.length) return PLANNING_DEPTS;
  if (depts.length === 1) return PLANNING_DEPTS.filter((item) => item.id === depts[0]);
  return PLANNING_DEPTS.filter((item) => item.id === "all" || depts.includes(item.id));
}

function planningAssignCibleOptions() {
  const labels = {
    cs: "CS",
    ces: "CES",
    rnd: "R&D",
    adm: "Administration / RH"
  };
  return planningDeptOptions()
    .filter((item) => item.id !== "all")
    .map((item) => ({ id: item.id, label: labels[item.id] || item.label }));
}

function planningRosterProfiles() {
  const pool = hasOrgWideAccess() || isPlanningVacationLead()
    ? appData.orgProfiles.filter(Boolean)
    : getReportProfiles();
  const depts = trafficVacationDepts();
  if (!depts.length) return pool;
  return pool.filter((profile) => depts.includes(planningDeptOf(profile)));
}

function getPlanningProfiles(dept = planningState.dept) {
  const range = planningMonthRange();
  return planningRosterProfiles()
    .filter((profile) => planningProfileMatchesDept(profile, dept))
    .filter((profile) => profileVisibleInRange(profile, range))
    .sort((a, b) => (a.full_name || "").localeCompare(b.full_name || "", "fr"));
}

function renderPlanningDeptFilter() {
  const selected = planningSelectedDeptCodes();
  const choices = planningDeptChoiceIds();
  const open = Boolean(planningState.deptMenuOpen);
  return `
    <label class="planning-dept-filter">
      Département
      <div class="hr-dropdown planning-dept-dropdown${open ? " is-open" : ""}" data-planning-dept-dropdown>
        <button type="button" class="hr-dropdown__toggle" data-planning-dept-toggle aria-expanded="${open ? "true" : "false"}" aria-haspopup="listbox">
          <span data-planning-dept-summary>${escapeHtml(planningDeptFilterLabel())}</span>
        </button>
        <div class="hr-dropdown__menu" role="listbox" aria-multiselectable="true">
          ${choices.length ? renderMultiSelectAll(!selected.length || selected.length === choices.length ? choices.length : selected.length, choices.length) : ""}
          ${choices.map((id) => {
            const label = PLANNING_DEPTS.find((item) => item.id === id)?.label || id.toUpperCase();
            const checked = !selected.length || selected.includes(id);
            return `
              <label>
                <input type="checkbox" name="planning-dept" value="${escapeHtml(id)}"${checked ? " checked" : ""}>
                <span>${escapeHtml(label)}</span>
              </label>`;
          }).join("")}
        </div>
      </div>
    </label>`;
}

function canReviewDelay(userId) {
  if (canRectifyCollaboratorPunches(userId)) return true;
  if (!userId || (userId === session?.user?.id && !isAdmin())) return false;
  if (!isPlanningVacationLead()) return false;
  return getPlanningProfiles("all").some((profile) => profile.id === userId);
}

function renderPlanningCorrectionInbox(model) {
  if (!(hasOrgWideAccess() || hasDirectReports() || isPlanningVacationLead())) return "";
  const profiles = model?.profiles || getPlanningProfiles();
  const range = model?.range || planningMonthRange();
  const deptLabel = planningDeptFilterLabel(model?.dept || planningState.dept);
  return renderPunchCorrectionInbox({
    range,
    userIds: new Set(profiles.map((profile) => profile.id)),
    fold: true,
    guide: "planning-corrections",
    pageSize: PLANNING_TABLE_PAGE_SIZE,
    sortable: true,
    intro: `Vacation ${deptLabel}. Demandes de correction d'entrée, de pause ou de sortie. Validez la demande pour appliquer l'horaire, refusez-la, ou rectifiez l'heure. Une heure rectifiée sort du tableau des retards à valider.`
  });
}

function renderPlanningDelayInbox(model) {
  if (!(hasOrgWideAccess() || hasDirectReports() || isPlanningVacationLead())) return "";
  const profiles = model?.profiles || getPlanningProfiles();
  const range = model?.range || planningMonthRange();
  const dailyRows = summarizeTeamPunchesByDay(getReportPunches(), range.start, range.end);
  const deptLabel = planningDeptFilterLabel(model?.dept || planningState.dept);
  return renderPendingDelayInbox(dailyRows, {
    range,
    userIds: new Set(profiles.map((profile) => profile.id)),
    canReview: canReviewDelay,
    fold: true,
    guide: "planning-delays",
    pageSize: PLANNING_TABLE_PAGE_SIZE,
    sortable: true,
    intro: `Vacation ${deptLabel}. Un traffic manager ou un resource manager voit tous les collaborateurs affectés de cette vacation (R&D, CS, CES ou Administration), y compris ceux en congé. Chaque ligne indique s'il s'agit d'un retard d'arrivée ou d'un retard de pause déjeuner. Validez le retard s'il est réel, ou rectifiez l'horaire concerné.`
  });
}

function planningDetailDateRange(monthRange) {
  const month = monthRange || planningMonthRange();
  const valid = (value, fallback) => (/^\d{4}-\d{2}-\d{2}$/.test(String(value || "")) ? String(value) : fallback);
  let start = valid(planningState.detailStart, month.start);
  let end = valid(planningState.detailEnd, month.end);
  if (start < month.start) start = month.start;
  if (start > month.end) start = month.end;
  if (end > month.end) end = month.end;
  if (end < month.start) end = month.start;
  if (end < start) end = start;
  return { start, end };
}

function planningPunchDailyRows(model) {
  const range = model?.range || planningMonthRange();
  const dates = planningDetailDateRange(range);
  const profiles = model?.profiles || getPlanningProfiles();
  const ids = new Set(profiles.map((profile) => profile.id));
  return summarizeTeamPunchesByDay(getReportPunches(), dates.start, dates.end)
    .filter((row) => ids.has(row.userId));
}

function renderPlanningPunchDetail(model) {
  if (!(hasOrgWideAccess() || hasDirectReports() || isPlanningVacationLead())) return "";
  const range = model?.range || planningMonthRange();
  const dates = planningDetailDateRange(range);
  const dailyRows = planningPunchDailyRows(model);
  const deptLabel = planningDeptFilterLabel(model?.dept || planningState.dept);
  const countLabel = `${dailyRows.length} jour${dailyRows.length > 1 ? "s" : ""}`;
  return `
    <details class="planning-fold" data-planning-fold="detail" data-guide="planning-detail"${planningState.detailOpen ? " open" : ""}>
      <summary>Consulter les temps de travail <span class="hierarchy-result-count">${countLabel}</span></summary>
      <div class="planning-fold-body">
        <p class="hierarchy-meta">Vacation ${escapeHtml(deptLabel)}, mois affiché. Le traffic manager et le resource manager retrouvent ici le détail des pointages et le détail des statuts.</p>
        <form id="planning-detail-dates" class="feature-form team-punches-filter">
          <div class="form-row">
            <label>Du
              <input type="date" name="start" min="${escapeHtml(range.start)}" max="${escapeHtml(range.end)}" value="${escapeHtml(dates.start)}" required>
            </label>
            <label>Au
              <input type="date" name="end" min="${escapeHtml(range.start)}" max="${escapeHtml(range.end)}" value="${escapeHtml(dates.end)}" required>
            </label>
          </div>
        </form>
        <div class="team-punches-actions">
          <button type="button" class="outline-button" id="planning-export-punches"${dailyRows.length ? "" : " disabled"}>Exporter les données de temps de travail</button>
          <button type="button" class="outline-button" id="planning-export-status"${dailyRows.length ? "" : " disabled"}>Exporter les statuts</button>
        </div>
        ${renderTeamPunchDetailCard(dailyRows, {
          embedded: true,
          searchKey: "planning-detail",
          pageKey: "planning-detail",
          canRectify: canReviewDelay,
          showDelayBreakdown: true,
          hideServiceLog: true,
          wrapNotes: true,
          sortable: true,
          pageSize: PLANNING_TABLE_PAGE_SIZE
        })}
      </div>
    </details>`;
}

function planningLeaveCode(type) {
  const text = foldAbsenceText(type);
  if (text.includes("telework") || text.includes("teletravail")) return "TT";
  if (text.includes("paid leave") || text.includes("paidleave")) return "CP";
  if (text.includes("recovery") || text.includes("recup")) return "RC";
  if (text.includes("sick leave") || text.includes("permission")) return "AJ";
  if (text.includes("death")) return "SP";
  if (text.includes("retard")) return "RE";
  if (text.includes("depart")) return "DP";
  const key = leaveTypeKey(type);
  if (key === "maternity") return "MA";
  if (key === "paternity") return "PA";
  if (key === "unjustified") return "AI";
  if (key === "justified") return "AJ";
  if (key === "cp") return "CP";
  if (key === "unpaid") return "SS";
  if (key === "recup" || key === "rtt") return "RC";
  if (key === "travel") return text.includes("tele") ? "TT" : "DE";
  if (key === "suspension") return "MP";
  if (key === "special") return "SP";
  if (text) return "AJ";
  return null;
}

function getPlanningLeaves() {
  const merged = getMergedLeaveRequests();
  if (planningLeavesMemo.rows && planningLeavesMemo.merged === merged) return planningLeavesMemo.rows;
  const rows = merged.filter(edsLeaveApproved);
  planningLeavesMemo = { merged, rows };
  return rows;
}

function leaveCoversPlanningDay(item, dayKey) {
  const start = leaveDateKey(item.start || item.start_date);
  const end = leaveDateKey(item.end || item.end_date || item.start || item.start_date) || start;
  return Boolean(start && end && dayKey >= start && dayKey <= end);
}

function isClosedPlanningDay(dayKey) {
  return String(dayKey || "").slice(0, 10) < companyDateKey();
}

function planningArrivalDue(profile, dayKey) {
  if (!profileActiveOnDay(profile, dayKey)) return false;
  const key = String(dayKey || "").slice(0, 10);
  const today = companyDateKey();
  if (key < today) return true;
  if (key > today) return false;
  const start = minutesFromHhmm(getActiveShift(profile, key).start);
  return companyMinutesOfDay(new Date()) >= start;
}

function canJustifyAbsence(userId) {
  if (!userId) return false;
  if (userId === session?.user?.id) return isAdmin();
  if (isHr()) return true;
  if (isPlanningVacationLead() && getPlanningProfiles("all").some((profile) => profile.id === userId)) return true;
  return getDirectReportProfiles().some((profile) => profile.id === userId);
}

function hasPunchOnPlanningDay(userId, dayKey) {
  const key = String(dayKey || "").slice(0, 10);
  const match = (row) => {
    const normalized = normalizeTeamPunchRow(row);
    return normalized.userId === userId && normalized.punchDate === key;
  };
  if ((appData.teamPunches || []).some(match)) return true;
  return (appData.punches || []).some(match);
}

const PLANNING_AI_FROM = "2026-12-24";

function isUnjustifiedAbsenceDay(profile, dayKey, options = {}) {
  if (String(dayKey || "").slice(0, 10) < PLANNING_AI_FROM) return false;
  if (!profile?.id || !profileActiveOnDay(profile, dayKey) || !planningArrivalDue(profile, dayKey)) return false;
  if (isHolidayKey(dayKey, profile)) return false;
  if (isAdminVacationProfile(profile)) return false;
  let slots = options.slots;
  if (slots === undefined) {
    const found = planningDaySlots(profile.id, dayKey);
    slots = found.length ? found : null;
  } else if (Array.isArray(slots) && !slots.length) {
    slots = null;
  }
  if (!slots) {
    if (!isWorkingDayKey(dayKey, profile)) return false;
  } else {
    const plannedHours = planningSlotsPlannedHours(slots, profile.id, dayKey);
    const plannedAbsence = Boolean(slots.some((item) => PLANNING_ABSENCE_CODES.has(item.kind)));
    if (!(plannedHours > 0) || plannedAbsence) return false;
  }
  const dayLeaves = options.dayLeaves !== undefined
    ? options.dayLeaves
    : getPlanningLeaves().filter((item) => (
      (item.userId || item.user_id) === profile.id && leaveCoversPlanningDay(item, dayKey)
    ));
  if (dayLeaves.length) return false;
  if (Object.prototype.hasOwnProperty.call(options, "dayRow")) {
    if (options.dayRow) return false;
  } else if (hasPunchOnPlanningDay(profile.id, dayKey)) {
    return false;
  }
  return true;
}

function unjustifiedAbsenceModel(model) {
  if (!model?.gridPage) return model;
  return filterPlanningModel(buildPlanningModel({ allRows: true }));
}

function listUnjustifiedAbsencesFromModel(model) {
  const source = unjustifiedAbsenceModel(model);
  const items = [];
  (source?.rows || []).forEach((row) => {
    if (!canJustifyAbsence(row.profile.id)) return;
    (source.days || []).forEach((dayKey) => {
      if (row.cells?.[dayKey]?.unjustifiedPending) {
        items.push({
          userId: row.profile.id,
          name: row.profile.full_name,
          dayKey,
          title: row.cells[dayKey].title || "Absence injustifiée"
        });
      }
    });
  });
  items.sort((a, b) => String(b.dayKey).localeCompare(String(a.dayKey)) || String(a.name).localeCompare(String(b.name), "fr"));
  return items;
}

function countPendingUnjustifiedAbsences() {
  if (!canViewPlanning()) return 0;
  if (!(hasOrgWideAccess() || hasDirectReports() || isPlanningVacationLead())) return 0;
  if (usesDatabase() && planningPunchesPending) return 0;
  return listUnjustifiedAbsencesFromModel(buildPlanningModel({ allRows: true })).length;
}

function renderUnjustifiedAbsenceInbox(model) {
  if (!(hasOrgWideAccess() || hasDirectReports() || isPlanningVacationLead())) return "";
  const pending = sortedTableRows(listUnjustifiedAbsencesFromModel(model), "planning-ai", (item, key) => {
    if (key === "name") return item.name || "";
    if (key === "dayKey") return item.dayKey || "";
    if (key === "status") return "Absence injustifiée";
    return "";
  });
  const totalPages = Math.max(1, Math.ceil(pending.length / AI_INBOX_PAGE_SIZE));
  let page = Number(planningState.aiPage) || 1;
  if (page > totalPages) page = totalPages;
  if (page < 1) page = 1;
  planningState.aiPage = page;
  const start = (page - 1) * AI_INBOX_PAGE_SIZE;
  const visible = pending.slice(start, start + AI_INBOX_PAGE_SIZE);
  const showPager = pending.length > AI_INBOX_PAGE_SIZE;
  const absenceCount = `${pending.length} absence${pending.length > 1 ? "s" : ""}`;
  return `
    <details class="planning-fold" data-planning-fold="unjustified"${planningState.aiOpen ? " open" : ""}>
      <summary>Absences injustifiées <span class="hierarchy-result-count">${absenceCount}</span></summary>
      <div class="planning-fold-body">
      <p class="hierarchy-meta">Un collaborateur planifié sans horaires renseignés apparaît ici pour le traffic manager, le resource manager et le manager. Dès qu'il indique sa présence, la ligne disparaît. S'il arrive en retard, le retard s'affiche dans <strong>Retards à valider</strong>. La justification se fait dans l'autre outil.</p>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              ${renderSortableTh("Collaborateur", "name", "planning-ai", { pageKey: "planning-ai" })}
              ${renderSortableTh("Date", "dayKey", "planning-ai", { pageKey: "planning-ai", firstDir: "desc" })}
              ${renderSortableTh("Statut", "status", "planning-ai", { pageKey: "planning-ai" })}
            </tr>
          </thead>
          <tbody>
            ${visible.length
              ? visible.map((item) => `
                <tr>
                  <td><strong>${escapeHtml(item.name)}</strong></td>
                  <td>${formatDate(item.dayKey)}</td>
                  <td>${badge("Absence injustifiée")}</td>
                </tr>`).join("")
              : `<tr><td colspan="3" class="empty-cell">Aucune absence injustifiée sur ce mois.</td></tr>`}
          </tbody>
        </table>
      </div>
      ${showPager ? `
      <nav class="ai-pager" aria-label="Pagination des absences injustifiées">
        <button type="button" class="outline-button" data-ai-page="${page - 1}"${page <= 1 ? " disabled" : ""}>Précédent</button>
        <span class="ai-pager__status">Page ${page} / ${totalPages}</span>
        <button type="button" class="outline-button" data-ai-page="${page + 1}"${page >= totalPages ? " disabled" : ""}>Suivant</button>
      </nav>` : ""}
      </div>
    </details>`;
}

const AJ_REVIEW_VALIDATION = "[[daylyx:validation]]";
const AJ_REVIEW_ADJUSTMENT = "[[daylyx:ajustement]]";

function justifiedReviewKind(item) {
  const comment = String(item?.comment || "");
  if (comment.includes(AJ_REVIEW_ADJUSTMENT)) return "ajustement";
  if (comment.includes(AJ_REVIEW_VALIDATION)) return "validation";
  return "";
}

function justifiedAbsenceAutoValidated(item) {
  if (justifiedReviewKind(item)) return false;
  const end = String(item?.end || item?.end_date || item?.start || item?.start_date || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(end)) return false;
  return end.slice(0, 7) < edsClockMonth();
}

function justifiedAbsenceStatusLabel(item) {
  const kind = justifiedReviewKind(item);
  if (kind === "ajustement") return "Ajusté";
  if (kind === "validation") return "Validé";
  if (justifiedAbsenceAutoValidated(item)) return "Validé automatiquement";
  return "À traiter";
}

function justifiedAbsenceDuration(item) {
  const unit = item?.unit || (Number(item?.hours) > 0 && !Number(item?.days) ? "hours" : "days");
  if (unit === "hours") return `${Number(item?.hours) || 0} h`;
  if (unit === "half") return "Demi-journée";
  const days = Number(item?.days) || 0;
  return `${days} jour${days > 1 ? "s" : ""}`;
}

function listJustifiedAbsences(model) {
  const ids = new Set((model?.profiles || getPlanningProfiles()).map((profile) => profile.id));
  const range = model?.range || planningMonthRange();
  return getPlanningLeaves()
    .filter((item) => {
      const userId = item.userId || item.user_id;
      if (!ids.has(userId) || !canJustifyAbsence(userId)) return false;
      if (leaveTypeKey(item.type || item.leave_type) !== "justified") return false;
      const start = String(item.start || item.start_date || "").slice(0, 10);
      const end = String(item.end || item.end_date || start).slice(0, 10);
      return Boolean(start && end && start <= range.end && end >= range.start);
    })
    .sort((a, b) => String(b.start || b.start_date).localeCompare(String(a.start || a.start_date))
      || String(a.name || "").localeCompare(String(b.name || ""), "fr"));
}

function renderJustifiedAbsenceInbox(model) {
  if (!(hasOrgWideAccess() || hasDirectReports() || isPlanningVacationLead())) return "";
  const pending = listJustifiedAbsences(model);
  const justifiedCount = `${pending.length} absence${pending.length > 1 ? "s" : ""}`;
  return `
    <details class="planning-fold" data-planning-fold="justified" data-guide="planning-justified"${planningState.justifiedOpen ? " open" : ""}>
      <summary>Absences justifiées <span class="hierarchy-result-count">${justifiedCount}</span></summary>
      <div class="planning-fold-body">
      <p class="hierarchy-meta">Une demande sur une absence justifiée a deux finalités : <strong>validation</strong> pour confirmer l'absence déclarée, ou <strong>ajustement</strong> pour corriger les dates, la durée ou le type. Ce n'est pas arrêté à minuit le dernier jour du mois. Sans validation ni ajustement, elle est validée automatiquement, sans correction.</p>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Collaborateur</th>
              <th>Type</th>
              <th>Du</th>
              <th>Au</th>
              <th>Durée</th>
              <th>Statut</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            ${pending.length
              ? pending.map((item) => {
                const userId = item.userId || item.user_id;
                const kind = justifiedReviewKind(item);
                const open = !kind;
                return `
                <tr>
                  <td><strong>${escapeHtml(item.name || profileById(userId)?.full_name || "Collaborateur")}</strong></td>
                  <td>${escapeHtml(getAbsenceDef(item.type)?.label || item.type || "Absence justifiée")}</td>
                  <td>${formatDate(item.start || item.start_date)}</td>
                  <td>${formatDate(item.end || item.end_date || item.start)}</td>
                  <td>${escapeHtml(justifiedAbsenceDuration(item))}</td>
                  <td>${badge(justifiedAbsenceStatusLabel(item))}</td>
                  <td class="delay-review-actions">
                    ${open ? `
                      <button type="button" class="primary" data-aj-validate data-leave-id="${escapeHtml(item.id)}">Valider</button>
                      <button type="button" class="outline-button" data-aj-adjust data-leave-id="${escapeHtml(item.id)}">Ajuster</button>` : ""}
                  </td>
                </tr>`;
              }).join("")
              : `<tr><td colspan="7" class="empty-cell">Aucune absence justifiée sur ce mois.</td></tr>`}
          </tbody>
        </table>
      </div>
      </div>
    </details>`;
}

function absenceReviewComment(item, marker, note) {
  const previous = String(item?.comment || "")
    .replace(AJ_REVIEW_VALIDATION, "")
    .replace(AJ_REVIEW_ADJUSTMENT, "")
    .trim();
  return [marker, previous, note].filter(Boolean).join(" ").replace(/\s+/g, " ").trim().slice(0, 400);
}

function patchLocalLeave(id, patch) {
  const apply = (row) => String(row.id) === String(id) ? { ...row, ...patch } : row;
  if (Array.isArray(appData.leaveRequests)) appData.leaveRequests = appData.leaveRequests.map(apply);
  if (Array.isArray(appData.teamLeaveRequests)) appData.teamLeaveRequests = appData.teamLeaveRequests.map(apply);
  const stored = loadStore("leaveRequests", []);
  if (stored.some((row) => String(row.id) === String(id))) saveStore("leaveRequests", stored.map(apply));
}

async function saveJustifiedAbsenceReview(id, patch) {
  const current = getPlanningLeaves().find((item) => String(item.id) === String(id));
  if (!current) throw new Error("Absence introuvable.");
  const userId = current.userId || current.user_id;
  if (!canJustifyAbsence(userId)) throw new Error("Seul le traffic manager, le resource manager ou le RH peut traiter cette absence.");
  if (usesDatabase()) {
    await updateWithOptionalFields("leave_requests", patch, "id", id, ["comment", "workflow_step"]);
    dataStamp.leave = 0;
    dataStamp.teamLeave = 0;
    await loadOwnLeave();
    if (canViewTeamLeaveCalendar()) await loadTeamLeaveRequests(planningMonthRange());
    return;
  }
  patchLocalLeave(id, {
    ...patch,
    type: patch.leave_type || current.type,
    start: patch.start_date || current.start,
    end: patch.end_date || current.end,
    comment: patch.comment
  });
}

async function validateJustifiedAbsence(id) {
  const current = getPlanningLeaves().find((item) => String(item.id) === String(id));
  if (!current || justifiedReviewKind(current)) return;
  await saveJustifiedAbsenceReview(id, {
    status: "Validé",
    comment: absenceReviewComment(current, AJ_REVIEW_VALIDATION, "Validation : absence confirmée.")
  });
}

function closeAdjustAbsenceDialog() {
  document.removeEventListener("keydown", onAdjustAbsenceKeydown);
  document.getElementById("adjust-absence-overlay")?.remove();
}

function onAdjustAbsenceKeydown(event) {
  if (event.key === "Escape") closeAdjustAbsenceDialog();
}

function openAdjustAbsenceDialog(id) {
  const current = getPlanningLeaves().find((item) => String(item.id) === String(id));
  if (!current || justifiedReviewKind(current)) return;
  const userId = current.userId || current.user_id;
  if (!canJustifyAbsence(userId)) return;
  closeAdjustAbsenceDialog();
  const types = ABSENCE_CODES.filter((item) => item.code !== "ABS INJUSTIFIER" && item.code !== "MISE A PIED");
  const overlay = document.createElement("div");
  overlay.id = "adjust-absence-overlay";
  overlay.className = "punch-rectify-overlay";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-labelledby", "adjust-absence-title");
  const unit = current.unit || "days";
  overlay.innerHTML = `
    <form id="adjust-absence-form" class="punch-rectify-card">
      <h3 id="adjust-absence-title">Ajuster l'absence</h3>
      <p class="hierarchy-meta">${escapeHtml(current.name || profileById(userId)?.full_name || "Collaborateur")}</p>
      <p class="data-note">Corrige le type, les dates ou la durée. L'absence reste justifiée. Ce formulaire n'est pas fermé à minuit le dernier jour du mois.</p>
      <label>
        Type
        <select name="type" required>
          ${types.map((item) => `<option value="${escapeHtml(item.code)}"${item.code === current.type ? " selected" : ""}>${escapeHtml(item.label)}</option>`).join("")}
        </select>
      </label>
      <div class="form-row">
        <label>Du <input type="date" name="start" required value="${escapeHtml(String(current.start || "").slice(0, 10))}"></label>
        <label>Au <input type="date" name="end" required value="${escapeHtml(String(current.end || current.start || "").slice(0, 10))}"></label>
      </div>
      <div class="form-row">
        <label>
          Unité
          <select name="unit">
            <option value="days"${unit === "days" ? " selected" : ""}>Jours</option>
            <option value="half"${unit === "half" ? " selected" : ""}>Demi-journée</option>
            <option value="hours"${unit === "hours" ? " selected" : ""}>Heures</option>
          </select>
        </label>
        <label>
          Durée
          <input type="number" name="amount" min="0.5" max="365" step="0.5" required value="${escapeHtml(String(unit === "hours" ? (current.hours || 1) : (current.days || 1)))}">
        </label>
      </div>
      <label class="popup-comment-field">
        Commentaire
        <textarea name="note" rows="4" maxlength="240" placeholder="Motif de l'ajustement"></textarea>
      </label>
      <div class="punch-rectify-actions">
        <button type="button" class="outline-button" data-adjust-close>Annuler</button>
        <button type="submit" class="primary">Enregistrer l'ajustement</button>
      </div>
    </form>`;
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) closeAdjustAbsenceDialog();
  });
  overlay.querySelector("[data-adjust-close]")?.addEventListener("click", closeAdjustAbsenceDialog);
  overlay.querySelector("#adjust-absence-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    withAction(async () => {
      const start = String(data.get("start") || "");
      const end = String(data.get("end") || "");
      const nextUnit = String(data.get("unit") || "days");
      const amount = Number(data.get("amount"));
      if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || end < start) {
        throw new Error("Les dates de l'absence sont invalides.");
      }
      if (!Number.isFinite(amount) || amount <= 0) throw new Error("Indiquez une durée supérieure à 0.");
      const type = String(data.get("type") || current.type);
      await saveJustifiedAbsenceReview(id, {
        leave_type: type,
        type,
        start_date: start,
        end_date: end,
        unit: nextUnit,
        days: nextUnit === "hours" ? 1 : amount,
        hours: nextUnit === "hours" ? amount : 0,
        status: "Validé",
        comment: absenceReviewComment(current, AJ_REVIEW_ADJUSTMENT, String(data.get("note") || "Ajustement de l'absence déclarée."))
      });
      closeAdjustAbsenceDialog();
    });
  });
  document.body.appendChild(overlay);
  overlay.querySelector("[name='type']")?.focus();
  document.addEventListener("keydown", onAdjustAbsenceKeydown);
}

function closeJustifyAbsenceDialog() {
  document.removeEventListener("keydown", onJustifyAbsenceKeydown);
  document.getElementById("justify-absence-overlay")?.remove();
}

function onJustifyAbsenceKeydown(event) {
  if (event.key === "Escape") closeJustifyAbsenceDialog();
}

function openJustifyAbsenceDialog(userId, dayKey) {
  if (!canJustifyAbsence(userId) || !dayKey) return;
  closeJustifyAbsenceDialog();
  closePlanningDayDialog();
  const profile = profileById(userId);
  const overlay = document.createElement("div");
  overlay.id = "justify-absence-overlay";
  overlay.className = "punch-rectify-overlay";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-labelledby", "justify-absence-title");
  overlay.innerHTML = `
    <form id="justify-absence-form" class="punch-rectify-card">
      <h3 id="justify-absence-title">Justifier l'absence</h3>
      <p class="hierarchy-meta">${escapeHtml(profile?.full_name || "Collaborateur")} · ${escapeHtml(formatDate(dayKey))}</p>
      <p class="data-note">Le jour passe d'absence injustifiée (AI) à absence justifiée (AJ). Le commentaire est obligatoire ; une pièce jointe peut être jointe si elle est disponible.</p>
      <label class="popup-comment-field">
        Commentaire
        <textarea name="comment" rows="6" required minlength="4" maxlength="400" placeholder="Motif de la justification"></textarea>
      </label>
      <label>Pièce jointe <input type="file" name="file" accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/*"></label>
      <input type="hidden" name="userId" value="${escapeHtml(userId)}">
      <input type="hidden" name="dayKey" value="${escapeHtml(dayKey)}">
      <div class="punch-rectify-actions">
        <button type="button" class="outline-button" data-justify-absence-close>Annuler</button>
        <button type="submit" class="primary">Valider en AJ</button>
      </div>
    </form>`;
  const close = () => closeJustifyAbsenceDialog();
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) close();
  });
  overlay.querySelector("[data-justify-absence-close]")?.addEventListener("click", close);
  overlay.querySelector("#justify-absence-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    withAction(async () => {
      await submitJustifyAbsence({
        userId: String(data.get("userId") || ""),
        dayKey: String(data.get("dayKey") || ""),
        comment: String(data.get("comment") || ""),
        attachmentName: data.get("file")?.name || ""
      });
      closeJustifyAbsenceDialog();
    });
  });
  document.body.appendChild(overlay);
  overlay.querySelector("[name='comment']")?.focus();
  document.addEventListener("keydown", onJustifyAbsenceKeydown);
}

async function submitJustifyAbsence({ userId, dayKey, comment, attachmentName }) {
  if (!canJustifyAbsence(userId)) {
    throw new Error("Seul le traffic manager ou le RH peut justifier cette absence.");
  }
  const dateKey = String(dayKey || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) throw new Error("Journée invalide.");
  if (!isClosedPlanningDay(dateKey)) {
    throw new Error("La justification n'est possible que pour une journée close.");
  }
  const note = sanitizePunchReason(comment);
  if (note.length < 4) throw new Error("Indiquez un commentaire de justification (4 caractères minimum).");
  const profile = profileById(userId);
  const chain = typeof getLeaveValidatorChain === "function" ? getLeaveValidatorChain(userId) : [];
  const payload = {
    userId,
    type: "ABS JUSTTIFIER",
    start: dateKey,
    end: dateKey,
    days: 1,
    hours: null,
    unit: "days",
    halfDay: "",
    motif: "Absence justifiée",
    attachmentName: String(attachmentName || "").replace(/[\u0000-\u001F\u007F]/g, " ").trim().slice(0, 180),
    comment: note,
    workflowStep: Math.max(chain.length, 1),
    status: "Approuve",
    name: profile?.full_name || "",
    created: new Date().toISOString()
  };
  if (usesDatabase()) {
    await insertLeaveRequestRow({
      user_id: userId,
      leave_type: payload.type,
      start_date: payload.start,
      end_date: payload.end,
      days: payload.days,
      hours: payload.hours,
      unit: payload.unit,
      half_day: null,
      motif: payload.motif,
      attachment_name: payload.attachmentName || null,
      workflow_step: payload.workflowStep,
      comment: payload.comment,
      status: payload.status
    });
    dataStamp.leave = 0;
    dataStamp.teamLeave = 0;
    await loadOwnLeave();
    if (canViewTeamLeaveCalendar()) {
      await loadTeamLeaveRequests(currentPage === "planning" ? planningMonthRange() : getLeaveCalendarMonth());
    }
    return;
  }
  const requests = loadStore("leaveRequests", []);
  requests.unshift({ id: Date.now(), ...payload });
  saveStore("leaveRequests", requests);
}

function planningOwnView() {
  return !hasOrgWideAccess() && !hasDirectReports() && !isPlanningVacationLead();
}

function buildPlanningModel(options = {}) {
  syncPlanningDeptFilter();
  const allRows = Boolean(options.allRows);
  const searchQuery = tableSearchQuery("planning").trim();
  const gridPageNumber = Number(tablePageState[tablePageKey("planning")]) || 1;
  const memoKey = `${currentPlanningLoadKey()}|${dataStamp.teamPunches || 0}|${dataStamp.planningEntries || 0}|${dataStamp.teamLeave || 0}|${(appData.teamPunches || []).length}|${(appData.planningEntries || []).length}|${(appData.teamLeaveRequests || []).length}|${planningState.tab}|${searchQuery}|${gridPageNumber}|${planningPunchesPending ? 1 : 0}`;
  if (!allRows && planningModelMemo.key === memoKey && planningModelMemo.model) return planningModelMemo.model;
  const cursor = getPlanningCursor();
  const range = planningMonthRange(cursor);
  const days = planningDaysOfMonth(cursor);
  const dept = planningState.dept;
  const profiles = getPlanningProfiles(dept);
  const matchedProfiles = searchQuery
    ? profiles.filter((profile) => rowMatchesSearch(searchQuery, profileSearchText(profile)))
    : profiles;
  const gridPage = !allRows && planningState.tab === "grid"
    ? paginateList("planning", matchedProfiles, PLANNING_GRID_PAGE_SIZE)
    : null;
  const rowProfiles = gridPage ? gridPage.items : matchedProfiles;
  const flexible = planningIncludesRnd(dept);
  const punches = getReportPunches();
  const daily = summarizeTeamPunchesByDay(punches, range.start, range.end);
  const leaves = getPlanningLeaves();
  const logs = [];
  const gapAgents = {
    delay: new Set(),
    early: new Set(),
    missing: new Set(),
    hours: new Set(),
    telework: new Set(),
    unjustified: new Set()
  };

  const imported = planningSlotsByUserDay();
  const dailyByKey = new Map();
  daily.forEach((row) => dailyByKey.set(`${row.userId}|${row.dayKey}`, row));
  const leavesByUser = new Map();
  leaves.forEach((item) => {
    const id = item.userId || item.user_id;
    if (!id) return;
    const bucket = leavesByUser.get(id);
    if (bucket) bucket.push(item);
    else leavesByUser.set(id, [item]);
  });
  const rows = rowProfiles.map((profile) => {
    const cells = {};
    const userLeaves = leavesByUser.get(profile.id) || [];
    const leftAt = profileDateKey(profile.left_at);
    days.forEach((dayKey) => {
      if (!profileActiveOnDay(profile, dayKey)) {
        const weekend = isWeekendDate(parseLocalDate(dayKey));
        cells[dayKey] = {
          codes: [],
          title: leftAt && dayKey > leftAt
            ? `Départ le ${formatDate(leftAt)}`
            : (weekend ? "Jour OFF" : "Hors contrat"),
          off: true,
          edited: false,
          unjustifiedPending: false,
          departed: true
        };
        return;
      }
      const slots = imported.get(`${profile.id}|${dayKey}`);
      const plannedHours = slots
        ? planningSlotsPlannedHours(slots, profile.id, dayKey)
        : null;
      const plannedAbsence = Boolean(slots && slots.some((item) => PLANNING_ABSENCE_CODES.has(item.kind)));
      const dayRow = dailyByKey.get(`${profile.id}|${dayKey}`) || null;
      const weekend = isWeekendDate(parseLocalDate(dayKey));
      const holiday = isHolidayKey(dayKey, profile);
      const working = holiday ? false : (plannedHours == null ? isWorkingDayKey(dayKey, profile) : (plannedHours > 0 || plannedAbsence));
      const dayLeaves = weekend ? [] : userLeaves.filter((item) => leaveCoversPlanningDay(item, dayKey));
      const codes = [];
      const notes = [];
      if (holiday) {
        codes.push("FER");
        notes.push(`Jour férié ${holidayCalendarLabel(getHolidayCalendar(profile))}`);
      }
      if (slots) {
        slots.forEach((item) => {
          if (!item.kind) return;
          if (plannedHours <= 0 && item.kind === "PR") return;
          codes.push(item.kind);
        });
        notes.push(`Prévu ${plannedHours}h`);
        const departTime = planningDepartTimeFromSlots(slots);
        if (departTime) notes.push(`Départ ${departTime}`);
        const importedMatricule = slots.map((item) => item.matricule).find(Boolean);
        if (importedMatricule) notes.push(`Matricule ${importedMatricule}`);
      }
      const recoveredCodes = [];
      dayLeaves.forEach((item) => {
        const code = planningLeaveCode(item.type);
        if (code) {
          recoveredCodes.push(code);
          notes.push(item.type);
          logs.push({ dayKey, name: profile.full_name, kind: code, detail: item.type, source: "demande" });
          if (code === "AI") gapAgents.unjustified.add(profile.id);
        }
      });
      if (recoveredCodes.length) {
        for (let index = codes.length - 1; index >= 0; index -= 1) {
          if (PLANNING_ABSENCE_CODES.has(codes[index]) && codes[index] !== "FER") codes.splice(index, 1);
        }
        recoveredCodes.forEach((code) => codes.push(code));
      }
      if (dayRow) {
        const stats = analyzeWorkedDay(dayRow, profile);
        const loc = dayRow.workLocation || (dayRow.punches && dayRow.punches[0] && dayRow.punches[0].workLocation);
        if (loc === "remote") {
          codes.push("TT");
          gapAgents.telework.add(profile.id);
        } else if (!dayLeaves.length && !plannedAbsence && !(slots && plannedHours > 0 && slots.some((item) => item.kind === "PR"))) {
          if (working) codes.push("PR");
        }
        if (working && stats.delayMin > 0) {
          codes.push("RE");
          notes.push(`Retard ${stats.delayMin} min`);
          logs.push({ dayKey, name: profile.full_name, kind: "RE", detail: `${stats.delayMin} min`, source: "pointage" });
          gapAgents.delay.add(profile.id);
        }
        if (dayRow.adminVacationCredit) notes.push("8h règle interne");
        if (!flexible && working) {
          const early = earlyLeaveMinutes(dayRow, profile);
          if (early > 0) {
            codes.push("DP");
            notes.push(`Départ ${early} min`);
            logs.push({ dayKey, name: profile.full_name, kind: "DP", detail: `${early} min`, source: "pointage" });
            gapAgents.early.add(profile.id);
          }
        }
        const targetMs = stats.plannedMs || 8 * 3600000;
        if (flexible && working && stats.realizedMs > 0 && stats.realizedMs < targetMs) {
          codes.push("EC");
          notes.push(`${formatDuration(stats.realizedMs)} / ${formatDuration(targetMs)}`);
          logs.push({ dayKey, name: profile.full_name, kind: "EC", detail: `${formatDuration(stats.realizedMs)} / ${formatDuration(targetMs)}`, source: "pointage" });
          gapAgents.hours.add(profile.id);
        }
      } else if (working && !dayLeaves.length && !plannedAbsence && slots && plannedHours > 0) {
        if (!codes.some((code) => code === "PR" || code === "TT")) {
          codes.push(slots.some((item) => item.kind === "TT") ? "TT" : "PR");
        }
      } else if (working && !dayLeaves.length && !plannedAbsence) {
        notes.push("Horaires non renseignés");
        logs.push({ dayKey, name: profile.full_name, kind: "AB", detail: "Journée travaillée sans horaires renseignés, ni demande", source: "écart" });
        gapAgents.missing.add(profile.id);
        codes.push("AB");
      }
      const uniqueCodes = [...new Set(codes)];
      const leaveAbsence = uniqueCodes.some((code) => (
        PLANNING_ABSENCE_CODES.has(code) && code !== "FER" && code !== "DE"
      ));
      const plannedPresence = uniqueCodes.some((code) => code === "PR" || code === "TT" || code === "FER" || code === "DE");
      const editor = planningSlotsEditor(slots);
      if (editor.label) notes.push(editor.label);
      const unjustifiedPending = !weekend && !planningPunchesPending && isUnjustifiedAbsenceDay(profile, dayKey, {
        slots: slots || null,
        dayLeaves,
        dayRow
      });
      if (unjustifiedPending) {
        notes.push("Absence injustifiée");
        logs.push({ dayKey, name: profile.full_name, kind: "AI", detail: "Planifié sans pointage", source: "écart" });
        gapAgents.unjustified.add(profile.id);
      }
      const displayCodes = unjustifiedPending
        ? ["AI"]
        : uniqueCodes.filter((code) => {
          if (leaveAbsence && (code === "PR" || code === "TT")) return false;
          if (plannedPresence && code === "AB") return false;
          return true;
        });
      if (!unjustifiedPending && !displayCodes.length && working && !dayLeaves.length && !plannedAbsence && slots && plannedHours > 0) {
        displayCodes.push(slots.some((item) => item.kind === "TT") ? "TT" : "PR");
      }
      const shownCodes = holiday
        ? ["FER"]
        : weekend
          ? displayCodes.filter((code) => code === "FER" || code === "PR" || code === "TT" || code === "DE" || code === "RE" || code === "DP")
          : displayCodes;
      cells[dayKey] = {
        codes: shownCodes,
        title: weekend && !shownCodes.length ? "Jour OFF" : notes.join(" · "),
        off: weekend ? !shownCodes.some((code) => code === "PR" || code === "TT" || code === "DE") : !working,
        edited: Boolean(slots && slots.some((item) => item.source === "manual" || item.source === "assign")),
        unjustifiedPending
      };
    });
    return { profile, cells };
  });

  logs.sort((a, b) => String(b.dayKey).localeCompare(String(a.dayKey)) || String(a.name).localeCompare(String(b.name), "fr"));
  const model = { cursor, range, days, dept, flexible, profiles, rows, logs, gapAgents, gridPage: gridPage ? { ...gridPage, items: rows } : null };
  if (!allRows) planningModelMemo = { key: memoKey, model };
  return model;
}

function planningExportHours(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "";
  return (Math.round(number * 100) / 100).toFixed(2).replace(".", ",");
}

function exportPlanningCsv() {
  const model = buildPlanningModel({ allRows: true });
  if (!model.rows.length) {
    alert("Aucun collaborateur à exporter pour ce planning.");
    return;
  }
  const labels = new Map(PLANNING_CODES.map((item) => [item.code, item.label]));
  const imported = planningSlotsByUserDay();
  const dailyByKey = new Map();
  summarizeTeamPunchesByDay(getReportPunches(), model.range.start, model.range.end)
    .forEach((row) => dailyByKey.set(`${row.userId}|${row.dayKey}`, row));
  const leaves = getMergedLeaveRequests();
  const headers = [
    "Matricule RH", "Cegid ID", "Nom", "Département", "Vacation", "Date", "Jour",
    "Codes planning", "Libellés", "Heures prévues", "Arrivée", "Départ",
    "Heures réalisées", "Retard (min)", "Départ anticipé (min)", "Écart heures (réalisé - prévu)",
    "Absence / congé", "Statut absence / congé", "Observations"
  ];
  const rows = [];
  model.rows.forEach(({ profile, cells }) => {
    const userLeaves = leaves.filter((item) => (item.userId || item.user_id) === profile.id);
    model.days.forEach((dayKey) => {
      const cell = cells[dayKey] || { codes: [], title: "" };
      const date = parseLocalDate(dayKey);
      const slots = imported.get(`${profile.id}|${dayKey}`);
      const dayRow = dailyByKey.get(`${profile.id}|${dayKey}`) || null;
      const stats = dayRow ? analyzeWorkedDay(dayRow, profile) : null;
      const plannedHours = cell.departed
        ? null
        : slots
          ? planningSlotsPlannedHours(slots, profile.id, dayKey)
          : (cell.off ? 0 : Number(getActiveShift(profile, dayKey).plannedHours || 0));
      const realizedHours = stats ? stats.realizedMs / 3600000 : null;
      const early = dayRow && !model.flexible ? earlyLeaveMinutes(dayRow, profile) : 0;
      const dayLeaves = userLeaves.filter((item) => leaveCoversPlanningDay(item, dayKey));
      const codes = cell.codes || [];
      rows.push([
        getProfileMatricule(profile.id) || profile.matricule || "",
        profile.hr_id || "",
        profile.full_name || "",
        profile.department || "",
        planningDeptOf(profile).toUpperCase(),
        dayKey.split("-").reverse().join("/"),
        date.toLocaleDateString("fr-FR", { weekday: "long" }),
        codes.join(" + "),
        codes.map((code) => labels.get(code) || code).join(" + "),
        plannedHours == null ? "" : planningExportHours(plannedHours),
        dayRow?.startTime ? formatTime(dayRow.startTime) : "",
        dayRow?.endTime ? formatTime(dayRow.endTime) : "",
        realizedHours == null ? "" : planningExportHours(realizedHours),
        stats?.delayMin ? String(stats.delayMin) : "",
        early > 0 ? String(early) : "",
        realizedHours != null && plannedHours ? planningExportHours(realizedHours - plannedHours) : "",
        dayLeaves.map((item) => item.type || item.leave_type || "").filter(Boolean).join(" + "),
        dayLeaves.map((item) => item.status || "").filter(Boolean).join(" + "),
        cell.title || ""
      ]);
    });
  });
  const monthKey = model.range.start.slice(0, 7);
  const dept = model.dept && model.dept !== "all" ? `-${model.dept}` : "";
  const filename = `planning-${monthKey}${dept}.csv`;
  downloadCsv(filename, headers, rows);
  auditReportExport("export.planning", model.range, rows.length, filename);
}

/* planningPage() moved to pages/planning.js */

function planningAssignScopeLists() {
  const profiles = getPlanningProfiles("all");
  const departments = [...new Set(profiles.map((profile) => String(profile.department || "").trim()).filter(Boolean))]
    .sort((left, right) => left.localeCompare(right, "fr"));
  const reportIds = new Set(profiles.map((profile) => profile.manager_id).filter(Boolean));
  const managers = profiles
    .filter((profile) => reportIds.has(profile.id))
    .sort((left, right) => String(left.full_name || "").localeCompare(String(right.full_name || ""), "fr"));
  const people = [...profiles].sort((left, right) =>
    String(left.full_name || "").localeCompare(String(right.full_name || ""), "fr")
  );
  return { departments, managers, people };
}

function planningProfileBu(profile) {
  return String(profile?.division_name || "").trim();
}

function planningBuKey(value) {
  return String(value || "").trim().toLocaleLowerCase("fr");
}

function planningRndBuOptions() {
  const names = [...new Set(
    getPlanningProfiles("rnd").map(planningProfileBu).filter(Boolean)
  )].sort((left, right) => left.localeCompare(right, "fr"));
  return names.length ? names : ["Retail", "Entreprise"];
}

function planningAssignShowsRndBu(scope, scopeValue) {
  const values = Array.isArray(scopeValue) ? scopeValue : [scopeValue];
  return (scope === "department" || scope === "shift") && values.map((item) => String(item || "")).includes("rnd");
}

function planningAssignSelectedValues(dataOrAssign) {
  if (dataOrAssign && typeof dataOrAssign.getAll === "function") {
    return [...new Set(dataOrAssign.getAll("scope_value").map((item) => String(item || "").trim()).filter(Boolean))];
  }
  const assign = dataOrAssign || {};
  if (Array.isArray(assign.scopeValues)) {
    return [...new Set(assign.scopeValues.map((item) => String(item || "").trim()).filter(Boolean))];
  }
  const single = String(assign.scopeValue || "").trim();
  return single ? [single] : [];
}

function resolvePlanningAssignProfiles(data) {
  const all = getPlanningProfiles("all");
  const scope = String(data.get("scope") || "shift");
  const values = planningAssignSelectedValues(data);
  const bu = String(data.get("bu") || "");
  const inRndBu = (profile) => {
    if (planningDeptOf(profile) !== "rnd") return true;
    if (!planningAssignShowsRndBu(scope, values) || !bu || bu === "all") return true;
    if (bu === "__none__") return !planningProfileBu(profile);
    return planningBuKey(planningProfileBu(profile)) === planningBuKey(bu);
  };
  if (!values.length) return [];
  if (scope === "shift" || scope === "department") {
    const selected = new Set(values);
    return all.filter((profile) => selected.has(planningDeptOf(profile)) && inRndBu(profile));
  }
  if (scope === "manager") {
    const selected = new Set(values);
    return all.filter((profile) => selected.has(profile.manager_id));
  }
  if (scope === "collaborator") {
    const selected = new Set(values);
    return all.filter((profile) => selected.has(profile.id));
  }
  return all;
}

function planningAssignWorkDates(start, end, mode) {
  const from = parseLocalDate(start);
  const to = parseLocalDate(end);
  const dates = [];
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to < from) return dates;
  const cursor = new Date(from);
  while (cursor <= to) {
    const key = toDateKey(cursor);
    const weekday = cursor.getDay();
    if (mode === "all" || (weekday >= 1 && weekday <= 5)) dates.push(key);
    cursor.setDate(cursor.getDate() + 1);
  }
  return dates;
}

function defaultPlanningHybridMap() {
  return { 1: "PR", 2: "PR", 3: "PR", 4: "PR", 5: "PR" };
}

function normalizePlanningHybridMap(raw) {
  const allowed = Object.fromEntries(PLANNING_MANUAL_CODES.map((item) => [item.code, true]));
  const source = raw && typeof raw === "object" ? raw : {};
  const map = {};
  PLANNING_HYBRID_DAYS.forEach((day) => {
    const kind = String(source[day.id] || "").toUpperCase();
    if (allowed[kind]) map[day.id] = kind;
  });
  return map;
}

function readPlanningHybridMap(data) {
  const map = {};
  PLANNING_HYBRID_DAYS.forEach((day) => {
    if (!data.get(`hybrid_on_${day.id}`)) return;
    map[day.id] = String(data.get(`hybrid_kind_${day.id}`) || "PR");
  });
  return normalizePlanningHybridMap(map);
}

function planningAssignHybridSlots(start, end, hybridMap) {
  const map = normalizePlanningHybridMap(hybridMap);
  const from = parseLocalDate(start);
  const to = parseLocalDate(end);
  const slots = [];
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to < from) return slots;
  const cursor = new Date(from);
  while (cursor <= to) {
    const kind = map[String(cursor.getDay())];
    if (kind) slots.push({ date: toDateKey(cursor), kind });
    cursor.setDate(cursor.getDate() + 1);
  }
  return slots;
}

function planningHybridLegend(hybridMap) {
  const map = normalizePlanningHybridMap(hybridMap);
  return PLANNING_HYBRID_DAYS
    .filter((day) => map[day.id])
    .map((day) => `${day.label} ${map[day.id]}`)
    .join(" · ");
}

function planningAssignEndHhmm(dataOrValue) {
  const raw = dataOrValue && typeof dataOrValue.get === "function"
    ? String(dataOrValue.get("depart_time") || dataOrValue.get("end_time") || "").trim()
    : String(dataOrValue || "").trim();
  if (/^\d{1,2}:\d{2}$/.test(raw)) return normalizeHhmm(raw, "16:00");
  return "16:00";
}

function planningAssignNeedsDepart(dataOrAssign) {
  if (dataOrAssign && typeof dataOrAssign.get === "function") {
    if (String(dataOrAssign.get("days") || "week") === "hybrid") {
      return Object.values(readPlanningHybridMap(dataOrAssign)).includes("DP");
    }
    return String(dataOrAssign.get("kind") || "PR").toUpperCase() === "DP";
  }
  const assign = dataOrAssign && typeof dataOrAssign === "object" ? dataOrAssign : {};
  if (String(assign.days || "week") === "hybrid") {
    return Object.values(normalizePlanningHybridMap(assign.hybrid)).includes("DP");
  }
  return String(assign.kind || "PR").toUpperCase() === "DP";
}

function planningDepartTimeFromNote(value) {
  const text = String(value || "");
  const match = text.match(/d[ée]part\s*(?:anticip[ée]\s*[àa]\s*)?(\d{1,2}:\d{2})/i);
  if (!match) return "";
  return normalizeHhmm(match[1], "");
}

function planningDepartTimeFromSlots(slots) {
  for (const item of slots || []) {
    const found = planningDepartTimeFromNote(item.note);
    if (found) return found;
  }
  return "";
}

function planningUserNoteFromSlots(slots) {
  const raw = (slots || []).map((item) => item.note).find(Boolean) || "";
  return String(raw)
    .replace(/^Affectation masse\s*·\s*/i, "")
    .replace(/^d[ée]part\s+\d{1,2}:\d{2}(?:\s*·\s*)?/i, "")
    .replace(/^Affectation masse$/i, "")
    .trim();
}

function planningComposeDayNote({ kind, departTime, note }) {
  const comment = String(note || "").trim().slice(0, 240);
  if (String(kind || "").toUpperCase() !== "DP") return comment;
  const stamp = `Départ ${normalizeHhmm(departTime, "16:00")}`;
  if (!comment) return stamp;
  if (/d[ée]part\s*\d{1,2}:\d{2}/i.test(comment)) return comment;
  return `${stamp} · ${comment}`.slice(0, 240);
}

function planningCoverageHours(coverage, profile) {
  const planned = Number(getProfileShift(profile)?.plannedHours || 8);
  const hours = coverage === "morning" || coverage === "afternoon" ? planned / 2 : planned;
  return Math.max(0, Math.min(12, Math.round(hours * 100) / 100));
}

function planningDayCoverage(slots) {
  if (slots.length === 1 && Number(slots[0].slot) === 2) return "afternoon";
  if (slots.length === 1 && Number(slots[0].hours) > 0 && Number(slots[0].hours) <= 4) return "morning";
  return "day";
}

function planningDaySlotSummary(slots) {
  if (!slots.length) return "Aucun créneau saisi (la case peut afficher un congé ou des horaires).";
  return slots
    .slice()
    .sort((left, right) => left.slot - right.slot)
    .map((item) => {
      const coverage = planningDayCoverage(slots);
      const period = slots.length > 1
        ? (Number(item.slot) === 2 ? "Après-midi" : "Matin")
        : (coverage === "afternoon" ? "Après-midi" : (coverage === "morning" ? "Matin" : "Journée"));
      if (String(item.kind || "").toUpperCase() === "DP") {
        const depart = planningDepartTimeFromNote(item.note);
        return depart ? `${period} : DP (départ ${depart})` : `${period} : DP`;
      }
      return `${period} : ${item.kind}`;
    })
    .join(" · ");
}

function syncPlanningDayDialogFields(overlay) {
  const kind = String(overlay.querySelector("[name='kind']")?.value || "PR").toUpperCase();
  const isDp = kind === "DP";
  overlay.querySelectorAll("[data-planning-coverage-fields]").forEach((node) => {
    node.hidden = isDp;
  });
  overlay.querySelectorAll("[data-planning-depart-fields]").forEach((node) => {
    node.hidden = !isDp;
  });
}

function planningHoursUntilEnd(endHhmm, shift) {
  const startMin = minutesFromHhmm(shift?.start || "08:00");
  const endMin = minutesFromHhmm(endHhmm);
  if (!(endMin > startMin)) return 0;
  const lunchFrom = minutesFromHhmm(shift?.lunchFrom || "12:00");
  const lunchTo = minutesFromHhmm(shift?.lunchTo || "14:00");
  const lunchCap = Number(shift?.lunchMin) || 0;
  let lunch = 0;
  if (endMin <= lunchFrom) lunch = 0;
  else if (endMin <= lunchTo) return Math.max(0, Math.min(12, Math.round(((lunchFrom - startMin) / 60) * 100) / 100));
  else lunch = lunchCap;
  const hours = (endMin - startMin - lunch) / 60;
  return Math.max(0, Math.min(12, Math.round(hours * 100) / 100));
}

function planningAssignShiftForProfile(profile, shiftCode) {
  const code = String(shiftCode || "").toLowerCase();
  if (code && SHIFT_PRESETS[code]) return resolveShiftPreset(code);
  return getProfileShift(profile);
}

function buildMassPlanningEntries(profiles, options) {
  const allowed = Object.fromEntries(PLANNING_MANUAL_CODES.map((item) => [item.code, true]));
  const kind = allowed[String(options.kind || "PR").toUpperCase()] ? String(options.kind).toUpperCase() : "PR";
  const isDp = kind === "DP";
  const endTime = isDp ? planningAssignEndHhmm(options.endTime) : "";
  const shiftCode = String(options.shiftCode || "");
  const entries = [];
  profiles.forEach((profile) => {
    const shift = planningAssignShiftForProfile(profile, shiftCode);
    const hours = Math.max(0, Math.min(12, Number(shift.plannedHours || 8)));
    options.dates.forEach((workDate) => {
      entries.push({
        user_id: profile.id,
        work_date: workDate,
        slot: 1,
        kind,
        hours,
        department: profile.department || "",
        structure: "",
        location: kind === "TT" ? "Télétravail" : "",
        note: isDp ? `Affectation masse · départ ${endTime}` : "Affectation masse",
        source: "assign",
        matricule: profile.matricule || ""
      });
    });
  });
  return entries;
}

async function savePlanningEntries(entries, { replaceFrom, replaceTo, replaceDates, userIds, reload = true }) {
  const ids = [...new Set((userIds || []).filter(Boolean))];
  const dates = [...new Set((replaceDates || []).map((day) => String(day || "").slice(0, 10)).filter((day) => /^\d{4}-\d{2}-\d{2}$/.test(day)))];
  if (demoMode || !usesDatabase()) {
    const daySet = new Set(dates);
    appData.planningEntries = [
      ...getPlanningEntries().filter((row) => {
        const day = String(row.work_date || "").slice(0, 10);
        const uid = row.user_id || row.userId;
        if (!ids.includes(uid)) return true;
        if (daySet.size) return !daySet.has(day);
        return !(replaceFrom && replaceTo && day >= replaceFrom && day <= replaceTo);
      }),
      ...entries.map((row, index) => ({
        ...row,
        id: `local-pl-${Date.now()}-${index}`,
        created_by: session?.user?.id || "",
        created_at: new Date().toISOString()
      }))
    ];
    const touched = [...new Set([...ids, ...entries.map((row) => row.user_id || row.userId).filter(Boolean)])];
    recordLocalAudit(
      "planning.change",
      `Planning du ${replaceFrom || "—"} au ${replaceTo || "—"}`,
      touched.length === 1 ? (profileById(touched[0])?.full_name || "") : (touched.length ? `${touched.length} profils` : "")
    );
    const span = replaceFrom && replaceTo
      ? (replaceFrom === replaceTo ? ` du ${formatDate(replaceFrom)}` : ` du ${formatDate(replaceFrom)} au ${formatDate(replaceTo)}`)
      : "";
    touched.forEach((recipientId) => {
      pushDemoHrAlert({
        recipientId,
        title: "Planning modifié",
        body: `Votre planning a été mis à jour${span}.`,
        kind: "modification",
        page: "planning",
        dedupe: `planning-${recipientId}-${replaceFrom || ""}-${replaceTo || ""}-${Date.now()}`
      });
    });
    invalidateDataKeys(["planningEntries"]);
    dataStamp.planningEntries = Date.now();
    return { imported: entries.length };
  }
  const send = async (rows, replaceIds) => {
    const { data, error } = await supabaseClient.rpc("import_planning_entries", {
      entries: rows,
      replace_from: replaceIds.length ? replaceFrom : "",
      replace_to: replaceIds.length ? replaceTo : "",
      replace_dates: replaceIds.length ? dates : [],
      replace_user_ids: replaceIds
    });
    if (error) throw error;
    if (data && data.error) throw new Error(data.error.message || "Affectation planning refusée.");
  };
  const batches = planningSaveBatches(entries, ids);
  const failures = [];
  let savedUsers = 0;
  for (const batch of batches) {
    try {
      await send(batch.rows, batch.replaceIds);
      savedUsers += batch.userIds.length;
    } catch (error) {
      failures.push({ count: batch.userIds.length, message: formatAppError(error) });
    }
  }
  invalidateDataKeys(["planningEntries"]);
  dataStamp.planningEntries = Date.now();
  if (reload) await loadPlanningEntries();
  if (failures.length) {
    const failedUsers = failures.reduce((total, item) => total + item.count, 0);
    throw new Error(`Planning enregistré pour ${savedUsers} agent${savedUsers > 1 ? "s" : ""}, échec pour ${failedUsers} agent${failedUsers > 1 ? "s" : ""} (leur planning précédent est conservé) : ${failures[0].message}`);
  }
  return { imported: entries.length };
}

function planningSaveBatches(entries, replaceIds, maxRows = 1500, maxUsers = 300) {
  const clearIds = new Set(replaceIds);
  const byUser = new Map(replaceIds.map((id) => [id, []]));
  entries.forEach((row) => {
    const uid = row.user_id || row.userId || "";
    if (!byUser.has(uid)) byUser.set(uid, []);
    byUser.get(uid).push(row);
  });
  const batches = [];
  let current = null;
  byUser.forEach((rows, uid) => {
    if (!current || (current.userIds.length && (current.rows.length + rows.length > maxRows || current.userIds.length >= maxUsers))) {
      current = { userIds: [], replaceIds: [], rows: [] };
      batches.push(current);
    }
    current.userIds.push(uid);
    if (clearIds.has(uid)) current.replaceIds.push(uid);
    rows.forEach((row) => current.rows.push(row));
  });
  return batches.length ? batches : [{ userIds: [], replaceIds: [], rows: [] }];
}

async function applyMassShiftCode(profiles, shiftCode) {
  if (!shiftCode || !["cs", "ces", "rnd", "adm"].includes(shiftCode)) return 0;
  const holiday = defaultHolidayCalendarForShift(shiftCode);
  const ids = [];
  profiles.forEach((profile) => {
    if (profile.shift_code === shiftCode) return;
    profile.shift_code = shiftCode;
    profile.holiday_calendar = holiday;
    ids.push(profile.id);
  });
  if (!ids.length || demoMode || !usesDatabase()) return ids.length;
  for (let i = 0; i < ids.length; i += 80) {
    const slice = ids.slice(i, i + 80);
    const { error } = await supabaseClient.from("profiles").update({
      shift_code: shiftCode,
      holiday_calendar: holiday
    }).in("id", slice);
    if (error) throw error;
  }
  return ids.length;
}

const TT_QUOTA_BY_DEPT = { rnd: 3, cs: 2, ces: 2, adm: 2 };

function ttQuotaForDept(dept) {
  return TT_QUOTA_BY_DEPT[String(dept || "").toLowerCase()] || 2;
}

function personTtQuota(person) {
  const raw = person?.teleworkDays;
  if (raw != null && raw !== "") {
    const days = Number(raw);
    if (days === 0 || days === 1 || days === 2 || days === 3) return days;
  }
  return ttQuotaForDept(person?.dept);
}

function monthRotationOffset(year, monthIndex) {
  return ((Number(year) * 12) + Number(monthIndex)) % 5;
}

function ttWeekdaysForPerson(personIndex, monthOffset, quota) {
  const count = Math.max(0, Math.min(5, Number(quota) || 0));
  const start = ((Number(personIndex) || 0) + (Number(monthOffset) || 0)) % 5;
  const days = [];
  for (let i = 0; i < count; i += 1) days.push(((start + i) % 5) + 1);
  return days;
}

function planningMondayKey(iso) {
  const date = parseLocalDate(iso);
  const weekday = date.getDay() || 7;
  date.setDate(date.getDate() - (weekday - 1));
  return toDateKey(date);
}

function ttCountKind(assign, personId, dates, kind) {
  return dates.filter((date) => assign[`${personId}|${date}`] === kind).length;
}

function ttOnsiteInDept(assign, people, date, dept, skip) {
  return people.filter((person) => {
    if (person.dept !== dept) return false;
    if (skip.has(`${person.id}|${date}`)) return false;
    return assign[`${person.id}|${date}`] === "PR";
  }).length;
}

function ensureTtOfficeOccupied(assign, people, dates, skip, countDates) {
  const tallyDates = Array.isArray(countDates) && countDates.length ? countDates : dates;
  const available = (date, dept) => people.filter((person) => {
    if (dept && person.dept !== dept) return false;
    return !skip.has(`${person.id}|${date}`);
  });
  const withKind = (date, dept, kind) => available(date, dept).filter((person) => assign[`${person.id}|${date}`] === kind);
  const forceOffice = (date, candidates) => {
    const pick = [...candidates].sort((a, b) => {
      const diff = ttCountKind(assign, b.id, tallyDates, "TT") - ttCountKind(assign, a.id, tallyDates, "TT");
      return diff !== 0 ? diff : String(a.id).localeCompare(String(b.id));
    })[0];
    if (pick) assign[`${pick.id}|${date}`] = "PR";
  };
  dates.forEach((date) => {
    ["rnd", "cs", "ces"].forEach((dept) => {
      if (available(date, dept).length < 2) return;
      if (!withKind(date, dept, "PR").length) forceOffice(date, withKind(date, dept, "TT"));
    });
    if (available(date).length && !withKind(date, null, "PR").length) {
      forceOffice(date, withKind(date, null, "TT"));
    }
  });
}

function preferTtQuotaInsideMonth(assign, people, dates, skip, preferStart, preferEnd) {
  if (!preferStart || !preferEnd) return;
  const inside = (date) => date >= preferStart && date <= preferEnd;
  const canMoveToOfficeDay = (date, person) => {
    const present = people.filter((row) => (
      row.dept === person.dept && !skip.has(`${row.id}|${date}`) && assign[`${row.id}|${date}`]
    ));
    if (present.length < 2) return true;
    return present.some((row) => row.id !== person.id && assign[`${row.id}|${date}`] === "PR");
  };
  const groups = new Map();
  dates.forEach((date) => {
    const key = planningMondayKey(date);
    if (!key) return;
    if (!groups.has(key)) groups.set(key, []);
    const bucket = groups.get(key);
    if (!bucket.includes(date)) bucket.push(date);
  });
  groups.forEach((weekDates) => {
    people.forEach((person) => {
      const outsideTt = weekDates.filter((date) => (
        !inside(date) && assign[`${person.id}|${date}`] === "TT" && !skip.has(`${person.id}|${date}`)
      ));
      outsideTt.forEach((from) => {
        const to = weekDates.find((date) => (
          inside(date)
          && assign[`${person.id}|${date}`] === "PR"
          && !skip.has(`${person.id}|${date}`)
          && canMoveToOfficeDay(date, person)
        ));
        if (!to) return;
        assign[`${person.id}|${from}`] = "PR";
        assign[`${person.id}|${to}`] = "TT";
      });
    });
  });
}

function rebalanceWeeklyTtQuota(assign, people, dates, skip) {
  const editable = new Set(dates);
  const groups = new Map();
  const addDate = (date) => {
    const key = planningMondayKey(date);
    if (!key) return;
    if (!groups.has(key)) groups.set(key, []);
    const bucket = groups.get(key);
    if (!bucket.includes(date)) bucket.push(date);
  };
  dates.forEach(addDate);
  Object.keys(assign).forEach((key) => {
    const index = key.lastIndexOf("|");
    if (index >= 0) addDate(key.slice(index + 1));
  });
  groups.forEach((weekDates) => {
    people.forEach((person) => {
      const quota = personTtQuota(person);
      const available = weekDates.filter((date) => {
        const kind = assign[`${person.id}|${date}`];
        return !skip.has(`${person.id}|${date}`) && (kind === "TT" || kind === "PR");
      });
      const target = Math.min(quota, available.length);
      const editableDays = available.filter((date) => editable.has(date));
      const ttDays = () => editableDays.filter((date) => assign[`${person.id}|${date}`] === "TT");
      const prDays = () => editableDays.filter((date) => assign[`${person.id}|${date}`] === "PR");
      let tt = available.filter((date) => assign[`${person.id}|${date}`] === "TT").length;
      const addCandidates = [...prDays()].sort((a, b) => (
        ttOnsiteInDept(assign, people, b, person.dept, skip) - ttOnsiteInDept(assign, people, a, person.dept, skip)
      ) || String(a).localeCompare(String(b)));
      addCandidates.forEach((date) => {
        if (tt >= target) return;
        const deptPresent = people.filter((row) => (
          row.dept === person.dept && !skip.has(`${row.id}|${date}`) && assign[`${row.id}|${date}`]
        )).length;
        if (deptPresent >= 2 && ttOnsiteInDept(assign, people, date, person.dept, skip) <= 1) return;
        assign[`${person.id}|${date}`] = "TT";
        tt += 1;
      });
      ttDays().forEach((date) => {
        if (tt <= target) return;
        assign[`${person.id}|${date}`] = "PR";
        tt -= 1;
      });
    });
  });
}

function assignTtRotation(people, workDates, options = {}) {
  const skip = options.skip instanceof Set ? options.skip : new Set();
  const locked = options.locked && typeof options.locked === "object" ? options.locked : {};
  const offset = monthRotationOffset(options.year, options.monthIndex);
  const buckets = { rnd: [], cs: [], ces: [] };
  [...people].sort((a, b) => String(a.id).localeCompare(String(b.id))).forEach((person) => {
    const dept = buckets[person.dept] ? person.dept : "cs";
    buckets[dept].push({ ...person, dept });
  });
  const sorted = ["rnd", "cs", "ces"].flatMap((dept) => buckets[dept]);
  const assign = {};
  Object.entries(locked).forEach(([key, kind]) => {
    if (kind === "TT" || kind === "PR") assign[key] = kind;
  });
  const countDates = [...new Set([
    ...workDates,
    ...Object.keys(locked).map((key) => key.slice(key.lastIndexOf("|") + 1)).filter(Boolean)
  ])];
  Object.values(buckets).forEach((members) => {
    members.forEach((person, index) => {
      const ttDays = new Set(ttWeekdaysForPerson(index, offset, personTtQuota(person)));
      workDates.forEach((date) => {
        const key = `${person.id}|${date}`;
        if (skip.has(key) || Object.prototype.hasOwnProperty.call(locked, key)) return;
        const weekday = parseLocalDate(date).getDay();
        assign[key] = ttDays.has(weekday) ? "TT" : "PR";
      });
    });
  });
  ensureTtOfficeOccupied(assign, sorted, workDates, skip, countDates);
  rebalanceWeeklyTtQuota(assign, sorted, workDates, skip);
  ensureTtOfficeOccupied(assign, sorted, workDates, skip, countDates);
  rebalanceWeeklyTtQuota(assign, sorted, workDates, skip);
  preferTtQuotaInsideMonth(assign, sorted, workDates, skip, options.preferStart, options.preferEnd);
  return assign;
}

function planningTtWorkDates(cursor = getPlanningCursor()) {
  return planningDaysOfMonth(cursor).filter((day) => !isWeekendDate(parseLocalDate(day)));
}

function overlappingWeekWorkdays(dates) {
  const mondays = new Set((dates || []).map(planningMondayKey).filter(Boolean));
  const out = [];
  mondays.forEach((monday) => {
    const start = parseLocalDate(monday);
    for (let i = 0; i < 5; i += 1) {
      const cursor = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      out.push(toDateKey(cursor));
    }
  });
  return out;
}

function collectLockedTtAssign(profiles, generateDates) {
  const generateSet = new Set(generateDates);
  const weekSet = new Set(overlappingWeekWorkdays(generateDates));
  const ids = new Set(profiles.map((profile) => profile.id));
  const locked = {};
  getPlanningEntries().forEach((row) => {
    const uid = row.user_id || row.userId;
    const day = String(row.work_date || "").slice(0, 10);
    if (!ids.has(uid) || generateSet.has(day) || !weekSet.has(day)) return;
    if (row.kind !== "TT" && row.kind !== "PR") return;
    locked[`${uid}|${day}`] = row.kind;
  });
  return locked;
}

function planningTtBlockingKind(kindOrType) {
  const raw = String(kindOrType || "");
  const code = PLANNING_ABSENCE_CODES.has(raw) || raw === "DE" ? raw : planningLeaveCode(raw);
  if (!code || code === "RE" || code === "DP") return "";
  return PLANNING_ABSENCE_CODES.has(code) || code === "DE" ? code : "";
}

function planningHoursForLeaveDay(profile, item) {
  const dept = planningDeptOf(profile);
  const full = Number(SHIFT_PRESETS[dept]?.plannedHours || 8);
  const unit = String(item?.unit || "").toLowerCase();
  const half = String(item?.halfDay || item?.half_day || "").trim();
  if (unit === "half" || half) return Math.max(1, full / 2);
  if (leaveUnitIsHours(item) && Number(item?.hours) > 0) return Number(item.hours);
  return full;
}

function clonePlanningAbsenceEntry(row) {
  return {
    user_id: row.user_id || row.userId,
    work_date: String(row.work_date).slice(0, 10),
    slot: Number(row.slot || 1),
    kind: row.kind,
    hours: Number(row.hours || 0),
    department: row.department || "",
    structure: row.structure || "",
    location: row.location || "",
    note: row.note || "",
    source: row.source || "manual",
    matricule: row.matricule || ""
  };
}

function planningTtSkipSet(profiles, dates) {
  const skip = new Set();
  const ids = new Set(profiles.map((profile) => profile.id));
  const dateSet = new Set(dates);
  profiles.forEach((profile) => {
    dates.forEach((day) => {
      if (isHolidayKey(day, profile)) skip.add(`${profile.id}|${day}`);
    });
  });
  getPlanningLeaves().forEach((item) => {
    const uid = item.userId || item.user_id;
    if (!ids.has(uid) || !planningTtBlockingKind(item.type)) return;
    dates.forEach((day) => {
      if (leaveCoversPlanningDay(item, day)) skip.add(`${uid}|${day}`);
    });
  });
  getPlanningEntries().forEach((row) => {
    const uid = row.user_id || row.userId;
    const day = String(row.work_date || "").slice(0, 10);
    if (!ids.has(uid) || !dateSet.has(day)) return;
    if (planningTtBlockingKind(row.kind)) skip.add(`${uid}|${day}`);
  });
  return skip;
}

function keptPlanningAbsenceEntries(profiles, start, end) {
  const ids = new Set(profiles.map((profile) => profile.id));
  const profileBy = Object.fromEntries(profiles.map((profile) => [profile.id, profile]));
  const occupied = new Set();
  const kept = [];
  getPlanningEntries().forEach((row) => {
    const uid = row.user_id || row.userId;
    const day = String(row.work_date || "").slice(0, 10);
    if (!ids.has(uid) || day < start || day > end) return;
    if (!planningTtBlockingKind(row.kind)) return;
    occupied.add(`${uid}|${day}`);
    kept.push(clonePlanningAbsenceEntry(row));
  });
  getPlanningLeaves().forEach((item) => {
    const uid = item.userId || item.user_id;
    const profile = profileBy[uid];
    const kind = planningTtBlockingKind(item.type);
    if (!profile || !kind) return;
    const hours = planningHoursForLeaveDay(profile, item);
    const cursor = parseLocalDate(start);
    const last = parseLocalDate(end);
    while (cursor <= last) {
      const day = toDateKey(cursor);
      const key = `${uid}|${day}`;
      cursor.setDate(cursor.getDate() + 1);
      if (!isWorkingDayKey(day, profile) || occupied.has(key) || !leaveCoversPlanningDay(item, day)) continue;
      occupied.add(key);
      kept.push({
        user_id: uid,
        work_date: day,
        slot: 1,
        kind,
        hours,
        department: profile.department || "",
        structure: "",
        location: kind === "DE" ? "Déplacement" : "",
        note: item.type || kind,
        source: "leave",
        matricule: profile.matricule || ""
      });
    }
  });
  return kept;
}

async function preparePlanningGenerationData(dates) {
  if (!usesDatabase()) return;
  await loadOrgDirectory();
  const profiles = getPlanningProfiles("all");
  const ids = profiles.map((profile) => profile.id);
  const weekDays = overlappingWeekWorkdays(dates);
  const range = planningMonthRange();
  const start = weekDays[0] && weekDays[0] < range.start ? weekDays[0] : range.start;
  const end = weekDays.length && weekDays[weekDays.length - 1] > range.end
    ? weekDays[weekDays.length - 1]
    : range.end;
  await Promise.all([
    loadTeamLeaveRequests({ start, end }, ids),
    loadPlanningEntries({ userIds: ids, range: { start, end } })
  ]);
}

async function applyTtRotationMonth() {
  if (!canGeneratePlanning()) throw new Error("Seul le RH, le traffic manager ou le resource manager peut générer le planning.");
  const cursor = getPlanningCursor();
  const range = planningMonthRange(cursor);
  const monthDates = planningTtWorkDates(cursor);
  if (!monthDates.length) throw new Error("Aucun jour ouvré sur ce mois.");
  const dates = overlappingWeekWorkdays(monthDates);
  const replaceFrom = dates[0];
  const replaceTo = dates[dates.length - 1];
  await preparePlanningGenerationData(dates);
  const profiles = getPlanningProfiles("all");
  if (!profiles.length) throw new Error("Aucun collaborateur sur le planning.");
  const people = profiles.map((profile) => ({
    id: profile.id,
    dept: planningDeptOf(profile),
    teleworkDays: normalizeTeleworkDays(profile.telework_days)
  }));
  const skip = planningTtSkipSet(profiles, dates);
  const locked = collectLockedTtAssign(profiles, dates);
  const assign = assignTtRotation(people, dates, {
    year: cursor.getFullYear(),
    monthIndex: cursor.getMonth(),
    skip,
    locked,
    preferStart: range.start,
    preferEnd: range.end
  });
  const generated = [];
  profiles.forEach((profile) => {
    const dept = planningDeptOf(profile);
    const hours = Number(SHIFT_PRESETS[dept]?.plannedHours || 8);
    dates.forEach((day) => {
      const kind = assign[`${profile.id}|${day}`];
      if (!kind) return;
      generated.push({
        user_id: profile.id,
        work_date: day,
        slot: 1,
        kind,
        hours,
        department: profile.department || "",
        structure: "",
        location: kind === "TT" ? "Télétravail" : "",
        note: "Rotation TT auto",
        source: "tt-rotation",
        matricule: profile.matricule || ""
      });
    });
  });
  const entries = [...keptPlanningAbsenceEntries(profiles, replaceFrom, replaceTo), ...generated];
  await savePlanningEntries(entries, {
    replaceFrom,
    replaceTo,
    userIds: profiles.map((profile) => profile.id),
    reload: false
  });
  const ttCount = generated.filter((row) => row.kind === "TT").length;
  const prCount = generated.filter((row) => row.kind === "PR").length;
  const keptCount = entries.length - generated.length;
  const keptNote = keptCount ? ` · ${keptCount} jour${keptCount > 1 ? "s" : ""} d'absence conservé${keptCount > 1 ? "s" : ""}` : "";
  planningState.dept = trafficVacationDept() || "all";
  planningState.importNotice = `Rotation TT ${range.start.slice(0, 7)} : ${profiles.length} agent${profiles.length > 1 ? "s" : ""} · ${ttCount} jour${ttCount > 1 ? "s" : ""} TT · ${prCount} sur site · quota vérifié chaque semaine (sinon R&D 3 j, CS/CES 2 j) · semaine à cheval comptée en entier · bureau non vide${keptNote}.`;
}

async function applyMassPlanning(formOrData) {
  if (!canAssignPlanningMass()) throw new Error("L'affectation en masse est réservée au RH, au traffic manager, au resource manager et à l'administrateur.");
  const data = formOrData instanceof FormData ? formOrData : new FormData(formOrData);
  const start = String(data.get("start") || "");
  const end = String(data.get("end") || "");
  const kind = String(data.get("kind") || "PR");
  const daysMode = String(data.get("days") || "week");
  const hybridMap = daysMode === "hybrid" ? readPlanningHybridMap(data) : {};
  const profiles = resolvePlanningAssignProfiles(data);
  if (!profiles.length) throw new Error("Aucun agent dans ce périmètre.");
  if (!start || !end) throw new Error("Indiquez une période.");
  if (parseLocalDate(end) < parseLocalDate(start)) throw new Error("La date de fin doit être après la date de début.");
  const span = Math.round((parseLocalDate(end) - parseLocalDate(start)) / 86400000) + 1;
  if (span > 62) throw new Error("Période trop longue (max 62 jours).");
  const userIds = profiles.map((profile) => profile.id);
  const endTime = planningAssignEndHhmm(data);
  const shiftCode = String(data.get("shift_code") || "");
  const needsDepart = planningAssignNeedsDepart(data);
  if (needsDepart) {
    const sampleShift = planningAssignShiftForProfile(profiles[0], shiftCode);
    if (!(planningHoursUntilEnd(endTime, sampleShift) > 0)) {
      throw new Error("L'heure de départ doit être après le début de vacation.");
    }
  }
  if (daysMode === "hybrid") {
    const slots = planningAssignHybridSlots(start, end, hybridMap);
    if (!slots.length) throw new Error("Cochez au moins un jour de la semaine.");
    const entries = slots.flatMap((slot) => buildMassPlanningEntries(profiles, {
      dates: [slot.date],
      kind: slot.kind,
      endTime,
      shiftCode
    }));
    await savePlanningEntries(entries, {
      replaceDates: slots.map((slot) => slot.date),
      userIds,
      reload: false
    });
    const total = entries.length;
    const shifted = await applyMassShiftCode(profiles, String(data.get("shift_code") || ""));
    planningState.dept = trafficVacationDept() || "all";
    const agents = `${profiles.length} agent${profiles.length > 1 ? "s" : ""}`;
    planningState.importNotice = `${total} créneau${total > 1 ? "x" : ""} affecté${total > 1 ? "s" : ""} · ${agents} · ${slots.length} jour${slots.length > 1 ? "s" : ""} · ${planningHybridLegend(hybridMap)}${shifted ? ` · vacation mise à jour (${shifted})` : ""}.`;
    return;
  }
  const dates = kind === "clear" ? [] : planningAssignWorkDates(start, end, daysMode);
  if (kind !== "clear" && !dates.length) throw new Error("Aucun jour dans cette période.");
  const entries = kind === "clear"
    ? []
    : buildMassPlanningEntries(profiles, {
      dates,
      kind,
      endTime,
      shiftCode
    });
  await savePlanningEntries(entries, { replaceFrom: start, replaceTo: end, userIds, reload: false });
  const shifted = await applyMassShiftCode(profiles, String(data.get("shift_code") || ""));
  planningState.dept = trafficVacationDept() || "all";
  const agents = `${profiles.length} agent${profiles.length > 1 ? "s" : ""}`;
  if (kind === "clear") {
    planningState.importNotice = `Planning effacé pour ${agents} du ${start} au ${end}.`;
    return;
  }
  planningState.importNotice = `${entries.length} créneau${entries.length > 1 ? "x" : ""} affecté${entries.length > 1 ? "s" : ""} · ${agents} · ${dates.length} jour${dates.length > 1 ? "s" : ""} · ${kind}${shifted ? ` · vacation mise à jour (${shifted})` : ""}.`;
}

function planningAssignPreviewText(formOrData) {
  if (!formOrData) return "";
  const data = formOrData instanceof FormData ? formOrData : new FormData(formOrData);
  const profiles = resolvePlanningAssignProfiles(data);
  const start = String(data.get("start") || "");
  const end = String(data.get("end") || "");
  const kind = String(data.get("kind") || "PR");
  const daysMode = String(data.get("days") || "week");
  if (kind === "clear" && daysMode !== "hybrid") {
    return `${profiles.length} agent${profiles.length > 1 ? "s" : ""} · le planning sera effacé sur la période.`;
  }
  const endTime = planningAssignEndHhmm(data);
  const shiftCode = String(data.get("shift_code") || "");
  const sampleShift = shiftCode
    ? resolveShiftPreset(shiftCode)
    : (profiles[0] ? getProfileShift(profiles[0]) : resolveShiftPreset("cs"));
  const needsDepart = planningAssignNeedsDepart(data);
  const dayHours = Number(sampleShift.plannedHours || 8);
  const hoursNote = needsDepart ? `départ ${hhmmToLabel(endTime)} · ${dayHours} h/j` : `${dayHours} h/j`;
  if (daysMode === "hybrid") {
    const slots = planningAssignHybridSlots(start, end, readPlanningHybridMap(data));
    const legend = planningHybridLegend(readPlanningHybridMap(data));
    if (!slots.length) return `${profiles.length} agent${profiles.length > 1 ? "s" : ""} · cochez au moins un jour. Les jours non cochés restent inchangés.`;
    return `${profiles.length} agent${profiles.length > 1 ? "s" : ""} · ${slots.length} jour${slots.length > 1 ? "s" : ""} · ${profiles.length * slots.length} créneaux · ${legend} · ${hoursNote}. Les jours non cochés restent inchangés.`;
  }
  const dates = planningAssignWorkDates(start, end, daysMode);
  return `${profiles.length} agent${profiles.length > 1 ? "s" : ""} · ${dates.length} jour${dates.length > 1 ? "s" : ""} · ${profiles.length * dates.length} créneaux · ${hoursNote}.`;
}

function renderPlanningHybridDays(assign) {
  const map = Object.keys(assign.hybrid || {}).length
    ? normalizePlanningHybridMap(assign.hybrid)
    : defaultPlanningHybridMap();
  return `
        <div class="planning-hybrid-days" role="group" aria-label="Type par jour de la semaine">
          ${PLANNING_HYBRID_DAYS.map((day) => {
            const on = Object.prototype.hasOwnProperty.call(map, day.id);
            const kind = map[day.id] || "PR";
            return `
            <label class="planning-hybrid-day${on ? "" : " is-off"}">
              <input type="checkbox" name="hybrid_on_${day.id}" value="1" data-hybrid-day="${day.id}"${on ? " checked" : ""}>
              <span>${escapeHtml(day.label)}</span>
              <select name="hybrid_kind_${day.id}" data-hybrid-kind="${day.id}"${on ? "" : " disabled"}>
                ${PLANNING_MANUAL_CODES.map((item) => `<option value="${item.code}"${item.code === kind ? " selected" : ""}>${item.code}</option>`).join("")}
              </select>
            </label>`;
          }).join("")}
        </div>`;
}

function renderPlanningAssignPanel() {
  if (!canAssignPlanningMass()) return "";
  const month = planningMonthRange();
  const assign = planningState._assignDraft || {};
  const scope = assign.scope === "shift" || !assign.scope ? "department" : assign.scope;
  const lists = planningAssignScopeLists();
  const cibles = planningAssignCibleOptions();
  const fallbackValue = (scope === "shift" || scope === "department")
    ? (trafficVacationDept() || cibles[0]?.id || "cs")
    : scope === "collaborator"
      ? (lists.people[0]?.id || "")
      : (lists.managers[0]?.id || "");
  const selectedValues = planningAssignSelectedValues(assign);
  const chosen = selectedValues.length ? selectedValues : (fallbackValue ? [fallbackValue] : []);
  const selectedSet = new Set(chosen);
  const valueChoices = (scope === "shift" || scope === "department")
    ? cibles.map((item) => ({ id: item.id, label: item.label }))
    : scope === "collaborator"
      ? lists.people.map((item) => ({ id: item.id, label: item.full_name || "Collaborateur" }))
      : lists.managers.map((item) => ({ id: item.id, label: item.full_name || "Manager" }));
  const selectedLabels = valueChoices.filter((item) => selectedSet.has(item.id)).map((item) => item.label);
  const valueSummary = !selectedLabels.length
    ? "Choisir"
    : selectedLabels.length === valueChoices.length
      ? (scope === "collaborator" ? "Tous les collaborateurs" : scope === "manager" ? "Toutes les équipes" : "Toutes les cibles")
      : selectedLabels.length === 1
        ? selectedLabels[0]
        : `${selectedLabels.length} sélection${selectedLabels.length > 1 ? "s" : ""}`;
  const valueMenuOpen = Boolean(planningState.assignValueMenuOpen);
  const showRndBu = planningAssignShowsRndBu(scope, chosen);
  const rndBus = showRndBu ? planningRndBuOptions() : [];
  const rndHasEmptyBu = showRndBu && getPlanningProfiles("rnd").some((profile) => !planningProfileBu(profile));
  const selectedBu = rndBus.some((name) => planningBuKey(name) === planningBuKey(assign.bu))
    ? rndBus.find((name) => planningBuKey(name) === planningBuKey(assign.bu))
    : (assign.bu === "__none__" && rndHasEmptyBu ? "__none__" : "all");
  const buOptions = showRndBu
    ? [`<option value="all"${selectedBu === "all" ? " selected" : ""}>Toutes les BU</option>`]
      .concat(rndBus.map((name) => `<option value="${escapeHtml(name)}"${selectedBu === name ? " selected" : ""}>${escapeHtml(name)}</option>`))
      .concat(rndHasEmptyBu ? [`<option value="__none__"${selectedBu === "__none__" ? " selected" : ""}>Sans BU</option>`] : [])
      .join("")
    : "";
  return `
    <details class="planning-assign"${planningState.assignOpen ? " open" : ""}>
      <summary>Affecter un planning (masse / équipe)</summary>
      <form id="planning-assign-form" class="feature-form planning-assign-form">
        <div class="form-row">
          <label>
            Périmètre
            <select name="scope" id="planning-assign-scope">
              <option value="department"${scope === "department" ? " selected" : ""}>Équipe (département)</option>
              <option value="manager"${scope === "manager" ? " selected" : ""}>Équipe d'un manager</option>
              <option value="collaborator"${scope === "collaborator" ? " selected" : ""}>Collaborateur</option>
            </select>
          </label>
          <label class="planning-dept-filter">
            ${scope === "collaborator" ? "Collaborateur" : "Cible"}
            <div class="hr-dropdown planning-dept-dropdown${valueMenuOpen ? " is-open" : ""}" data-planning-assign-dropdown>
              <button type="button" class="hr-dropdown__toggle" data-planning-assign-toggle aria-expanded="${valueMenuOpen ? "true" : "false"}" aria-haspopup="listbox">
                <span>${escapeHtml(valueSummary)}</span>
              </button>
              <div class="hr-dropdown__menu" role="listbox" aria-multiselectable="true">
                ${valueChoices.length ? `${renderMultiSelectAll(selectedLabels.length, valueChoices.length)}${valueChoices.map((item) => `
                  <label>
                    <input type="checkbox" name="scope_value" value="${escapeHtml(item.id)}"${selectedSet.has(item.id) ? " checked" : ""}>
                    <span>${escapeHtml(item.label)}</span>
                  </label>`).join("")}` : `<p class="hierarchy-meta">Aucune valeur</p>`}
              </div>
            </div>
          </label>
        </div>
        ${showRndBu ? `
        <div class="form-row">
          <label>
            BU
            <select name="bu" id="planning-assign-bu">${buOptions}</select>
          </label>
        </div>` : ""}
        <div class="form-row">
          <label>
            Du
            <input type="date" name="start" value="${escapeHtml(assign.start || month.start)}" required>
          </label>
          <label>
            Au
            <input type="date" name="end" value="${escapeHtml(assign.end || month.end)}" required>
          </label>
        </div>
        <div class="form-row">
          <label>
            Jours
            <select name="days" id="planning-assign-days">
              <option value="week"${(assign.days || "week") === "week" ? " selected" : ""}>Lundi → vendredi</option>
              <option value="all"${assign.days === "all" ? " selected" : ""}>Tous les jours</option>
              <option value="hybrid"${assign.days === "hybrid" ? " selected" : ""}>Hybride · jour par jour</option>
            </select>
          </label>
          ${assign.days === "hybrid" ? `
          <p class="hierarchy-meta">Cochez les jours à affecter. Le type choisi pour le lundi s'applique à tous les lundis de la période, et ainsi de suite. Les jours non cochés restent inchangés.</p>` : `
          <label>
            Type
            <select name="kind">
              ${PLANNING_MANUAL_CODES.map((item) => `<option value="${item.code}"${(assign.kind || "PR") === item.code ? " selected" : ""}>${item.code} · ${escapeHtml(item.label)}</option>`).join("")}
              <option value="clear"${assign.kind === "clear" ? " selected" : ""}>Effacer le planning</option>
            </select>
          </label>`}
        </div>
        ${assign.days === "hybrid" ? renderPlanningHybridDays(assign) : ""}
        ${planningAssignNeedsDepart(assign) ? `
        <div class="form-row">
          <label>
            Heure de départ
            <input type="time" name="depart_time" step="900" value="${escapeHtml(assign.endTime || "16:00")}">
          </label>
        </div>` : ""}
        <label>
          Vacation à appliquer (optionnel)
          <select name="shift_code">
            <option value="">Inchangée</option>
            <option value="cs"${assign.shiftCode === "cs" ? " selected" : ""}>CS · 08h–17h</option>
            <option value="ces"${assign.shiftCode === "ces" ? " selected" : ""}>CES · 08h–17h</option>
            <option value="adm"${assign.shiftCode === "adm" ? " selected" : ""}>Administration / RH · 8h</option>
            <option value="rnd"${assign.shiftCode === "rnd" ? " selected" : ""}>R&amp;D · arrivée 08h–09h</option>
          </select>
        </label>
        <p class="hierarchy-meta" id="planning-assign-preview"></p>
        <button type="submit" class="primary">Appliquer à l'équipe</button>
      </form>
    </details>`;
}

function filterPlanningModel(model) {
  const query = tableSearchQuery("planning").trim();
  if (!query || !model) return model;
  const profiles = (model.profiles || []).filter((profile) => rowMatchesSearch(query, profileSearchText(profile)));
  const ids = new Set(profiles.map((profile) => profile.id));
  const gapAgents = {};
  Object.entries(model.gapAgents || {}).forEach(([name, set]) => {
    gapAgents[name] = new Set([...(set || [])].filter((id) => ids.has(id)));
  });
  const rows = (model.rows || []).filter((row) => ids.has(row.profile?.id));
  return {
    ...model,
    profiles,
    rows,
    gridPage: model.gridPage ? { ...model.gridPage, items: rows } : model.gridPage,
    logs: (model.logs || []).filter((item) => rowMatchesSearch(query, [item.name, item.kind, item.detail, item.source, item.dayKey].join(" "))),
    gapAgents: model.gapAgents ? gapAgents : model.gapAgents
  };
}

function planningMondayOf(date) {
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const weekday = day.getDay() || 7;
  day.setDate(day.getDate() - weekday + 1);
  return day;
}

function planningIsoWeek(date) {
  const utc = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const weekday = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - weekday);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  return Math.ceil((((utc - yearStart) / 86400000) + 1) / 7);
}

const RND_BU_PRESETS = [
  { id: "tt", tone: "tt", title: "Télétravail", detail: "Retail + Entreprise", badge: "", badgeTone: "" },
  { id: "retail", tone: "site", title: "Retail sur site", detail: "Entreprise en télétravail", badge: "", badgeTone: "" },
  { id: "entreprise", tone: "site", title: "Entreprise sur site", detail: "Retail en télétravail", badge: "", badgeTone: "" },
  { id: "common", tone: "common", title: "Jour commun", detail: "Retail + Entreprise sur site", badge: "", badgeTone: "" },
  { id: "hr", tone: "site", title: "Entreprise HR sur site", detail: "Autres équipes en télétravail", badge: "Entreprise HR", badgeTone: "hr" }
];

function normalizeRndBuOverrides(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out = {};
  Object.keys(value).sort().forEach((key) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return;
    const item = value[key];
    if (!item || typeof item !== "object") return;
    const tone = ["tt", "site", "common"].includes(item.tone) ? item.tone : "site";
    const title = String(item.title || "").trim().slice(0, 80);
    if (!title) return;
    const badge = String(item.badge || "").trim().slice(0, 40);
    out[key] = {
      tone,
      title,
      detail: String(item.detail || "").trim().slice(0, 120),
      badge,
      badgeTone: badge && item.badgeTone === "hr" ? "hr" : ""
    };
  });
  const keys = Object.keys(out);
  if (keys.length <= 500) return out;
  const trimmed = {};
  keys.slice(-500).forEach((key) => { trimmed[key] = out[key]; });
  return trimmed;
}

function getRndBuOverrides() {
  if (!rndBuOverrides) {
    rndBuOverrides = normalizeRndBuOverrides(usesDatabase() ? {} : loadStore("rndBuCalendar", {}));
  }
  return rndBuOverrides;
}

async function loadRndBuCalendar() {
  if (!usesDatabase() || !session?.user) {
    rndBuOverrides = normalizeRndBuOverrides(loadStore("rndBuCalendar", {}));
    return rndBuOverrides;
  }
  const { data, error } = await supabaseClient
    .from("app_settings")
    .select("value")
    .eq("key", "rnd_bu_calendar")
    .maybeSingle();
  if (error) {
    rndBuOverrides = rndBuOverrides || {};
    return rndBuOverrides;
  }
  rndBuOverrides = normalizeRndBuOverrides(data?.value);
  return rndBuOverrides;
}

async function saveRndBuDay(dateKey, value) {
  if (!canGeneratePlanning()) {
    throw new Error("Seul le RH, le traffic manager ou le resource manager peut modifier ce calendrier.");
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateKey || ""))) throw new Error("Journée invalide.");
  const next = { ...getRndBuOverrides() };
  if (!value) delete next[dateKey];
  else next[dateKey] = normalizeRndBuOverrides({ [dateKey]: value })[dateKey];
  if (value && !next[dateKey]) throw new Error("Journée invalide.");
  const stored = normalizeRndBuOverrides(next);
  if (!usesDatabase()) {
    rndBuOverrides = stored;
    saveStore("rndBuCalendar", stored);
    recordLocalAudit("settings.change", "Calendrier R&D mis à jour", "Calendrier R&D", {
      key: "rnd_bu_calendar",
      kind: "Calendrier R&D",
      tab: "Planning"
    });
    return;
  }
  const { error } = await supabaseClient
    .from("app_settings")
    .upsert({ key: "rnd_bu_calendar", value: stored }, { onConflict: "key" });
  if (error) throw error;
  rndBuOverrides = stored;
}

function rndOnsiteDay(weekNumber, weekdayIndex) {
  const odd = weekNumber % 2 === 1;
  const oddWeek = [
    { tone: "tt", title: "Télétravail", detail: "Retail + Entreprise" },
    { tone: "site", title: "Retail sur site", detail: "Entreprise en télétravail" },
    { tone: "site", title: "Entreprise sur site", detail: "Retail en télétravail" },
    { tone: "tt", title: "Télétravail", detail: "Retail + Entreprise" },
    { tone: "common", title: "Jour commun", detail: "Retail + Entreprise sur site" }
  ];
  const evenWeek = [
    { tone: "site", title: "Entreprise sur site", detail: "Retail en télétravail", badge: "HR inclus" },
    { tone: "site", title: "Entreprise HR sur site", detail: "Autres équipes en télétravail", badge: "Entreprise HR", badgeTone: "hr" },
    { tone: "common", title: "Jour commun", detail: "Retail + Entreprise sur site", badge: "HR inclus" },
    { tone: "tt", title: "Télétravail", detail: "Retail + Entreprise" },
    { tone: "site", title: "Retail sur site", detail: "Entreprise en télétravail" }
  ];
  return (odd ? oddWeek : evenWeek)[weekdayIndex];
}

const RND_HOLIDAY_NAMES = {
  "2026-01-01": "Nouvel an",
  "2027-01-01": "Nouvel an",
  "2026-01-11": "Manifeste de l'indépendance",
  "2026-05-01": "Fête du Travail",
  "2026-07-30": "Fête du Trône",
  "2026-08-14": "Allégeance de Oued Eddahab",
  "2026-08-20": "Révolution du Roi et du Peuple",
  "2026-08-21": "Fête de la Jeunesse",
  "2026-11-06": "Marche verte",
  "2026-11-18": "Fête de l'Indépendance"
};

function rndHolidayDay(dateKey) {
  const key = String(dateKey || "").slice(0, 10);
  if (!holidaysForCalendar("ma").includes(key)) return null;
  return {
    tone: "holiday",
    title: "Jour férié",
    detail: RND_HOLIDAY_NAMES[key] || "Calendrier marocain",
    badge: "",
    badgeTone: ""
  };
}

function rndBuDayModel(date) {
  const dateKey = toDateKey(date);
  return rndHolidayDay(dateKey) || rndOnsiteDay(planningIsoWeek(planningMondayOf(date)), date.getDay() - 1);
}

function renderRndOnsiteCalendar(model) {
  if (!model || !planningIncludesRnd(model.dept)) return "";
  const cursor = model.cursor instanceof Date ? model.cursor : getPlanningCursor();
  const monthStart = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
  const monthEnd = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0);
  const stamp = (date) => `${String(date.getDate()).padStart(2, "0")}/${String(date.getMonth() + 1).padStart(2, "0")}`;
  const monthLabel = monthStart.toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
  const title = monthLabel.charAt(0).toUpperCase() + monthLabel.slice(1);
  const canEdit = canGeneratePlanning();
  const overrides = getRndBuOverrides();
  const weeks = [];
  for (let monday = planningMondayOf(monthStart); monday <= monthEnd; monday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 7)) {
    const days = [];
    for (let index = 0; index < 5; index += 1) {
      const date = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + index);
      const dateKey = toDateKey(date);
      const base = rndHolidayDay(dateKey) || rndOnsiteDay(planningIsoWeek(monday), index);
      const custom = overrides[dateKey];
      days.push({ date, dateKey, edited: Boolean(custom), ...(custom || base) });
    }
    const friday = days[4].date;
    weeks.push({
      number: planningIsoWeek(monday),
      range: `${stamp(monday)} → ${stamp(friday)}`,
      days
    });
  }
  const head = ["Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi"]
    .map((label) => `<th>${label}</th>`)
    .join("");
  const body = weeks.map((week) => `
    <tr>
      <th class="rnd-bu-week">
        <strong>S${week.number}</strong>
        <span>${escapeHtml(week.range)}</span>
      </th>
      ${week.days.map((day) => `
        <td class="rnd-bu-day rnd-bu-day--${day.tone}${day.edited ? " is-edited" : ""}">
          ${canEdit
            ? `<button type="button" class="rnd-bu-hit" data-rnd-bu-day="${escapeHtml(day.dateKey)}" aria-label="${escapeHtml(`Modifier ${stamp(day.date)} · ${day.title}`)}">`
            : `<div class="rnd-bu-hit">`}
            <div class="rnd-bu-top">
              <span class="rnd-bu-date">${stamp(day.date)}</span>
              ${day.badge ? `<span class="rnd-bu-badge${day.badgeTone === "hr" ? " rnd-bu-badge--hr" : ""}">${escapeHtml(day.badge)}</span>` : ""}
            </div>
            <strong>${escapeHtml(day.title)}</strong>
            <small>${escapeHtml(day.detail)}</small>
          ${canEdit ? "</button>" : "</div>"}
        </td>`).join("")}
    </tr>`).join("");
  return `
    <article class="card rnd-bu-card" data-guide="planning-rnd-bu">
      <header class="rnd-bu-head">
        <h3>${escapeHtml(title)}</h3>
        <p>2 jours sur site par semaine : 1 jour commun + 1 jour BU. Les jours fériés marocains sont chômés.${canEdit ? " Cliquez un jour pour modifier le type, le détail et le badge." : ""}</p>
      </header>
      <div class="rnd-bu-wrap">
        <table class="rnd-bu-calendar">
          <thead>
            <tr>
              <th class="rnd-bu-week"></th>
              ${head}
            </tr>
          </thead>
          <tbody>${body}</tbody>
        </table>
      </div>
    </article>`;
}

function closeRndBuDayDialog() {
  document.getElementById("rnd-bu-day-overlay")?.remove();
}

function openRndBuDayDialog(dateKey) {
  if (!canGeneratePlanning() || !/^\d{4}-\d{2}-\d{2}$/.test(String(dateKey || ""))) return;
  closeRndBuDayDialog();
  const date = parseLocalDate(dateKey);
  const holiday = rndHolidayDay(dateKey);
  const override = getRndBuOverrides()[dateKey];
  const current = override || rndBuDayModel(date);
  const presetId = override
    ? (RND_BU_PRESETS.find((item) => item.title === current.title)?.id || "tt")
    : (holiday ? "holiday" : (RND_BU_PRESETS.find((item) => item.title === current.title)?.id || "tt"));
  const badgeValue = current.badge === "HR inclus" || current.badge === "Entreprise HR" ? current.badge : "";
  const overlay = document.createElement("div");
  overlay.id = "rnd-bu-day-overlay";
  overlay.className = "punch-rectify-overlay";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-labelledby", "rnd-bu-day-title");
  overlay.innerHTML = `
    <form id="rnd-bu-day-form" class="punch-rectify-card">
      <h3 id="rnd-bu-day-title">Modifier le jour</h3>
      <p class="hierarchy-meta">${escapeHtml(formatDate(dateKey))}${holiday ? ` · ${escapeHtml(holiday.detail)}` : ""}</p>
      <label>
        Type
        <select name="preset">
          ${holiday ? `<option value="holiday"${presetId === "holiday" ? " selected" : ""}>Jour férié</option>` : ""}
          ${RND_BU_PRESETS.map((item) => `<option value="${item.id}"${item.id === presetId ? " selected" : ""}>${escapeHtml(item.title)}</option>`).join("")}
        </select>
      </label>
      <label>
        Détail
        <input type="text" name="detail" maxlength="120" value="${escapeHtml(current.detail || "")}">
      </label>
      <label>
        Badge
        <select name="badge">
          <option value=""${badgeValue === "" ? " selected" : ""}>Aucun</option>
          <option value="HR inclus"${badgeValue === "HR inclus" ? " selected" : ""}>HR inclus</option>
          <option value="Entreprise HR"${badgeValue === "Entreprise HR" ? " selected" : ""}>Entreprise HR</option>
        </select>
      </label>
      <div class="punch-rectify-actions">
        <button type="button" class="outline-button" data-rnd-bu-reset>Revenir au modèle</button>
        <button type="button" class="outline-button" data-rnd-bu-close>Annuler</button>
        <button type="submit" class="primary">Enregistrer</button>
      </div>
    </form>`;
  const close = () => closeRndBuDayDialog();
  const persist = async (value) => {
    appData.loading = true;
    appData.error = "";
    close();
    renderApp();
    try {
      await saveRndBuDay(dateKey, value);
    } catch (error) {
      appData.error = formatAppError(error);
    } finally {
      appData.loading = false;
      renderApp();
    }
  };
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) close();
  });
  overlay.querySelector("[data-rnd-bu-close]")?.addEventListener("click", close);
  overlay.querySelector("[name='preset']")?.addEventListener("change", (event) => {
    const detail = overlay.querySelector("[name='detail']");
    const badge = overlay.querySelector("[name='badge']");
    if (event.currentTarget.value === "holiday") {
      if (detail) detail.value = holiday?.detail || "Jour férié";
      if (badge) badge.value = "";
      return;
    }
    const preset = RND_BU_PRESETS.find((item) => item.id === event.currentTarget.value);
    if (preset && detail) detail.value = preset.detail;
    if (preset && badge) badge.value = preset.badge || "";
  });
  overlay.querySelector("[data-rnd-bu-reset]")?.addEventListener("click", () => {
    persist(null);
  });
  overlay.querySelector("#rnd-bu-day-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    if (String(data.get("preset") || "") === "holiday") {
      persist(null);
      return;
    }
    const preset = RND_BU_PRESETS.find((item) => item.id === String(data.get("preset") || "")) || RND_BU_PRESETS[0];
    const badge = String(data.get("badge") || "");
    persist({
      tone: preset.tone,
      title: preset.title,
      detail: String(data.get("detail") || ""),
      badge,
      badgeTone: badge === "Entreprise HR" ? "hr" : ""
    });
  });
  document.body.appendChild(overlay);
  overlay.querySelector("[name='preset']")?.focus();
}

function renderPlanningGrid(model) {
  if (!model.profiles.length) {
    const empty = tableSearchQuery("planning").trim()
      ? "Aucun collaborateur ne correspond à votre recherche."
      : "Aucun collaborateur sur ce planning. Vérifiez la vacation (CS / CES / R&amp;D / Administration) dans Administration.";
    return `<article class="card"><p class="empty-state">${empty}</p></article>`;
  }
  const weekday = (dayKey) => parseLocalDate(dayKey).toLocaleDateString("fr-FR", { weekday: "short" });
  const dayNum = (dayKey) => dayKey.slice(8);
  const page = model.gridPage || paginateList("planning", model.rows, PLANNING_GRID_PAGE_SIZE);
  return `
    <article class="card planning-card" data-guide="planning-grid">
      <div class="planning-legend">
        ${PLANNING_CODES.map((item) => `<span class="pl-legend pl-cell--${item.code}"><b>${item.code}</b> ${escapeHtml(item.label)}</span>`).join("")}
      </div>
      <div class="planning-wrap">
        <table class="planning-grid">
          <thead>
            <tr>
              <th class="planning-name">Agent</th>
              ${model.days.map((day) => `<th class="${isWeekendDate(parseLocalDate(day)) ? "is-off" : ""}"><span>${weekday(day)}</span><strong>${dayNum(day)}</strong></th>`).join("")}
            </tr>
          </thead>
          <tbody>
            ${page.items.map((row) => `
              <tr>
                <th class="planning-name">${escapeHtml(row.profile.full_name)}<small>${escapeHtml(row.profile.matricule || "")}</small></th>
                ${model.days.map((day) => {
                  const cell = row.cells[day];
                  const codes = cell.codes.length ? cell.codes.join("/") : "";
                  const cls = [
                    cell.off ? "is-off" : "",
                    cell.codes[0] ? `pl-cell--${cell.codes[0]}` : "",
                    "is-editable",
                    cell.edited ? "is-edited" : "",
                    cell.unjustifiedPending ? "is-unjustified" : ""
                  ].filter(Boolean).join(" ");
                  const title = [cell.title || codes, "Cliquer pour modifier"].filter(Boolean).join(" · ");
                  return `<td class="${cls}">
                    <button type="button" class="planning-day-btn" data-planning-day="${escapeHtml(day)}" data-planning-user="${escapeHtml(row.profile.id)}" title="${escapeHtml(title)}" aria-label="${escapeHtml(`${row.profile.full_name} · ${formatDate(day)}${codes ? ` · ${codes}` : ""}`)}">${escapeHtml(codes) || "·"}</button>
                  </td>`;
                }).join("")}
              </tr>`).join("")}
          </tbody>
        </table>
      </div>
      ${renderTablePager(page)}
    </article>`;
}

function closePlanningDayDialog() {
  document.removeEventListener("keydown", onPlanningDayKeydown);
  document.getElementById("planning-day-overlay")?.remove();
}

function onPlanningDayKeydown(event) {
  if (event.key === "Escape") closePlanningDayDialog();
}

function planningDayKindDefault(slots, cellCodes) {
  const manual = new Set(PLANNING_MANUAL_CODES.map((item) => item.code));
  const fromSlot = (slots || []).find((item) => manual.has(String(item.kind || "").toUpperCase()));
  if (fromSlot) return String(fromSlot.kind).toUpperCase();
  const fromCell = (cellCodes || []).find((code) => manual.has(String(code || "").toUpperCase()));
  return fromCell || "PR";
}

function openPlanningDayDialog(userId, dayKey) {
  if (!userId || !dayKey) return;
  closePlanningDayDialog();
  const profile = profileById(userId);
  const slots = planningDaySlots(userId, dayKey);
  const editor = planningSlotsEditor(slots);
  const canEdit = canImportPlanning();
  const kind = planningDayKindDefault(slots, []);
  const coverage = planningDayCoverage(slots);
  const departTime = planningDepartTimeFromSlots(slots) || "16:00";
  const current = planningDaySlotSummary(slots);
  const userNote = planningUserNoteFromSlots(slots);
  const overlay = document.createElement("div");
  overlay.id = "planning-day-overlay";
  overlay.className = "punch-rectify-overlay";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-labelledby", "planning-day-title");
      overlay.innerHTML = `
    <form id="planning-day-form" class="punch-rectify-card">
      <h3 id="planning-day-title">Modifier la journée</h3>
      <p class="hierarchy-meta">${escapeHtml(profile?.full_name || "Collaborateur")} · ${escapeHtml(formatDate(dayKey))}</p>
      <p class="data-note">${escapeHtml(current)}</p>
      <p class="data-note">${editor.label ? escapeHtml(editor.label) : "Aucun changement manuel enregistré pour cette journée."}</p>
      ${canEdit ? "" : renderManualDelayBlock(userId, dayKey)}
      ${canEdit ? `
      <label>
        Type
        <select name="kind">
          ${PLANNING_MANUAL_CODES.map((item) => `<option value="${item.code}"${item.code === kind ? " selected" : ""}>${item.code} · ${escapeHtml(item.label)}</option>`).join("")}
        </select>
      </label>
      <label data-planning-coverage-fields${kind === "DP" ? " hidden" : ""}>
        Période
        <select name="coverage">
          <option value="day"${coverage === "day" ? " selected" : ""}>Journée entière</option>
          <option value="morning"${coverage === "morning" ? " selected" : ""}>Matin</option>
          <option value="afternoon"${coverage === "afternoon" ? " selected" : ""}>Après-midi</option>
        </select>
      </label>
      <label data-planning-depart-fields${kind === "DP" ? "" : " hidden"}>
        Heure de départ
        <input type="time" name="depart_time" step="900" value="${escapeHtml(departTime)}">
      </label>
      <label class="popup-comment-field" data-planning-plain-fields>
        Commentaire
        <textarea name="note" rows="5" maxlength="240" placeholder="Optionnel">${escapeHtml(userNote)}</textarea>
      </label>
      <input type="hidden" name="userId" value="${escapeHtml(userId)}">
      <input type="hidden" name="dayKey" value="${escapeHtml(dayKey)}">
      <div class="punch-rectify-actions">
        <button type="button" class="outline-button" data-planning-day-clear>Effacer</button>
        <button type="button" class="outline-button" data-planning-day-close>Annuler</button>
        <button type="submit" class="primary">Enregistrer</button>
      </div>` : `
      <p class="data-note">La modification est réservée aux managers et à l’administration RH.</p>
      <div class="punch-rectify-actions">
        <button type="button" class="outline-button" data-planning-day-close>Fermer</button>
      </div>`}
    </form>`;
  const close = () => closePlanningDayDialog();
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) close();
  });
  overlay.querySelector("[data-planning-day-close]")?.addEventListener("click", close);
  bindManualDelayBlock(overlay, userId, dayKey, closePlanningDayDialog);
  overlay.querySelector("[name='kind']")?.addEventListener("change", () => {
    syncPlanningDayDialogFields(overlay);
  });
  syncPlanningDayDialogFields(overlay);
  overlay.querySelector("[data-planning-day-clear]")?.addEventListener("click", () => {
    if (!window.confirm("Effacer le planning saisi pour cette journée ?")) return;
    withAction(async () => {
      await applyPlanningDayChange({ userId, dayKey, clear: true });
      closePlanningDayDialog();
    });
  });
  overlay.querySelector("#planning-day-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!canEdit) return;
    const data = new FormData(event.currentTarget);
    if (String(data.get("kind") || "") === "RE") {
      submitManualDelay(overlay, userId, dayKey, closePlanningDayDialog);
      return;
    }
    const nextKind = String(data.get("kind") || "PR").toUpperCase();
    const departRaw = String(data.get("depart_time") || "").trim();
    const departMatch = departRaw.match(/^(\d{1,2}:\d{2})(?::\d{2})?$/);
    const departTime = departMatch ? normalizeHhmm(departMatch[1], "") : "";
    if (nextKind === "DP" && !departTime) {
      alert("Indiquez l'heure de départ.");
      overlay.querySelector("[name='depart_time']")?.focus();
      return;
    }
    withAction(async () => {
      await applyPlanningDayChange({
        userId: String(data.get("userId") || ""),
        dayKey: String(data.get("dayKey") || ""),
        kind: nextKind,
        coverage: nextKind === "DP" ? "day" : String(data.get("coverage") || "day"),
        departTime,
        note: String(data.get("note") || "")
      });
      closePlanningDayDialog();
    });
  });
  document.body.appendChild(overlay);
  overlay.querySelector(canEdit ? "[name='kind']" : "[data-planning-day-close]")?.focus();
  document.addEventListener("keydown", onPlanningDayKeydown);
}

async function applyPlanningDayChange({ userId, dayKey, kind, coverage, departTime, note, clear }) {
  if (!canImportPlanning()) throw new Error("Seul un manager, un traffic manager ou un administrateur peut modifier une journée.");
  if (!userId || !/^\d{4}-\d{2}-\d{2}$/.test(String(dayKey || ""))) {
    throw new Error("Journée invalide.");
  }
  const profile = profileById(userId);
  if (!profile) throw new Error("Collaborateur introuvable.");
  const existing = getPlanningEntries().filter((row) => (
    (row.user_id || row.userId) === userId && String(row.work_date || "").slice(0, 10) === dayKey
  ));
  let entries = [];
  if (!clear) {
    const allowed = Object.fromEntries(PLANNING_MANUAL_CODES.map((item) => [item.code, true]));
    const nextKind = allowed[String(kind || "PR").toUpperCase()] ? String(kind).toUpperCase() : "PR";
    const shift = getActiveShift(profile, dayKey);
    const endTime = nextKind === "DP" ? planningAssignEndHhmm(departTime) : "";
    if (nextKind === "DP" && !(planningHoursUntilEnd(endTime, shift) > 0)) {
      throw new Error("L'heure de départ doit être après le début de la vacation.");
    }
    const slotHours = nextKind === "DP"
      ? planningPreservedDayHours(profile, dayKey, existing)
      : planningCoverageHours(coverage, profile);
    if (nextKind === "DP" && !(slotHours > 0)) {
      throw new Error("Les heures planifiées de cette journée sont introuvables.");
    }
    const keepSlot = nextKind === "DP" ? 0 : (coverage === "morning" ? 2 : (coverage === "afternoon" ? 1 : 0));
    const writeSlot = coverage === "afternoon" ? 2 : 1;
    const kept = keepSlot
      ? existing.filter((row) => Number(row.slot) === keepSlot).map((row) => ({
        user_id: userId,
        work_date: dayKey,
        slot: Number(row.slot) === 2 ? 2 : 1,
        kind: String(row.kind || "PR").toUpperCase(),
        hours: Number(row.hours || 0),
        department: row.department || profile.department || "",
        structure: row.structure || "",
        location: row.location || "",
        note: row.note || "",
        source: row.source || "manual",
        matricule: row.matricule || profile.matricule || ""
      }))
      : [];
    entries = [
      ...kept,
      {
        user_id: userId,
        work_date: dayKey,
        slot: writeSlot,
        kind: nextKind,
        hours: slotHours,
        department: profile.department || "",
        structure: "",
        location: nextKind === "TT" ? "Télétravail" : "",
        note: planningComposeDayNote({ kind: nextKind, departTime: endTime, note }),
        source: "manual",
        matricule: profile.matricule || ""
      }
    ];
  }
  await savePlanningEntries(entries, { replaceFrom: dayKey, replaceTo: dayKey, userIds: [userId] });
  planningState.importNotice = clear
    ? `Planning effacé pour ${profile.full_name} le ${formatDate(dayKey)}.`
    : (entries[entries.length - 1]?.kind === "DP"
      ? `Départ anticipé enregistré pour ${profile.full_name} le ${formatDate(dayKey)} à ${planningDepartTimeFromSlots(entries) || "—"}.`
      : `Planning modifié pour ${profile.full_name} le ${formatDate(dayKey)} (${entries[entries.length - 1]?.kind || ""}).`);
}

function renderPlanningLog(model) {
  const page = paginateList("planning-log", model.logs || []);
  return `
    <article class="card table-card">
      <div class="toolbar"><h3>Log du planning ${escapeHtml(planningDeptFilterLabel(model.dept))}</h3></div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Date</th><th>Agent</th><th>Code</th><th>Détail</th><th>Source</th></tr></thead>
          <tbody>
            ${page.items.length
              ? page.items.map((item) => `
                <tr>
                  <td>${formatDate(item.dayKey)}</td>
                  <td>${escapeHtml(item.name)}</td>
                  <td><span class="pl-legend pl-cell--${item.kind}"><b>${escapeHtml(item.kind)}</b></span></td>
                  <td>${escapeHtml(item.detail)}</td>
                  <td>${escapeHtml(item.source)}</td>
                </tr>`).join("")
              : `<tr><td colspan="5" class="empty-cell">${searchMissText("planning", "Aucun événement sur ce mois.")}</td></tr>`}
          </tbody>
        </table>
      </div>
      ${renderTablePager(page)}
    </article>`;
}

function renderPlanningGaps(model) {
  const total = model.profiles.length || 1;
  const bars = [
    { label: "Agents sans horaires renseignés", count: model.gapAgents.missing.size },
    { label: "Agents en retard", count: model.gapAgents.delay.size },
    { label: "Agents en départ anticipé", count: model.gapAgents.early.size },
    { label: "R&D sous 8h", count: model.gapAgents.hours.size },
    { label: "Absence injustifiée", count: model.gapAgents.unjustified.size },
    { label: "Agents en télétravail", count: model.gapAgents.telework.size }
  ];
  return `
    <section class="balance-grid">
      ${bars.slice(0, 3).map((item) => `
        <article class="card hours-card">
          <span class="hours-label">${escapeHtml(item.label)}</span>
          <strong>${item.count}</strong>
          <small>sur ${model.profiles.length} agent${model.profiles.length > 1 ? "s" : ""}</small>
        </article>`).join("")}
    </section>
    <article class="card page-spacer">
      <div class="toolbar"><h3>Écarts par nombre d'agents</h3></div>
      <div class="planning-gap-bars">
        ${bars.map((item) => `
          <div class="planning-gap-row">
            <span>${escapeHtml(item.label)}</span>
            <div class="planning-gap-track"><span ${pctProps({ w: Math.max(item.count ? 8 : 0, Math.round((item.count / total) * 100)) })}></span></div>
            <strong>${item.count}</strong>
          </div>`).join("")}
      </div>
    </article>`;
}

/* reportsPage() moved to pages/reports.js */

let globalDashboardMemo = { key: "", data: null };
let absenteeismMemo = { key: "", data: null };

function globalReportMemoKey() {
  const filters = ensureGlobalFilters();
  const absence = typeof ensureAbsenteeismFilters === "function" ? ensureAbsenteeismFilters() : {};
  return [
    filters.start,
    filters.end,
    filters.scope,
    filters.dept,
    (filters.personIds || []).join(","),
    (filters.managerIds || []).join(","),
    (filters.roles || []).join(","),
    absence.scope || "",
    absence.group || "",
    (absence.types || []).join(","),
    (absence.bus || []).join(","),
    (absence.personIds || []).join(","),
    (absence.managerIds || []).join(","),
    (absence.roles || []).join(","),
    dataStamp.teamPunches || 0,
    dataStamp.planningEntries || 0,
    dataStamp.teamLeave || 0,
    dataStamp.leave || 0,
    (appData.teamPunches || []).length,
    (appData.planningEntries || []).length,
    (appData.teamLeaveRequests || []).length,
    (appData.orgProfiles || []).length,
    companyDateKey(),
    appData.companyTimezone || "",
    globalReportTab || ""
  ].join("|");
}

function buildGlobalDashboardData() {
  const memoKey = globalReportMemoKey();
  if (globalDashboardMemo.key === memoKey && globalDashboardMemo.data) return globalDashboardMemo.data;
  const range = getGlobalFilterRange();
  const scope = getGlobalScope();
  const dept = getGlobalDept();
  const profiles = getGlobalDashboardProfiles();
  const profileIds = new Set(profiles.map((profile) => profile.id));
  const span = globalMetricsSpan(range);
  const spanDaily = summarizeTeamPunchesByDay(appData.teamPunches || [], span.start, span.end);
  const dailyRows = spanDaily.filter((row) => (
    profileIds.has(row.userId) && row.dayKey >= range.start && row.dayKey <= range.end
  ));

  const rowsWithStats = dailyRows
    .filter((row) => row.hasStarted)
    .map((row) => {
      const profile = profileById(row.userId) || {};
      const stats = analyzeWorkedDay(row, profile);
      return {
        row,
        profile,
        stats
      };
    });

  const totals = rowsWithStats.reduce((acc, item) => {
    acc.plannedMs += item.stats.plannedMs;
    acc.realizedMs += item.stats.realizedMs;
    acc.payableOtMs += item.stats.payableOtMs;
    acc.delayMin += item.stats.delayMin;
    acc.missingMs += item.stats.missingMs;
    return acc;
  }, { plannedMs: 0, realizedMs: 0, payableOtMs: 0, delayMin: 0, missingMs: 0 });

  const activeUserIds = new Set(rowsWithStats.map((item) => item.row.userId));
  const daysWorking = new Set();
  const startDate = parseLocalDate(range.start);
  const endDate = parseLocalDate(range.end);
  const cursor = new Date(startDate);
  while (cursor <= endDate) {
    const key = toDateKey(cursor);
    if (!isWeekendDate(parseLocalDate(key))) daysWorking.add(key);
    cursor.setDate(cursor.getDate() + 1);
  }

  const dailyBuckets = new Map();
  daysWorking.forEach((key) => dailyBuckets.set(key, { workedMs: 0, plannedMs: 0, delayMin: 0, presentUsers: new Set() }));
  rowsWithStats.forEach((item) => {
    const key = item.row.dayKey;
    if (!dailyBuckets.has(key)) dailyBuckets.set(key, { workedMs: 0, plannedMs: 0, delayMin: 0, presentUsers: new Set() });
    const bucket = dailyBuckets.get(key);
    bucket.workedMs += item.stats.realizedMs;
    bucket.plannedMs += item.stats.plannedMs;
    bucket.delayMin += item.stats.delayMin;
    bucket.presentUsers.add(item.row.userId);
  });

  const locationCounts = { onsite: 0, remote: 0, unknown: 0 };
  rowsWithStats.forEach((item) => {
    const loc = resolveDailyRowWorkLocation(item.row);
    if (loc === "onsite") locationCounts.onsite += 1;
    else if (loc === "remote") locationCounts.remote += 1;
    else locationCounts.unknown += 1;
  });

  const byDelay = new Map();
  rowsWithStats.forEach((item) => {
    if (!item.stats.delayMin) return;
    const cur = byDelay.get(item.row.userId) || { userId: item.row.userId, name: item.row.name, totalDelay: 0, occurrences: 0 };
    cur.totalDelay += item.stats.delayMin;
    cur.occurrences += 1;
    byDelay.set(item.row.userId, cur);
  });
  const topDelays = [...byDelay.values()].sort((a, b) => b.totalDelay - a.totalDelay).slice(0, 5);

  const byDept = new Map();
  rowsWithStats.forEach((item) => {
    const dept = item.profile.department || "Sans département";
    const cur = byDept.get(dept) || { department: dept, workedMs: 0, users: new Set() };
    cur.workedMs += item.stats.realizedMs;
    cur.users.add(item.row.userId);
    byDept.set(dept, cur);
  });
  const departmentRows = [...byDept.values()]
    .map((entry) => ({ department: entry.department, workedMs: entry.workedMs, headcount: entry.users.size }))
    .sort((a, b) => b.workedMs - a.workedMs);

  const scopeUserIds = new Set(profiles.map((profile) => profile.id));
  const absenceRows = buildGlobalAbsenceRows(profiles, range, spanDaily);
  const absenceRate = computeAbsenceRateFromRows(absenceRows);

  const correctionStats = (getPunchCorrections() || []).reduce((acc, item) => {
    const userId = gtaItemUserId(item);
    if (!scopeUserIds.has(userId)) return acc;
    const date = gtaItemDate(item);
    if (date && (date < range.start || date > range.end)) return acc;
    const status = String(item.status || "").toLowerCase();
    acc.total += 1;
    if (status.includes("valider")) acc.pending += 1;
    else if (status.includes("approuv")) acc.approved += 1;
    else if (status.includes("refus")) acc.refused += 1;
    return acc;
  }, { total: 0, pending: 0, approved: 0, refused: 0 });

  const data = {
    range,
    scope,
    dept,
    deptLabel: globalDeptLabel(dept),
    profiles,
    totals,
    activeUsers: activeUserIds.size,
    daysCount: daysWorking.size,
    dailyBuckets,
    locationCounts,
    topDelays,
    departmentRows,
    sampleSize: rowsWithStats.length,
    corrections: correctionStats,
    absenceRate,
    absenceRows
  };
  globalDashboardMemo = { key: memoKey, data };
  return data;
}

function isFrenchHolidayKey(dayKey) {
  const key = String(dayKey || "").slice(0, 10);
  return FR_HOLIDAYS.includes(key) || key.slice(5) === "01-01";
}

function isAbsenceRateExcludedLeave(type) {
  const key = leaveTypeKey(type);
  const folded = foldAbsenceText(type);
  if (key === "cp" || key === "recup" || key === "unpaid" || key === "suspension" || key === "maternity" || key === "travel") return true;
  if ((folded.includes("maladie") || folded.includes("sick")) && (folded.includes("paye") || folded.includes("paid"))) return true;
  if (folded.includes("atrav") || folded.includes("accident")) return true;
  if (folded.includes("deplacement") || folded.includes("travel")) return true;
  if (folded.includes("deces") || folded.includes("death") || folded.includes("circoncision")) return true;
  if (folded.includes("operation conjoint") || folded.includes("operation du conjoint") || folded.includes("operation enfant")) return true;
  if (folded.includes("direction") && (folded.includes("paye") || folded.includes("conge"))) return true;
  return false;
}

function absenceRateCountsDay(profile, dayKey) {
  if (isFrenchHolidayKey(dayKey)) return false;
  if (!isWeekendDate(parseLocalDate(dayKey))) return true;
  return Number(importedPlannedHours(profile?.id, dayKey)) > 0;
}

function absenceRatePlannedHours(profile, dayKey) {
  if (!profileActiveOnDay(profile, dayKey)) return 0;
  const presence = plannedPresenceHours(profile?.id, dayKey);
  if (presence != null) return Math.max(0, Number(presence) || 0);
  if (isWeekendDate(parseLocalDate(dayKey))) return 0;
  return Math.max(0, Number(getActiveShift(profile, dayKey).plannedHours || 0));
}

function previousCalendarMonthRange(fromKey) {
  const date = parseLocalDate(fromKey);
  if (Number.isNaN(date.getTime())) return { start: fromKey, end: fromKey };
  const start = new Date(date.getFullYear(), date.getMonth() - 1, 1);
  const end = new Date(date.getFullYear(), date.getMonth(), 0);
  return { start: toDateKey(start), end: toDateKey(end) };
}

function yearToDateRange(endKey) {
  const year = String(endKey || "").slice(0, 4);
  return { start: /^\d{4}$/.test(year) ? `${year}-01-01` : endKey, end: endKey };
}

function globalMetricsSpan(range) {
  const period = {
    start: range?.start || getDefaultTeamPunchRange().start,
    end: range?.end || getDefaultTeamPunchRange().end
  };
  const prev = previousCalendarMonthRange(period.start);
  const ytd = yearToDateRange(period.end);
  const start = [prev.start, ytd.start, period.start].reduce((min, key) => (key < min ? key : min));
  return { start, end: period.end, prev, ytd, period };
}

function collectApprovedLeaves() {
  return getMergedLeaveRequests().filter(edsLeaveApproved);
}

function indexDailyPunches(daily) {
  const map = new Map();
  (daily || []).forEach((row) => map.set(`${row.userId}|${row.dayKey}`, row));
  return map;
}

function leavesForDay(leaves, userId, dayKey) {
  return (leaves || []).filter((item) => (
    (item.userId || item.user_id) === userId && leaveCoversPlanningDay(item, dayKey)
  ));
}

function indexLeavesByUser(leaves) {
  const map = new Map();
  (leaves || []).forEach((item) => {
    const userId = item.userId || item.user_id;
    if (!userId) return;
    const list = map.get(userId) || [];
    list.push(item);
    map.set(userId, list);
  });
  return map;
}

function leavesForIndexedDay(leavesByUser, userId, dayKey) {
  return (leavesByUser.get(userId) || []).filter((item) => leaveCoversPlanningDay(item, dayKey));
}

function slotHoursOfKind(slots, kind) {
  return (slots || [])
    .filter((item) => String(item.kind || "").toUpperCase() === kind)
    .reduce((total, item) => total + Math.max(0, Number(item.hours) || 0), 0);
}

function absenceRateDayContribution(profile, dayKey, dayLeaves, dayRow) {
  if (!profileActiveOnDay(profile, dayKey)) return { plannedHours: 0, absHours: 0 };
  if (!absenceRateCountsDay(profile, dayKey)) return { plannedHours: 0, absHours: 0 };
  const hours = absenceRatePlannedHours(profile, dayKey);
  if (hours <= 0) return { plannedHours: 0, absHours: 0 };
  const skipPlanned = dayLeaves.some((item) => isAbsenceRateExcludedLeave(item.type));
  const plannedHours = skipPlanned ? 0 : hours;
  const countingLeave = dayLeaves.find((item) => (
    leaveTypeKey(item.type) !== "hours"
    && !isAbsenceRateExcludedLeave(item.type)
  ));
  if (countingLeave) {
    const unit = String(countingLeave.unit || "").toLowerCase();
    const half = String(countingLeave.halfDay || countingLeave.half_day || "").trim();
    if (leaveUnitIsHours(countingLeave) && Number(countingLeave.hours) > 0) {
      return { plannedHours, absHours: Math.min(hours, Number(countingLeave.hours)) };
    }
    return { plannedHours, absHours: (unit === "half" || half) ? hours / 2 : hours };
  }
  if (isUnjustifiedAbsenceDay(profile, dayKey, { dayRow, dayLeaves })) {
    return { plannedHours, absHours: hours };
  }
  return { plannedHours, absHours: 0 };
}

function globalDayAbsenceHours(profile, dayKey, dayLeaves, slots) {
  const excludedDay = dayLeaves.some((item) => isAbsenceRateExcludedLeave(item.type));
  const justLeaves = dayLeaves.filter((item) => (
    edsBucketForLeave(item.type) === "justified" && !isAbsenceRateExcludedLeave(item.type)
  ));
  const unjustLeaves = dayLeaves.filter((item) => (
    edsBucketForLeave(item.type) === "unjustified" && !isAbsenceRateExcludedLeave(item.type)
  ));
  const ajHours = excludedDay ? 0 : slotHoursOfKind(slots, "AJ");
  const aiHours = excludedDay ? 0 : slotHoursOfKind(slots, "AI");
  const planned = absenceRatePlannedHours(profile, dayKey) || 8;
  let justHours = 0;
  let unjustHours = 0;
  if (ajHours > 0) justHours = ajHours;
  else if (justLeaves.length) {
    justHours = Math.min(planned, justLeaves.reduce((sum, item) => sum + planningHoursForLeaveDay(profile, item), 0));
  }
  if (justHours <= 0) {
    if (aiHours > 0) unjustHours = aiHours;
    else if (unjustLeaves.length) {
      unjustHours = Math.min(planned, unjustLeaves.reduce((sum, item) => sum + planningHoursForLeaveDay(profile, item), 0));
    }
  }
  return { justHours, unjustHours };
}

function emptyGlobalAbsenceRow(profile) {
  return {
    userId: profile.id,
    cegidId: profile.hr_id || "",
    matriculeRh: getProfileMatricule(profile.id),
    name: profile.full_name || "Collaborateur",
    department: profile.department || "",
    jobTitle: profile.job_title || "",
    absHours: 0,
    plannedHours: 0,
    absM1Hours: 0,
    plannedM1Hours: 0,
    nbJust: 0,
    hJust: 0,
    nbUnjust: 0,
    hUnjust: 0,
    nbEarly: 0,
    hEarly: 0,
    nbDelay: 0,
    hDelay: 0,
    occAbsYtd: 0,
    occDelayYtd: 0
  };
}

function buildGlobalAbsenceRows(profiles, range, dailyRows) {
  const span = globalMetricsSpan(range);
  const leavesByUser = indexLeavesByUser(collectApprovedLeaves());
  const dailyMap = indexDailyPunches(dailyRows || summarizeTeamPunchesByDay(appData.teamPunches || [], span.start, span.end));
  const start = parseLocalDate(span.start);
  const end = parseLocalDate(span.end);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) {
    return (profiles || []).map(emptyGlobalAbsenceRow);
  }

  return (profiles || []).map((profile) => {
    const row = emptyGlobalAbsenceRow(profile);
    const cursor = new Date(start);
    while (cursor <= end) {
      const dayKey = toDateKey(cursor);
      cursor.setDate(cursor.getDate() + 1);
      if (!absenceRateCountsDay(profile, dayKey)) continue;
      if (!profileActiveOnDay(profile, dayKey)) continue;
      const inPeriod = dayKey >= span.period.start && dayKey <= span.period.end;
      const inPrev = dayKey >= span.prev.start && dayKey <= span.prev.end;
      const inYtd = dayKey >= span.ytd.start && dayKey <= span.ytd.end;
      if (!inPeriod && !inPrev && !inYtd) continue;

      const dayLeaves = leavesForIndexedDay(leavesByUser, profile.id, dayKey);
      const dayRow = dailyMap.get(`${profile.id}|${dayKey}`) || null;
      const slots = planningDaySlots(profile.id, dayKey);
      const rate = absenceRateDayContribution(profile, dayKey, dayLeaves, dayRow);
      if (inPeriod) row.plannedHours += rate.plannedHours;
      if (inPrev) row.plannedM1Hours += rate.plannedHours;

      const { justHours, unjustHours } = globalDayAbsenceHours(profile, dayKey, dayLeaves, slots);
      let computedUnjust = 0;
      if (justHours <= 0 && unjustHours <= 0 && isUnjustifiedAbsenceDay(profile, dayKey, { dayRow, dayLeaves, slots })) {
        computedUnjust = absenceRatePlannedHours(profile, dayKey);
      }
      const dayJust = justHours;
      const dayUnjust = unjustHours + computedUnjust;
      if (inPeriod && dayJust > 0) {
        row.nbJust += 1;
        row.hJust += dayJust;
      }
      if (inPeriod && dayUnjust > 0) {
        row.nbUnjust += 1;
        row.hUnjust += dayUnjust;
      }
      if (inYtd && (dayJust > 0 || dayUnjust > 0)) row.occAbsYtd += 1;

      const importedDelayHours = dayLeaves
        .filter((item) => edsBucketForLeave(item.type) === "late")
        .reduce((sum, item) => sum + edsLeaveHours(item), 0);
      const importedEarlyHours = dayLeaves
        .filter((item) => edsBucketForLeave(item.type) === "early")
        .reduce((sum, item) => sum + edsLeaveHours(item), 0);
      let dayDelay = 0;
      let dayEarly = 0;
      if (importedDelayHours > 0) {
        dayDelay = importedDelayHours;
        if (inPeriod) {
          row.nbDelay += 1;
          row.hDelay += importedDelayHours;
        }
        if (inYtd) row.occDelayYtd += 1;
      } else if (dayRow) {
        const stats = analyzeWorkedDay(dayRow, profile);
        if (stats.delayMin > 0) {
          dayDelay = stats.delayMin / 60;
          if (inPeriod) {
            row.nbDelay += 1;
            row.hDelay += dayDelay;
          }
          if (inYtd) row.occDelayYtd += 1;
        }
      }
      if (importedEarlyHours > 0) {
        dayEarly = importedEarlyHours;
        if (inPeriod) {
          row.nbEarly += 1;
          row.hEarly += importedEarlyHours;
        }
      } else if (dayRow) {
        const earlyMin = earlyLeaveMinutes(dayRow, profile);
        if (earlyMin > 0) {
          dayEarly = earlyMin / 60;
          if (inPeriod) {
            row.nbEarly += 1;
            row.hEarly += dayEarly;
          }
        }
      }
      if (!(dayEarly > 0)) {
        const plannedGap = planningDayDepartGapHours(profile, dayKey, slots);
        if (plannedGap > 0) {
          dayEarly = plannedGap;
          if (inPeriod) {
            row.nbEarly += 1;
            row.hEarly += dayEarly;
          }
        }
      }

      if (inPrev) row.absM1Hours += dayJust + dayUnjust + dayEarly + dayDelay;
    }
    row.absHours = row.hJust + row.hUnjust + row.hEarly + row.hDelay;
    return row;
  }).sort((a, b) => String(a.name).localeCompare(String(b.name), "fr"));
}

function computeAbsenceRateFromRows(rows) {
  // Taux = (abs. justifiées + abs. injustifiées + départs + cumul des retards) / planifiées (TT + PR)
  const absHours = (rows || []).reduce((sum, row) => sum + (Number(row.absHours) || 0), 0);
  const plannedHours = (rows || []).reduce((sum, row) => sum + (Number(row.plannedHours) || 0), 0);
  return {
    rate: plannedHours > 0 ? absHours / plannedHours : 0,
    absHours,
    plannedHours
  };
}

function computeAbsenceRateMetrics(profiles, range) {
  return computeAbsenceRateFromRows(buildGlobalAbsenceRows(profiles, range));
}

function delaySeverityLevel(minutes) {
  if (!minutes) return "ok";
  if (minutes <= 15) return "info";
  if (minutes <= 45) return "warn";
  if (minutes <= 120) return "high";
  return "critical";
}

function delaySeverityLabel(level) {
  switch (level) {
    case "ok": return "Ponctuel";
    case "info": return "Léger";
    case "warn": return "À surveiller";
    case "high": return "Élevé";
    case "critical": return "Critique";
    default: return "";
  }
}

function renderDelayBadge(minutes, occurrences = null) {
  const level = delaySeverityLevel(minutes);
  const label = delaySeverityLabel(level);
  const count = occurrences != null
    ? `<small>${occurrences} occ.</small>`
    : "";
  return `
    <span class="delay-badge delay-badge--${level}" title="${label}">
      <span class="delay-badge-dot" aria-hidden="true"></span>
      <strong>${minutes} min</strong>
      ${count}
      <em>${label}</em>
    </span>`;
}

function renderGlobalKpiCards(data) {
  const workingHours = data.totals.realizedMs / 3600000;
  const plannedHours = data.totals.plannedMs / 3600000;
  const completion = plannedHours ? Math.min(999, Math.round((workingHours / plannedHours) * 100)) : 0;
  const otHours = data.totals.payableOtMs / 3600000;
  const absencePct = Math.round((Number(data.absenceRate?.rate) || 0) * 1000) / 10;
  const delayLevel = delaySeverityLevel(data.totals.delayMin);
  const delayLabel = delaySeverityLabel(delayLevel);
  const delayOccurrences = data.topDelays.reduce((sum, item) => sum + item.occurrences, 0);

  return `
    <section class="global-kpi-grid" data-guide="global-kpi">
      <article class="global-kpi-card global-kpi-card--primary">
        <span class="global-kpi-label">Heures réalisées</span>
        <strong class="global-kpi-value">${workingHours.toFixed(1)} h</strong>
        <span class="global-kpi-sub">sur ${plannedHours.toFixed(1)} h planifiées · ${completion}%</span>
      </article>
      <article class="global-kpi-card">
        <span class="global-kpi-label">Collaborateurs actifs</span>
        <strong class="global-kpi-value">${data.activeUsers}</strong>
        <span class="global-kpi-sub">sur ${data.profiles.length} dans le périmètre</span>
      </article>
      <article class="global-kpi-card">
        <span class="global-kpi-label">Taux d'absentéisme</span>
        <strong class="global-kpi-value">${absencePct.toFixed(1)} %</strong>
        <span class="global-kpi-sub">${(data.absenceRate?.absHours || 0).toFixed(1)} h d'absence / ${(data.absenceRate?.plannedHours || 0).toFixed(1)} h planifiées (TT + PR) · justifiées + injustifiées + départs + retards</span>
      </article>
      <article class="global-kpi-card global-kpi-card--delay global-kpi-card--delay-${delayLevel}">
        <span class="global-kpi-label">Retards cumulés</span>
        <div class="global-kpi-delay-row">
          <strong class="global-kpi-value">${data.totals.delayMin} min</strong>
          <span class="delay-index delay-index--${delayLevel}" title="Indice retards ${delayLabel.toLowerCase()}">
            <span class="delay-index-dot" aria-hidden="true"></span>
            ${delayLabel}
          </span>
        </div>
        <span class="global-kpi-sub">${delayOccurrences} occurrence${delayOccurrences > 1 ? "s" : ""} · ${data.topDelays.length} collaborateur${data.topDelays.length > 1 ? "s" : ""} concerné${data.topDelays.length > 1 ? "s" : ""}</span>
      </article>
      <article class="global-kpi-card global-kpi-card--accent">
        <span class="global-kpi-label">Heures supp. payables</span>
        <strong class="global-kpi-value">${otHours.toFixed(1)} h</strong>
        <span class="global-kpi-sub">demandes approuvées</span>
      </article>
      <article class="global-kpi-card global-kpi-card--corrections${data.corrections.pending ? " global-kpi-card--warning" : ""}">
        <span class="global-kpi-label">Demandes de rectification</span>
        <div class="global-kpi-corrections-row">
          <strong class="global-kpi-value">${data.corrections.total}</strong>
          ${data.corrections.pending ? `<span class="delay-index delay-index--warn" title="Demandes en attente"><span class="delay-index-dot" aria-hidden="true"></span>${data.corrections.pending} à valider</span>` : ""}
        </div>
        <span class="global-kpi-sub">${data.corrections.approved} approuvée${data.corrections.approved > 1 ? "s" : ""} · ${data.corrections.refused} refusée${data.corrections.refused > 1 ? "s" : ""}</span>
      </article>
    </section>`;
}

function renderGlobalDailyChart(data) {
  const entries = [...data.dailyBuckets.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  if (!entries.length) {
    return `<article class="card global-chart-card"><p class="empty-state">Aucune donnée sur cette période.</p></article>`;
  }
  const maxHours = Math.max(1, ...entries.map(([, b]) => b.workedMs / 3600000), ...entries.map(([, b]) => b.plannedMs / 3600000));
  const width = 100;
  const barGap = 0.6;
  const colWidth = (width - barGap * (entries.length + 1)) / entries.length;

  const bars = entries.map(([key, bucket], index) => {
    const workedHours = bucket.workedMs / 3600000;
    const plannedHours = bucket.plannedMs / 3600000;
    const workedHeight = (workedHours / maxHours) * 100;
    const plannedHeight = (plannedHours / maxHours) * 100;
    const x = barGap + index * (colWidth + barGap);
    const dayShort = new Date(`${key}T00:00:00`).toLocaleDateString("fr-FR", { day: "2-digit", month: "short" });
    return `
      <g class="global-bar-group" data-day="${key}">
        <rect class="global-bar-planned" x="${x + colWidth * 0.15}" y="${100 - plannedHeight}" width="${colWidth * 0.7}" height="${plannedHeight}" rx="1"></rect>
        <rect class="global-bar-worked" x="${x + colWidth * 0.15}" y="${100 - workedHeight}" width="${colWidth * 0.7}" height="${workedHeight}" rx="1"></rect>
        <title>${dayShort} · réalisé ${workedHours.toFixed(1)} h / planifié ${plannedHours.toFixed(1)} h</title>
      </g>`;
  }).join("");

  const labelStep = entries.length > 31 ? Math.max(1, Math.round(entries.length / 16)) : 1;
  const labels = entries.map(([key], index) => {
    if (index % labelStep !== 0 && index !== entries.length - 1) return "";
    const x = barGap + index * (colWidth + barGap) + colWidth / 2;
    const dayLabel = String(Number(String(key).slice(8, 10)) || "");
    if (!dayLabel) return "";
    return `<span class="global-bar-label" ${pctProps({ l: x })}>${dayLabel}</span>`;
  }).join("");

  return `
    <article class="card global-chart-card">
      <div class="global-chart-heading">
        <div>
          <h3>Charge journalière</h3>
          <p>Heures réalisées vs planifiées sur la période.</p>
        </div>
        <div class="global-legend">
          <span class="global-legend-item"><i class="global-swatch global-swatch--planned"></i>Planifié</span>
          <span class="global-legend-item"><i class="global-swatch global-swatch--worked"></i>Réalisé</span>
        </div>
      </div>
      <div class="global-chart-wrap">
        <svg class="global-chart-svg" viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="Charge journalière">
          ${bars}
        </svg>
        <div class="global-chart-axis" aria-hidden="true">${labels}</div>
      </div>
    </article>`;
}

function renderGlobalDonut(data) {
  const total = data.locationCounts.onsite + data.locationCounts.remote + data.locationCounts.unknown;
  if (!total) {
    return `<article class="card global-donut-card"><p class="empty-state">Aucun lieu enregistré.</p></article>`;
  }
  const parts = [
    { key: "onsite", label: "Sur site", value: data.locationCounts.onsite, color: "var(--forest-mid)" },
    { key: "remote", label: "Télétravail", value: data.locationCounts.remote, color: "#f59e0b" },
    { key: "unknown", label: "Non renseigné", value: data.locationCounts.unknown, color: "#94a3b8" }
  ];
  const circumference = 2 * Math.PI * 32;
  let offset = 0;
  const segments = parts.filter((part) => part.value > 0).map((part) => {
    const length = (part.value / total) * circumference;
    const segment = `<circle class="global-donut-seg" r="32" cx="60" cy="60" stroke="${part.color}" stroke-width="18" fill="none" stroke-dasharray="${length} ${circumference}" stroke-dashoffset="${-offset}"></circle>`;
    offset += length;
    return segment;
  }).join("");

  const legend = parts.map((part) => `
    <li class="global-legend-row">
      <span class="global-legend-dot global-legend-dot--${part.key}"></span>
      <span>${part.label}</span>
      <strong>${part.value}</strong>
      <small>${Math.round((part.value / total) * 100)} %</small>
    </li>`).join("");

  return `
    <article class="card global-donut-card">
      <h3>Répartition sur site / télétravail</h3>
      <div class="global-donut-body">
        <svg class="global-donut-svg" viewBox="0 0 120 120" role="img" aria-label="Répartition sur site vs télétravail">
          <circle r="32" cx="60" cy="60" stroke="var(--surface-2)" stroke-width="18" fill="none"></circle>
          ${segments}
          <text class="global-donut-total" x="60" y="58" text-anchor="middle">${total}</text>
          <text class="global-donut-caption" x="60" y="74" text-anchor="middle">jours travaillés</text>
        </svg>
        <ul class="global-donut-legend">${legend}</ul>
      </div>
    </article>`;
}

function renderGlobalTopDelays(data) {
  if (!data.topDelays.length) {
    return `
      <article class="card global-top-card">
        <h3>Top retards</h3>
        <p class="empty-state">Aucun retard sur la période. Toute l'équipe est ponctuelle.</p>
      </article>`;
  }
  const max = data.topDelays[0].totalDelay || 1;
  const rows = data.topDelays.map((item) => {
    const level = delaySeverityLevel(item.totalDelay);
    return `
    <li class="global-top-row delay-row-${level}">
      <div class="global-top-head">
        <span>${escapeHtml(item.name || profileById(item.userId)?.full_name || "Collaborateur")}</span>
        ${renderDelayBadge(item.totalDelay, item.occurrences)}
      </div>
      <div class="global-top-track">
        <span class="global-top-track-fill global-top-track-fill--${level}" ${pctProps({ w: Math.max(6, Math.round((item.totalDelay / max) * 100)) })}></span>
      </div>
      <small>${item.occurrences} jour${item.occurrences > 1 ? "s" : ""} en retard · moyenne ${Math.round(item.totalDelay / item.occurrences)} min/jour</small>
    </li>`;
  }).join("");
  return `
    <article class="card global-top-card">
      <div class="global-top-heading">
        <h3>Top retards</h3>
        <div class="delay-scale" aria-label="Indice de retard">
          <span class="delay-scale-item delay-scale-item--ok" title="0 min">Ok</span>
          <span class="delay-scale-item delay-scale-item--info" title="1 à 15 min">≤15</span>
          <span class="delay-scale-item delay-scale-item--warn" title="16 à 45 min">≤45</span>
          <span class="delay-scale-item delay-scale-item--high" title="46 à 120 min">≤120</span>
          <span class="delay-scale-item delay-scale-item--critical" title="Plus de 120 min">120+</span>
        </div>
      </div>
      <ul class="global-top-list">${rows}</ul>
    </article>`;
}

function renderGlobalDepartments(data) {
  if (!data.departmentRows.length) {
    return `<article class="card global-dept-card"><h3>Charge par département</h3><p class="empty-state">Aucun département à afficher.</p></article>`;
  }
  const max = data.departmentRows[0].workedMs || 1;
  const rows = data.departmentRows.map((entry) => `
    <li class="global-dept-row">
      <div class="global-dept-head">
        <span>${escapeHtml(entry.department)}</span>
        <strong>${(entry.workedMs / 3600000).toFixed(1)} h</strong>
      </div>
      <div class="global-dept-track">
        <span ${pctProps({ w: Math.max(6, Math.round((entry.workedMs / max) * 100)) })}></span>
      </div>
      <small>${entry.headcount} collaborateur${entry.headcount > 1 ? "s" : ""}</small>
    </li>`).join("");
  return `
    <article class="card global-dept-card">
      <h3>Charge par département</h3>
      <ul class="global-dept-list" tabindex="0" aria-label="Charge par département">${rows}</ul>
    </article>`;
}

function formatAbsPct(absHours, plannedHours) {
  const rate = plannedHours > 0 ? absHours / plannedHours : 0;
  return `${(Math.round(rate * 1000) / 10).toFixed(1)} %`;
}

function formatAbsHours(value) {
  return (Math.round((Number(value) || 0) * 10) / 10).toFixed(1);
}

const GLOBAL_ABSENCE_HEADERS = [
  "Matricule RH", "Cegid ID", "Nom & Prénom", "Dprmt", "Job Title",
  "%ABS M-1", "% ABS",
  "NB ABS JUST", "H ABS JUST", "NB ABS INJUST", "H ABS INJUSTE",
  "NB ABS DEPART", "H ABS DEPART", "NB ABS RETARD", "H ABS RETARD",
  "Nb Occ ABS YTD", "Nb Occ RETARD YTD"
];

function globalAbsenceSearchText(row) {
  return [row.matriculeRh, row.cegidId, row.name, row.department, row.jobTitle].join(" ");
}

function globalAbsenceCells(row) {
  return [
    row.matriculeRh || "—",
    row.cegidId || "—",
    row.name,
    row.department || "—",
    row.jobTitle || "—",
    formatAbsPct(row.absM1Hours, row.plannedM1Hours),
    formatAbsPct(row.absHours, row.plannedHours),
    row.nbJust,
    formatAbsHours(row.hJust),
    row.nbUnjust,
    formatAbsHours(row.hUnjust),
    row.nbEarly,
    formatAbsHours(row.hEarly),
    row.nbDelay,
    formatAbsHours(row.hDelay),
    row.occAbsYtd,
    row.occDelayYtd
  ];
}

function exportGlobalAbsenceCsv() {
  const data = buildGlobalDashboardData();
  const list = filterTableRows("global-abs", data.absenceRows || [], globalAbsenceSearchText);
  if (!list.length) {
    alert("Aucun collaborateur à exporter.");
    return;
  }
  const filename = `absences-retards_${data.range.start}_${data.range.end}.csv`;
  auditReportExport("export.global.absences", data.range, list.length, filename);
  downloadCsv(
    filename,
    GLOBAL_ABSENCE_HEADERS,
    list.map(globalAbsenceCells)
  );
}

function renderGlobalAbsenceTable(data) {
  const list = filterTableRows("global-abs", data.absenceRows || [], globalAbsenceSearchText);
  const exportButton = `<button type="button" id="export-global-absences" class="outline-button">Exporter CSV</button>`;
  if (!list.length && !tableSearchQuery("global-abs").trim()) {
    return `
      <article class="card global-abs-card" data-guide="global-abs">
        <div class="toolbar"><h3>Absences et retards</h3>${exportButton}</div>
        <p class="empty-state">Aucun collaborateur sur le périmètre.</p>
      </article>`;
  }
  const page = paginateList("global-abs", list, 10);
  const body = page.items.length ? page.items.map((row) => `
    <tr>
      ${globalAbsenceCells(row).map((cell, index) => `<td${index >= 5 ? ` class="is-num"` : ""}>${escapeHtml(cell)}</td>`).join("")}
    </tr>`).join("") : `<tr><td colspan="17" class="empty-cell">${searchMissText("global-abs", "Aucun collaborateur sur le périmètre.")}</td></tr>`;
  return `
    <article class="card global-abs-card" data-guide="global-abs">
      <div class="toolbar">
        <h3>Absences et retards</h3>
        ${exportButton}
      </div>
      ${tableSearchBar("global-abs", "Nom, prénom, Cegid ID, matricule RH")}
      <div class="table-wrap">
        <table class="data-table global-abs-table">
          <thead>
            <tr>
              <th>Matricule RH</th>
              <th>Cegid ID</th>
              <th>Nom &amp; Prénom</th>
              <th>Dprmt</th>
              <th>Job Title</th>
              <th class="is-num">%ABS M-1</th>
              <th class="is-num">% ABS</th>
              <th class="is-num">NB ABS JUST</th>
              <th class="is-num">H ABS JUST</th>
              <th class="is-num">NB ABS INJUST</th>
              <th class="is-num">H ABS INJUSTE</th>
              <th class="is-num">NB ABS DEPART</th>
              <th class="is-num">H ABS DEPART</th>
              <th class="is-num">NB ABS RETARD</th>
              <th class="is-num">H ABS RETARD</th>
              <th class="is-num">Nb Occ ABS YTD</th>
              <th class="is-num">Nb Occ RETARD YTD</th>
            </tr>
          </thead>
          <tbody>${body}</tbody>
        </table>
      </div>
      ${renderTablePager(page)}
    </article>`;
}

const ABSENCE_REPORT_GROUPS = [
  { codes: ["ABS INJUST", "ABS INJUSTIFIER", "ABS INJUSTIFIE", "ABS INJUSTIFIEE"], group: "Other" },
  { codes: ["ABS JUST", "ABS JUSTTIFIER", "ABS JUSTIFIER", "ABS JUSTIFIEE", "Absence justifiée"], group: "Sickness & WA" },
  { codes: ["Circoncision"], group: "Family event" },
  { codes: ["Conge_Maternite", "Conge Maternite", "Congé maternité"], group: "Maternity / Paternity" },
  { codes: ["Conges_Paternite", "Conges Paternite", "Congé paternité"], group: "Maternity / Paternity" },
  { codes: ["Congés_Payés", "Congés Payés", "Congés payés"], group: "Other" },
  { codes: ["Congés_Payés Responsable Département", "Congés Payés Responsable Département", "Congés payés responsable département"], group: "Other" },
  { codes: ["Congés_Payés_Management", "Congés Payés Management", "Congés payés management"], group: "Other" },
  { codes: ["Décès 2 Jours", "Décès — 2 jours"], group: "Family event" },
  { codes: ["Décès 3 Jours", "Décès — 3 jours"], group: "Family event" },
  { codes: ["DEPART", "Départ anticipé"], group: "Other" },
  { codes: ["Déplacement"], group: "Other" },
  { codes: ["Mariage salarié", "Mariage du salarié"], group: "Family event" },
  { codes: ["MISE A PIED", "Mise à pied"], group: "Other" },
  { codes: ["Opération conjoint / Enfant", "Opération du conjoint / enfant"], group: "Other" },
  { codes: ["Permission manager"], group: "Other" },
  { codes: ["Récupération"], group: "Other" },
  { codes: ["RETARD", "Retard"], group: "Other" },
  { codes: ["Sans_Solde", "Sans Solde", "Congé Sans Solde", "Congé sans solde"], group: "Other" },
  { codes: ["Télétravail"], group: "Other" },
  { codes: ["Congé maladie payé", "Congé maladie"], group: "Sickness & WA" }
];

const ABSENCE_REPORT_TYPE_OPTIONS = [
  { id: "CP", label: "CP · Congés payés" },
  { id: "TT", label: "TT · Télétravail" },
  { id: "RC", label: "RC · Récupération" },
  { id: "AJ", label: "AJ · Absence justifiée" },
  { id: "AI", label: "AI · Absence injustifiée" },
  { id: "RE", label: "RE · Retard" },
  { id: "DP", label: "DP · Départ" },
  { id: "MA", label: "MA · Maternité" },
  { id: "PA", label: "PA · Paternité" },
  { id: "SS", label: "SS · Sans solde" },
  { id: "DE", label: "DE · Déplacement" },
  { id: "MP", label: "MP · Mise à pied" },
  { id: "SP", label: "SP · Événement familial" }
];

const PLANNING_KIND_ABSENCE_TYPE = {
  CP: "Congés Payés",
  TT: "Télétravail",
  RC: "Récupération",
  AJ: "ABS JUSTTIFIER",
  AI: "ABS INJUSTIFIER",
  RE: "RETARD",
  DP: "DEPART",
  MA: "Conge Maternite",
  PA: "Conges Paternite",
  SS: "Congé Sans Solde",
  DE: "Déplacement",
  MP: "MISE A PIED",
  SP: "Décès 2 Jours"
};

function foldAbsenceReportKey(value) {
  return foldAbsenceText(value).replace(/[^a-z0-9]+/g, " ").trim();
}

function absenceReportGroup(type) {
  const needle = foldAbsenceReportKey(type);
  if (!needle) return "";
  let best = null;
  ABSENCE_REPORT_GROUPS.forEach((entry) => {
    entry.codes.forEach((code) => {
      const key = foldAbsenceReportKey(code);
      if (!key) return;
      if (needle === key || needle.includes(key)) {
        if (!best || key.length > best.length) best = { length: key.length, group: entry.group };
      }
    });
  });
  return best?.group || "";
}

function absenceReportTypeCode(type) {
  const folded = foldAbsenceReportKey(type);
  if (folded.includes("permission manager")) return "AJ";
  if (folded.includes("maladie")) return "AJ";
  return planningLeaveCode(type) || "";
}

function absenceGenderLabel(value) {
  const folded = String(value || "").trim().toLowerCase();
  if (!folded) return "—";
  if (["m", "mr", "male", "homme", "masculin", "h"].includes(folded)) return "Homme";
  if (["f", "mme", "female", "femme", "feminin", "féminin"].includes(folded)) return "Femme";
  return String(value).trim();
}

const ABSENCE_WORK_DAY_HOURS = 8;

function absenceHoursToDays(hours) {
  const amount = Number(hours) || 0;
  if (!(amount > 0)) return 0;
  return amount / ABSENCE_WORK_DAY_HOURS;
}

function absenceMinutesToDays(minutes) {
  return absenceHoursToDays((Number(minutes) || 0) / 60);
}

function formatAbsenceDuration(value) {
  const amount = Math.round((Number(value) || 0) * 100) / 100;
  return String(amount);
}

function absenceMonthLabel(dayKey) {
  const date = parseLocalDate(dayKey);
  if (!date || Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("fr-FR", { month: "long" });
}

function normalizeAbsenteeismScope(value) {
  const id = String(value || "all").toLowerCase();
  if (id === "bu") return "bu";
  if (id === "person" || id === "collaborateur") return "person";
  if (id === "team" || id === "equipe" || id === "équipe") return "team";
  if (id === "role" || id === "rôle") return "role";
  return "all";
}

function ensureAbsenteeismFilters() {
  const filters = absenteeismFilters || {};
  absenteeismFilters = {
    scope: normalizeAbsenteeismScope(filters.scope),
    bus: normalizeGlobalIdList(filters.bus, filters.bu),
    managerIds: normalizeGlobalIdList(filters.managerIds, filters.managerId),
    personIds: normalizeGlobalIdList(filters.personIds, filters.personId),
    roles: normalizeGlobalIdList(filters.roles, filters.role).map((item) => item.toLowerCase()),
    scopeMenuOpen: Boolean(filters.scopeMenuOpen),
    group: String(filters.group || ""),
    types: Array.isArray(filters.types) ? filters.types.map((item) => String(item || "")).filter(Boolean) : [],
    typeMenuOpen: Boolean(filters.typeMenuOpen)
  };
  return absenteeismFilters;
}

function absenteeismBuOptions() {
  return [...new Set(getGlobalPoolProfiles().map((profile) => String(profile.division_name || "").trim()).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, "fr"));
}

function fillAbsenteeismScopeSelection(scope = ensureAbsenteeismFilters().scope) {
  const filters = ensureAbsenteeismFilters();
  if (scope === "bu") filters.bus = absenteeismBuOptions();
  else if (scope === "person") filters.personIds = globalCollaboratorOptions().map((profile) => profile.id);
  else if (scope === "team") filters.managerIds = globalTeamManagerOptions().map((profile) => profile.id);
  else if (scope === "role") filters.roles = globalRoleOptions().map((item) => item.id);
}

function absenteeismScopeHasSelection() {
  const filters = ensureAbsenteeismFilters();
  if (filters.scope === "bu") return filters.bus.length > 0;
  if (filters.scope === "person") return filters.personIds.length > 0;
  if (filters.scope === "team") return filters.managerIds.length > 0;
  if (filters.scope === "role") return filters.roles.length > 0;
  return true;
}

function absenteeismScopeLabel() {
  const filters = ensureAbsenteeismFilters();
  if (filters.scope === "bu") {
    if (!filters.bus.length) return "BU";
    return filters.bus.length === 1 ? `BU · ${filters.bus[0]}` : `${filters.bus.length} BU`;
  }
  if (filters.scope === "person") {
    const names = filters.personIds.map((id) => profileById(id)?.full_name).filter(Boolean);
    if (!names.length) return "collaborateur";
    return names.length === 1 ? `collaborateur · ${names[0]}` : `${names.length} collaborateurs`;
  }
  if (filters.scope === "team") {
    const names = filters.managerIds.map((id) => profileById(id)?.full_name).filter(Boolean);
    if (!names.length) return "équipe";
    return names.length === 1 ? `équipe de ${names[0]}` : `${names.length} équipes`;
  }
  if (filters.scope === "role") {
    if (!filters.roles.length) return "rôle";
    return filters.roles.length === 1 ? `rôle · ${globalRoleLabel(filters.roles[0])}` : `${filters.roles.length} rôles`;
  }
  return "vue globale";
}

function absenteeismScopeMultiLabel(scope = ensureAbsenteeismFilters().scope) {
  const filters = ensureAbsenteeismFilters();
  if (scope === "bu") {
    const total = absenteeismBuOptions().length;
    if (!filters.bus.length) return "Choisir des BU";
    if (filters.bus.length === total) return "Toutes les BU";
    if (filters.bus.length === 1) return filters.bus[0];
    return `${filters.bus.length} BU`;
  }
  if (scope === "person") {
    const total = globalCollaboratorOptions().length;
    if (!filters.personIds.length) return "Choisir des collaborateurs";
    if (filters.personIds.length === total) return "Tous les collaborateurs";
    if (filters.personIds.length === 1) return profileById(filters.personIds[0])?.full_name || "1 collaborateur";
    return `${filters.personIds.length} collaborateurs`;
  }
  if (scope === "team") {
    const total = globalTeamManagerOptions().length;
    if (!filters.managerIds.length) return "Choisir des équipes";
    if (filters.managerIds.length === total) return "Toutes les équipes";
    if (filters.managerIds.length === 1) return profileById(filters.managerIds[0])?.full_name || "1 équipe";
    return `${filters.managerIds.length} équipes`;
  }
  if (scope === "role") {
    const total = globalRoleOptions().length;
    if (!filters.roles.length) return "Choisir des rôles";
    if (filters.roles.length === total) return "Tous les rôles";
    if (filters.roles.length === 1) return globalRoleLabel(filters.roles[0]);
    return `${filters.roles.length} rôles`;
  }
  return "";
}

function renderAbsenteeismScopeMultiFilter() {
  const filters = ensureAbsenteeismFilters();
  const scope = filters.scope;
  if (scope === "all") return "";
  const open = Boolean(filters.scopeMenuOpen);
  const title = scope === "bu" ? "BU" : scope === "person" ? "Collaborateur" : scope === "team" ? "Équipe" : "Rôle";
  const name = scope === "bu" ? "absBus" : scope === "person" ? "absPersonIds" : scope === "team" ? "absManagerIds" : "absRoles";
  const selected = new Set(scope === "bu" ? filters.bus : scope === "person" ? filters.personIds : scope === "team" ? filters.managerIds : filters.roles);
  const options = scope === "bu"
    ? absenteeismBuOptions().map((item) => ({ id: item, label: item }))
    : scope === "person"
      ? globalCollaboratorOptions().map((profile) => ({ id: profile.id, label: profile.full_name || "Sans nom" }))
      : scope === "team"
        ? globalTeamManagerOptions().map((profile) => ({ id: profile.id, label: profile.full_name || "Sans nom" }))
        : globalRoleOptions().map((item) => ({ id: item.id, label: `${item.label} (${item.count})` }));
  return `
    <label class="planning-dept-filter">
      ${title}
      <div class="hr-dropdown planning-dept-dropdown${open ? " is-open" : ""}" data-abs-scope-dropdown>
        <button type="button" class="hr-dropdown__toggle" data-abs-scope-toggle aria-expanded="${open ? "true" : "false"}" aria-haspopup="listbox">
          <span>${escapeHtml(absenteeismScopeMultiLabel(scope))}</span>
        </button>
        <div class="hr-dropdown__menu" role="listbox" aria-multiselectable="true">
          ${options.length ? `${renderMultiSelectAll(options.filter((item) => selected.has(item.id)).length, options.length)}${options.map((item) => `
            <label>
              <input type="checkbox" name="${name}" value="${escapeHtml(item.id)}"${selected.has(item.id) ? " checked" : ""}>
              <span>${escapeHtml(item.label)}</span>
            </label>`).join("")}` : `<p class="hierarchy-meta">Aucune valeur dans cette vacation</p>`}
        </div>
      </div>
    </label>`;
}

function absenteeismPlannedHours(profile, dayKey) {
  return absenceRatePlannedHours(profile, dayKey) || Number(getActiveShift(profile, dayKey).plannedHours || 8) || 8;
}

function absenceLeaveDurationInRange(profile, item, range) {
  const start = leaveDateKey(item.start || item.start_date);
  const end = leaveDateKey(item.end || item.end_date || item.start || item.start_date) || start;
  if (!start) return 0;
  const covered = leaveCoveredDayKeys(item, null);
  const overlap = leaveCoveredDayKeys(item, range);
  if (!overlap.length) return 0;
  const unit = String(item.unit || "").toLowerCase();
  const half = String(item.halfDay || item.half_day || "").trim();
  if (leaveUnitIsHours(item) || absenceReportTypeCode(item.type) === "RE" || absenceReportTypeCode(item.type) === "DP") {
    const hours = Number(item.hours) > 0 ? Number(item.hours) : edsLeaveHours(item);
    const share = covered.length ? overlap.length / covered.length : 1;
    return absenceHoursToDays(hours * share);
  }
  if (unit === "half" || half) return overlap.includes(start) || overlap.includes(end) ? 0.5 : 0;
  const fullyInside = start >= range.start && end <= range.end;
  if (fullyInside && Number(item.days) > 0) return Number(item.days);
  const working = overlap.filter((dayKey) => isWorkingDayKey(dayKey, profile) && profileActiveOnDay(profile, dayKey));
  if (working.length) return working.length;
  return Number(item.days) > 0 ? Number(item.days) : overlap.length;
}

function leaveOverlapsRange(item, range) {
  const start = leaveDateKey(item.start || item.start_date);
  const end = leaveDateKey(item.end || item.end_date || item.start || item.start_date) || start;
  return Boolean(start && end && start <= range.end && end >= range.start);
}

function absenteeismPersonFields(profile) {
  const manager = profileById(profile.manager_id);
  return {
    userId: profile.id,
    name: profile.full_name || "Collaborateur",
    personalId: getProfileMatricule(profile.id) || profile.matricule || "—",
    company: profile.org_unit_name || "—",
    location: profile.city || "—",
    bu: profile.division_name || "—",
    subBu: profile.subdivision_name || "—",
    job: profile.job_title || "—",
    profile: profile.job_profile || profile.job_family || globalRoleLabel(globalProfileRole(profile)) || "—",
    gender: absenceGenderLabel(profile.gender),
    genderKey: String(profile.gender || "").trim(),
    managerId: profile.manager_id || "",
    managerName: manager?.full_name || "",
    role: globalProfileRole(profile),
    jobTitle: profile.job_title || ""
  };
}

function makeAbsenteeismRow(profile, payload) {
  const start = payload.start;
  return {
    ...absenteeismPersonFields(profile),
    year: String(start || "").slice(0, 4) || "—",
    month: absenceMonthLabel(start),
    workedDays: 0,
    start,
    end: payload.end || start,
    type: payload.type,
    typeCode: absenceReportTypeCode(payload.type),
    group: absenceReportGroup(payload.type) || "—",
    duration: Math.round((Number(payload.duration) || 0) * 100) / 100,
    source: payload.source || "leave"
  };
}

function countAbsenteeismWorkedDays(profile, range, dailyRows) {
  return (dailyRows || []).filter((row) => (
    row.userId === profile.id
    && row.dayKey >= range.start
    && row.dayKey <= range.end
    && row.hasStarted
    && profileActiveOnDay(profile, row.dayKey)
  )).length;
}

function getAbsenteeismProfiles() {
  const filters = ensureAbsenteeismFilters();
  let profiles = getGlobalPoolProfiles();
  if (filters.scope === "bu") {
    const selected = new Set(filters.bus);
    profiles = selected.size ? profiles.filter((profile) => selected.has(String(profile.division_name || ""))) : [];
  } else if (filters.scope === "person") {
    const selected = new Set(filters.personIds);
    profiles = selected.size ? profiles.filter((profile) => selected.has(profile.id)) : [];
  } else if (filters.scope === "team") {
    const selected = new Set(filters.managerIds);
    profiles = selected.size
      ? profiles.filter((profile) => selected.has(profile.id) || selected.has(profile.manager_id))
      : [];
  } else if (filters.scope === "role") {
    const selected = new Set(filters.roles);
    profiles = selected.size ? profiles.filter((profile) => selected.has(globalProfileRole(profile))) : [];
  }
  return profiles;
}

function absenteeismFilterOptions() {
  return {
    groups: ["Other", "Sickness & WA", "Family event", "Maternity / Paternity"]
  };
}

function buildAbsenteeismRows(profiles, range) {
  const leavesByUser = indexLeavesByUser(collectApprovedLeaves());
  const dailyRows = summarizeTeamPunchesByDay(appData.teamPunches || [], range.start, range.end);
  const dailyMap = indexDailyPunches(dailyRows);
  const dailyByUser = new Map();
  dailyRows.forEach((row) => {
    const list = dailyByUser.get(row.userId) || [];
    list.push(row);
    dailyByUser.set(row.userId, list);
  });
  const rows = [];
  const covered = new Set();

  (profiles || []).forEach((profile) => {
    (leavesByUser.get(profile.id) || []).forEach((item) => {
      if (!leaveOverlapsRange(item, range)) return;
      const duration = absenceLeaveDurationInRange(profile, item, range);
      if (!(duration > 0)) return;
      const start = leaveDateKey(item.start || item.start_date);
      const end = leaveDateKey(item.end || item.end_date || start) || start;
      const clippedStart = start < range.start ? range.start : start;
      const clippedEnd = end > range.end ? range.end : end;
      rows.push(makeAbsenteeismRow(profile, {
        start: clippedStart,
        end: clippedEnd,
        type: item.type || item.leave_type || "Absence",
        duration,
        source: "leave"
      }));
      leaveCoveredDayKeys(item, range).forEach((dayKey) => {
        covered.add(`${profile.id}|${dayKey}|${absenceReportTypeCode(item.type) || foldAbsenceReportKey(item.type)}`);
      });
    });

    const cursor = parseLocalDate(range.start);
    const last = parseLocalDate(range.end);
    if (Number.isNaN(cursor.getTime()) || Number.isNaN(last.getTime())) return;
    while (cursor <= last) {
      const dayKey = toDateKey(cursor);
      cursor.setDate(cursor.getDate() + 1);
      if (!profileActiveOnDay(profile, dayKey)) continue;
      const dayLeaves = leavesForIndexedDay(leavesByUser, profile.id, dayKey);
      const dayRow = dailyMap.get(`${profile.id}|${dayKey}`) || null;
      const slots = planningDaySlots(profile.id, dayKey);
      const planned = absenteeismPlannedHours(profile, dayKey);

      slots.forEach((slot) => {
        const kind = String(slot.kind || "").toUpperCase();
        const type = PLANNING_KIND_ABSENCE_TYPE[kind];
        if (!type) return;
        const key = `${profile.id}|${dayKey}|${kind}`;
        if (covered.has(key)) return;
        if (dayLeaves.some((item) => absenceReportTypeCode(item.type) === kind)) return;
        const hours = kind === "DP"
          ? planningDepartGapHours(slot, profile, dayKey)
          : (Number(slot.hours) || ABSENCE_WORK_DAY_HOURS);
        if (kind === "DP" && !(hours > 0)) return;
        const duration = Math.min(1, absenceHoursToDays(hours) || 1);
        rows.push(makeAbsenteeismRow(profile, { start: dayKey, end: dayKey, type, duration, source: "planning" }));
        covered.add(key);
      });

      const hasRetard = dayLeaves.some((item) => absenceReportTypeCode(item.type) === "RE") || covered.has(`${profile.id}|${dayKey}|RE`);
      const hasDepart = dayLeaves.some((item) => absenceReportTypeCode(item.type) === "DP") || covered.has(`${profile.id}|${dayKey}|DP`);
      if (dayRow && !hasRetard) {
        const stats = analyzeWorkedDay(dayRow, profile);
        if (stats.delayMin > 0 && planned > 0) {
          rows.push(makeAbsenteeismRow(profile, {
            start: dayKey,
            end: dayKey,
            type: "RETARD",
            duration: absenceMinutesToDays(stats.delayMin),
            source: "punch"
          }));
        }
      }
      if (dayRow && !hasDepart) {
        const earlyMin = earlyLeaveMinutes(dayRow, profile);
        if (earlyMin > 0 && planned > 0) {
          rows.push(makeAbsenteeismRow(profile, {
            start: dayKey,
            end: dayKey,
            type: "DEPART",
            duration: absenceMinutesToDays(earlyMin),
            source: "punch"
          }));
        }
      }
      const hasUnjust = dayLeaves.some((item) => absenceReportTypeCode(item.type) === "AI") || covered.has(`${profile.id}|${dayKey}|AI`);
      if (!hasUnjust && isUnjustifiedAbsenceDay(profile, dayKey, { dayRow, dayLeaves, slots })) {
        rows.push(makeAbsenteeismRow(profile, {
          start: dayKey,
          end: dayKey,
          type: "ABS INJUSTIFIER",
          duration: 1,
          source: "punch"
        }));
      }
    }
  });

  const worked = new Map();
  (profiles || []).forEach((profile) => {
    worked.set(profile.id, countAbsenteeismWorkedDays(profile, range, dailyByUser.get(profile.id) || []));
  });
  return rows
    .map((row) => ({ ...row, workedDays: worked.get(row.userId) || 0 }))
    .sort((a, b) => String(b.start).localeCompare(String(a.start)) || String(a.name).localeCompare(String(b.name), "fr"));
}

function filterAbsenteeismRows(rows) {
  const filters = ensureAbsenteeismFilters();
  return (rows || []).filter((row) => {
    if (filters.group && row.group !== filters.group) return false;
    if (filters.types.length) {
      const hit = filters.types.includes(row.typeCode) || filters.types.includes(foldAbsenceReportKey(row.type));
      if (!hit) return false;
    }
    return true;
  });
}

function buildAbsenteeismData() {
  const memoKey = globalReportMemoKey();
  if (absenteeismMemo.key === memoKey && absenteeismMemo.data) return absenteeismMemo.data;
  const range = getGlobalFilterRange();
  const pool = getGlobalPoolProfiles();
  const profiles = getAbsenteeismProfiles();
  const allRows = buildAbsenteeismRows(profiles, range);
  const rows = filterAbsenteeismRows(allRows);
  const duration = rows.reduce((sum, row) => sum + (Number(row.duration) || 0), 0);
  const people = new Set(rows.map((row) => row.userId));
  const byGroup = {
    Other: 0,
    "Sickness & WA": 0,
    "Family event": 0,
    "Maternity / Paternity": 0
  };
  rows.forEach((row) => {
    if (byGroup[row.group] != null) byGroup[row.group] += Number(row.duration) || 0;
  });
  const data = {
    range,
    profiles,
    rows,
    allRows,
    options: absenteeismFilterOptions(pool),
    kpis: {
      occurrences: rows.length,
      duration,
      people: people.size,
      delays: rows.filter((row) => row.typeCode === "RE").length,
      telework: rows.filter((row) => row.typeCode === "TT").length,
      byGroup
    }
  };
  absenteeismMemo = { key: memoKey, data };
  return data;
}

function absenteeismTypeFilterLabel() {
  const selected = ensureAbsenteeismFilters().types;
  if (!selected.length || selected.length === ABSENCE_REPORT_TYPE_OPTIONS.length) return "Tous les types";
  return selected.map((id) => ABSENCE_REPORT_TYPE_OPTIONS.find((item) => item.id === id)?.label || id).join(", ");
}

function absenteeismTypeChecked(id, types = ensureAbsenteeismFilters().types) {
  return !types.length || types.includes(id);
}

function absenteeismSelectedTypes(root) {
  const checked = [...(root?.querySelectorAll('input[name="absence-type"]:checked') || [])].map((input) => input.value);
  if (!checked.length || checked.length === ABSENCE_REPORT_TYPE_OPTIONS.length) return [];
  return checked;
}

function renderAbsenteeismTypeFilter() {
  const filters = ensureAbsenteeismFilters();
  const open = Boolean(filters.typeMenuOpen);
  return `
    <label class="planning-dept-filter">
      Type d'absence
      <div class="hr-dropdown planning-dept-dropdown${open ? " is-open" : ""}" data-abs-type-dropdown>
        <button type="button" class="hr-dropdown__toggle" data-abs-type-toggle aria-expanded="${open ? "true" : "false"}" aria-haspopup="listbox">
          <span>${escapeHtml(absenteeismTypeFilterLabel())}</span>
        </button>
        <div class="hr-dropdown__menu" role="listbox" aria-multiselectable="true">
          ${renderMultiSelectAll(filters.types.length ? filters.types.length : ABSENCE_REPORT_TYPE_OPTIONS.length, ABSENCE_REPORT_TYPE_OPTIONS.length)}
          ${ABSENCE_REPORT_TYPE_OPTIONS.map((item) => `
            <label>
              <input type="checkbox" name="absence-type" value="${escapeHtml(item.id)}"${absenteeismTypeChecked(item.id, filters.types) ? " checked" : ""}>
              <span>${escapeHtml(item.label)}</span>
            </label>`).join("")}
        </div>
      </div>
    </label>`;
}

function renderAbsenteeismKpis(data) {
  const kpis = data.kpis || {};
  const cards = [
    { label: "Occurrences", value: String(kpis.occurrences || 0), sub: "Absences sur la période", tone: "primary" },
    { label: "Durée totale", value: formatAbsenceDuration(kpis.duration || 0), sub: "En jours (8 h = 1 journée)", tone: "accent" },
    { label: "Collaborateurs", value: String(kpis.people || 0), sub: "Personnes concernées", tone: "" },
    { label: "Retards", value: String(kpis.delays || 0), sub: "Occurrences RETARD", tone: "warning" },
    { label: "Télétravail", value: String(kpis.telework || 0), sub: "Occurrences TT", tone: "" },
    { label: "Sickness & WA", value: formatAbsenceDuration(kpis.byGroup?.["Sickness & WA"] || 0), sub: "Durée du groupe", tone: "" },
    { label: "Family event", value: formatAbsenceDuration(kpis.byGroup?.["Family event"] || 0), sub: "Durée du groupe", tone: "" },
    { label: "Other", value: formatAbsenceDuration(kpis.byGroup?.Other || 0), sub: "Durée du groupe", tone: "" }
  ];
  return `
    <div class="global-kpi-grid absenteeism-kpi-grid" data-guide="absenteeism-kpi">
      ${cards.map((card) => `
        <article class="global-kpi-card${card.tone ? ` global-kpi-card--${card.tone}` : ""}">
          <span class="global-kpi-label">${escapeHtml(card.label)}</span>
          <strong class="global-kpi-value">${escapeHtml(card.value)}</strong>
          <small class="global-kpi-sub">${escapeHtml(card.sub)}</small>
        </article>`).join("")}
    </div>`;
}

const ABSENTEEISM_HEADERS = [
  "Nom de l'utilisateur", "Année", "Mois", "Personal ID", "Company", "Localisation",
  "BU", "Sub BU", "Job", "Profile", "Gender", "Nombre de jours travaillés",
  "Date de début", "Date de fin", "Type d'absence", "Groupe absence", "Durée d'absence"
];

function absenteeismCells(row) {
  return [
    row.name,
    row.year,
    row.month,
    row.personalId,
    row.company,
    row.location,
    row.bu,
    row.subBu,
    row.job,
    row.profile,
    row.gender,
    row.workedDays,
    formatDateKeyFr(row.start) || row.start,
    formatDateKeyFr(row.end) || row.end,
    row.type,
    row.group,
    formatAbsenceDuration(row.duration)
  ];
}

function exportAbsenteeismCsv() {
  const data = buildAbsenteeismData();
  const list = filterTableRows("global-absenteeism", data.rows || [], (row) => [
    row.name, row.personalId, row.bu, row.subBu, row.job, row.type, row.group
  ].join(" "));
  if (!list.length) {
    alert("Aucune absence à exporter.");
    return;
  }
  const filename = `absenteisme_${data.range.start}_${data.range.end}.csv`;
  auditReportExport("export.global.absenteeism", data.range, list.length, filename);
  downloadCsv(
    filename,
    ABSENTEEISM_HEADERS,
    list.map(absenteeismCells)
  );
}

function renderAbsenteeismTable(data) {
  const list = filterTableRows("global-absenteeism", data.rows || [], (row) => [
    row.name, row.personalId, row.bu, row.subBu, row.job, row.type, row.group
  ].join(" "));
  const exportButton = `<button type="button" id="export-absenteeism" class="outline-button">Exporter CSV</button>`;
  if (!list.length && !tableSearchQuery("global-absenteeism").trim()) {
    return `
      <article class="card global-abs-card absenteeism-card" data-guide="absenteeism-table">
        <div class="toolbar"><h3>Absentéisme</h3>${exportButton}</div>
        <p class="empty-state">Aucune absence sur le périmètre filtré.</p>
      </article>`;
  }
  const page = paginateList("global-absenteeism", list, 20);
  const body = page.items.length ? page.items.map((row) => `
    <tr>
      ${absenteeismCells(row).map((cell, index) => `<td${index === 11 || index === 16 ? ` class="is-num"` : ""}>${escapeHtml(cell)}</td>`).join("")}
    </tr>`).join("") : `<tr><td colspan="17" class="empty-cell">${searchMissText("global-absenteeism", "Aucune absence sur le périmètre filtré.")}</td></tr>`;
  return `
    <article class="card global-abs-card absenteeism-card" data-guide="absenteeism-table">
      <div class="toolbar">
        <h3>Absentéisme</h3>
        ${exportButton}
      </div>
      ${tableSearchBar("global-absenteeism", "Nom, matricule, BU, type")}
      <div class="table-wrap">
        <table class="data-table global-abs-table absenteeism-table">
          <thead>
            <tr>${ABSENTEEISM_HEADERS.map((label, index) => `<th${index === 11 || index === 16 ? ` class="is-num"` : ""}>${escapeHtml(label)}</th>`).join("")}</tr>
          </thead>
          <tbody>${body}</tbody>
        </table>
      </div>
      ${renderTablePager(page)}
    </article>`;
}

function renderAbsenteeismPanel(data = buildAbsenteeismData()) {
  const filters = ensureAbsenteeismFilters();
  const global = ensureGlobalFilters();
  const options = data.options;
  const scope = filters.scope;
  const deptOptions = typeof planningDeptOptions === "function" ? planningDeptOptions() : PLANNING_DEPTS;
  const scopeReady = absenteeismScopeHasSelection();
  return `
    <details class="collapse-panel page-spacer"${isFilterPanelOpen("global") ? " open" : ""} data-filter-panel="global" data-guide="absenteeism-filters">
      <summary>Filtres</summary>
      <form id="absenteeism-filter" class="feature-form team-punches-filter collapse-panel-form">
        <div class="form-row global-filter-fields">
          <label>
            Vacation
            <select id="absenteeism-dept" name="dept">
              ${deptOptions.map((item) => `<option value="${item.id}"${item.id === (global.dept || "all") ? " selected" : ""}>${escapeHtml(item.label)}</option>`).join("")}
            </select>
          </label>
          <label>
            Périmètre
            <select id="absenteeism-scope" name="scope">
              <option value="all"${scope === "all" ? " selected" : ""}>Vue globale</option>
              <option value="bu"${scope === "bu" ? " selected" : ""}>BU</option>
              <option value="team"${scope === "team" ? " selected" : ""}>Équipe</option>
              <option value="person"${scope === "person" ? " selected" : ""}>Collaborateur</option>
              <option value="role"${scope === "role" ? " selected" : ""}>Rôle</option>
            </select>
          </label>
          ${renderAbsenteeismScopeMultiFilter()}
          <label>
            Groupe absence
            <select id="absenteeism-group" name="group">
              <option value="">Tous les groupes</option>
              ${options.groups.map((item) => `<option value="${escapeHtml(item)}"${item === filters.group ? " selected" : ""}>${escapeHtml(item)}</option>`).join("")}
            </select>
          </label>
          ${renderAbsenteeismTypeFilter()}
          <label>
            Du
            <input type="date" name="start" value="${escapeHtml(data.range.start)}" required>
          </label>
          <label>
            Au
            <input type="date" name="end" value="${escapeHtml(data.range.end)}" required>
          </label>
        </div>
        <div class="team-punches-actions">
          <button type="submit" class="primary">Actualiser</button>
        </div>
      </form>
    </details>
    ${scope !== "all" && !scopeReady
      ? `<article class="card"><p class="empty-state">Choisissez au moins une valeur dans la liste pour afficher l'absentéisme.</p></article>`
      : `${renderAbsenteeismKpis(data)}
    ${renderAbsenteeismTable(data)}`}`;
}

/* globalPage() moved to pages/global.js */

function pageContent() {
  if (appData.loading) {
    return `<div class="boot-message"><span class="loader" aria-hidden="true"></span>Chargement des données...</div>`;
  }
  if (appData.error) {
    return `
      <article class="card error-card">
        <p class="error-message">${escapeHtml(appData.error)}</p>
        <button type="button" id="retry-load" class="primary">Réessayer</button>
      </article>`;
  }
  const registry = (window.Humana && window.Humana.pages) || {};
  const renderer = registry[currentPage];
  if (typeof renderer !== "function") {
    const wanted = currentPage;
    if (!pageModulePromises[`${wanted}:render`]) {
      pageModulePromises[`${wanted}:render`] = ensurePageModule(wanted)
        .then(() => {
          if (currentPage !== wanted) return;
          if (typeof window.Humana?.pages?.[wanted] === "function") {
            renderApp();
            return;
          }
          window.location.href = pageHref(wanted);
        })
        .catch(() => {
          window.location.href = pageHref(wanted);
        });
    }
    return `<div class="boot-message"><span class="loader" aria-hidden="true"></span>Chargement de la page...</div>`;
  }
  return renderer();
}

function isJwtClockError(error) {
  const message = (error?.message || error?.details || String(error || "")).toLowerCase();
  return message.includes("jwt issued at future") || message.includes("issued at future");
}

function formatAppError(error) {
  const message = `${error?.message || ""} ${error?.details || ""} ${error?.hint || ""} ${error?.code || ""}`.toLowerCase();
  if (isJwtClockError(error)) {
    return "Synchronisation de la session en cours. Cliquez sur Réessayer ou attendez quelques secondes. Vérifiez également que l'heure de votre ordinateur est correcte.";
  }
  if (message.includes("unexpected token") || message.includes("<!doctype") || message.includes("page html")) {
    return "L'enregistrement n'a pas atteint l'API. Sur le VPS : docker compose up -d --build api && docker compose up -d caddy";
  }
  if (message.includes("work_location") || message.includes("work_status") || (message.includes("column") && message.includes("time_punches")) || message.includes("pgrst204")) {
    return "Le pointage n'a pas pu enregistrer un champ optionnel. Rechargez la page (Ctrl+F5) puis réessayez : l'arrivée s'enregistre sans ces colonnes.";
  }
  if (JOURNAL_META_FIELDS.some((field) => message.includes(field))) {
    return "Colonnes du Journal absentes. Redémarrez l'API pour appliquer les migrations, puis refaites un pointage d'entrée.";
  }
  if (message.includes("not-null") || message.includes("not null")) {
    return "Une case vide n'est pas acceptée par la base. Rechargez la page, puis enregistrez à nouveau.";
  }
  if (message.includes("does not exist")) {
    return "Schéma de base incomplet. Redémarrez l'API pour appliquer les migrations.";
  }
  if (message.includes("bucket") || message.includes("storage")) {
    return "Stockage documents indisponible. Vérifiez le volume Docker storage et redémarrez l'API.";
  }
  if (message.includes("salary_advance_requests")) {
    return "Avances sur salaire indisponibles. Redémarrez l'API pour appliquer les migrations.";
  }
  if (message.includes("punch_corrections") || message.includes("overtime_requests") || message.includes("activity_entries") || message.includes("shift_code") || message.includes("workflow_step")) {
    return "Module de gestion des temps incomplet. Redémarrez l'API pour appliquer les migrations.";
  }
  if (message.includes("permission") || message.includes("policy") || message.includes("row-level")) {
    if (message.includes("leave_requests")) {
      return "Accès au calendrier des congés de l'équipe refusé.";
    }
    if (message.includes("time_punches")) {
      return "Accès refusé aux pointages de l'équipe.";
    }
    return "Accès refusé aux pointages de l'équipe.";
  }
  if (message.includes("hr_alerts") || message.includes("process_auto_clock_outs") || message.includes("notify_auto_clock_out")) {
    return "Alertes RH indisponibles. Redémarrez l'API pour appliquer les migrations.";
  }
  if (message.includes("app_settings")) {
    return "Réglages studio indisponibles. Redémarrez l'API pour appliquer les migrations.";
  }
  if (message.includes("pending_invites") && message.includes("check")) {
    return "Rôle créateur non autorisé dans les invitations.";
  }
  return error?.message || "Impossible de charger les données.";
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withTimeout(promise, ms, label = "Requête") {
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      setTimeout(() => reject(new Error(`${label} trop longue. Réessayez.`)), ms);
    })
  ]);
}

async function syncSessionAfterLogin() {
  if (!supabaseClient) return;
  if (!window.__pendingAuthSession) return;
  try {
    await withTimeout(supabaseClient.auth.refreshSession(), 6000, "Connexion");
  } catch {
    // On continue avec la session existante si le refresh echoue ou expire.
  }
}

async function withSupabaseRetry(action, attempts = 4) {
  let lastError = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await action();
    } catch (error) {
      lastError = error;
      if (!isJwtClockError(error) || attempt === attempts - 1) throw error;
      await supabaseClient.auth.refreshSession().catch(() => {});
      await wait(1000 * (attempt + 1));
    }
  }
  throw lastError;
}

async function ensureProfile() {
  if (!usesDatabase()) return;

  const user = session.user;
  const metadata = user.user_metadata || {};
  const payload = {
    id: user.id,
    email: user.email || "",
    full_name: metadata.full_name || metadata.name || user.email?.split("@")[0] || "Collaborateur"
  };

  await withSupabaseRetry(async () => {
    const existingRes = await supabaseClient
      .from("profiles")
      .select("*")
      .eq("id", user.id)
      .maybeSingle();
    if (existingRes.error) throw existingRes.error;
    const existing = existingRes.data;
    if (
      existing
      && existing.email === payload.email
      && existing.full_name === payload.full_name
    ) {
      appData.profile = existing;
    } else {
    const { data, error } = await supabaseClient
      .from("profiles")
      .upsert(payload, { onConflict: "id" })
      .select()
      .single();
    if (error) throw error;
    appData.profile = data;
    }
    if (profileAccessClosed(appData.profile)) {
      await supabaseClient.auth.signOut().catch(() => {});
      window.location.href = loginHref();
      return;
    }
    if (window.__humanaInviteApplied) return;
    const { error: inviteError } = await supabaseClient.rpc("apply_pending_invite", {
      user_id: user.id,
      user_email: user.email || ""
    });
    if (inviteError && !inviteError.message.includes("does not exist")) {
      console.warn("apply_pending_invite:", inviteError.message);
    }
    window.__humanaInviteApplied = true;
  });
}

function mergeOrgProfiles(directoryRows, detailedRows) {
  const byId = new Map();
  (directoryRows || []).forEach((row) => {
    if (!row?.id) return;
    byId.set(row.id, { ...row });
  });
  (detailedRows || []).forEach((row) => {
    if (!row?.id) return;
    byId.set(row.id, { ...(byId.get(row.id) || {}), ...row });
  });
  return [...byId.values()].sort((left, right) =>
    String(left.full_name || "").localeCompare(String(right.full_name || ""), "fr")
  );
}

async function fetchOrgDirectoryRows() {
  let fields = PROFILE_DIRECTORY_FIELDS.slice();
  let directoryRes = await supabaseClient
    .from("profiles_directory")
    .select(fields.join(","))
    .order("full_name");
  for (const optional of ["holiday_calendar", "vacation_codes", "tabs_unlocked", "left_at", "employment_status", "left_reason", "division_name", "subdivision_name", "job_family", "job_profile"]) {
    if (directoryRes.error && errorMentionsAny(directoryRes.error, [optional])) {
      fields = fields.filter((field) => field !== optional);
    directoryRes = await supabaseClient
      .from("profiles_directory")
        .select(fields.join(","))
      .order("full_name");
    }
  }
  if (!directoryRes.error) return directoryRes.data || [];
  if (isMissingDbObjectError(directoryRes.error)) {
    const fallback = await supabaseClient.from("profiles").select(fields.join(",")).order("full_name");
    if (!fallback.error) return fallback.data || [];
    throw fallback.error;
  }
  throw directoryRes.error;
}

const PAGE_COLLECTIONS = {
  home: ["punches", "events", "hrAlerts"],
  pointeuse: ["punches", "gta"],
  leave: ["org", "leave", "teamLeave"],
  attestations: ["attestations", "documents"],
  documents: ["documents"],
  events: ["events", "birthdays"],
  hierarchy: ["org"],
  presence: ["org", "directorBoard"],
  admin: ["orgFull", "invites"],
  creator: ["settings"],
  journal: ["org", "journal"],
  "team-punches": ["org", "teamPunches", "gta", "planningEntries"],
  reports: ["orgFull", "leave", "teamLeave", "teamPunches", "planningEntries", "edsPayroll"],
  global: ["org", "teamPunches", "planningEntries", "leave", "teamLeave"],
  planning: ["org", "teamPunches", "gta", "planningEntries", "leave", "teamLeave"],
  privacy: ["punches", "leave", "attestations", "documents"],
  bank: ["orgFull"]
};

function cacheFresh(key, ttl = DATA_TTL_MS) {
  const stamp = dataStamp[key];
  return Boolean(stamp) && (Date.now() - stamp) < ttl;
}

function markLoaded(key) {
  dataStamp[key] = Date.now();
}

async function loadAppSettingsBundle() {
  if (!usesDatabase()) {
    await loadNavVisibility();
    await loadStudioCreators();
    await loadIbiOperators();
    await loadGtaSettings();
    return;
  }
  const fallbackTimezone = "GMT+1";
  const fallbackHours = defaultShiftHours();
  const { data, error } = await supabaseClient
    .from("app_settings")
    .select("key, value")
    .in("key", isAdmin() || isCreator()
      ? ["nav_visibility", "studio_creators", "ibi_operators", "company_timezone", "gta_shifts"]
      : ["nav_visibility", "company_timezone", "gta_shifts"]);
  if (error) {
    if (error.message.includes("does not exist") || error.message.includes("app_settings")) {
      appData.navVisibility = getDefaultNavVisibility();
      appData.studioCreators = [];
      appData.companyTimezone = fallbackTimezone;
      appData.shiftHours = fallbackHours;
      return;
    }
    throw error;
  }
  const rows = data || [];
  const byKey = Object.fromEntries(rows.map((row) => [row.key, row.value]));
  appData.navVisibility = normalizeNavVisibility(byKey.nav_visibility || null);
  appData.studioCreators = normalizeStudioCreators(byKey.studio_creators || []);
  if (isAdmin() || isCreator()) {
    appData.ibiOperators = normalizeIbiOperators(byKey.ibi_operators || []);
    appData.ibiAllowed = false;
  } else {
    appData.ibiOperators = [];
    try {
      const access = await supabaseClient.rpc("ibi_access", {});
      appData.ibiAllowed = !access.error && Boolean(access.data?.allowed);
    } catch (_) {
      appData.ibiAllowed = false;
    }
  }
  const timezoneValue = typeof byKey.company_timezone === "string"
    ? byKey.company_timezone
    : byKey.company_timezone?.id || byKey.company_timezone?.timezone;
  appData.companyTimezone = timezoneValue === "GMT" ? "GMT" : "GMT+1";
  appData.shiftHours = normalizeShiftHours(byKey.gta_shifts);
}

function isoDaysAgo(days) {
  const cursor = new Date();
  cursor.setDate(cursor.getDate() - Math.max(1, Number(days) || 1));
  return cursor.toISOString();
}

function dateKeyMonthsAgo(months) {
  const cursor = new Date();
  cursor.setMonth(cursor.getMonth() - Math.max(1, Number(months) || 1));
  return toDateKey(cursor);
}

function ownListWindow() {
  return currentPage === "privacy";
}

async function loadOwnPunches() {
  const userId = session.user.id;
  const privacy = ownListWindow();
  const punchesRes = await supabaseClient
    .from("time_punches")
    .select(PUNCH_CORE_COLUMNS)
    .eq("user_id", userId)
    .gte("punched_at", isoDaysAgo(privacy ? PRIVACY_PUNCH_DAYS : OWN_PUNCH_DAYS))
    .order("punched_at", { ascending: false })
    .limit(privacy ? PRIVACY_PUNCH_LIMIT : OWN_PUNCH_LIMIT);
  if (punchesRes.error) throw punchesRes.error;
  appData.punches = punchesRes.data || [];
}

async function loadOwnLeave() {
  if (!canAccessPage("leave")) {
    appData.leaveRequests = [];
    return;
  }
  const userId = session.user.id;
  const from = ownListWindow() ? dateKeyMonthsAgo(60) : dateKeyMonthsAgo(OWN_LEAVE_MONTHS);
  const leaveRes = await supabaseClient
    .from("leave_requests")
    .select("*")
    .eq("user_id", userId)
    .gte("end_date", from)
    .order("created_at", { ascending: false })
    .limit(OWN_LEAVE_LIMIT);
  if (leaveRes.error) throw leaveRes.error;
  appData.leaveRequests = leaveRes.data || [];
}

async function loadOwnAttestations() {
  if (!canAccessPage("attestations")) {
    appData.attestationRequests = [];
    appData.salaryAdvanceRequests = [];
    return;
  }
  const userId = session.user.id;
  const teamIds = [userId, ...getDescendantProfiles().map((profile) => profile.id)];
  const scopeAll = hasOrgWideAccess() || canApproveHrRequests();
  const scopeTeam = !scopeAll && hasDirectReports();
  let attestationQuery = supabaseClient.from("attestation_requests").select("*").order("created_at", { ascending: false }).limit(OWN_HR_LIMIT);
  let advanceQuery = supabaseClient.from("salary_advance_requests").select("*").order("created_at", { ascending: false }).limit(OWN_HR_LIMIT);
  if (scopeTeam) {
    attestationQuery = attestationQuery.in("user_id", teamIds);
    advanceQuery = advanceQuery.in("user_id", teamIds);
  } else if (!scopeAll) {
    attestationQuery = attestationQuery.eq("user_id", userId);
    advanceQuery = advanceQuery.eq("user_id", userId);
  }
  const attestationRes = await attestationQuery;
  if (attestationRes.error) throw attestationRes.error;
  appData.attestationRequests = attestationRes.data || [];
    const advanceRes = await advanceQuery;
    if (advanceRes.error) {
      const message = `${advanceRes.error.message || ""} ${advanceRes.error.details || ""}`.toLowerCase();
      if (message.includes("salary_advance") || message.includes("does not exist") || message.includes("schema cache") || message.includes("relation")) {
        appData.salaryAdvanceRequests = [];
        appData.salaryAdvanceTableMissing = true;
      } else {
        throw advanceRes.error;
      }
    } else {
      appData.salaryAdvanceRequests = advanceRes.data || [];
      appData.salaryAdvanceTableMissing = false;
  }
  await loadSalaryAdvanceQuota();
}

async function loadSalaryAdvanceQuota() {
  if (!usesDatabase()) {
    appData.salaryAdvanceQuota = computeSalaryAdvanceQuota();
    return;
  }
  try {
    const json = await supabaseClient.rpc("salary_advance_quota", {});
    const data = json?.data;
    if (json?.error || !data) {
      appData.salaryAdvanceQuota = computeSalaryAdvanceQuota();
      return;
    }
    appData.salaryAdvanceQuota = data;
  } catch (_) {
    appData.salaryAdvanceQuota = computeSalaryAdvanceQuota();
  }
}

async function loadOrgDirectory() {
  const directoryRows = await fetchOrgDirectoryRows();
  appData.orgProfiles = mergeOrgProfiles(directoryRows, []);
}

async function loadOrgProfilesFull() {
  const directoryRows = await fetchOrgDirectoryRows();
  let fields = PROFILE_ADMIN_FIELDS.slice();
  let profilesRes = await supabaseClient.from("profiles").select(fields.join(",")).order("full_name");
  for (const optional of ["module_access", "holiday_calendar", "vacation_codes", "tabs_unlocked", "left_at", "employment_status", "left_reason", "division_name", "subdivision_name", "job_family", "job_profile", "hr_id", "birth_date", "birth_country", "birth_region", "birth_town_id", "birth_place", "nationality", "marital_status", "gender", "identification_no", "identification_expires_at", "document_type", "cin_number", "address", "city", "address_country", "personal_email", "contract_type", "seniority_date", "job_category", "fixed_gross_salary", "variable_gross_salary", "cnss_number", "mutuelle_number", "record_modified_at", "treatment_name", "org_unit_name", "employee_age", "cin_expires_at", "product_line", "salary", "remuneration_base", "remuneration_base_name"]) {
    if (profilesRes.error && errorMentionsAny(profilesRes.error, [optional])) {
      fields = fields.filter((field) => field !== optional);
      profilesRes = await supabaseClient.from("profiles").select(fields.join(",")).order("full_name");
    }
  }
  if (profilesRes.error) throw profilesRes.error;
  appData.orgProfiles = mergeOrgProfiles(directoryRows, profilesRes.data || []);
}

async function loadOrgProfilesReport() {
  if (!cacheFresh("org") || !(appData.orgProfiles || []).length) {
    await loadOrgDirectory();
    markLoaded("org");
  }
  let fields = hasOrgWideAccess() ? PROFILE_REPORT_FIELDS.slice() : ["id", "hr_id"];
  let profilesRes = await supabaseClient.from("profiles").select(fields.join(",")).order("full_name");
  for (const optional of ["gender", "city", "org_unit_name", "hr_id"]) {
    if (profilesRes.error && errorMentionsAny(profilesRes.error, [optional])) {
      fields = fields.filter((field) => field !== optional);
      if (!fields.length) return;
      profilesRes = await supabaseClient.from("profiles").select(fields.join(",")).order("full_name");
    }
  }
  if (profilesRes.error) throw profilesRes.error;
  appData.orgProfiles = mergeOrgProfiles(appData.orgProfiles, profilesRes.data || []);
}

async function loadPendingInvites() {
  if (!isAdmin()) {
    appData.pendingInvites = [];
    return;
  }
      const invitesRes = await withTimeout(
        supabaseClient.from("pending_invites").select("*").order("created_at", { ascending: false }).limit(OWN_HR_LIMIT),
        8000,
        "Chargement des invitations"
      );
  if (!invitesRes.error) appData.pendingInvites = invitesRes.data || [];
    }

async function loadDocumentsAndPayslips() {
  const userId = session.user.id;
  const docsPromise = canAccessPage("documents")
    ? supabaseClient.from("hr_documents").select("*").order("published_at", { ascending: false }).limit(OWN_DOCS_LIMIT)
    : Promise.resolve({ data: [], error: null });
  const [docsRes, payslipsRes] = await Promise.all([
    docsPromise,
    supabaseClient.from("payslips").select("*").eq("user_id", userId)
      .order("period_year", { ascending: false })
      .order("period_month", { ascending: false })
      .limit(OWN_DOCS_LIMIT)
  ]);
  if (!docsRes.error) appData.hrDocuments = docsRes.data || [];
  else appData.hrDocuments = [];
  if (!payslipsRes.error) appData.payslips = payslipsRes.data || [];
}

async function loadCollection(key, { force = false } = {}) {
  const rangeCtx = currentPage === "global" ? "global" : "ops";
  if ((key === "teamPunches" || key === "teamLeave" || key === "planningEntries")
      && dataRangeContext && dataRangeContext !== rangeCtx) {
    force = true;
  }
  if ((key === "teamPunches" || key === "teamLeave" || key === "planningEntries")
      && currentPage === "planning" && planningLoadKey !== currentPlanningLoadKey()) {
    force = true;
  }
  if ((key === "teamPunches" || key === "teamLeave" || key === "planningEntries")
      && currentPage !== "planning" && planningDataScoped) {
    force = true;
  }
  if (key === "teamLeave" && currentPage === "reports") {
    const needed = edsBalanceLeaveRange();
    if (!teamLeaveLoadedRange.start || teamLeaveLoadedRange.start > needed.start || teamLeaveLoadedRange.end < needed.end) {
      force = true;
    }
  }
  if (!force && cacheFresh(key)) {
    const rosterKeys = key === "org" || key === "orgFull" || key === "orgReport";
    if (!(rosterKeys && usesDatabase() && !(appData.orgProfiles || []).length)) return false;
  }
  switch (key) {
    case "settings":
      await loadAppSettingsBundle();
      break;
    case "punches":
      await loadOwnPunches();
      break;
    case "leave":
      await loadOwnLeave();
      break;
    case "attestations":
      await loadOwnAttestations();
      break;
    case "org":
      await loadOrgDirectory();
      break;
    case "orgFull":
      await loadOrgProfilesFull();
      break;
    case "orgReport":
      await loadOrgProfilesReport();
      break;
    case "invites":
      await loadPendingInvites();
      break;
    case "documents":
    case "payslips":
      await loadDocumentsAndPayslips();
      markLoaded("documents");
      markLoaded("payslips");
      return true;
    case "events":
      await loadCompanyEvents();
      break;
    case "directorBoard":
      await loadDirectorBoard();
      break;
    case "birthdays":
      await loadUpcomingBirthdays();
      break;
    case "hrAlerts":
      await loadHrAlerts(session.user.id);
      break;
    case "gta":
      try {
        await loadGtaCollections(session.user.id);
      } catch (error) {
        console.warn("GTA collections:", error?.message || error);
      }
      break;
    case "teamLeave":
      if (canViewTeamLeaveCalendar()) {
        await loadTeamLeaveRequests(
          currentPage === "reports"
            ? edsBalanceLeaveRange()
            : currentPage === "planning"
              ? planningMonthRange()
              : currentPage === "global"
                ? globalMetricsSpan(getGlobalFilterRange())
                : getLeaveCalendarMonth(),
          currentPage === "planning"
            ? (planningScopeUserIds() || (hasOrgWideAccess()
              ? null
              : (() => {
                const ids = getPlanningProfiles("all").map((profile) => profile.id);
                return ids.length ? ids : null;
              })()))
            : currentPage === "global" && !hasOrgWideAccess()
              ? getGlobalBaseProfiles().map((profile) => profile.id)
              : undefined
        );
      } else appData.teamLeaveRequests = [];
      break;
    case "teamPunches":
      if (currentPage === "planning") {
        const range = planningMonthRange();
        const wide = hasOrgWideAccess() || isPlanningVacationLead();
        teamPunchFilters = {
          ...teamPunchFilters,
          start: range.start,
          end: range.end,
          scope: wide ? "vacation" : "team"
        };
      }
      if (currentPage === "reports") {
        const range = getEdsRange();
        teamPunchFilters = {
          ...teamPunchFilters,
          start: range.start,
          end: range.end
        };
      }
      if (canViewTeamPunches() || (currentPage === "planning" && canLoadPlanningPunches()) || canLoadGlobalPunches()) {
        await loadTeamPunches();
        teamPunchesInitialLoadDone = true;
    } else {
        appData.teamPunches = [];
      }
      break;
    case "journal":
      if (canViewJournal()) {
        await loadJournalPunches();
        await loadJournalAudit();
        journalPunchesInitialLoadDone = true;
    } else {
        appData.journalPunches = [];
      }
      break;
    case "planningEntries":
      if (canAccessPage("planning") || canViewGlobal() || canViewReports() || canViewTeamPunches()) {
        await loadPlanningEntries();
      } else {
        await loadPlanningEntries({ userIds: [session.user.id] });
      }
      break;
    case "edsPayroll":
      if (canEditEdsPayroll() || canViewEdsPayrollColumns()) await loadEdsPayroll();
      else appData.edsPayroll = {};
      break;
    default:
      return false;
  }
  markLoaded(key);
  if (key === "teamPunches" || key === "teamLeave" || key === "planningEntries") {
    dataRangeContext = rangeCtx;
  }
  return true;
}

async function loadCoreData({ force = false, includeBadges = true } = {}) {
  await withTimeout(
    Promise.all([
      loadCollection("settings", { force }),
      loadCollection("punches", { force }),
      loadCollection("org", { force })
    ]),
    12000,
    "Chargement des données"
  );
  if (session?.user) {
    await loadCollection("hrAlerts", { force });
    if (includeBadges) await loadBadgeCollections({ force });
  }
}

async function loadBadgeCollections({ force = false } = {}) {
  if (!session?.user) return;
  await Promise.all([
    loadCollection("leave", { force }).catch(() => {}),
    loadCollection("attestations", { force }).catch(() => {}),
    loadCollection("gta", { force }).catch(() => {})
  ]);
}

function pageNeedsOrgRoster(page) {
  return ["planning", "global", "reports", "team-punches", "leave", "hierarchy", "presence", "admin", "journal"].includes(page);
}

async function loadPageDataWithRetry(page, options = {}) {
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await loadPageData(page, attempt ? { ...options, force: true } : options);
      if (pageNeedsOrgRoster(page) && usesDatabase() && session?.user && !(appData.orgProfiles || []).length) {
        dataStamp.org = 0;
        dataStamp.orgFull = 0;
        dataStamp.orgReport = 0;
        throw new Error("Annuaire indisponible. Réessayez.");
      }
      return;
    } catch (error) {
      lastError = error;
      if (attempt === 2) break;
      await wait(400 * (attempt + 1));
    }
  }
  throw lastError;
}

async function loadPageData(page, { force = false, skip = [] } = {}) {
  if (!usesDatabase() || !session?.user) return;
  const skipped = new Set(skip);
  let keys = (PAGE_COLLECTIONS[page] || []).filter((key) => !skipped.has(key));
  if (page === "global" && canViewGlobal()) keys = keys.map((key) => key === "org" ? "orgReport" : key);
  if (page === "planning" && canViewPlanning()) keys = keys.map((key) => key === "org" ? "orgReport" : key);
  if (!keys.length) return;
  const prelude = keys.filter((key) => key === "org" || key === "orgFull" || key === "orgReport" || key === "settings");
  const rest = keys.filter((key) => !prelude.includes(key));
  const loaded = [];
  if (prelude.length) {
    const flags = await Promise.all(prelude.map((key) => loadCollection(key, { force })));
    flags.forEach((didLoad, index) => { if (didLoad) loaded.push(prelude[index]); });
  }
  const planningFirstPass = page === "planning" ? rest.filter((key) => key !== "teamPunches") : rest;
  const calendarTask = page === "planning" ? loadRndBuCalendar() : Promise.resolve();
  if (page === "planning" && currentPage === "planning") {
    appData.teamPunches = [];
    dataStamp.teamPunches = 0;
    planningPunchesPending = true;
  }
  if (planningFirstPass.length) {
    const flags = await Promise.all(planningFirstPass.map((key) => loadCollection(key, { force })));
    flags.forEach((didLoad, index) => { if (didLoad) loaded.push(planningFirstPass[index]); });
  }
  if (page === "planning") {
    await calendarTask;
    if (currentPage === "planning") {
      planningLoadKey = currentPlanningLoadKey();
      planningDataScoped = true;
      if (force || loaded.length) planningModelMemo = { key: "", model: null };
      schedulePlanningPunchHydration();
    }
  } else if (planningDataScoped && keys.some((key) => key === "teamPunches" || key === "teamLeave" || key === "planningEntries")) {
    planningDataScoped = false;
    planningLoadKey = "";
    planningModelMemo = { key: "", model: null };
  }
}

async function reloadPlanningData() {
  planningModelMemo = { key: "", model: null };
  planningLoadKey = "";
  await loadPageData("planning", { force: true, skip: ["org", "gta", "leave"] });
}

async function refreshAppData() {
  if (!usesDatabase()) return;
  await loadCoreData({ force: true });
  await loadPageDataWithRetry(currentPage, { force: true });
}

async function loadGtaCollections(userId) {
  const kinds = Object.values(GTA_KINDS);
  await Promise.all(kinds.map(async ({ table, store }) => {
    try {
      let query = supabaseClient.from(table).select("*").order("created_at", { ascending: false }).limit(200);
      if (!canViewTeamPunches() && !hasOrgWideAccess() && !isPlanningVacationLead()) {
        query = query.eq("user_id", userId);
      }
      const { data, error } = await query;
      if (!error) {
        appData[store] = data || [];
        return;
      }
      if (isMissingDbObjectError(error)) {
        appData[store] = [];
        return;
      }
      const own = await supabaseClient.from(table).select("*").eq("user_id", userId).order("created_at", { ascending: false }).limit(200);
      appData[store] = own.error ? [] : (own.data || []);
    } catch (error) {
      console.warn("GTA", table, error?.message || error);
      appData[store] = [];
    }
  }));
}

function clearSessionExpiryTimer() {
  if (sessionExpiryTimer) {
    window.clearTimeout(sessionExpiryTimer);
    sessionExpiryTimer = 0;
  }
}

function scheduleSessionExpiry(expiresAt) {
  clearSessionExpiryTimer();
  const at = Number(expiresAt);
  if (!Number.isFinite(at) || at <= 0) return;
  const wait = Math.max(0, Math.min(SESSION_MAX_MS, at - Date.now()));
  sessionExpiryTimer = window.setTimeout(() => {
    signOutUser({ expired: true });
  }, wait);
}

function scheduleIdleLogout() {
  const idleAt = (lastActivityAt || Date.now()) + SESSION_MAX_MS;
  const serverAt = Number(session?.expires_at);
  const at = !demoMode && Number.isFinite(serverAt) && serverAt > 0 ? Math.min(idleAt, serverAt) : idleAt;
  scheduleSessionExpiry(at);
}

function bindIdleLogout() {
  if (idleLogoutBound || typeof document === "undefined") return;
  idleLogoutBound = true;
  const mark = () => noteUserActivity();
  ["pointerdown", "keydown", "touchstart", "scroll"].forEach((type) => {
    document.addEventListener(type, mark, { passive: true, capture: true });
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") expireIfIdle();
  });
  window.addEventListener("focus", expireIfIdle);
}

function expireIfIdle() {
  if (signingOut || (!session && !demoMode)) return;
  const seen = demoMode ? (demoStartedAt() || lastActivityAt) : lastActivityAt;
  if (seen && Date.now() - seen >= SESSION_MAX_MS) signOutUser({ expired: true });
}

function noteUserActivity() {
  if (signingOut || (!session && !demoMode)) return;
  const now = Date.now();
  if (now - lastActivityAt < 1000) return;
  lastActivityAt = now;
  if (demoMode) {
    try { sessionStorage.setItem(DEMO_STARTED_KEY, String(now)); } catch (_) { /* ignore */ }
    scheduleIdleLogout();
    return;
  }
  scheduleIdleLogout();
  if (!supabaseClient?.auth?.refreshSession || now - lastIdleRefreshAt < IDLE_TOUCH_MS) return;
  lastIdleRefreshAt = now;
  supabaseClient.auth.refreshSession().catch(() => {});
}

function armIdleLogout() {
  bindIdleLogout();
  lastActivityAt = Date.now();
  if (demoMode) {
    try { sessionStorage.setItem(DEMO_STARTED_KEY, String(lastActivityAt)); } catch (_) { /* ignore */ }
    scheduleIdleLogout();
    return;
  }
  scheduleIdleLogout();
  if (!supabaseClient?.auth?.refreshSession || Date.now() - lastIdleRefreshAt < IDLE_TOUCH_MS) return;
  lastIdleRefreshAt = Date.now();
  supabaseClient.auth.refreshSession().catch(() => {});
}

function isLocalDevHost() {
  const host = String(window.location.hostname || "").toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

function demoStartedAt() {
  try {
    const n = Number(sessionStorage.getItem(DEMO_STARTED_KEY));
    if (Number.isFinite(n) && n > 0) return n;
  } catch (_) { /* ignore */ }
  return 0;
}

function markDemoStarted(forceNow = false) {
  const started = forceNow ? Date.now() : (demoStartedAt() || Date.now());
  try { sessionStorage.setItem(DEMO_STARTED_KEY, String(started)); } catch (_) { /* ignore */ }
  return started;
}

function scheduleDemoExpiry() {
  armIdleLogout();
}

function isDemoSessionExpired() {
  const started = demoStartedAt();
  return Boolean(started && Date.now() - started >= SESSION_MAX_MS);
}

function consumeSessionExpiredMessage() {
  let expired = false;
  try {
    expired = new URLSearchParams(window.location.search).get("expired") === "1";
  } catch (_) { /* ignore */ }
  try {
    if (sessionStorage.getItem(SESSION_EXPIRED_KEY) === "1") {
      sessionStorage.removeItem(SESSION_EXPIRED_KEY);
      expired = true;
    }
  } catch (_) { /* ignore */ }
  if (!expired) return "";
  try {
    if (window.location.search.includes("expired=")) {
      window.history.replaceState({}, document.title, window.location.pathname || "/");
    }
  } catch (_) { /* ignore */ }
  return "Session expirée après 1 h sans activité. Reconnectez-vous.";
}

async function signOutUser({ expired = false } = {}) {
  if (signingOut) return;
  signingOut = true;
  clearSessionExpiryTimer();
  if (portalMode) {
    window.location.href = "/_services/auth/logout";
    return;
  }
  const previousPrefix = storagePrefix();
  if (session && supabaseClient) {
    const { error } = await supabaseClient.auth.signOut();
    if (error && !expired) {
      signingOut = false;
      alert(error.message || "Déconnexion incomplète. Réessayez.");
      return;
    }
  }
  stopLateReminderWatcher();
  guideClose(false);
  guideForgetVisit();
  try {
    const orphans = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key && key.startsWith(previousPrefix)) orphans.push(key);
    }
    orphans.forEach((key) => localStorage.removeItem(key));
  } catch (_) { /* ignore quota / privacy mode errors */ }
  try { sessionStorage.removeItem("humana_demo_mode"); } catch (_) { /* ignore */ }
  try { sessionStorage.removeItem(DEMO_STARTED_KEY); } catch (_) { /* ignore */ }
  try { sessionStorage.removeItem("humana_auth_boot"); } catch (_) { /* ignore */ }
  if (expired) {
    try { sessionStorage.setItem(SESSION_EXPIRED_KEY, "1"); } catch (_) { /* ignore */ }
  }
  session = null;
  demoMode = false;
  currentPage = "home";
  initialAuthHandled = false;
  teamPunchesInitialLoadDone = false;
  journalPunchesInitialLoadDone = false;
  dataStamp = Object.create(null);
  window.__humanaInviteApplied = false;
  journalFullscreen = false;
  journalFilters = { start: "", end: "", userId: "", query: "" };
  journalColumnFilters = {};
  journalOpenColumn = "";
  leaveCalendarMonth = null;
  edsFilters = { start: "", end: "" };
  globalFilters = { start: "", end: "", scope: "all", dept: "all", personId: "", managerId: "", role: "", personIds: [], managerIds: [], roles: [], scopeMenuOpen: false };
  globalReportTab = "synthese";
  absenteeismFilters = defaultAbsenteeismFilters();
  dataRangeContext = "";
  appData = {
    loading: false,
    error: "",
    profile: null,
    punches: [],
    teamPunches: [],
    journalPunches: [],
    auditLog: [],
    journalAuditError: "",
    journalMetaMissing: false,
    teamLeaveRequests: [],
    leaveRequests: [],
    attestationRequests: [],
    salaryAdvanceRequests: [],
    salaryAdvanceTableMissing: false,
    salaryAdvanceQuota: null,
    orgProfiles: [],
    pendingInvites: [],
    hrDocuments: [],
    documentPreview: null,
    payslips: [],
    hrAlerts: [],
  profileNoticesOpen: false,
  birthdays: [],
    punchCorrections: [],
    overtimeRequests: [],
    activityEntries: [],
    navVisibility: null,
    studioCreators: [],
    ibiOperators: [],
    ibiAllowed: false,
    companyEvents: [],
    companyEventsTableMissing: false,
    eventEditingId: "",
    eventDetailId: "",
    adminEditingId: "",
    adminEditingInviteId: "",
    edsPayroll: {},
    delayReviews: []
  };
  if (mpaMode) {
    window.location.href = expired ? `${loginHref()}?expired=1` : loginHref();
    return;
  }
  signingOut = false;
  renderLogin(expired ? consumeSessionExpiredMessage() : "");
}

async function bootstrapUser(options = {}) {
  const { showSpinner = true } = options;

  if (!usesDatabase()) {
    hideAuthBootScreen();
    renderApp();
    if (demoMode) scheduleDemoExpiry();
    return;
  }

  if (bootstrapInFlight) {
    await bootstrapInFlight;
    return;
  }

  bootstrapInFlight = (async () => {
    appData.loading = true;
    appData.error = "";
    if (showSpinner) showAuthBootScreen();

    try {
      await syncSessionAfterLogin();
      await ensureProfile();
      if (profileAccessClosed(appData.profile)) return;
      await loadCoreData({ includeBadges: false });
      await loadPageDataWithRetry(currentPage);
      collectJournalMeta().catch(() => {});
      if (session?.user) {
        runAutoClockOutChecks().catch(() => {});
      }
      await ensureAnimations();
    } catch (error) {
      appData.error = formatAppError(error);
    } finally {
      appData.loading = false;
      hideAuthBootScreen();
      renderApp();
      if (session?.user && usesDatabase()) {
        loadBadgeCollections()
          .then(() => {
            if (session?.user) refreshNavBadges();
          })
          .catch(() => {});
      }
      maybeShowMicrosoftWelcome();
      startLateReminderWatcher();
      armIdleLogout();
    }
  })();

  try {
    await bootstrapInFlight;
  } finally {
    bootstrapInFlight = null;
  }
}

function bindDemoLoginButton(id, persona) {
  const button = document.querySelector(id);
  if (!button) return;
  if (!isLocalDevHost()) {
    button.hidden = true;
    return;
  }
  button.hidden = false;
  if (button.dataset.humanaBound) return;
  button.dataset.humanaBound = "1";
  button.addEventListener("click", () => {
    if (typeof window.humanaStartDemo === "function") window.humanaStartDemo(persona);
  });
}

function bindLoginEvents() {
  bindThemeToggle();
  bindDemoLoginButton("#local-login", "admin");
  bindDemoLoginButton("#local-login-manager", "manager");
  bindDemoLoginButton("#local-login-employee", "employee");
  const microsoftBtn = document.querySelector("#microsoft-login");
  if (microsoftBtn && !microsoftBtn.dataset.humanaBound) {
    microsoftBtn.dataset.humanaBound = "1";
    microsoftBtn.addEventListener("click", () => {
      if (typeof window.humanaSignIn === "function") window.humanaSignIn();
      else signInWithMicrosoft();
    });
  }
}

function setLoginState({ ready = false, error } = {}) {
  const microsoftButton = document.querySelector("#microsoft-login");
  const configNote = document.querySelector("#config-note");
  const errorMessage = document.querySelector("#login-error");

  if (microsoftButton) microsoftButton.disabled = !ready;
  if (configNote) configNote.hidden = ready;
  if (errorMessage && error !== undefined) {
    if (errorMessage.dataset.sessionExpired === "1" && error && !String(error).includes("1 h")) {
      microsoftButton && (microsoftButton.disabled = !ready);
      return;
    }
    errorMessage.hidden = !error;
    errorMessage.textContent = error;
    if (error && String(error).includes("1 h")) errorMessage.dataset.sessionExpired = "1";
    else delete errorMessage.dataset.sessionExpired;
  }
}

function renderLogin(error = "") {
  hideAuthBootScreen();
  // En MPA, la page de login est index.html. Toute autre page doit rediriger
  // au lieu d'afficher un login local (sinon la sidebar apparaît un instant).
  if (mpaMode) {
    const pathname = String(window.location.pathname || "").toLowerCase();
    const onLoginHost = pathname === "/" || pathname === "" || pathname.endsWith("/index") || pathname.endsWith("/index.html");
    if (!onLoginHost) {
      window.location.href = loginHref();
      return;
    }
  }
  if (!document.querySelector(".login-page")) {
    app.innerHTML = `
      <main class="login-page">
        <section class="login-brand">
          ${daylyxLockupMarkup("is-static")}
          <div class="login-message">
            <span class="eyebrow">Daylyx</span>
            <h1>Gestion RH<br><em>simplifiée</em>.</h1>
            <p>Un espace fiable pour votre quotidien professionnel.</p>
          </div>
        </section>
        <section class="login-panel">
          <div class="login-theme-wrap">${themeToggleMarkup()}</div>
          <div class="login-card">
            <div class="mobile-brand brand">${daylyxLockupMarkup("is-compact is-static")}</div>
            <h2>Connexion</h2>
            <p>Utilisez votre compte Microsoft professionnel.</p>
            <button id="microsoft-login" type="button" class="microsoft-button" disabled>
              <span class="microsoft-logo"><i></i><i></i><i></i><i></i></span>
              Continuer avec Microsoft
            </button>
            <div id="config-note" class="config-note">Préparation de la connexion en cours...</div>
            <p id="login-error" class="error-message" hidden></p>
            <button type="button" id="local-login" class="demo-button"${isLocalDevHost() ? "" : " hidden"}>Continuer sans Microsoft</button>
            <button type="button" id="local-login-manager" class="demo-button"${isLocalDevHost() ? "" : " hidden"}>Vue manager</button>
            <button type="button" id="local-login-employee" class="demo-button"${isLocalDevHost() ? "" : " hidden"}>Vue collaborateur</button>
            <p class="login-legal">
              <a href="/confidentialite">Confidentialité</a> ·
              <a href="/mentions-legales">Mentions légales</a> ·
              <a href="/cookies">Cookies</a></p>
          </div>
        </section>
      </main>`;
  }

  bindLoginEvents();
  setLoginState({ ready: Boolean(supabaseClient), error: error || consumeSessionExpiredMessage() });
}

async function signInWithMicrosoft() {
  if (!supabaseClient) supabaseClient = getSupabaseClient();
  if (!supabaseClient) {
    setLoginState({ ready: false, error: "Connexion indisponible. Rechargez la page." });
    return;
  }
  const button = document.querySelector("#microsoft-login");
  button.disabled = true;
  markMicrosoftWelcomePending();
  const { error } = await supabaseClient.auth.signInWithOAuth({
    provider: "azure",
    options: {
      redirectTo: typeof window.humanaAuthRedirectTo === "function"
        ? window.humanaAuthRedirectTo()
        : window.location.origin,
      scopes: "openid email profile"
    }
  });
  if (error) renderLogin(error.message);
}

function playViewAnimations() {
  document.querySelectorAll(".is-animating").forEach((el) => el.classList.remove("is-animating"));
}

function ownProfileRecord() {
  const self = appData.profile || {};
  const listed = (appData.orgProfiles || []).find((item) => item.id && item.id === self.id) || {};
  return { ...listed, ...self };
}

function ownProfileText(value) {
  const text = String(value ?? "").trim();
  return text || "—";
}

function ownProfileDate(value) {
  const text = String(value || "").slice(0, 10);
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : "";
}

function ownCivilite(gender) {
  const value = String(gender || "").trim().toLowerCase();
  if (["m", "mr", "male", "homme", "masculin", "h"].includes(value)) return "M.";
  if (["f", "mme", "female", "femme", "feminin", "féminin"].includes(value)) return "Mme";
  return "";
}

function ownField(label, value) {
  return `<div class="own-field"><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(ownProfileText(value))}</dd></div>`;
}

function ownEmptyBlock(title) {
  return `<section class="own-block"><h3>${escapeHtml(title)}</h3><p class="own-empty">Aucun élément dans la liste !</p></section>`;
}

function ownProfileMarkup(profile) {
  const name = splitCollaboratorName(profile.full_name);
  const nom = name.nom === "—" ? "" : name.nom;
  const prenom = name.prenom === "—" ? "" : name.prenom;
  const manager = profile.manager_id
    ? ((appData.orgProfiles || []).find((item) => item.id === profile.manager_id)?.full_name || "")
    : "";
  const birth = ownProfileDate(profile.birth_date);
  const age = ageFromBirth(profile.birth_date);
  const birthLabel = birth ? `${birth}${age ? ` (${age} ans)` : ""}` : "";
  const calendar = String(profile.holiday_calendar || "").toLowerCase() === "ma" ? "MA" : (String(profile.holiday_calendar || "").toLowerCase() === "fr" ? "FR" : "");
  const shift = SHIFT_PRESETS[String(profile.shift_code || "").toLowerCase()];
  const start = ownProfileDate(profile.hired_at);
  const seniority = ownProfileDate(profile.seniority_date);
  const contractEnd = ownProfileDate(profile.left_at);
  const phone = String(profile.phone || "").trim();
  const address = [profile.address, profile.city, profile.address_country].filter((item) => String(item || "").trim());
  const phoneBlock = phone
    ? `<section class="own-block"><h3>Téléphones</h3><table class="own-table"><thead><tr><th>Type</th><th>Numéro</th></tr></thead><tbody><tr><td>Professionnel</td><td>${escapeHtml(phone)}</td></tr></tbody></table></section>`
    : ownEmptyBlock("Téléphones");
  const addressBlock = address.length
    ? `<section class="own-block"><h3>Adresses</h3><table class="own-table"><thead><tr><th>Type</th><th>Adresse</th><th>Ville</th><th>Pays</th></tr></thead><tbody><tr><td>Principale</td><td>${escapeHtml(profile.address || "—")}</td><td>${escapeHtml(profile.city || "—")}</td><td>${escapeHtml(profile.address_country || "—")}</td></tr></tbody></table></section>`
    : ownEmptyBlock("Adresses");
  const scheduleBlock = shift
    ? `<section class="own-block"><h3>Horaires de travail</h3><p class="own-empty">Pour toute date non définie, l'horaire par défaut de la société est appliqué.</p><table class="own-table"><thead><tr><th>Horaires de travail</th><th>Date de début</th><th>Date de fin</th></tr></thead><tbody><tr><td>${escapeHtml(shift.label)}</td><td>${escapeHtml(start || "—")}</td><td>—</td></tr></tbody></table></section>`
    : ownEmptyBlock("Horaires de travail");
  return `
    <button type="button" class="own-profile-backdrop" data-close-profile aria-label="Fermer le profil"></button>
    <article class="own-profile-card" role="dialog" aria-modal="true" aria-labelledby="own-profile-title">
      <header class="own-profile-head">
        <div>
          <p>Mon profil</p>
          <h2 id="own-profile-title">${escapeHtml(profile.full_name || "Collaborateur")}</h2>
        </div>
        <button type="button" class="own-profile-close" data-close-profile>Fermer</button>
      </header>
      <div class="own-profile-tabs">
        <button type="button" class="is-active" data-profile-tab="personal">Information personnelle</button>
        <button type="button" data-profile-tab="job">Emploi</button>
      </div>
      <div class="own-profile-body" data-profile-panel="personal">
        <h3>Identité</h3>
        <dl class="own-fields">
          ${ownField("Civilité", ownCivilite(profile.gender))}
          ${ownField("Nom", nom)}
          ${ownField("Prénom", prenom)}
          ${ownField("Matricule", profile.matricule)}
          ${ownField("Fonction", profile.job_title)}
          ${ownField("Email", profile.email)}
          ${ownField("Téléphone", phone)}
          ${ownField("Département", profile.department)}
          ${ownField("Structure", "")}
          ${ownField("Manager", manager)}
        </dl>
        <h3>État civil</h3>
        <dl class="own-fields">
          ${ownField("Numéro CIN", profile.cin_number)}
          ${ownField("Nationalité", profile.nationality)}
          ${ownField("Numéro CNSS", profile.cnss_number)}
          ${ownField("Date de naissance", birthLabel)}
          ${ownField("Ville de naissance", profile.birth_place)}
          ${ownField("Numéro département naissance", profile.birth_town_id)}
          ${ownField("Pays de naissance", profile.birth_country)}
          ${ownField("Situation familiale", profile.marital_status)}
          ${ownField("Nombre d'enfants", "")}
          ${ownField("Nombre de personnes à charge", "")}
        </dl>
        ${ownEmptyBlock("Enfants et personnes à charge")}
        <h3>Coordonnées</h3>
        ${phoneBlock}
        ${addressBlock}
        <dl class="own-fields">${ownField("Email perso", profile.personal_email)}</dl>
        ${ownEmptyBlock("Coordonnées bancaires")}
      </div>
      <div class="own-profile-body" data-profile-panel="job" hidden>
        <h3>Poste</h3>
        <dl class="own-fields">
          ${ownField("Fonction", profile.job_title)}
          ${ownField("Département", profile.department)}
          ${ownField("BU", profile.division_name)}
          ${ownField("Sous-BU", profile.subdivision_name)}
          ${ownField("JOB", profile.job_family)}
          ${ownField("PROFILE", profile.job_profile)}
          ${ownField("Structure", "")}
          ${ownField("Matricule", profile.matricule)}
          ${ownField("Manager", manager)}
        </dl>
        <h3>Contrat</h3>
        <dl class="own-fields">
          ${ownField("Date d'entrée dans la société", start)}
          ${ownField("Date d'ancienneté", seniority)}
          ${ownField("Fonction", profile.job_title)}
          ${ownField("Date début de contrat", start)}
          ${ownField("Motif de début de contrat", "")}
          ${ownField("Date de fin de période d'essai", "")}
          ${ownField("Date fin de contrat", contractEnd)}
          ${ownField("Motif de fin de contrat", profile.left_reason)}
          ${ownField("Contrat de travail", profile.contract_type)}
          ${ownField("Statut professionnel", profile.job_category)}
          ${ownField("Niveau d'études", "")}
          ${ownField("Filiale", "")}
          ${ownField("Modalité temps de travail", "")}
          ${ownField("Type d'activité", "")}
          ${ownField("Pourcentage d'activité", "")}
          ${ownField("Calendrier (jours fériés)", calendar)}
        </dl>
        ${scheduleBlock}
        <h3>Manager</h3>
        <dl class="own-fields">${ownField("Manager", manager)}</dl>
        ${ownEmptyBlock("Visites médicales")}
      </div>
    </article>`;
}

function openOwnProfile() {
  document.querySelector("#own-profile")?.remove();
  const overlay = document.createElement("div");
  overlay.id = "own-profile";
  overlay.className = "own-profile-overlay";
  overlay.innerHTML = ownProfileMarkup(ownProfileRecord());
  const close = () => {
    overlay.remove();
    document.removeEventListener("keydown", onKey);
  };
  const onKey = (event) => {
    if (event.key === "Escape") close();
  };
  overlay.addEventListener("click", (event) => {
    if (event.target.closest("[data-close-profile]")) {
      close();
      return;
    }
    const tab = event.target.closest("[data-profile-tab]");
    if (!tab) return;
    overlay.querySelectorAll("[data-profile-tab]").forEach((button) => {
      button.classList.toggle("is-active", button === tab);
    });
    overlay.querySelectorAll("[data-profile-panel]").forEach((panel) => {
      panel.hidden = panel.dataset.profilePanel !== tab.dataset.profileTab;
    });
  });
  document.addEventListener("keydown", onKey);
  document.body.appendChild(overlay);
}

let guideActive = false;
let guideIndex = 0;
let guideNavPending = false;
let guideForced = false;
const GUIDE_STEPS = [
  {
    page: "home",
    selector: ".sidebar nav [data-page='home']",
    title: "Accueil",
    body: "Votre page du jour vous accueille avec un message personnalisé et le bouton de présence."
  },
  {
    page: "home",
    selector: ".sidebar nav [data-page='pointeuse']",
    title: "Mon Quotidien Atlas",
    body: "Retrouvez le détail de vos heures : chronologie, totaux et historique."
  },
  {
    page: "home",
    selector: "[data-guide='welcome']",
    title: "Bienvenue",
    body: "Daylyx vous salue par votre prénom et affiche la date du jour."
  },
  {
    page: "home",
    selector: "[data-guide='day']",
    title: "Ma journée",
    body: "Retrouvez en un coup d'œil si votre arrivée est indiquée et le temps déjà effectué. Commencez par « J'arrive », puis les boutons « Pause » et « Je pars » deviennent disponibles."
  },
  {
    page: "home",
    selector: ".work-status-picker",
    title: "Statut de travail",
    body: "Pendant votre service, indiquez votre activité : Production (par défaut), Réunion, Formation, Coaching ou Break."
  },
  {
    page: "home",
    selector: "#open-own-profile",
    title: "Votre profil",
    body: "Cliquez sur votre nom pour ouvrir votre fiche et consulter vos informations."
  },
  {
    page: "pointeuse",
    selector: "[data-guide='timeline']",
    title: "Chronologie",
    body: "La frise vous montre le déroulé de votre journée, de l'arrivée au départ, en passant par la pause."
  },
  {
    page: "pointeuse",
    selector: "[data-guide='hours']",
    title: "Vos heures",
    body: "Consultez le temps travaillé aujourd'hui, la pause déjeuner et le total de la semaine."
  },
  {
    page: "pointeuse",
    selector: "[data-guide='punches']",
    title: "Historique du jour",
    body: "Cette liste reprend chacun de vos pointages de la journée avec horodatage."
  },
  {
    page: "pointeuse",
    selector: "[data-guide='history']",
    title: "Historique",
    body: "Retrouvez ici vos jours précédents. Le bouton « Extraire Excel » télécharge ce tableau."
  }
];

function guideVisitKey(userId) {
  return `daylyx-guide-visit:${userId || session?.user?.id || "local"}`;
}

function guideBeginVisit() {
  try {
    const visit = sessionStorage.getItem(guideVisitKey()) || "";
    if (visit === "closed") return false;
    if (visit !== "open") sessionStorage.setItem(guideVisitKey(), "open");
    return true;
  } catch (_) {
    return false;
  }
}

function guideForgetVisit(userId) {
  try { sessionStorage.removeItem(guideVisitKey(userId)); } catch (_) { /* navigation privée */ }
}

const GUIDE_HOME_STEPS = [
  {
    page: "home",
    selector: "[data-guide='welcome']",
    title: "Bienvenue",
    body: "Daylyx vous salue par votre prénom et affiche la date du jour."
  },
  {
    page: "home",
    selector: "[data-guide='day']",
    title: "Ma journée",
    body: "Retrouvez en un coup d'œil si votre arrivée est indiquée et le temps déjà effectué. Commencez par « J'arrive », puis les boutons « Pause » et « Je pars » deviennent disponibles."
  },
  {
    page: "home",
    selector: ".work-status-picker",
    title: "Statut de travail",
    body: "Pendant votre service, indiquez votre activité : Production (par défaut), Réunion, Formation, Coaching ou Break."
  },
  {
    page: "home",
    selector: "#open-own-profile",
    title: "Votre profil",
    body: "Cliquez sur votre nom pour ouvrir votre fiche et consulter vos informations."
  }
];

const GUIDE_POINTEUSE_STEPS = [
  {
    page: "pointeuse",
    selector: "[data-guide='timeline']",
    title: "Chronologie",
    body: "La frise vous montre le déroulé de votre journée, de l'arrivée au départ, en passant par la pause."
  },
  {
    page: "pointeuse",
    selector: "[data-guide='hours']",
    title: "Vos heures",
    body: "Consultez le temps travaillé aujourd'hui, la pause déjeuner et le total de la semaine."
  },
  {
    page: "pointeuse",
    selector: "[data-guide='punches']",
    title: "Historique du jour",
    body: "Cette liste reprend chacun de vos pointages de la journée avec horodatage."
  },
  {
    page: "pointeuse",
    selector: "[data-guide='history']",
    title: "Historique",
    body: "Retrouvez ici vos jours précédents. Le bouton « Extraire Excel » télécharge ce tableau."
  }
];

const GUIDE_TAB_COPY = {
  home: "Votre page du jour vous accueille avec un message personnalisé et le bouton de présence.",
  pointeuse: "Retrouvez le détail de vos heures : chronologie, totaux et historique.",
  global: "Ce tableau de bord vous donne une synthèse des temps de travail, avec les indicateurs, les tendances et les retards.",
  "team-punches": "Consultez les temps de travail de votre équipe, les retards à valider et les rectifications en attente.",
  reports: "L'EDS couvre le cycle du 21 au 20. Vous y trouverez le temps, les absences, les retards et l'export paie.",
  leave: "Retrouvez vos soldes, vos demandes et leurs validations.",
  attestations: "Effectuez vos demandes RH, qu'il s'agisse d'attestations ou d'avances sur salaire.",
  planning: "Consultez le planning de votre équipe, le journal et les écarts.",
  events: "Retrouvez les annonces, les réunions et les anniversaires du jour et du lendemain.",
  hierarchy: "Retrouvez votre manager, votre équipe et l'organigramme.",
  presence: "Qui est présent aujourd'hui, demain, cette semaine ou le mois prochain.",
  journal: "Consultez l'historique des connexions.",
  admin: "Gérez les comptes, les rôles et les droits de lecture ou d'écriture.",
  creator: "Gérez la visibilité des onglets selon chaque profil."
};

const GUIDE_INNER = {
  global: [
    { page: "global", selector: "[data-guide='global-period']", title: "Filtres", body: "Vue globale, un collaborateur, ou une équipe via son manager. La vacation (CS, CES, R&D, Administration) affine la liste. Actualiser recharge les heures de la période." },
    { page: "global", selector: "[data-guide='global-kpi']", title: "Indicateurs", body: "Suivez les heures réalisées, les collaborateurs actifs, l'absentéisme, les retards, les heures supplémentaires et les demandes de rectifications. Le taux d'absentéisme rapporte les absences justifiées, injustifiées, les départs et le cumul des retards aux heures planifiées en télétravail et en présence." },
    { page: "global", selector: "[data-guide='global-charts']", title: "Graphiques", body: "Visualisez la charge du jour, la répartition entre site et télétravail, et les incidents d'assiduité par département." },
    { page: "global", selector: "[data-guide='global-abs']", title: "Absences et retards", body: "Le focus par collaborateur reprend les incidents enregistrés : les absences justifiées et injustifiées, ainsi que les retards et les départs." }
  ],
  "team-punches": [
    { page: "team-punches", selector: "[data-guide='team-filters']", title: "Filtres", body: "Choisissez le périmètre, les dates et le collaborateur. Le bouton « Actualiser » recharge la liste, et « Exporter CSV » télécharge les résultats affichés." },
    { page: "team-punches", selector: "[data-guide='team-corrections']", title: "Demandes de rectification", body: "Retrouvez les demandes de correction d'entrée, de pause ou de sortie envoyées par les collaborateurs de l'équipe." },
    { page: "team-punches", selector: "[data-guide='team-delays']", title: "Retards à valider", body: "Chaque ligne distingue le retard d'arrivée et le retard de pause déjeuner. Validez le retard concerné, ou rectifiez l'horaire d'entrée ou de reprise." },
    { page: "team-punches", selector: "[data-guide='team-roster']", title: "Collaborateurs", body: "Retrouvez le matricule, le manager, le nom, le prénom, la BU, la présence et le nombre de demandes de rectification de chaque collaborateur." },
    { page: "team-punches", selector: "[data-guide='team-detail']", title: "Détail du jour", body: "Consultez l'entrée, la pause, la sortie, l'heure rectifiée, l'auteur de la modification et le motif avec horodatage." }
  ],
  reports: [
    { page: "reports", selector: "[data-guide='eds-inbox']", title: "Validations", body: "Repérez les rectifications et les demandes à traiter avant la paie." },
    { page: "reports", selector: "[data-guide='eds-period']", title: "Période EDS", body: "Le cycle commence le 21 et se termine le 20. La colonne « Date », par exemple 12-2026, indique le mois de paie." },
    { page: "reports", selector: "[data-guide='eds-exports']", title: "Exports", body: "Téléchargez les éléments de paie du mois en cours, puis l'EDS consolidé, les absences et les retards." },
    { page: "reports", selector: "[data-guide='eds-preview']", title: "Aperçu", body: "Ce tableau présente l'ensemble du cycle. Utilisez la recherche pour filtrer par nom ou matricule. Un mois clos ne peut plus être modifié." }
  ],
  leave: [
    { page: "leave", selector: "[data-guide='leave-balances']", title: "Soldes", body: "Consultez vos congés payés et vos RTT restants." },
    { page: "leave", selector: "[data-guide='leave-calendar']", title: "Calendrier", body: "Visualisez les absences du mois. Les jours en surbrillance signalent plusieurs absences simultanées." },
    { page: "leave", selector: "[data-guide='leave-pending']", title: "À valider", body: "Retrouvez les demandes qui attendent votre visa. Les boutons « Valider » et « Refuser » s'affichent sur chaque ligne." },
    { page: "leave", selector: "[data-guide='leave-mine']", title: "Mes demandes", body: "Consultez l'historique de vos demandes et leur statut." }
  ],
  attestations: [
    { page: "attestations", selector: "[data-guide='hr-inbox']", title: "À valider", body: "Retrouvez les demandes RH de votre équipe en attente. Un visa RH ou un visa Direction suffit." },
    { page: "attestations", selector: "[data-guide='hr-advance']", title: "Avance sur salaire", body: "Sélectionnez le type « Normale » ou « Exceptionnelle », indiquez un montant supérieur à zéro et précisez le motif. Le versement intervient le 15 ou le 16 du mois en cours." },
    { page: "attestations", selector: "[data-guide='leave-form']", title: "Demande absence", body: "Le départ anticipé concerne la journée en cours. Indiquez l'heure de départ et un commentaire." },
    { page: "attestations", selector: "[data-guide='hr-other']", title: "Autres demandes", body: "Indiquez le type de demande et le motif. Cliquez sur « Envoyer » pour transmettre votre demande aux RH." },
    { page: "attestations", selector: "[data-guide='hr-mine']", title: "Mes demandes", body: "Suivez l'avancement de vos demandes : prise en charge, validation ou refus." }
  ],
  planning: [
    { page: "planning", selector: "[data-guide='planning-tools']", title: "Outils", body: "Choisissez entre Planning, Log et Écarts. Le département et le mois modifient la vue. Le bouton « Générer » propose le planning de télétravail du mois." },
    { page: "planning", selector: "[data-guide='planning-corrections']", title: "Demandes de rectification", body: "Les demandes de correction des collaborateurs s'affichent au-dessus des retards à valider." },
    { page: "planning", selector: "[data-guide='planning-grid']", title: "Grille", body: "Chaque ligne correspond à une personne. Utilisez la recherche pour filtrer par nom ou matricule. Les couleurs indiquent le lieu de travail du jour." }
  ],
  events: [
    { page: "events", selector: "[data-guide='events-birthdays']", title: "Anniversaires", body: "Consultez les anniversaires du jour et du lendemain. Les initiales s'affichent, et le nom complet apparaît au survol." },
    { page: "events", selector: "[data-guide='events-form']", title: "Publier", body: "Renseignez le titre, le type, la visibilité, les dates, le lieu et l'affiche. L'événement apparaît ensuite dans la liste." },
    { page: "events", selector: "[data-guide='events-list']", title: "À venir", body: "Consultez les prochains événements. Cliquez sur une carte pour afficher son détail." }
  ],
  hierarchy: [
    { page: "hierarchy", selector: "[data-guide='hierarchy-line']", title: "Ligne et équipe", body: "Votre manager apparaît en haut, suivi des personnes qui vous sont rattachées." },
    { page: "hierarchy", selector: "[data-guide='hierarchy-tree']", title: "Arborescence", body: "Utilisez la recherche pour filtrer par nom ou matricule. Les vignettes sont repliées par défaut : développez-en une pour afficher l'équipe correspondante." }
  ],
  presence: [
    { page: "presence", selector: "[data-guide='presence-kpis']", title: "Le jour affiché", body: "Chaque compteur indique un statut. Cliquez-le pour filtrer la liste." },
    { page: "presence", selector: "[data-guide='presence-board']", title: "Votre ligne", body: "Ouvrez une case de votre ligne et choisissez un statut. Les autres lignes sont en lecture seule." }
  ],
  journal: [
    { page: "journal", selector: "[data-guide='journal-filters']", title: "Filtres", body: "Sélectionnez les dates et recherchez par nom ou matricule. Le bouton « Actualiser » recharge le journal, et « Exporter CSV » télécharge les lignes affichées." },
    { page: "journal", selector: "[data-guide='journal-summary']", title: "Synthèse", body: "Retrouvez le nombre de sessions, les connexions encore ouvertes et les sessions closes." },
    { page: "journal", selector: "[data-guide='journal-table']", title: "Tableau", body: "Consultez l'entrée, la sortie, la durée et le statut de chaque session. Cliquez sur le titre d'une colonne pour la trier ou la filtrer. Le bouton « Plein écran » agrandit le tableau." }
  ],
  admin: [
    { page: "admin", selector: "[data-guide='admin-users']", title: "Comptes", body: "Recherchez un compte par nom, rôle ou manager. Le bouton « Gérer » ouvre la fiche, où vous modifiez le rôle et l'équipe, et cochez les cases Visibilité, Lecture et Écriture pour chaque module." },
    { page: "admin", selector: "[data-guide='admin-hours']", title: "Horaires", body: "Définissez le fuseau horaire de l'entreprise, ainsi que les heures d'entrée et de sortie de chaque département." }
  ],
  creator: [
    { page: "creator", selector: "[data-guide='creator-matrix']", title: "Visibilité", body: "Une case par onglet et par profil (administrateur, manager, collaborateur). Décocher une case masque l'onglet concerné. Les droits de sécurité restent appliqués." }
  ]
};

function guideSteps() {
  if (!demoMode && !guideForced) return GUIDE_STEPS;
  const steps = [];
  getNavigationItems().forEach(([pageId, label]) => {
    steps.push({
      page: pageId,
      selector: `.sidebar nav [data-page='${pageId}']`,
      title: label,
      body: GUIDE_TAB_COPY[pageId] || pages[pageId]?.[1] || ""
    });
    if (pageId === "home") steps.push(...GUIDE_HOME_STEPS);
    else if (pageId === "pointeuse") steps.push(...GUIDE_POINTEUSE_STEPS);
    else if (GUIDE_INNER[pageId]) steps.push(...GUIDE_INNER[pageId]);
  });
  return steps;
}

function resetDemoGuide() {
  guideActive = false;
  guideIndex = 0;
  guideNavPending = false;
  guideForced = false;
  document.getElementById("first-login-guide")?.remove();
  document.body.classList.remove("guide-open");
}

function guideShouldShow() {
  if (!session?.user && !demoMode) return false;
  if (appData.loading || appData.error) return false;
  if (guideForced) return true;
  if (!demoMode && !hasFirstLoginTabs()) return false;
  return guideBeginVisit();
}

function startGuide() {
  guideForced = true;
  guideActive = false;
  guideIndex = 0;
  guideNavPending = false;
  try { sessionStorage.setItem(guideVisitKey(), "open"); } catch (_) { /* navigation privée */ }
  document.getElementById("first-login-guide")?.remove();
  document.body.classList.remove("guide-open");
  syncFirstLoginGuide();
}

function guideClose(done) {
  guideActive = false;
  guideIndex = 0;
  guideNavPending = false;
  if (done) guideForced = false;
  if (done) {
    try { sessionStorage.setItem(guideVisitKey(), "closed"); } catch (_) { /* navigation privée */ }
  }
  document.getElementById("first-login-guide")?.remove();
  document.body.classList.remove("guide-open");
}

function guidePlace(step, target) {
  let node = target;
  while (node) {
    if (node.tagName === "DETAILS") node.open = true;
    node = node.parentElement;
  }
  if (target.closest(".sidebar") && window.innerWidth < 980) {
    document.querySelector(".sidebar")?.classList.add("open");
  }
  const tall = target.getBoundingClientRect().height > window.innerHeight - 220;
  target.scrollIntoView({ block: tall ? "start" : "nearest", inline: "nearest" });
  const rect = target.getBoundingClientRect();
  let layer = document.getElementById("first-login-guide");
  if (!layer) {
    layer = document.createElement("div");
    layer.id = "first-login-guide";
    layer.className = "guide-layer";
    document.body.appendChild(layer);
  }
  const steps = guideSteps();
  const last = guideIndex >= steps.length - 1;
  layer.innerHTML = `
    <div class="guide-spot"></div>
    <div class="guide-card" role="dialog" aria-modal="true" aria-labelledby="guide-title">
      <div class="guide-progress">Étape ${guideIndex + 1} / ${steps.length}</div>
      <h3 id="guide-title">${escapeHtml(step.title)}</h3>
      <p>${escapeHtml(step.body)}</p>
      <div class="guide-actions">
        <button type="button" class="outline-button" data-guide-skip>Passer</button>
        <span>
          ${guideIndex > 0 ? `<button type="button" class="outline-button" data-guide-prev>Précédent</button>` : ""}
          <button type="button" class="primary" data-guide-next>${last ? "Terminer" : "Suivant"}</button>
        </span>
      </div>
    </div>`;
  const pin = (el, frame) => {
    if (!el || typeof el.animate !== "function") return;
    el.getAnimations().forEach((anim) => anim.cancel());
    el.animate([frame], { duration: 1, fill: "forwards" });
  };
  pin(layer.querySelector(".guide-spot"), {
    top: `${Math.max(8, rect.top - 6)}px`,
    left: `${Math.max(8, rect.left - 6)}px`,
    width: `${Math.max(24, rect.width + 12)}px`,
    height: `${Math.max(24, rect.height + 12)}px`
  });
  const card = layer.querySelector(".guide-card");
  const cardBox = card?.getBoundingClientRect() || { width: 360, height: 190 };
  const viewH = window.innerHeight;
  let cardTop;
  if (rect.bottom + 12 + cardBox.height <= viewH - 12) cardTop = rect.bottom + 12;
  else if (rect.top - 12 - cardBox.height >= 12) cardTop = rect.top - 12 - cardBox.height;
  else cardTop = viewH - cardBox.height - 16;
  cardTop = Math.max(12, cardTop);
  const left = Math.max(12, Math.min(rect.left, window.innerWidth - cardBox.width - 12));
  pin(card, { top: `${Math.round(cardTop)}px`, left: `${Math.round(left)}px`, bottom: "auto" });
  document.body.classList.add("guide-open");
  layer.querySelector("[data-guide-skip]")?.addEventListener("click", () => guideClose(true));
  layer.querySelector("[data-guide-prev]")?.addEventListener("click", () => {
    guideIndex = Math.max(0, guideIndex - 1);
    syncFirstLoginGuide();
  });
  layer.querySelector("[data-guide-next]")?.addEventListener("click", () => {
    if (last) guideClose(true);
    else {
      guideIndex += 1;
      syncFirstLoginGuide();
    }
  });
  layer.querySelector("[data-guide-next]")?.focus();
}

function syncFirstLoginGuide() {
  if (!guideShouldShow()) {
    if (guideActive || document.getElementById("first-login-guide")) guideClose(false);
    return;
  }
  if (!guideActive) {
    guideActive = true;
    guideIndex = 0;
  }
  const step = guideSteps()[guideIndex];
  if (!step) {
    guideClose(true);
    return;
  }
  if (currentPage !== step.page) {
    if (!guideNavPending) {
      guideNavPending = true;
      Promise.resolve(navigateToPage(step.page)).finally(() => { guideNavPending = false; });
    }
    return;
  }
  const target = document.querySelector(step.selector);
  if (!target) {
    guideIndex += 1;
    syncFirstLoginGuide();
    return;
  }
  guidePlace(step, target);
}

if (!window.__humanaGuideBound) {
  window.__humanaGuideBound = true;
  window.addEventListener("resize", () => {
    if (guideActive) syncFirstLoginGuide();
  });
}

function renderApp() {
  if (!ensureAccessiblePage()) return;
  clearJournalFsRoot();
  if (session?.user) ensureStatusClockFromShift();
  if (session?.user && !lateReminderWatcher && !portalMode) {
    startLateReminderWatcher();
  }
  const name = getUserName();
  const email = session?.user?.email || "collaborateur@entreprise.fr";
  const initials = profileInitials(name);
  const safeName = escapeHtml(name);
  const safeEmail = escapeHtml(email);
  const safeInitials = escapeHtml(initials);

  app.innerHTML = `
    <div class="app-shell" data-current-page="${currentPage}">
      <aside class="sidebar">
        <button type="button" class="brand brand-home" id="brand-home" aria-label="Retour à l'accueil">
          ${daylyxLockupMarkup("is-compact is-static")}
        </button>
        <button class="close-menu" type="button" aria-label="Fermer"></button>
        <nav>${getNavigationItems().map((item) => `
          <button type="button" data-page="${item[0]}" class="${currentPage === item[0] ? "active" : ""}">
            ${item[1]}${navBadge(item[0])}
          </button>`).join("")}</nav>
        <div class="sidebar-bottom">
          <button type="button" id="open-guide" class="sidebar-tuto">Tutorial</button>
          <div class="user-card">${profileNoticeMarkup(safeInitials)}<div class="user-card-text"><button type="button" class="user-card-name" id="open-own-profile" title="${safeName}">${safeName}</button><span class="user-card-email" title="${safeEmail}">${safeEmail}</span>${renderUserRolePills()}</div><button type="button" id="logout" class="logout-btn" aria-label="Se déconnecter">Sortir</button></div>
        </div>
      </aside>
      <button class="backdrop" type="button" aria-label="Fermer le menu"></button>
      <main class="main-content">
        <header class="topbar">
          <button class="menu-button" type="button" aria-label="Menu"></button>
          <div class="topbar-page">${pages[currentPage][0]}</div>
          <div class="topbar-actions">${payrollHeaderButton()}${demoPersonaSwitch()}${demoMode ? `<span class="demo-pill">Mode démo</span>` : ""}${topbarTimelineMarkup()}${workStatusPickerMarkup()}${themeToggleMarkup()}</div>
        </header>
        <div class="page">
          ${pages[currentPage][1] ? `<header class="page-heading"><p>${currentPage === "planning" && planningOwnView() ? "Votre planning du mois." : pages[currentPage][1]}</p></header>` : ""}
          <div id="page-content" class="page-content">${pageContent()}</div>
        </div>
      </main>
    </div>`;

  bindAppEvents();
  playViewAnimations();
  window.HumanaAnimations?.scan?.(document);
  syncLunchResumeUi();
  syncFirstLoginGuide();
}

function minutesFromHhmm(value) {
  const [hours, minutes] = String(value || "00:00").split(":").map(Number);
  return (hours || 0) * 60 + (minutes || 0);
}

function isWeekendDate(date) {
  const day = date.getDay();
  return day === 0 || day === 6;
}

function defaultHolidayCalendarForShift(shiftCode) {
  const code = String(shiftCode || "").toLowerCase();
  return code === "rnd" || code === "adm" ? "ma" : "fr";
}

function normalizeHolidayCalendar(value, shiftCode) {
  const raw = String(value || "").toLowerCase();
  if (raw === "fr" || raw === "ma") return raw;
  return defaultHolidayCalendarForShift(shiftCode);
}

function getHolidayCalendar(profile = appData.profile) {
  return normalizeHolidayCalendar(profile?.holiday_calendar, profile?.shift_code);
}

function holidaysForCalendar(calendar) {
  return normalizeHolidayCalendar(calendar) === "fr" ? FR_HOLIDAYS : MA_HOLIDAYS;
}

const holidaySetMemo = new Map();

function holidaySet(profile = appData.profile) {
  const calendar = getHolidayCalendar(profile);
  if (!holidaySetMemo.has(calendar)) {
    holidaySetMemo.set(calendar, new Set(holidaysForCalendar(calendar)));
  }
  return holidaySetMemo.get(calendar);
}

function isHolidayKey(dayKey, profile = appData.profile) {
  const key = String(dayKey || "").slice(0, 10);
  if (key.slice(5) === "01-01") return true;
  return holidaySet(profile).has(key);
}

function isWorkingDayKey(dayKey, profile = appData.profile) {
  const date = parseLocalDate(dayKey);
  if (!date || Number.isNaN(date.getTime())) return false;
  return !isWeekendDate(date) && !isHolidayKey(dayKey, profile);
}

function countWorkingDays(start, end, profile = appData.profile) {
  const startDate = parseLocalDate(start);
  const endDate = parseLocalDate(end);
  if (endDate < startDate) return 0;
  let count = 0;
  const cursor = new Date(startDate);
  while (cursor <= endDate) {
    const key = toDateKey(cursor);
    if (isWorkingDayKey(key, profile)) count += 1;
    cursor.setDate(cursor.getDate() + 1);
  }
  return Math.max(count, 0);
}

function roundUpOneDecimal(value) {
  return Math.ceil(Number(value) * 10 - 1e-9) / 10;
}

function getFrMaOffsetHours(date = new Date()) {
  const year = date.getFullYear();
  const lastSunday = (month) => {
    const last = new Date(year, month + 1, 0);
    last.setDate(last.getDate() - last.getDay());
    return last;
  };
  const summerStart = lastSunday(2);
  const summerEnd = lastSunday(9);
  return date >= summerStart && date < summerEnd ? 2 : 1;
}

function isRamadanDay(dayKey) {
  return dayKey >= RAMADAN_2026.start && dayKey <= RAMADAN_2026.end;
}

function getProfileShift(profile = appData.profile) {
  const code = String(profile?.shift_code || "").toLowerCase();
  if (SHIFT_PRESETS[code]) return resolveShiftPreset(code);
  const dept = String(profile?.department || profile?.job_title || "").toLowerCase();
  if (dept.includes("r&d") || dept.includes("r et d") || /\brd\b/.test(dept)) return resolveShiftPreset("rnd");
  if (/\bces\b/.test(dept)) return resolveShiftPreset("ces");
  if (/administration|administratif/.test(dept)) return resolveShiftPreset("adm");
  return resolveShiftPreset("cs");
}

function getActiveShift(profile, dayKey = toDateKey(new Date())) {
  const base = { ...getProfileShift(profile) };
  if (isRamadanDay(dayKey)) {
    base.lunchMin = 30;
    base.label = `${base.label} · Ramadan`;
  }
  return base;
}

function getLeaveGrade(profile = appData.profile) {
  const explicit = String(profile?.leave_grade || "").toLowerCase();
  if (LEAVE_ACCRUAL[explicit]) return explicit;
  const title = String(profile?.job_title || "").toLowerCase();
  if (title.includes("codir") || title.includes("directeur")) return "codir";
  if (["manager", "traffic", "admin", "admin_auto", "creator"].includes(profile?.role)) return "manager";
  return "employee";
}

function monthsBetween(startDate, endDate) {
  const start = new Date(startDate);
  const end = new Date(endDate);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) return 0;
  return (end.getFullYear() - start.getFullYear()) * 12 + (end.getMonth() - start.getMonth()) + (end.getDate() >= start.getDate() ? 0 : -1) + 1;
}

function getHiredAt(profile = appData.profile) {
  return profile?.hired_at || profile?.hiredAt || "";
}

function seniorityMonths(profile = appData.profile, at = new Date()) {
  const hired = getHiredAt(profile);
  if (!hired) return 12;
  return Math.max(0, monthsBetween(hired, at));
}

function accruedLeaveDays(profile = appData.profile, at = new Date()) {
  const rate = LEAVE_ACCRUAL[getLeaveGrade(profile)] || 1.5;
  return roundUpOneDecimal(Math.max(0, seniorityMonths(profile, at)) * rate);
}

function recoveryDaysForYear(year = new Date().getFullYear(), profile = appData.profile) {
  const prefix = String(year);
  const own = new Set(holidaysForCalendar(getHolidayCalendar(profile)).filter((day) => day.startsWith(prefix)));
  const other = holidaysForCalendar(getHolidayCalendar(profile) === "fr" ? "ma" : "fr")
    .filter((day) => day.startsWith(prefix));
  return other.filter((day) => {
    const date = parseLocalDate(day);
    return date && !Number.isNaN(date.getTime()) && !isWeekendDate(date) && !own.has(day);
  }).length;
}

function leaveNeedsAttachment(type) {
  const def = getAbsenceDef(type);
  if (def) return Boolean(def.attachment);
  const normalized = foldAbsenceText(type);
  return !normalized.includes("paye") && !normalized.includes("recup");
}

function leaveIsHoursUnit(typeOrRequest) {
  if (typeOrRequest && typeof typeOrRequest === "object") {
    const unit = String(typeOrRequest.unit || "").toLowerCase();
    if (unit === "hours") return true;
    if (unit === "days" || unit === "half") return false;
    typeOrRequest = typeOrRequest.type || typeOrRequest.leave_type || "";
  }
  const def = getAbsenceDef(typeOrRequest);
  if (def?.unit === "hours") return true;
  const normalized = foldAbsenceText(typeOrRequest);
  return normalized.includes("retard") || normalized === "depart" || normalized.includes("depart anticipe");
}

function isDirecteurLike(profile) {
  if (!profile) return false;
  const grade = String(profile.leave_grade || "").toLowerCase();
  const title = foldAbsenceText(profile.job_title || "");
  return grade === "codir" || title.includes("directeur") || title.includes("directrice") || title.includes("codir");
}

function getLineManagers(userId) {
  const managers = [];
  const seen = new Set();
  let current = profileById(userId) || appData.profile;
  for (let index = 0; index < 6; index += 1) {
    const managerId = current?.manager_id;
    if (!managerId || seen.has(managerId)) break;
    const manager = profileById(managerId);
    if (!manager) break;
    seen.add(managerId);
    managers.push(manager);
    current = manager;
  }
  return managers;
}

function getRhProfiles(excludeId = "") {
  return (appData.orgProfiles || []).filter((profile) => (
    isRhRole(profile.role) && profile.id && profile.id !== excludeId
  ));
}

function leaveChainLabel(chain) {
  return (chain || []).map((item) => item.role).join(" → ");
}

function getLeaveValidatorChain(userId) {
  const labels = ["Manager N+1", "OPS manager N+2"];
  const managers = getLineManagers(userId);
  const line = [];
  let director = null;
  managers.forEach((manager, index) => {
    if (director) return;
    const isLast = index === managers.length - 1;
    if (isDirecteurLike(manager) || index >= 2 || (isLast && index >= 1)) {
      director = manager;
      return;
    }
    line.push(manager);
  });

  const chain = line.map((manager, index) => ({
    step: index + 1,
    id: manager.id,
    ids: [manager.id],
    name: manager.full_name,
    role: labels[index] || `Manager N+${index + 1}`,
    sharedFinal: false
  }));

  const finalIds = [...new Set([
    ...(director ? [director.id] : []),
    ...getRhProfiles(userId).map((profile) => profile.id)
  ])].filter(Boolean);

  if (finalIds.length) {
    const hasDirector = Boolean(director) || finalIds.some((id) => isDirecteurLike(profileById(id)));
    const hasRh = finalIds.some((id) => isRhRole(profileById(id)?.role));
    const role = hasDirector && hasRh ? "Directeur / RH" : (hasDirector ? "Directeur" : "RH");
    chain.push({
      step: chain.length + 1,
      id: finalIds[0],
      ids: finalIds,
      name: finalIds.map((id) => profileById(id)?.full_name).filter(Boolean).join(" · ") || role,
      role,
      sharedFinal: true
    });
  } else if (!chain.length) {
    chain.push({
      step: 1,
      id: session?.user?.id,
      ids: [session?.user?.id].filter(Boolean),
      name: "RH",
      role: "RH",
      sharedFinal: true
    });
  } else {
    chain[chain.length - 1].sharedFinal = true;
  }
  return chain;
}

function leaveRangesOverlap(aStart, aEnd, bStart, bEnd) {
  return parseLocalDate(aStart) <= parseLocalDate(bEnd) && parseLocalDate(bStart) <= parseLocalDate(aEnd);
}

function hasOverlappingLeave(start, end, ignoreId = "") {
  return getLeaveRequests().some((request) => {
    if (String(request.id) === String(ignoreId)) return false;
    const status = String(request.status || "").toLowerCase();
    if (status.includes("refus")) return false;
    return leaveRangesOverlap(start, end, request.start, request.end);
  });
}

const demoGtaStoreMemo = new Map();

function getGtaStore(key, fallback = []) {
  if (usesDatabase()) return appData[key] || fallback;
  const cacheKey = `${storagePrefix()}|${key}`;
  if (demoGtaStoreMemo.has(cacheKey)) return demoGtaStoreMemo.get(cacheKey);
  const rows = loadStore(key, fallback);
  demoGtaStoreMemo.set(cacheKey, rows);
  return rows;
}

function saveGtaStore(key, value) {
  saveStore(key, value);
  appData[key] = value;
}

function getPunchCorrections() {
  return getGtaStore("punchCorrections", []);
}

function getOvertimeRequests() {
  return getGtaStore("overtimeRequests", []);
}

function getActivityEntries() {
  return getGtaStore("activityEntries", []);
}

function correctionsThisMonth(userId = session?.user?.id) {
  const monthKey = toDateKey(new Date()).slice(0, 7);
  return getPunchCorrections().filter((item) => (item.userId || item.user_id) === userId && String(item.created || item.created_at || "").slice(0, 7) === monthKey);
}

function approvedOvertimeHours(userId, dayKey) {
  return getOvertimeRequests()
    .filter((item) => (item.userId || item.user_id) === userId && (item.date || item.work_date) === dayKey && String(item.status || "").toLowerCase().includes("approuv"))
    .reduce((total, item) => total + Number(item.hours || 0), 0);
}

function isDirectorJobProfile(profile) {
  const title = foldAbsenceText(`${profile?.job_title || ""} ${profile?.job_profile || ""}`);
  return /(^|[^a-z])directeur([^a-z]|$)/.test(title) || /(^|[^a-z])directrice([^a-z]|$)/.test(title);
}

function isAdminVacationProfile(profile) {
  return planningDeptOf(profile || {}) === "adm" || isDirectorJobProfile(profile);
}

function adminVacationInternalDay(profile, row) {
  if (!isAdminVacationProfile(profile)) return false;
  if (row?.adminVacationCredit) return true;
  return !(row?.punches || []).length;
}

function adminVacationShiftEnded(profile, dayKey) {
  const key = String(dayKey || "").slice(0, 10);
  const today = companyDateKey();
  if (!key || key > today) return false;
  if (key < today) return true;
  return companyMinutesOfDay(new Date()) >= minutesFromHhmm(getActiveShift(profile, key).end);
}

function planningPresenceSlots(userId, dayKey) {
  const slots = planningDaySlots(userId, dayKey);
  if (!slots.length) return null;
  if (slots.some((item) => PLANNING_ABSENCE_CODES.has(String(item.kind || "").toUpperCase()))) return null;
  const presence = slots.filter((item) => {
    const kind = String(item.kind || "").toUpperCase();
    return (kind === "PR" || kind === "TT") && Number(item.hours || 0) > 0;
  });
  return presence.length ? presence : null;
}

function shouldCreditAdminVacationDay(profile, dayKey, dayRow, leavesByUser) {
  if (!isAdminVacationProfile(profile) || !profile?.id) return false;
  if (!profileActiveOnDay(profile, dayKey) || !adminVacationShiftEnded(profile, dayKey)) return false;
  if (isHolidayKey(dayKey, profile)) return false;
  if (dayRow && ((dayRow.punches || []).length || Number(dayRow.workedMs) > 0)) return false;
  const leaves = leavesByUser
    ? leavesForIndexedDay(leavesByUser, profile.id, dayKey)
    : getPlanningLeaves().filter((item) => (
      (item.userId || item.user_id) === profile.id && leaveCoversPlanningDay(item, dayKey)
    ));
  if (leaves.length) return false;
  return Boolean(planningPresenceSlots(profile.id, dayKey));
}

function adminVacationCreditRow(profile, dayKey) {
  const shift = getActiveShift(profile, dayKey);
  const slots = planningPresenceSlots(profile.id, dayKey) || [];
  const remote = slots.some((item) => String(item.kind || "").toUpperCase() === "TT");
  const plannedHours = Number(shift.plannedHours) || 8;
  return {
    userId: profile.id,
    name: profile.full_name,
    email: profile.email,
    dayKey,
    punches: [],
    startTime: companyDateTimeIso(dayKey, shift.start),
    endTime: companyDateTimeIso(dayKey, shift.end),
    autoOut: false,
    breakDurationMs: (Number(shift.lunchMin) || 60) * 60000,
    workedMs: plannedHours * 3600000,
    workLocation: remote ? "remote" : "onsite",
    isDayClosed: true,
    hasStarted: true,
    isToday: dayKey === companyDateKey(),
    matricule: getProfileMatricule(profile.id),
    managerName: getManagerNameForProfile(profile.id),
    adminVacationCredit: true
  };
}

function adminVacationCreditProfiles(teamPunchesRows) {
  const ids = new Set();
  const add = (profile) => {
    if (profile?.id) ids.add(profile.id);
  };
  add(appData.profile);
  (getTeamPunchProfiles() || []).forEach(add);
  (getReportProfiles() || []).forEach(add);
  (teamPunchesRows || []).forEach((row) => {
    const userId = row?.user_id || row?.userId;
    if (userId) ids.add(userId);
  });
  return [...ids]
    .map((id) => profileById(id) || (appData.profile?.id === id ? appData.profile : null))
    .filter((profile) => isAdminVacationProfile(profile));
}

function eachDateKey(startStr, endStr, visit) {
  const cursor = parseLocalDate(startStr);
  const end = parseLocalDate(endStr);
  if (Number.isNaN(cursor.getTime()) || Number.isNaN(end.getTime())) return;
  while (cursor <= end) {
    visit(toDateKey(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }
}

function appendAdminVacationCreditDays(dailyRows, teamPunchesRows, startStr, endStr) {
  const rows = [...(dailyRows || [])];
  const existing = new Set(rows.map((row) => `${row.userId}|${row.dayKey}`));
  const leavesByUser = indexLeavesByUser(getPlanningLeaves());
  adminVacationCreditProfiles(teamPunchesRows).forEach((profile) => {
    eachDateKey(startStr, endStr, (dayKey) => {
      const key = `${profile.id}|${dayKey}`;
      if (existing.has(key)) return;
      if (!shouldCreditAdminVacationDay(profile, dayKey, null, leavesByUser)) return;
      rows.push(adminVacationCreditRow(profile, dayKey));
      existing.add(key);
    });
  });
  return rows;
}

function analyzeWorkedDay(row, profile) {
  const dayKey = row.dayKey;
  const shift = getActiveShift(profile, dayKey);
  const importedHours = importedPlannedHours(profile?.id || row.userId, dayKey);
  const plannedHours = importedHours == null
    ? (isWorkingDayKey(dayKey, profile) ? shift.plannedHours : 0)
    : importedHours;
  const plannedMs = plannedHours * 3600000;
  const adminInternal = adminVacationInternalDay(profile, row);
  const realizedMs = adminInternal && row?.adminVacationCredit
    ? (Number(shift.plannedHours) || 8) * 3600000
    : (row.workedMs || 0);
  const startMin = row.startTime ? Math.floor(companyMinutesOfDay(row.startTime)) : null;
  const shiftStart = shiftArrivalLimitMin(shift);
  const startDelayMin = adminInternal || plannedMs <= 0 || startMin == null ? 0 : Math.max(0, startMin - shiftStart);
  const breakMin = Math.round((Number(row.breakDurationMs) || 0) / 60000);
  const lunchDelayMin = adminInternal || plannedMs <= 0 ? 0 : Math.max(0, breakMin - (Number(shift.lunchMin) || 60));
  const delayMin = startDelayMin + lunchDelayMin;
  const missingMs = Math.max(0, plannedMs - realizedMs);
  const extraMs = Math.max(0, realizedMs - plannedMs);
  const otApproved = approvedOvertimeHours(row.userId, dayKey) * 3600000;
  const payableOtMs = Math.min(extraMs, otApproved);
  return {
    plannedMs,
    realizedMs,
    delayMin,
    startDelayMin,
    lunchDelayMin,
    missingMs,
    extraMs,
    payableOtMs,
    shift
  };
}

function edsRangeForPayrollMonth(year, monthIndex) {
  const start = new Date(year, monthIndex - 1, 21);
  const end = new Date(year, monthIndex, 20);
  return { start: toDateKey(start), end: toDateKey(end) };
}

function defaultEdsRange(fromDate = new Date()) {
  const year = fromDate.getFullYear();
  const month = fromDate.getMonth();
  // Cycle 21→20 : à partir du 21, on est déjà dans le mois de paie suivant.
  const payrollMonth = fromDate.getDate() >= 21 ? month + 1 : month;
  return edsRangeForPayrollMonth(year, payrollMonth);
}

function ensureEdsFilters() {
  if (!edsFilters.start || !edsFilters.end || edsFilters.end < edsFilters.start) {
    const range = defaultEdsRange();
    edsFilters.start = range.start;
    edsFilters.end = range.end;
  }
  return edsFilters;
}

function getEdsRange() {
  const filters = ensureEdsFilters();
  return { start: filters.start, end: filters.end };
}

function edsPeriodLabel(range = getEdsRange()) {
  return `du ${formatDate(parseLocalDate(range.start))} au ${formatDate(parseLocalDate(range.end))}`;
}

function edsFilterMarkup() {
  const range = getEdsRange();
  const count = getReportProfiles().length;
  return `
    <article class="card form-card page-spacer" data-guide="eds-period">
      <p class="data-note">Retards, absences, jours travaillés et heures supplémentaires sont calculés depuis les pointages, congés et plannings de la période.</p>
      <form id="eds-filter" class="feature-form team-punches-filter">
        <div class="form-row">
          <label>
            Du
            <input type="date" name="start" value="${escapeHtml(range.start)}" required>
          </label>
          <label>
            Au
            <input type="date" name="end" value="${escapeHtml(range.end)}" required>
          </label>
        </div>
        <p class="hierarchy-meta" id="eds-cycle-hint">Période ${edsPeriodLabel(range)} · ${count} collaborateur${count > 1 ? "s" : ""}.</p>
        ${edsPeriodIsOpen(range) ? "" : `<p class="data-note">Cette période est close. La modification s'arrête à minuit le dernier jour du mois.</p>`}
        <div class="team-punches-actions">
          <button type="submit" class="primary">Actualiser</button>
        </div>
      </form>
    </article>`;
}

function applyEdsFilterFromForm(form) {
  const data = new FormData(form);
  const start = String(data.get("start") || "");
  const end = String(data.get("end") || "");
  if (!start || !end) {
    alert("Indiquez une date de début et une date de fin.");
    return false;
  }
  if (end < start) {
    alert("La date de fin doit être postérieure à la date de début.");
    return false;
  }
  const span = (parseLocalDate(end) - parseLocalDate(start)) / 86400000;
  if (span > 366) {
    alert("L'intervalle ne peut pas dépasser 12 mois.");
    return false;
  }
  edsFilters = { start, end };
  return true;
}

function canValidateLeave(request) {
  const owner = request.userId || request.user_id;
  const me = session?.user?.id;
  if (owner && me && owner === me) return isAdmin();
  const chain = getLeaveValidatorChain(owner || me);
  const step = Number(request.workflowStep || request.workflow_step || 1);
  const current = chain[Math.max(0, step - 1)];
  if (!current) return false;
  const ids = current.ids || (current.id ? [current.id] : []);
  if (me && ids.includes(me)) return true;
  if (current.sharedFinal && isHr()) return true;
  return isAdmin();
}

function pendingLeaveForValidator() {
  const source = usesDatabase()
    ? [...getLeaveRequests(), ...(appData.teamLeaveRequests || []).map(normalizeTeamLeaveRequest)]
    : getLeaveRequests();
  const seen = new Set();
  return source.filter((request) => {
    if (seen.has(request.id)) return false;
    seen.add(request.id);
    const status = String(request.status || "");
    if (!status.toLowerCase().includes("valider")) return false;
    return canValidateLeave(request);
  });
}

function daysBetween(start, end) {
  return Math.max(countWorkingDays(start, end), 0);
}

function openEventDetail(id) {
  if (!id) return;
  appData.eventDetailId = id;
  renderApp();
}

function closeEventDetail() {
  if (!appData.eventDetailId) return;
  appData.eventDetailId = "";
  renderApp();
}

function bindCompanyEventsPage() {
  document.querySelectorAll("[data-event-open]").forEach((element) => {
    const trigger = (event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (target.closest("[data-event-edit], [data-event-delete], a, button[type='submit']")) return;
      const explicitTrigger = target.closest("[data-event-open]");
      if (!explicitTrigger || explicitTrigger !== element) return;
      event.preventDefault();
      openEventDetail(element.dataset.eventOpen);
    };
    element.addEventListener("click", trigger);
    element.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      openEventDetail(element.dataset.eventOpen);
    });
  });

  document.querySelectorAll("[data-event-close]").forEach((element) => {
    element.addEventListener("click", (event) => {
      if (event.target !== element) return;
      closeEventDetail();
    });
  });

  if (appData.eventDetailId) {
    document.body.classList.add("event-detail-open");
    if (!window.__humanaEventEsc) {
      window.__humanaEventEsc = (event) => {
        if (event.key === "Escape") closeEventDetail();
      };
      document.addEventListener("keydown", window.__humanaEventEsc);
    }
  } else {
    document.body.classList.remove("event-detail-open");
    if (window.__humanaEventEsc) {
      document.removeEventListener("keydown", window.__humanaEventEsc);
      window.__humanaEventEsc = null;
    }
  }

  const form = document.querySelector("#event-form");
  if (form) {
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!canWriteModule("events")) return;
      const data = new FormData(event.currentTarget);
      const editingId = form.dataset.eventId || "";
      const title = String(data.get("title") || "").trim();
      const startsRaw = String(data.get("starts_at") || "");
      if (!title || !startsRaw) {
        alert("Titre et date de début obligatoires.");
        return;
      }
      const endsRaw = String(data.get("ends_at") || "");
      const startsAt = new Date(startsRaw);
      const endsAt = endsRaw ? new Date(endsRaw) : null;
      if (endsAt && endsAt < startsAt) {
        alert("La date de fin doit être postérieure au début.");
        return;
      }
      const payload = {
        title,
        description: String(data.get("description") || "").trim() || null,
        location: String(data.get("location") || "").trim() || null,
        event_type: String(data.get("event_type") || "general"),
        starts_at: startsAt.toISOString(),
        ends_at: endsAt ? endsAt.toISOString() : null,
        all_day: data.get("all_day") === "on",
        visibility: String(data.get("visibility") || "all")
      };
      const posterFile = data.get("poster");
      const posterProvided = posterFile instanceof File && posterFile.size > 0;
      const removePoster = data.get("remove_poster") === "on";
      const currentEvent = editingId ? getCompanyEvents().find((entry) => String(entry.id) === String(editingId)) : null;

      withAction(async () => {
        let uploaded = null;
        if (posterProvided) {
          if (!usesDatabase()) {
            throw new Error("Upload d'affiche indisponible en mode démo.");
          }
          uploaded = await uploadEventPosterFile(posterFile);
          payload.poster_url = uploaded.publicUrl;
          payload.poster_path = uploaded.storagePath;
        } else if (removePoster) {
          payload.poster_url = null;
          payload.poster_path = null;
        }

        try {
          if (usesDatabase()) {
            if (editingId) {
              const { error } = await supabaseClient
                .from("company_events")
                .update(payload)
                .eq("id", editingId);
              if (error) throw error;
            } else {
              const { error } = await supabaseClient
                .from("company_events")
                .insert({ ...payload, created_by: session.user.id });
              if (error) throw error;
            }

            const oldPath = currentEvent?.poster_path;
            if (oldPath && (uploaded || removePoster) && oldPath !== payload.poster_path) {
              await deleteEventPosterFile(oldPath);
            }

            await loadCompanyEvents();
          } else {
            const list = getCompanyEvents();
            if (editingId) {
              appData.companyEvents = list.map((entry) => (
                String(entry.id) === String(editingId)
                  ? { ...entry, ...payload, updated_at: new Date().toISOString() }
                  : entry
              ));
            } else {
              appData.companyEvents = [
                { id: `local-${Date.now()}`, created_at: new Date().toISOString(), created_by: session?.user?.id || null, ...payload },
                ...list
              ];
            }
          }
        } catch (error) {
          if (uploaded?.storagePath) {
            await deleteEventPosterFile(uploaded.storagePath);
          }
          throw error;
        }
        appData.eventEditingId = "";
      });
    });
  }

  document.querySelector("#event-cancel")?.addEventListener("click", () => {
    appData.eventEditingId = "";
    renderApp();
  });

  document.querySelectorAll("[data-event-edit]").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      appData.eventEditingId = button.dataset.eventEdit || "";
      appData.eventDetailId = "";
      renderApp();
      requestAnimationFrame(() => {
        document.querySelector("#event-form")?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });
  });

  document.querySelectorAll("[data-event-delete]").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      if (!isAdmin()) return;
      const id = button.dataset.eventDelete;
      if (!id) return;
      if (!window.confirm("Supprimer cet événement ? Les collaborateurs ne le verront plus.")) return;
      const target = getCompanyEvents().find((entry) => String(entry.id) === String(id));
      appData.eventDetailId = "";
      withAction(async () => {
        if (usesDatabase()) {
          const { error } = await supabaseClient
            .from("company_events")
            .delete()
            .eq("id", id);
          if (error) throw error;
          if (target?.poster_path) await deleteEventPosterFile(target.poster_path);
          await loadCompanyEvents();
        } else {
          appData.companyEvents = getCompanyEvents().filter((entry) => String(entry.id) !== String(id));
        }
        if (String(appData.eventEditingId) === String(id)) appData.eventEditingId = "";
      });
    });
  });
}

/**
 * Exécute une action UI sans tout recharger.
 * options: { timeoutMs, soft=true, reload: string[]|false, fullRender=false }
 * 2e arg numérique encore accepté (= timeoutMs) pour compatibilité.
 */
async function withAction(handler, options = {}) {
  const opts = typeof options === "number" ? { timeoutMs: options } : (options || {});
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 15000;
  const soft = opts.soft !== false;
  const fullRender = Boolean(opts.fullRender);
  const pageBefore = currentPage;
  let usedSoftBusy = false;
  try {
    if (soft && document.querySelector("#page-content")) {
      setPageBusy(true);
      usedSoftBusy = true;
    } else {
      appData.loading = true;
      renderApp();
    }
    await withTimeout(Promise.resolve().then(() => handler()), timeoutMs, "Action");
    if (usesDatabase()) {
      const keys = resolveActionReloadKeys(opts.reload, currentPage);
      invalidateDataKeys([...keys, "journal"]);
      if (keys.length) {
        await loadPageData(currentPage, { force: false });
      }
    }
    appData.error = "";
  } catch (error) {
    appData.error = formatAppError(error);
  } finally {
    if (usedSoftBusy) setPageBusy(false);
    appData.loading = false;
    const pageChanged = currentPage !== pageBefore;
    refreshAfterAction({
      full: fullRender || pageChanged || Boolean(appData.error) || !usedSoftBusy
    });
  }
}

function bindHierarchyOrgEvents() {
  document.querySelectorAll("[data-org-toggle]").forEach((button) => {
    if (button.dataset.humanaBound) return;
    button.dataset.humanaBound = "1";
    button.addEventListener("click", () => {
      const nodeId = button.dataset.orgToggle;
      if (expandedOrgNodes.has(nodeId)) expandedOrgNodes.delete(nodeId);
      else expandedOrgNodes.add(nodeId);
      refreshOrgTree();
    });
  });
  const collapseAll = document.querySelector("#org-collapse-all");
  if (collapseAll && !collapseAll.dataset.humanaBound) {
    collapseAll.dataset.humanaBound = "1";
    collapseAll.addEventListener("click", () => {
      expandedOrgNodes.clear();
      refreshOrgTree();
    });
  }
  const expandLevel = document.querySelector("#org-expand-level");
  if (expandLevel && !expandLevel.dataset.humanaBound) {
    expandLevel.dataset.humanaBound = "1";
    expandLevel.addEventListener("click", () => {
      const profiles = hierarchyVisibleProfiles();
      const query = hierarchySearch.trim();
      const fullTree = buildOrgTree(profiles);
      expandVisibleOrgLevel(query ? filterOrgTree(fullTree, query) : fullTree);
      refreshOrgTree();
    });
  }
}

function bindTablePan() {
  document.querySelectorAll(".table-wrap").forEach((wrap) => {
    if (wrap.dataset.humanaPanBound) return;
    wrap.dataset.humanaPanBound = "1";
    let dragging = false;
    let startX = 0;
    let startLeft = 0;
    wrap.addEventListener("pointerdown", (event) => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      if (event.target.closest("button, a, input, select, textarea, label")) return;
      dragging = true;
      startX = event.clientX;
      startLeft = wrap.scrollLeft;
      wrap.classList.add("is-panning");
      wrap.setPointerCapture?.(event.pointerId);
    });
    wrap.addEventListener("pointermove", (event) => {
      if (!dragging) return;
      wrap.scrollLeft = startLeft - (event.clientX - startX);
    });
    const stop = () => {
      dragging = false;
      wrap.classList.remove("is-panning");
    };
    wrap.addEventListener("pointerup", stop);
    wrap.addEventListener("pointercancel", stop);
  });
}

function bindHrDropdowns() {
  const syncOtherDetail = (root) => {
    const field = root.closest("form")?.querySelector("[data-other-detail]");
    if (!field) return;
    const hasOther = [...root.querySelectorAll('input[name="types"]:checked')]
      .some((input) => input.value === OTHER_REQUEST_CUSTOM);
    field.hidden = !hasOther;
    const detail = field.querySelector("input, textarea");
    if (detail) detail.required = hasOther;
  };

  document.querySelectorAll("[data-hr-dropdown]").forEach((root) => {
    const toggle = root.querySelector("[data-hr-toggle]");
    const summary = root.querySelector("[data-hr-summary]");
    const form = root.closest("form");
    if (!toggle || !summary) return;
    const placeholder = root.getAttribute("data-placeholder") || "Choisir";

    const selectedTypes = () => [...root.querySelectorAll('input[name="types"]:checked')]
      .map((input) => input.value)
      .filter(Boolean);

    const refreshSummary = () => {
      const selected = selectedTypes();
      summary.textContent = selected.length ? selected.join(", ") : placeholder;
      toggle.classList.toggle("is-placeholder", !selected.length);
      syncOtherDetail(root);
    };

    const setOpen = (open) => {
      root.classList.toggle("is-open", open);
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
    };

    toggle.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      setOpen(!root.classList.contains("is-open"));
    });
    root.addEventListener("change", () => {
      refreshSummary();
      if (root.hasAttribute("data-hr-single")) setOpen(false);
    });
    form?.addEventListener("reset", () => {
      setOpen(false);
      queueMicrotask(refreshSummary);
    });
    refreshSummary();
  });

  if (!document.documentElement.dataset.hrDropdownBound) {
    document.documentElement.dataset.hrDropdownBound = "1";
    document.addEventListener("click", (event) => {
      document.querySelectorAll("[data-hr-dropdown].is-open").forEach((current) => {
        if (current.contains(event.target)) return;
        current.classList.remove("is-open");
        current.querySelector("[data-hr-toggle]")?.setAttribute("aria-expanded", "false");
      });
    });
  }
}

function applyPlanningDeptFilter() {
  planningState.aiPage = 1;
  resetTablePage("planning");
  resetTablePage("planning-log");
  resetTablePage("planning-detail");
  resetTablePage("planning-detail-status");
  if (!usesDatabase() || planningLoadKey === currentPlanningLoadKey()) {
    refreshAfterAction();
    return;
  }
  withSoftPageReload(() => reloadPlanningData(), { label: "Planning" });
}

function bindPlanningAssignValueDropdown(snapshotAssign) {
  const root = document.querySelector("[data-planning-assign-dropdown]");
  if (!root) return;
  const toggle = root.querySelector("[data-planning-assign-toggle]");
  const setOpen = (open) => {
    planningState.assignValueMenuOpen = open;
    root.classList.toggle("is-open", open);
    toggle?.setAttribute("aria-expanded", open ? "true" : "false");
  };
  toggle?.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    setOpen(!root.classList.contains("is-open"));
  });
  syncMultiSelectAll(root);
  root.addEventListener("change", (event) => {
    applyMultiSelectAllChange(root, event);
    snapshotAssign?.();
    if (!planningAssignShowsRndBu(planningState._assignDraft?.scope, planningState._assignDraft?.scopeValues)) {
      if (planningState._assignDraft) planningState._assignDraft.bu = "all";
    }
    planningState.assignValueMenuOpen = true;
    planningState.assignOpen = true;
    renderApp();
  });
  if (!document.documentElement.dataset.planningAssignBound) {
    document.documentElement.dataset.planningAssignBound = "1";
    document.addEventListener("click", (event) => {
      const current = document.querySelector("[data-planning-assign-dropdown].is-open");
      if (!current || current.contains(event.target)) return;
      planningState.assignValueMenuOpen = false;
      current.classList.remove("is-open");
      current.querySelector("[data-planning-assign-toggle]")?.setAttribute("aria-expanded", "false");
    });
  }
}

function bindGlobalScopeDropdown() {
  const root = document.querySelector("[data-global-scope-dropdown]");
  if (!root) return;
  const toggle = root.querySelector("[data-global-scope-toggle]");
  const setOpen = (open) => {
    globalFilters.scopeMenuOpen = open;
    root.classList.toggle("is-open", open);
    toggle?.setAttribute("aria-expanded", open ? "true" : "false");
  };
  toggle?.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    setOpen(!root.classList.contains("is-open"));
  });
  syncMultiSelectAll(root);
  root.addEventListener("change", (event) => {
    applyMultiSelectAllChange(root, event);
    const scope = getGlobalScope();
    if (scope === "person") {
      globalFilters.personIds = [...root.querySelectorAll('input[name="personIds"]:checked')].map((input) => input.value);
    } else if (scope === "team") {
      globalFilters.managerIds = [...root.querySelectorAll('input[name="managerIds"]:checked')].map((input) => input.value);
    } else if (scope === "role") {
      globalFilters.roles = [...root.querySelectorAll('input[name="roles"]:checked')].map((input) => String(input.value || "").toLowerCase());
    }
    globalFilters.personId = globalFilters.personIds[0] || "";
    globalFilters.managerId = globalFilters.managerIds[0] || "";
    globalFilters.role = globalFilters.roles[0] || "";
    globalFilters.scopeMenuOpen = true;
    resetTablePage("global-abs");
    renderApp();
  });
  if (!document.documentElement.dataset.globalScopeBound) {
    document.documentElement.dataset.globalScopeBound = "1";
    document.addEventListener("click", (event) => {
      const current = document.querySelector("[data-global-scope-dropdown].is-open");
      if (!current || current.contains(event.target)) return;
      globalFilters.scopeMenuOpen = false;
      current.classList.remove("is-open");
      current.querySelector("[data-global-scope-toggle]")?.setAttribute("aria-expanded", "false");
    });
  }
}

function bindPlanningDeptDropdown() {
  const root = document.querySelector("[data-planning-dept-dropdown]");
  if (!root) return;
  const toggle = root.querySelector("[data-planning-dept-toggle]");
  const setOpen = (open) => {
    planningState.deptMenuOpen = open;
    root.classList.toggle("is-open", open);
    toggle?.setAttribute("aria-expanded", open ? "true" : "false");
  };
  toggle?.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    setOpen(!root.classList.contains("is-open"));
  });
  syncMultiSelectAll(root);
  root.addEventListener("change", (event) => {
    applyMultiSelectAllChange(root, event);
    const checked = [...root.querySelectorAll('input[name="planning-dept"]:checked')].map((input) => input.value);
    planningState.dept = planningDeptSelectionKey(checked);
    planningState.deptMenuOpen = true;
    applyPlanningDeptFilter();
  });
  if (!document.documentElement.dataset.planningDeptBound) {
    document.documentElement.dataset.planningDeptBound = "1";
    document.addEventListener("click", (event) => {
      const current = document.querySelector("[data-planning-dept-dropdown].is-open");
      if (!current || current.contains(event.target)) return;
      planningState.deptMenuOpen = false;
      current.classList.remove("is-open");
      current.querySelector("[data-planning-dept-toggle]")?.setAttribute("aria-expanded", "false");
    });
  }
}

function applyAbsenteeismForm(form) {
  const data = new FormData(form);
  const start = String(data.get("start") || globalFilters.start || "");
  const end = String(data.get("end") || globalFilters.end || "");
  if (start && end && new Date(end) < new Date(start)) {
    alert("La date de fin doit être postérieure à la date de début.");
    return false;
  }
  globalFilters = {
    ...ensureGlobalFilters(),
    start: start || globalFilters.start,
    end: end || globalFilters.end,
    dept: normalizeGlobalDept(data.get("dept") || globalFilters.dept),
    scope: globalFilters.scope
  };
  const scope = normalizeAbsenteeismScope(data.get("scope") || absenteeismFilters.scope);
  absenteeismFilters = {
    ...ensureAbsenteeismFilters(),
    scope,
    bus: scope === "bu" ? data.getAll("absBus").map((item) => String(item || "")).filter(Boolean) : [],
    managerIds: scope === "team" ? data.getAll("absManagerIds").map((item) => String(item || "")).filter(Boolean) : [],
    personIds: scope === "person" ? data.getAll("absPersonIds").map((item) => String(item || "")).filter(Boolean) : [],
    roles: scope === "role" ? data.getAll("absRoles").map((item) => String(item || "").toLowerCase()).filter(Boolean) : [],
    scopeMenuOpen: false,
    group: String(data.get("group") || ""),
    types: absenteeismSelectedTypes(form),
    typeMenuOpen: false
  };
  resetTablePage("global-absenteeism");
  return true;
}

function bindAbsenteeismFilters() {
  const form = document.querySelector("#absenteeism-filter");
  if (!form) return;
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!applyAbsenteeismForm(event.currentTarget)) return;
    if (usesDatabase()) {
      dataStamp.teamPunches = 0;
      dataStamp.teamLeave = 0;
      dataStamp.planningEntries = 0;
      withAction(() => loadTeamPunches(globalFilters));
    } else {
      renderApp();
    }
  });
  form.querySelector("#absenteeism-scope")?.addEventListener("change", (event) => {
    const filters = ensureAbsenteeismFilters();
    filters.scope = normalizeAbsenteeismScope(event.currentTarget.value);
    filters.bus = [];
    filters.managerIds = [];
    filters.personIds = [];
    filters.roles = [];
    filters.scopeMenuOpen = false;
    fillAbsenteeismScopeSelection(filters.scope);
    resetTablePage("global-absenteeism");
    renderApp();
  });
  form.querySelectorAll("select").forEach((select) => {
    if (select.id === "absenteeism-scope") return;
    select.addEventListener("change", () => {
      applyAbsenteeismForm(form);
      renderApp();
    });
  });
  const scopeRoot = form.querySelector("[data-abs-scope-dropdown]");
  const scopeToggle = scopeRoot?.querySelector("[data-abs-scope-toggle]");
  scopeToggle?.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    absenteeismFilters.scopeMenuOpen = !scopeRoot.classList.contains("is-open");
    scopeRoot.classList.toggle("is-open", absenteeismFilters.scopeMenuOpen);
    scopeToggle.setAttribute("aria-expanded", absenteeismFilters.scopeMenuOpen ? "true" : "false");
  });
  syncMultiSelectAll(scopeRoot);
  scopeRoot?.addEventListener("change", (event) => {
    applyMultiSelectAllChange(scopeRoot, event);
    const scope = ensureAbsenteeismFilters().scope;
    if (scope === "bu") {
      absenteeismFilters.bus = [...scopeRoot.querySelectorAll('input[name="absBus"]:checked')].map((input) => input.value);
    } else if (scope === "person") {
      absenteeismFilters.personIds = [...scopeRoot.querySelectorAll('input[name="absPersonIds"]:checked')].map((input) => input.value);
    } else if (scope === "team") {
      absenteeismFilters.managerIds = [...scopeRoot.querySelectorAll('input[name="absManagerIds"]:checked')].map((input) => input.value);
    } else if (scope === "role") {
      absenteeismFilters.roles = [...scopeRoot.querySelectorAll('input[name="absRoles"]:checked')].map((input) => String(input.value || "").toLowerCase());
    }
    absenteeismFilters.scopeMenuOpen = true;
    resetTablePage("global-absenteeism");
    renderApp();
  });
  if (!document.documentElement.dataset.absScopeBound) {
    document.documentElement.dataset.absScopeBound = "1";
    document.addEventListener("click", (event) => {
      const current = document.querySelector("[data-abs-scope-dropdown].is-open");
      if (!current || current.contains(event.target)) return;
      absenteeismFilters.scopeMenuOpen = false;
      current.classList.remove("is-open");
      current.querySelector("[data-abs-scope-toggle]")?.setAttribute("aria-expanded", "false");
    });
  }
  const root = form.querySelector("[data-abs-type-dropdown]");
  const toggle = root?.querySelector("[data-abs-type-toggle]");
  toggle?.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    absenteeismFilters.typeMenuOpen = !root.classList.contains("is-open");
    root.classList.toggle("is-open", absenteeismFilters.typeMenuOpen);
    toggle.setAttribute("aria-expanded", absenteeismFilters.typeMenuOpen ? "true" : "false");
  });
  syncMultiSelectAll(root);
  root?.addEventListener("change", (event) => {
    applyMultiSelectAllChange(root, event);
    absenteeismFilters.types = absenteeismSelectedTypes(root);
    absenteeismFilters.typeMenuOpen = true;
    resetTablePage("global-absenteeism");
    renderApp();
  });
  if (!document.documentElement.dataset.absTypeBound) {
    document.documentElement.dataset.absTypeBound = "1";
    document.addEventListener("click", (event) => {
      const current = document.querySelector("[data-abs-type-dropdown].is-open");
      if (!current || current.contains(event.target)) return;
      absenteeismFilters.typeMenuOpen = false;
      current.classList.remove("is-open");
      current.querySelector("[data-abs-type-toggle]")?.setAttribute("aria-expanded", "false");
    });
  }
}

function bindPageEvents() {
  bindTablePan();
  bindTablePagers();
  bindTableSearches();
  bindFilterPanels();
  bindHrDropdowns();
  bindPlanningDeptDropdown();
  bindLeaveCalendarHover();
  document.querySelectorAll("[data-hr-inbox-filter]").forEach((select) => {
    select.addEventListener("change", () => {
      const key = select.dataset.hrInboxFilter;
      if (!Object.prototype.hasOwnProperty.call(hrInboxFilters, key)) return;
      hrInboxFilters[key] = select.value || "";
      tablePageState[tablePageKey("hr-inbox")] = 1;
      refreshPageContent();
    });
  });
  document.querySelector("#export-punch-history")?.addEventListener("click", exportPunchHistoryExcel);
  document.querySelector("#payroll-stepup")?.addEventListener("click", () => {
    startPayrollStepUp();
  });

  document.querySelectorAll("[data-goto-page]").forEach((button) => {
    button.addEventListener("click", () => {
      navigateToPage(button.dataset.gotoPage);
    });
  });

  bindCompanyEventsPage();

  document.querySelectorAll("[data-work-location]").forEach((button) => {
    button.addEventListener("click", () => {
      const location = button.dataset.workLocation;
      savePreferredWorkLocation(location);
      document.querySelectorAll("[data-work-location]").forEach((item) => {
        item.classList.toggle("is-active", item.dataset.workLocation === location);
      });
    });
  });

  document.querySelector("#clock-toggle")?.addEventListener("click", () => {
    if (!canWriteModule("pointeuse")) {
      alert("Droit d'écriture manquant sur Mon Quotidien Atlas.");
      return;
    }
    const starting = getClockState().isOut;
    withAction(async () => {
      const punchType = starting ? "in" : "out";
      if (punchType === "in" && getClockState().isIn) return;
      if (punchType === "out" && getClockState().isOut) return;
      const meta = await collectJournalMeta();
      if (usesDatabase()) {
        const payload = applyJournalMetaToPayload(buildClockPunchPayload(punchType), meta, punchType);
        await insertTimePunch(payload);
      } else {
        const punches = loadStore("punches", []);
        punches.push(applyJournalMetaToDemoPunch(buildDemoClockPunch(punchType), meta, punchType));
        saveStore("punches", punches);
      }
      if (starting) {
        setCurrentWorkStatus("production");
        switchStatusClock("production");
        notifyLateArrivalIfNeeded();
      } else {
        pauseStatusClock();
        setCurrentWorkStatus("production");
        notifyOvertimeOnExitIfNeeded();
      }
    });
  });

  document.querySelector("#break-toggle")?.addEventListener("click", () => {
    const resuming = getClockState().onBreak;
    if (!resuming) lunchPipPending = true;
    const pipStart = resuming ? Promise.resolve(null) : openLunchResumePip();
    withAction(async () => {
      try {
        await recordOwnBreakPunch(resuming);
        await pipStart;
      } catch (error) {
        if (!resuming) closeLunchResumePip();
        throw error;
      } finally {
        lunchPipPending = false;
      }
    });
  });

  const saveLocalGta = (key, payload) => {
    const rows = loadStore(key, []);
    rows.unshift({ id: Date.now(), userId: session?.user?.id, created: new Date().toISOString(), ...payload });
    saveGtaStore(key, rows);
  };

  const syncPunchCorrectionContext = () => {
    const form = document.querySelector("#punch-correction-form");
    const target = document.querySelector("#punch-correction-context");
    if (!form || !target) return;
    const data = new FormData(form);
    const kind = String(data.get("punch_kind") || "in");
    const delayWrap = document.querySelector("#punch-delay-wrap");
    const dateInput = form.querySelector("[name='date']");
    const delayDay = String(data.get("delay_day") || "");
    const delayKind = delayKindFromPunchKind(kind);
    if (delayWrap) delayWrap.hidden = !delayKind;
    const delaySelect = document.querySelector("#punch-delay-day");
    if (delaySelect && delayKind) delaySelect.innerHTML = ownDelayOptionsHtml(kind);
    if (delayKind && delayDay && dateInput) dateInput.value = delayDay;
    target.textContent = punchCorrectionContextText(
      String(dateInput?.value || data.get("date") || ""),
      kind,
      requestedTimeValue(data)
    );
  };
  document.querySelector("#punch-correction-form")?.addEventListener("change", syncPunchCorrectionContext);
  syncPunchCorrectionContext();

  document.querySelector("#punch-correction-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!canWriteModule("pointeuse")) {
      alert("Droit d'écriture manquant sur Mon Quotidien Atlas.");
      return;
    }
    if (correctionsThisMonth().length >= PUNCH_CORRECTION_QUOTA) {
      alert("Quota mensuel de corrections atteint.");
      return;
    }
    const data = new FormData(event.currentTarget);
    const punchKind = String(data.get("punch_kind") || "in");
    const delayDay = String(data.get("delay_day") || "");
    const delayKind = delayKindFromPunchKind(punchKind);
    if (delayKind && ownDelayChoices().some((item) => item.kind === delayKind && !item.requested) && !delayDay) {
      alert("Choisissez le retard à rectifier dans la liste.");
      return;
    }
    const date = delayKind && delayDay ? delayDay : String(data.get("date") || "");
    if (delayKind && punchCorrectionForKind(session?.user?.id, date, punchKind) && correctionStillPending(punchCorrectionForKind(session?.user?.id, date, punchKind))) {
      alert("Une demande de correction existe déjà pour ce retard.");
      return;
    }
    withAction(async () => {
      const payload = {
        date,
        time: requestedTimeValue(data),
        punchKind,
        reason: data.get("reason"),
        status: isAutoValidationRole() ? "Approuve" : "A valider"
      };
      if (usesDatabase()) {
        await insertPunchCorrectionRow({
          user_id: session.user.id,
          punch_date: payload.date,
          requested_time: payload.time,
          punch_kind: payload.punchKind,
          reason: payload.reason,
          status: payload.status
        });
      } else saveLocalGta("punchCorrections", payload);
      currentPage = "pointeuse";
    });
  });

  document.querySelector("#overtime-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
  });

  document.querySelector("#activity-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    withAction(async () => {
      const payload = { date: data.get("date"), hours: Number(data.get("hours")), category: data.get("category"), comment: data.get("comment"), status: "A valider" };
      if (usesDatabase()) {
        const { error } = await supabaseClient.from("activity_entries").insert({
          user_id: session.user.id,
          work_date: payload.date,
          hours: payload.hours,
          category: payload.category,
          comment: payload.comment,
          status: payload.status
        });
        if (error) throw error;
      } else saveLocalGta("activityEntries", payload);
      currentPage = "pointeuse";
    });
  });

  const settleGtaItem = (kind, itemId, refuse) => {
    const meta = GTA_KINDS[kind];
    if (!meta || kind === "overtime") return;
    withAction(async () => {
      const status = refuse ? "Refuse" : "Approuve";
      const reviewer = {
        reviewed_by: session?.user?.id || null,
        reviewed_at: new Date().toISOString(),
        reviewedBy: session?.user?.id,
        reviewedByName: getUserName()
      };
      if (usesDatabase()) {
        const payload = { status };
        if (kind === "corrections") {
          payload.reviewed_by = reviewer.reviewed_by;
          payload.reviewed_at = reviewer.reviewed_at;
        }
        if (kind === "corrections" && !refuse) {
          const item = getPunchCorrections().find((row) => String(row.id) === String(itemId));
          if (item) await applyApprovedPunchCorrection(item);
        }
        await updateWithOptionalFields(meta.table, payload, "id", itemId, PUNCH_CORRECTION_FIELDS);
      } else {
        if (kind === "corrections" && !refuse) {
          const item = getPunchCorrections().find((row) => String(row.id) === String(itemId));
          if (item) await applyApprovedPunchCorrection(item);
        }
        saveGtaStore(meta.store, loadStore(meta.store, []).map((item) => (
          String(item.id) === String(itemId)
            ? { ...item, status, ...(kind === "corrections" ? reviewer : {}) }
            : item
        )));
        if (kind === "corrections") {
          const item = getPunchCorrections().find((row) => String(row.id) === String(itemId));
          const owner = item?.userId || item?.user_id;
          pushDemoHrAlert({
            recipientId: owner,
            title: refuse ? "Correction refusée" : "Horaires modifiés",
            body: refuse
              ? `Votre correction d'horaires a été refusée. ${item?.reason || ""}`.trim()
              : `Vos horaires de travail ont été modifiés. ${item?.reason || "Correction validée"}`,
            kind: "modification",
            page: "pointeuse",
            dedupe: `corr-${itemId}-${status}`
          });
        }
      }
      if (currentPage !== "team-punches" && currentPage !== "reports" && currentPage !== "planning") currentPage = "pointeuse";
    });
  };

  document.querySelectorAll(".gta-approve").forEach((button) => {
    button.addEventListener("click", () => settleGtaItem(button.dataset.gtaKind, button.dataset.gtaId, false));
  });
  document.querySelectorAll(".gta-reject").forEach((button) => {
    button.addEventListener("click", () => settleGtaItem(button.dataset.gtaKind, button.dataset.gtaId, true));
  });

  const advanceLeave = (requestId, refuse) => {
    withAction(async () => {
      const updateOne = (request) => {
        if (String(request.id) !== String(requestId)) return request;
        if (refuse) return { ...request, status: "Refuse" };
        const chain = getLeaveValidatorChain(request.userId || request.user_id || session?.user?.id);
        const step = Number(request.workflowStep || request.workflow_step || 1);
        if (step >= chain.length) return { ...request, status: "Approuve", workflowStep: step };
        const next = chain[step];
        return { ...request, workflowStep: step + 1, status: `A valider — ${next.role}` };
      };
      if (usesDatabase()) {
        const current = [...(appData.leaveRequests || []), ...(appData.teamLeaveRequests || [])].find((item) => String(item.id) === String(requestId));
        const next = updateOne({
          id: requestId,
          userId: current?.user_id,
          workflowStep: current?.workflow_step || 1,
          status: current?.status
        });
        await updateWithOptionalFields("leave_requests", {
          status: next.status,
          workflow_step: next.workflowStep
        }, "id", requestId, ["workflow_step"]);
      } else {
        saveStore("leaveRequests", loadStore("leaveRequests", []).map(updateOne));
        const updated = loadStore("leaveRequests", []).find((item) => String(item.id) === String(requestId));
        const owner = updated?.userId || updated?.user_id;
        const type = updated?.type || "Congé";
        const status = String(updated?.status || "");
        const refused = /refus/i.test(status);
        const approved = /approuv|valid/i.test(status) && !/valider/i.test(status);
        const wait = status.replace(/^A valider\s*[—-]\s*/i, "").trim();
        pushDemoHrAlert({
          recipientId: owner,
          title: refused ? "Congé refusé" : (approved ? "Congé validé" : "Congé en cours"),
          body: refused
            ? `Votre demande de congé a été refusée. ${type}`
            : approved
              ? `Votre demande de congé a été acceptée. ${type}`
              : `Votre demande de congé a avancé. ${type}.${wait && wait.toLowerCase() !== "a valider" ? ` En attente : ${wait}.` : ""}`,
          kind: "validation",
          page: "leave",
          dedupe: `leave-${requestId}-${status}-${updated?.workflowStep || 1}`
        });
      }
      currentPage = "leave";
    });
  };

  document.querySelectorAll(".leave-approve").forEach((button) => {
    button.addEventListener("click", () => advanceLeave(button.dataset.leaveId, false));
  });
  document.querySelectorAll(".leave-reject").forEach((button) => {
    button.addEventListener("click", () => advanceLeave(button.dataset.leaveId, true));
  });

  const edsFilter = document.querySelector("#eds-filter");
  if (edsFilter) {
    edsFilter.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!applyEdsFilterFromForm(edsFilter)) return;
      const range = getEdsRange();
      teamPunchFilters = { ...teamPunchFilters, start: range.start, end: range.end };
      teamPunchesInitialLoadDone = false;
      resetTablePage("eds");
      resetTablePage("gta-inbox");
      withAction(async () => {});
    });
  }

  document.querySelector("#eds-payroll-open")?.addEventListener("click", () => {
    openEdsPayrollDialog("one");
  });
  document.querySelector("#eds-payroll-template")?.addEventListener("click", () => {
    const filename = "modele-elements-paie.csv";
    downloadCsv(
      filename,
      ["Matricule", "Nom", "Prénom", ...edsPayrollFields().map((field) => field.label)],
      []
    );
    auditReportExport("export.eds.template", { start: "", end: "" }, 0, filename);
  });
  const edsImport = document.querySelector("#eds-payroll-import");
  if (edsImport && !edsImport.dataset.humanaBound) {
    edsImport.dataset.humanaBound = "1";
    edsImport.addEventListener("submit", (event) => {
      event.preventDefault();
      const data = new FormData(edsImport);
      const file = data.get("file");
      if (!applyEdsFilterFromForm(edsImport)) return;
      if (!file || !file.size) {
        alert("Choisissez un fichier Excel ou CSV.");
        return;
      }
      const range = getEdsRange();
      const button = edsImport.querySelector('button[type="submit"]');
      if (button) button.disabled = true;
      importEdsPayrollFile(file, range)
        .then((result) => {
          const missed = result.unmatched.length
            ? ` ${result.unmatched.length} ligne${result.unmatched.length > 1 ? "s" : ""} non reconnue${result.unmatched.length > 1 ? "s" : ""}.`
            : "";
          alert(`${result.matched} collaborateur${result.matched > 1 ? "s" : ""} enregistré${result.matched > 1 ? "s" : ""} sur la période ${edsPeriodLabel(range)}.${missed}`);
          if (currentPage === "reports") refreshPageContent();
        })
        .catch((error) => {
          if (button) button.disabled = false;
          alert(error?.message || "Impossible d'importer le fichier.");
        });
    });
  }
  document.querySelector("#export-eds")?.addEventListener("click", () => {
    const rows = buildEdsRows();
    const range = getEdsRange();
    const columns = visibleEdsColumns();
    const filename = `eds_${range.start}_${range.end}.csv`;
    auditReportExport("export.eds", range, rows.length, filename);
    downloadCsv(filename,
      columns.map((col) => col.label),
      rows.map((row) => edsRowCells(row, columns)));
  });
  document.querySelector("#export-absences")?.addEventListener("click", () => {
    const range = getEdsRange();
    const requests = [...getLeaveRequests(), ...(appData.teamLeaveRequests || [])]
      .map((row) => (row.type ? row : normalizeTeamLeaveRequest(row)))
      .filter((item) => edsLeaveOverlaps(item, range));
    const filename = `absences_${range.start}_${range.end}.csv`;
    auditReportExport("export.absences", range, requests.length, filename);
    downloadCsv(filename, ["Nom", "Type", "Début", "Fin", "Durée", "Statut"],
      requests.map((item) => [item.name || getUserName(), item.type, item.start, item.end, leaveIsHoursUnit(item) ? `${item.hours || 0} h` : `${item.days || 0} j`, item.status]));
  });
  document.querySelector("#export-retards")?.addEventListener("click", () => {
    const range = getEdsRange();
    const daily = summarizeTeamPunchesByDay(appData.teamPunches || [], range.start, range.end);
    const lateRows = daily.map((row) => {
        const stats = analyzeWorkedDay(row, profileById(row.userId) || {});
        return [row.name, row.dayKey, stats.delayMin, formatDuration(stats.missingMs)];
    }).filter((row) => Number(row[2]) > 0 || row[3] !== "0h00");
    const filename = `retards_${range.start}_${range.end}.csv`;
    auditReportExport("export.delays", range, lateRows.length, filename);
    downloadCsv(filename, ["Nom", "Date", "Retard_min", "Manquant"], lateRows);
  });

  const hierarchySearchInput = document.querySelector("#hierarchy-search");
  if (hierarchySearchInput && !hierarchySearchInput.dataset.humanaBound) {
    hierarchySearchInput.dataset.humanaBound = "1";
    hierarchySearchInput.addEventListener("input", (event) => {
      hierarchySearch = event.currentTarget.value;
      if (currentPage !== "hierarchy") return;
      const tree = document.querySelector("#org-tree");
      const count = document.querySelector("#hierarchy-result-count");
      if (!tree || !count) return;

      const profiles = hierarchyVisibleProfiles();
      const fullTree = buildOrgTree(profiles);
      const query = hierarchySearch.trim();
      const displayTree = query ? filterOrgTree(fullTree, query) : fullTree;
      expandedOrgNodes.clear();
      if (query) openOrgSearchPath(displayTree, query);
      const visibleCount = countOrgNodes(displayTree);

      count.textContent = query
        ? `${visibleCount} resultat${visibleCount > 1 ? "s" : ""}`
        : `${profiles.length} collaborateurs`;
      tree.innerHTML = displayTree.length
        ? displayTree.map((node) => renderOrgNode(node)).join("")
        : `<p class="empty-state">Aucun collaborateur ne correspond à votre recherche.</p>`;
      syncHierarchyTreeHint(query);
      if (query) revealOrgSearchMatch();
      bindHierarchyOrgEvents();
    });
  }

  bindHierarchyOrgEvents();

  const teamPunchesFilter = document.querySelector("#team-punches-filter");
  if (teamPunchesFilter) {
    if (!teamPunchFilters.start || !teamPunchFilters.end) {
      teamPunchFilters = {
        ...teamPunchFilters,
        ...getDefaultTeamPunchRange(),
        userId: teamPunchFilters.userId || "",
        scope: teamPunchFilters.scope || "all"
      };
    }
    teamPunchesFilter.addEventListener("submit", (event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      teamPunchFilters = {
        ...teamPunchFilters,
        start: data.get("start"),
        end: data.get("end"),
        userId: data.get("userId") || "",
        scope: isAdmin() ? (data.get("scope") || "all") : "team"
      };
      if (new Date(teamPunchFilters.end) < new Date(teamPunchFilters.start)) {
        alert("La date de fin doit être postérieure à la date de début.");
        return;
      }
      resetTablePage("team-punches");
      resetTablePage("team-status");
      resetTablePage("delay-inbox");
      resetTablePage("team-roster");
      withAction(() => loadTeamPunches());
    });
  }

  if (currentPage === "planning") {
    const range = planningMonthRange();
    teamPunchFilters = {
      ...teamPunchFilters,
      start: range.start,
      end: range.end,
      scope: isAdmin() ? (teamPunchFilters.scope || "all") : "team"
    };
  }

  if ((currentPage === "team-punches" || currentPage === "reports" || currentPage === "global" || currentPage === "planning") && (canViewTeamPunches() || canLoadGlobalPunches()) && usesDatabase() && !teamPunchesInitialLoadDone) {
    teamPunchesInitialLoadDone = true;
    loadTeamPunches()
      .then(() => {
        if (currentPage !== "team-punches" && currentPage !== "reports" && currentPage !== "global" && currentPage !== "planning") return;
        const content = document.querySelector("#page-content");
        if (content) {
          content.innerHTML = pageContent();
          bindPageEvents();
        }
      })
      .catch((error) => {
        appData.error = formatAppError(error);
        renderApp();
      });
  }

  document.querySelector("#export-global-absences")?.addEventListener("click", () => {
    exportGlobalAbsenceCsv();
  });
  document.querySelector("#export-absenteeism")?.addEventListener("click", () => {
    exportAbsenteeismCsv();
  });
  document.querySelectorAll("[data-global-tab]").forEach((button) => {
    button.addEventListener("click", () => {
      const nextTab = button.dataset.globalTab === "absenteisme" ? "absenteisme" : "synthese";
      globalReportTab = nextTab;
      absenteeismFilters.typeMenuOpen = false;
      renderApp();
    });
  });
  bindAbsenteeismFilters();

  const globalFilter = document.querySelector("#global-filter");
  if (globalFilter) {
    ensureGlobalFilters();
    globalFilter.addEventListener("submit", (event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const start = String(data.get("start") || "");
      const end = String(data.get("end") || "");
      if (new Date(end) < new Date(start)) {
        alert("La date de fin doit être postérieure à la date de début.");
        return;
      }
      const personIds = data.getAll("personIds").map((item) => String(item || "")).filter(Boolean);
      const managerIds = data.getAll("managerIds").map((item) => String(item || "")).filter(Boolean);
      const roles = data.getAll("roles").map((item) => String(item || "").toLowerCase()).filter(Boolean);
      globalFilters = {
        start,
        end,
        scope: normalizeGlobalScope(data.get("scope") || globalFilters.scope),
        dept: normalizeGlobalDept(data.get("dept") || globalFilters.dept),
        personIds,
        managerIds,
        roles,
        personId: personIds[0] || "",
        managerId: managerIds[0] || "",
        role: roles[0] || "",
        scopeMenuOpen: false
      };
      resetTablePage("global-abs");
      if (usesDatabase()) {
        dataStamp.teamPunches = 0;
        dataStamp.teamLeave = 0;
        dataStamp.planningEntries = 0;
        withAction(() => loadTeamPunches(globalFilters));
      } else {
        renderApp();
      }
    });
  }

  document.querySelectorAll("[data-planning-tab]").forEach((button) => {
    button.addEventListener("click", () => {
      const nextTab = button.dataset.planningTab || "grid";
      planningState.tab = nextTab;
      if (nextTab === "log") {
        planningState.aiOpen = true;
        planningState.detailOpen = true;
      }
      if (nextTab === "gaps") {
        planningState.correctionsOpen = true;
        planningState.delaysOpen = true;
      }
      renderApp();
    });
  });
  document.querySelector("#global-dept")?.addEventListener("change", (event) => {
    globalFilters.dept = normalizeGlobalDept(event.currentTarget.value);
    resetTablePage("global-abs");
    renderApp();
  });
  document.querySelector("#global-scope")?.addEventListener("change", (event) => {
    globalFilters.scope = normalizeGlobalScope(event.currentTarget.value);
    globalFilters.personIds = [];
    globalFilters.managerIds = [];
    globalFilters.roles = [];
    globalFilters.scopeMenuOpen = false;
    fillGlobalScopeSelection(globalFilters.scope);
    resetTablePage("global-abs");
    renderApp();
  });
  bindGlobalScopeDropdown();
  document.querySelector("#planning-dept")?.addEventListener("change", (event) => {
    planningState.dept = planningDeptSelectionKey(event.currentTarget.value || "cs");
    applyPlanningDeptFilter();
  });
  document.querySelector("#planning-export")?.addEventListener("click", () => {
    exportPlanningCsv();
  });

  document.querySelector("#planning-prev")?.addEventListener("click", () => {
    const cursor = getPlanningCursor();
    planningState.cursor = new Date(cursor.getFullYear(), cursor.getMonth() - 1, 1);
    planningState.aiPage = 1;
    planningState.detailStart = "";
    planningState.detailEnd = "";
    resetTablePage("planning");
    resetTablePage("planning-log");
    if (usesDatabase() && (canViewTeamPunches() || canLoadPlanningPunches())) {
      teamPunchesInitialLoadDone = false;
      withSoftPageReload(() => reloadPlanningData(), { label: "Planning" });
    } else {
      refreshAfterAction();
    }
  });
  document.querySelector("#planning-next")?.addEventListener("click", () => {
    const cursor = getPlanningCursor();
    planningState.cursor = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1);
    planningState.aiPage = 1;
    planningState.detailStart = "";
    planningState.detailEnd = "";
    resetTablePage("planning");
    resetTablePage("planning-log");
    if (usesDatabase() && (canViewTeamPunches() || canLoadPlanningPunches())) {
      teamPunchesInitialLoadDone = false;
      withSoftPageReload(() => reloadPlanningData(), { label: "Planning" });
    } else {
      refreshAfterAction();
    }
  });
  document.querySelector("#planning-tt-rotate")?.addEventListener("click", () => {
    withSoftPageReload(async () => {
      try {
        await applyTtRotationMonth();
      } finally {
        if (usesDatabase()) {
          invalidateDataKeys(["planningEntries", "teamPunches", "teamLeave"]);
          await loadPageData(currentPage, { force: false });
        }
      }
    }, { timeoutMs: 180000, label: "Rotation TT" });
  });
  const assignForm = document.querySelector("#planning-assign-form");
  const snapshotAssign = () => {
    if (!assignForm) return;
    const data = new FormData(assignForm);
    const scopeValues = planningAssignSelectedValues(data);
    planningState._assignDraft = {
      scope: String(data.get("scope") || "shift"),
      scopeValue: scopeValues[0] || "",
      scopeValues,
      bu: String(data.get("bu") || "all"),
      start: String(data.get("start") || ""),
      end: String(data.get("end") || ""),
      kind: String(data.get("kind") || "PR"),
      hours: data.get("hours"),
      endTime: planningAssignEndHhmm(data),
      days: String(data.get("days") || "week"),
      hybrid: readPlanningHybridMap(data),
      shiftCode: String(data.get("shift_code") || "")
    };
  };
  const refreshAssignPreview = () => {
    const form = document.querySelector("#planning-assign-form");
    const preview = document.querySelector("#planning-assign-preview");
    if (preview && form) preview.textContent = planningAssignPreviewText(form);
  };
  document.querySelector(".planning-assign")?.addEventListener("toggle", (event) => {
    planningState.assignOpen = event.currentTarget.open;
  });
  document.querySelectorAll("[data-planning-fold]").forEach((panel) => {
    panel.addEventListener("toggle", () => {
      const key = panel.dataset.planningFold;
      if (key === "delays") planningState.delaysOpen = panel.open;
      else if (key === "corrections") planningState.correctionsOpen = panel.open;
      else if (key === "justified") planningState.justifiedOpen = panel.open;
      else if (key === "unjustified") planningState.aiOpen = panel.open;
      else if (key === "detail") planningState.detailOpen = panel.open;
    });
  });
  document.querySelector("#planning-assign-scope")?.addEventListener("change", () => {
    snapshotAssign();
    planningState._assignDraft.scopeValue = "";
    planningState._assignDraft.scopeValues = [];
    planningState._assignDraft.bu = "all";
    planningState.assignValueMenuOpen = false;
    planningState.assignOpen = true;
    renderApp();
  });
  bindPlanningAssignValueDropdown(snapshotAssign);
  document.querySelector("#planning-assign-days")?.addEventListener("change", (event) => {
    event.stopPropagation();
    snapshotAssign();
    if (planningState._assignDraft.days === "hybrid" && !Object.keys(planningState._assignDraft.hybrid || {}).length) {
      planningState._assignDraft.hybrid = defaultPlanningHybridMap();
    }
    planningState.assignOpen = true;
    renderApp();
  });
  document.querySelector("#planning-assign-form [name=kind]")?.addEventListener("change", (event) => {
    event.stopPropagation();
    snapshotAssign();
    planningState.assignOpen = true;
    renderApp();
  });
  document.querySelectorAll("[data-hybrid-day], [data-hybrid-kind]").forEach((box) => {
    box.addEventListener("change", (event) => {
      event.stopPropagation();
      snapshotAssign();
      planningState.assignOpen = true;
      renderApp();
    });
  });
  assignForm?.addEventListener("input", refreshAssignPreview);
  assignForm?.addEventListener("change", refreshAssignPreview);
  assignForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!canAssignPlanningMass()) {
      alert("L'affectation en masse n'est pas disponible pour votre profil.");
      return;
    }
    snapshotAssign();
    planningState.assignOpen = true;
    const payload = new FormData(event.currentTarget);
    if (!resolvePlanningAssignProfiles(payload).length) {
      alert("Choisissez au moins une valeur dans la liste.");
      return;
    }
    withSoftPageReload(async () => {
      await applyMassPlanning(payload);
      if (usesDatabase()) {
        invalidateDataKeys(["planningEntries", "teamPunches", "teamLeave"]);
        await loadPageData(currentPage, { force: false });
      }
    }, { timeoutMs: 180000, label: "Affectation planning" });
  });
  refreshAssignPreview();

  document.querySelectorAll("[data-planning-day]").forEach((button) => {
    button.addEventListener("click", () => {
      openPlanningDayDialog(button.dataset.planningUser, button.dataset.planningDay);
    });
  });
  document.querySelectorAll("[data-rnd-bu-day]").forEach((button) => {
    button.addEventListener("click", () => {
      openRndBuDayDialog(button.dataset.rndBuDay);
    });
  });

  document.querySelector("#team-punches-export")?.addEventListener("click", () => {
    exportTeamPunchesCsv();
  });

  document.querySelector("#planning-detail-dates")?.addEventListener("change", (event) => {
    const data = new FormData(event.currentTarget);
    planningState.detailStart = String(data.get("start") || "");
    planningState.detailEnd = String(data.get("end") || "");
    planningState.detailOpen = true;
    resetTablePage("planning-detail");
    resetTablePage("planning-detail-status");
    renderApp();
  });
  document.querySelector("#planning-export-punches")?.addEventListener("click", () => {
    const range = planningDetailDateRange();
    const dept = planningState.dept || "all";
    exportPunchDetailCsv(planningPunchDailyRows(), range, "punches", `pointages-planning_${String(dept).replace(/,/g, "-")}`, { delayBreakdown: true });
  });
  document.querySelector("#planning-export-status")?.addEventListener("click", () => {
    const range = planningDetailDateRange();
    const dept = planningState.dept || "all";
    exportPunchDetailCsv(planningPunchDailyRows(), range, "status", `statuts-planning_${String(dept).replace(/,/g, "-")}`);
  });

  document.querySelectorAll("[data-team-detail-view]").forEach((button) => {
    button.addEventListener("click", () => {
      const nextView = button.dataset.teamDetailView === "status" ? "status" : "punches";
      teamPunchFilters.detailView = nextView;
      renderApp();
    });
  });

  document.querySelectorAll("[data-punch-rectify]").forEach((button) => {
    button.addEventListener("click", () => {
      openPunchRectifyDialog(button.dataset.userId, button.dataset.dayKey, {
        correctionId: button.dataset.correctionId || "",
        punchKind: button.dataset.punchKind || "",
        requestedTime: button.dataset.requestedTime || "",
        reason: button.dataset.reason || ""
      });
    });
  });

  document.querySelectorAll("[data-punch-day-row]").forEach((row) => {
    row.addEventListener("click", (event) => {
      if (event.target.closest("button, a, input, select, textarea")) return;
      openPunchRectifyDialog(row.dataset.userId, row.dataset.dayKey);
    });
  });

  document.querySelectorAll("[data-delay-confirm]").forEach((button) => {
    button.addEventListener("click", () => {
      const userId = button.dataset.userId;
      const dayKey = button.dataset.dayKey;
      const delayKind = button.dataset.delayKind === "lunch" ? "lunch" : "start";
      const delayMin = Number(button.dataset.delayMin) || 0;
      withAction(async () => {
        await upsertDelayReview({ userId, dayKey, delayMin, status: "Confirme", delayKind });
        await closeDelayCorrections(userId, dayKey, delayKind, "Refuse");
        if (usesDatabase()) {
          dataStamp.gta = 0;
          dataStamp.teamPunches = 0;
        }
      });
    });
  });

  document.querySelectorAll("[data-aj-validate]").forEach((button) => {
    button.addEventListener("click", () => {
      withAction(() => validateJustifiedAbsence(button.dataset.leaveId));
    });
  });
  document.querySelectorAll("[data-aj-adjust]").forEach((button) => {
    button.addEventListener("click", () => {
      openAdjustAbsenceDialog(button.dataset.leaveId);
    });
  });

  document.querySelectorAll("[data-ai-page]").forEach((button) => {
    button.addEventListener("click", () => {
      if (button.disabled) return;
      const next = Number(button.dataset.aiPage);
      if (!Number.isFinite(next) || next < 1) return;
      planningState.aiPage = next;
      renderApp();
    });
  });

  const journalFilter = document.querySelector("#journal-filter");
  if (journalFilter) {
    if (!journalFilters.start || !journalFilters.end) {
      journalFilters = { ...getDefaultTeamPunchRange(), userId: journalFilters.userId || "", query: journalFilters.query || "" };
    }
    journalFilter.addEventListener("submit", (event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      journalFilters = {
        start: data.get("start"),
        end: data.get("end"),
        userId: data.get("userId") || "",
        query: data.get("query") || ""
      };
      if (new Date(journalFilters.end) < new Date(journalFilters.start)) {
        alert("La date de fin doit être postérieure à la date de début.");
        return;
      }
      resetTablePage("journal");
      journalPunchesInitialLoadDone = true;
      if (usesDatabase()) {
        withAction(async () => {
          await loadJournalPunches();
          await loadJournalAudit();
        }, { reload: ["journal"] });
      } else {
        renderApp();
      }
    });
  }

  if (currentPage === "journal" && canViewJournal() && usesDatabase() && !journalPunchesInitialLoadDone) {
    journalPunchesInitialLoadDone = true;
    Promise.all([loadJournalPunches(), loadJournalAudit()])
      .then(() => {
        if (currentPage !== "journal") return;
        refreshPageContent();
      })
      .catch((error) => {
        appData.error = formatAppError(error);
        renderApp();
      });
  }

  document.querySelector("#journal-export")?.addEventListener("click", () => {
    exportJournalCsv();
  });

  bindJournalFullscreen();

  document.querySelectorAll("[data-journal-col]").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      const key = button.dataset.journalCol;
      journalOpenColumn = journalOpenColumn === key ? "" : key;
      refreshPageContent();
    });
  });

  document.querySelectorAll("[data-journal-sort]").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      journalSort = {
        key: button.dataset.journalSort,
        dir: button.dataset.journalDir || (journalSort.key === button.dataset.journalSort && journalSort.dir === "desc" ? "asc" : "desc")
      };
      journalOpenColumn = "";
      resetTablePage("journal");
      refreshPageContent();
    });
  });

  document.querySelectorAll("[data-table-sort]").forEach((button) => {
    button.addEventListener("click", () => {
      const tableKey = button.dataset.tableSort;
      const column = button.dataset.tableSortCol;
      const current = tableSortState[tableKey];
      const first = button.dataset.tableSortFirst === "desc" ? "desc" : "asc";
      tableSortState[tableKey] = {
        key: column,
        dir: current?.key === column ? (current.dir === "asc" ? "desc" : "asc") : first
      };
      const page = button.dataset.tableSortPage;
      if (page === "planning-ai") planningState.aiPage = 1;
      else if (page) resetTablePage(page);
      refreshPageContent();
    });
  });

  document.querySelectorAll("[data-journal-audit-sort]").forEach((button) => {
    button.addEventListener("click", () => {
      const key = button.dataset.journalAuditSort;
      journalAuditSort = {
        key,
        dir: journalAuditSort.key === key && journalAuditSort.dir === "desc" ? "asc" : "desc"
      };
      resetTablePage("journal-audit");
      refreshPageContent();
    });
  });

  document.querySelectorAll("[data-journal-filter-col]").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      const key = button.dataset.journalFilterCol;
      const value = button.dataset.journalFilterValue || "";
      if (value) journalColumnFilters[key] = value;
      else delete journalColumnFilters[key];
      journalOpenColumn = "";
      resetTablePage("journal");
      refreshPageContent();
    });
  });


  document.querySelector(".leave-cal-prev")?.addEventListener("click", () => {
    shiftLeaveCalendarMonth(-1);
  });

  document.querySelector(".leave-cal-next")?.addEventListener("click", () => {
    shiftLeaveCalendarMonth(1);
  });

  document.querySelector(".leave-cal-today")?.addEventListener("click", () => {
    resetLeaveCalendarToToday();
  });

  document.querySelector("#mark-all-alerts-read")?.addEventListener("click", () => {
    withAction(async () => {
      const unreadIds = (appData.hrAlerts || []).filter((alert) => !alert.read_at).map((alert) => alert.id);
      if (!unreadIds.length) return;
      const { error } = await supabaseClient
        .from("hr_alerts")
        .update({ read_at: new Date().toISOString() })
        .in("id", unreadIds)
        .eq("recipient_id", session.user.id);
      if (error) throw error;
    });
  });

  document.querySelectorAll("[data-alert-read]").forEach((button) => {
    button.addEventListener("click", () => {
      const alertId = button.dataset.alertRead;
      withAction(async () => {
        const { error } = await supabaseClient
          .from("hr_alerts")
          .update({ read_at: new Date().toISOString() })
          .eq("id", alertId)
          .eq("recipient_id", session.user.id);
        if (error) throw error;
      });
    });
  });

  document.querySelectorAll("[data-alert-delete]").forEach((button) => {
    button.addEventListener("click", () => {
      const alertId = button.dataset.alertDelete;
      withAction(async () => {
        const { error } = await supabaseClient
          .from("hr_alerts")
          .delete()
          .eq("id", alertId)
          .eq("recipient_id", session.user.id);
        if (error) throw error;
      });
    });
  });

  document.querySelector("#delete-all-alerts")?.addEventListener("click", () => {
    const alertIds = (appData.hrAlerts || []).map((alert) => alert.id);
    if (!alertIds.length) return;
    if (!confirm("Supprimer toutes les alertes RH ?")) return;
    withAction(async () => {
      const { error } = await supabaseClient
        .from("hr_alerts")
        .delete()
        .in("id", alertIds)
        .eq("recipient_id", session.user.id);
      if (error) throw error;
    });
  });

  document.querySelector("#ibi-operators-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const emails = [0, 1, 2].map((index) => data.get(`ibi_email_${index}`));
    withAction(async () => {
      await saveIbiOperators(emails);
      currentPage = "creator";
    });
  });

  document.querySelectorAll("[data-ibi-remove]").forEach((button) => {
    button.addEventListener("click", () => {
      const email = String(button.dataset.ibiRemove || "").trim().toLowerCase();
      if (!email) return;
      if (!confirm(`Retirer l'accès Canva IBI de ${email} ?`)) return;
      withAction(async () => {
        await saveIbiOperators(getIbiOperators().filter((item) => item !== email));
        currentPage = "creator";
      });
    });
  });

  document.querySelector("#creator-nav-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const settings = getDefaultNavVisibility();

    NAV_VISIBILITY_PAGES.forEach((page) => {
      NAV_VISIBILITY_AUDIENCES.forEach((audience) => {
        settings[page.id][audience.id] = data.get(`${page.id}_${audience.id}`) === "on";
      });
    });

    withAction(async () => {
      await saveNavVisibility(settings);
      currentPage = "creator";
    });
  });

  bindUserAccountSection();
  bindCreatorAccountsSection();

  const syncLeaveTypeUi = () => {
    const type = document.querySelector("#leave-type")?.value || "";
    const def = getAbsenceDef(type);
    const fileWrap = document.querySelector("#leave-file-wrap");
    const unitSelect = document.querySelector("[name='unit']");
    const unitLabel = unitSelect?.closest("label");
    const half = document.querySelector("#leave-half-wrap");
    const hours = document.querySelector("#leave-hours-wrap");
    const startInput = document.querySelector("#leave-form [name='start']");
    const endInput = document.querySelector("#leave-form [name='end']");
    const required = leaveNeedsAttachment(type);
    const isHours = Boolean(def?.unit === "hours" || leaveIsHoursUnit(type));
    if (fileWrap) {
      const input = fileWrap.querySelector("input");
      fileWrap.hidden = !required;
      if (input) input.required = required;
    }
    if (unitSelect) {
      unitSelect.value = isHours ? "hours" : (unitSelect.value === "half" && !def?.fixedDays ? "half" : "days");
      if (unitLabel) unitLabel.hidden = Boolean(def?.fixedDays) || isHours;
    }
    if (half) half.hidden = unitSelect?.value !== "half";
    if (hours) hours.hidden = !isHours && unitSelect?.value !== "hours";
    if (def?.fixedDays && startInput?.value && endInput) {
      endInput.value = addWorkingDaysKey(startInput.value, def.fixedDays);
      endInput.readOnly = true;
    } else if (endInput) {
      endInput.readOnly = false;
    }
  };

  document.querySelector("#leave-type")?.addEventListener("change", syncLeaveTypeUi);
  document.querySelector("#leave-form [name='start']")?.addEventListener("change", syncLeaveTypeUi);
  document.querySelector("[name='unit']")?.addEventListener("change", (event) => {
    const unit = event.currentTarget.value;
    const half = document.querySelector("#leave-half-wrap");
    const hours = document.querySelector("#leave-hours-wrap");
    if (half) half.hidden = unit !== "half";
    if (hours) hours.hidden = unit !== "hours";
  });
  syncLeaveTypeUi();

  document.querySelector("#leave-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!canWriteModule("leave")) {
      alert("Droit d'écriture manquant sur Congés.");
      return;
    }
    const form = event.currentTarget;
    const data = new FormData(form);
    const departRaw = String(data.get("depart_time") || "").trim();
    const departMatch = departRaw.match(/^(\d{2}:\d{2})(?::\d{2})?$/);
    const departTime = departMatch ? departMatch[1] : "";
    let start = data.get("start");
    let type = String(data.get("type") || "");
    if (departRaw) {
      if (!departTime) {
        alert("Indiquez l'heure de départ.");
        return;
      }
      if (start !== toDateKey(new Date())) {
        alert("Un départ anticipé se demande pour la journée en cours.");
        return;
      }
      type = "DEPART";
    }
    const def = getAbsenceDef(type);
    const unit = def?.unit === "hours" || leaveIsHoursUnit(type)
      ? "hours"
      : (def?.fixedDays ? "days" : String(data.get("unit") || "days"));
    if (def?.adminOnly && !isAdmin()) {
      alert("Ce code d'absence est réservé aux RH.");
      return;
    }
    if (def?.grades && !isAdmin() && !def.grades.includes(getLeaveGrade())) {
      alert("Ce code de congés payés n'est pas disponible pour votre profil.");
      return;
    }
    let end = departTime ? start : data.get("end");
    if (def?.fixedDays && start) {
      end = addWorkingDaysKey(start, def.fixedDays);
    }
    if (new Date(end) < new Date(start)) {
      alert("La date de fin doit être postérieure à la date de début.");
      return;
    }
    if (hasOverlappingLeave(start, end)) {
      alert("Les absences ne peuvent pas se chevaucher.");
      return;
    }
    if (seniorityMonths() < 6 && !hasOrgWideAccess() && leaveTypeKey(type) === "cp") {
      alert("Une ancienneté minimale de 6 mois est requise pour poser des congés payés, sauf dérogation RH.");
      return;
    }
    const days = unit === "hours" ? 0 : (def?.fixedDays || (unit === "half" ? 0.5 : daysBetween(start, end)));
    if (unit !== "hours" && days <= 0) {
      alert("La période ne contient aucun jour ouvré.");
      return;
    }
    if (leaveNeedsAttachment(type) && !data.get("file")?.name) {
      alert("Un justificatif est obligatoire pour ce type d'absence.");
      return;
    }
    const chain = getLeaveValidatorChain(session?.user?.id);
    const first = chain[0];

    withAction(async () => {
      const payload = {
        type,
        start,
        end,
        days,
        hours: unit === "hours" && !departTime ? Number(data.get("hours") || 0) : null,
        unit,
        halfDay: unit === "half" ? data.get("half_day") : "",
        motif: departTime ? `Départ anticipé à ${departTime}` : (def?.label || type),
        attachmentName: data.get("file")?.name || "",
        comment: data.get("comment") || "",
        workflowStep: isAutoValidationRole() ? 99 : 1,
        status: isAutoValidationRole() ? "Validé" : `A valider — ${first?.role || "Manager N+1"}`,
        userId: session?.user?.id
      };

      if (usesDatabase()) {
        await insertLeaveRequestRow({
          user_id: session.user.id,
          leave_type: payload.type,
          start_date: payload.start,
          end_date: payload.end,
          days: payload.days,
          hours: payload.hours,
          unit: payload.unit,
          half_day: payload.halfDay || null,
          motif: payload.motif || null,
          attachment_name: payload.attachmentName || null,
          workflow_step: payload.workflowStep,
          comment: payload.comment,
          status: payload.status
        });
      } else {
        const requests = loadStore("leaveRequests", []);
        requests.unshift({ id: Date.now(), ...payload, created: new Date().toISOString() });
        saveStore("leaveRequests", requests);
      }

      form.reset();
      currentPage = "leave";
    });
  });

  document.querySelector("#salary-advance-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!canWriteModule("attestations")) {
      alert("Droit d'écriture manquant sur Demande RH.");
      return;
    }
    const form = event.currentTarget;
    const data = new FormData(form);
    const amount = Number(data.get("amount"));
    if (!Number.isFinite(amount) || amount <= 0) {
      alert("Indiquez un montant d'avance supérieur à 0.");
      return;
    }
    const quota = getSalaryAdvanceQuota();
    if (!quota.ok) {
      alert(quota.reason || "Demande d'avance impossible.");
      return;
    }
    const advanceKind = String(data.get("advance_kind") || "").trim().toLowerCase();
    if (advanceKind !== "normale" && advanceKind !== "exceptionnelle") {
      alert("Choisissez le type d'avance : exceptionnelle ou standard.");
      return;
    }

    withAction(async () => {
      const payload = {
        amount,
        reason: String(data.get("reason") || "").trim(),
        advanceKind,
        status: isAutoValidationRole() ? "Validé" : "A valider"
      };

      if (usesDatabase()) {
        const { error } = await supabaseClient.from("salary_advance_requests").insert({
          user_id: session.user.id,
          amount: payload.amount,
          reason: payload.reason,
          advance_kind: payload.advanceKind,
          status: payload.status
        });
        if (error) throw error;
      } else {
        const requests = loadStore("salaryAdvanceRequests", []);
        requests.unshift({
          id: Date.now(),
          userId: session?.user?.id,
          ...payload,
          requestedAmount: payload.amount,
          created: new Date().toISOString()
        });
        saveStore("salaryAdvanceRequests", requests);
      }

      form.reset();
      currentPage = "attestations";
    });
  });

  document.querySelector("#attestation-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!canWriteModule("attestations")) {
      alert("Droit d'écriture manquant sur Demande RH.");
      return;
    }
    const form = event.currentTarget;
    const data = new FormData(form);
    const types = [...new Set(data.getAll("types"))]
      .map((item) => String(item || "").trim())
      .filter((type) => attestationTypes.includes(type));
    const reason = String(data.get("reason") || "").trim();
    if (!types.length) {
      alert("Sélectionnez au moins un type d'attestation.");
      return;
    }
    if (!reason) {
      alert("Indiquez le motif de la demande.");
      return;
    }
    const quota = getAttestationQuota();
    const blocked = types.filter((type) => (quota.byType[type]?.remaining ?? 0) <= 0);
    if (blocked.length) {
      const details = blocked.map((type) => {
        const next = quota.byType[type]?.nextAvailableLabel;
        return next ? `${type} (prochaine demande le ${next})` : type;
      }).join(", ");
      alert(`Déjà demandé il y a moins de ${quota.cooldownMonths} mois : ${details}. Un seul document du même type tous les ${quota.cooldownMonths} mois.`);
      return;
    }

    withAction(async () => {
      if (usesDatabase()) {
        const { error } = await supabaseClient.from("attestation_requests").insert(
          types.map((type) => ({
            user_id: session.user.id,
            document_type: type,
            reason,
            status: isAutoValidationRole() ? "Validé" : "A valider"
          }))
        );
        if (error) throw error;
      } else {
        const requests = loadStore("attestationRequests", []);
        const created = new Date().toISOString();
        types.forEach((type, index) => {
          requests.unshift({
            id: `${Date.now()}-${index}`,
            userId: session?.user?.id,
            kind: "attestation",
            type,
            reason,
            status: "A valider",
            created
          });
        });
        saveStore("attestationRequests", requests);
      }

      form.reset();
      currentPage = "attestations";
    });
  });

  document.querySelector("#other-request-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const types = [...new Set(data.getAll("types"))]
      .map((item) => String(item || "").trim())
      .filter((type) => otherRequestTypes.includes(type));
    const reason = String(data.get("reason") || "").trim();
    const otherDetail = String(data.get("other_detail") || "").replace(/\s+/g, " ").trim().slice(0, 120);
    if (types.length !== 1) {
      alert("Sélectionnez un type de demande.");
      return;
    }
    if (types.includes(OTHER_REQUEST_CUSTOM) && !otherDetail) {
      alert("Précisez le type de demande (Autres).");
      return;
    }
    if (!reason) {
      alert("Indiquez le motif de la demande.");
      return;
    }
    const documentTypes = types.map((type) => (
      type === OTHER_REQUEST_CUSTOM ? `${OTHER_REQUEST_CUSTOM} : ${otherDetail}` : type
    ));

    withAction(async () => {
      if (usesDatabase()) {
        const { error } = await supabaseClient.from("attestation_requests").insert(
          documentTypes.map((type) => ({
            user_id: session.user.id,
            document_type: type,
            reason,
            status: isAutoValidationRole() ? "Validé" : "A valider"
          }))
        );
        if (error) throw error;
      } else {
        const requests = loadStore("attestationRequests", []);
        const created = new Date().toISOString();
        documentTypes.forEach((type, index) => {
          requests.unshift({
            id: `${Date.now()}-${index}`,
            userId: session?.user?.id,
            kind: "other",
            type,
            reason,
            status: "A valider",
            created
          });
        });
        saveStore("attestationRequests", requests);
      }

      form.reset();
      currentPage = "attestations";
    });
  });

  const settleHrItem = (kind, itemId, refuse, rectify = null) => {
    const table = kind === "advance" ? "salary_advance_requests" : "attestation_requests";
    const store = kind === "advance" ? "salaryAdvanceRequests" : "attestationRequests";
    const current = getHrRequests().find((item) => String(item.id) === String(itemId) && item.kind === kind);
    if (!current || !canValidateHrRequest(current)) return;
    withAction(async () => {
      const status = refuse ? "Refuse" : "Approuve";
      const original = kind === "advance" ? advanceRequestedAmount(current) : null;
      const payload = { status };
      if (rectify) {
        payload.amount = rectify.amount;
        payload.requested_amount = original;
        payload.review_comment = rectify.comment;
        payload.reviewed_by = session?.user?.id || null;
        payload.reviewed_at = new Date().toISOString();
      }
      if (usesDatabase()) {
        const { error } = await supabaseClient.from(table).update(payload).eq("id", itemId);
        if (error) throw error;
      } else {
        saveStore(store, loadStore(store, []).map((item) => (
          String(item.id) === String(itemId)
            ? {
              ...item,
              status,
              ...(rectify ? {
                amount: rectify.amount,
                requestedAmount: original,
                reviewComment: rectify.comment
              } : {})
            }
            : item
        )));
        const type = current.kind === "advance" ? "Avance sur salaire" : (current.type || "Demande RH");
        const rectified = Boolean(rectify) && Number(rectify.amount) !== Number(original);
        pushDemoHrAlert({
          recipientId: current.userId,
          title: refuse ? "Demande refusée" : (rectified ? "Avance rectifiée" : "Demande validée"),
          body: refuse
            ? `Votre demande a été refusée. ${type}`
            : rectified
              ? `Votre avance a été validée à ${formatMad(rectify.amount)} au lieu de ${formatMad(original)}.`
              : `Votre demande a été acceptée. ${type}`,
          kind: "validation",
          page: "attestations",
          dedupe: `hr-${itemId}-${status}-${rectify?.amount || current.amount || ""}`
        });
      }
      currentPage = "attestations";
    });
  };

  const closeAdvanceRectifyDialog = () => {
    document.getElementById("advance-rectify-overlay")?.remove();
  };

  const openAdvanceRectifyDialog = (itemId) => {
    const current = getHrRequests().find((item) => String(item.id) === String(itemId) && item.kind === "advance");
    if (!current || !canValidateHrRequest(current)) return;
    closeAdvanceRectifyDialog();
    const requested = advanceRequestedAmount(current);
    const overlay = document.createElement("div");
    overlay.id = "advance-rectify-overlay";
    overlay.className = "punch-rectify-overlay";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-labelledby", "advance-rectify-title");
    overlay.innerHTML = `
      <form id="advance-rectify-form" class="punch-rectify-card">
        <h3 id="advance-rectify-title">Rectifier le montant</h3>
        <p class="hierarchy-meta">${escapeHtml(profileById(current.userId)?.full_name || "Collaborateur")} · demandé ${escapeHtml(formatMad(requested))}</p>
        <p class="data-note">Indiquez le montant retenu et expliquez pourquoi il diffère de la demande. Le collaborateur verra ce commentaire.</p>
        <label>
          Montant demandé
          <input type="text" value="${escapeHtml(formatMad(requested))}" readonly>
        </label>
        <label>
          Montant rectifié
          <input type="number" name="amount" min="1" step="0.01" required placeholder="Nouveau montant">
        </label>
        <label class="popup-comment-field">
          Pourquoi le montant a changé
          <textarea name="comment" rows="4" required minlength="4" maxlength="400" placeholder="Ex. plafond interne, montant déjà avancé, pièce manquante..."></textarea>
        </label>
        <div class="punch-rectify-actions">
          <button type="button" class="outline-button" data-advance-rectify-close>Annuler</button>
          <button type="submit" class="primary">Valider le montant rectifié</button>
        </div>
      </form>`;
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) closeAdvanceRectifyDialog();
    });
    overlay.querySelector("[data-advance-rectify-close]")?.addEventListener("click", closeAdvanceRectifyDialog);
    overlay.querySelector("#advance-rectify-form")?.addEventListener("submit", (event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const amount = Number(data.get("amount"));
      const comment = String(data.get("comment") || "").trim();
      if (!Number.isFinite(amount) || amount <= 0) {
        alert("Indiquez un montant d'avance supérieur à 0.");
        return;
      }
      if (amount === Number(requested)) {
        alert("Le montant rectifié doit être différent du montant demandé. Utilisez Valider pour conserver le montant.");
        return;
      }
      if (comment.length < 4) {
        alert("Indiquez pourquoi le montant a été modifié.");
        return;
      }
      closeAdvanceRectifyDialog();
      settleHrItem("advance", itemId, false, { amount, comment });
    });
    document.body.appendChild(overlay);
    overlay.querySelector("[name='amount']")?.focus();
  };

  document.querySelectorAll(".hr-approve").forEach((button) => {
    button.addEventListener("click", () => settleHrItem(button.dataset.hrKind, button.dataset.hrId, false));
  });
  document.querySelectorAll(".hr-reject").forEach((button) => {
    button.addEventListener("click", () => settleHrItem(button.dataset.hrKind, button.dataset.hrId, true));
  });
  document.querySelectorAll(".hr-rectify").forEach((button) => {
    button.addEventListener("click", () => openAdvanceRectifyDialog(button.dataset.hrId));
  });

  document.querySelector("#admin-hr-doc-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const file = data.get("file");
    const fileEntry = file instanceof File && file.size > 0 ? file : null;
    if (!canShareHrDocuments()) {
      alert("Le partage est réservé aux comptes désignés en écriture.");
      return;
    }

    withAction(async () => {
      const payload = {
        title: String(data.get("title") || "").trim(),
        description: String(data.get("description") || "").trim(),
        category: String(data.get("category") || "General").trim(),
        visibility: String(data.get("visibility") || "all"),
        published_at: new Date().toISOString().slice(0, 10),
        created_by: session.user.id,
        file_url: "",
        storage_path: null
      };

      if (usesDatabase()) {
        if (!fileEntry) throw new Error("Sélectionnez un fichier à téléverser.");
        if (fileEntry.size > HR_DOCUMENT_MAX_BYTES) {
          throw new Error("Fichier trop volumineux. Taille maximum : 10 Mo.");
        }
        const uploaded = await uploadHrDocumentFile(fileEntry);
        payload.storage_path = uploaded.storagePath;
        const { error } = await supabaseClient.from("hr_documents").insert(payload);
        if (error && errorMentionsAny(error, HR_DOCUMENT_OPTIONAL_FIELDS)) {
          const retry = await supabaseClient
            .from("hr_documents")
            .insert(stripFields(payload, HR_DOCUMENT_OPTIONAL_FIELDS));
          if (retry.error) throw retry.error;
        } else if (error) {
          throw error;
        }
      } else {
        if (!fileEntry) throw new Error("Sélectionnez un fichier ou connectez-vous avec Microsoft.");
        const docs = loadStore("hrDocuments", demoHrDocuments);
        const localId = `local-${Date.now()}`;
        docs.unshift({
          id: localId,
          ...payload,
          file_url: "#",
          file_name: fileEntry.name
        });
        demoHrDocumentBlobs.set(localId, fileEntry);
        saveStore("hrDocuments", docs);
      }

      form.reset();
      currentPage = "documents";
    });
  });

  document.querySelectorAll(".admin-delete-hr-doc").forEach((button) => {
    button.addEventListener("click", () => {
      if (!canShareHrDocuments()) return;
      if (!confirm("Retirer ce document partagé ?")) return;
      withAction(async () => {
        const docId = button.dataset.docId;
        const storagePath = button.dataset.storagePath;
        if (usesDatabase()) {
          if (storagePath) {
            const { error: storageError } = await supabaseClient.storage
              .from(HR_DOCUMENTS_BUCKET)
              .remove([storagePath]);
            if (storageError) throw storageError;
          }
          const { error } = await supabaseClient.from("hr_documents").delete().eq("id", docId);
          if (error) throw error;
        } else {
          const docs = loadStore("hrDocuments", demoHrDocuments).filter((doc) => doc.id !== docId);
          demoHrDocumentBlobs.delete(String(docId));
          if (appData.documentPreview?.id === docId) closeHrDocumentPreview();
          saveStore("hrDocuments", docs);
        }
        currentPage = "documents";
      });
    });
  });

  document.querySelector("#admin-payslip-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const file = data.get("file");
    const fileEntry = file instanceof File && file.size > 0 ? file : null;
    const month = Number(data.get("period_month"));
    const year = Number(data.get("period_year"));
    const userId = String(data.get("user_id") || "");
    const periodLabel = new Date(year, month - 1, 1).toLocaleDateString("fr-FR", { month: "long", year: "numeric" });

    withAction(async () => {
      const payload = {
        user_id: userId,
        period_month: month,
        period_year: year,
        period_label: periodLabel,
        file_url: "",
        storage_path: null
      };

      if (usesDatabase()) {
        if (!fileEntry) throw new Error("Sélectionnez un fichier PDF à téléverser.");
        if (fileEntry.size > HR_DOCUMENT_MAX_BYTES) {
          throw new Error("Fichier trop volumineux. Taille maximum : 10 Mo.");
        }
        const { data: existing } = await supabaseClient
          .from("payslips")
          .select("storage_path")
          .eq("user_id", userId)
          .eq("period_year", year)
          .eq("period_month", month)
          .maybeSingle();
        const uploaded = await uploadPayslipFile(fileEntry, userId);
        payload.storage_path = uploaded.storagePath;
        const { error } = await supabaseClient.from("payslips").upsert(payload, {
          onConflict: "user_id,period_year,period_month"
        });
        if (error) throw error;
        if (existing?.storage_path && existing.storage_path !== uploaded.storagePath) {
          await supabaseClient.storage.from(HR_DOCUMENTS_BUCKET).remove([existing.storage_path]);
        }
      } else if (userId === session?.user?.id || demoMode) {
        if (!fileEntry) throw new Error("Sélectionnez un fichier ou connectez-vous avec Microsoft.");
        const slips = loadStore("payslips", buildDemoPayslips());
        slips.unshift({
          id: `local-${Date.now()}`,
          ...payload,
          file_url: "#",
          file_name: fileEntry.name
        });
        saveStore("payslips", slips.slice(0, 12));
      }

      form.reset();
      currentPage = "admin";
    });
  });
}

function bindPrivateFileLinks() {
  document.querySelectorAll("[data-open-hr-doc]").forEach((button) => {
    button.addEventListener("click", async () => {
      const fileRecord = getHrDocuments().find((item) => String(item.id) === String(button.dataset.openHrDoc));
      if (!fileRecord) {
        alert("Fichier introuvable.");
        return;
      }
      try {
        await openHrDocument(fileRecord);
      } catch (error) {
        alert(error?.message || "Impossible d'ouvrir le fichier.");
      }
    });
  });
  document.querySelector("[data-close-hr-doc]")?.addEventListener("click", () => {
    closeHrDocumentPreview();
    renderApp();
  });
  document.querySelectorAll("[data-private-file-kind][data-private-file-id]").forEach((link) => {
    link.addEventListener("click", async (event) => {
      event.preventDefault();
      const collection = link.dataset.privateFileKind === "payslip"
        ? getPayslips()
        : getHrDocuments();
      const fileRecord = collection.find((item) =>
        String(item.id) === String(link.dataset.privateFileId)
      );
      if (!fileRecord) {
        alert("Fichier introuvable.");
        return;
      }
      try {
        if (link.dataset.privateFileKind !== "payslip") {
          await openHrDocument(fileRecord);
          return;
        }
        const blob = await fetchPrivateFileBlob(fileRecord);
        downloadBlobFile(blob, hrDocumentFileName(fileRecord));
      } catch (error) {
        alert(error?.message || "Impossible d'ouvrir le fichier.");
      }
    });
  });
}

function bindAppEvents() {
  bindThemeToggle();
  bindWorkStatusPicker();
  bindElapsedClock();
  bindPrivateFileLinks();

  document.querySelector("#brand-home")?.addEventListener("click", () => {
    navigateToPage("home");
  });
  document.querySelectorAll("[data-demo-persona]").forEach((button) => {
    button.addEventListener("click", () => switchDemoPersona(button.dataset.demoPersona));
  });

  document.querySelectorAll(".sidebar nav [data-page]").forEach((button) => {
    button.addEventListener("click", () => {
      navigateToPage(button.dataset.page);
    });
  });

  const sidebar = document.querySelector(".sidebar");
  const backdrop = document.querySelector(".backdrop");
  document.querySelector(".menu-button")?.addEventListener("click", () => sidebar.classList.add("open"));
  document.querySelector(".close-menu")?.addEventListener("click", () => sidebar.classList.remove("open"));
  backdrop?.addEventListener("click", () => sidebar.classList.remove("open"));

  document.querySelector("#open-own-profile")?.addEventListener("click", () => {
    appData.profileNoticesOpen = false;
    openOwnProfile();
  });
  document.querySelector("#profile-notices")?.addEventListener("click", (event) => {
    event.stopPropagation();
    appData.profileNoticesOpen = !appData.profileNoticesOpen;
    renderApp();
  });
  if (!document.documentElement.dataset.profileNoticesBound) {
    document.documentElement.dataset.profileNoticesBound = "1";
    document.addEventListener("click", (event) => {
      if (!appData.profileNoticesOpen) return;
      if (event.target.closest("#profile-notices") || event.target.closest(".profile-notices")) return;
      appData.profileNoticesOpen = false;
      renderApp();
    });
  }
  document.querySelector("[data-notices-read]")?.addEventListener("click", (event) => {
    event.stopPropagation();
    const state = noticeState();
    profileNotices().forEach((item) => {
      state.read[item.id] = true;
    });
    saveNoticeState(state);
    renderApp();
  });
  document.querySelector("[data-notices-refresh]")?.addEventListener("click", (event) => {
    event.stopPropagation();
    withAction(async () => {
      if (usesDatabase()) {
        await Promise.all([
          loadCollection("hrAlerts", { force: true }),
          loadCollection("leave", { force: true }).catch(() => {}),
          loadCollection("attestations", { force: true }).catch(() => {}),
          loadCollection("gta", { force: true }).catch(() => {})
        ]);
      } else {
        appData.hrAlerts = demoHrAlertsFor(session?.user?.id);
      }
      appData.profileNoticesOpen = true;
    });
  });
  document.querySelector("[data-notices-close]")?.addEventListener("click", (event) => {
    event.stopPropagation();
    appData.profileNoticesOpen = false;
    renderApp();
  });
  document.querySelectorAll("[data-notice-dismiss]").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      const state = noticeState();
      state.dismissed[button.dataset.noticeDismiss] = true;
      saveNoticeState(state);
      renderApp();
    });
  });
  document.querySelectorAll("[data-profile-notice]").forEach((button) => {
    button.addEventListener("click", () => {
      const page = button.dataset.profileNotice;
      appData.profileNoticesOpen = false;
      if (page) navigateToPage(page);
    });
  });

  document.querySelector("#open-guide")?.addEventListener("click", () => {
    startGuide();
  });

  document.querySelector("#logout")?.addEventListener("click", () => {
    signOutUser();
  });

  document.querySelector("#retry-load")?.addEventListener("click", () => {
    dataStamp = Object.create(null);
    bootstrapUser();
  });

  bindPageEvents();
}

function ensureAppContainer() {
  app = document.querySelector("#app");
  if (app) return;

  app = document.createElement("div");
  app.id = "app";
  app.setAttribute("aria-live", "polite");
  const host = document.querySelector("#mainContent, .page-copy, main") || document.body;
  host.appendChild(app);
}

function readPortalUser() {
  const liquidName = app.dataset.portalUser || "";
  const liquidEmail = app.dataset.portalEmail || "";
  const liquidId = app.dataset.portalId || "";
  const liquidWasRendered = liquidId && !liquidId.includes("{{");

  if (liquidWasRendered) {
    return { name: liquidName || "Utilisateur", email: liquidEmail };
  }

  const userElement = document.querySelector(
    ".navbar .user-name, .navbar .username, a[title*='Sign Out'], a[title*='Deconnexion']"
  );
  const visibleName = userElement?.textContent?.trim();
  if (visibleName) return { name: visibleName.replace(/^Signed in as\s*/i, ""), email: "" };

  const pageText = document.body.innerText || "";
  const match = pageText.match(/Signed in as\s+([^\n]+)/i);
  return match ? { name: match[1].trim(), email: "" } : null;
}

function getSupabaseSettings() {
  const cfg = window.HUMANA_CONFIG || {};
  const url = (cfg.API_URL || window.location.origin || "")
    .replace(/\/$/, "");
  return {
    url,
    key: "local"
  };
}

function createSupabaseClient(url, key) {
  return window.supabase.createClient(url, key, {
    auth: {
      detectSessionInUrl: false,
      persistSession: true,
      autoRefreshToken: true,
      flowType: "pkce",
      appendPkceFlowIdToRedirects: true
    }
  });
}

function getSupabaseClient() {
  if (window.__humanaSupabase) return window.__humanaSupabase;
  const { url, key } = getSupabaseSettings();
  if (!url || !key) return null;
  if (!window.supabase?.createClient) return null;
  window.__humanaSupabase = createSupabaseClient(url, key);
  return window.__humanaSupabase;
}

function isOAuthReturn() {
  const params = new URLSearchParams(window.location.search);
  return params.has("code") || window.location.hash.includes("access_token");
}

function clearAuthParamsFromUrl() {
  if (!isOAuthReturn()) return;
  window.history.replaceState({}, document.title, window.location.pathname);
}

async function initialize() {
  try {
    ensureAppContainer();
    if (shouldBootAuthenticatedUi()) showAuthBootScreen();
    bindLoginEvents();
    bindIdleLogout();
    if (!isLocalDevHost()) {
        try {
          sessionStorage.removeItem("humana_demo_mode");
          sessionStorage.removeItem(DEMO_STARTED_KEY);
      } catch (_) { /* ignore */ }
    } else if (mpaMode) {
      let localFlag = false;
      try { localFlag = sessionStorage.getItem("humana_demo_mode") === "1"; } catch (_) { /* ignore */ }
      if (localFlag && isDemoSessionExpired()) {
        try {
          sessionStorage.removeItem("humana_demo_mode");
          sessionStorage.removeItem(DEMO_STARTED_KEY);
          sessionStorage.setItem(SESSION_EXPIRED_KEY, "1");
        } catch (_) { /* ignore */ }
        window.location.href = `${loginHref()}?expired=1`;
        return;
      }
      if (localFlag) {
        demoMode = true;
        ensureAppContainer();
        showAuthBootScreen();
        hydrateDemoWorkspace();
        resetDemoGuide();
        renderApp();
        hideAuthBootScreen();
        scheduleDemoExpiry();
        return;
      }
    }
    const expiredNotice = consumeSessionExpiredMessage();
    if (expiredNotice) setLoginState({ ready: Boolean(supabaseClient), error: expiredNotice });
    if (window.__authReady) await window.__authReady;
    supabaseClient = getSupabaseClient();
    if (!shouldBootAuthenticatedUi()) {
      setLoginState({ ready: Boolean(supabaseClient), error: expiredNotice || undefined });
    }

    if (window.__pendingAuthSession) {
      initialAuthHandled = true;
      await window.humanaRender(window.__pendingAuthSession);
      return;
    }

    const portalUser = readPortalUser();
    if (portalUser) {
      portalMode = true;
      initialAuthHandled = true;
      session = {
        user: {
          email: portalUser.email,
          user_metadata: { full_name: portalUser.name }
        }
      };
      hideAuthBootScreen();
      renderApp();
      return;
    }

    if (!supabaseClient) {
      hideAuthBootScreen();
      if (mpaMode) window.location.href = loginHref();
      return;
    }

    supabaseClient.auth.onAuthStateChange(async (event, nextSession) => {
      if (event === "TOKEN_REFRESHED" && nextSession) {
        session = nextSession;
        scheduleIdleLogout();
        return;
      }
      if (nextSession && (event === "SIGNED_IN" || event === "INITIAL_SESSION")) {
        if (initialAuthHandled) return;
        initialAuthHandled = true;
        session = nextSession;
        demoMode = false;
        showAuthBootScreen();
        // Sur index.html (login), l'app est en mode SPA sans pages/*.js chargées.
        // Toute session valide doit basculer vers la vraie home MPA.
        if (!mpaMode) {
          window.location.href = pageHref("home");
          return;
        }
        await bootstrapUser({ showSpinner: false });
        clearAuthParamsFromUrl();
        return;
      }
      if (event === "SIGNED_OUT") {
        initialAuthHandled = false;
        if (mpaMode) {
          window.location.href = loginHref();
        } else {
        renderLogin();
        }
      }
    });

    const { data, error } = await supabaseClient.auth.getSession();
    if (error) throw error;
    if (data.session && !initialAuthHandled) {
      initialAuthHandled = true;
      session = data.session;
      demoMode = false;
      showAuthBootScreen();
      if (!mpaMode) {
        window.location.href = pageHref("home");
        return;
      }
      await bootstrapUser({ showSpinner: false });
      clearAuthParamsFromUrl();
    } else if (!data.session) {
      hideAuthBootScreen();
      if (mpaMode) window.location.href = loginHref();
    }
  } catch (error) {
    hideAuthBootScreen();
    setLoginState({ ready: false, error: error.message || "Impossible de demarrer l'application." });
  }
}

window.humanaRender = async function (authSession) {
  session = authSession;
  demoMode = false;
  initialAuthHandled = true;
  ensureAppContainer();
  showAuthBootScreen();
  if (!mpaMode) {
    window.location.href = pageHref("home");
    return;
  }
  await bootstrapUser({ showSpinner: false });
  clearAuthParamsFromUrl();
};

const DEMO_LOAD_HEADCOUNT = 300;
const DEMO_FIRST_NAMES = ["Amira", "Yanis", "Lina", "Adam", "Nora", "Sami", "Ines", "Rayan", "Maya", "Nabil", "Sara", "Ilyas", "Aya", "Mehdi", "Lina", "Omar", "Hana", "Youssef", "Salma", "Anas"];
const DEMO_LAST_NAMES = ["Alaoui", "Benali", "Cherkaoui", "Diallo", "El Fassi", "Farah", "Gharbi", "Haddad", "Idrissi", "Jabri", "Karim", "Lahlou", "Mansouri", "Naciri", "Ouazzani", "Rahali", "Saidi", "Tazi", "Amrani", "Berrada"];
let demoLoadCache = { key: "", profiles: null, punches: null, planningEntries: null };

function demoSlug(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ".")
    .replace(/^\.|\.$/g, "");
}

function buildDemoLoadProfiles(baseProfiles) {
  const profiles = baseProfiles.map((profile) => ({ ...profile }));
  const extras = [
    { id: "u-assistant-rh", email: "sonia.martin@humaine.fr", full_name: "Sonia Martin", job_title: "Assistante RH", department: "Ressources humaines", role: "assistant_rh", manager_id: "u-camille", matricule: "HUM-1002", leave_grade: "employee", shift_code: "adm", holiday_calendar: "fr", hired_at: "2019-02-11", leave_balance_cp: 20, leave_balance_rtt: 6 },
    { id: "u-traffic", email: "karim.traffic@humaine.fr", full_name: "Karim El Mansouri", job_title: "Traffic manager", department: "Opérations", role: "traffic", manager_id: "u-thomas", matricule: "HUM-1003", leave_grade: "manager", shift_code: "cs", vacation_codes: ["cs", "ces"], holiday_calendar: "fr", hired_at: "2018-09-03", leave_balance_cp: 22, leave_balance_rtt: 6 },
    { id: "u-support", email: "nora.support@humaine.fr", full_name: "Nora Support", job_title: "Support applicatif", department: "Support", role: "support", manager_id: "u-thomas", matricule: "HUM-1004", leave_grade: "employee", shift_code: "cs", holiday_calendar: "fr", hired_at: "2021-06-01", leave_balance_cp: 16, leave_balance_rtt: 4 },
    { id: "u-talent", email: "lina.talent@humaine.fr", full_name: "Lina Talent", job_title: "Talent acquisition", department: "Ressources humaines", role: "talent_acquisition", manager_id: "u-camille", matricule: "HUM-1005", leave_grade: "employee", shift_code: "adm", holiday_calendar: "fr", hired_at: "2022-01-17", leave_balance_cp: 15, leave_balance_rtt: 4 },
    { id: "u-com", email: "adam.com@humaine.fr", full_name: "Adam Communication", job_title: "Chargé de communication", department: "Communication", role: "charge_com", manager_id: "u-nadia", matricule: "HUM-1006", leave_grade: "employee", shift_code: "cs", holiday_calendar: "fr", hired_at: "2020-11-09", leave_balance_cp: 18, leave_balance_rtt: 5 }
  ];
  extras.forEach((profile) => {
    if (!profiles.some((item) => item.id === profile.id)) profiles.push(profile);
  });
  const managers = profiles.filter((profile) => ["manager", "admin", "rh", "assistant_rh", "traffic"].includes(profile.role));
  const shifts = ["cs", "cs", "cs", "ces", "ces", "rnd", "adm"];
  let index = 0;
  while (profiles.length < DEMO_LOAD_HEADCOUNT) {
    const first = DEMO_FIRST_NAMES[index % DEMO_FIRST_NAMES.length];
    const last = DEMO_LAST_NAMES[Math.floor(index / DEMO_FIRST_NAMES.length) % DEMO_LAST_NAMES.length];
    const shift = shifts[index % shifts.length];
    const manager = managers[index % managers.length];
    const n = String(index + 1).padStart(3, "0");
    profiles.push({
      id: `u-load-${n}`,
      email: `${demoSlug(first)}.${demoSlug(last)}.${n}@humaine.fr`,
      full_name: `${first} ${last}`,
      job_title: shift === "rnd" ? "Ingénieur" : shift === "ces" ? "Conseiller clientèle" : shift === "adm" ? "Gestionnaire" : "Collaborateur",
      department: shift === "rnd" ? "R&D" : shift === "ces" ? "CES" : shift === "adm" ? "Administration" : "Opérations",
      division_name: shift === "rnd" ? (index % 2 ? "Retail" : "Entreprise") : undefined,
      role: "employee",
      manager_id: manager.id,
      matricule: `HUM-${1600 + index}`,
      leave_grade: "employee",
      shift_code: shift,
      holiday_calendar: shift === "rnd" ? "ma" : "fr",
      hired_at: `202${index % 5}-0${(index % 8) + 1}-12`,
      leave_balance_cp: 8 + (index % 16),
      leave_balance_rtt: 2 + (index % 6)
    });
    index += 1;
  }
  return profiles;
}

function demoMonthDayKeys() {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), 1);
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  const keys = [];
  for (let cursor = new Date(start); cursor <= end; cursor.setDate(cursor.getDate() + 1)) {
    keys.push(toDateKey(cursor));
  }
  return keys;
}

function buildDemoLoadActivity(profiles) {
  const dayKeys = demoMonthDayKeys();
  const todayKey = toDateKey(new Date());
  const punches = [];
  const planningEntries = [];
  profiles.forEach((profile, index) => {
    if (profile.employment_status === "departed") return;
    dayKeys.forEach((dayKey) => {
      if (!isWorkingDayKey(dayKey, profile)) return;
      planningEntries.push({
        id: `pl-${profile.id}-${dayKey}`,
        user_id: profile.id,
        work_date: dayKey,
        slot: 1,
        hours: 8,
        kind: "PR",
        source: "assign",
        created_by: profile.manager_id || "u-camille",
        created_at: `${dayKey}T07:00:00.000Z`
      });
      if (dayKey > todayKey) return;
      if ((planningDeptOf(profile) === "adm" && profile.id !== "u-talent") || isDirectorJobProfile(profile)) return;
      const stamp = (hour, minute) => companyDateTimeIso(dayKey, `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`);
      const meta = { full_name: profile.full_name, email: profile.email };
      const rnd = profile.shift_code === "rnd";
      punches.push({ id: `${profile.id}-in-${dayKey}`, user_id: profile.id, punch_type: "in", punched_at: stamp(rnd ? 8 : 7, 50 + (index % 10)), work_location: index % 5 === 0 ? "remote" : "onsite", work_status: "production", profiles: meta });
      punches.push({ id: `${profile.id}-b-${dayKey}`, user_id: profile.id, punch_type: "break_start", punched_at: stamp(12, 5 + (index % 8)), profiles: meta });
      punches.push({ id: `${profile.id}-r-${dayKey}`, user_id: profile.id, punch_type: "break_end", punched_at: stamp(13, 2 + (index % 8)), work_status: "production", profiles: meta });
      punches.push({ id: `${profile.id}-out-${dayKey}`, user_id: profile.id, punch_type: "out", punched_at: stamp(rnd ? 18 : 17, 5 + (index % 8)), profiles: meta });
    });
  });
  return { punches, planningEntries };
}

function demoLoadDataset(baseProfiles) {
  const key = `${toDateKey(new Date())}|${DEMO_LOAD_HEADCOUNT}|adm-director-internal`;
  if (demoLoadCache.key === key && demoLoadCache.profiles) {
    return {
      profiles: demoLoadCache.profiles.map((profile) => ({ ...profile })),
      punches: demoLoadCache.punches,
      planningEntries: demoLoadCache.planningEntries
    };
  }
  const profiles = buildDemoLoadProfiles(baseProfiles);
  profiles.forEach((profile, index) => {
    profile.division_name = profile.division_name || profile.department;
    profile.subdivision_name = profile.subdivision_name || profile.department;
    profile.job_profile = profile.job_profile || profile.job_title;
    profile.org_unit_name = profile.org_unit_name || "Cegid Atlas";
    profile.city = profile.city || "Casablanca";
    profile.gender = profile.gender || (index % 2 ? "F" : "M");
    if (!profile.hr_id) {
      const digits = String(profile.matricule || "").replace(/\D/g, "");
      profile.hr_id = digits ? digits.padStart(7, "0") : String(2000000 + index);
    }
  });
  const activity = buildDemoLoadActivity(profiles);
  demoLoadCache = { key, profiles: profiles.map((profile) => ({ ...profile })), punches: activity.punches, planningEntries: activity.planningEntries };
  return { profiles, punches: activity.punches, planningEntries: activity.planningEntries };
}

function hydrateDemoWorkspace() {
  const profiles = [
    { id: "u-head", email: "amine.bennani@humaine.fr", full_name: "Amine Bennani", job_title: "Head", department: "Direction", role: "manager", manager_id: "", matricule: "HUM-1000", leave_grade: "codir", shift_code: "cs", holiday_calendar: "fr", hired_at: "2015-01-10", leave_balance_cp: 32, leave_balance_rtt: 8 },
    { id: "u-camille", email: "camille.moreau@humaine.fr", full_name: "Camille Moreau", job_title: "Directrice RH", department: "Ressources humaines", role: "admin", manager_id: "u-head", matricule: "HUM-1001", leave_grade: "codir", shift_code: "cs", holiday_calendar: "fr", hired_at: "2018-03-01", leave_balance_cp: 30, leave_balance_rtt: 8 },
    { id: "u-thomas", email: "thomas.bernard@humaine.fr", full_name: "Thomas Bernard", job_title: "Responsable opérations", department: "Opérations", role: "manager", manager_id: "u-camille", matricule: "HUM-1042", leave_grade: "manager", shift_code: "cs", holiday_calendar: "fr", hired_at: "2020-01-15", leave_balance_cp: 24, leave_balance_rtt: 6 },
    { id: "u-sarah", email: "sarah.nguyen@humaine.fr", full_name: "Sarah Nguyen", job_title: "Responsable commercial", department: "Commercial", role: "manager", manager_id: "u-nadia", matricule: "HUM-1088", leave_grade: "manager", shift_code: "cs", holiday_calendar: "fr", hired_at: "2019-09-01", leave_balance_cp: 24, leave_balance_rtt: 8 },
    { id: "u-nadia", email: "nadia.elfassi@humaine.fr", full_name: "Nadia El Fassi", job_title: "Directrice commerciale", department: "Commercial", role: "manager", manager_id: "u-head", matricule: "HUM-1094", leave_grade: "codir", shift_code: "cs", holiday_calendar: "fr", hired_at: "2017-05-02", leave_balance_cp: 28, leave_balance_rtt: 8 },
    { id: "u-lea", email: "lea.martin@humaine.fr", full_name: "Léa Martin", job_title: "Chargée de paie", department: "Ressources humaines", role: "rh", manager_id: "u-thomas", matricule: "HUM-1214", leave_grade: "employee", shift_code: "cs", holiday_calendar: "fr", hired_at: "2024-01-08", leave_balance_cp: 18, leave_balance_rtt: 5 },
    { id: "u-hugo", email: "hugo.petit@humaine.fr", full_name: "Hugo Petit", job_title: "Ingénieur R&D", department: "R&D", division_name: "Entreprise", role: "employee", manager_id: "u-thomas", matricule: "HUM-1307", leave_grade: "employee", shift_code: "rnd", holiday_calendar: "ma", hired_at: "2023-06-12", leave_balance_cp: 18, leave_balance_rtt: 8 },
    { id: "u-nina", email: "nina.rossi@humaine.fr", full_name: "Nina Rossi", job_title: "Commerciale", department: "CES", role: "employee", manager_id: "u-sarah", matricule: "HUM-1420", leave_grade: "employee", shift_code: "ces", holiday_calendar: "fr", hired_at: "2025-11-02", leave_balance_cp: 4, leave_balance_rtt: 2 },
    { id: "u-karim", email: "karim.haddad@humaine.fr", full_name: "Karim Haddad", job_title: "Chef d'équipe commercial", department: "Commercial", role: "manager", manager_id: "u-sarah", matricule: "HUM-1190", leave_grade: "manager", shift_code: "cs", holiday_calendar: "fr", hired_at: "2021-04-05", leave_balance_cp: 22, leave_balance_rtt: 6 },
    { id: "u-julie", email: "julie.lambert@humaine.fr", full_name: "Julie Lambert", job_title: "Gestionnaire de paie", department: "Ressources humaines", role: "employee", manager_id: "u-lea", matricule: "HUM-1501", leave_grade: "employee", shift_code: "cs", holiday_calendar: "fr", hired_at: "2022-02-14", leave_balance_cp: 16, leave_balance_rtt: 5 },
    { id: "u-mehdi", email: "mehdi.benali@humaine.fr", full_name: "Mehdi Benali", job_title: "Assistant paie", department: "Ressources humaines", role: "employee", manager_id: "u-lea", matricule: "HUM-1502", leave_grade: "employee", shift_code: "cs", holiday_calendar: "fr", hired_at: "2024-09-02", leave_balance_cp: 12, leave_balance_rtt: 3 },
    { id: "u-chloe", email: "chloe.dubois@humaine.fr", full_name: "Chloé Dubois", job_title: "Développeuse", department: "R&D", division_name: "Retail", role: "employee", manager_id: "u-hugo", matricule: "HUM-1503", leave_grade: "employee", shift_code: "rnd", holiday_calendar: "ma", hired_at: "2023-03-20", leave_balance_cp: 15, leave_balance_rtt: 6 },
    { id: "u-lucas", email: "lucas.garcia@humaine.fr", full_name: "Lucas Garcia", job_title: "Testeur QA", department: "R&D", division_name: "Entreprise", role: "employee", manager_id: "u-hugo", matricule: "HUM-1504", leave_grade: "employee", shift_code: "rnd", holiday_calendar: "ma", hired_at: "2024-05-13", leave_balance_cp: 11, leave_balance_rtt: 4 },
    { id: "u-ines", email: "ines.lefevre@humaine.fr", full_name: "Inès Lefèvre", job_title: "Conseillère clientèle", department: "CES", role: "employee", manager_id: "u-nina", matricule: "HUM-1505", leave_grade: "employee", shift_code: "ces", holiday_calendar: "fr", hired_at: "2025-01-06", leave_balance_cp: 8, leave_balance_rtt: 2 },
    { id: "u-paul", email: "paul.roux@humaine.fr", full_name: "Paul Roux", job_title: "Conseiller clientèle", department: "CES", role: "employee", manager_id: "u-nina", matricule: "HUM-1506", leave_grade: "employee", shift_code: "ces", holiday_calendar: "fr", hired_at: "2025-03-17", leave_balance_cp: 7, leave_balance_rtt: 2 },
    { id: "u-emma", email: "emma.fontaine@humaine.fr", full_name: "Emma Fontaine", job_title: "Commerciale", department: "Commercial", role: "employee", manager_id: "u-karim", matricule: "HUM-1507", leave_grade: "employee", shift_code: "cs", holiday_calendar: "fr", hired_at: "2023-10-09", leave_balance_cp: 14, leave_balance_rtt: 4 },
    { id: "u-yanis", email: "yanis.morel@humaine.fr", full_name: "Yanis Morel", job_title: "Commercial", department: "Commercial", role: "employee", manager_id: "u-karim", matricule: "HUM-1508", leave_grade: "employee", shift_code: "cs", holiday_calendar: "fr", hired_at: "2024-11-04", leave_balance_cp: 10, leave_balance_rtt: 3 },
    { id: "u-sofiane", email: "sofiane.khalil@humaine.fr", full_name: "Sofiane Khalil", job_title: "Conseiller clientèle", department: "CES", role: "employee", manager_id: "u-nina", matricule: "HUM-1509", leave_grade: "employee", shift_code: "ces", holiday_calendar: "fr", hired_at: "2024-02-01", left_at: "2026-12-15", employment_status: "departed", leave_balance_cp: 5, leave_balance_rtt: 1 }
  ];
  const demoLoad = demoLoadDataset(profiles);
  profiles.length = 0;
  demoLoad.profiles.forEach((profile) => profiles.push(profile));
  const me = profiles.find((profile) => profile.id === demoPersonaProfileId()) || profiles[0];
  session = {
    user: {
      id: me.id,
      email: me.email,
      user_metadata: { full_name: me.full_name, name: me.full_name }
    }
  };
  appData.profile = me;
  appData.hrAlerts = demoHrAlertsFor(me.id);
  appData.orgProfiles = profiles;
  appData.navVisibility = normalizeNavVisibility(loadStore("navVisibility", null));
  if (appData.navVisibility.planning) appData.navVisibility.planning.employee = true;
  appData.studioCreators = normalizeStudioCreators(loadStore("studioCreators", ["camille.moreau@humaine.fr"]));
  appData.ibiOperators = normalizeIbiOperators(loadStore("ibiOperators", []));
  appData.ibiAllowed = false;
  teamPunchFilters = { start: "", end: "", userId: "", scope: "team", detailView: "punches" };
  globalFilters = { start: "", end: "", scope: "all", dept: "all", personId: "", managerId: "", role: "", personIds: [], managerIds: [], roles: [], scopeMenuOpen: false };
  globalReportTab = "synthese";
  absenteeismFilters = defaultAbsenteeismFilters();
  dataRangeContext = "";
  appData.companyTimezone = loadStore("companyTimezone", "GMT+1") === "GMT" ? "GMT" : "GMT+1";
  const lea = profiles.find((profile) => profile.id === "u-lea");
  const hugo = profiles.find((profile) => profile.id === "u-hugo");
  if (lea) lea.birth_date = `1992-${companyMonthDay(0)}`;
  if (hugo) hugo.birth_date = `1992-${companyMonthDay(1)}`;
  appData.shiftHours = normalizeShiftHours(loadStore("shiftHours", defaultShiftHours()));
  appData.planningEntries = demoLoad.planningEntries.slice();
  appData.edsPayroll = loadStore("edsPayroll", {});
  appData.delayReviews = [];
  saveStore("delayReviews", []);
  const demoTodayKey = companyDateKey();
  const demoNoShowKey = demoTodayKey >= PLANNING_AI_FROM && isWorkingDayKey(demoTodayKey, { holiday_calendar: "fr" })
    ? demoTodayKey
    : "";
  const punches = demoLoad.punches.filter((row) => {
    if (row.user_id === me.id && String(row.punch_type) === "out" && String(row.id || "").includes(toDateKey(new Date()))) return false;
    if (demoNoShowKey && row.user_id === "u-emma" && String(row.id || "").includes(demoNoShowKey)) return false;
    if (demoNoShowKey && row.user_id === "u-yanis" && String(row.id || "").includes(demoNoShowKey)) return false;
    if (demoNoShowKey && ["u-hugo", "u-chloe", "u-talent"].includes(row.user_id) && String(row.id || "").includes(demoNoShowKey)) return false;
    return true;
  });
  if (demoNoShowKey) {
    const yanis = profiles.find((profile) => profile.id === "u-yanis");
    const meta = { full_name: yanis?.full_name || "Yanis Morel", email: yanis?.email || "yanis.morel@humaine.fr" };
    punches.push(
      { id: `u-yanis-in-${demoNoShowKey}`, user_id: "u-yanis", punch_type: "in", punched_at: companyDateTimeIso(demoNoShowKey, "08:25"), work_location: "onsite", work_status: "production", profiles: meta },
      { id: `u-yanis-b-${demoNoShowKey}`, user_id: "u-yanis", punch_type: "break_start", punched_at: companyDateTimeIso(demoNoShowKey, "12:00"), profiles: meta },
      { id: `u-yanis-r-${demoNoShowKey}`, user_id: "u-yanis", punch_type: "break_end", punched_at: companyDateTimeIso(demoNoShowKey, "13:20"), work_status: "production", profiles: meta },
      { id: `u-yanis-out-${demoNoShowKey}`, user_id: "u-yanis", punch_type: "out", punched_at: companyDateTimeIso(demoNoShowKey, "17:10"), profiles: meta }
    );
    const demoFlexDays = [
      { id: "u-hugo", start: "08:20", out: "17:20" },
      { id: "u-chloe", start: "09:01", out: "18:01" },
      { id: "u-talent", start: "09:15", out: "18:15" }
    ];
    demoFlexDays.forEach((item) => {
      const profile = profiles.find((row) => row.id === item.id);
      const person = { full_name: profile?.full_name || item.id, email: profile?.email || "" };
      punches.push(
        { id: `${item.id}-in-${demoNoShowKey}`, user_id: item.id, punch_type: "in", punched_at: companyDateTimeIso(demoNoShowKey, item.start), work_location: "onsite", work_status: "production", profiles: person },
        { id: `${item.id}-b-${demoNoShowKey}`, user_id: item.id, punch_type: "break_start", punched_at: companyDateTimeIso(demoNoShowKey, "12:30"), profiles: person },
        { id: `${item.id}-r-${demoNoShowKey}`, user_id: item.id, punch_type: "break_end", punched_at: companyDateTimeIso(demoNoShowKey, "13:30"), work_status: "production", profiles: person },
        { id: `${item.id}-out-${demoNoShowKey}`, user_id: item.id, punch_type: "out", punched_at: companyDateTimeIso(demoNoShowKey, item.out), profiles: person }
      );
    });
  }
  const orgWideDemo = ["admin", "rh", "assistant_rh", "admin_auto", "creator"].includes(String(me.role || "").toLowerCase());
  const vacationLead = String(me.role || "").toLowerCase() === "traffic";
  const vacationDepts = vacationLead ? profileVacationCodes(me) : [];
  const teamIds = new Set(orgWideDemo
    ? profiles.map((profile) => profile.id)
    : vacationLead
      ? profiles.filter((profile) => !vacationDepts.length || vacationDepts.includes(planningDeptOf(profile))).map((profile) => profile.id)
      : [me.id, ...profiles.filter((profile) => profile.manager_id === me.id).map((profile) => profile.id)]);
  appData.teamPunches = punches.filter((row) => teamIds.has(row.user_id));
  appData.journalPunches = appData.teamPunches;
  appData.punches = punches.filter((row) => row.user_id === me.id);
  saveStore("punches", appData.punches.map((row) => ({
    type: row.punch_type,
    time: row.punched_at,
    workLocation: row.work_location || null,
    workStatus: row.work_status || null
  })));
  const nextWork = [];
  const probe = new Date();
  probe.setDate(probe.getDate() + 1);
  while (nextWork.length < 4) {
    const key = toDateKey(probe);
    if (isWorkingDayKey(key)) nextWork.push(key);
    probe.setDate(probe.getDate() + 1);
  }
  const recentAbsence = companyDateKey(new Date(Date.now() - 2 * 86400000));
  saveStore("leaveRequests", [{
    id: "leave-demo-aj",
    userId: "u-lea",
    name: "Léa Martin",
    type: "ABS JUSTTIFIER",
    start: recentAbsence,
    end: recentAbsence,
    days: 1,
    unit: "days",
    hours: 0,
    status: "Validé",
    comment: "",
    created: new Date().toISOString()
  }, {
    id: "leave-demo-retard",
    userId: "u-hugo",
    name: "Hugo Petit",
    type: "RETARD",
    start: recentAbsence,
    end: recentAbsence,
    days: 0,
    unit: "hours",
    hours: 0.88,
    status: "Validé",
    comment: "",
    created: new Date().toISOString()
  }, {
    id: "leave-demo-tt",
    userId: "u-chloe",
    name: "Chloé Dubois",
    type: "Télétravail",
    start: recentAbsence,
    end: recentAbsence,
    days: 1,
    unit: "days",
    hours: 0,
    status: "Validé",
    comment: "",
    created: new Date().toISOString()
  }, {
    id: "leave-demo-half",
    userId: "u-julie",
    name: "Julie Lambert",
    type: "Congés Payés",
    start: recentAbsence,
    end: recentAbsence,
    days: 0.5,
    unit: "half",
    halfDay: "am",
    hours: 0,
    status: "Validé",
    comment: "",
    created: new Date().toISOString()
  }, {
    id: "leave-demo-1",
    userId: "u-lea",
    name: "Lea Martin",
    type: "Congés payés",
    start: toDateKey(new Date(Date.now() + 86400000 * 7)),
    end: toDateKey(new Date(Date.now() + 86400000 * 9)),
    days: 3,
    status: "A valider — Manager N+1",
    workflowStep: 1,
    created: new Date().toISOString()
  }, {
    id: "leave-demo-cp",
    userId: "u-hugo",
    name: "Hugo Petit",
    type: "Congés Payés",
    start: nextWork[0],
    end: nextWork[1],
    days: 2,
    status: "Validé",
    workflowStep: 2,
    created: new Date().toISOString()
  }, {
    id: "leave-demo-rc",
    userId: "u-lea",
    name: "Lea Martin",
    type: "Récupération",
    start: nextWork[0],
    end: nextWork[0],
    days: 1,
    status: "Approuve",
    workflowStep: 2,
    created: new Date().toISOString()
  }, {
    id: "leave-demo-de",
    userId: "u-thomas",
    name: "Thomas Bernard",
    type: "Déplacement",
    start: nextWork[2],
    end: nextWork[2],
    days: 1,
    status: "Validé",
    workflowStep: 2,
    created: new Date().toISOString()
  }, {
    id: "leave-demo-chloe",
    userId: "u-chloe",
    name: "Chloé Dubois",
    type: "Congés Payés",
    start: nextWork[3] || nextWork[0],
    end: nextWork[3] || nextWork[0],
    days: 1,
    status: "Validé",
    workflowStep: 2,
    created: new Date().toISOString()
  }]);
  const todayKey = toDateKey(new Date());
  saveStore("punchCorrections", [{
    id: "corr-demo-1",
    userId: "u-hugo",
    date: todayKey,
    time: "09:12",
    punchKind: "in",
    reason: "Oubli de badge à l'arrivée",
    status: "Approuve",
    reviewedBy: "u-camille",
    reviewedByName: "Camille Moreau",
    created: new Date().toISOString()
  }, {
    id: "corr-demo-2",
    userId: "u-lea",
    date: todayKey,
    time: "12:40",
    punchKind: "break_start",
    reason: "Pause déjeuner non enregistrée",
    status: "A valider",
    created: new Date().toISOString()
  }, {
    id: "corr-demo-yanis-in",
    userId: "u-yanis",
    date: todayKey,
    time: "08:00",
    punchKind: "in",
    reason: "Arrivée réelle à l'heure, badge oublié",
    status: "A valider",
    created: new Date().toISOString()
  }, {
    id: "corr-demo-yanis-lunch",
    userId: "u-yanis",
    date: todayKey,
    time: "13:00",
    punchKind: "break_end",
    reason: "Reprise déjeuner à 13h00, oubli de pointer",
    status: "A valider",
    created: new Date().toISOString()
  }]);
  saveStore("overtimeRequests", [{
    id: "ot-demo-1",
    userId: "u-lea",
    date: todayKey,
    hours: 2,
    reason: "Cloture paie",
    status: "A valider",
    created: new Date().toISOString()
  }]);
  saveStore("activityEntries", [{
    id: "act-demo-1",
    userId: "u-nina",
    date: todayKey,
    hours: 1,
    category: "Formation",
    comment: "Onboarding produit",
    status: "A valider",
    created: new Date().toISOString()
  }]);
  saveStore("attestationRequests", [{
    id: "att-demo-1",
    userId: "u-hugo",
    kind: "attestation",
    type: "Attestation de travail",
    reason: "Dossier de location",
    status: "A valider",
    created: new Date().toISOString()
  }, {
    id: "att-demo-chloe",
    userId: "u-chloe",
    kind: "attestation",
    type: "Attestation de travail",
    reason: "Dossier bancaire",
    status: "Prise en charge",
    created: new Date().toISOString()
  }, {
    id: "oth-demo-1",
    userId: "u-lea",
    kind: "other",
    type: "Assurances",
    reason: "Demande de tableau de garanties",
    status: "A valider",
    created: new Date().toISOString()
  }]);
  saveStore("salaryAdvanceRequests", [{
    id: "adv-demo-1",
    userId: "u-lea",
    kind: "advance",
    amount: 2000,
    requestedAmount: 2000,
    reason: "Urgence familiale",
    advanceKind: "normale",
    status: "A valider",
    created: new Date().toISOString()
  }]);
  teamPunchesInitialLoadDone = true;
  journalPunchesInitialLoadDone = true;
}

const DEMO_PERSONAS = {
  admin: { id: "u-camille", label: "Admin" },
  rh: { id: "u-lea", label: "RH" },
  traffic: { id: "u-traffic", label: "Traffic" },
  manager: { id: "u-thomas", label: "Manager" },
  employee: { id: "u-chloe", label: "Collaborateur" }
};

function normalizeDemoPersona(persona) {
  return Object.prototype.hasOwnProperty.call(DEMO_PERSONAS, persona) ? persona : "admin";
}

function demoPersona() {
  try {
    return normalizeDemoPersona(sessionStorage.getItem(DEMO_PERSONA_KEY));
  } catch (_) {
    return "admin";
  }
}

function demoPersonaProfileId() {
  return DEMO_PERSONAS[demoPersona()].id;
}

function setDemoPersona(persona) {
  try {
    sessionStorage.setItem(DEMO_PERSONA_KEY, normalizeDemoPersona(persona));
  } catch (_) { /* ignore */ }
}

function switchDemoPersona(persona) {
  const next = normalizeDemoPersona(persona);
  if (!demoMode || demoPersona() === next) return;
  setDemoPersona(next);
  currentPage = "home";
  hydrateDemoWorkspace();
  renderApp();
}

function demoPersonaSwitch() {
  if (!demoMode) return "";
  const current = demoPersona();
  const buttons = Object.entries(DEMO_PERSONAS).map(([id, item]) =>
    `<button type="button" class="demo-switch-btn${current === id ? " is-active" : ""}" data-demo-persona="${id}">${item.label}</button>`
  ).join("");
  return `<span class="demo-switch" role="group" aria-label="Vue du compte démo">${buttons}</span>`;
}

window.humanaStartDemo = function (persona) {
  if (!isLocalDevHost()) return;
  setDemoPersona(persona);
  guideForgetVisit(demoPersonaProfileId());
  try { sessionStorage.setItem("humana_demo_mode", "1"); } catch (_) { /* ignore */ }
  markDemoStarted(true);
  if (!mpaMode) {
    window.location.href = pageHref("home");
    return;
  }
  demoMode = true;
  ensureAppContainer();
  showAuthBootScreen();
  hydrateDemoWorkspace();
  resetDemoGuide();
  renderApp();
  hideAuthBootScreen();
  scheduleDemoExpiry();
};








/* HUMANA_PAGE_API_START */
(function publishHumanaPageApi() {
  const api = window.Humana || (window.Humana = {});
  api.pages = api.pages || {};
  Object.assign(api, {
    EVENT_TYPES,
    EVENT_VISIBILITIES,
    JOURNAL_COLUMNS,
    JOURNAL_PAGE_SIZE,
    journalColumnSortDir,
    renderTableSortArrow,
    NAV_VISIBILITY_AUDIENCES,
    NAV_VISIBILITY_PAGES,
    PLANNING_DEPTS,
    planningDeptOptions,
    renderPlanningDeptFilter,
    attestationTypes,
    avatarForProfile,
    badge,
    balanceCard,
    buildEdsRows,
    buildGlobalDashboardData,
    buildAbsenteeismData,
    renderAbsenteeismPanel,
    absenteeismScopeLabel,
    buildOrgTree,
    buildPlanningModel,
    canEditEdsPayroll,
    canModifyCurrentEds,
    canImportEdsPayroll,
    edsPayrollImportMarkup,
    canImportPlanning,
    canAssignPlanningMass,
    canGeneratePlanning,
    renderRndOnsiteCalendar,
    canViewGlobal,
    canViewHrAlerts,
    canViewJournal,
    canViewBank,
    ensureIbiStepUp,
    ibiStepUpHref,
    getIbiOperators,
    renderIbiAccessTable,
    ibiPagePath,
    canViewPlanning,
    planningOwnView,
    planningPunchesPending: () => planningPunchesPending,
    canViewReports,
    canViewTeamPunches,
    cardHeading,
    computeBreakDuration,
    computeWorkedHours,
    countOrgNodes,
    dayGreeting,
    downloadCsv,
    edsFilterMarkup,
    edsPeriodLabel,
    escapeHtml,
    directorBoard,
    setDirectorPresence,
    isSharedOfficeHoliday,
    formatDuration,
    formatEventTimeShort,
    formatEventWhen,
    eventLocalDateTimeValue,
    eventTypeMeta,
    eventVisibilityLabel,
    formatCountdown,
    formatDate,
    formatTime,
    formatTimeSeconds,
    getClockState,
    getClockStatusCopy,
    getCompanyEvents,
    getDefaultTeamPunchRange,
    getDirectReportProfiles,
    getEdsRange,
    ensureGlobalFilters,
    getGlobalDept,
    globalDeptLabel,
    globalCollaboratorOptions,
    globalTeamManagerOptions,
    globalRoleOptions,
    globalScopeLabel,
    globalScopeHasSelection,
    renderGlobalScopeMultiFilter,
    getGlobalFilterRange,
    getGlobalScope,
    getHrDocuments,
    getJournalProfiles,
    getJournalRange,
    getJournalSessions,
    getLeaveBalances,
    getLeaveRequests,
    getLeaveValidatorChain,
    getManagerChain,
    getNavVisibility,
    canAccessPage,
    getAttestationQuota,
    getOwnHrRequests,
    getPunches,
    getSalaryAdvanceQuota,
    getTeamPunchProfiles,
    getTeamPunchScope,
    getTodayPunches,
    getUserName,
    hasOrgWideAccess,
    hasDirectReports,
    hoursCard,
    hrRequestRows,
    isAdmin,
    canOpenAdmin,
    canWriteModule,
    canShareHrDocuments,
    isCreator,
    isFilterPanelOpen,
    isNavPageVisible,
    loadPlateauPlan,
    savePlateauPlan,
    parseCsvGrid,
    parseXlsxGrid,
    leaveChainLabel,
    leaveIsHoursUnit,
    leaveRows,
    leaveTypeOptionsHtml,
    otherRequestTypes,
    paginateList,
    tableSearchBar,
    tableSearchQuery,
    filterTableRows,
    profileSearchText,
    filterPlanningModel,
    filterOrgTree,
    hierarchyOrgProfiles,
    hierarchyVisibleProfiles,
    hierarchyDirectReports,
    prepareOrgSearchView,
    pendingLeaveForValidator,
    isLeaveCalendarAbsence,
    privateFileLinkAttributes,
    profileById,
    punchTypeLabel,
    renderClockActions,
    renderClockStatus,
    renderCreatorAccountsSection,
    renderDateBadge,
    renderDayTimeline,
    renderEventDetailOverlay,
    renderGlobalDailyChart,
    renderGlobalDepartments,
    renderGlobalDonut,
    renderGlobalKpiCards,
    renderGlobalAbsenceTable,
    renderGlobalTopDelays,
    renderGtaClockTools,
    renderGtaSettingsSection,
    renderGtaTeamInbox,
    renderHomeBirthdayCard,
    renderHomeEventsCard,
    renderHomeShiftSummary,
    renderHrAlertsCard,
    renderHrTeamFollowup,
    renderHrValidationInbox,
    renderJournalColumnMenu,
    renderJournalAuditCard,
    renderJournalStatus,
    renderLeaveCalendar,
    renderOrgNode,
    renderOrgVignette,
    renderPendingDelayInbox,
    renderPunchCorrectionInbox,
    renderPlanningCorrectionInbox,
    renderPlanningDelayInbox,
    renderPlanningPunchDetail,
    renderJustifiedAbsenceInbox,
    renderPlanningAssignPanel,
    renderPlanningGaps,
    renderPlanningGrid,
    renderPlanningLog,
    renderProfilePyramidCard,
    renderPunchHistory,
    renderTablePager,
    resetTablePage,
    renderApp,
    renderTeamPunchDetailCard,
    renderTeamPunchRoster,
    renderUnjustifiedAbsenceInbox,
    renderUserAccountSection,
    SHOW_DEFERRED_ADMIN_CARDS,
    renderWorkLocationBadge,
    renderWorkLocationSelector,
    resolveDailyRowWorkLocation,
    roleLabels,
    sanitizeEventPosterUrl,
    seniorityMonths,
    summarizeTeamPunchesByDay,
    summarizeTeamPunchesByUser,
    usesDatabase,
    visibleEdsColumns
  });
  Object.defineProperties(api, {
    appData: {
      enumerable: true,
      configurable: true,
      get() { return appData; },
      set(v) { appData = v; }
    },
    demoMode: {
      enumerable: true,
      configurable: true,
      get() { return demoMode; },
      set(v) { demoMode = v; }
    },
    hierarchySearch: {
      enumerable: true,
      configurable: true,
      get() { return hierarchySearch; },
      set(v) { hierarchySearch = v; }
    },
    journalColumnFilters: {
      enumerable: true,
      configurable: true,
      get() { return journalColumnFilters; },
      set(v) { journalColumnFilters = v; }
    },
    journalFilters: {
      enumerable: true,
      configurable: true,
      get() { return journalFilters; },
      set(v) { journalFilters = v; }
    },
    journalFullscreen: {
      enumerable: true,
      configurable: true,
      get() { return journalFullscreen; },
      set(v) { journalFullscreen = v; }
    },
    journalOpenColumn: {
      enumerable: true,
      configurable: true,
      get() { return journalOpenColumn; },
      set(v) { journalOpenColumn = v; }
    },
    journalSort: {
      enumerable: true,
      configurable: true,
      get() { return journalSort; },
      set(v) { journalSort = v; }
    },
    planningState: {
      enumerable: true,
      configurable: true,
      get() { return planningState; },
      set(v) { planningState = v; }
    },
    session: {
      enumerable: true,
      configurable: true,
      get() { return session; },
      set(v) { session = v; }
    },
    teamPunchFilters: {
      enumerable: true,
      configurable: true,
      get() { return teamPunchFilters; },
      set(v) { teamPunchFilters = v; }
    },
    globalFilters: {
      enumerable: true,
      configurable: true,
      get() { return globalFilters; },
      set(v) { globalFilters = v; }
    },
    globalReportTab: {
      enumerable: true,
      configurable: true,
      get() { return globalReportTab; },
      set(v) { globalReportTab = v; }
    }
  });
})();
/* HUMANA_PAGE_API_END */

// Retarde initialize() jusqu'à ce que tous les scripts du HTML aient été
// exécutés (dont pages/<key>.js), y compris avec defer. Sans cela, un
// renderApp() déclenché dans initialize pourrait tirer avant que le registre
// window.Humana.pages soit peuplé.
if (document.readyState !== "complete") {
  document.addEventListener("DOMContentLoaded", initialize, { once: true });
} else {
  initialize();
}
})();
