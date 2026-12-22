import assert from "node:assert/strict";
import test from "node:test";
import {
  absenceHrIdUpdates,
  absencesFromGrid,
  canonicalAbsenceType,
  employeesFromGrid,
  fileKind,
  filesInOrder,
  mapCoreHeaders,
  parseHrDate,
  planAbsenceSync,
  planEmployeeSync,
  planManagerLinks
} from "../src/sftp-employees.js";

const headers = [
  "Changes", "Person ID", "External ID", "Last Name", "First Name", "Full Name",
  "E-mail Address", "Job Name", "Department", "Division Name", "SubDivision Name",
  "Period Init Date", "Period End Date", "Status", "Manager HR ID", "External ID"
];

test("PROFESSIONAL_EMAIL est lu comme e-mail professionnel", () => {
  const keys = mapCoreHeaders(["External ID", "PROFESSIONAL_EMAIL", "PERSONAL_EMAIL"]);
  assert.deepEqual(keys, ["matricule", "email", "personalEmail"]);
  const rows = employeesFromGrid([
    ["External ID", "Last Name", "First Name", "PROFESSIONAL_EMAIL"],
    ["400", "Martin", "Léa", "lea.pro@exemple.fr"]
  ], "2026-12-22");
  assert.equal(rows[0].email, "lea.pro@exemple.fr");
});

test("un e-mail manquant est repris depuis PROFESSIONAL_EMAIL", () => {
  const grid = [[
    "External ID", "Last Name", "First Name", "PROFESSIONAL_EMAIL", "Job Name"
  ], [
    "100", "Martin", "Léa", "lea@exemple.fr", "Paie"
  ]];
  const existing = [{
    id: "p-lea",
    matricule: "100",
    full_name: "Léa Martin",
    email: null,
    job_title: "Paie",
    department: "RH"
  }, {
    id: "p-placeholder",
    matricule: "101",
    full_name: "Hugo Petit",
    email: "hugo@import.humana.local",
    job_title: "Ingénieur",
    department: "R&D"
  }];
  const incoming = employeesFromGrid([
    grid[0],
    grid[1],
    ["101", "Petit", "Hugo", "hugo@exemple.fr", "Ingénieur"]
  ], "2026-12-22");
  const { summary, planned } = planEmployeeSync(incoming, existing, "2026-12-22");
  assert.equal(summary.update, 2);
  assert.equal(planned.find((item) => item.id === "p-lea").changed.email, "lea@exemple.fr");
  assert.equal(planned.find((item) => item.id === "p-placeholder").changed.email, "hugo@exemple.fr");
});

test("External ID est le matricule, le second est le manager, Department n'est pas la BU", () => {
  const keys = mapCoreHeaders(headers);
  assert.equal(keys[2], "matricule");
  assert.equal(keys[8], "department");
  assert.equal(keys[9], "divisionName");
  assert.equal(keys[10], "subdivisionName");
  assert.equal(keys[15], "managerMatricule");
  const org = mapCoreHeaders(["Division Name", "SubDivision Name", "JobFamily Name", "JobProfile Name", "Familia de puesto", "Perfil de puesto"]);
  assert.deepEqual(org, ["divisionName", "subdivisionName", "jobFamily", "jobProfile", "jobFamily", "jobProfile"]);
});

test("une ligne identique est ignorée, une ligne modifiée est mise à jour", () => {
  const grid = [
    headers,
    ["", "10", "100", "Martin", "Léa", "Léa Martin", "lea@exemple.fr", "Paie", "RH", "BU", "SUB", "2024-01-08", "", "Active", "1", "1001"],
    ["", "11", "101", "Petit", "Hugo", "Hugo Petit", "hugo@exemple.fr", "Ingénieur", "R&D", "BU", "SUB", "2023-06-12", "", "Active", "1", "1001"]
  ];
  const existing = [{
    id: "p-lea",
    matricule: "100",
    full_name: "Léa Martin",
    email: "lea@exemple.fr",
    job_title: "Paie",
    department: "RH",
    hired_at: "2024-01-08",
    manager_id: "p-boss"
  }, {
    id: "p-boss",
    matricule: "1001",
    full_name: "Camille Moreau",
    email: "camille@exemple.fr",
    job_title: "RH",
    department: "RH",
    hired_at: "2018-03-01",
    manager_id: null
  }];
  const incoming = employeesFromGrid(grid, "2026-11-30");
  const { summary, planned } = planEmployeeSync(incoming, existing, "2026-11-30");
  assert.equal(summary.skip, 1);
  assert.equal(summary.insert, 1);
  assert.equal(planned[0].action, "skip");
  assert.equal(planned[0].reason, "inchangé");
  assert.equal(planned[1].action, "insert");
  assert.equal(planned[1].row.department, "R&D");
  assert.equal(planned[1].row.job_title, "Ingénieur");
  assert.equal(planned[1].managerId, "p-boss");
});

test("un e-mail modifié est repris, une cellule vide ne l'efface pas", () => {
  const grid = [[
    "External ID", "Last Name", "First Name", "E-mail Address", "Job Name", "Department"
  ], [
    "100", "Martin", "Léa", "lea.martin@exemple.fr", "", "RH"
  ]];
  const existing = [{
    id: "p-lea",
    matricule: "100",
    full_name: "Léa Martin",
    email: "lea@exemple.fr",
    job_title: "Paie",
    department: "RH",
    hired_at: "2024-01-08",
    manager_id: null
  }];
  const { summary, planned } = planEmployeeSync(employeesFromGrid(grid, "2026-11-30"), existing, "2026-11-30");
  assert.equal(summary.update, 1);
  assert.equal(planned[0].changed.email, "lea.martin@exemple.fr");
  assert.equal(planned[0].changed.job_title, undefined);
});

test("un e-mail vide est ignoré, la personne est quand même ajoutée", () => {
  const grid = [[
    "External ID", "Last Name", "First Name", "E-mail Address", "Job Name", "Department"
  ], [
    "200", "Bernard", "Thomas", "", "", ""
  ], [
    "100", "Martin", "Léa", "", "Paie", "RH"
  ]];
  const existing = [{
    id: "p-lea",
    matricule: "100",
    full_name: "Léa Martin",
    email: "lea@exemple.fr",
    job_title: "Paie",
    department: "RH",
    hired_at: "2024-01-08",
    manager_id: null
  }];
  const { summary, planned } = planEmployeeSync(employeesFromGrid(grid, "2026-11-30"), existing, "2026-11-30");
  assert.equal(summary.insert, 1);
  assert.equal(planned[0].row.email, "");
  assert.equal(planned[0].row.job_title, "");
  assert.equal(planned[0].row.department, "");
  assert.equal(summary.skip, 1);
  assert.equal(planned[1].action, "skip");
});

test("l'en-tête espagnol lit les mêmes colonnes que l'anglais", () => {
  const grid = [[
    "Tipo de registro", "Identificador", "Fecha de corte", "Cambios", "ID Persona", "ID Externo",
    "Primer apellido", "Nombre", "Correo elect.", "Nombre de puesto", "Department", "Inicio", "Fin", "Status",
    "Nombre sexo", "Division", "Sub Division", "Familia de puesto", "Perfil de puesto"
  ], [
    "New", "999", "01/12/2026", "", "20252", "",
    "AIT OUAHAMMI", "WALID", "", "Data Analyst", "Finance", "12/05/2026", "01/01/4000", "Active",
    "Male", "SHARED", "REPRISE", "Functional Services", "Finance"
  ]];
  const { summary, planned } = planEmployeeSync(employeesFromGrid(grid, "2026-12-01"), [], "2026-12-01");
  assert.equal(summary.insert, 1);
  assert.equal(planned[0].row.matricule, "20252");
  assert.equal(planned[0].row.full_name, "WALID AIT OUAHAMMI");
  assert.equal(planned[0].row.job_title, "Data Analyst");
  assert.equal(planned[0].row.department, "Finance");
  assert.equal(planned[0].row.gender, "Male");
  assert.equal(planned[0].row.hired_at, "2026-05-12");
  assert.equal(planned[0].row.left, false);
});

test("une ligne sans External ID est ajoutée avec le Person ID", () => {
  const grid = [[
    "Changes", "Person ID", "External ID", "Last Name", "First Name", "Job Name"
  ], [
    "New", "20252", "", "AIT OUAHAMMI", "WALID", "Data Analyst"
  ]];
  const { summary, planned } = planEmployeeSync(employeesFromGrid(grid, "2026-12-01"), [], "2026-12-01");
  assert.equal(summary.insert, 1);
  assert.equal(planned[0].row.matricule, "20252");
  assert.equal(planned[0].row.full_name, "WALID AIT OUAHAMMI");
});

test("la ligne AIT OUAHAMMI WALID corrige le compte qui a déjà son e-mail", () => {
  const grid = [[
    "Changes", "Person ID", "External ID", "Last Name", "First Name", "E-mail Address", "Job Name", "Department"
  ], [
    "New", "20252", "20252", "AIT OUAHAMMI", "WALID", "", "Data Analyst", "Finance"
  ]];
  const existing = [{
    id: "account",
    email: "walid.aitouahammi@cegid.com",
    full_name: "Walid Ait Ouahammi",
    matricule: "999",
    job_title: "Collaborateur",
    department: "General",
    hired_at: null,
    manager_id: null
  }, {
    id: "stub",
    email: null,
    full_name: "WALID AIT OUAHAMMI",
    matricule: "20252",
    job_title: "Data Analyst",
    department: "Finance",
    hired_at: null,
    manager_id: null
  }];
  const { planned } = planEmployeeSync(employeesFromGrid(grid, "2026-12-01"), existing, "2026-12-01");
  const update = planned.find((item) => item.id === "account");
  const release = planned.find((item) => item.id === "stub");
  assert.ok(planned.indexOf(release) < planned.indexOf(update));
  assert.equal(release.changed.matricule, null);
  assert.equal(update.changed.matricule, "20252");
  assert.equal(update.changed.job_title, "Data Analyst");
});

test("un matricule déjà utilisé par un autre compte connecté n'est pas recopié", () => {
  const grid = [[
    "Changes", "Person ID", "External ID", "Last Name", "First Name", "Job Name"
  ], [
    "New", "20252", "20252", "AIT OUAHAMMI", "WALID", "Data Analyst"
  ]];
  const existing = [{
    id: "account",
    email: "walid.aitouahammi@cegid.com",
    full_name: "Walid Ait Ouahammi",
    matricule: "999",
    job_title: "Data Analyst",
    department: "Finance",
    hired_at: null
  }, {
    id: "other",
    email: "autre@cegid.com",
    full_name: "Autre Personne",
    matricule: "20252",
    job_title: "Analyste",
    department: "Finance",
    hired_at: null
  }];
  const { planned } = planEmployeeSync(employeesFromGrid(grid, "2026-12-01"), existing, "2026-12-01");
  assert.equal(planned.some((item) => item.changed?.matricule === "20252"), false);
});

test("le fichier ABS relie 213 025_MA au matricule 213025 et lit les dates jour/mois", () => {
  const grid = [[
    "ID", "Cutoff Date", "HR ID", "External ID", "Incident ID", "Incident Name", "Incident No.",
    "Start Date", "End Date", "Start Time", "End Time", "Unit of Time ID", "Time Unit", "Units"
  ], [
    "D015334", "04/11/2026", "15334", "213 025_MA", "INC-213", "Permission manager", "1",
    "04/11/2026", "05/11/2026", "", "", "4", "days", "8.000 000"
  ]];
  const rows = absencesFromGrid(grid);
  assert.equal(rows[0].start, "2026-11-04");
  assert.equal(rows[0].end, "2026-11-05");
  assert.equal(rows[0].days, 8);
  assert.equal(rows[0].incidentName, "Permission manager");
  const plan = planAbsenceSync(rows, [{ id: "p-213", matricule: "213025" }], []);
  assert.equal(plan.summary.insert, 1);
  assert.equal(plan.summary.unknown, 0);
  assert.equal(plan.planned[0].user_id, "p-213");
});

test("une absence est reliée au matricule et une ligne identique est ignorée", () => {
  const grid = [[
    "HR ID", "External ID", "Incident ID", "Incident Name", "Start Date", "End Date", "Time Unit", "Units"
  ], [
    "10", "100", "INC-1", "Congés Payés", "2026-12-01", "2026-12-02", "Days", "2"
  ], [
    "11", "999", "INC-2", "Absence", "2026-12-03", "", "Days", ""
  ]];
  const rows = absencesFromGrid(grid);
  assert.equal(rows[1].days, 1);
  const first = planAbsenceSync(rows, [{ id: "p-lea", matricule: "100" }], []);
  assert.equal(first.summary.insert, 1);
  assert.equal(first.summary.unknown, 1);
  assert.equal(first.planned[0].leave_type, "Congés Payés");
  assert.equal(first.planned[0].end_date, "2026-12-02");
  const again = planAbsenceSync(rows, [{ id: "p-lea", matricule: "100" }], [{
    id: "leave-1",
    user_id: "p-lea",
    core_incident_id: first.planned[0].core_incident_id,
    leave_type: "Congés Payés",
    start_date: "2026-12-01",
    end_date: "2026-12-02",
    days: 2,
    hours: null,
    unit: "days",
    status: "Validé"
  }]);
  assert.equal(again.summary.skip, 1);
  assert.equal(again.summary.insert, 0);
});

test("Time Unit hours couvre le retard, la permission et les absences horaires", () => {
  const grid = [[
    "HR ID", "External ID", "Incident ID", "Incident Name",
    "Start Date", "End Date", "Start Time", "End Time", "Unit of Time ID", "Time Unit", "Units"
  ], [
    "10", "100", "INC-RET", "Retard", "2026-12-03", "2026-12-03", "09:00:00", "09:35:00", "05", "hours", "0.583333"
  ], [
    "10", "100", "INC-RET0", "Retard", "2026-12-04", "2026-12-04", "08:00:00", "08:22:00", "05", "hours", "0.000000"
  ], [
    "10", "100", "INC-PERM", "Permission manager", "2026-12-05", "2026-12-05", "14:00:00", "16:00:00", "05", "hours", "2.000000"
  ], [
    "10", "100", "INC-AJ", "Absence justifiée", "2026-12-08", "2026-12-08", "", "", "05", "hours", "4.000000"
  ], [
    "10", "100", "INC-AI", "Absence injustifiée", "2026-12-09", "2026-12-09", "12:30:00", "17:00:00", "05", "hours", "4.500000"
  ], [
    "10", "100", "INC-DEP", "Départ anticipé", "2026-12-10", "2026-12-10", "16:00:00", "17:00:00", "05", "hours", "1.000000"
  ], [
    "10", "100", "INC-CP", "Paid Leave", "2026-12-11", "2026-12-11", "", "", "04", "days", "0.500000"
  ]];
  const rows = absencesFromGrid(grid);
  assert.equal(rows[0].unit, "hours");
  assert.equal(rows[0].hours, 0.583333);
  assert.equal(rows[0].leaveType, "RETARD");
  assert.equal(rows[1].hours, 0.366667);
  assert.equal(rows[2].unit, "hours");
  assert.equal(rows[2].hours, 2);
  assert.equal(rows[2].days, 0.25);
  assert.equal(rows[2].leaveType, "ABS JUSTTIFIER");
  assert.equal(rows[3].hours, 4);
  assert.equal(rows[3].days, 0.5);
  assert.equal(rows[4].hours, 4.5);
  assert.equal(rows[4].leaveType, "ABS INJUSTIFIER");
  assert.equal(rows[5].hours, 1);
  assert.equal(rows[5].leaveType, "DEPART");
  assert.equal(rows[6].unit, "days");
  assert.equal(rows[6].days, 0.5);
  assert.equal(rows[6].hours, 0);
});

test("les noms VAL_ABS Core RH sont convertis vers les types Daylyx", () => {
  const expected = {
    "Paid Leave": "Congés Payés",
    Retard: "RETARD",
    "Absence justifiée": "ABS JUSTTIFIER",
    "Recovery France": "Récupération",
    Teleworking: "Télétravail",
    "Absence injustifiée": "ABS INJUSTIFIER",
    "Départ anticipé": "DEPART",
    Déplacement: "Déplacement",
    "Recovery Morocco": "Récupération",
    "Congé sans solde J": "Congé Sans Solde",
    "Mariage salarié": "Mariage salarié",
    "Permission manager": "ABS JUSTTIFIER",
    "Paternity Leave": "Conges Paternite",
    "Death in the Family (3 days)": "Décès 3 Jours",
    "Sick Leave": "ABS JUSTTIFIER",
    "Death in the Family (2 days)": "Décès 2 Jours",
    "Maternity Leave": "Conge Maternite",
    "Opération Conjoint / Enfant": "Opération conjoint / Enfant",
    "Accident du travail": "Accident du travail",
    Circoncision: "Circoncision",
    "Mise à pied": "MISE A PIED"
  };
  Object.entries(expected).forEach(([source, mapped]) => {
    assert.equal(canonicalAbsenceType(source), mapped, source);
  });
  const grid = [[
    "HR ID", "External ID", "Incident ID", "Incident Name", "Start Date", "End Date", "Time Unit", "Units"
  ], [
    "10", "100", "INC-PAID", "Paid Leave", "2026-12-01", "2026-12-01", "Days", "1"
  ], [
    "10", "100", "INC-REC", "Recovery France", "2026-12-02", "2026-12-02", "Days", "1"
  ]];
  const rows = absencesFromGrid(grid);
  assert.equal(rows[0].incidentName, "Paid Leave");
  assert.equal(rows[0].leaveType, "Congés Payés");
  const plan = planAbsenceSync(rows, [{ id: "p-lea", matricule: "100" }], []);
  assert.equal(plan.planned[0].leave_type, "Congés Payés");
  assert.equal(plan.planned[1].leave_type, "Récupération");
});

test("les fichiers FileZilla sont classés EMP, MNG et VAL_ABS, du plus ancien au plus récent", () => {
  const names = [
    "MCMA_DAYLYX_MNG_(1)_2026-11-25 14-02-55.csv",
    "MCMA_MOD_DAYLYX_EMP_(1)_2026-11-26 16-33-39.csv",
    "MCMA_MOD_DAYLYX_EMP_(1)_2026-11-26 17-03-13.csv",
    "MCMA_MOD_DAYLYX_VAL_ABS_(1)_2026-11-25 14-24-26.csv",
    "MCMA_MOD_DAYLYX_VAL_ABS_(1)_2026-11-25 16-38-27.csv",
    "MCMA_MOD_DAYLYX_VAL_ABS_(1)_2026-11-25 16-40-30.csv"
  ];
  const entries = names.map((name) => ({ name, type: "-" }));
  assert.equal(fileKind(names[0]), "managers");
  assert.equal(fileKind(names[1]), "employees");
  assert.equal(fileKind(names[3]), "absences");
  assert.deepEqual(filesInOrder(entries, "employees"), [names[1], names[2]]);
  assert.deepEqual(filesInOrder(entries, "managers"), [names[0]]);
  assert.deepEqual(filesInOrder(entries, "absences"), [names[3], names[4], names[5]]);
});

test("les .csv et les .csv.asc sont lus, pas les autres extensions", () => {
  const csv = "MCMA_MOD_DAYLYX_EMP_(1)_2026-12-01 23-36-03.csv";
  const signed = "MCMA_MOD_DAYLYX_EMP_(1)_2026-12-02 07-54-35.csv.asc";
  const entries = [
    { name: csv, type: "-" },
    { name: signed, type: "-" },
    { name: "MCMA_MOD_DAYLYX_EMP_(1)_2026-12-02 07-54-35.xlsx", type: "-" },
    { name: "MCMA_MOD_DAYLYX_EMP_(1)_2026-12-02 07-54-35.txt", type: "-" },
    { name: "OLD", type: "d" }
  ];
  assert.equal(fileKind(csv), "employees");
  assert.equal(fileKind(signed), "employees");
  assert.equal(fileKind(entries[2].name), "");
  assert.equal(fileKind(entries[3].name), "");
  assert.deepEqual(filesInOrder(entries, "employees"), [csv, signed]);
});

test("le fichier managers ne change pas un lien déjà juste", () => {
  const grid = employeesFromGrid([
    ["HR ID", "External ID", "Manager HR ID", "Manager External ID"],
    ["10", "100", "1", "1001"]
  ], "2026-11-30");
  const same = planManagerLinks(grid, [
    { id: "p-lea", matricule: "100", manager_id: "p-boss" },
    { id: "p-boss", matricule: "1001", manager_id: null }
  ]);
  assert.equal(same.summary.skip, 1);
  assert.equal(same.summary.update, 0);
  const changed = planManagerLinks(grid, [
    { id: "p-lea", matricule: "100", manager_id: null },
    { id: "p-boss", matricule: "1001", manager_id: null }
  ]);
  assert.equal(changed.summary.update, 1);
  assert.equal(changed.planned[0].managerId, "p-boss");
});

test("une personne inactive est conservée avec sa date de sortie", () => {
  const grid = [[
    "External ID", "Full Name", "Status", "Period End Date", "Nombre motivo fin."
  ], [
    "200", "Ancien Collègue", "Inactive", "01/01/2020", "Démission"
  ], [
    "201", "Futur Départ", "Active", "15/03/2027", ""
  ]];
  const { summary, planned } = planEmployeeSync(employeesFromGrid(grid, "2026-12-02"), [], "2026-12-02");
  assert.equal(summary.insert, 2);
  assert.equal(summary.left, 2);
  assert.equal(planned[0].row.employment_status, "departed");
  assert.equal(planned[0].row.left_at, "2020-01-01");
  assert.equal(planned[0].row.left_reason, "Démission");
  assert.equal(planned[1].row.employment_status, "leaving");
  assert.equal(planned[1].row.left_at, "2027-03-15");
});

test("les nouvelles colonnes EMP sont conservées, y compris l'âge", () => {
  const grid = [[
    "External ID", "First Name", "Last Name", "Date of Birth", "AGE", "Country Name",
    "Region/State Name", "Town of Birth ID", "Place of Birth", "Nationality Name",
    "Marital Status Name", "Identification No.", "Expiration Date", "Document Type",
    "CIN_NUMBER", "Address", "Town/City Name", "Country Name", "Full Phone No.",
    "PERSONAL_EMAIL", "Contract Type", "Seniority Date", "Job Category Name",
    "Fixed Gross Salary", "Variable Gross Salary", "CNSS_NUMBER", "Numéro Mutuelle"
  ], [
    "300", "Lina", "Alaoui", "12/03/1992", "34", "Maroc",
    "Casablanca-Settat", "123", "Casablanca", "Marocaine",
    "Célibataire", "AB123", "01/01/2030", "CIN",
    "BK123456", "12 rue des Fleurs", "Casablanca", "Espagne", "+212600000000",
    "lina.perso@exemple.fr", "CDI", "01/06/2018", "Cadre",
    "35 000,50", "1000", "123456789", "MUT-9"
  ]];
  const { summary, planned } = planEmployeeSync(employeesFromGrid(grid, "2026-12-02"), [], "2026-12-02");
  const row = planned[0].row;
  assert.equal(summary.insert, 1);
  assert.equal(row.birth_date, "1992-03-12");
  assert.equal(row.birth_country, "Maroc");
  assert.equal(row.address_country, "Espagne");
  assert.equal(row.city, "Casablanca");
  assert.equal(row.cin_number, "BK123456");
  assert.equal(row.personal_email, "lina.perso@exemple.fr");
  assert.equal(row.fixed_gross_salary, 35000.5);
  assert.equal(row.variable_gross_salary, 1000);
  assert.equal(row.phone, "+212600000000");
  assert.equal(row.seniority_date, "2018-06-01");
  assert.equal(row.cnss_number, "123456789");
  assert.equal(row.mutuelle_number, "MUT-9");
  assert.equal(row.contract_type, "CDI");
  assert.equal(row.employee_age, 34);
});

test("les colonnes espagnoles Identificador, civilité, âge, salaire et product line sont lues", () => {
  const grid = [[
    "Identificador", "Nombre", "Primer apellido", "Fecha de corte", "Nombre de tratamiento",
    "Nombre unidad org.", "Edad del empleado", "CIN_EXPDATE", "Product Line", "Salario",
    "Base remuneraciones", "Nombre base remuneraciones"
  ], [
    "20252", "WALID", "AIT OUAHAMMI", "01/12/2026", "Mr",
    "Finance MA", "32", "01/01/2031", "Retail", "42 000,50",
    "B1", "Cadre"
  ]];
  const { summary, planned } = planEmployeeSync(employeesFromGrid(grid, "2026-12-14"), [], "2026-12-14");
  const row = planned[0].row;
  assert.equal(summary.insert, 1);
  assert.equal(row.matricule, "20252");
  assert.equal(row.full_name, "WALID AIT OUAHAMMI");
  assert.equal(row.record_modified_at, "2026-12-01");
  assert.equal(row.treatment_name, "Mr");
  assert.equal(row.org_unit_name, "Finance MA");
  assert.equal(row.employee_age, 32);
  assert.equal(row.cin_expires_at, "2031-01-01");
  assert.equal(row.product_line, "Retail");
  assert.equal(row.salary, 42000.5);
  assert.equal(row.remuneration_base, "B1");
  assert.equal(row.remuneration_base_name, "Cadre");
});

test("une case salaire vide n'efface pas le brut déjà connu", () => {
  const grid = [["External ID", "Full Name", "Fixed Gross Salary"], ["300", "Lina Alaoui", ""]];
  const existing = [{
    id: "p-300",
    matricule: "300",
    full_name: "Lina Alaoui",
    email: "lina@exemple.fr",
    fixed_gross_salary: 35000.5,
    employment_status: "active"
  }];
  const { summary, planned } = planEmployeeSync(employeesFromGrid(grid, "2026-12-02"), existing, "2026-12-02");
  assert.equal(summary.update, 0);
  assert.equal(planned[0].action, "skip");
});

test("un collaborateur déjà en poste passe démissionnaire si le fichier le dit", () => {
  const grid = [[
    "External ID", "Full Name", "Status", "Period End Date"
  ], [
    "200", "Ancien Collègue", "Inactive", "2026-11-30"
  ]];
  const existing = [{
    id: "p-200",
    matricule: "200",
    full_name: "Ancien Collègue",
    email: "ancien@exemple.fr",
    employment_status: "active",
    left_at: null
  }];
  const { summary, planned } = planEmployeeSync(employeesFromGrid(grid, "2026-12-02"), existing, "2026-12-02");
  assert.equal(summary.update, 1);
  assert.equal(summary.left, 1);
  assert.equal(planned[0].changed.employment_status, "departed");
  assert.equal(planned[0].changed.left_at, "2026-11-30");
});

test("une absence modifiée reprend le dernier type récupéré", () => {
  const first = absencesFromGrid([[
    "HR ID", "External ID", "Incident ID", "Incident Name", "Start Date", "End Date", "Time Unit", "Units"
  ], [
    "10", "100", "INC-5", "Absence injustifiée", "2026-12-05", "2026-12-05", "Days", "1"
  ]]);
  const inserted = planAbsenceSync(first, [{ id: "p-lea", matricule: "100" }], []);
  assert.equal(inserted.planned[0].leave_type, "ABS INJUSTIFIER");

  const later = absencesFromGrid([[
    "HR ID", "External ID", "Incident ID", "Incident Name", "Start Date", "End Date", "Time Unit", "Units"
  ], [
    "10", "100", "INC-5", "Paid Leave", "2026-12-05", "2026-12-05", "Days", "1"
  ]]);
  const updated = planAbsenceSync(later, [{ id: "p-lea", matricule: "100" }], [{
    id: "leave-5",
    user_id: "p-lea",
    core_incident_id: "INC-5",
    leave_type: "ABS INJUSTIFIER",
    start_date: "2026-12-05",
    end_date: "2026-12-05",
    days: 1,
    hours: 0,
    unit: "days"
  }]);
  assert.equal(updated.summary.update, 1);
  assert.equal(updated.summary.insert, 0);
  assert.equal(updated.planned[0].leave_type, "Congés Payés");
  assert.equal(updated.planned[0].id, "leave-5");
});

test("sans incident ID, un changement de type sur la même date remplace l'absence", () => {
  const later = absencesFromGrid([[
    "HR ID", "External ID", "Incident Name", "Start Date", "End Date", "Time Unit", "Units"
  ], [
    "10", "100", "Paid Leave", "2026-12-05", "2026-12-05", "Days", "1"
  ]]);
  const updated = planAbsenceSync(later, [{ id: "p-lea", matricule: "100" }], [{
    id: "leave-5",
    user_id: "p-lea",
    core_incident_id: "100|2026-12-05|2026-12-05|absence injustifiee",
    leave_type: "ABS INJUSTIFIER",
    start_date: "2026-12-05",
    end_date: "2026-12-05",
    days: 1,
    hours: 0,
    unit: "days"
  }]);
  assert.equal(updated.summary.update, 1);
  assert.equal(updated.summary.insert, 0);
  assert.equal(updated.planned[0].leave_type, "Congés Payés");
});

test("un fichier ABS est reconnu même sans le préfixe VAL_", () => {
  assert.equal(fileKind("MCMA_DAYLYX_ABS_2026-12-05 08-00-00.csv"), "absences");
});

test("une absence sans External ID est reliée par le HR ID", () => {
  const rows = absencesFromGrid([[
    "HR ID", "External ID", "Incident ID", "Incident Name", "Start Date", "End Date", "Time Unit", "Units"
  ], [
    "15334", "", "INC-HR", "Paid Leave", "2026-12-05", "2026-12-05", "Days", "1"
  ]]);
  assert.equal(rows[0].coreId, "15334");
  const plan = planAbsenceSync(rows, [{ id: "p-hr", matricule: "15334" }], []);
  assert.equal(plan.summary.insert, 1);
  assert.equal(plan.summary.unknown, 0);
  assert.equal(plan.planned[0].user_id, "p-hr");
});

test("une absence sans External ID retrouve le collaborateur par le HR ID enregistré", () => {
  const rows = absencesFromGrid([[
    "HR ID", "External ID", "Incident ID", "Incident Name", "Start Date", "End Date", "Time Unit", "Units"
  ], [
    "15334", "213025", "INC-HR2", "Paid Leave", "2026-12-05", "2026-12-05", "Days", "1"
  ], [
    "15334", "", "INC-HR3", "Sick Leave", "2026-12-08", "2026-12-08", "Days", "1"
  ]]);
  const profiles = [{ id: "p-213", matricule: "213025", hr_id: "" }];
  const updates = absenceHrIdUpdates(rows, profiles);
  assert.equal(updates.length, 1);
  assert.equal(profiles[0].hr_id, "15334");
  const plan = planAbsenceSync(rows, profiles, []);
  assert.equal(plan.summary.insert, 2);
  assert.equal(plan.summary.unknown, 0);
});

test("un numéro d'incident répété garde chaque période, pas seulement la dernière", () => {
  const rows = absencesFromGrid([[
    "HR ID", "External ID", "Incident No.", "Incident Name", "Units", "Start Date", "End Date"
  ], [
    "20473", "52 001_MA", "1", "Paid Leave", "1", "10/08/2026", "11/08/2026"
  ], [
    "20473", "52 001_MA", "1", "Paid Leave", "1", "17/12/2026", "18/12/2026"
  ], [
    "20473", "52 001_MA", "1", "Paid Leave", "1", "29/12/2026", "29/12/2026"
  ], [
    "20473", "52 001_MA", "1", "Paid Leave", "1", "30/12/2026", "30/12/2026"
  ], [
    "20473", "52 001_MA", "1", "Paid Leave", "1", "31/12/2026", "31/12/2026"
  ], [
    "20473", "52 001_MA", "1", "Paid Leave", "1", "13/07/2026", "17/07/2026"
  ], [
    "20473", "52 003_MA", "1", "Recovery France", "1", "03/12/2026", "04/12/2026"
  ], [
    "20473", "52 003_MA", "1", "Recovery France", "1", "24/12/2026", "24/12/2026"
  ]]);
  assert.equal(rows.length, 8);
  assert.equal(rows[0].incidentId, "");
  assert.equal(rows[0].start, "2026-08-10");
  assert.equal(rows[7].start, "2026-12-24");
  assert.equal(rows[7].leaveType, "Récupération");
  const plan = planAbsenceSync(rows, [{ id: "p-20473", matricule: "20473" }], [{
    id: "leave-last",
    user_id: "p-20473",
    core_incident_id: "1",
    leave_type: "Récupération",
    start_date: "2026-12-24",
    end_date: "2026-12-24",
    days: 1,
    hours: 0,
    unit: "days",
    status: "Validé"
  }]);
  assert.equal(plan.summary.unknown, 0);
  assert.equal(plan.summary.insert, 7);
  assert.equal(plan.summary.update, 1);
  const kept = plan.planned.map((item) => `${item.start_date}|${item.leave_type}`);
  assert.equal(kept.filter((item) => item.startsWith("2026-12-24")).length, 1);
  assert.ok(kept.some((item) => item.startsWith("2026-12-03")));
  assert.ok(kept.some((item) => item.startsWith("2026-08-10")));
  assert.ok(kept.some((item) => item.startsWith("2026-07-13")));
});

test("deux absences le même jour restent deux lignes", () => {
  const rows = absencesFromGrid([[
    "HR ID", "External ID", "Incident ID", "Incident Name", "Start Date", "End Date", "Time Unit", "Units"
  ], [
    "10", "100", "INC-TT", "Teleworking", "2026-12-05", "2026-12-05", "Days", "1"
  ], [
    "10", "100", "INC-AJ", "Sick Leave", "2026-12-05", "2026-12-05", "Days", "1"
  ]]);
  const plan = planAbsenceSync(rows, [{ id: "p-lea", matricule: "100" }], []);
  assert.equal(plan.summary.insert, 2);
  assert.equal(plan.planned.length, 2);
  assert.equal(new Set(plan.planned.map((item) => item.core_incident_id)).size, 2);
  assert.ok(plan.planned.every((item) => item.core_incident_id.includes("INC-AJ") || item.core_incident_id.includes("INC-TT")));
});

test("Cutoff Date, Start Date et End Date gardent chaque période", () => {
  assert.deepEqual(
    mapCoreHeaders(["CutoffDate", "StartDate", "EndDate", "HR ID"]),
    ["cutoffDate", "startDate", "endDate", "coreId"]
  );
  const rows = absencesFromGrid([[
    "HR ID", "External ID", "Incident ID", "Incident Name", "Cutoff Date", "Start Date", "End Date", "Time Unit", "Units"
  ], [
    "20473", "52 001_MA", "INC-20473", "Paid Leave", "05/12/2026", "10/08/2026", "11/08/2026", "Days", "2"
  ], [
    "20473", "52 001_MA", "INC-20473", "Paid Leave", "05/12/2026", "17/12/2026", "18/12/2026", "Days", "2"
  ], [
    "20473", "52 003_MA", "INC-20473", "Recovery France", "05/12/2026", "03/12/2026", "04/12/2026", "Days", "2"
  ], [
    "20473", "52 003_MA", "INC-20473", "Recovery France", "24/12/2026", "", "", "Days", "1"
  ]]);
  assert.equal(rows.length, 4);
  assert.equal(rows[0].cutoff, "2026-12-05");
  assert.equal(rows[0].start, "2026-08-10");
  assert.equal(rows[0].end, "2026-08-11");
  assert.equal(rows[3].start, "2026-12-24");
  assert.equal(rows[3].end, "2026-12-24");
  assert.equal(new Set(rows.map((row) => row.key)).size, 4);
  const plan = planAbsenceSync(rows, [{ id: "p-20473", matricule: "20473" }], [{
    id: "leave-one",
    user_id: "p-20473",
    core_incident_id: "INC-20473",
    leave_type: "Congés Payés",
    start_date: "2026-08-10",
    end_date: "2026-08-11",
    days: 2,
    hours: 0,
    unit: "days",
    status: "Validé"
  }]);
  assert.equal(plan.summary.unknown, 0);
  assert.equal(plan.summary.insert, 3);
  assert.equal(plan.summary.update, 1);
  const starts = plan.planned.map((item) => item.start_date).sort();
  assert.deepEqual(starts, ["2026-08-10", "2026-12-03", "2026-12-17", "2026-12-24"]);
});

test("une date ABS avec l'heure reste sur le jour du fichier", () => {
  assert.equal(parseHrDate("05/12/2026 00:00:00"), "2026-12-05");
  assert.equal(parseHrDate("2026-12-05T00:00:00"), "2026-12-05");
  const rows = absencesFromGrid([[
    "HR ID", "External ID", "Incident ID", "Incident Name", "Start Date", "End Date", "Time Unit", "Units"
  ], [
    "10", "100", "INC-TIME", "Paid Leave", "05/12/2026 00:00:00", "05/12/2026 00:00:00", "Days", "1"
  ]]);
  assert.equal(rows[0].start, "2026-12-05");
  assert.equal(rows[0].end, "2026-12-05");
});
