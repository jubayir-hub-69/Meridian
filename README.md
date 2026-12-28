<p align="center">
  <img src="web/public/meridian-logo.png" alt="Meridian logo" width="112" height="112" />
</p>

<h1 align="center">Meridian — The Stellar Money Account</h1>

<p align="center">
  <a href="https://meridian-stellar.onrender.com/"><strong>▶ Live Demo: https://meridian-stellar.onrender.com/</strong></a> ·
  <a href="https://meridian-stellar.onrender.com/tour"><strong>Run Full Golden Path at /tour</strong></a>
</p>

<p align="center">
  <a href="https://github.com/jubayir-hub-69/Meridian/actions/workflows/ci.yml"><img src="https://github.com/jubayir-hub-69/Meridian/actions/workflows/ci.yml/badge.svg" alt="Meridian CI" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/github/license/jubayir-hub-69/Meridian" alt="MIT License" /></a>
</p>

> **Zero-XLM Smart Account on Stellar Protocol 30 ("Bell") for cross-border freelancers & SMBs:**
> Receive Circle USDC via **Protocol 30 CAP-84 `MuxedContract` (`W...` address — encoding a Smart Account ID + 64-bit invoice memo ID)**, Protect with **FIPS-204 ML-DSA-65** post-quantum signing & fail-closed **3-oracle guards**, Grow idle USDC on live **XOXNO Lending**, Pay suppliers in Circle EURC with live per-amount quotes, and delegate **policy-bounded AI agent session keys (x402)** via zero-secret browser AuthEntry signing.

*Network: **Stellar Testnet only** (`Protocol 30 "Bell"`, `soroban-sdk 30.0.0`, unaudited hackathon prototype). Instant default onboarding uses a Gasless Testnet Ed25519 Smart Account in `localStorage` (with JSON backup/restore) + optional hardware-backed WebAuthn Passkey. All settlements execute live on Stellar Testnet; disclosed Testnet helpers (client invoice payer, treasury USDC faucet, reusable EURC supplier, seeded parity AMM pool, UI-triggered agent payment buttons, and baseline proof history) are documented below.*

**Quick Links:** [**▶ Live Demo (`meridian-stellar.onrender.com`)**](https://meridian-stellar.onrender.com/) · [**Live Golden Path (`/tour`)**](https://meridian-stellar.onrender.com/tour) · [**2-Minute Judge Runbook (`JUDGE.md`)**](./JUDGE.md) · [**In-App Docs (`/docs`)**](https://meridian-stellar.onrender.com/docs) · [**Security Policy (`SECURITY.md`)**](./SECURITY.md) · [**CI Workflow**](.github/workflows/ci.yml)

---

## What Meridian Solves (The Golden Path)

Global freelancers, agencies, and small internet businesses billing in **Circle USDC** face five fragmented failures on crypto rails: seed phrases and XLM gas friction, un-reconciled client transfers, idle balances or blind AMM swaps into illiquid/skewed pools, runaway AI agent wallets with full key authority, and long-horizon cryptographic risk to recovery keys.

Meridian unifies all of this behind **one canonical OpenZeppelin v0.8.0 Smart Account (`C...`)** on **Stellar Protocol 30** using four plain-language verbs plus policy-bounded AI agent session keys (x402) and post-quantum recovery:

1. **Receive (`InvoiceRouter` — CAP-84 `MuxedContract` `W...`):** Generate or cancel (`cancel_invoice`) on-chain invoices with a unique **CAP-84 `MuxedContract` (`W...` address)** — a Stellar Protocol 30 address encoding the Smart Account contract ID (`C...`) plus a 64-bit invoice memo ID for deterministic payment routing — paired with a scannable SEP-7 QR code. Note that CAP-84 `W...` and SEP-7 QR support varies across Testnet wallets; live settlement is verified via direct SAC transfers and the disclosed Testnet client payer, detected across the available RPC retention window (`getEvents` `to_muxed_id`, with `olderThanScanWindow` notices), and finalized via owner-attested `record_muxed_settlement` (replay-protected `#5010`; Soroban contracts cannot inspect historical SAC transfers directly) or atomically via `pay_invoice`.
2. **Protect (`OracleGuard` + `MeridianMlDsaVerifier` — CAP-87):** Every yield deployment and FX swap is gated on-chain by a fail-closed **3-oracle median & spread guard** (`USDC` & `XLM`: Reflector CEX + RedStone + Chainlink Proxy; `EURC`: Reflector CEX + Reflector FX + Chainlink Proxy — disclosing that `OracleGuard` has an **admin** role for feed configuration while `MeridianDeFiRouter` is zero-admin, Reflector CEX/FX share a provider, Chainlink is a Testnet proxy, and push feeds operate on 24h heartbeat freshness windows). Account security supports native Protocol 30 **FIPS-204 ML-DSA-65** post-quantum signing (`meridian-mldsa-v1`, verifying a `3,309-byte` raw ML-DSA-65 signature inside a `5,261-byte` `sigData` envelope of `1,952-byte` public key + `3,309-byte` signature against a `32-byte` `sha256(pk)` commitment; registers a second CAP-87 signing rule alongside Rule #0 with safe rotation confirmation, non-Rule-#0 `remove_context_rule` removal, and JSON backup/restore).
3. **Grow (`MeridianDeFiRouter` → XOXNO Lending):** Set an on-chain **reserve target** (`set_buffer` — the minimum USDC kept liquid when supplying), lend excess or a custom USDC amount (`set_buffer` + `supply_excess`; note that withdrawals do not reset the reserve target), renew active position TTL (`renew_position`), and perform 1-click partial or full clean withdrawal directly back to the Smart Account via immutable, zero-admin routing (`CDZUMBFK...`).
4. **Pay (`MeridianDeFiRouter` → Soroswap + `OracleGuard`):** Swap Circle USDC → Circle EURC and deliver EURC directly to a supplier in one atomic transaction with **live dynamic per-amount quotes**, price impact %, and live pool capacity limits (`GET /api/oracles?amountUsdc=...&slippageBps=...`). A **3-layer fail-closed oracle floor** refuses distorted public AMM pools (`#7021 SwapPriceGuardRefused` via `CDZUMBFK...`, verified via live enforcing RPC simulation) and settles cleanly via the **Parity Swap Router (`CBYJB3D5...`)** on a canonical Soroswap v1 pool seeded at live 3-oracle parity.
5. **Delegate (`MeridianAgentPolicy` → Policy-Bounded AI Agent Session Keys via `@x402/stellar`):** Attach an expiring, scoped Ed25519 agent session key bound to `MeridianAgentPolicy` (`max_per_tx`, rolling `daily_limit`, merchant allowlist, inline `update_policy` limit editing, owner instant `revoke()`, and `remove_context_rule` cleanup). Emits **ZERO** contract events inside `enforce()` so public `@x402/stellar` facilitators settle real HTTP `402` machine payments directly from a 0-XLM Smart Account — using **zero-secret browser AuthEntry signing** (`POST /api/x402/agent/prepare` + local browser Ed25519 signing → `POST /api/x402/agent/pay`; legacy HTTP raw secret mode has been removed and returns HTTP `400 secret_not_allowed`). There is **no autonomous background LLM loop**: `/agents` triggers real policy-bounded payments via explicit UI actions.

---

## Judging Criteria Mapping (DoraHacks Stellar Hacks: Full Orbit)

| Criterion | Weight | How Meridian Delivers (Verified Live on Testnet) |
|---|---|---|
| **Working Product** | **30%** | Live hosted product at [`meridian-stellar.onrender.com`](https://meridian-stellar.onrender.com/) (zero-setup **2-Minute Golden Path at `/tour`** executing all 7 on-chain proofs live): **5** Protocol 30 Soroban contract crates deployed as **6** Testnet instances (published under `unverified/`), Express backend with 18 core API routes (+ 3 `/api/relayer/faucet/*` aliases), dual-mode gasless relayer, live RPC/Horizon/XOXNO indexer, live x402 paid API server, zero-CAPTCHA Friendbot→SDEX Circle USDC faucet, and responsive React 19 UI. |
| **Innovation** | **25%** | Four Protocol 30 engineering breakthroughs: (1) **Zero-event `MeridianAgentPolicy`** solving `@x402/stellar`'s strict single-event facilitator rejection of stock OZ `SpendingLimitPolicy` & CAP-71; (2) **Protocol 30 CAP-84 `MuxedContract` (`W...`)** constructed on-chain via XDR + live RPC `to_muxed_id` reconciliation; (3) **3-Oracle Fail-Closed Guard** (`USDC/XLM`: Reflector CEX + RedStone + Chainlink Proxy; `EURC`: Reflector CEX + Reflector FX + Chainlink Proxy) refusing skewed Testnet AMM pools (`#7021`); (4) **Protocol 30 CAP-87 FIPS-204 ML-DSA-65** Smart Account recovery verifying `3,309-byte` signatures (`5,261-byte` `sigData` incl. `1,952-byte` pubkey) via `32-byte` `sha256(pk)` commitment (`#4100–#4102`). |
| **Market Fit** | **25%** | Built for real cross-border freelancers and internet-native SMBs billing in Circle USDC and paying suppliers in Circle EURC: zero XLM gas required, instant Gasless Testnet Ed25519 onboarding + optional WebAuthn Passkey Smart Account (non-displacing via Account Switcher), clean 4-verb UX (`Receive / Grow / Pay / Agents`), scannable SEP-7 invoices, and plain-language screens paired with verifiable on-chain proofs. |
| **Code Quality** | **20%** | Clean **5**-crate Rust workspace on `soroban-sdk 30.0.0` (baseline `89/89` passing in `cargo test --workspace` and `0` warnings in `cargo clippy --workspace --all-targets -- -D warnings`, enforced by GitHub Actions CI alongside `105/105` offline JS backend/regression unit tests via `npm test`), immutable non-custodial zero-admin routing in `MeridianDeFiRouter`, **15**-contract relayer allowlist (**6** Meridian instances + **9** external Testnet contracts) + OZ WASM verification, strict HTTP security headers & CSP, zero-secret browser x402 signing, SEP-58 reproducible source archive, and comprehensive in-app `/docs`. |

---

## Architecture

```text
+-----------------------------------------------------------------------------------+
|  Meridian Web App (React 19 + TypeScript + Tailwind CSS v4)                       |
|  Live:   https://meridian-stellar.onrender.com (Docker single-container deploy)   |
|  Dev UI: http://127.0.0.1:3000 (loopback Vite proxies /api -> :4020)              |
|  Local:  http://localhost:4020 (`npm run web:build` + `npm start`)                |
|  Overview (live on-chain Activity) | /tour | /invoices (Cancel) | /grow (Renew) | |
|  /pay (Dynamic Quote) | /agents (Edit Limits) | /recovery (Backup/Rotate/Remove)| |
|  /proof (Honest WASM Status) | /docs (Standalone Docs)                            |
|  Onboarding: Default Gasless Testnet Ed25519 (localStorage + JSON Backup/Restore) |
|  + Optional WebAuthn Passkey (smart-account-kit)                                  |
+-----------------------------------------+-----------------------------------------+
                                          | REST (/api/*) + Browser Signing
                                          | (@stellar/stellar-sdk, smart-account-kit,
                                          |  @noble/post-quantum ML-DSA-65,
                                          |  zero-secret x402 AuthEntry signing)
                                          v
+-----------------------------------------------------------------------------------+
|  Meridian Unified Express Backend (server/index.mjs — 18 core API routes          |
|  + 3 /api/relayer/faucet/* compatibility aliases; default port :4020)           |
|  - Gasless Relayer (/api/relayer*): 15-contract allowlist (6 Meridian + 9 ext.)   |
|    + OZ Smart Account WASM check | Primary: OZ Channels | Fallback: Server Sponsor|
|  - Live Indexer (/api/health, /account, /invoices, /oracles, /agents, /proof)     |
|  - Live x402 Server & Browser-Signed Settlement (/api/x402/*): @x402/stellar v2   |
|  - Zero-CAPTCHA Testnet Faucet (/api/faucet/*): Friendbot -> Horizon SDEX -> USDC |
+-----------------------------------------+-----------------------------------------+
                                          | Soroban RPC + Horizon + Live x402
                                          v
+-----------------------------------------------------------------------------------+
|             Stellar Testnet — Protocol 30 ("Bell") Live On-Chain Layer            |
|                                                                                   |
|   +---------------------------------------------------------------------------+   |
|   | Canonical OpenZeppelin v0.8.0 Smart Account (C..., 0 XLM required)        |   |
|   | WASM: c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1    |   |
|   | Signers: Ed25519 (default) | Passkey (opt.) | ML-DSA-65 | Agent Session   |   |
|   +----+-------------------+------------------+------------------+------------+   |
|        |                   |                  |                  |                |
|        v                   v                  v                  v                |
|  [1] MeridianMlDsa   [2] MeridianAgent  [3] InvoiceRouter  [4] MeridianDeFiRouter |
|      Verifier            Policy             (CAP-84 W...)      (Non-Custodial,    |
|      ml_dsa_65_verify    0-event enforce    create/pay/         Zero-Admin)       |
|      meridian-mldsa-v1   per-tx/daily/      reconcile          CDZUMBFK (Yield &  |
|                          allowlist/revoke   to_muxed_id         Public Skewed) |  |
|                                                                CBYJB3D5 (Parity)  |
|                                                                     |             |
|                                                                     v             |
|                                                            [5] OracleGuard        |
|                                                                3-Oracle Median &  |
|                                                                Spread Fail-Closed |
|                                                                     |             |
|  External Live Testnet Protocols (Counterparties Disclosed):        v             |
|  - Circle USDC SAC (CBIELTK6...) & Circle EURC SAC (CCUUDM43...)                  |
|  - USDC/XLM: Reflector CEX (CCYOZJCO...) + RedStone (CBIHT4HV...)                 |
|              + Chainlink Proxy (CBUF6IAD...)                                      |
|  - EURC:     Reflector CEX (CCYOZJCO...) + Reflector FX (CCSSOHTB...)             |
|              + Chainlink Proxy (CBUF6IAD...)                                      |
|  - XOXNO Lending Hub 1 Core (CCXRWJ6S...) & Position NFT (CDVN5JU6...)            |
|  - Soroswap v1 Public Skewed (CCJUD55A...) & Seeded Parity (CDE2FCG4...)          |
|  - x402 Facilitator: OZ Channels (with OZ_API_KEY) or AgentSmith Testnet fallback |
+-----------------------------------------------------------------------------------+
```

---

## Deployed Protocol 30 Smart Contracts (Stellar Testnet)

### Contract Counts Reconciliation (`5` Crates · `6` Deployed Instances · `15`-Contract Relayer Allowlist)

- **`5` distinct Soroban contract crates** built in `contracts/` on `soroban-sdk 30.0.0` (`wasm32v1-none`): `MeridianMlDsaVerifier`, `MeridianAgentPolicy`, `InvoiceRouter`, `OracleGuard`, and `MeridianDeFiRouter`.
- **`6` deployed Meridian contract instances** on Stellar Testnet because immutable, zero-admin `MeridianDeFiRouter` is deployed twice from the same WASM hash (`73a0d618...`, unaudited): (1) Yield Router & Public Skewed-Pool `#7021` Guard-Demo Router (`CDZUMBFK...`), and (2) Parity Swap Router (`CBYJB3D5...`).
- **`15`-contract static relayer allowlist** in `server/config.mjs` = those **`6` deployed Meridian instances** + **`9` external Stellar Testnet ecosystem contracts** (3 SACs: Circle USDC, Circle EURC, Native XLM; 2 canonical OZ v0.8.0 verifiers: WebAuthn, Ed25519; 2 XOXNO Lending contracts: Controller, Position NFT; 2 Soroswap v1 routers: Public, Canonical Parity) — plus dynamic on-chain WASM hash verification for canonical OZ v0.8.0 Smart Accounts (`c514d35e...`). *(Price oracles are invoked internally by `OracleGuard` rather than directly via the relayer.)*

All 5 crates are optimized with `stellar contract build --optimize`, deployed to live Stellar Testnet, and **both registered and WASM-published (`v0.1.0`) under the self-published `unverified/meridian-*` namespace** on Stellar Registry (`CDBL7MNO7UI5OAAIC67UIWKQ4P3S6RVQSFCQXUHUW6TOFCXSYRPNHY4S`).

> **Hosted Docker vs Local/CI WASM Verification (`/proof`):** The hosted Render container (`Dockerfile`) packages only `server/` and `web/` and excludes `contracts/` and `target/`, so live [`/proof`](https://meridian-stellar.onrender.com/proof) honestly displays **`On-chain (manifest matched · local build not compared)`**. Local checkouts with compiled `.wasm` artifacts and GitHub Actions CI compare compiled `.wasm` SHA-256 bytes directly against on-chain hashes (**`Matched local build`**).

- **SEP-58 Reproducible Source Archive (`stellar contract build archive --dry-run`):** Re-run `stellar contract build archive --dry-run` locally to verify deterministic archive output (`.gitignore` honored, `.env` excluded; pre-Phase 4 baseline snapshot recorded `123` files, `source_sha256`: `38f7720c1d97cbf8692ff8ee944dc25f5b21ab8bfbc4d4cce1218605f95cb96b`).

| Contract | Testnet Contract ID | Stellar Registry (`unverified/`) | Optimized WASM (Size & SHA-256) | Error Codes *(contract-scoped)* |
|---|---|---|---|---|
| **MeridianMlDsaVerifier** | [`CBJI2UDU...WX7RYMI`](https://stellar.expert/explorer/testnet/contract/CBJI2UDUCRGFBML2O6ACQ46D2SDXKNVRHGJX5OCV4NQN5U257WX7RYMI) (`CBJI2UDUCRGFBML2O6ACQ46D2SDXKNVRHGJX5OCV4NQN5U257WX7RYMI`) | `unverified/meridian-mldsa-verifier` | `3,310 B` · `993ca9eac07b3599a78da2a6ba720996e3c3b8db36887612cf30f1673dbfe4ca` | `#4100–#4102` |
| **MeridianAgentPolicy** | [`CB36H7NE...KAPGOQ5`](https://stellar.expert/explorer/testnet/contract/CB36H7NE3TKMRPZUGEBJ65B2HZWW772I2UTIT7RNFUEM3TWAZKAPGOQ5) (`CB36H7NE3TKMRPZUGEBJ65B2HZWW772I2UTIT7RNFUEM3TWAZKAPGOQ5`) | `unverified/meridian-agent-policy` | `21,380 B` · `fef50e79f4fe4fd15b18f3bf605d4a8ad2191ebb04012574828dfdca3343d89d` | `#4001–#4021` |
| **InvoiceRouter** | [`CDBFKNKN...HZICUPH`](https://stellar.expert/explorer/testnet/contract/CDBFKNKNJ67WTGQJ6MDD4HFZGIO3HSVTEHYZCR7C334U2XIT2HZICUPH) (`CDBFKNKNJ67WTGQJ6MDD4HFZGIO3HSVTEHYZCR7C334U2XIT2HZICUPH`) | `unverified/meridian-invoice-router` | `16,610 B` · `9b96b7feaf2e61808020cbdc3dbdcfcbb388c44938e32fb5ca0d9b117afe99fe` | `#5001–#5012` *(contract-scoped)* |
| **OracleGuard** | [`CASLGWYL...3D36FQA`](https://stellar.expert/explorer/testnet/contract/CASLGWYLFW4ENR6CW4TFHHNRVQ76YX4JTF7EH4QV2BKUTTEFY3D36FQA) (`CASLGWYLFW4ENR6CW4TFHHNRVQ76YX4JTF7EH4QV2BKUTTEFY3D36FQA`) | `unverified/meridian-oracle-guard` | `28,805 B` · `52e27dd427e48c71a5bbc974f60ec3ba37f863b9869f8b8b94949235f3069fff` | `#5001–#5014` *(contract-scoped)* |
| **MeridianDeFiRouter** *(Yield Router `/grow` & Public Skewed Router `/pay`)* | [`CDZUMBFK...5MGWVU3`](https://stellar.expert/explorer/testnet/contract/CDZUMBFKN4UOVQ36TQNEATOY76BOGGJ3MSNGBUXADK6Q7KYJO5MGWVU3) (`CDZUMBFKN4UOVQ36TQNEATOY76BOGGJ3MSNGBUXADK6Q7KYJO5MGWVU3`) | `unverified/meridian-defi-router` | `22,349 B` · `73a0d61897c39f6141fd4aa0cd33b69298d5e7c726bbbafdc50260f0d4803d9f` | `#7001–#7022` |
| **MeridianDeFiRouter** *(Parity Swap Router `/pay`)* | [`CBYJB3D5...U3OYU6W`](https://stellar.expert/explorer/testnet/contract/CBYJB3D5YC6E6YVS2CFQMJN3X66VLM7UM4E7KZINKBTUIZVAUU3OYU6W) (`CBYJB3D5YC6E6YVS2CFQMJN3X66VLM7UM4E7KZINKBTUIZVAUU3OYU6W`) | Same WASM hash `73a0d618...` (unaudited) | Wired to parity canonical Soroswap v1 router `CDE2FCG4...` + live `OracleGuard` | `#7001–#7022` |

> **Why two `MeridianDeFiRouter` instances?** Because `MeridianDeFiRouter` is intentionally **non-custodial, zero-admin, and immutable** (its `soroswap_router` cannot be swapped after deployment).
> - **Yield Router & Public Skewed Router (`CDZUMBFK...`):** Used on `/grow` for XOXNO Lending yield (`set_buffer`, `supply_excess`, `withdraw_yield`) and on `/pay` against the public Testnet Soroswap Router (`CCJUD55A...`) where the public `USDC/EURC` pool (`CDA3ZNR4...`) is severely skewed — proving live fail-closed refusal (`#7021 SwapPriceGuardRefused`).
> - **Parity Swap Router (`CBYJB3D5...`):** Deployed from the **same WASM hash `73a0d618...` (unaudited)** and wired to the same live `OracleGuard` (`CASLGWYL...`) plus an unmodified canonical Soroswap v1 router (`CDE2FCG4...`) with a `USDC/EURC` pool (`CDAVONSW...`) seeded with real Circle USDC + real Circle EURC at live 3-oracle parity (maintained within `OracleGuard` bounds by an on-chain AMM rebalance keeper) — proving live end-to-end passing `swap_and_pay`.
>
> *Note on `#5001+` error codes:* Soroban `#[contracterror]` numeric codes are **contract-scoped** — `InvoiceRouter` (`#5001–#5012`) and `OracleGuard` (`#5001–#5014`) emit errors under their own contract addresses and never collide.

### Reproducible Build Verification (Fresh Source Build vs Live On-Chain RPC)

Anyone can independently rebuild all 5 contract crates from `contracts/` source and compare every compiled local `.wasm` SHA-256 hash directly against the **live on-chain `wasm_hash`** fetched from Stellar Testnet Soroban RPC (`https://soroban-testnet.stellar.org`, `getLedgerEntries` on `LedgerKeyContractInstance`):

```bash
# Clean local meridian_*.wasm outputs, rebuild fresh from contracts/ source, and compare live against Testnet RPC
npm run verify:wasm:build

# Or compare already-built local target/wasm32v1-none/release/*.wasm artifacts against live Testnet RPC (optional --json)
npm run verify:wasm
```

**Verified Reproducibility Matrix (Pinned Toolchain: `rustc 1.95.0 (59807616e 2026-04-14)` · `stellar-cli 30.1.0` · `soroban-sdk 30.0.0` · Live RPC check at Ledger `#6466645`):**

| Contract Crate (Deployed Instances) | Byte Size | Live On-Chain & Windows (`win32/x64`) Build SHA-256 | Linux CI (`ubuntu-latest`) Build Status |
|---|---|---|---|
| **MeridianMlDsaVerifier** (`CBJI2UDU...`) | `3,310 B` | `993ca9eac07b3599a78da2a6ba720996e3c3b8db36887612cf30f1673dbfe4ca` (**EXACT MATCH**) | **EXACT CROSS-OS MATCH** (`993ca9ea...`) |
| **OracleGuard** (`CASLGWYL...`) | `28,805 B` | `52e27dd427e48c71a5bbc974f60ec3ba37f863b9869f8b8b94949235f3069fff` (**EXACT MATCH**) | **EXACT CROSS-OS MATCH** (`52e27dd4...`) |
| **MeridianAgentPolicy** (`CB36H7NE...`) | `21,380 B` | `fef50e79f4fe4fd15b18f3bf605d4a8ad2191ebb04012574828dfdca3343d89d` (**EXACT MATCH**) | Same size (`21,380 B`), **NOT cross-OS hash-identical** (`7a29c5d1...`) |
| **InvoiceRouter** (`CDBFKNKN...`) | `16,610 B` | `9b96b7feaf2e61808020cbdc3dbdcfcbb388c44938e32fb5ca0d9b117afe99fe` (**EXACT MATCH**) | Same size (`16,610 B`), **NOT cross-OS hash-identical** (`a1f9aa32...`) |
| **MeridianDeFiRouter** (`CDZUMBFK...` & `CBYJB3D5...`, 2 instances) | `22,349 B` | `73a0d61897c39f6141fd4aa0cd33b69298d5e7c726bbbafdc50260f0d4803d9f` (**EXACT MATCH** on both instances) | Same size (`22,349 B`), **NOT cross-OS hash-identical** (`9620806c...`) |

> **Honest Cross-OS Disclosure:** The deployed Testnet contracts were compiled on Windows (`rustc 1.95.0` + `stellar-cli 30.1.0`), where `npm run verify:wasm:build` reproduces **6/6 deployed instances (5/5 unique crates)** byte-for-byte against live Soroban RPC. On Linux (`ubuntu-latest` CI, same `rustc 1.95.0` + `stellar-cli 30.1.0`), all **5/5** compile to identical byte sizes, **2/5** (`MeridianMlDsaVerifier`, `OracleGuard`) match the on-chain SHA-256 identically, and **3/5** (`MeridianAgentPolicy`, `InvoiceRouter`, `MeridianDeFiRouter`) produce deterministic Linux hashes that differ from the Windows-built on-chain WASMs due to OS host path-separator metadata. Those 3 are never claimed as cross-OS hash-matched on Linux — `scripts/verify-wasm.mjs` honestly flags them as `CROSS_OS_MISMATCH` (exit code `1`) rather than `MATCH`, and `.github/workflows/ci.yml` pins the Linux regression hashes separately to catch any source drift. All contracts remain unaudited and self-published under `unverified/`.

---

## Verified Live Stellar Testnet Proofs

Every MVP claim executes **real Stellar Testnet on-chain settlement** verifiable directly on Stellar Testnet. Simulated/seeded Testnet counterparties used to make single-user Testnet evaluation frictionless — specifically the remote client invoice payer, treasury faucet, supplier keeper, seeded parity AMM pool, and browser `localStorage` session key — are explicitly disclosed below and throughout the app.

> **Explorer note:** Stellar Expert Testnet occasionally shows a false `"Contract/Transaction not found"` message in browsers when `api.stellar.expert` returns a rate-limit (`429`) response with duplicate CORS headers. Every transaction hash below can also be verified directly against Stellar's official Testnet Horizon API at `https://horizon-testnet.stellar.org/transactions/<TX_HASH>` (for example, the Protocol 30 ML-DSA-65 transfer: [`fdd03545...bd90` on Horizon](https://horizon-testnet.stellar.org/transactions/fdd035459f0987253f935a5fdc2a45b38a97612c828e0803a768b025e40bbd90)), and all 6 contracts can be verified directly against live `soroban-testnet.stellar.org` via `/proof` or `npm run verify:wasm:build`.

### Phase 1 — Post-Quantum ML-DSA-65 Recovery & Zero-Event Agent Policy
Baseline OZ v0.8.0 Smart Account: [`CDORIYOAIPZIN5NCKCXQQ7SI7PGKKBYHFLF4KHT2O4YIMBPA62PMSPY6`](https://stellar.expert/explorer/testnet/contract/CDORIYOAIPZIN5NCKCXQQ7SI7PGKKBYHFLF4KHT2O4YIMBPA62PMSPY6)

| Proof Claim | Result | Stellar Expert Testnet Tx |
|---|---|---|
| Deploy canonical OZ v0.8.0 Smart Account | Finalized | [`671dd5ad...ea1b`](https://stellar.expert/explorer/testnet/tx/671dd5add418c730aa77ae9295b7cdb3d5cb92d031b402452ed91fbcde71ea1b) |
| Register FIPS-204 ML-DSA-65 PQ Recovery signer (`sha256(pk)` commitment, Rule 1) | Finalized | [`ea17ed07...6869`](https://stellar.expert/explorer/testnet/tx/ea17ed07680970c888f25e67b4ac98a5b06eb90264cf8e1e6a4f452f86c16869) |
| **1 Circle USDC transfer authorized ONLY by Protocol 30 ML-DSA-65** (`meridian-mldsa-v1`, `3,309-byte` raw signature in `5,261-byte` `sigData` incl. `1,952-byte` pubkey) | Finalized | [`fdd03545...bd90`](https://stellar.expert/explorer/testnet/tx/fdd035459f0987253f935a5fdc2a45b38a97612c828e0803a768b025e40bbd90) |
| Install expiring Agent Session Rule + `MeridianAgentPolicy` (`CallContract(USDC_SAC)`, Rule 2) | Finalized | [`b3f78a0e...40f1`](https://stellar.expert/explorer/testnet/tx/b3f78a0e0a9f6c532ce0b60f6b174f4000089d5a524f77175cc2da1a948040f1) |
| **1 Circle USDC agent transfer — EXACTLY 1 SAC `transfer` event, 0 policy events** | Finalized | [`de370d26...96d3`](https://stellar.expert/explorer/testnet/tx/de370d260273053b660c2adfaae58de1482413dd6192ccc3a1254633d2e696d3) |
| Owner instant kill-switch `MeridianAgentPolicy.revoke()` | Finalized | [`f1b900de...f2c5`](https://stellar.expert/explorer/testnet/tx/f1b900dee426c4b52b7551a146691cb973b79e80c0db0a3aa9960f2da168f2c5) |
| Live negative proofs (enforcing Testnet simulation) | Passed | 1-bit tampered ML-DSA rejected (`Auth, InvalidAction`); over-cap 3 USDC → `#4019 PerTxCapExceeded`; non-allowlisted recipient → `#4017 MerchantNotAllowed`; post-revoke 1 USDC → `#4009 PolicyRevoked` |

### Phase 2 — CAP-84 `W...` Invoices, Live 3-Oracle Guard, XOXNO Lending & Guarded Swap-and-Pay
Baseline OZ v0.8.0 Smart Account: [`CBXIY7BLICWFHZHPDZR7O6UHYM5RS67TTDA2U74TUJLDTPTQPSWIS32P`](https://stellar.expert/explorer/testnet/contract/CBXIY7BLICWFHZHPDZR7O6UHYM5RS67TTDA2U74TUJLDTPTQPSWIS32P)

| Proof Claim | Result | Stellar Expert Testnet Tx |
|---|---|---|
| Create CAP-84 Invoice `#1003` (`W...` = `WBXIY7...D5NMJU`, verified vs on-chain `get_muxed_strkey`) | Finalized | [`29915b7c...60ec`](https://stellar.expert/explorer/testnet/tx/29915b7ce15abedc24ffd677a0c1b07bce7d7d4a5791251bbb931be8959d60ec) |
| Rail 1: Direct Circle USDC transfer to `W...` (`getEvents` confirmed `to_muxed_id=1003`, +0.20 USDC) | Finalized | [`9ed728ec...e483`](https://stellar.expert/explorer/testnet/tx/9ed728ecf1d94da481674fe9c97a06efd925e1e82e6b33e02885af663746e483) |
| Reconcile direct `W...` settlement via `record_muxed_settlement` (replay rejected `#5010`) | Finalized | [`d7b08a18...9ad`](https://stellar.expert/explorer/testnet/tx/d7b08a1853765ac7afccb2ff8b168cbe42eac89839fc14fc12a4aad32289d9ad) |
| Rail 2: Atomic `InvoiceRouter.pay_invoice` (`#1004`, SAC `to_muxed_id=1004`, +0.25 USDC; double-pay rejected `#5006`) | Finalized | [`9678cc7c...8541`](https://stellar.expert/explorer/testnet/tx/9678cc7c4c21495fa315248b56d904b6cf151c59cec529afcbff3e51b9e98541) |
| Live 3-Oracle Guard (`OracleGuard.inspect_asset` / `assert_price` on `CASLGWYL...`) | 3/3 Valid Within Heartbeat | Baseline snapshot: USDC `$0.999700` (0 bps: Reflector CEX + RedStone + Chainlink Proxy), XLM `$0.120811` (15 bps: Reflector CEX + RedStone + Chainlink Proxy), EURC `$1.069500` (16 bps: Reflector CEX + Reflector FX + Chainlink Proxy; Reflector CEX/FX share a provider; 24h push heartbeat windows) |
| Set Smart Account liquid buffer (`10.00 USDC`) via `MeridianDeFiRouter.set_buffer` (`CDZUMBFK...`) | Finalized | [`631b3558...4c6b`](https://stellar.expert/explorer/testnet/tx/631b3558040bd6ad133d07768573f0b7cab09fe3fe3ce6841c2fec47fad4c6b) |
| **Live XOXNO Lending `supply_excess` (5.45 Circle USDC, Hub 1 Core, `account_id=364`, oracle-checked)** | Finalized | [`4c9d4b72...cd29`](https://stellar.expert/explorer/testnet/tx/4c9d4b72ab994b66f401cb44750c4b656961980288b8bbf782af55993534cd29) |
| **Live XOXNO Lending `withdraw_yield` (full clean exit, 5.45 Circle USDC returned, NFT burned)** | Finalized | [`6f061cfb...68db`](https://stellar.expert/explorer/testnet/tx/6f061cfbcb49bc10758f622fe0c471ba3cb057eea7339fc912db982b194d68db) |
| Fail-closed skewed public Soroswap `USDC/EURC` pool (`CDA3ZNR4...` via `CDZUMBFK...`) | Refused (Sim) | Verified via live Soroban RPC enforcing simulation: `#7021 SwapPriceGuardRefused` before pulling payer funds |
| Seed unmodified canonical Soroswap v1 `USDC/EURC` pool (`CDAVONSW...`) at live 3-oracle parity (maintained within `OracleGuard` bounds by on-chain AMM rebalance keeper) | Finalized | [`fcf86ca0...4f7e`](https://stellar.expert/explorer/testnet/tx/fcf86ca080d9340f4f8ffcc49bdf3aacf92ebcb3b2e29387e0dbaa6b946b4f7e) |
| **Live Oracle-Guarded `swap_and_pay` via Parity Swap Router `CBYJB3D5...` (0.0100000 Circle USDC → 0.0092220 Circle EURC to supplier)** | Finalized | [`c1bb34df...cdb8`](https://stellar.expert/explorer/testnet/tx/c1bb34df302c60de68eb91dd5ef44f62434facf7c598661748565cf4dc93cdb8) |

### Phase 3 — Gasless Relayer & Live x402 Paid API Settled From a 0-XLM Smart Account
Baseline 0-XLM OZ v0.8.0 Smart Account: [`CACWE7T4N2BC65IZJWWDFBPSZOI5QZW3K5LDLZEDBAAWIUOSTGJ7VSOU`](https://stellar.expert/explorer/testnet/contract/CACWE7T4N2BC65IZJWWDFBPSZOI5QZW3K5LDLZEDBAAWIUOSTGJ7VSOU)

| Proof Claim | Result | Stellar Expert Testnet Tx |
|---|---|---|
| **Gasless Smart Account deploy (`oz-channels`, 0 XLM)** | Finalized | [`4f3e6537...b5fd`](https://stellar.expert/explorer/testnet/tx/4f3e6537e69b724d9e701ac26105f1ab40248dbf23a244643a5ada512ad0b5fd) |
| Zero-CAPTCHA Testnet Faucet (Horizon SDEX XLM → 5 official Circle Testnet USDC → Smart Account) | Finalized | Swap [`35ec146b...757b`](https://stellar.expert/explorer/testnet/tx/35ec146bebc53c088533826f61154526faf3a38e90460aa591403a49c0e1757b) · Transfer [`c12210d5...0607`](https://stellar.expert/explorer/testnet/tx/c12210d5468a6da03a9829a88ddea26d297e67d0a0a9aa416d33fa46a01a0607) |
| Gasless install Agent Session Rule #1 + `MeridianAgentPolicy` (`maxPerTx=$0.015`, `daily=$0.05`) | Finalized | [`ae20154f...2bf1`](https://stellar.expert/explorer/testnet/tx/ae20154fa0e5e87600290d835c2f5183a530d245e0fbbd61b740f08b147a2bf1) |
| **CROWN JEWEL: Live x402 `$0.01 fx-brief` settled from 0-XLM Smart Account via `openzeppelin_channels`** (`spentInPeriod=0.01 USDC`, `receipts=1`, 0 policy events) | Finalized | [`26110e58...dec5`](https://stellar.expert/explorer/testnet/tx/26110e58c60cde322ed7ed4d498d8fafbe219d8d3f7d130fc37f24c16af1dec5) |
| Over-cap x402 `$0.02 yield-brief` (exceeds `$0.015` cap) | Refused (402) | Refused `#4019 PerTxCapExceeded` (zero paidData); also rejected remotely by live `openzeppelin_channels` facilitator when `bypassClientSimCheck: true` |
| Gasless owner kill-switch `MeridianAgentPolicy.revoke()` + post-revoke refusal | Finalized | [`16457eca...29d3`](https://stellar.expert/explorer/testnet/tx/16457eca9531dbaff9e3e8c0ba7098c75ee787132e9a9d76edd50ede9f7629d3) · Post-revoke `$0.01 fx-brief` refused `#4009 PolicyRevoked` |
| Create CAP-84 Invoice `#1006` + Remote Client direct `W...` payment matched via RPC `getEvents` | Finalized | Invoice [`e746d086...2d3a`](https://stellar.expert/explorer/testnet/tx/e746d086094c436b04735ea7fb860430cd7fc6331cf368c4f1b576bdc3e22d3a) · Payment [`ac7fd83f...4311`](https://stellar.expert/explorer/testnet/tx/ac7fd83f02561e35c3ff968ba4c29fdc1a421d72a00f5ff5d237982128b44311) |
| Relayer rogue-contract defense & secret leak scan | Passed | Rogue contract `CAOGINIU...` blocked HTTP `403 UNAUTHORIZED`; `0` secret leaks observed across live HTTP responses (reproducible via `npm run e2e:phase3`) |

---

## Honest Feature Status Matrix

Meridian follows a strict zero-overclaim policy. Every feature is explicitly classified as **Working on Testnet** or **Roadmap (Not Shipped in MVP)**:

| Capability | Status | Details & Qualifications |
|---|---|---|
| **Canonical OZ v0.8.0 Smart Account** (default Gasless Testnet Ed25519 + JSON Backup/Restore + optional WebAuthn Passkey) | **Working on Testnet** | Instant default onboarding deploys a 0-XLM Ed25519 Smart Account (`localStorage` plaintext, Testnet-only) with JSON backup export/restore in Account Panel and `/recovery`, plus live on-chain `recentTransfers` merged into Dashboard Activity. Optional hardware-backed WebAuthn Passkey (`smart-account-kit@0.11.1`, pre-1.0) is non-displacing and auto-funded with 15 Testnet USDC: **Passkey creation and existing-passkey login are verified interactively with a hardware gesture; full manual transaction signing under a Passkey account requires an interactive platform biometric/PIN gesture per tx and is not claimed headless-verified.** Any `C...` Smart Account can be inspected read-only via Account Switcher. |
| **Protocol 30 CAP-87 FIPS-204 ML-DSA-65 Post-Quantum Recovery (`MeridianMlDsaVerifier`)** | **Working on Testnet** | Deployed `CBJI2UDU...` (`unverified/meridian-mldsa-verifier`); verifies a `3,309-byte` raw ML-DSA-65 signature inside a `5,261-byte` `sigData` envelope (`1,952-byte` public key + `3,309-byte` signature) bound to a `32-byte` `sha256(pk)` commitment. Registers a CAP-87 post-quantum signing rule alongside Rule #0 (proving native Protocol 30 ML-DSA-65 verification on live USDC transfers — not standalone quantum immunity while Rule #0 remains Ed25519 or Passkey `secp256r1`). Safe key rotation preserves the active key until the new key is registered on-chain, and non-Rule-#0 rules can be removed via `remove_context_rule`. |
| **x402-Compatible Zero-Event Agent Spending Policy (`MeridianAgentPolicy`)** | **Working on Testnet** | Deployed `CB36H7NE...` (`unverified/meridian-agent-policy`); supports inline **Edit limits** (`update_policy`), **Remove rule** (`remove_context_rule`), multi-rule local key preservation (`agentSessionsByRule`), instant owner `revoke()`, live `$0.01` x402 settlement, and `#4019` / `#4017` / `#4009` refusals. |
| **Live x402 Paid API Server & Zero-Secret Browser-Signed Buyer (`@x402/express` + `@x402/stellar`)** | **Working on Testnet** | `/api/x402/paid/fx-brief` (`$0.01`) & `/yield-brief` (`$0.02`). Browser signs Ed25519 AuthEntry locally (`POST /api/x402/agent/prepare` → browser sign → `POST /api/x402/agent/pay`). Legacy HTTP raw secret mode has been **removed** from `/api/x402/agent/pay` (strictly rejected with HTTP `400 secret_not_allowed`). UI buttons trigger real policy-constrained Testnet payments (no autonomous background LLM). |
| **Protocol 30 CAP-84 `W...` Muxed Invoices & Owner-Attested Reconciliation (`InvoiceRouter`)** | **Working on Testnet** | Deployed `CDBFKNKN...` (`unverified/meridian-invoice-router`); supports `create_invoice`, `cancel_invoice`, atomic `pay_invoice`, and owner-attested `record_muxed_settlement` verified from live RPC `getEvents` across the retention window (with `olderThanScanWindow` notices and `#5010` replay protection; Soroban contracts cannot inspect historical SAC transfers directly). CAP-84 `W...` & SEP-7 QR support varies across Testnet wallets; verified live via direct SAC transfer and the disclosed Testnet client payer faucet. |
| **Fail-Closed 3-Oracle Price & Swap Guard (`OracleGuard`)** | **Working on Testnet** | Deployed `CASLGWYL...` (`unverified/meridian-oracle-guard`). `USDC/XLM`: Reflector CEX + RedStone + Chainlink Proxy; `EURC`: Reflector CEX + Reflector FX + Chainlink Proxy. **Disclosures:** `OracleGuard` has an **admin** role for feed configuration (unlike zero-admin `MeridianDeFiRouter`), Reflector CEX/FX share a provider, Chainlink is a Testnet proxy, and push feeds validate within 24h heartbeat windows. |
| **Non-Custodial, Zero-Admin XOXNO Lending Circle-USDC Yield Buffer (`MeridianDeFiRouter`)** | **Working on Testnet** | Yield Router `CDZUMBFK...` (`unverified/meridian-defi-router`); supports `set_buffer`, custom lend amount (2-step `set_buffer` + `supply_excess`), `renew_position` TTL extension, and partial/full clean `withdraw_yield` on XOXNO Hub 1 Core. |
| **Oracle-Guarded `USDC → EURC` Swap-and-Pay (`MeridianDeFiRouter` → Soroswap v1)** | **Working on Testnet** | Live per-amount quotes (`?amountUsdc=&slippageBps=`), price impact %, and live pool capacity (`maxUsdcAt250Bps` / `maxUsdcAt500Bps`). Public Skewed Router `CDZUMBFK...` refuses skewed public pool (`#7021`); Parity Swap Router `CBYJB3D5...` (same WASM hash `73a0d618...`, unaudited) executes live EURC payout via a canonical Soroswap v1 pool seeded at live 3-oracle parity. |
| **Honest WASM Verification & Disclosed Testnet Demo Helpers** | **Working on Testnet** | Contracts are self-published under `unverified/meridian-*`. `GET /api/proof` reports `Matched local build` (`matched_local`) ONLY when local `.wasm` builds exist and match on-chain, and `On-chain (manifest matched · local build not compared)` (`matched_manifest`) on hosted Render Docker where `contracts/` & `target/` are excluded (never falsely marking uncompared builds verified). Disclosed Testnet helpers (server client payer, treasury USDC faucet, reusable supplier, seeded parity pool, fixed baseline proof lists) are protected by strict HTTP security headers/CSP, loopback dev binding (`127.0.0.1`), opt-in `MERIDIAN_TRUST_PROXY`, and stricter `faucetRateLimiter` (`12 req/min` + `10s` per-contract cooldown). |
| **Responsive Fintech UI & Theme System** | **Working on Testnet** | 9 routes (`/`, `/tour`, `/invoices`, `/grow`, `/pay`, `/agents`, `/recovery`, `/proof`, `/docs`), strictly one Light / Dark / System theme switcher across Mobile, Tablet, and Desktop with FOUC prevention & forced-light QR codes, and responsive container-query tables/cards. |
| **Confidential Tokens / Privacy-Preserving Balances** | **Roadmap (Not Shipped)** | Explicitly excluded from Testnet MVP; planned once Protocol-level confidential token primitives stabilize on Stellar. |
| **Circle CCTP Cross-Chain USDC Bridging** | **Roadmap (Not Shipped)** | Planned for multi-chain freelancer settlement inflows; not built in MVP. |
| **SEP-24 / SEP-31 Fiat Anchor On/Off-Ramps (Bank / Mobile Money)** | **Roadmap (Not Shipped)** | Planned for local fiat on/off-ramp through Stellar SEP-24/31 anchors; not built in MVP. Today Meridian runs live on Stellar Testnet. |
| **Transparent Protocol Fee / Revenue Model (FX Swap-and-Pay & Yield Routing)** | **Roadmap (Not Shipped)** | On Stellar Testnet today there is no user fee; planned post-MVP revenue is a small transparent fee on FX swap-and-pay and yield routing (not live in Testnet MVP). |
| **Automated Recurring / Scheduled Payroll & Yield Sweeps** | **Roadmap (Not Shipped)** | Yield sweeps and payouts are currently explicit owner-authorized transactions. |
| **Mainnet Deployment & Independent Security Audit** | **Roadmap (Not Shipped)** | Testnet hackathon prototype only; all WASMs are unaudited and require a formal third-party audit before Mainnet. |

---

## How to Try & Run Meridian

### Option A — Live Testnet Demo (2 Minutes, Zero Setup — Recommended)

Open **[`https://meridian-stellar.onrender.com/tour`](https://meridian-stellar.onrender.com/tour)** and click **"Run Full Golden Path"** to execute all 7 live Stellar Testnet transactions end-to-end with clickable Stellar Expert links and exact USDC balance reconciliation (`15.00 + 0.20 − 0.01 − 0.01 − 0.50 = 14.68 USDC`) — or explore the app at **[`https://meridian-stellar.onrender.com/`](https://meridian-stellar.onrender.com/)**.

### Option B — Local Reproducible Verification (Node.js `22+` Only — No Rust or Stellar CLI Required)

All **6** deployed Meridian Testnet contract instances (from **5** crates), Circle USDC/EURC SACs, Testnet oracles, XOXNO, and Soroswap addresses are pre-configured in `.env.example` and `server/config.mjs` — you do **not** need to compile or redeploy contracts to evaluate the live app locally.

```bash
git clone https://github.com/jubayir-hub-69/Meridian.git
cd Meridian

# 1. Copy pre-configured Testnet environment
cp .env.example .env

# 2. (Required only if you do not have an OZ_API_KEY)
#    Fund any fresh Testnet keypair via https://friendbot.stellar.org?addr=<PUBLIC_KEY>
#    and set TESTNET_DEPLOYER_SECRET=S... in your gitignored .env for local gasless sponsorship.

# 3. Install dependencies & launch
npm install
npm run web:install
npm run dev
```

**Ports (unambiguous):**
- **`npm run dev`**: React UI runs strictly on loopback **`http://127.0.0.1:3000`** (`http://localhost:3000`); Express API runs on **`http://127.0.0.1:4020`** (Vite proxies `/api/*` → `:4020`).
- **`npm run web:build && npm start`**: Built React app (`web/dist`) + Express API run together on **`http://localhost:4020`**.

Open **`http://localhost:3000/tour`** and click **"Run Full Golden Path"** to execute all 7 live Stellar Testnet transactions end-to-end, or browse **`http://localhost:3000/proof`** and **`http://localhost:3000/docs`**.

> **Important disclosure on `OZ_API_KEY` & keyless x402 fallback:**
> - `OZ_API_KEY` is optional. When `OZ_API_KEY` is omitted, x402 falls back to the keyless public Testnet facilitator (`https://testnet.agentsmith.xyz/facilitator`) and the relayer uses your local `TESTNET_DEPLOYER_SECRET` fee-sponsor.
> - **Note:** The keyless `agentsmith` fallback is a distinct third-party Testnet facilitator from the `openzeppelin_channels` facilitator used in the verified baseline proof transactions (`26110e58...`), so facilitator availability, rate limits, and settlement headers may differ between the two paths.

#### Quick Troubleshooting
- **Tour Step 2 (CAP-84 Invoice event lag or retry):** Public Soroban Testnet RPC replicas occasionally lag 1–2 ledgers behind newly confirmed transfers. Step 2 polls automatically and is idempotent — retrying Step 2 reuses the open invoice instead of creating duplicate paid invoices.
- **Account Switching, Passkeys & Tour Reuse:** Creating a new Ed25519 or Passkey Smart Account never orphans your funded account — all accounts stay preserved in the topbar **Account Switcher**. Tour Step 1 automatically reuses an active **Ed25519** Testnet account (topping up if below 12 USDC); if a **Passkey** or view-only account is active, Step 1 deploys a fresh temporary Ed25519 account for the automated 7-step run without replacing your saved Passkey account.

---

### Full Setup (Optional: Rust Contracts, Stellar CLI, Automated E2E & Reserve Top-Up)

Requires **Rust stable** (`wasm32v1-none` + `clippy`) and optionally **`stellar-cli 30.1.0`** for optimized WASM builds or SEP-58 archive checks.

```bash
# 1. Verify Rust Soroban workspace tests & Clippy (baseline: 89 passed, 0 Clippy warnings)
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings

# 2. Verify JS backend & regression unit tests (105 passing offline), TypeScript types & production bundle (served together on http://localhost:4020)
npm test
npm run web:typecheck
npm run web:build
npm start

# 3. Run automated live Stellar Testnet E2E suites (requires funded TESTNET_DEPLOYER_SECRET in .env)
npm run e2e:phase1   # ML-DSA-65 PQ Recovery + Zero-Event MeridianAgentPolicy
npm run e2e:phase2   # CAP-84 W... Invoices + 3-Oracle Guard + XOXNO Yield + Guarded Swap-and-Pay
npm run e2e:phase3   # Express Backend + Relayer 403 check + Live x402 Settlement + 0 secret leaks

# 4. Verify SEP-58 reproducible source archive (requires stellar-cli 30.1.0; excludes .env)
stellar contract build archive --dry-run

# 5. Optional: Pre-stock Testnet reserves or rebalance the parity USDC/EURC pool (CDAVONSW...)
npm run reserves:fund
# Optionally set LIQUIDITY_PROVIDER_SECRET=S... in .env:
npm run pool:topup
```

---

## Built During Stellar Hacks: Full Orbit (14–29 Dec 2026) vs Reused Public Components

### Original Work Built for Full Orbit
- **5 Custom Protocol 30 Soroban Contract Crates (`contracts/`, deployed as 6 Testnet instances):** `MeridianMlDsaVerifier`, `MeridianAgentPolicy`, `InvoiceRouter`, `OracleGuard`, `MeridianDeFiRouter` (deployed twice: Yield/Public Skewed `#7021` Demo Router + Parity Swap Router) + unit/integration test suite (verify with `cargo test --workspace`) + live Testnet deployment & `unverified/` Stellar Registry publication.
- **Unified Phase 3 Express Backend (`server/`):** 18 core API routes (+ 3 `/api/relayer/faucet/*` compatibility aliases) including dual-mode 15-contract-allowlisted gasless relayer, live Soroban RPC / Horizon / XOXNO indexer with CAP-84 `to_muxed_id` event scanning and direct rule-presence lookup (`GET /api/account/:contractId/rules/:ruleId`), live `@x402/express` paid intelligence routes, zero-secret browser-signed x402 settlement flow, and zero-CAPTCHA Friendbot→SDEX Circle USDC Testnet faucet.
- **Responsive Fintech Frontend & In-App Docs (`web/`):** 9 routes (`/`, `/tour`, `/invoices`, `/grow`, `/pay`, `/agents`, `/recovery`, `/proof`, `/docs`) with browser-side OZ v0.8.0 `AuthPayload` signing, zero-secret browser x402 AuthEntry signing, multi-account switcher, optional WebAuthn Passkey + default Gasless Testnet Ed25519 Smart Account flows, FIPS-204 ML-DSA-65 keygen/signing, and interactive 7-step live Testnet Tour.
- **Live Testnet Verification Suites & CI (`scripts/`, `.github/workflows/ci.yml`):** Automated Phase 1/2/3 live Testnet E2E scripts, `JUDGE.md`, and live GitHub Actions CI.

### Reused Public Open-Source Components & Live Testnet Infrastructure
| Component | Version / Testnet Address | Role & Attribution |
|---|---|---|
| **Stellar Protocol 30 ("Bell") & Soroban SDK** | `soroban-sdk 30.0.0`, `stellar-cli 30.1.0`, `@stellar/stellar-sdk 17.5.0` | Native CAP-84 `MuxedContract` (`W...`) & CAP-87 `ml_dsa_65_verify` host primitives |
| **OpenZeppelin Stellar Accounts** | `v0.8.0` WASM `c514d35e...`, WebAuthn `CC7EKIHQ...`, Ed25519 `CAAVTMCB...` | Canonical Smart Account & signature verifier contracts |
| **OpenZeppelin Smart Account Kit** | `smart-account-kit 0.11.1` *(pre-1.0)* | Optional browser WebAuthn Passkey Smart Account deployment & signing |
| **OpenZeppelin Channels** | `channels.openzeppelin.com/testnet` & `/x402/testnet` | Hosted Testnet gasless relayer & primary x402 facilitator (optional `OZ_API_KEY`; keyless fallback: `testnet.agentsmith.xyz/facilitator`) |
| **x402 Protocol Libraries** | `@x402/core`, `@x402/express`, `@x402/fetch`, `@x402/stellar` `2.35.0` | HTTP `402` payment negotiation middleware and Stellar exact scheme |
| **Noble Post-Quantum** | `@noble/post-quantum 0.8.1` | Browser & Node FIPS-204 ML-DSA-65 key generation and signing |
| **Circle Testnet Stablecoins** | USDC `CBIELTK6...`, EURC `CCUUDM43...` | Official Circle Testnet Stellar Asset Contracts |
| **Live Testnet Oracles** | Reflector CEX `CCYOZJCO...`, Reflector FX `CCSSOHTB...`, RedStone `CBIHT4HV...`, Chainlink Proxy `CBUF6IAD...` | On-chain USD & FX feeds consumed live by `OracleGuard` (`USDC/XLM`: Reflector CEX + RedStone + Chainlink Proxy; `EURC`: Reflector CEX + Reflector FX + Chainlink Proxy) |
| **XOXNO Lending & Soroswap v1** | XOXNO `CCXRWJ6S...`, Soroswap Public `CCJUD55A...`, Canonical Parity `CDE2FCG4...` | Live Testnet lending market and constant-product AMM pools |

---

## Security Model, Policy & Honest Limits

> **Full Security Policy & Vulnerability Disclosure:** See [**`SECURITY.md`**](./SECURITY.md) for complete on-chain security invariants, backend relayer allowlist guarantees, zero-secret x402 signing architecture, and responsible disclosure instructions.

- **Testnet-Only, Unaudited Hackathon Prototype:** Meridian is deployed exclusively on **Stellar Testnet** and all 5 contracts (and both `MeridianDeFiRouter` instances sharing WASM hash `73a0d618...`) are **unaudited** and published under `unverified/` on Stellar Registry. Do not deploy to Mainnet or use with real funds.
- **Least-Privilege & Honest Trust Boundaries:**
  - `MeridianMlDsaVerifier` is stateless, zero-storage, and non-upgradeable. Adding ML-DSA-65 registers a CAP-87 post-quantum signing rule (`3,309-byte` signature inside `5,261-byte` `sigData` incl. `1,952-byte` pubkey) alongside Rule #0 (proving native ML-DSA-65 verification; Rule #0 remains Ed25519 or Passkey `secp256r1` unless removed/replaced).
  - `MeridianDeFiRouter` uses **non-custodial, zero-admin routing**: protocol dependencies are bound immutably in `__constructor`, and XOXNO withdrawals return underlying tokens directly from XOXNO Pool to `owner`.
  - `OracleGuard` has an **admin** address (`configure_asset`, `remove_asset`, `transfer_admin`) to manage live Testnet feed configuration; this is explicitly distinct from zero-admin `MeridianDeFiRouter`.
  - `InvoiceRouter.record_muxed_settlement` is **owner-attested reconciliation** verified against live RPC `getEvents` (Soroban contracts cannot inspect historical SAC transfers directly; tx-hash replay is blocked on-chain via `#5010`).
  - `MeridianAgentPolicy` isolates AI agents to `ContextRuleType::CallContract(USDC_SAC)` with strict `transfer(from == smart_account)` validation, per-tx caps, rolling window budgets, merchant allowlists, inline `update_policy`, and owner-only instant `revoke()`.
  - **Zero-Secret Browser x402 Signing (Raw Secret HTTP Mode Removed):** `POST /api/x402/agent/prepare` builds the unsigned challenge/AuthEntry payload, the browser signs the Ed25519 `AuthDigestPreimage` locally, and `POST /api/x402/agent/pay` submits only `signedTxXdr` or `paymentSignatureHeader`. Any raw secret key field (`agentSecretKey` / `agentSecret`) sent over HTTP is rejected with HTTP `400 secret_not_allowed`.
  - **Relayer, Faucet, HTTP Security Headers & Loopback Hardening:** The Express gasless relayer enforces a strict **15-contract static allowlist (6 Meridian + 9 external) + on-chain OZ Smart Account WASM check**, anti-spoofing, strict HTTP security headers (`Content-Security-Policy` with SHA-256 hashed script and no `'unsafe-inline'` in `script-src`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`), opt-in Express `trust proxy` (`MERIDIAN_TRUST_PROXY`, never blindly trusting raw `x-forwarded-for`), IP rate limiting (`120 req/min` on relayer; stricter `12 req/min` `faucetRateLimiter` + `10s` per-target-contract cooldown + optional `MERIDIAN_FAUCET_TOKEN` on `/api/faucet/*`), SSRF loopback protection on `/api/x402/agent/*`, loopback-only Vite dev/preview binding (`127.0.0.1`), and secret redaction.
- **Pre-1.0 Ecosystem Dependency & Default Onboarding Trade-off:** Default onboarding uses a Gasless Testnet Ed25519 Smart Account whose Testnet session keypair is stored in plaintext in browser `localStorage` (`meridian_testnet_accounts_v2`, Testnet-only, with JSON export/restore in Account Panel & `/recovery`). Optional hardware-backed WebAuthn Passkey accounts use `smart-account-kit@0.11.1` (pre-1.0): Passkey creation and existing-passkey login are verified interactively with a hardware gesture; full manual transaction signing requires an interactive platform biometric/PIN gesture per tx and is not claimed headless-verified.

### Reproducible Code & Security Verification Commands

Reviewers can independently verify every code-level claim locally without trusting self-reported metrics:

```bash
# 1. Verify all 5 Soroban Rust contract test suites & lint cleanliness (baseline: 89 tests, 0 warnings)
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings

# 2. Verify JS backend & regression unit tests (105 tests), web TypeScript strict build & production bundle
npm test
npm run web:typecheck
npm run web:build

# 3. Verify web/src never contains any legacy HTTP agentSecretKey references (expected: 0 matches)
git grep -n "agentSecretKey" -- web/src/

# 4. Verify .env is not tracked and no Stellar S... secret keys are committed in tracked code
git ls-files .env
git grep -nE "S[A-Z2-7]{55}" -- contracts/ server/ web/src/

# 5. Rebuild all 5 contracts fresh from source & verify local WASM SHA-256 hashes live against Stellar Testnet RPC
npm run verify:wasm:build

# 6. Verify SEP-58 deterministic source archive (requires stellar-cli 30.1.0)
stellar contract build archive --dry-run
```
- **Public Testnet AMM Skew & Disclosed Counterparties:** Public Testnet Soroswap `USDC/EURC` (`CDA3ZNR4...`) has severely skewed reserves because Testnet arbitrageurs are absent. Meridian treats this honestly as a **live fail-closed proof** (`#7021 SwapPriceGuardRefused`) via `CDZUMBFK...` and demonstrates passing `swap_and_pay` via `CBYJB3D5...` against an unmodified canonical Soroswap v1 pool seeded at live 3-oracle parity (`CDAVONSW...`, maintained within `OracleGuard` bounds by an on-chain AMM rebalance keeper).
- **Confidential Tokens:** Explicitly **not implemented** in this MVP and listed under Roadmap.

---

## License

Released under the [**MIT License**](./LICENSE) — copyright © 2026 Meridian Contributors. Built in the open for **DoraHacks Stellar Hacks: Full Orbit (December 2026)**.
