import assert from "node:assert/strict";
import test from "node:test";
import {
  jwtMaxAgeMs,
  jwtTtl,
  sessionAuthTimeSec,
  sessionDeadlineMs,
  sessionRemainingMs,
  sessionSeenSec
} from "../src/session-ttl.js";

test("fenêtre d'inactivité par défaut : 1 h", () => {
  const previous = process.env.JWT_EXPIRES_IN;
  delete process.env.JWT_EXPIRES_IN;
  try {
    assert.equal(jwtTtl(), "1h");
    assert.equal(jwtMaxAgeMs(), 60 * 60 * 1000);
  } finally {
    if (previous == null) delete process.env.JWT_EXPIRES_IN;
    else process.env.JWT_EXPIRES_IN = previous;
  }
});

test("la déconnexion part du dernier signe de vie", () => {
  const previous = process.env.JWT_EXPIRES_IN;
  process.env.JWT_EXPIRES_IN = "1h";
  try {
    const authTime = 1_700_000_000;
    const seen = authTime + 3 * 60 * 60;
    const payload = { auth_time: authTime, seen };
    assert.equal(sessionAuthTimeSec(payload), authTime);
    assert.equal(sessionSeenSec(payload), seen);
    assert.equal(sessionDeadlineMs(payload), seen * 1000 + 60 * 60 * 1000);
    const during = seen * 1000 + 30 * 60 * 1000;
    assert.equal(sessionRemainingMs(payload, during), 30 * 60 * 1000);
    const idle = seen * 1000 + 60 * 60 * 1000 + 1;
    assert.equal(sessionRemainingMs(payload, idle) < 0, true);
  } finally {
    if (previous == null) delete process.env.JWT_EXPIRES_IN;
    else process.env.JWT_EXPIRES_IN = previous;
  }
});

test("une session ancienne sans signe de vie part de la connexion", () => {
  const previous = process.env.JWT_EXPIRES_IN;
  process.env.JWT_EXPIRES_IN = "1h";
  try {
    const authTime = 1_700_000_000;
    const payload = { auth_time: authTime };
    assert.equal(sessionDeadlineMs(payload), authTime * 1000 + 60 * 60 * 1000);
  } finally {
    if (previous == null) delete process.env.JWT_EXPIRES_IN;
    else process.env.JWT_EXPIRES_IN = previous;
  }
});
