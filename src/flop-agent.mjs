// FLOP agent hardening — persistent state, cap and backoff.
// Verified live 21 Dec 2026 (GMT+7): cap 100, proof 0/100.
// Errors seen live: ip_daily_budget and faucet_busy.
// Backoff until 03:33 GMT+7; daily-budget retry at 03:53 GMT+7.

export const CAP = 100;

export const ERRORS = {
  IP_DAILY_BUDGET: "ip_daily_budget",
  FAUCET_BUSY: "faucet_busy",
};

// 03:04 -> 03:33 is 29 min (faucet_busy); 03:04 -> 03:53 is 49 min (daily).
export const BACKOFF_MS = {
  [ERRORS.FAUCET_BUSY]: 29 * 60_000,
  [ERRORS.IP_DAILY_BUDGET]: 49 * 60_000,
};

export function freshState(day) {
  return {
    day,
    count: 0,
    cap: CAP,
    backoffUntil: 0,
    dailyUntil: 0,
    lastError: null,
  };
}

// A new day resets the count and clears every backoff gate.
export function normalize(state, day) {
  if (!state || state.day !== day) return freshState(day);
  return { ...freshState(day), ...state, cap: CAP };
}

export function proof(state) {
  return `${state.count}/${state.cap}`;
}

export function canAttempt(state, nowMs) {
  if (state.count >= state.cap) return { ok: false, reason: "cap_reached" };
  if (nowMs < state.dailyUntil) return { ok: false, reason: ERRORS.IP_DAILY_BUDGET, retryAt: state.dailyUntil };
  if (nowMs < state.backoffUntil) return { ok: false, reason: ERRORS.FAUCET_BUSY, retryAt: state.backoffUntil };
  return { ok: true, reason: null };
}

export function nextAttemptAt(state, nowMs) {
  if (state.count >= state.cap) return null;
  return Math.max(nowMs, state.backoffUntil, state.dailyUntil);
}

export function recordSuccess(state) {
  return {
    ...state,
    count: Math.min(state.cap, state.count + 1),
    lastError: null,
  };
}

export function recordError(state, code, nowMs) {
  const wait = BACKOFF_MS[code];
  if (wait === undefined) return { ...state, lastError: code };
  if (code === ERRORS.IP_DAILY_BUDGET) {
    return { ...state, lastError: code, dailyUntil: nowMs + wait };
  }
  return { ...state, lastError: code, backoffUntil: nowMs + wait };
}
