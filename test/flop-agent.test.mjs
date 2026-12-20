import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CAP,
  ERRORS,
  freshState,
  normalize,
  proof,
  canAttempt,
  nextAttemptAt,
  recordSuccess,
  recordError,
} from "../src/flop-agent.mjs";

const DAY = "2026-12-21";
const T0 = Date.parse("2026-12-21T03:04:00+07:00"); // 03:04 GMT+7

test("cap is 100 and proof starts at 0/100", () => {
  assert.equal(CAP, 100);
  assert.equal(proof(freshState(DAY)), "0/100");
});

test("success increments and never passes the cap", () => {
  let s = freshState(DAY);
  s = recordSuccess(s);
  assert.equal(proof(s), "1/100");
  s = { ...s, count: 100 };
  assert.equal(recordSuccess(s).count, 100);
  assert.deepEqual(canAttempt(s, T0), { ok: false, reason: "cap_reached" });
  assert.equal(nextAttemptAt(s, T0), null);
});

test("faucet_busy backs off to 03:33 GMT+7", () => {
  const s = recordError(freshState(DAY), ERRORS.FAUCET_BUSY, T0);
  assert.equal(new Date(s.backoffUntil).toISOString(), "2026-12-20T20:33:00.000Z");
  assert.equal(canAttempt(s, T0).ok, false);
  assert.equal(canAttempt(s, T0).reason, "faucet_busy");
});

test("ip_daily_budget holds until 03:53 GMT+7", () => {
  const s = recordError(freshState(DAY), ERRORS.IP_DAILY_BUDGET, T0);
  assert.equal(new Date(s.dailyUntil).toISOString(), "2026-12-20T20:53:00.000Z");
  assert.equal(canAttempt(s, T0 + 30 * 60_000).reason, "ip_daily_budget");
  assert.equal(nextAttemptAt(s, T0), s.dailyUntil);
});

test("attempts resume once the backoff expires", () => {
  const s = recordError(freshState(DAY), ERRORS.FAUCET_BUSY, T0);
  assert.equal(canAttempt(s, s.backoffUntil).ok, true);
});

test("a new day resets count and every backoff gate", () => {
  let s = recordError(freshState(DAY), ERRORS.IP_DAILY_BUDGET, T0);
  s = { ...s, count: 42 };
  const next = normalize(s, "2026-12-22");
  assert.equal(proof(next), "0/100");
  assert.equal(next.backoffUntil, 0);
  assert.equal(next.dailyUntil, 0);
  assert.equal(canAttempt(next, T0).ok, true);
});
