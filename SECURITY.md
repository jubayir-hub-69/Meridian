# Security Policy

## Scope & Testnet Status

**Meridian** is an open-source hackathon submission built for **Stellar Hacks: Full Orbit (December 2026)** and targets **Stellar Testnet ONLY** (`Test SDF Network ; September 2015`, Protocol 30 "Bell").

- **Unaudited Prototype:** Meridian's 5 custom Soroban contracts (`meridian-mldsa-verifier`, `meridian-agent-policy`, `meridian-invoice-router`, `meridian-oracle-guard`, `meridian-defi-router`) and backend/frontend code have **not** undergone an independent third-party security audit.
- **No Mainnet / Real Funds:** Do **not** deploy these contracts to Stellar Mainnet or use them to custody real assets without a full professional security audit.
- **Upstream Dependencies:** Meridian builds on OpenZeppelin `stellar-accounts` v0.8.0, `smart-account-kit@0.11.1` (pre-1.0, unaudited client kit), `@x402/stellar@2.35.0`, `@noble/post-quantum@0.8.1`, XOXNO Lending Testnet, and Soroswap v1 Testnet.

---

## Core On-Chain & Backend Security Invariants

1. **Zero-Admin User Custody (`MeridianDeFiRouter`):**
   - `MeridianDeFiRouter` has **no admin role and no sweep function**. Protocol addresses (`oracle_guard`, `xoxno_controller`, `xoxno_position_nft`, `soroswap_router`) are immutable after `__constructor`.
   - Every buffer update, XOXNO supply/withdraw, and swap-and-pay requires `owner.require_auth()` / `payer.require_auth()`, and XOXNO withdrawals transfer funds directly back to the owner's Smart Account.

2. **Fail-Closed Price & Swap Protection (`OracleGuard`):**
   - Never silently falls back to cached, hardcoded, or default prices.
   - Refuses execution on-chain if live oracle quorum (`min_sources`), timestamp freshness (`max_age_secs`, future skew `> 300s`), sanity price bounds, or cross-oracle divergence (`max_deviation_bps`) fails.
   - `swap_and_pay` enforces 3-layer fail-closed checks (oracle median quote, AMM pre-quote check, and measured post-swap balance delta check), refusing skewed pools with `#7021 SwapPriceGuardRefused`.

3. **Least-Privilege Agent Policy Enforcement (`MeridianAgentPolicy`):**
   - Enforces per-transaction cap (`#4019`), rolling daily cap (`#4020`), merchant allowlist (`#4017`), asset lock (`#4013`), function lock (`transfer` only, `#4014`), expiry ledger (`#4010`), and instant owner kill-switch (`revoke()` -> `#4009`) **on-chain inside Soroban contract state**, not only in the UI.
   - Emits zero contract events inside `enforce()` so standard `@x402/stellar` facilitators can settle Smart Account transactions directly without compromising on-chain accounting or receipt storage.

4. **Post-Quantum Recovery Verification (`MeridianMlDsaVerifier`):**
   - Stateless and non-upgradeable contract invoking Protocol 30 CAP-87 native `ml_dsa_65_verify` (FIPS 204).
   - Binds each signer to a 32-byte `sha256(public_key)` commitment and enforces mandatory domain separation context `b"meridian-mldsa-v1"` (rejecting empty and foreign contexts).

5. **Replay & Reentrancy Protection (`InvoiceRouter`):**
   - Follows Checks-Effects-Interactions (CEI) before token transfers.
   - Rejects double-pay (`#5006 InvoiceNotOpen`), expired invoices (`#5007 InvoiceExpired`), underpayments (`#5008 InsufficientPayment`), and duplicate direct `W...` settlement hashes (`#5010 TxAlreadySettled`).

6. **Backend Relayer, x402 & Secret Hygiene (`server/`):**
   - `POST /api/relayer` enforces a strict **15-contract Testnet allowlist** + canonical OpenZeppelin v0.8.0 Smart Account WASM check + recursive `SmartAccount.execute()` target validation, rejecting unauthorized contracts with HTTP `403 UNAUTHORIZED` and applying IP rate limiting.
   - `GET /api/x402/paid/*` fails closed with HTTP `503` if payment middleware is unconfigured and requires live facilitator settlement before serving data.
   - `POST /api/x402/agent/pay` enforces loopback-only URL validation to prevent SSRF.
   - Secrets (`TESTNET_DEPLOYER_SECRET`, `OZ_API_KEY`) stay strictly in gitignored `.env`, are scrubbed by `redactSecrets()` / `getPublicConfig()`, and are never shipped to the browser or committed to Git.

---

## Reporting a Vulnerability

If you discover a security vulnerability in Meridian's smart contracts, backend relayer/x402 server, or web client:

1. **Do not** open a public issue containing an active exploit or secret credentials.
2. Report it privately via **GitHub Security Advisories** on [github.com/jubayir-hub-69/Meridian/security/advisories](https://github.com/jubayir-hub-69/Meridian/security/advisories) (or contact the maintainer directly via GitHub).
3. Include a clear description, affected file/contract, reproduction steps (or failing test case), and impact assessment.

We aim to acknowledge reports within **48 hours** and address confirmed critical issues promptly.
