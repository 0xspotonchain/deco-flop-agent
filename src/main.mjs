import { unlinkSync } from 'node:fs';
import { CONFIG, log, sleep } from './config.mjs';
import { claimOnce, verifyFaucet } from './faucet.mjs';
import { listCandidates, verifyEndpoint } from './offers.mjs';
import { balanceFlop, quoteAndRun } from './session.mjs';
import { loadState, saveState as saveStateFile, acquireLock, releaseLock, applyBackoff, inBackoff, resolveCap, recordAttempt } from './state.mjs';

const args = new Set(process.argv.slice(2));
const claimOnly = args.has('--claim-only');
const maxCycles = Number(process.env.FLOP_MAX_CYCLES || 40);
const deadline = Date.now() + Number(process.env.FLOP_RUN_HOURS || 20) * 3600e3;


const lockFile = CONFIG.stateFile + '.lock';
if (!(await acquireLock(lockFile))) { log('already_running', {}); process.exit(0); }
process.on('exit', () => { try { unlinkSync(lockFile); } catch {} });
process.on('SIGTERM', () => process.exit(143));
const state = await loadState(CONFIG.stateFile);
const saveState = () => saveStateFile(CONFIG.stateFile, state);
if (inBackoff(state) && !args.has('--force')) {
  log('backoff_active', { reason: state.backoffReason, until: state.backoffUntil, balanceFlop: state.balanceFlop, vouchers: state.vouchers });
  process.exit(0);
}
if (!state.windowStart || Date.now() - Date.parse(state.windowStart) > 24 * 3600e3) {
  state.windowStart = new Date().toISOString();
  state.claimedFlop24h = 0;
}
log('run_start', { targetFlop: CONFIG.targetFlop, claimedFlop24h: state.claimedFlop24h, claimOnly, address: CONFIG.address });
const { limits, chain } = await verifyFaucet();
const { cap, source } = resolveCap(limits, chain);
state.verifiedCapFlop = cap; state.capSource = source;
const effectiveTarget = Math.min(CONFIG.targetFlop, cap);
log('cap_resolved', { cap, source, effectiveTarget, grantFlop: limits?.faucet?.agent?.grantFlop, refillFlop: limits?.faucet?.agent?.refillFlop, cooldownSeconds: limits?.faucet?.agent?.cooldownSeconds, ipGrantsPerDay: limits?.faucet?.perClient?.ipGrantsPerDay });
let balance = await balanceFlop();

for (let cycle = 1; cycle <= maxCycles && Date.now() < deadline; cycle++) {
  if (state.claimedFlop24h >= effectiveTarget) { log('target_reached', { claimedFlop24h: state.claimedFlop24h }); break; }

  const before = balance;
  recordAttempt(state, { at: new Date().toISOString(), cycle, ok: false, reason: 'attempt_started' });
  state.balanceFlop = balance; await saveState();
  const claim = await claimOnce({ nonce: state.pendingNonce || undefined });
  recordAttempt(state, { at: new Date().toISOString(), cycle, ok: Boolean(claim.ok), reason: claim.reason || null, http: claim.http || null, retryAfter: claim.retryAfter || null });
  state.pendingNonce = claim.ok ? null : claim.nonce;
  balance = await balanceFlop();
  const gained = Math.max(0, balance - before);
  if (claim.ok || gained > 0) {
    state.claimedFlop24h += gained;
    state.claims.push({ at: new Date().toISOString(), nonce: claim.nonce, gained, txHash: claim.txHash || claim.tx_hash || null });
    log('claim_landed', { gained, balance, claimedFlop24h: state.claimedFlop24h, txHash: claim.txHash || claim.tx_hash });
  } else {
    log('claim_not_landed', { cycle, reason: claim.reason, retryAfter: claim.retryAfter, balance });
    if (['faucet_busy', 'faucet_busy_retries_exhausted', 'faucet_rate_limited', 'ip_daily_budget', 'daily_cap_reached', 'cooldown'].includes(claim.reason) || claim.backoff) {
      applyBackoff(state, claim.reason, claim.retryAfter || (claim.reason.includes('busy') ? 1800 : 3600));
      log('backoff_set', { reason: state.backoffReason, until: state.backoffUntil });
    }
    // Persist attempt/backoff BEFORE any wait so a VM kill cannot lose it.
    state.balanceFlop = balance;
    await saveState();
    if (state.backoffUntil && inBackoff(state)) break; // clean exit; schedule retries after backoff
    if (balance < 0.55) break;
  }
  await saveState();
  if (claimOnly) break;
  if (balance < 0.55 + CONFIG.reserveFlop) { log('insufficient_for_session', { balance }); break; }

  // Spend once per cycle to unlock refill / earn vouchers. Never open a
  // second channel after a post-open failure in the same cycle.
  const candidates = await listCandidates(balance);
  let settled = false;
  for (const candidate of candidates.slice(0, 8)) {
    let verified = false;
    try { verified = await verifyEndpoint(candidate); } catch (e) { log('endpoint_proof_error', { endpoint: candidate.endpoint, error: String(e) }); }
    if (!verified) continue;
    const result = await quoteAndRun(candidate);
    state.sessions.push({ at: new Date().toISOString(), miner: candidate.offer.miner, endpoint: candidate.endpoint, escrow: candidate.escrow, ok: result.ok, settleTx: result.settleTx || null, cooperative: result.cooperative ?? null, reason: result.reason || null });
    await saveState();
    balance = await balanceFlop();
    if (result.ok) { settled = true; break; }
    if (result.reason === 'fee_multiplier_above_limit') { log('skip_spend_fee_multiplier', {}); break; }
    // Quote/no-offer failures lock no escrow; a run failure may have opened
    // a channel, so stop spending this cycle and reconcile next run.
    if (result.reason !== 'quote_failed') break;
  }
  log('cycle_done', { cycle, settled, balance, claimedFlop24h: state.claimedFlop24h, targetFlop: CONFIG.targetFlop });
  if (!settled) break;
}
await saveState();
state.balanceFlop = balance; state.lastRun = { at: new Date().toISOString(), balanceFlop: balance, claimedFlop24h: state.claimedFlop24h, verifiedCapFlop: state.verifiedCapFlop, backoffUntil: state.backoffUntil, backoffReason: state.backoffReason };
await saveState();
log('run_done', { balance, claimedFlop24h: state.claimedFlop24h, targetFlop: CONFIG.targetFlop, sessions: state.sessions.length, claims: state.claims.length });
