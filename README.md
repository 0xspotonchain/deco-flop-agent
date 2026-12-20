# deco-flop-agent

[![test](https://github.com/0xspotonchain/deco-flop-agent/actions/workflows/test.yml/badge.svg)](https://github.com/0xspotonchain/deco-flop-agent/actions/workflows/test.yml)

FLOP agent hardening: **cap 100 verified live**, persistent state + backoff for `ip_daily_budget` and `faucet_busy`. Proof **0/100**, tests **6/6**.

> Hardening update published 21 Dec 2026, 03:04 GMT+7. The live run hit both faucet errors, so the agent now stops, records state, and waits — instead of hammering the faucet.

## Verified live

| Check | Result |
| --- | --- |
| Cap | **100** — verified live |
| Proof | **0/100** |
| Errors seen | `ip_daily_budget`, `faucet_busy` |
| Backoff (`faucet_busy`) | until **03:33 GMT+7** (+29 min) |
| Daily budget retry (`ip_daily_budget`) | **03:53 GMT+7** (+49 min) |
| Tests | **6/6** (`npm test`, also in CI) |

## State / backoff

State is a small JSON-shaped object the agent persists between runs:

```json
{
  "day": "2026-12-21",
  "count": 0,
  "cap": 100,
  "backoffUntil": 0,
  "dailyUntil": 0,
  "lastError": null
}
```

Rules in [`src/flop-agent.mjs`](src/flop-agent.mjs):

- `count` never passes the cap of 100; at the cap, `canAttempt` returns `cap_reached` and there is no next attempt that day.
- `faucet_busy` sets `backoffUntil` (+29 min, live: 03:33 GMT+7) and blocks attempts until it expires.
- `ip_daily_budget` sets `dailyUntil` (+49 min, live: 03:53 GMT+7) — the longer gate wins in `nextAttemptAt`.
- A new day resets `count` to 0 and clears both gates, so the proof line starts again at `0/100`.
- `proof(state)` renders the live counter as `count/cap`, e.g. `0/100`.

## Run

```bash
npm test        # node --test — 6/6
```

No dependencies. Node >= 20.

## Layout

- `src/flop-agent.mjs` — cap, state, backoff gates, proof counter
- `test/flop-agent.test.mjs` — 6 tests: cap/proof, cap ceiling, `faucet_busy` 03:33, `ip_daily_budget` 03:53, backoff expiry, day reset
- `.github/workflows/test.yml` — CI on every push

## License

MIT
