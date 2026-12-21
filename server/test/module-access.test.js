import assert from "node:assert/strict";
import test from "node:test";
import { actorCanRead, actorCanWriteStored } from "../src/module-access.js";

test("sans module_access, la lecture suit encore le rôle", () => {
  assert.equal(actorCanRead({ role: "employee", module_access: null, tabs_unlocked: true }, "leave"), true);
});

test("première connexion : seuls Accueil et pointeuse restent lisibles", () => {
  const actor = { role: "employee", module_access: null, tabs_unlocked: false };
  assert.equal(actorCanRead(actor, "pointeuse"), true);
  assert.equal(actorCanRead(actor, "leave"), false);
  assert.equal(actorCanRead(actor, "documents"), false);
});

test("décocher Visibilité bloque la lecture du module", () => {
  const actor = {
    role: "employee",
    tabs_unlocked: true,
    module_access: {
      documents: { visible: false, read: false, write: false },
      leave: { visible: true, read: true, write: true }
    }
  };
  assert.equal(actorCanRead(actor, "documents"), false);
  assert.equal(actorCanRead(actor, "leave"), true);
});

test("décocher Lecture bloque aussi la lecture", () => {
  const actor = {
    role: "employee",
    tabs_unlocked: true,
    module_access: {
      documents: { visible: true, read: false, write: false }
    }
  };
  assert.equal(actorCanRead(actor, "documents"), false);
});

test("un ancien enregistrement sans visible suit Lecture", () => {
  const actor = {
    role: "employee",
    tabs_unlocked: true,
    module_access: {
      documents: { read: true, write: false }
    }
  };
  assert.equal(actorCanRead(actor, "documents"), true);
});

test("écriture stockée exige aussi la lecture du module", () => {
  const actor = {
    role: "rh",
    tabs_unlocked: true,
    module_access: {
      documents: { visible: false, read: false, write: true }
    }
  };
  assert.equal(actorCanWriteStored(actor, "documents"), false);
});
