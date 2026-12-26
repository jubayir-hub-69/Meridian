# Security Policy

## Scope & Testnet Status

**Meridian** is an open-source hackathon submission built for **Stellar Hacks: Full Orbit (December 2026)** and targets **Stellar Testnet ONLY** (`Test SDF Network ; September 2015`, Protocol 30 "Bell").

- **Unaudited Prototype:** Meridian's **5** custom Soroban contract crates deployed as **6** Testnet instances (`unverified/meridian-mldsa-verifier`, `unverified/meridian-agent-policy`, `unverified/meridian-invoice-router`, `unverified/meridian-oracle-guard`, and both immutable `MeridianDeFiRouter` instances under `unverified/meridian-defi-router` sharing WASM hash `73a0d618...`) and backend/frontend code have **not** undergone an independent third-party security audit.
- **No Mainnet / Real Funds:** Do **not** deploy these contracts to Stellar Mainnet or use them to custody real assets without a full professional security audit.
- **Testnet Plaintext `localStorage` & JSON Backup Threat Model:** Default onboarding uses a Gasless Testnet Ed25519 Smart Account whose demo secret key (and any optional ML-DSA-65 / agent session keys) is stored in **plaintext** in browser `localStorage` (`meridian_testnet_accounts_v2`) strictly for Testnet evaluation — never suitable for Mainnet. Exported JSON backups (`Export backup` / `Restore backup` in the Account Panel and `/recovery`) likewise contain plaintext Testnet demo keys and must be treated as sensitive Testnet artifacts. While Meridian enforces strict HTTP security headers and a SHA-256 hashed Content-Security-Policy (see Invariant #7) to reduce XSS/clickjacking exposure, browser-extension or device-level compromise can still read plaintext `localStorage`. Any Testnet `C...` Smart Account address can also be inspected read-only via the Account Switcher. Optional hardware-backed WebAuthn Passkeys are provided via `smart-account-kit@0.11.1` (pre-1.0, unaudited): Passkey creation and existing-passkey login are verified interactively with a hardware gesture, while full manual transaction signing under a Passkey account requires an interactive platform biometric/PIN gesture per tx and is not claimed headless-verified.
- **Upstream Dependencies:** Meridian builds on OpenZeppelin `stellar-accounts` v0.8.0, `smart-account-kit@0.11.1` (pre-1.0, unaudited client kit), `@x402/stellar@2.35.0`, `@noble/post-quantum@0.8.1`, XOXNO Lending Testnet, and Soroswap v1 Testnet.

---

## Core On-Chain & Backend Security Invariants

1. **Non-Custodial, Zero-Admin Routing (`MeridianDeFiRouter`):**
   - `MeridianDeFiRouter` has **no admin role and no sweep function**. Protocol addresses (`oracle_guard`, `xoxno_controller`, `xoxno_position_nft`, `soroswap_router`) are immutable after `__constructor`.
   - Two immutable instances exist from the same WASM hash `73a0d618...` (unaudited): Yield & Public Skewed Router (`CDZUMBFK...`) and Parity Swap Router (`CBYJB3D5...`).
   - Every buffer update, XOXNO supply/withdraw, and swap-and-pay requires `owner.require_auth()` / `payer.require_auth()`, and XOXNO withdrawals transfer funds directly back to the owner's Smart Account.

2. **Fail-Closed Price & Swap Protection (`OracleGuard`):**
   - Never silently falls back to cached, hardcoded, or default prices.
   - **Admin Disclosure:** Unlike zero-admin `MeridianDeFiRouter`, `OracleGuard` has an `admin` address (`configure_asset`, `remove_asset`, `transfer_admin`) to manage live Testnet feed configuration.
   - Configured feeds: `USDC` & `XLM` use **Reflector CEX + RedStone + Chainlink Proxy**; `EURC` uses **Reflector CEX + Reflector FX + Chainlink Proxy**. Testnet limitations explicitly disclosed: for `EURC`, Reflector CEX and Reflector FX share the Reflector provider; Chainlink is a Testnet proxy (`CBUF6IAD...`); and push feeds validate within 24h heartbeat freshness windows.
   - Refuses execution on-chain if live oracle quorum (`min_sources`), timestamp freshness (`max_age_secs`, future skew `> 300s`), sanity price bounds, or cross-oracle divergence (`max_deviation_bps`) fails.
   - `swap_and_pay` enforces 3-layer fail-closed checks (oracle median quote, AMM pre-quote check, and measured post-swap balance delta check), refusing skewed pools with `#7021 SwapPriceGuardRefused`.

3. **Least-Privilege Agent Policy Enforcement (`MeridianAgentPolicy`):**
   - Enforces per-transaction cap (`#4019`), rolling daily cap (`#4020`), merchant allowlist (`#4017`), asset lock (`#4013`), function lock (`transfer` only, `#4014`), expiry ledger (`#4010`), inline owner `update_policy`, and instant owner kill-switch (`revoke()` -> `#4009`) **on-chain inside Soroban contract state**, not only in the UI.
   - Emits zero contract events inside `enforce()` so standard `@x402/stellar` facilitators can settle Smart Account transactions directly without compromising on-chain accounting or receipt storage.

4. **Zero-Secret Browser-Signed x402 Flow (`POST /api/x402/agent/prepare` + `POST /api/x402/agent/pay`):**
   - **Strict Zero-Secret HTTP Boundary:** When the web app (`/agents` or `/tour`) pays an x402 endpoint, the browser first calls `POST /api/x402/agent/prepare` (sending only `endpoint`, `smartAccountId`, and `contextRuleId`). The server completes the loopback HTTP `402` challenge and returns the unsigned `USDC_SAC.transfer` transaction XDR and OZ v0.8.0 `AuthDigestPreimage` / `SorobanAuthorizationEntry` payload. The browser signs the `AuthDigestPreimage` **locally** with the Ed25519 agent session key and submits only the signed transaction (`signedTxXdr`) or `paymentSignatureHeader` to `POST /api/x402/agent/pay`.
   - **Raw Secret Rejection:** The legacy HTTP server-side signing mode has been **removed**. Both `/api/x402/agent/prepare` and `/api/x402/agent/pay` strictly reject any `agentSecretKey` / `agentSecret` request field with HTTP `400 secret_not_allowed`, and `redactSecrets()` scrubs any Stellar secret seed patterns from logs and error responses.

5. **Post-Quantum Signer Verification (`MeridianMlDsaVerifier`):**
   - Stateless and non-upgradeable contract invoking Protocol 30 CAP-87 native `ml_dsa_65_verify` (FIPS 204), verifying a **`3,309-byte` raw ML-DSA-65 signature** inside a **`5,261-byte` `sigData` envelope** (`1,952-byte` public key + `3,309-byte` signature).
   - Binds each signer to a `32-byte` `sha256(public_key)` commitment and enforces mandatory domain separation context `b"meridian-mldsa-v1"` (rejecting empty and foreign contexts).
   - **Trust Boundary Disclosure:** Registering ML-DSA-65 adds a second CAP-87 post-quantum signing rule alongside Rule #0 (proving native Protocol 30 ML-DSA verification; it does not provide standalone quantum immunity while Rule #0 remains Ed25519 or Passkey `secp256r1`).

6. **Replay, Cancellation & Reconciliation Transparency (`InvoiceRouter`):**
   - Follows Checks-Effects-Interactions (CEI) before token transfers and supports owner `cancel_invoice` on open invoices.
   - Rejects double-pay (`#5006 InvoiceNotOpen`), expired invoices (`#5007 InvoiceExpired`), underpayments (`#5008 InsufficientPayment`), and duplicate direct `W...` settlement hashes (`#5010 TxAlreadySettled`). *(Contract-scoped `#5001–#5012` error codes are isolated from `OracleGuard`'s contract-scoped `#5001–#5014` codes.)*
   - **Reconciliation Disclosure:** `pay_invoice` settles trustlessly in a single atomic transaction, whereas `record_muxed_settlement` is **owner-attested reconciliation** matched off-chain via live Soroban RPC `getEvents` (`to_muxed_id`), because Soroban contracts cannot inspect historical SAC transfer events directly.

7. **Backend Relayer, Faucet Rate Limiting, HTTP Security Headers & Loopback Hardening (`server/`, `web/`):**
   - `POST /api/relayer` enforces a strict **15-contract Testnet static allowlist** (**6** deployed Meridian instances + **9** external Testnet ecosystem contracts: Circle USDC/EURC & Native XLM SACs, OZ WebAuthn & Ed25519 verifiers, XOXNO Controller & Position NFT, Soroswap Public & Canonical Parity Routers) + canonical OpenZeppelin v0.8.0 Smart Account WASM check + recursive `SmartAccount.execute()` target validation, rejecting unauthorized contracts with HTTP `403 UNAUTHORIZED`.
   - **HTTP Security Headers & Strict CSP (`server/index.mjs`):** All Express responses (built SPA routes and `/api/*`) emit defense-in-depth headers alongside the Testnet `localStorage` disclosure above:
     - `Content-Security-Policy`: strict policy computing exact SHA-256 hash(es) of inline `<script>` block(s) at server startup (`script-src 'self' 'sha256-...'` — **no `'unsafe-inline'` in `script-src`**), `frame-ancestors 'none'`, `base-uri 'self'`, `form-action 'self'`, `object-src 'none'`, `img-src 'self' data: blob:`, scoped `style-src` / `font-src` (self + Google Fonts), and `connect-src` restricted to `'self'` and Stellar Testnet Soroban RPC / Horizon.
     - `X-Frame-Options: DENY`
     - `X-Content-Type-Options: nosniff`
     - `Referrer-Policy: strict-origin-when-cross-origin`
     - `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()` (intentionally leaving WebAuthn `publickey-credentials-get` / `publickey-credentials-create` unblocked so Passkeys function).
     - `X-Powered-By` disabled (`app.disable("x-powered-by")`).
   - **Rate Limiting & Proxy Hygiene (`server/routes/relayer.mjs`):** Express `trust proxy` is disabled by default (opt-in only via `MERIDIAN_TRUST_PROXY`), so rate limiters derive client IP from `req.socket.remoteAddress` instead of blindly trusting spoofable `x-forwarded-for` headers. Relayer routes (`POST /api/relayer`, `POST /api/relayer/sponsor-xdr`) enforce **`120 req/min`** per IP; faucet routes (`/api/faucet/*` and `/api/relayer/faucet/*`) enforce a stricter dedicated `faucetRateLimiter` (**`12 req/min`** per IP + **`10s` per-target-contract cooldown** on `/fund-account` + optional timing-safe `MERIDIAN_FAUCET_TOKEN` header gate).
   - Vite local `dev` and `preview` servers bind strictly to loopback `127.0.0.1:3000` (not exposed on LAN).
   - `GET /api/x402/paid/*` fails closed with HTTP `503` if payment middleware is unconfigured and requires live facilitator settlement before serving data.
   - `POST /api/x402/agent/prepare` and `POST /api/x402/agent/pay` enforce loopback-only URL validation to prevent SSRF.
   - Secrets (`TESTNET_DEPLOYER_SECRET`, `OZ_API_KEY`) stay strictly in gitignored `.env`, are scrubbed by `redactSecrets()` / `getPublicConfig()`, and are never shipped to the browser or committed to Git.

---

## Reporting a Vulnerability

If you discover a security vulnerability in Meridian's smart contracts, backend relayer/x402 server, or web client:

1. **Do not** open a public issue containing an active exploit or secret credentials.
2. Report it privately via **GitHub Security Advisories** on [github.com/jubayir-hub-69/Meridian/security/advisories](https://github.com/jubayir-hub-69/Meridian/security/advisories) (or contact the maintainer directly via GitHub).
3. Include a clear description, affected file/contract, reproduction steps (or failing test case), and impact assessment.

We aim to acknowledge reports within **48 hours** and address confirmed critical issues promptly.
