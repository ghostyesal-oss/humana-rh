import assert from "node:assert/strict";
import test from "node:test";
import { rateLimit } from "../src/rate-limit.js";

function mockReq(ip = "10.0.0.1") {
  return { ip };
}

function mockRes() {
  const headers = {};
  return {
    headers,
    statusCode: 200,
    setHeader(key, value) { headers[key] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
}

test("rate-limit mémoire : autorise puis 429 sans base", () => {
  const mw = rateLimit({ windowMs: 60_000, max: 2, name: "test-rl" });
  let nextCount = 0;
  const next = () => { nextCount += 1; };

  mw(mockReq(), mockRes(), next);
  mw(mockReq(), mockRes(), next);
  const blocked = mockRes();
  mw(mockReq(), blocked, next);

  assert.equal(nextCount, 2);
  assert.equal(blocked.statusCode, 429);
});

test("rate-limit : deux comptes sur la même adresse ne partagent pas le quota", () => {
  const mw = rateLimit({ windowMs: 60_000, max: 1, name: "test-rl-user" });
  let nextCount = 0;
  const next = () => { nextCount += 1; };
  const first = { ip: "10.0.0.8", user: { sub: "user-a" } };
  const second = { ip: "10.0.0.8", user: { sub: "user-b" } };
  mw(first, mockRes(), next);
  const other = mockRes();
  mw(second, other, next);
  assert.equal(nextCount, 2);
  assert.equal(other.statusCode, 200);
});

test("rate-limit bureau : le plafond IP reste commun même avec des comptes distincts", () => {
  const mw = rateLimit({ windowMs: 60_000, max: 1, name: "test-rl-office", keyBy: "ip" });
  let nextCount = 0;
  const next = () => { nextCount += 1; };
  mw({ ip: "10.0.0.9", user: { sub: "user-a" } }, mockRes(), next);
  const blocked = mockRes();
  mw({ ip: "10.0.0.9", user: { sub: "user-b" } }, blocked, next);
  assert.equal(nextCount, 1);
  assert.equal(blocked.statusCode, 429);
});
