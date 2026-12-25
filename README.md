# Meridian — The Stellar Money Account

> **Zero-XLM Passkey Smart Account on Stellar Protocol 30 ("Bell") for cross-border freelancers & small businesses: Receive via CAP-84 `W...` invoices, Protect with FIPS-204 ML-DSA-65 post-quantum recovery & fail-closed 3-oracle guards, Grow idle Circle USDC on live XOXNO Lending, Pay suppliers in Circle EURC, and delegate bounded x402 autonomous AI agents — with ZERO mocks.**

[![Stellar Protocol 30](https://img.shields.io/badge/Stellar-Protocol%2030%20%22Bell%22-1E3A8A)](https://stellar.org)
[![Network](https://img.shields.io/badge/Network-Stellar%20Testnet%20(Live)-059669)](https://stellar.expert/explorer/testnet)
[![Soroban SDK](https://img.shields.io/badge/soroban--sdk-30.0.0-0F172A)](https://github.com/stellar/rs-soroban-sdk)
[![Contract Tests](https://img.shields.io/badge/cargo%20test-89%20passed%20%7C%200%20clippy%20warnings-059669)](#code-quality--reproducibility)
[![Zero Mocks](https://img.shields.io/badge/Data%20Policy-100%25%20Live%20On--Chain%20%7C%20Zero%20Mocks-1E3A8A)](#verified-live-stellar-testnet-proofs)
[![Security Policy](https://img.shields.io/badge/Security-SECURITY.md-0F172A)](./SECURITY.md)
[![License: MIT](https://img.shields.io/badge/License-MIT-059669)](./LICENSE)

**Quick Links:** [5-Minute Judge Runbook (`JUDGE.md`)](./JUDGE.md) · [Live In-App Docs (`/docs`)](./web/src/pages/DocsPage.tsx) · [Security Policy (`SECURITY.md`)](./SECURITY.md) · [MIT License (`LICENSE`)](./LICENSE) · [CI Workflow](.github/workflows/ci.yml)

---

## What Meridian Solves (The Golden Path)

Global freelancers, agencies, and small internet businesses billing in **Circle USDC** face five fragmented failures on crypto rails: seed phrases and XLM gas friction, un-reconciled client transfers, idle balances or blind AMM swaps into illiquid/skewed pools, runaway AI agent wallets with full key authority, and long-horizon cryptographic risk to recovery keys.

Meridian unifies all of this behind **one canonical OpenZeppelin v0.8.0 Smart Account (`C...`)** on **Stellar Protocol 30** using four plain-language verbs plus autonomous agent delegation and post-quantum recovery:

1. **Receive (`InvoiceRouter` — CAP-84 `W...`):** Generate an on-chain invoice with a unique Protocol 30 CAP-84 `W...` muxed contract address and scannable SEP-7 QR code. Clients pay directly with Circle USDC from any wallet (detected automatically via live RPC `getEvents` `to_muxed_id` and reconciled on-chain with replay protection) or atomically via `pay_invoice`.
2. **Protect (`OracleGuard` + `MeridianMlDsaVerifier` — CAP-87):** Every yield deployment and FX swap is gated on-chain by a fail-closed **3-oracle median & spread guard** (Reflector CEX/FX + RedStone + Chainlink). Account recovery is protected by native Protocol 30 **FIPS-204 ML-DSA-65** post-quantum signatures (`meridian-mldsa-v1` domain context).
3. **Grow (`MeridianDeFiRouter` → XOXNO Lending):** Keep a user-configured operating liquidity buffer in the Smart Account and sweep only idle Circle USDC surplus into live **XOXNO Lending (Hub 1 Core)** through an immutable, zero-admin router — with 1-click partial or full clean withdrawal directly back to the Smart Account.
4. **Pay (`MeridianDeFiRouter` → Soroswap + `OracleGuard`):** Swap Circle USDC → Circle EURC and deliver EURC directly to a supplier in one atomic transaction, with a **3-layer fail-closed oracle floor** that refuses distorted AMM pools on-chain (`#7021 SwapPriceGuardRefused`).
5. **Delegate (`MeridianAgentPolicy` → Live `@x402/stellar`):** Attach an expiring, scoped Ed25519 agent session key bound to `MeridianAgentPolicy` (`max_per_tx`, rolling `daily_limit`, merchant allowlist, instant owner `revoke()`). Emits **ZERO** contract events inside `enforce()` so public `@x402/stellar` facilitators settle real HTTP `402` machine payments directly from a 0-XLM Smart Account.

---

## Judging Criteria Mapping (DoraHacks Stellar Hacks: Full Orbit)

| Criterion | Weight | How Meridian Delivers (Verified Live on Testnet) |
|---|---|---|
| **Working Product** | **30%** | Full-stack live Stellar Testnet product: 5 deployed & Stellar Registry-published Protocol 30 contracts, 16-route Express backend (dual-mode gasless relayer, live RPC/Horizon/XOXNO indexer, live x402 paid API server & agent buyer, zero-CAPTCHA Friendbot→SDEX Circle USDC faucet), and responsive React 19 UI with a 1-click **5-Minute Live Testnet Tour (`/tour`)** executing all 7 on-chain proofs live. |
| **Innovation** | **25%** | Four Protocol 30 engineering breakthroughs: (1) **Zero-event `MeridianAgentPolicy`** solving `@x402/stellar`'s strict single-event facilitator rejection of stock OZ `SpendingLimitPolicy` & CAP-71; (2) **Protocol 30 CAP-84 `W...` muxed contracts** constructed on-chain via XDR + live RPC `to_muxed_id` reconciliation; (3) **3-Oracle Fail-Closed Guard** (Reflector + RedStone + Chainlink) refusing skewed Testnet AMM pools (`#7021`); (4) **Protocol 30 CAP-87 FIPS-204 ML-DSA-65** Smart Account recovery via 32-byte `sha256(pk)` commitment (`#4100–4102`). |
| **Market Fit** | **25%** | Built for real cross-border freelancers and internet-native SMBs billing in Circle USDC and paying suppliers in Circle EURC: zero XLM gas required, passkey onboarding, clean 4-verb UX (`Receive / Grow / Pay / Agents`), scannable SEP-7 invoices, plain-language beginner screens paired with verifiable on-chain proofs. |
| **Code Quality** | **20%** | Clean 5-crate Rust workspace on `soroban-sdk 30.0.0` (`89/89` unit & integration tests passing, `0` Clippy warnings under `-D warnings`), immutable zero-admin custody in `MeridianDeFiRouter`, 15-contract allowlist + WASM verification in the relayer, `0` leaked secrets audited across 23 HTTP responses, SEP-58 reproducible source archive, GitHub Actions CI, and comprehensive live `/docs`. |

---

## Architecture

```text
+-----------------------------------------------------------------------------------+
|  Meridian Web App (React 19 + TypeScript + Tailwind CSS v4, http://localhost:3000)|
|  Overview | /tour (5-Min Live Runner) | /invoices | /grow | /pay | /agents |      |
|  /recovery (Passkey + ML-DSA-65) | /proof (Live Manifest) | /docs (In-App Docs)   |
+-----------------------------------------+-----------------------------------------+
                                          | REST (/api/*) + Browser Signing
                                          | (@stellar/stellar-sdk, smart-account-kit,
                                          |  @noble/post-quantum ML-DSA-65, Varial)
                                          v
+-----------------------------------------------------------------------------------+
|  Meridian Unified Express Backend (server/index.mjs — 16 Live API Routes)         |
|  - Gasless Relayer (/api/relayer*): 15-contract allowlist + OZ WASM check         |
|    Primary: OZ Channels (optional OZ_API_KEY) | Fallback: Server Fee-Sponsor      |
|  - Live Indexer (/api/health, /account, /invoices, /oracles, /agents, /proof)     |
|  - Live x402 Server & Agent (/api/x402/*): @x402/express + @x402/stellar v2       |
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
|   | Signers: Passkey (WebAuthn) | Ed25519 | ML-DSA-65 (CAP-87) | Agent Key    |   |
|   +----+-------------------+------------------+------------------+------------+   |
|        |                   |                  |                  |                |
|        v                   v                  v                  v                |
|  [1] MeridianMlDsa   [2] MeridianAgent  [3] InvoiceRouter  [5] MeridianDeFiRouter |
|      Verifier            Policy             (CAP-84 W...)      (Zero-Admin)       |
|      ml_dsa_65_verify    0-event enforce    create/pay/        set_buffer,        |
|      meridian-mldsa-v1   per-tx/daily/      reconcile          supply_excess,     |
|                          allowlist/revoke   to_muxed_id        withdraw_yield,    |
|                                                                swap_and_pay       |
|                                                                     |             |
|                                                                     v             |
|                                                            [4] OracleGuard        |
|                                                                3-Oracle Median &  |
|                                                                Spread Fail-Closed |
|                                                                     |             |
|  External Live Testnet Protocols (ZERO MOCKS):                      v             |
|  - Circle USDC SAC (CBIELTK6...) & Circle EURC SAC (CCUUDM43...)                  |
|  - Reflector CEX (CCYOZJCO...) | Reflector FX (CCSSOHTB...)                       |
|  - RedStone MultiFeed (CBIHT4HV...) | Chainlink Proxy (CBUF6IAD...)               |
|  - XOXNO Lending Hub 1 Core (CCXRWJ6S...) & Position NFT (CDVN5JU6...)            |
|  - Soroswap v1 Public (CCJUD55A...) & Parity-Seeded (CDE2FCG4...)                 |
|  - OpenZeppelin Channels x402 Facilitator (channels.openzeppelin.com/x402/testnet)|
+-----------------------------------------------------------------------------------+
```

---

## Deployed Protocol 30 Smart Contracts (Stellar Testnet)

All 5 custom Meridian contracts are built on `soroban-sdk 30.0.0` (`wasm32v1-none`), optimized with `stellar contract build --optimize`, deployed to live Stellar Testnet, and **both registered and WASM-published (`v0.1.0`)** on the live Stellar Registry (`CDBL7MNO7UI5OAAIC67UIWKQ4P3S6RVQSFCQXUHUW6TOFCXSYRPNHY4S`).

- **SEP-58 Reproducible Source Archive (`stellar contract build archive --dry-run`):** `123` files (`.gitignore` honored, `.env` excluded) · `source_sha256`: `38f7720c1d97cbf8692ff8ee944dc25f5b21ab8bfbc4d4cce1218605f95cb96b`

| Contract | Testnet Contract ID | Stellar Registry (`unverified/`) | Optimized WASM (Size & SHA-256) | Error Codes |
|---|---|---|---|---|
| **MeridianMlDsaVerifier** | [`CBJI2UDU...WX7RYMI`](https://stellar.expert/explorer/testnet/contract/CBJI2UDUCRGFBML2O6ACQ46D2SDXKNVRHGJX5OCV4NQN5U257WX7RYMI) (`CBJI2UDUCRGFBML2O6ACQ46D2SDXKNVRHGJX5OCV4NQN5U257WX7RYMI`) | `unverified/meridian-mldsa-verifier` | `3,310 B` · `993ca9eac07b3599a78da2a6ba720996e3c3b8db36887612cf30f1673dbfe4ca` | `#4100–#4102` |
| **MeridianAgentPolicy** | [`CB36H7NE...KAPGOQ5`](https://stellar.expert/explorer/testnet/contract/CB36H7NE3TKMRPZUGEBJ65B2HZWW772I2UTIT7RNFUEM3TWAZKAPGOQ5) (`CB36H7NE3TKMRPZUGEBJ65B2HZWW772I2UTIT7RNFUEM3TWAZKAPGOQ5`) | `unverified/meridian-agent-policy` | `21,380 B` · `fef50e79f4fe4fd15b18f3bf605d4a8ad2191ebb04012574828dfdca3343d89d` | `#4001–#4021` |
| **InvoiceRouter** | [`CDBFKNKN...HZICUPH`](https://stellar.expert/explorer/testnet/contract/CDBFKNKNJ67WTGQJ6MDD4HFZGIO3HSVTEHYZCR7C334U2XIT2HZICUPH) (`CDBFKNKNJ67WTGQJ6MDD4HFZGIO3HSVTEHYZCR7C334U2XIT2HZICUPH`) | `unverified/meridian-invoice-router` | `16,610 B` · `9b96b7feaf2e61808020cbdc3dbdcfcbb388c44938e32fb5ca0d9b117afe99fe` | `#5001–#5012` |
| **OracleGuard** | [`CASLGWYL...3D36FQA`](https://stellar.expert/explorer/testnet/contract/CASLGWYLFW4ENR6CW4TFHHNRVQ76YX4JTF7EH4QV2BKUTTEFY3D36FQA) (`CASLGWYLFW4ENR6CW4TFHHNRVQ76YX4JTF7EH4QV2BKUTTEFY3D36FQA`) | `unverified/meridian-oracle-guard` | `28,805 B` · `52e27dd427e48c71a5bbc974f60ec3ba37f863b9869f8b8b94949235f3069fff` | `#5001–#5014` |
| **MeridianDeFiRouter** *(Public Soroswap)* | [`CDZUMBFK...5MGWVU3`](https://stellar.expert/explorer/testnet/contract/CDZUMBFKN4UOVQ36TQNEATOY76BOGGJ3MSNGBUXADK6Q7KYJO5MGWVU3) (`CDZUMBFKN4UOVQ36TQNEATOY76BOGGJ3MSNGBUXADK6Q7KYJO5MGWVU3`) | `unverified/meridian-defi-router` | `22,349 B` · `73a0d61897c39f6141fd4aa0cd33b69298d5e7c726bbbafdc50260f0d4803d9f` | `#7001–#7022` |
| **MeridianDeFiRouter** *(Parity Pool Instance)* | [`CBYJB3D5...U3OYU6W`](https://stellar.expert/explorer/testnet/contract/CBYJB3D5YC6E6YVS2CFQMJN3X66VLM7UM4E7KZINKBTUIZVAUU3OYU6W) (`CBYJB3D5YC6E6YVS2CFQMJN3X66VLM7UM4E7KZINKBTUIZVAUU3OYU6W`) | Same audited WASM (`73a0d618...`) | Wired to parity canonical Soroswap v1 router `CDE2FCG4...` + live `OracleGuard` | `#7001–#7022` |

> **Why two `MeridianDeFiRouter` instances?** Because `MeridianDeFiRouter` is intentionally **zero-admin and immutable** (its `soroswap_router` cannot be swapped after deployment). The primary registry instance (`CDZUMBFK...`) is wired to the public Testnet Soroswap Router (`CCJUD55A...`) where the public `USDC/EURC` pool (`CDA3ZNR4...`) is severely skewed — proving live fail-closed refusal (`#7021 SwapPriceGuardRefused`). The second instance (`CBYJB3D5...`) uses the exact same audited WASM (`73a0d618...`) and live `OracleGuard` (`CASLGWYL...`) wired to an unmodified canonical Soroswap v1 router (`CDE2FCG4...`) with a `USDC/EURC` pool (`CDAVONSW...`) seeded with real Circle USDC + real Circle EURC at exact live 3-oracle parity — proving live end-to-end passing `swap_and_pay`.

---

## Verified Live Stellar Testnet Proofs

Every MVP claim is backed by real, finalized Stellar Testnet (Protocol 30) transactions verifiable directly on Stellar Expert:

### Phase 1 — Post-Quantum ML-DSA-65 Recovery & Zero-Event Agent Policy
Baseline OZ v0.8.0 Smart Account: [`CDORIYOAIPZIN5NCKCXQQ7SI7PGKKBYHFLF4KHT2O4YIMBPA62PMSPY6`](https://stellar.expert/explorer/testnet/contract/CDORIYOAIPZIN5NCKCXQQ7SI7PGKKBYHFLF4KHT2O4YIMBPA62PMSPY6)

| Proof Claim | Result | Stellar Expert Testnet Tx |
|---|---|---|
| Deploy canonical OZ v0.8.0 Smart Account | Finalized | [`671dd5ad...ea1b`](https://stellar.expert/explorer/testnet/tx/671dd5add418c730aa77ae9295b7cdb3d5cb92d031b402452ed91fbcde71ea1b) |
| Register FIPS-204 ML-DSA-65 PQ Recovery signer (`sha256(pk)` commitment, Rule 1) | Finalized | [`ea17ed07...6869`](https://stellar.expert/explorer/testnet/tx/ea17ed07680970c888f25e67b4ac98a5b06eb90264cf8e1e6a4f452f86c16869) |
| **1 Circle USDC transfer authorized ONLY by Protocol 30 ML-DSA-65** (`meridian-mldsa-v1`, 5,261B `sigData`) | Finalized | [`fdd03545...bd90`](https://stellar.expert/explorer/testnet/tx/fdd035459f0987253f935a5fdc2a45b38a97612c828e0803a768b025e40bbd90) |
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
| Live 3-Oracle Guard (`OracleGuard.inspect_asset` / `assert_price` on `CASLGWYL...`) | 3/3 Healthy | USDC `$0.999700` (0 bps spread: Reflector CEX + RedStone + Chainlink), XLM `$0.120811` (15 bps), EURC `$1.069500` (16 bps: Reflector CEX + Reflector FX + Chainlink) |
| Set Smart Account liquid buffer (`10.00 USDC`) via `MeridianDeFiRouter.set_buffer` | Finalized | [`631b3558...4c6b`](https://stellar.expert/explorer/testnet/tx/631b3558040bd6ad133d07768573f0b7cab09fe3fe3ce6841c2fec47fad4c6b) |
| **Live XOXNO Lending `supply_excess` (5.45 Circle USDC, Hub 1 Core, `account_id=364`, oracle-checked)** | Finalized | [`4c9d4b72...cd29`](https://stellar.expert/explorer/testnet/tx/4c9d4b72ab994b66f401cb44750c4b656961980288b8bbf782af55993534cd29) |
| **Live XOXNO Lending `withdraw_yield` (full clean exit, 5.45 Circle USDC returned, NFT burned)** | Finalized | [`6f061cfb...68db`](https://stellar.expert/explorer/testnet/tx/6f061cfbcb49bc10758f622fe0c471ba3cb057eea7339fc912db982b194d68db) |
| Fail-closed skewed public Soroswap `USDC/EURC` pool (`CDA3ZNR4...`) | Refused | On-chain refusal `#7021 SwapPriceGuardRefused` before pulling payer funds |
| Seed unmodified canonical Soroswap v1 `USDC/EURC` pool (`CDAVONSW...`) at exact live 3-oracle parity | Finalized | [`fcf86ca0...4f7e`](https://stellar.expert/explorer/testnet/tx/fcf86ca080d9340f4f8ffcc49bdf3aacf92ebcb3b2e29387e0dbaa6b946b4f7e) |
| **Live Oracle-Guarded `swap_and_pay` (0.0100000 Circle USDC → 0.0092220 Circle EURC to supplier)** | Finalized | [`c1bb34df...cdb8`](https://stellar.expert/explorer/testnet/tx/c1bb34df302c60de68eb91dd5ef44f62434facf7c598661748565cf4dc93cdb8) |

### Phase 3 — Gasless Relayer & Live x402 Paid API Settled From a 0-XLM Smart Account
Baseline 0-XLM OZ v0.8.0 Smart Account: [`CACWE7T4N2BC65IZJWWDFBPSZOI5QZW3K5LDLZEDBAAWIUOSTGJ7VSOU`](https://stellar.expert/explorer/testnet/contract/CACWE7T4N2BC65IZJWWDFBPSZOI5QZW3K5LDLZEDBAAWIUOSTGJ7VSOU)

| Proof Claim | Result | Stellar Expert Testnet Tx |
|---|---|---|
| **Gasless Smart Account deploy (`oz-channels`, 0 XLM)** | Finalized | [`4f3e6537...b5fd`](https://stellar.expert/explorer/testnet/tx/4f3e6537e69b724d9e701ac26105f1ab40248dbf23a244643a5ada512ad0b5fd) |
| Zero-CAPTCHA Testnet Faucet (Horizon SDEX XLM → 5 REAL Circle USDC → Smart Account) | Finalized | Swap [`35ec146b...757b`](https://stellar.expert/explorer/testnet/tx/35ec146bebc53c088533826f61154526faf3a38e90460aa591403a49c0e1757b) · Transfer [`c12210d5...0607`](https://stellar.expert/explorer/testnet/tx/c12210d5468a6da03a9829a88ddea26d297e67d0a0a9aa416d33fa46a01a0607) |
| Gasless install Agent Session Rule #1 + `MeridianAgentPolicy` (`maxPerTx=$0.015`, `daily=$0.05`) | Finalized | [`ae20154f...2bf1`](https://stellar.expert/explorer/testnet/tx/ae20154fa0e5e87600290d835c2f5183a530d245e0fbbd61b740f08b147a2bf1) |
| **CROWN JEWEL: Live x402 `$0.01 fx-brief` settled from 0-XLM Smart Account via `openzeppelin_channels`** (`spentInPeriod=0.01 USDC`, `receipts=1`, 0 policy events) | Finalized | [`26110e58...dec5`](https://stellar.expert/explorer/testnet/tx/26110e58c60cde322ed7ed4d498d8fafbe219d8d3f7d130fc37f24c16af1dec5) |
| Over-cap x402 `$0.02 yield-brief` (exceeds `$0.015` cap) | Refused (402) | Refused `#4019 PerTxCapExceeded` (zero paidData); also rejected remotely by live `openzeppelin_channels` facilitator when `bypassClientSimCheck: true` |
| Gasless owner kill-switch `MeridianAgentPolicy.revoke()` + post-revoke refusal | Finalized | [`16457eca...29d3`](https://stellar.expert/explorer/testnet/tx/16457eca9531dbaff9e3e8c0ba7098c75ee787132e9a9d76edd50ede9f7629d3) · Post-revoke `$0.01 fx-brief` refused `#4009 PolicyRevoked` |
| Create CAP-84 Invoice `#1006` + Remote Client direct `W...` payment matched via RPC `getEvents` | Finalized | Invoice [`e746d086...2d3a`](https://stellar.expert/explorer/testnet/tx/e746d086094c436b04735ea7fb860430cd7fc6331cf368c4f1b576bdc3e22d3a) · Payment [`ac7fd83f...4311`](https://stellar.expert/explorer/testnet/tx/ac7fd83f02561e35c3ff968ba4c29fdc1a421d72a00f5ff5d237982128b44311) |
| Relayer rogue-contract defense & secret leak scan | Passed | Rogue contract `CAOGINIU...` blocked HTTP `403 UNAUTHORIZED`; `0` secret leaks across 23 live HTTP responses |

---

## Honest Feature Status Matrix

Meridian follows a strict zero-overclaim policy. Every feature is explicitly classified as **Working on Testnet** or **Roadmap (Not Shipped in MVP)**:

| Capability | Status | Details & Evidence |
|---|---|---|
| Canonical OZ v0.8.0 Smart Account (`0 XLM`, Passkey WebAuthn + Testnet Ed25519 tour mode) | **Working on Testnet** | Live gasless deploy & execution via `/api/relayer`, verified on Stellar Expert |
| Protocol 30 CAP-87 FIPS-204 ML-DSA-65 Post-Quantum Recovery (`MeridianMlDsaVerifier`) | **Working on Testnet** | Deployed `CBJI2UDU...`, live 1 USDC ML-DSA-only transfer finalized |
| x402-Compatible Zero-Event Agent Spending Policy (`MeridianAgentPolicy`) | **Working on Testnet** | Deployed `CB36H7NE...`, live `$0.01` x402 settlement via OZ Channels + `#4019` / `#4017` / `#4009` refusals |
| Live x402 Paid API Server & Smart Account Buyer (`@x402/express` + `@x402/stellar`) | **Working on Testnet** | `/api/x402/paid/fx-brief` (`$0.01`) & `/yield-brief` (`$0.02`) backed by live Testnet data |
| Protocol 30 CAP-84 `W...` Muxed Invoices & RPC `to_muxed_id` Reconciliation (`InvoiceRouter`) | **Working on Testnet** | Deployed `CDBFKNKN...`, both Rail 1 (direct `W...` + reconcile) & Rail 2 (atomic `pay_invoice`), SEP-7 QR |
| Fail-Closed 3-Oracle Price & Swap Guard (`OracleGuard`: Reflector + RedStone + Chainlink) | **Working on Testnet** | Deployed `CASLGWYL...`, live 3/3 fresh medians for USDC, XLM, EURC |
| Zero-Admin XOXNO Lending Circle-USDC Yield Buffer (`MeridianDeFiRouter`) | **Working on Testnet** | Deployed `CDZUMBFK...`, live supply & full clean withdraw on XOXNO Hub 1 Core |
| Oracle-Guarded `USDC → EURC` Swap-and-Pay (`MeridianDeFiRouter` → Soroswap v1) | **Working on Testnet** | Skewed public pool refused (`#7021`); parity-seeded canonical Soroswap v1 pool executes live EURC payout |
| Optional Varial Wallet Browser Detection (`@stellar/varial-sdk`) | **Working on Testnet** | Graceful browser extension detection & public-key read when installed |
| **Responsive Fintech UI & Theme System** | **Working on Testnet** | 9 routes (`/`, `/tour`, `/invoices`, `/grow`, `/pay`, `/agents`, `/recovery`, `/proof`, `/docs`), animated **Light / Dark / System** switcher with FOUC prevention & forced-light QR codes, 0px overflow across Mobile (`390px`), Tablet (`768px`), and Desktop (`1440px`) |
| **Confidential Tokens / Privacy-Preserving Balances** | **Roadmap (Not Shipped)** | Explicitly excluded from Testnet MVP; planned once Protocol-level confidential token primitives stabilize on Stellar |
| **Circle CCTP Cross-Chain USDC Bridging** | **Roadmap (Not Shipped)** | Planned for multi-chain freelancer settlement inflows; not built in MVP |
| **SEP-24 / Fiat Anchor Off-Ramps (Bank / Mobile Money)** | **Roadmap (Not Shipped)** | Planned for local fiat cash-out; not built in MVP |
| **Automated Recurring / Scheduled Payroll & Yield Sweeps** | **Roadmap (Not Shipped)** | Yield sweeps and payouts are currently explicit owner-authorized transactions |
| **Mainnet Deployment & Independent Security Audit** | **Roadmap (Not Shipped)** | Testnet hackathon prototype only; requires formal third-party audit before Mainnet |

---

## How to Run Locally

### Prerequisites
- **Node.js `22+`** (verified on Node `24.15.0`) & `npm`
- **Rust stable** + `wasm32v1-none` target + `clippy` (for running contract unit tests & builds)
- Optional: **`stellar-cli 30.1.0`** (only needed if re-running `stellar contract build --optimize` or SEP-58 archive checks)

### 1. Clone, Configure & Install

```bash
git clone <your-repo-url> meridian
cd meridian

# Copy environment template (already pre-filled with all live Testnet contract IDs!)
cp .env.example .env

# Install root backend / E2E dependencies and web frontend dependencies
npm install
npm run web:install
```

> **Note on `.env` secrets (`OZ_API_KEY` is optional!):**
> - All 5 deployed Meridian contract IDs, Circle USDC/EURC SACs, live Testnet oracles, XOXNO, and Soroswap addresses default directly inside `server/config.mjs` (and `.env.example`), so you do **not** need to redeploy contracts.
> - **`OZ_API_KEY` is strictly optional:** When `OZ_API_KEY` is omitted, x402 automatically uses the keyless public Testnet facilitator (`https://testnet.agentsmith.xyz/facilitator`), and the gasless relayer uses the server fee-sponsor (`TESTNET_DEPLOYER_SECRET`).
> - To enable server-side gasless sponsorship without an OpenZeppelin Channels key, generate any fresh Testnet keypair, fund it via `https://friendbot.stellar.org?addr=<PUBLIC_KEY>`, and set `TESTNET_DEPLOYER_SECRET=S...` in your local `.env` (`.env` is gitignored).
> - To pre-stock deep Testnet reserves across the relayer/faucet treasury, remote invoice payer, EURC supplier/AMM keeper, and x402 merchant (`1,500–2,500+` real Circle Testnet USDC & `18,000–28,000+` XLM each), run `npm run reserves:fund`. To rebalance or deepen the canonical parity `USDC/EURC` pool (`CDAVONSW...`) from any Stellar Testnet wallet holding Circle EURC/USDC, optionally set `LIQUIDITY_PROVIDER_SECRET=S...` in `.env` and run `npm run pool:topup`.

### 2. Verify Contracts & Launch the Full-Stack App

```bash
# Run all 89 Rust Soroban contract tests + Clippy (0 warnings)
npm run contracts:test
cargo clippy --workspace --all-targets -- -D warnings

# Launch unified Express backend + Vite React frontend together
npm run dev
```

Open **`http://localhost:3000`** in your browser:
- Click **`Verify in 5 Min`** (`/tour`) to execute the live 7-step Testnet Golden Path in one click.
- Browse **`Docs`** (`/docs`) for the complete interactive technical reference (architecture, all 5 contracts, full error-code tables, API spec, and security model).
- Open **`Proof`** (`/proof`) to inspect live on-chain WASM verification (`5/5`) and clickable Stellar Expert transaction proofs.

### 3. Production Build & Automated CLI E2E Verification

```bash
# Typecheck and build the production React bundle (served automatically by `npm start` on http://127.0.0.1:4020)
npm run web:typecheck
npm run web:build
npm start

# Run automated live Stellar Testnet E2E verification scripts (ZERO mocks)
npm run e2e:phase1   # ML-DSA-65 PQ Recovery + Zero-Event MeridianAgentPolicy
npm run e2e:phase2   # CAP-84 W... Invoices + 3-Oracle Guard + XOXNO Yield + Guarded Swap-and-Pay
npm run e2e:phase3   # Full 16-route Express Backend + Gasless Relayer + Live x402 Settlement

# Verify SEP-58 reproducible source archive (requires stellar-cli 30.1.0)
stellar contract build archive --dry-run
```

---

## Built During Stellar Hacks: Full Orbit (14–29 Dec 2026) vs Reused Public Components

### Original Work Built for Full Orbit
- **5 Custom Protocol 30 Soroban Contracts (`contracts/`):** `MeridianMlDsaVerifier`, `MeridianAgentPolicy`, `InvoiceRouter`, `OracleGuard`, `MeridianDeFiRouter` + `89` Rust unit/integration tests + live Testnet deployment & Stellar Registry publication.
- **Unified Phase 3 Express Backend (`server/`):** 16 live API routes including dual-mode 15-contract-allowlisted gasless relayer, live Soroban RPC / Horizon / XOXNO indexer with CAP-84 `to_muxed_id` event scanning, live `@x402/express` paid intelligence routes, Smart Account x402 agent buyer client, and zero-CAPTCHA Friendbot→SDEX Circle USDC Testnet faucet.
- **Responsive Fintech Frontend & In-App Docs (`web/`):** 9 routes (`/`, `/tour`, `/invoices`, `/grow`, `/pay`, `/agents`, `/recovery`, `/proof`, `/docs`) with browser-side OZ v0.8.0 `AuthPayload` signing, WebAuthn Passkey + Testnet Ed25519 Smart Account flows, FIPS-204 ML-DSA-65 keygen/signing, and interactive 7-step live Testnet Tour.
- **Live Testnet Verification Suites & CI (`scripts/`, `.github/workflows/ci.yml`):** Automated Phase 1/2/3 live Testnet E2E scripts, `JUDGE.md`, and GitHub Actions CI.

### Reused Public Open-Source Components & Live Testnet Infrastructure
| Component | Version / Testnet Address | Role & Attribution |
|---|---|---|
| **Stellar Protocol 30 ("Bell") & Soroban SDK** | `soroban-sdk 30.0.0`, `stellar-cli 30.1.0`, `@stellar/stellar-sdk 17.5.0` | Native CAP-84 `MuxedContract` (`W...`) & CAP-87 `ml_dsa_65_verify` host primitives |
| **OpenZeppelin Stellar Accounts** | `v0.8.0` WASM `c514d35e...`, WebAuthn `CC7EKIHQ...`, Ed25519 `CAAVTMCB...` | Canonical Smart Account & signature verifier contracts |
| **OpenZeppelin Smart Account Kit** | `smart-account-kit 0.11.1` *(pre-1.0)* | Browser WebAuthn Passkey Smart Account deployment & signing |
| **OpenZeppelin Channels** | `channels.openzeppelin.com/testnet` & `/x402/testnet` | Hosted Testnet gasless relayer & x402 facilitator (optional `OZ_API_KEY`) |
| **x402 Protocol Libraries** | `@x402/core`, `@x402/express`, `@x402/fetch`, `@x402/stellar` `2.35.0` | HTTP `402` payment negotiation middleware and Stellar exact scheme |
| **Noble Post-Quantum** | `@noble/post-quantum 0.8.1` | Browser & Node FIPS-204 ML-DSA-65 key generation and signing |
| **Varial SDK** | `@stellar/varial-sdk 7.0.0` | Optional external browser wallet detection & connection |
| **Circle Testnet Stablecoins** | USDC `CBIELTK6...`, EURC `CCUUDM43...` | Official Circle Testnet Stellar Asset Contracts |
| **Live Testnet Oracles** | Reflector CEX `CCYOZJCO...`, Reflector FX `CCSSOHTB...`, RedStone `CBIHT4HV...`, Chainlink `CBUF6IAD...` | Independent on-chain USD & FX price feeds consumed live by `OracleGuard` |
| **XOXNO Lending & Soroswap v1** | XOXNO `CCXRWJ6S...`, Soroswap Public `CCJUD55A...`, Canonical Parity `CDE2FCG4...` | Live Testnet lending market and constant-product AMM pools |

---

## Security Model, Policy & Honest Limits

> **Full Security Policy & Vulnerability Disclosure:** See [**`SECURITY.md`**](./SECURITY.md) for complete on-chain security invariants, backend relayer allowlist guarantees, and responsible disclosure instructions.

- **Testnet-Only, Unaudited Hackathon Prototype:** Meridian is deployed exclusively on **Stellar Testnet** and has **not** undergone a formal third-party security audit. Do not deploy to Mainnet or use with real funds.
- **Least-Privilege On-Chain Architecture:**
  - `MeridianMlDsaVerifier` is 100% stateless, zero-storage, and non-upgradeable.
  - `MeridianDeFiRouter` is zero-admin and non-custodial: protocol dependencies are bound immutably in `__constructor`, and XOXNO withdrawals return underlying tokens directly from XOXNO Pool to `owner`.
  - `MeridianAgentPolicy` isolates AI agents to `ContextRuleType::CallContract(USDC_SAC)` with strict `transfer(from == smart_account)` validation, per-tx caps, rolling window budgets, merchant allowlists, and owner-only instant `revoke()`.
  - The Express gasless relayer enforces a strict **15-contract static allowlist + on-chain OZ Smart Account WASM check**, anti-spoofing, IP rate limiting, SSRF loopback protection on `/api/x402/agent/pay`, and secret redaction.
- **Pre-1.0 Ecosystem Dependency:** `smart-account-kit@0.11.1` is pre-1.0; for headless verification and browsers without hardware authenticators, Meridian also supports a clearly labelled **Testnet Ed25519 Session Smart Account** stored in browser `localStorage` (explicitly Testnet-only, never suitable for Mainnet).
- **Public Testnet AMM Skew:** Public Testnet Soroswap `USDC/EURC` (`CDA3ZNR4...`) has severely skewed reserves because Testnet arbitrageurs are absent. Meridian treats this honestly as a **live fail-closed proof** (`#7021 SwapPriceGuardRefused`) and demonstrates passing `swap_and_pay` against an unmodified canonical Soroswap v1 pool seeded at live 3-oracle parity (`CDAVONSW...`).
- **Confidential Tokens:** Explicitly **not implemented** in this MVP and listed under Roadmap.

---

## License

Released under the [**MIT License**](./LICENSE) — copyright © 2026 Meridian Contributors. Built in the open for **DoraHacks Stellar Hacks: Full Orbit (December 2026)**.
