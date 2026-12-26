# Meridian — 5-Minute Judge Verification Runbook

This runbook gives **DoraHacks Stellar Hacks: Full Orbit** judges three fast, transparent ways to verify every claim in Meridian on **live Stellar Testnet (Protocol 30)**. All settlements execute **real Stellar Testnet on-chain transactions** — disclosed Testnet demo helpers (server client invoice payer, treasury USDC faucet, reusable EURC supplier, seeded parity AMM pool, UI-triggered agent payment buttons, fixed baseline proof history, and `localStorage` session keys with JSON backup/restore) are explicitly documented.

- **Option A (~5 min — Minimal Judge Path):** Interactive Live Browser Tour (`/tour`) + In-App Docs (`/docs`) + Live Proof Manifest (`/proof`) — requires only Node.js `22+`
- **Option B (~3–5 min — Full CLI Verification):** Automated Rust contract tests, Clippy, Web build & Live Testnet E2E Suites
- **Option C (~60 sec — Zero-Setup):** Direct Spot-Check on Stellar Expert Testnet

---

## Option A — Minimal 5-Minute Live UI Tour (Recommended)

### 1. Boot the Full-Stack App Locally (Node.js `22+` Only)

```bash
git clone https://github.com/jubayir-hub-69/Meridian.git
cd Meridian

cp .env.example .env
npm install
npm run web:install
npm run dev
```

**Ports:**
- **`npm run dev`**: React UI strictly on loopback **`http://127.0.0.1:3000`** (`http://localhost:3000`); Express API at **`http://127.0.0.1:4020`** (Vite proxies `/api/*` → `:4020`).
- **`npm run web:build && npm start`**: Built React app (`web/dist`) + Express API together on **`http://localhost:4020`**.

> **Environment note (`OZ_API_KEY` is optional):**
> - `.env.example` already includes all 5 live deployed Testnet contract IDs (`unverified/` on Stellar Registry).
> - To sponsor gasless Smart Account deploys locally without an `OZ_API_KEY`, generate any fresh Testnet keypair, fund it via `https://friendbot.stellar.org?addr=<PUBLIC_KEY>`, and set `TESTNET_DEPLOYER_SECRET=S...` in `.env`.
> - **Keyless x402 fallback disclosure:** When `OZ_API_KEY` is omitted, x402 automatically uses the keyless public Testnet facilitator (`https://testnet.agentsmith.xyz/facilitator`), which is a separate Testnet facilitator from the `openzeppelin_channels` facilitator used in the verified baseline proof tx (`26110e58...`).

### 2. Run the 7-Step Live Testnet Golden Path

Open **`http://localhost:3000/tour`** and click **"Run Full Golden Path"** (or advance step-by-step via **"Run Step 1"** / individual step buttons). Every step submits REAL transactions to Stellar Testnet and prints clickable Stellar Expert Tx Hashes:

| Step | What Runs Live on Stellar Testnet | Expected Verification |
|---|---|---|
| **1. Gasless Smart Account + Real Circle USDC** | Reuses your already funded active signing Smart Account (or deploys a fresh 0-XLM canonical OZ v0.8.0 Ed25519 Smart Account via `/api/relayer` and funds it via Friendbot → Horizon SDEX → real Circle USDC `CBIELTK6...`). | `C...` Smart Account deployed/reused gaslessly; live USDC balance updates from RPC. |
| **2. CAP-84 `W...` Invoice + Remote Payment + Reconcile** | Calls `InvoiceRouter.create_invoice`, triggers a disclosed Testnet client Circle USDC SAC payment to the `W...` address (note: external Testnet wallet `W...`/SEP-7 support varies), detects `to_muxed_id` via RPC `getEvents`, and signs owner-attested `record_muxed_settlement` (Soroban contracts cannot inspect historical SAC transfers directly). Open invoices also support on-chain `cancel_invoice` on `/invoices`. | Invoice moves `Open` → `Paid` with exact `W...` address, SEP-7 QR, Reconciled ledger label, and Stellar Expert Tx links (idempotent on retry — zero duplicate paid invoices). |
| **3. Live 3-Oracle Guard + XOXNO Lending** | Reads live prices from `OracleGuard` (admin-configured feeds: `USDC/XLM` Reflector CEX + RedStone + Chainlink Proxy; `EURC` Reflector CEX + Reflector FX + Chainlink Proxy), sets liquid buffer, supplies excess Circle USDC into live XOXNO Lending (Hub 1 Core via immutable zero-admin Yield Router `CDZUMBFK...`; `/grow` also supports custom lend amount & `renew_position`), then withdraws cleanly back to the Smart Account. | 3/3 valid within heartbeat; live XOXNO `supply_excess` & `withdraw_yield` Tx hashes finalized. |
| **4. Fail-Closed Skewed Pool + Parity `USDC → EURC` Swap-and-Pay** | Tests `MeridianDeFiRouter.swap_and_pay` via Public Skewed Router (`CDZUMBFK...`, fails closed `#7021` in live enforcing RPC simulation), then executes via Parity Swap Router (`CBYJB3D5...`, same WASM hash `73a0d618...`, unaudited) on the seeded parity canonical Soroswap v1 pool delivering real Circle EURC to a Testnet supplier. `/pay` displays dynamic per-amount quotes, price impact %, and live pool capacity (`maxUsdcAt250Bps` / `maxUsdcAt500Bps`). | Public pool refused `#7021 SwapPriceGuardRefused` (enforcing simulation); parity pool delivers real Circle EURC on-chain. |
| **5. x402 Agent Policy + Zero-Secret Browser-Signed `$0.01` Settlement + `$0.02` Refusal** | Installs expiring Ed25519 agent rule + `MeridianAgentPolicy` (`max_per_tx=$0.015`, `daily=$0.05`; `/agents` also supports inline `update_policy` limit editing & `remove_context_rule`), prepares & signs `$0.01` `/api/x402/paid/fx-brief` locally in-browser (`POST /api/x402/agent/prepare` → local Ed25519 AuthEntry signing → `POST /api/x402/agent/pay`; raw secret fields rejected HTTP `400`), and attempts `$0.02` `/yield-brief`. | `$0.01` settles on-chain (`200 OK` + live 3-oracle FX data, 0 policy events, zero secret over HTTP); `$0.02` refused `#4019 PerTxCapExceeded` (`402`, zero paidData). |
| **6. Owner Instant Kill-Switch (`revoke`)** | Owner invokes `MeridianAgentPolicy.revoke()` gaslessly, then agent retries `$0.01 fx-brief`. | Revoke Tx finalized; subsequent `$0.01` payment refused `#4009 PolicyRevoked`. |
| **7. Protocol 30 ML-DSA-65 Post-Quantum Recovery** | Generates real FIPS-204 ML-DSA-65 keypair in browser (`@noble/post-quantum`), registers a CAP-87 `sha256(pk)` signing rule alongside Rule #0 on the Smart Account (`/recovery` supports safe rotation confirmation, non-Rule-#0 `remove_context_rule`, and JSON backup/restore), and executes a real `0.50` Circle USDC transfer signed **exclusively** by ML-DSA-65 (`meridian-mldsa-v1`; Phase 1 baseline proof tx `fdd03545...bd90` transferred `1.00` Circle USDC). | On-chain `ml_dsa_65_verify` succeeds; finalized `0.50` Circle USDC transfer Tx link displayed. |

### 3. Quick Troubleshooting
- **Step 2 RPC lag / retry:** Public Soroban Testnet RPC replicas can lag 1–2 ledgers behind a confirmed transfer. Step 2 automatically polls and is idempotent — clicking retry reuses the open invoice without creating duplicate paid invoices. On `/invoices`, open invoices older than the RPC retention window display an explicit `olderThanScanWindow` notice.
- **Account Switching, Passkeys, Backup/Restore & On-Chain Activity:** Creating a second Ed25519 or optional WebAuthn Passkey Smart Account (auto-funded with 15 Testnet USDC) never overwrites or strands your previous account — switch freely via the topbar **Account Switcher** (`Your Saved Accounts`), export/restore JSON backups, and view merged browser + live on-chain `recentTransfers` activity on `/`.

### 4. Inspect Proof & Live Technical Docs

- **`http://localhost:3000/proof`:** Reports honest WASM verification directly against Soroban RPC ledger entries (`Matched local build` ONLY when local `.wasm` artifacts exist and match on-chain; `On-chain (manifest matched · local build not compared)` when local builds are absent), displays SEP-58 `source_sha256`, Honest Status Matrix (explicitly disclosing `OracleGuard` admin role, owner-attested `record_muxed_settlement`, Testnet helper faucets, and fixed baseline proof lists; retired Varial removed), and all session + fixed baseline Tx hashes.
- **`http://localhost:3000/docs`:** Standalone full-width 7-chapter engineering docs with interactive animated architecture diagrams, instant section search, full contract-scoped error-code tables (`#4001–#7022`), 17 core API routes (+ 3 `/api/relayer/faucet/*` aliases), and honest MVP boundaries.

---

## Option B — Full Setup & Automated CLI Verification

Requires **Rust stable** (`wasm32v1-none` + `clippy`) and optionally **`stellar-cli 30.1.0`**:

```bash
# 1. Rust Soroban workspace tests (baseline: 89 passed, 0 failed)
cargo test --workspace

# 2. Rust static lint check (expected: 0 warnings)
cargo clippy --workspace --all-targets -- -D warnings

# 3. Web TypeScript typecheck & production Vite bundle (served together on http://localhost:4020 via `npm start`)
npm run web:typecheck
npm run web:build

# 4. SEP-58 reproducible source archive check (requires stellar-cli 30.1.0; excludes .env via .gitignore)
# Pre-Phase 4 baseline snapshot: 123 files
stellar contract build archive --dry-run

# 5. Independently verify zero legacy HTTP agentSecretKey references in web/src & repo secret hygiene
git grep -n "agentSecretKey" -- web/src/                                                         # expected: 0 matches
git ls-files .env                                                                                # expected: empty
git grep -nE "S[A-Z2-7]{55}" -- contracts/ server/ web/src/                                      # expected: 0 matches

# 6. Live Stellar Testnet End-to-End Suites (requires funded TESTNET_DEPLOYER_SECRET in .env)
npm run e2e:phase1   # ML-DSA-65 PQ Recovery + Zero-Event Agent Policy + negative proofs
npm run e2e:phase2   # CAP-84 W... Invoices + 3-Oracle Guard + XOXNO Yield + Guarded Swap-and-Pay
npm run e2e:phase3   # Full Express server + Relayer 403 check + Live x402 settlement + 0 secret leaks
```

---

## Option C — Zero-Setup 60-Second Stellar Expert Spot-Check

No local install required — verify deployed contracts and finalized live proofs directly on **Stellar Expert Testnet**:

### Deployed Protocol 30 Contracts (All 5 Published under `unverified/` on Stellar Registry `CDBL7MNO...`)

| Contract | Stellar Registry Name | Stellar Expert Link |
|---|---|---|
| **MeridianMlDsaVerifier** | `unverified/meridian-mldsa-verifier` | [CBJI2UDU...WX7RYMI](https://stellar.expert/explorer/testnet/contract/CBJI2UDUCRGFBML2O6ACQ46D2SDXKNVRHGJX5OCV4NQN5U257WX7RYMI) |
| **MeridianAgentPolicy** | `unverified/meridian-agent-policy` | [CB36H7NE...KAPGOQ5](https://stellar.expert/explorer/testnet/contract/CB36H7NE3TKMRPZUGEBJ65B2HZWW772I2UTIT7RNFUEM3TWAZKAPGOQ5) |
| **InvoiceRouter** | `unverified/meridian-invoice-router` | [CDBFKNKN...HZICUPH](https://stellar.expert/explorer/testnet/contract/CDBFKNKNJ67WTGQJ6MDD4HFZGIO3HSVTEHYZCR7C334U2XIT2HZICUPH) |
| **OracleGuard** | `unverified/meridian-oracle-guard` | [CASLGWYL...3D36FQA](https://stellar.expert/explorer/testnet/contract/CASLGWYLFW4ENR6CW4TFHHNRVQ76YX4JTF7EH4QV2BKUTTEFY3D36FQA) |
| **MeridianDeFiRouter** *(Yield `/grow` & Public Skewed `/pay`)* | `unverified/meridian-defi-router` | [CDZUMBFK...5MGWVU3](https://stellar.expert/explorer/testnet/contract/CDZUMBFKN4UOVQ36TQNEATOY76BOGGJ3MSNGBUXADK6Q7KYJO5MGWVU3) |
| **MeridianDeFiRouter** *(Parity Swap Router `/pay`)* | Same WASM hash `73a0d618...` (unaudited) | [CBYJB3D5...U3OYU6W](https://stellar.expert/explorer/testnet/contract/CBYJB3D5YC6E6YVS2CFQMJN3X66VLM7UM4E7KZINKBTUIZVAUU3OYU6W) |

### Headline Live Finalized Transactions

| Verification Target | Proof Summary | Stellar Expert Tx |
|---|---|---|
| **Gasless 0-XLM Smart Account** | Canonical OZ v0.8.0 Smart Account deployed via `oz-channels` | [`4f3e6537...b5fd`](https://stellar.expert/explorer/testnet/tx/4f3e6537e69b724d9e701ac26105f1ab40248dbf23a244643a5ada512ad0b5fd) |
| **Live x402 `$0.01` Settlement** | Paid `/api/x402/paid/fx-brief` from 0-XLM Smart Account via `openzeppelin_channels` (0 policy events) | [`26110e58...dec5`](https://stellar.expert/explorer/testnet/tx/26110e58c60cde322ed7ed4d498d8fafbe219d8d3f7d130fc37f24c16af1dec5) |
| **Instant Agent Kill-Switch** | Owner `MeridianAgentPolicy.revoke()` (subsequent `$0.01` refused `#4009`) | [`16457eca...29d3`](https://stellar.expert/explorer/testnet/tx/16457eca9531dbaff9e3e8c0ba7098c75ee787132e9a9d76edd50ede9f7629d3) |
| **Protocol 30 ML-DSA-65 Transfer** | 1 Circle USDC transferred using **only** FIPS-204 ML-DSA-65 (`meridian-mldsa-v1`, 5,261B `sigData`) | [`fdd03545...bd90`](https://stellar.expert/explorer/testnet/tx/fdd035459f0987253f935a5fdc2a45b38a97612c828e0803a768b025e40bbd90) |
| **CAP-84 `W...` Direct Payment** | Direct Circle USDC transfer to `W...` (`to_muxed_id=1003`) + on-chain reconcile | Pay [`9ed728ec...e483`](https://stellar.expert/explorer/testnet/tx/9ed728ecf1d94da481674fe9c97a06efd925e1e82e6b33e02885af663746e483) · Reconcile [`d7b08a18...9ad`](https://stellar.expert/explorer/testnet/tx/d7b08a1853765ac7afccb2ff8b168cbe42eac89839fc14fc12a4aad32289d9ad) |
| **CAP-84 Atomic `pay_invoice`** | Single-tx SAC transfer with `to_muxed_id=1004` + on-chain receipt | [`9678cc7c...8541`](https://stellar.expert/explorer/testnet/tx/9678cc7c4c21495fa315248b56d904b6cf151c59cec529afcbff3e51b9e98541) |
| **Live XOXNO Yield Round-Trip** | `5.45` Circle USDC supplied to XOXNO Hub 1 Core & cleanly withdrawn to Smart Account | Supply [`4c9d4b72...cd29`](https://stellar.expert/explorer/testnet/tx/4c9d4b72ab994b66f401cb44750c4b656961980288b8bbf782af55993534cd29) · Withdraw [`6f061cfb...68db`](https://stellar.expert/explorer/testnet/tx/6f061cfbcb49bc10758f622fe0c471ba3cb057eea7339fc912db982b194d68db) |
| **Oracle-Guarded `USDC → EURC`** | `0.01 USDC → 0.0092220 REAL Circle EURC` delivered to supplier under live 3-oracle floor via Parity Swap Router `CBYJB3D5...` | [`c1bb34df...cdb8`](https://stellar.expert/explorer/testnet/tx/c1bb34df302c60de68eb91dd5ef44f62434facf7c598661748565cf4dc93cdb8) |
