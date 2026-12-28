# Meridian — Judge Verification Runbook

Verify every Meridian claim live on **Stellar Testnet (Protocol 30 "Bell")** in three fast paths. Every settlement executes **real Stellar Testnet on-chain transactions** verifiable on Stellar Expert; disclosed Testnet helpers (client invoice payer, treasury USDC faucet, reusable EURC supplier, seeded parity AMM pool, UI-triggered agent payment buttons — no autonomous background LLM — and plaintext `localStorage` session keys with JSON backup/restore) are explicitly documented.

- **Option A (Recommended — 2 minutes, Zero Setup):** [**▶ Live Demo: `https://meridian-stellar.onrender.com/tour`**](https://meridian-stellar.onrender.com/tour) → click **Run Full Golden Path** to verify 7/7 live on-chain txs and live balance reconciliation.
- **Option B (Local Reproducible Verification):** Clone & run locally (`Node.js 22+`), plus optional Rust/Clippy/JS unit tests & live Testnet E2E suites.
- **Option C (60-Second Zero-Setup Spot-Check):** Inspect deployed contracts and finalized baseline transactions directly on Stellar Expert Testnet.

---

## Option A — Recommended 2-Minute Zero-Setup Live Demo

### 1. Run the 7-Step Live Testnet Golden Path

Open **[`https://meridian-stellar.onrender.com/tour`](https://meridian-stellar.onrender.com/tour)** and click **"Run Full Golden Path"** (or run step-by-step). Every step submits real Stellar Testnet transactions and displays clickable Stellar Expert Tx hashes plus a live itemized USDC reconciliation line at completion:

| Step | What Runs Live on Stellar Testnet | Expected Verification |
|---|---|---|
| **1. Gasless Smart Account + Circle Testnet USDC** | Reuses an active Ed25519 Testnet Smart Account (topping up if `< 12 USDC`), or deploys a fresh 0-XLM canonical OZ v0.8.0 Ed25519 Smart Account via `/api/relayer` and funds `15.00` official Circle Testnet USDC (`CBIELTK6...`; if a Passkey or view-only account is connected, deploys a fresh tour account while keeping your saved account intact). | `C...` Smart Account ready with 0 XLM gas; live `15.00 USDC` balance updates from RPC. |
| **2. CAP-84 `MuxedContract` (`W...`) Invoice + Payment + Reconcile** | Calls `InvoiceRouter.create_invoice` (`0.20 USDC`) to mint a **CAP-84 `MuxedContract` (`W...` address — a Protocol 30 address encoding the Smart Account contract ID `C...` plus a 64-bit invoice memo ID)**, triggers a disclosed Testnet client Circle USDC SAC payment (`+0.20 USDC`) to `W...`, detects `to_muxed_id` via RPC `getEvents`, and signs owner-attested `record_muxed_settlement` (`/invoices` also supports manual **Reconcile** & `cancel_invoice`). | Invoice moves `Open` → `Paid` (`+0.20 USDC`) with exact `W...` address, SEP-7 QR, Reconciled ledger, and Stellar Expert Tx links (idempotent on retry). |
| **3. Live 3-Oracle Guard + XOXNO Lending** | Reads live prices from `OracleGuard`, sets a `10.00 USDC` reserve target (`set_buffer`), supplies excess Circle USDC into live XOXNO Lending (Hub 1 Core via Yield Router `CDZUMBFK...`), then withdraws cleanly back to the Smart Account (`0.00` net change). | 3/3 valid within heartbeat; live XOXNO `supply_excess` & `withdraw_yield` Tx hashes finalized. |
| **4. Fail-Closed Skewed Pool + Parity `USDC → EURC` Swap-and-Pay** | Tests `MeridianDeFiRouter.swap_and_pay` via Public Skewed Router (`CDZUMBFK...`, deliberate `#7021` guard demo), then swaps `0.01 USDC → EURC` via Parity Swap Router (`CBYJB3D5...`, same WASM hash `73a0d618...`, unaudited) on the seeded parity Soroswap v1 pool delivering official Circle Testnet EURC to a Testnet supplier. | Public pool refused `#7021 SwapPriceGuardRefused`; parity pool delivers official Circle Testnet EURC (`−0.01 USDC`). |
| **5. x402 Agent Policy + `$0.01` Settle + `$0.02` Refusal** | Installs an expiring policy-bounded Ed25519 agent session key + `MeridianAgentPolicy` (`max_per_tx=$0.015`, `daily=$0.05`), prepares & signs `$0.01` `/api/x402/paid/fx-brief` locally in-browser (`POST /api/x402/agent/prepare` → local Ed25519 signing → `POST /api/x402/agent/pay`; raw secret fields rejected HTTP `400`), and attempts `$0.02` `/yield-brief`. | `$0.01` settles on-chain (`200 OK`, `−0.01 USDC`, 0 policy events, zero secret over HTTP); `$0.02` refused `#4019 PerTxCapExceeded` (`402`). |
| **6. Owner Instant Kill-Switch (`revoke`)** | Owner invokes `MeridianAgentPolicy.revoke()` gaslessly, then the agent retries `$0.01 fx-brief`. | Revoke Tx finalized; subsequent `$0.01` payment refused `#4009 PolicyRevoked`. |
| **7. Protocol 30 ML-DSA-65 Post-Quantum Recovery** | Generates a real FIPS-204 ML-DSA-65 keypair in-browser (`@noble/post-quantum`), registers a CAP-87 `32-byte` `sha256(pk)` signing rule alongside Rule #0 (Ed25519 or Passkey `secp256r1`), and executes a `0.50 USDC` transfer authorized **exclusively** by a **`3,309-byte` raw ML-DSA-65 signature** inside a **`5,261-byte` `sigData` envelope** (`1,952-byte` public key + `3,309-byte` signature, context `meridian-mldsa-v1`). | On-chain `ml_dsa_65_verify` succeeds (`−0.50 USDC`); final balance reconciles exactly (`15.00 + 0.20 − 0.01 − 0.01 − 0.50 = 14.68 USDC` on a fresh account). |

> **Passkey note:** Optional hardware-backed WebAuthn Passkeys (`smart-account-kit@0.11.1`, pre-1.0) on [`/recovery`](https://meridian-stellar.onrender.com/recovery) support interactive Passkey creation and existing-passkey login via hardware/platform gesture. Full manual transaction signing under a Passkey account requires an interactive platform biometric/PIN gesture per transaction and is not claimed headless-verified.

### 2. Inspect Live Proof & In-App Engineering Docs

- **[`https://meridian-stellar.onrender.com/proof`](https://meridian-stellar.onrender.com/proof):** Live Soroban RPC contract ledger inspection, SEP-58 archive metadata, Honest Status Matrix, and baseline proofs.
  - **Honest Registry & Docker Note:** Contracts are self-published under `unverified/meridian-*` on Stellar Registry (unaudited). Because the hosted Render Docker image omits `contracts/` and `target/`, live `/proof` honestly displays **`On-chain (manifest matched · local build not compared)`**. Running locally with compiled `.wasm` artifacts (Option B) or in GitHub Actions CI compares local `.wasm` SHA-256 bytes directly against on-chain hashes (**`Matched local build`**).
- **[`https://meridian-stellar.onrender.com/docs`](https://meridian-stellar.onrender.com/docs):** Standalone 7-chapter engineering docs with interactive architecture diagrams, search, contract-scoped error-code tables (`#4001–#7022`), all 18 core API routes, and honest MVP boundaries.

### Contract Counts Reconciliation (`5` Crates · `6` Deployed Instances · `15`-Contract Relayer Allowlist)

| Count | What It Covers |
|---|---|
| **`5` Contract Crates** | Built in `contracts/` (`soroban-sdk 30.0.0`): `MeridianMlDsaVerifier`, `MeridianAgentPolicy`, `InvoiceRouter`, `OracleGuard`, `MeridianDeFiRouter`. |
| **`6` Deployed Meridian Instances** | `MeridianDeFiRouter` is immutable and zero-admin, so it is deployed twice from the same WASM hash (`73a0d618...`, unaudited): Yield & Public Skewed-Pool `#7021` Guard-Demo Router (`CDZUMBFK...`) + Parity Swap Router (`CBYJB3D5...`). |
| **`15`-Contract Relayer Allowlist** | Backend `server/config.mjs` static allowlist = our **6** deployed Meridian instances + **9** external Stellar Testnet ecosystem contracts (Circle USDC, Circle EURC & Native XLM SACs; OZ WebAuthn & Ed25519 verifiers; XOXNO Controller & Position NFT; Soroswap Public & Canonical Parity Routers), plus dynamic WASM verification for canonical OZ v0.8.0 Smart Accounts (`c514d35e...`). |

---

## Option B — Local Reproducible Verification (Node.js `22+` + Optional Rust/CLI)

### 1. Clone & Boot Locally (Node.js `22+` Only — No Rust or Stellar CLI Required)

```bash
git clone https://github.com/jubayir-hub-69/Meridian.git
cd Meridian

cp .env.example .env
npm install
npm run web:install
npm run dev
```

- **Dev (`npm run dev`):** React UI on loopback **`http://127.0.0.1:3000`** (`http://localhost:3000`), Express API on **`http://127.0.0.1:4020`** (Vite proxies `/api/*` → `:4020`). Open **`http://localhost:3000/tour`** and click **Run Full Golden Path**.
- **Production single-port (`npm run web:build && npm start`):** Built `web/dist` + Express API together on **`http://localhost:4020`**.
- **Environment disclosure (`OZ_API_KEY` optional):** `.env.example` includes all 6 deployed Meridian Testnet instances. To sponsor gasless deploys locally without `OZ_API_KEY`, fund any fresh Testnet keypair via `https://friendbot.stellar.org?addr=<PUBLIC_KEY>` and set `TESTNET_DEPLOYER_SECRET=S...` in `.env`. Without `OZ_API_KEY`, x402 uses the keyless public Testnet facilitator (`https://testnet.agentsmith.xyz/facilitator`), distinct from the `openzeppelin_channels` facilitator used in baseline tx `26110e58...`.
- **Step 2 RPC lag tip:** Public Soroban Testnet RPC replicas occasionally lag 1–2 ledgers behind confirmed transfers; Step 2 polls automatically and is idempotent on retry.

### 2. Full Rust, Unit Test, Security Hygiene & Live Testnet E2E Verification

Requires **Rust stable** (`wasm32v1-none` + `clippy`) and optionally **`stellar-cli 30.1.0`** (compiling contracts locally also enables `Matched local build` `.wasm` comparison on local `/proof`):

```bash
# 1. Rust Soroban workspace tests & Clippy (baseline: 89 passed, 0 Clippy warnings)
cargo test --workspace --locked
cargo clippy --workspace --all-targets --locked -- -D warnings

# 2. Backend & regression JS unit tests (105 passed offline), Web TypeScript typecheck & production Vite bundle
npm test
npm run web:typecheck
npm run web:build

# 3. Rebuild all 5 contracts fresh from source & verify local WASM SHA-256 live against Stellar Testnet RPC
#    (Windows rustc 1.95.0 publish host: 6/6 deployed instances exact match;
#     Linux CI ubuntu-latest: 2/5 cross-OS exact match + 3/5 identical byte size with OS path-separator hash drift)
npm run verify:wasm:build

# 4. SEP-58 reproducible source archive check (stellar-cli 30.1.0; excludes .env)
stellar contract build archive --dry-run

# 5. Zero-secret & hygiene checks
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

### Deployed Protocol 30 Contracts (`5` Crates → `6` Instances, Self-Published under `unverified/` on Registry `CDBL7MNO...`)

| Contract | Stellar Registry Name | Stellar Expert Link |
|---|---|---|
| **MeridianMlDsaVerifier** | `unverified/meridian-mldsa-verifier` | [CBJI2UDU...WX7RYMI](https://stellar.expert/explorer/testnet/contract/CBJI2UDUCRGFBML2O6ACQ46D2SDXKNVRHGJX5OCV4NQN5U257WX7RYMI) |
| **MeridianAgentPolicy** | `unverified/meridian-agent-policy` | [CB36H7NE...KAPGOQ5](https://stellar.expert/explorer/testnet/contract/CB36H7NE3TKMRPZUGEBJ65B2HZWW772I2UTIT7RNFUEM3TWAZKAPGOQ5) |
| **InvoiceRouter** | `unverified/meridian-invoice-router` | [CDBFKNKN...HZICUPH](https://stellar.expert/explorer/testnet/contract/CDBFKNKNJ67WTGQJ6MDD4HFZGIO3HSVTEHYZCR7C334U2XIT2HZICUPH) |
| **OracleGuard** | `unverified/meridian-oracle-guard` | [CASLGWYL...3D36FQA](https://stellar.expert/explorer/testnet/contract/CASLGWYLFW4ENR6CW4TFHHNRVQ76YX4JTF7EH4QV2BKUTTEFY3D36FQA) |
| **MeridianDeFiRouter** *(Yield `/grow` & Public Skewed `#7021` Demo `/pay`)* | `unverified/meridian-defi-router` | [CDZUMBFK...5MGWVU3](https://stellar.expert/explorer/testnet/contract/CDZUMBFKN4UOVQ36TQNEATOY76BOGGJ3MSNGBUXADK6Q7KYJO5MGWVU3) |
| **MeridianDeFiRouter** *(Parity Swap Router `/pay`)* | Same WASM hash `73a0d618...` (unaudited) | [CBYJB3D5...U3OYU6W](https://stellar.expert/explorer/testnet/contract/CBYJB3D5YC6E6YVS2CFQMJN3X66VLM7UM4E7KZINKBTUIZVAUU3OYU6W) |

### Headline Live Finalized Transactions *(Fixed Phase 1–3 Historical Baseline Runs)*

> *Note:* The amounts below (`1.00 USDC` ML-DSA transfer, `5.45 USDC` XOXNO supply, etc.) are from the fixed Phase 1–3 CLI baseline proofs. Interactive Golden Path runs at `/tour` use smaller Testnet amounts (`0.20` invoice, `0.01` swap, `$0.01` x402, `0.50` ML-DSA).
> *Explorer note:* Stellar Expert Testnet occasionally shows a false `"Contract/Transaction not found"` error in browsers when `api.stellar.expert` returns a rate-limit (`429`) response with duplicate CORS headers. Every transaction below can also be verified directly on Stellar's official Testnet Horizon API at `https://horizon-testnet.stellar.org/transactions/<TX_HASH>` (e.g., [`fdd03545...bd90` on Horizon](https://horizon-testnet.stellar.org/transactions/fdd035459f0987253f935a5fdc2a45b38a97612c828e0803a768b025e40bbd90)).

| Verification Target | Proof Summary | Stellar Expert Tx |
|---|---|---|
| **Gasless 0-XLM Smart Account** | Canonical OZ v0.8.0 Smart Account deployed via `oz-channels` | [`4f3e6537...b5fd`](https://stellar.expert/explorer/testnet/tx/4f3e6537e69b724d9e701ac26105f1ab40248dbf23a244643a5ada512ad0b5fd) |
| **Live x402 `$0.01` Settlement** | Paid `/api/x402/paid/fx-brief` from 0-XLM Smart Account via `openzeppelin_channels` (0 policy events) | [`26110e58...dec5`](https://stellar.expert/explorer/testnet/tx/26110e58c60cde322ed7ed4d498d8fafbe219d8d3f7d130fc37f24c16af1dec5) |
| **Instant Agent Kill-Switch** | Owner `MeridianAgentPolicy.revoke()` (subsequent `$0.01` refused `#4009`) | [`16457eca...29d3`](https://stellar.expert/explorer/testnet/tx/16457eca9531dbaff9e3e8c0ba7098c75ee787132e9a9d76edd50ede9f7629d3) |
| **Protocol 30 ML-DSA-65 Transfer** | `1.00` Circle USDC transferred using **only** FIPS-204 ML-DSA-65 (`3,309-byte` raw signature in `5,261-byte` `sigData` incl. `1,952-byte` pubkey; `meridian-mldsa-v1`) | [`fdd03545...bd90`](https://stellar.expert/explorer/testnet/tx/fdd035459f0987253f935a5fdc2a45b38a97612c828e0803a768b025e40bbd90) |
| **CAP-84 `W...` Direct Payment** | Direct Circle USDC transfer to `W...` (`to_muxed_id=1003`) + on-chain reconcile | Pay [`9ed728ec...e483`](https://stellar.expert/explorer/testnet/tx/9ed728ecf1d94da481674fe9c97a06efd925e1e82e6b33e02885af663746e483) · Reconcile [`d7b08a18...9ad`](https://stellar.expert/explorer/testnet/tx/d7b08a1853765ac7afccb2ff8b168cbe42eac89839fc14fc12a4aad32289d9ad) |
| **CAP-84 Atomic `pay_invoice`** | Single-tx SAC transfer with `to_muxed_id=1004` + on-chain receipt | [`9678cc7c...8541`](https://stellar.expert/explorer/testnet/tx/9678cc7c4c21495fa315248b56d904b6cf151c59cec529afcbff3e51b9e98541) |
| **Live XOXNO Yield Round-Trip** | `5.45` Circle USDC supplied to XOXNO Hub 1 Core & cleanly withdrawn to Smart Account | Supply [`4c9d4b72...cd29`](https://stellar.expert/explorer/testnet/tx/4c9d4b72ab994b66f401cb44750c4b656961980288b8bbf782af55993534cd29) · Withdraw [`6f061cfb...68db`](https://stellar.expert/explorer/testnet/tx/6f061cfbcb49bc10758f622fe0c471ba3cb057eea7339fc912db982b194d68db) |
| **Oracle-Guarded `USDC → EURC`** | `0.01 USDC → 0.0092220` Circle EURC delivered to supplier under live 3-oracle floor via Parity Swap Router `CBYJB3D5...` | [`c1bb34df...cdb8`](https://stellar.expert/explorer/testnet/tx/c1bb34df302c60de68eb91dd5ef44f62434facf7c598661748565cf4dc93cdb8) |
