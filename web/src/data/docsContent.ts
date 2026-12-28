import type { DocDiagramId } from '../components/DocsDiagrams';

export type CalloutTone = 'note' | 'security' | 'fail-closed';

export interface DocTable {
  caption?: string;
  headers: string[];
  rows: string[][];
  monoColumns?: number[];
}

export interface DocCodeBlock {
  title?: string;
  language: string;
  code: string;
}

export interface DocCallout {
  tone: CalloutTone;
  title: string;
  body: string;
}

export interface DocActionLink {
  label: string;
  to: string;
  description: string;
}

export interface DocContractSpec {
  key: 'mldsaVerifier' | 'agentPolicy' | 'invoiceRouter' | 'oracleGuard' | 'defiRouter' | 'defiRouterParity';
  name: string;
  contractId: string;
  registryName: string;
  wasmFile: string;
  wasmBytes: number;
  wasmSha256: string;
  errorRange: string;
  summary: string;
  entrypoints: { signature: string; description: string }[];
}

export interface DocApiRoute {
  method: 'GET' | 'POST';
  path: string;
  group: 'Indexer & Proof' | 'Gasless Relayer' | 'Zero-CAPTCHA Testnet Faucet' | 'Live x402 Paid API & Agent';
  summary: string;
  requestShape?: string;
  responseShape: string;
}

export interface DocStatusItem {
  capability: string;
  status: 'Working on Testnet' | 'Roadmap';
  notes: string;
}

export type DocBlock =
  | { type: 'paragraph'; text: string }
  | { type: 'bullets'; items: { lead: string; text: string }[] }
  | { type: 'callout'; callout: DocCallout }
  | { type: 'code'; block: DocCodeBlock }
  | { type: 'ascii'; title: string; diagram: string }
  | { type: 'diagram'; id: DocDiagramId; title: string; summary: string }
  | ({ type: 'table' } & DocTable)
  | { type: 'contracts' }
  | { type: 'apiRoutes' }
  | { type: 'statusMatrix'; items: DocStatusItem[] }
  | { type: 'actionLinks'; links: DocActionLink[] };

export interface DocSubsection {
  id: string;
  title: string;
  keywords: string[];
  blocks: DocBlock[];
}

export interface DocChapter {
  id: string;
  number: string;
  title: string;
  shortTitle: string;
  summary: string;
  keywords: string[];
  subsections: DocSubsection[];
}

export const SEP58_ARCHIVE_META = {
  sourceSha256: '38f7720c1d97cbf8692ff8ee944dc25f5b21ab8bfbc4d4cce1218605f95cb96b',
  filesArchived: 123,
  registryContractId: 'CDBL7MNO7UI5OAAIC67UIWKQ4P3S6RVQSFCQXUHUW6TOFCXSYRPNHY4S',
  command: 'stellar contract build archive --dry-run',
} as const;

export const VERIFIED_CONTRACTS: DocContractSpec[] = [
  {
    key: 'mldsaVerifier',
    name: 'MeridianMlDsaVerifier',
    contractId: 'CBJI2UDUCRGFBML2O6ACQ46D2SDXKNVRHGJX5OCV4NQN5U257WX7RYMI',
    registryName: 'unverified/meridian-mldsa-verifier',
    wasmFile: 'meridian_mldsa_verifier.wasm',
    wasmBytes: 3310,
    wasmSha256: '993ca9eac07b3599a78da2a6ba720996e3c3b8db36887612cf30f1673dbfe4ca',
    errorRange: '#4100–#4102',
    summary:
      'Stateless, zero-storage, non-upgradeable Protocol 30 CAP-87 FIPS-204 ML-DSA-65 signature verifier matching OpenZeppelin v0.8.0 Verifier ABI.',
    entrypoints: [
      {
        signature: 'verify(hash: Bytes, key_data: Bytes, sig_data: Bytes) -> bool',
        description:
          'Checks key_data == 32-byte sha256(pk), sig_data == 5,261-byte envelope (1,952-byte public key || 3,309-byte raw ML-DSA-65 signature), and executes native ml_dsa_65_verify with context "meridian-mldsa-v1".',
      },
      {
        signature: 'canonicalize_key(key_data: Bytes) -> Bytes',
        description: 'Validates exact 32-byte key commitment length and returns canonical Bytes.',
      },
      {
        signature: 'batch_canonicalize_key(key_data: Vec<Bytes>) -> Vec<Bytes>',
        description: 'Batch-validates 32-byte key commitments for OZ v0.8.0 duplicate signer checks.',
      },
    ],
  },
  {
    key: 'agentPolicy',
    name: 'MeridianAgentPolicy',
    contractId: 'CB36H7NE3TKMRPZUGEBJ65B2HZWW772I2UTIT7RNFUEM3TWAZKAPGOQ5',
    registryName: 'unverified/meridian-agent-policy',
    wasmFile: 'meridian_agent_policy.wasm',
    wasmBytes: 21380,
    wasmSha256: 'fef50e79f4fe4fd15b18f3bf605d4a8ad2191ebb04012574828dfdca3343d89d',
    errorRange: '#4001–#4021',
    summary:
      'x402-compatible OpenZeppelin v0.8.0 Smart Account Policy contract enforcing asset lock, merchant allowlist, per-tx cap, rolling daily cap, expiry, instant owner revoke, and silent audit receipts with ZERO events inside enforce().',
    entrypoints: [
      {
        signature: 'enforce(context: Context, authenticated_signers: Vec<Signer>, context_rule: ContextRule, smart_account: Address)',
        description:
          'Invoked by smart_account.__check_auth. Enforces all spending/merchant/expiry/revocation constraints and records rolling spend + FIFO AgentReceipt silently (0 contract events).',
      },
      {
        signature: 'install(install_params: AgentPolicyInstallParams, context_rule: ContextRule, smart_account: Address)',
        description: 'Attaches policy to a CallContract(asset) context rule on smart_account.',
      },
      {
        signature: 'uninstall(context_rule: ContextRule, smart_account: Address)',
        description: 'Removes policy, rolling spend window, and receipts for (smart_account, rule_id).',
      },
      {
        signature: 'revoke(context_rule_id: u32, smart_account: Address) / unrevoke(...)',
        description: 'Owner-only instant kill-switch (cannot be satisfied by the scoped CallContract(USDC_SAC) agent key).',
      },
      {
        signature: 'update_policy(context_rule_id, smart_account, max_per_tx, daily_limit, allowed_merchants, expiry_ledger)',
        description: 'Updates limits, merchant allowlist, and expiry without resetting active rolling spend or receipts.',
      },
      {
        signature: 'get_policy / get_spent_in_period / get_receipts(context_rule_id, smart_account)',
        description: 'Read-only views exposing live policy config, active rolling window spend, and up to 100 on-chain AgentReceipts.',
      },
    ],
  },
  {
    key: 'invoiceRouter',
    name: 'InvoiceRouter',
    contractId: 'CDBFKNKNJ67WTGQJ6MDD4HFZGIO3HSVTEHYZCR7C334U2XIT2HZICUPH',
    registryName: 'unverified/meridian-invoice-router',
    wasmFile: 'meridian_invoice_router.wasm',
    wasmBytes: 16610,
    wasmSha256: '9b96b7feaf2e61808020cbdc3dbdcfcbb388c44938e32fb5ca0d9b117afe99fe',
    errorRange: '#5001–#5012 (contract-scoped)',
    summary:
      'Protocol 30 CAP-84 MuxedContract (W... address — encoding a Smart Account contract ID plus a 64-bit invoice memo ID) on-chain invoice registry, atomic muxed transfer router (CEI-safe), and tx_hash_ref replay-protected direct-transfer reconciler.',
    entrypoints: [
      {
        signature: 'create_invoice(owner, label, asset, expected_amount, memo_note, expires_at) -> Result<u64, InvoiceError>',
        description: 'Allocates monotonic invoice_id (starting at 1001) used directly as the CAP-84 u64 multiplexing ID.',
      },
      {
        signature: 'pay_invoice(payer, invoice_id, amount) -> Result<InvoiceReceipt, InvoiceError>',
        description:
          'Rail 2 atomic payment: builds MuxedAddress(owner, invoice_id), transitions invoice to Paid before external call (CEI), and invokes SAC transfer(payer, to_mux, amount).',
      },
      {
        signature: 'record_muxed_settlement(owner, invoice_id, payer, paid_amount, tx_hash_ref: BytesN<32>) -> Result<InvoiceReceipt, InvoiceError>',
        description:
          'Rail 1 owner-attested reconciliation: after verifying a direct W... SAC transfer via live RPC getEvents (Soroban contracts cannot inspect historical SAC transfers directly), the owner records Paid status with SettledTx(tx_hash_ref) replay protection (#5010).',
      },
      {
        signature: 'cancel_invoice(owner, invoice_id) -> Result<(), InvoiceError>',
        description: 'Cancels an Open invoice on-chain (owner auth required; wired on /invoices with inline confirmation).',
      },
      {
        signature: 'get_invoice / get_receipt / list_owner_invoices / is_tx_settled / next_invoice_id / get_muxed_address / get_muxed_strkey',
        description: 'Read-only views including host-computed CAP-84 W... (or M...) strkey verification.',
      },
    ],
  },
  {
    key: 'oracleGuard',
    name: 'OracleGuard',
    contractId: 'CASLGWYLFW4ENR6CW4TFHHNRVQ76YX4JTF7EH4QV2BKUTTEFY3D36FQA',
    registryName: 'unverified/meridian-oracle-guard',
    wasmFile: 'meridian_oracle_guard.wasm',
    wasmBytes: 28805,
    wasmSha256: '52e27dd427e48c71a5bbc974f60ec3ba37f863b9869f8b8b94949235f3069fff',
    errorRange: '#5001–#5014 (contract-scoped)',
    summary:
      'Fail-closed 3-oracle median, staleness, sanity-bounds, and cross-oracle spread guard querying live Testnet feeds (USDC/XLM: Reflector CEX + RedStone + Chainlink Proxy; EURC: Reflector CEX + Reflector FX + Chainlink Proxy). Admin-managed feed configuration (unlike zero-admin MeridianDeFiRouter).',
    entrypoints: [
      {
        signature: 'assert_price(asset: Address) -> GuardedPrice',
        description:
          'Queries all configured live oracles via try_invoke_contract, normalizes to 14 USD decimals, enforces quorum/freshness/bounds/spread, or fails closed.',
      },
      {
        signature: 'quote_min_out(asset_in, asset_out, amount_in, max_slippage_bps) -> SwapGuardQuote',
        description: 'Calls assert_price on both assets and computes 256-bit overflow-safe fair_out and min_acceptable_out.',
      },
      {
        signature: 'assert_swap_rate(asset_in, asset_out, amount_in, actual_or_min_out, max_slippage_bps) -> SwapGuardQuote',
        description: 'Fails closed with #5013 SwapRateDeviationExceeded if actual_or_min_out < min_acceptable_out.',
      },
      {
        signature: 'inspect_asset(asset: Address) -> GuardInspection',
        description: 'Non-panicking diagnostic view returning every individual oracle reading, age, status, median, spread_bps, and failure_reason.',
      },
      {
        signature: 'configure_asset / remove_asset / transfer_admin / extend_ttl / get_config / has_config / admin',
        description: 'Admin feed configuration and permissionless TTL extension entrypoints.',
      },
    ],
  },
  {
    key: 'defiRouter',
    name: 'MeridianDeFiRouter (Yield Router & Public Skewed)',
    contractId: 'CDZUMBFKN4UOVQ36TQNEATOY76BOGGJ3MSNGBUXADK6Q7KYJO5MGWVU3',
    registryName: 'unverified/meridian-defi-router',
    wasmFile: 'meridian_defi_router.wasm',
    wasmBytes: 22349,
    wasmSha256: '73a0d61897c39f6141fd4aa0cd33b69298d5e7c726bbbafdc50260f0d4803d9f',
    errorRange: '#7001–#7022',
    summary:
      'Immutable, non-custodial, zero-admin routing contract handling XOXNO Lending yield on /grow and Public Skewed Soroswap refusal (#7021) on /pay (wired to public Testnet Soroswap Router CCJUD55A...).',
    entrypoints: [
      {
        signature: 'set_buffer(owner, asset, buffer_amount)',
        description: 'Sets minimum liquid operating balance kept in owner Smart Account before sweeping idle surplus.',
      },
      {
        signature: 'supply_excess(owner, asset, hub_id, spoke_id) -> YieldActionResult',
        description:
          'Calls OracleGuard.assert_price(asset) BEFORE touching funds, then sweeps balance - buffer into owner-isolated XOXNO Lending Hub 1 Core position.',
      },
      {
        signature: 'withdraw_yield(owner, asset, hub_id, amount) -> YieldActionResult',
        description: 'Withdraws partial or full (i128::MAX) underlying directly from XOXNO Pool to owner (burns NFT on clean exit).',
      },
      {
        signature: 'swap_and_pay(payer, recipient, asset_in, asset_out, amount_in, max_slippage_bps, path, deadline) -> SwapPayResult',
        description:
          '3-layer fail-closed swap: (1) OracleGuard.quote_min_out, (2) AMM pre-quote floor check (#7021), (3) live Soroswap swap + measured balance delta check -> direct payout to recipient.',
      },
      {
        signature: 'get_yield_position / renew_position / get_config',
        description: 'Live XOXNO collateral + RAY supply_index view, account TTL renewal, and immutable RouterConfig view.',
      },
    ],
  },
  {
    key: 'defiRouterParity',
    name: 'MeridianDeFiRouter (Parity Swap Router)',
    contractId: 'CBYJB3D5YC6E6YVS2CFQMJN3X66VLM7UM4E7KZINKBTUIZVAUU3OYU6W',
    registryName: 'Same WASM hash 73a0d618... (unaudited)',
    wasmFile: 'meridian_defi_router.wasm',
    wasmBytes: 22349,
    wasmSha256: '73a0d61897c39f6141fd4aa0cd33b69298d5e7c726bbbafdc50260f0d4803d9f',
    errorRange: '#7001–#7022',
    summary:
      'Second immutable deployment from the same WASM hash 73a0d618... (unaudited), wired to the canonical Soroswap v1 oracle-parity router (CDE2FCG4...) and live OracleGuard for passing USDC -> EURC swap-and-pay on /pay.',
    entrypoints: [
      {
        signature: 'Same ABI as MeridianDeFiRouter',
        description:
          'Uses unmodified canonical Soroswap v1 pair CDAVONSW... seeded at live 3-oracle parity (maintained within OracleGuard bounds by on-chain AMM rebalance keeper) so guarded swap_and_pay passes on-chain.',
      },
    ],
  },
];

export const API_ROUTES: DocApiRoute[] = [
  // Indexer & Proof (7)
  {
    method: 'GET',
    path: '/api/health',
    group: 'Indexer & Proof',
    summary: 'Live Soroban RPC & Horizon health, Protocol 30 latest ledger, relayer sponsor readiness booleans, and all deployed Meridian contract IDs.',
    responseShape: '{ ok: true, data: { status, network, latestLedger, protocolVersion, horizon, relayer, contracts }, fetchedAt, ledger }',
  },
  {
    method: 'GET',
    path: '/api/account/:contractId/summary',
    group: 'Indexer & Proof',
    summary: 'Live Circle USDC, Circle EURC, and XLM balances (zero-fee RPC sim with explicit available/readError status), OZ v0.8.0 Smart Account context rules/signers/policies (effective rule + policy expiry & sparse rule discovery), live XOXNO Lending positions + APY, and recentTransfers (live on-chain USDC/EURC SAC transfer events from Soroban RPC merged into Dashboard Activity).',
    responseShape: '{ ok: true, data: { address, addressType, balances: { USDC, EURC, XLM }, smartAccount: { isSmartAccount, rules, rulesComplete, failedRuleReadCount, hasPasskeySigner, hasPqRecoverySigner, hasAgentSessionRule }, yield: { activePosition, totalCollateralUsdc, xoxnoUsdcMarket }, recentTransfers: [{ txHash, direction, assetSymbol, amountFormatted, counterparty, muxedId, ledger, timestamp }] }, fetchedAt, ledger }',
  },
  {
    method: 'GET',
    path: '/api/account/:contractId/rules/:ruleId',
    group: 'Indexer & Proof',
    summary: 'Direct on-chain get_context_rule(ruleId) lookup distinguishing confirmed present rules, confirmed contract not-found absence, and RPC/network uncertainty (used to confirm rule removal without clearing local keys on timeouts).',
    responseShape: '{ ok: true, data: { status: "present" | "absent" | "unknown", exists: true | false | null, ruleId, rule?, error? }, fetchedAt, ledger }',
  },
  {
    method: 'GET',
    path: '/api/invoices/:owner',
    group: 'Indexer & Proof',
    summary: 'Reads owner invoices from InvoiceRouter, computes CAP-84 W... strkeys + SEP-7 payment URIs, and scans live Soroban RPC getEvents across the available RPC retention window (from earliest open invoice) with coversAllOpenInvoices and per-invoice olderThanScanWindow flags.',
    responseShape: '{ ok: true, data: { owner, totalInvoices, openCount, awaitingPaymentCount, readyToReconcileCount, paidCount, cancelledCount, invoices: [{ id, label, status, muxedAddress, sep7Uri, expectedAmountFormatted, paymentLedger, reconciledLedger, olderThanScanWindow, readyForReconciliation, reconciliationState, receipt }], scanWindow: { startLedger, latestLedger, coversAllOpenInvoices, pagesFetched, truncated } }, fetchedAt, ledger }',
  },
  {
    method: 'GET',
    path: '/api/oracles',
    group: 'Indexer & Proof',
    summary: 'Live OracleGuard.inspect_asset for USDC, XLM, and EURC plus dynamic per-amount Soroswap quotes (?amountUsdc=<decimal>&slippageBps=<int>) with forRequestedAmount, priceImpactBps, and live pool capacity limits (maxUsdcAt250Bps, maxUsdcAt500Bps).',
    requestShape: 'Query params (optional): ?amountUsdc=1.00&slippageBps=250',
    responseShape: '{ ok: true, data: { assets: { USDC, XLM, EURC }, requestedQuote, pools: { publicSkewed, paritySeeded: { maxUsdcAt250Bps, maxUsdcAt500Bps, quotes: { forRequestedAmount, for1Usdc, for001Usdc } } } }, fetchedAt, ledger }',
  },
  {
    method: 'GET',
    path: '/api/agents/:smartAccountId/:ruleId',
    group: 'Indexer & Proof',
    summary: 'Live MeridianAgentPolicy state: maxPerTx, dailyLimit, spentInPeriod, remainingDailyBudget, allowedMerchants, expiry, revoked flag, and on-chain AgentReceipts.',
    responseShape: '{ ok: true, data: { installed, active, revoked, expired, maxPerTxFormatted, dailyLimitFormatted, spentInPeriodFormatted, remainingDailyBudgetFormatted, allowedMerchants, receipts }, fetchedAt, ledger }',
  },
  {
    method: 'GET',
    path: '/api/proof',
    group: 'Indexer & Proof',
    summary: 'Live proof manifest with honest WASM comparison: compares on-chain WASM hashes against local build artifacts when present (matched_local) and against published release manifest hashes (matched_manifest), returning localBuildPresent, manifestMatched, publishedWasmSha256, verificationStatus, SEP-58 source_sha256, and fixed baseline Stellar Expert proofs.',
    responseShape: '{ ok: true, data: { network, sep58, stellarRegistry, contracts: [{ contractId, registryName, wasmSha256, publishedWasmSha256, localBuildPresent, manifestMatched, wasmVerifiedOnChain, verificationStatus }], parityDeFiRouter, openZeppelin, externalProtocols, verifiedProofs }, fetchedAt, ledger }',
  },
  // Gasless Relayer (3)
  {
    method: 'GET',
    path: '/api/relayer/status',
    group: 'Gasless Relayer',
    summary: 'Relayer readiness, OZ Channels configured boolean (never exposes OZ_API_KEY), sponsor public key & XLM balance, DeFi CPU leeway (2,000,000), and 15-contract allowlist.',
    responseShape: '{ success: true, ready, ozChannelsConfigured, serverSponsorConfigured, sponsorPublicKey, sponsorXlmBalance, defiCpuInstructionLeeway, allowedSmartAccountWasmHash, allowedContracts }',
  },
  {
    method: 'POST',
    path: '/api/relayer',
    group: 'Gasless Relayer',
    summary: 'SmartAccountKit-compatible gasless relayer accepting either { func, auth } (base64 XDR) or { xdr }. Enforces 15-contract allowlist + OZ Smart Account WASM check (403 on rogue contracts).',
    requestShape: '{ func: "<base64 HostFunction XDR>", auth: ["<base64 SorobanAuthorizationEntry XDR>"] }  // OR  { xdr: "<base64 TransactionEnvelope XDR>" }',
    responseShape: '{ success: true, transactionId, hash, status, ledger, sponsorMode: "oz-channels" | "server-sponsor", explorerUrl, smartAccountId? }',
  },
  {
    method: 'POST',
    path: '/api/relayer/sponsor-xdr',
    group: 'Gasless Relayer',
    summary: 'Sponsors an unsigned 0-XLM Smart Account Soroban tx XDR (extracting func/auth) or fee-bumps a signed allowlisted inner Soroban transaction.',
    requestShape: '{ xdr: "<base64 TransactionEnvelope XDR>" }',
    responseShape: '{ success: true, transactionId, hash, status, ledger, sponsorMode, explorerUrl }',
  },
  // Zero-CAPTCHA Testnet Faucet (3)
  {
    method: 'POST',
    path: '/api/faucet/fund-account',
    group: 'Zero-CAPTCHA Testnet Faucet',
    summary: 'Transfers official Circle Testnet USDC from the pre-funded Testnet treasury (with Friendbot -> Horizon SDEX fallback) to smartAccountId. Protected by 10s per-account cooldown and a 30 USDC/hour per-account cumulative cap.',
    requestShape: '{ smartAccountId: "C...", usdcAmount?: "15" }',
    responseShape: '{ success: true, smartAccountId, usdcAmount, amountStroops, sdexSwapTx, transferTx, ledger, explorerUrls }',
  },
  {
    method: 'POST',
    path: '/api/faucet/pay-invoice',
    group: 'Zero-CAPTCHA Testnet Faucet',
    summary: 'Simulates a real remote client G-account on Testnet (Friendbot -> SDEX -> real Circle USDC) sending USDC directly to a Protocol 30 CAP-84 W... invoice address, with 15-minute idempotency & in-flight deduplication.',
    requestShape: '{ targetAddress: "W...", amountUsdc?: "1", idempotencyKey?: "..." }  // Optional Idempotency-Key header',
    responseShape: '{ success: true, clientPublicKey, targetAddress, amountUsdc, transferTxHash, hash, ledger, isMuxedContract, idempotentReplay, idempotencyKey }',
  },
  {
    method: 'POST',
    path: '/api/faucet/create-supplier',
    group: 'Zero-CAPTCHA Testnet Faucet',
    summary: 'Creates a real Friendbot-funded Testnet supplier G-account with Circle USDC and Circle EURC trustlines ready to receive guarded swap_and_pay payouts (never returns secret keys).',
    requestShape: '{ includeEurc?: true }',
    responseShape: '{ success: true, publicKey, explorerUrl, trustlines: ["USDC", "EURC"] }',
  },
  // Live x402 Paid API & Agent (5)
  {
    method: 'GET',
    path: '/api/x402/info',
    group: 'Live x402 Paid API & Agent',
    summary: 'Live x402 merchant payTo address, active facilitator URL & mode (openzeppelin_channels or fallback_agentsmith), /supported status, and priced endpoint catalog.',
    responseShape: '{ ok: true, data: { ready, facilitatorUrl, facilitatorMode, merchant: { address, explorerUrl }, endpoints: [...] }, fetchedAt }',
  },
  {
    method: 'GET',
    path: '/api/x402/paid/fx-brief',
    group: 'Live x402 Paid API & Agent',
    summary: 'x402-protected live 3-oracle FX intelligence brief ($0.01 = 100,000 stroops Circle USDC). Returns HTTP 402 + PAYMENT-REQUIRED when unpaid; HTTP 200 + PAYMENT-RESPONSE when settled.',
    requestShape: 'Headers: PAYMENT-SIGNATURE: <base64 x402 v2 signed Soroban transfer payload>',
    responseShape: '402 (unpaid) + PAYMENT-REQUIRED header  |  200 OK + PAYMENT-RESPONSE header + live OracleGuard USDC/EURC/XLM JSON brief',
  },
  {
    method: 'GET',
    path: '/api/x402/paid/yield-brief',
    group: 'Live x402 Paid API & Agent',
    summary: 'x402-protected live XOXNO Testnet lending yield brief ($0.02 = 200,000 stroops Circle USDC). Used to demonstrate live #4019 PerTxCapExceeded refusal when agent cap is $0.015.',
    requestShape: 'Headers: PAYMENT-SIGNATURE: <base64 x402 v2 signed Soroban transfer payload>',
    responseShape: '402 (unpaid) + PAYMENT-REQUIRED header  |  200 OK + PAYMENT-RESPONSE header + live XOXNO Testnet APY & spoke liquidity JSON',
  },
  {
    method: 'POST',
    path: '/api/x402/agent/prepare',
    group: 'Live x402 Paid API & Agent',
    summary: 'Zero-secret browser-signed x402 Step 1: runs loopback HTTP 402 challenge on /api/x402/paid/* and returns preparedTxXdr + authEntryXdr + signatureExpirationLedger for local browser Ed25519 AuthEntry signing (never accepts S... secrets).',
    requestShape: '{ endpoint: "fx-brief" | "yield-brief", smartAccountId: "C...", contextRuleId: 1, agentPublicKey?: "G...", maxAmountUsdc?, bypassClientSimCheck? }',
    responseShape: '{ ok: true, status: 200, paymentRequiredHeader, preparedTxXdr, authEntryXdr, signatureExpirationLedger, currentLedger, networkPassphrase, amountStroops, amountUsdc, asset, payTo, paymentRequirements, trace }',
  },
  {
    method: 'POST',
    path: '/api/x402/agent/pay',
    group: 'Live x402 Paid API & Agent',
    summary: 'Zero-secret browser-signed x402 Step 2: validates USDC_SAC.transfer, runs enforcing sim (authMode: "enforce"), and settles the browser-signed signedTxXdr (or paymentSignatureHeader) via live x402 facilitator. Legacy raw secret-key HTTP mode has been removed and is rejected with HTTP 400 secret_not_allowed.',
    requestShape: '{ endpoint: "fx-brief" | "yield-brief", smartAccountId: "C...", contextRuleId: 1, signedTxXdr: "<base64>", paymentRequiredHeader?, maxAmountUsdc?, bypassClientSimCheck? }',
    responseShape: '{ ok: true, status: 200, txHash, explorerUrl, settlement, paidData }  // OR  { ok: false, status: 402, errorCode: 4019, errorName: "PerTxCapExceeded" }',
  },
];

export const DOC_CHAPTERS: DocChapter[] = [
  // =========================================================================
  // CHAPTER 1 — Overview & Golden Path
  // =========================================================================
  {
    id: 'overview',
    number: '01',
    title: 'Overview & Golden Path',
    shortTitle: 'Overview & Golden Path',
    summary:
      'What Meridian solves for global freelancers and small businesses on Stellar Protocol 30, organized around four plain-language verbs plus policy-bounded AI agent session keys (x402) and post-quantum recovery.',
    keywords: ['overview', 'golden path', 'freelancer', 'verbs', 'receive', 'protect', 'grow', 'pay', 'x402', 'ml-dsa'],
    subsections: [
      {
        id: 'overview-problem',
        title: 'Why Meridian Exists',
        keywords: ['problem', 'usdc', 'eurc', 'gasless', 'seed phrase', 'reconciliation', 'ai agents'],
        blocks: [
          {
            type: 'paragraph',
            text: 'Cross-border freelancers, agencies, and internet-native small businesses increasingly invoice in Circle USDC and pay international contractors or software vendors in Circle EURC or micro-billed APIs. On traditional crypto wallets, that daily workflow breaks in five places: users must buy native XLM for gas and guard seed phrases, incoming client transfers arrive without invoice reconciliation, idle treasury cash sits uninvested or swaps blindly into skewed AMM pools, AI agents require over-privileged keys to pay APIs, and long-lived recovery keys remain exposed to future quantum attacks.',
          },
          {
            type: 'paragraph',
            text: 'Meridian unifies all five workflows inside a single 0-XLM OpenZeppelin v0.8.0 Smart Account on Stellar Protocol 30 ("Bell") — offering instant default onboarding via a Gasless Testnet Ed25519 Smart Account (localStorage) plus optional WebAuthn Passkey hardware-backed Smart Accounts — backed by five focused Soroban contracts and real Stellar Testnet on-chain settlement.',
          },
          {
            type: 'callout',
            callout: {
              tone: 'note',
              title: 'Live Testnet Demo & Real On-Chain Settlement',
              body: 'Live Demo: https://meridian-stellar.onrender.com/ (Direct 7-step Golden Path tour: https://meridian-stellar.onrender.com/tour). Real Stellar Testnet on-chain settlement — simulated/seeded Testnet helpers (remote client invoice payer, treasury USDC faucet, reusable EURC supplier, seeded parity AMM pool, UI-triggered agent payment demo buttons with no autonomous background LLM, fixed baseline proof history, and plaintext localStorage session keys with JSON backup/restore) are explicitly disclosed. Every balance, CAP-84 MuxedContract (W... address) invoice event, 3-oracle median, XOXNO supply APY, Soroswap pool quote, x402 settlement, and ML-DSA-65 transfer executes live on Stellar Testnet and resolves to real Stellar Expert transaction hashes.',
            },
          },
        ],
      },
      {
        id: 'overview-four-verbs',
        title: 'The Four Verbs + Policy-Bounded x402 Agents & PQ Recovery',
        keywords: ['receive', 'protect', 'grow', 'pay', 'agents', 'recovery', 'cap-84', 'cap-87', 'MuxedContract'],
        blocks: [
          {
            type: 'bullets',
            items: [
              {
                lead: 'Receive (CAP-84 MuxedContract W... Invoices):',
                text: 'Create or cancel on-chain invoices in InvoiceRouter and share a unique Protocol 30 CAP-84 MuxedContract (W... address — encoding a Smart Account contract ID plus a 64-bit invoice memo ID for deterministic payment routing) and SEP-7 QR code. Note that CAP-84 W... and SEP-7 QR support varies across Testnet wallets; live settlement is verified via direct SAC transfers and the disclosed Testnet client payer, detected via live RPC getEvents (to_muxed_id) across the RPC retention window, and settled via owner-attested record_muxed_settlement (with #5010 tx-hash replay protection) or atomically via pay_invoice.',
              },
              {
                lead: 'Protect (3-Oracle Fail-Closed Guard + ML-DSA-65 PQ Recovery):',
                text: 'OracleGuard (admin-configured feeds) enforces a live 3-oracle median & spread consensus (USDC/XLM: Reflector CEX + RedStone + Chainlink Proxy; EURC: Reflector CEX + Reflector FX + Chainlink Proxy) before any yield supply or FX swap moves funds. For account security, MeridianMlDsaVerifier registers a Protocol 30 CAP-87 FIPS-204 ML-DSA-65 signing rule (3,309-byte raw signature inside a 5,261-byte sigData envelope incl. 1,952-byte public key) alongside Rule #0 (proving native ML-DSA-65 verification, with safe rotation confirmation, non-Rule-#0 rule removal, and JSON account backup/restore on /recovery).',
              },
              {
                lead: 'Grow (Non-Custodial, Zero-Admin XOXNO Lending Yield Buffer):',
                text: 'Keep an explicit liquid Circle USDC operating buffer in the Smart Account, lend full excess or any custom amount (transparently updating set_buffer then calling supply_excess), renew position TTL on-chain (renew_position), or perform partial/full clean exit directly back to the Smart Account via Yield Router (CDZUMBFK...).',
              },
              {
                lead: 'Pay (Oracle-Guarded USDC → EURC Swap-and-Pay):',
                text: 'Pay European suppliers in Circle EURC directly from a Circle USDC balance with dynamic per-amount quotes, live price impact %, and live pool capacity limits. MeridianDeFiRouter checks OracleGuard before and after the Soroswap swap, refusing distorted public pools (#7021 via Public Skewed Router CDZUMBFK..., verified via live enforcing RPC simulation) and delivering EURC straight to the supplier via Parity Swap Router (CBYJB3D5...).',
              },
              {
                lead: 'Delegate (Policy-Bounded AI Agent Session Keys via x402 — Zero-Secret Browser Signing):',
                text: 'Issue an expiring Ed25519 agent session key bound to MeridianAgentPolicy (per-tx cap, rolling 24h budget, merchant allowlist, inline update_policy limit editing, owner instant revoke, and remove_context_rule cleanup). The browser signs x402 AuthEntries locally via POST /api/x402/agent/prepare + POST /api/x402/agent/pay (legacy HTTP raw secret mode removed and rejected with HTTP 400), while enforce() emits ZERO contract events for public @x402/stellar facilitator compatibility. There is no autonomous background LLM loop: /agents triggers real policy-bounded payments via explicit UI actions.',
              },
            ],
          },
        ],
      },
      {
        id: 'overview-golden-path',
        title: 'Single Freelancer Golden Path',
        keywords: ['golden path', 'walkthrough', 'tour', 'proof'],
        blocks: [
          {
            type: 'paragraph',
            text: 'A designer in Manila or Lagos opens Meridian (live at https://meridian-stellar.onrender.com/) with zero XLM, deploys a gasless Smart Account, sends a CAP-84 MuxedContract (W... address) invoice to a US client, detects the incoming Circle USDC transfer via live RPC events and clicks Reconcile in manual mode to record it on-chain (the automated Golden Path tour runs this reconciliation in Step 2), parks excess USDC above a $10 buffer in XOXNO Lending while live oracles verify parity, pays a Berlin contractor in Circle EURC without getting wrecked by a skewed AMM pool, lets a policy-bounded AI agent session key pay $0.01 x402 APIs while blocking $0.02 over-cap requests and supporting 1-click revoke, and backs up the account with a post-quantum ML-DSA-65 recovery key.',
          },
          {
            type: 'actionLinks',
            links: [
              {
                label: 'Run 2-Minute Live Testnet Tour',
                to: '/tour',
                description: 'Execute all 7 real on-chain Golden Path steps on a fresh Testnet Smart Account with clickable Stellar Expert Tx links.',
              },
              {
                label: 'Inspect Live On-Chain Proof Manifest',
                to: '/proof',
                description: 'Inspect all 5 contract crate WASMs (6 deployed Testnet instances) against live Soroban RPC ledger entries, SEP-58 archive hash, and baseline Tx proofs (manifest-matched on hosted Render Docker; direct local .wasm comparison on local & CI builds).',
              },
            ],
          },
        ],
      },
    ],
  },

  // =========================================================================
  // CHAPTER 2 — Architecture & Protocol 30 Stack
  // =========================================================================
  {
    id: 'architecture',
    number: '02',
    title: 'Architecture & Protocol 30 Stack',
    shortTitle: 'Architecture & Stack',
    summary:
      'End-to-end system map, why Meridian separates responsibilities across five focused Protocol 30 contracts plus canonical OpenZeppelin v0.8.0 Smart Accounts, and exact pinned versions.',
    keywords: ['architecture', 'protocol 30', 'bell', 'openzeppelin', 'stack', 'versions', 'soroban-sdk'],
    subsections: [
      {
        id: 'architecture-map',
        title: 'System Topology',
        keywords: ['diagram', 'topology', 'layers', 'frontend', 'backend', 'contracts'],
        blocks: [
          {
            type: 'diagram',
            id: 'architecture-topology',
            title: 'Meridian Full-Stack Protocol 30 Architecture',
            summary:
              'Interactive 3-tier system topology connecting the React 19 browser signer, 18-route Express backend, canonical OpenZeppelin v0.8.0 Smart Account, and all 5 deployed Stellar Protocol 30 contracts.',
          },
        ],
      },
      {
        id: 'architecture-rationale',
        title: 'Why 5 Focused Contracts + Canonical OZ v0.8.0 Smart Account',
        keywords: ['modular', 'separation', 'openzeppelin', 'canonical', 'zero-admin'],
        blocks: [
          {
            type: 'paragraph',
            text: 'Rather than deploying a monolithic custom wallet contract that duplicates battle-tested account abstraction logic, Meridian builds directly on OpenZeppelin\'s canonical v0.8.0 Smart Account WASM (c514d35e...) and plugs in five tightly scoped Protocol 30 contracts — each with the smallest possible trust surface:',
          },
          {
            type: 'bullets',
            items: [
              {
                lead: 'MeridianMlDsaVerifier (3,310 B):',
                text: 'Completely stateless, zero storage, no admin, non-upgradeable. Isolates Protocol 30 CAP-87 ml_dsa_65_verify so OZ Smart Accounts can verify post-quantum recovery signatures without changing the Smart Account WASM.',
              },
              {
                lead: 'MeridianAgentPolicy (21,380 B):',
                text: 'Implements the exact OZ v0.8.0 Policy ABI (enforce/install/uninstall) while maintaining strict zero-event discipline inside enforce() for @x402/stellar facilitator compatibility.',
              },
              {
                lead: 'InvoiceRouter (16,610 B):',
                text: 'Dedicated CAP-84 muxed invoice registry and CEI-safe payment/reconciliation router, completely decoupled from DeFi or oracle risk.',
              },
              {
                lead: 'OracleGuard (28,805 B):',
                text: 'Shared, reusable multi-oracle price consensus and swap-quote gate consumed by MeridianDeFiRouter (and inspectable off-chain without panicking via inspect_asset). Disclosure: OracleGuard has an admin address to configure oracle feeds, whereas MeridianDeFiRouter is zero-admin and immutable.',
              },
              {
                lead: 'MeridianDeFiRouter (22,349 B):',
                text: 'Non-custodial, zero-admin routing with immutable protocol wiring and isolated per-(owner, asset) XOXNO Lending Position accounts. Two instances share the same WASM hash 73a0d618... (unaudited): Yield & Public Skewed Router (CDZUMBFK...) and Parity Swap Router (CBYJB3D5...).',
              },
            ],
          },
        ],
      },
      {
        id: 'architecture-versions',
        title: 'Exact Pinned Protocol 30 & Dependency Versions',
        keywords: ['versions', 'soroban-sdk', 'stellar-cli', 'smart-account-kit', 'x402', 'noble'],
        blocks: [
          {
            type: 'table',
            caption: 'Verified Toolchain & Runtime Versions',
            headers: ['Component', 'Pinned Version', 'Purpose'],
            monoColumns: [1],
            rows: [
              ['Stellar Network Protocol', 'Protocol 30 ("Bell")', 'Native CAP-84 MuxedContract (W...) & CAP-87 ml_dsa_65_verify on Testnet'],
              ['soroban-sdk', '30.0.0', 'Rust smart contract workspace SDK compiled to wasm32v1-none'],
              ['stellar-cli', '30.1.0', 'Optimized WASM builds, Stellar Registry publication, SEP-58 source archive'],
              ['@stellar/stellar-sdk', '17.5.0', 'Protocol 30 StrKey (W...), XDR, Soroban RPC & Horizon client'],
              ['OpenZeppelin Stellar Accounts', 'v0.8.0 (c514d35e...)', 'Canonical Smart Account WASM, WebAuthn & Ed25519 verifiers'],
              ['smart-account-kit', '0.11.1 (pre-1.0)', 'Browser WebAuthn Passkey Smart Account creation & signing'],
              ['@x402/stellar (+ core, express, fetch)', '2.35.0', 'HTTP 402 payment middleware and Stellar exact payment scheme'],
              ['@noble/post-quantum', '0.8.1', 'FIPS-204 ML-DSA-65 keypair generation and signing (browser & Node)'],
              ['Frontend Stack', 'React 19.3 + Vite 7.3 + Tailwind 4.3', 'Strict TypeScript SPA served on 127.0.0.1:3000 (Vite dev proxy) or Express web/dist'],
            ],
          },
        ],
      },
    ],
  },

  // =========================================================================
  // CHAPTER 3 — Smart Contracts Reference
  // =========================================================================
  {
    id: 'contracts',
    number: '03',
    title: 'Smart Contracts Reference',
    shortTitle: 'Smart Contracts',
    summary:
      'All five deployed Testnet Protocol 30 contracts (plus the parity-pool router instance), live on-chain WASM verification, Stellar Registry names, exported entrypoints, and complete error-code tables (#4001–#7022).',
    keywords: ['contracts', 'contract id', 'wasm', 'registry', 'entrypoints', 'error codes', 'sep-58'],
    subsections: [
      {
        id: 'contracts-deployed',
        title: 'Deployed Testnet Contracts (5 Crates · 6 Instances · 15-Contract Allowlist)',
        keywords: ['CBJI2UDU', 'CB36H7NE', 'CDBFKNKN', 'CASLGWYL', 'CDZUMBFK', 'CBYJB3D5', 'registry', 'wasm', '5', '6', '15'],
        blocks: [
          {
            type: 'paragraph',
            text: 'Contract counts reconciled: Meridian builds 5 distinct Soroban contract crates in contracts/ (MeridianMlDsaVerifier, MeridianAgentPolicy, InvoiceRouter, OracleGuard, MeridianDeFiRouter) and deploys 6 Meridian contract instances on Stellar Testnet because immutable, zero-admin MeridianDeFiRouter is deployed twice from the same WASM hash (73a0d618..., unaudited): Yield & Public Skewed-Pool #7021 Router (CDZUMBFK...) and Parity Swap Router (CBYJB3D5...). The backend relayer enforces a 15-contract static allowlist consisting of those 6 deployed Meridian instances plus 9 external Stellar Testnet ecosystem contracts (USDC/EURC/XLM SACs, OZ WebAuthn & Ed25519 verifiers, XOXNO Controller & Position NFT, Soroswap Public & Parity Routers).',
          },
          {
            type: 'callout',
            callout: {
              tone: 'note',
              title: 'Self-Published Registry (unverified/) & Reproducible Build Verification',
              body: 'All 5 contract crates are registered and WASM-published (v0.1.0) under the self-published unverified/meridian-* namespace on Stellar Registry (CDBL7MNO7UI5OAAIC67UIWKQ4P3S6RVQSFCQXUHUW6TOFCXSYRPNHY4S). Run `npm run verify:wasm:build` locally to rebuild all 5 crates from source and compare local SHA-256 hashes directly against live Stellar Testnet Soroban RPC: Windows (`rustc 1.95.0` + `stellar-cli 30.1.0`, matching the publish host) matches 6/6 deployed instances (5/5 unique crates) byte-for-byte; Linux CI (`ubuntu-latest`) compiles all 5/5 to identical byte sizes with 2/5 exact cross-OS SHA-256 matches (MeridianMlDsaVerifier, OracleGuard) and 3/5 deterministic Linux hashes with OS path-separator drift (never claimed cross-OS matched). Because the hosted Render Docker image omits contracts/ and target/, live /proof honestly reports "On-chain (manifest matched · local build not compared)".',
            },
          },
          { type: 'contracts' },
        ],
      },
      {
        id: 'contracts-errors-mldsa',
        title: 'Error Codes — MeridianMlDsaVerifier (#4100–#4102)',
        keywords: ['4100', '4101', '4102', 'MlDsaVerifierError', 'InvalidKeyLength', 'PublicKeyHashMismatch'],
        blocks: [
          {
            type: 'table',
            headers: ['Code', 'Variant', 'Trigger Condition'],
            monoColumns: [0, 1],
            rows: [
              ['#4100', 'InvalidKeyLength', 'key_data is not exactly 32 bytes (sha256(public_key)).'],
              ['#4101', 'InvalidSigDataLength', 'sig_data is not exactly 5,261 bytes (1,952B pk || 3,309B sig).'],
              ['#4102', 'PublicKeyHashMismatch', 'sha256(sig_data[0..1952]) does not match the committed key_data.'],
            ],
          },
          {
            type: 'callout',
            callout: {
              tone: 'note',
              title: 'Cryptographic Host Trap',
              body: 'If the key commitment matches but the ML-DSA-65 signature, public key encoding, digest, or "meridian-mldsa-v1" context is invalid, Protocol 30 host function ml_dsa_65_verify traps with Error(Crypto, InvalidInput) (surfacing as Error(Auth, InvalidAction) in Smart Account __check_auth).',
            },
          },
        ],
      },
      {
        id: 'contracts-errors-agent-policy',
        title: 'Error Codes — MeridianAgentPolicy (#4001–#4021)',
        keywords: ['4001', '4009', '4010', '4017', '4019', '4020', '4021', 'AgentPolicyError', 'PolicyRevoked', 'PerTxCapExceeded'],
        blocks: [
          {
            type: 'table',
            headers: ['Code', 'Variant', 'Trigger Condition'],
            monoColumns: [0, 1],
            rows: [
              ['#4001', 'NotInstalled', 'No policy is installed for (smart_account, context_rule_id).'],
              ['#4002', 'AlreadyInstalled', 'A policy is already installed for this (smart_account, context_rule_id).'],
              ['#4003', 'OnlyCallContractAllowed', 'Attempted install on a non-CallContract context rule (e.g. Default).'],
              ['#4004', 'AssetMismatch', 'Context rule target contract address does not match params.asset.'],
              ['#4005', 'InvalidLimits', 'max_per_tx <= 0 or daily_limit < max_per_tx.'],
              ['#4006', 'InvalidPeriod', 'period_ledgers == 0.'],
              ['#4007', 'EmptyAllowlist', 'allowed_merchants vector is empty.'],
              ['#4008', 'TooManyMerchants', 'allowed_merchants exceeds MAX_ALLOWED_MERCHANTS (50).'],
              ['#4009', 'PolicyRevoked', 'Policy was revoked by the Smart Account owner kill-switch.'],
              ['#4010', 'PolicyExpired', 'Current ledger exceeds policy expiry_ledger or context rule valid_until.'],
              ['#4011', 'NoAuthenticatedSigners', 'Zero authenticated signers supplied for the context rule.'],
              ['#4012', 'OnlyContractCallAllowed', 'Authorization context is not Context::Contract.'],
              ['#4013', 'AssetNotAllowed', 'Invoked contract does not match the policy\'s locked asset.'],
              ['#4014', 'FunctionNotAllowed', 'Invoked function is not transfer (blocks approve, clawback, etc.).'],
              ['#4015', 'InvalidTransferArgs', 'transfer arguments count != 3 or unexpected ScVal types.'],
              ['#4016', 'InvalidSender', 'transfer from argument does not equal smart_account.'],
              ['#4017', 'MerchantNotAllowed', 'transfer recipient to is not in allowed_merchants.'],
              ['#4018', 'InvalidAmount', 'transfer amount <= 0.'],
              ['#4019', 'PerTxCapExceeded', 'transfer amount exceeds max_per_tx.'],
              ['#4020', 'DailyLimitExceeded', 'Rolling-window spend + amount exceeds daily_limit (or checked_add overflow).'],
              ['#4021', 'SpendHistoryFull', 'Distinct active ledger spend buckets reached MAX_SPEND_ENTRIES (500).'],
            ],
          },
        ],
      },
      {
        id: 'contracts-errors-invoice',
        title: 'Error Codes — InvoiceRouter (#5001–#5012, contract-scoped)',
        keywords: ['5001', '5005', '5006', '5010', '5012', 'InvoiceError', 'InvoiceNotOpen', 'TxAlreadySettled'],
        blocks: [
          {
            type: 'paragraph',
            text: 'Soroban contract errors are contract-scoped: InvoiceRouter #5001–#5012 codes are isolated to CDBFKNKN... and never collide with OracleGuard #5001–#5014 codes.',
          },
          {
            type: 'table',
            headers: ['Code', 'Variant', 'Trigger Condition'],
            monoColumns: [0, 1],
            rows: [
              ['#5001', 'InvalidAmount', 'expected_amount <= 0 in create_invoice.'],
              ['#5002', 'InvalidLabel', 'Invoice label is empty or > 64 bytes (MAX_LABEL_LEN).'],
              ['#5003', 'InvalidMemoNote', 'memo_note exceeds 128 bytes (MAX_MEMO_NOTE_LEN).'],
              ['#5004', 'InvalidExpiry', 'Non-zero expires_at is <= current ledger timestamp.'],
              ['#5005', 'InvoiceNotFound', 'No stored invoice exists for invoice_id.'],
              ['#5006', 'InvoiceNotOpen', 'Invoice is already Paid or Cancelled (prevents double-pay).'],
              ['#5007', 'InvoiceExpired', 'Current ledger timestamp >= invoice.expires_at.'],
              ['#5008', 'InsufficientPayment', 'Payment amount <= 0 or < invoice.expected_amount.'],
              ['#5009', 'UnauthorizedOwner', 'Caller does not match invoice.owner on reconcile or cancel.'],
              ['#5010', 'TxAlreadySettled', 'Direct-transfer tx_hash_ref was already settled (replay protection).'],
              ['#5011', 'InvalidTxRef', 'tx_hash_ref is all-zero 32 bytes.'],
              ['#5012', 'InvoiceIdOverflow', 'Monotonic u64 invoice ID counter overflowed u64::MAX.'],
            ],
          },
        ],
      },
      {
        id: 'contracts-errors-oracle',
        title: 'Error Codes — OracleGuard (#5001–#5014, contract-scoped)',
        keywords: ['5001', '5005', '5006', '5009', '5010', '5013', '5014', 'OracleGuardError', 'OracleDivergenceExceeded'],
        blocks: [
          {
            type: 'paragraph',
            text: 'Soroban contract errors are contract-scoped: OracleGuard #5001–#5014 codes are isolated to CASLGWYL... and never collide with InvoiceRouter #5001–#5012 codes.',
          },
          {
            type: 'table',
            headers: ['Code', 'Variant', 'Trigger Condition'],
            monoColumns: [0, 1],
            rows: [
              ['#5001', 'NotInitialized', 'Admin storage entry missing.'],
              ['#5002', 'InvalidConfig', 'Invalid source count (1..=5), min_sources, max_age_secs, bounds, or decimals.'],
              ['#5003', 'DuplicateSource', 'Duplicate oracle source entry inside config.sources.'],
              ['#5004', 'AssetNotConfigured', 'Requested asset has no stored AssetGuardConfig.'],
              ['#5005', 'InsufficientFreshSources', 'Fewer than min_sources fresh, valid oracles responded.'],
              ['#5006', 'AllSourcesStale', 'All configured oracle sources were stale or reported timestamp 0.'],
              ['#5007', 'FutureTimestampSkew', 'Oracle reported timestamp > ledger_timestamp + 300s (MAX_FUTURE_SKEW_SECS).'],
              ['#5008', 'ZeroOrNegativePrice', 'Oracle source(s) returned <= 0 (or downscaled to 0).'],
              ['#5009', 'PriceOutOfBounds', 'Computed 14-decimal USD median fell outside [min_price, max_price].'],
              ['#5010', 'OracleDivergenceExceeded', 'Spread (max - min) * 10,000 / median exceeded max_deviation_bps.'],
              ['#5011', 'InvalidAmount', 'Swap amount_in <= 0 or computed fair_out / min_acceptable_out rounded to 0.'],
              ['#5012', 'InvalidSlippageBps', 'max_slippage_bps exceeded MAX_SLIPPAGE_BPS (5,000 = 50%).'],
              ['#5013', 'SwapRateDeviationExceeded', 'actual_or_min_out < oracle-guarded min_acceptable_out.'],
              ['#5014', 'MathOverflow', 'Overflow during price normalization or 256-bit swap quote calculation.'],
            ],
          },
        ],
      },
      {
        id: 'contracts-errors-defi',
        title: 'Error Codes — MeridianDeFiRouter (#7001–#7022)',
        keywords: ['7001', '7007', '7008', '7014', '7021', '7022', 'DeFiRouterError', 'SwapPriceGuardRefused'],
        blocks: [
          {
            type: 'table',
            headers: ['Code', 'Variant', 'Trigger Condition'],
            monoColumns: [0, 1],
            rows: [
              ['#7001', 'NotInitialized', 'Immutable RouterConfig missing in instance storage.'],
              ['#7002', 'InvalidConfig', 'Constructor address equals router self or unreachable dependency.'],
              ['#7003', 'InvalidOwner', 'owner / payer address equals router contract itself.'],
              ['#7004', 'InvalidRecipient', 'recipient address equals router contract itself.'],
              ['#7005', 'InvalidBufferAmount', 'buffer_amount < 0.'],
              ['#7006', 'InvalidAmount', 'amount <= 0 or measured transferred delta mismatch.'],
              ['#7007', 'NothingAboveBuffer', 'Owner live token balance does not exceed configured buffer.'],
              ['#7008', 'NoYieldPosition', 'Owner has no active XOXNO Lending position for this asset.'],
              ['#7009', 'InsufficientYieldBalance', 'Requested withdrawal exceeds live XOXNO collateral balance.'],
              ['#7010', 'PositionMarketMismatch', 'hub_id or spoke_id does not match active XOXNO position.'],
              ['#7011', 'PositionOwnershipMismatch', 'XOXNO Position NFT is not owned by this router contract.'],
              ['#7012', 'PositionAttributesMismatch', 'XOXNO account mode != Normal or spoke_id mismatch.'],
              ['#7013', 'XoxnoAccountLookupFailed', 'XOXNO Controller account_exists or NFT owner_of call failed.'],
              ['#7014', 'XoxnoSupplyFailed', 'XOXNO Controller supply returned invalid account_id (0).'],
              ['#7015', 'XoxnoWithdrawFailed', 'XOXNO Controller withdraw returned missing or non-positive payout.'],
              ['#7016', 'IdenticalAssets', 'asset_in == asset_out in swap_and_pay.'],
              ['#7017', 'SlippageTooHigh', 'max_slippage_bps > MAX_SLIPPAGE_BPS (5,000 = 50%).'],
              ['#7018', 'InvalidSwapPath', 'path length not in 2..=6, endpoints mismatch, or duplicate adjacent hops.'],
              ['#7019', 'DeadlineExpired', 'ledger.timestamp() >= deadline.'],
              ['#7020', 'SwapRouteUnavailable', 'Soroswap Router failed to quote path or resolve pair address.'],
              ['#7021', 'SwapPriceGuardRefused', 'AMM pre-quote or actual swap output fell below OracleGuard floor.'],
              ['#7022', 'ArithmeticOverflow', 'Checked integer arithmetic overflowed or underflowed.'],
            ],
          },
        ],
      },
    ],
  },

  // =========================================================================
  // CHAPTER 4 — Deep Technical Innovations
  // =========================================================================
  {
    id: 'innovations',
    number: '04',
    title: 'Deep Technical Innovations',
    shortTitle: 'Deep Innovations',
    summary:
      'Four engineering breakthroughs unique to Meridian on Stellar Protocol 30: zero-event x402 agent policies, CAP-84 W... muxed contract reconciliation, 3-oracle fail-closed AMM guards, and CAP-87 ML-DSA-65 recovery.',
    keywords: ['innovations', 'x402', 'zero-event', 'cap-71', 'cap-84', 'cap-87', 'muxed', 'oracle', 'ml-dsa-65'],
    subsections: [
      {
        id: 'innovation-x402-zero-event',
        title: '1. Why Stock OZ SpendingLimitPolicy & CAP-71 Fail @x402/stellar — and How MeridianAgentPolicy Solves It',
        keywords: ['x402', 'SpendingLimitPolicy', 'CAP-71', 'zero-event', 'facilitator', 'invalid_exact_stellar_payload_event_not_transfer'],
        blocks: [
          {
            type: 'paragraph',
            text: 'Public @x402/stellar facilitators (exact/facilitator/scheme.ts) validate incoming signed Soroban transactions by simulating them and inspecting ALL emitted contract events. Their exact-scheme invariant requires that the transaction emit ONLY the single Stellar Asset Contract transfer event ["transfer", from, to] with exact payTo and amount. Any extra contract event triggers immediate rejection: invalid_exact_stellar_payload_event_not_transfer.',
          },
          {
            type: 'callout',
            callout: {
              tone: 'fail-closed',
              title: 'Why Stock SpendingLimitPolicy & CAP-71 Hooks Break Public x402 Facilitators',
              body: 'OpenZeppelin\'s stock SpendingLimitPolicy::enforce() publishes a SpendingLimitEnforced contract event on every authorized spend. Similarly, CAP-71 token transfer hooks or wrapper contracts emit secondary contract events. Both cause public @x402/stellar facilitators (including OpenZeppelin Channels x402) to reject the payment before submission.',
            },
          },
          {
            type: 'paragraph',
            text: 'MeridianAgentPolicy solves this cleanly while plugging straight into canonical OpenZeppelin v0.8.0 Smart Accounts: inside enforce(), it validates smart_account.require_auth(), non-empty authenticated_signers, revocation, expiry, CallContract(asset), fn_name == "transfer", from == smart_account, merchant allowlist, per-tx cap, and rolling-window cumulative spend — then writes the coalesced SpendEntry bucket and 100-item FIFO AgentReceipt directly to persistent storage while emitting ZERO contract events. Management events (Installed, Revoked, Unrevoked, Updated) are only published on admin calls, never during enforce().',
          },
          {
            type: 'code',
            block: {
              title: 'Verified Live Testnet Proof (TX de370d26... & TX 26110e58...)',
              language: 'text',
              code: `Enforcing Simulation & Confirmed TransactionMetaV4.operations[0].events:
  Total contract events emitted: 1
    [0] contract = CBIELTK6... (Circle Testnet USDC SAC)
        topics   = ["transfer", "CACWE7T4...", "GC4FPCNS..."]
        data     = 100000 ($0.01 Circle USDC)
  MeridianAgentPolicy contract events during enforce(): 0
  On-chain persistent state persisted silently:
    get_spent_in_period() = 100000 stroops ($0.01)
    get_receipts().len()  = 1`,
            },
          },
        ],
      },
      {
        id: 'innovation-cap84-muxed',
        title: '2. Protocol 30 CAP-84 W... Muxed Contracts & to_muxed_id RPC Reconciliation',
        keywords: ['cap-84', 'muxed', 'W...', 'ScAddress', 'to_muxed_id', 'getEvents', 'SEP-7'],
        blocks: [
          {
            type: 'diagram',
            id: 'cap84-muxed-flow',
            title: 'Protocol 30 CAP-84 W... Muxed Invoice Dual-Rail Settlement',
            summary:
              'Animated packet flow contrasting Rail 1 direct W... Circle USDC transfers reconciled via RPC getEvents (to_muxed_id) against Rail 2 atomic InvoiceRouter.pay_invoice.',
          },
          {
            type: 'paragraph',
            text: 'Under Stellar Protocol 30 CAP-84, any contract address (C...) can be combined with a 64-bit multiplexing ID to produce a native W... muxed contract address (ScAddress::MuxedContract). When a CAP-84-capable Stellar client or direct SAC transfer sends Circle USDC to a W... address, the SAC credits the underlying C... Smart Account balance without running a receive hook, and emits a SAC transfer event whose data map includes { amount: i128, to_muxed_id: u64 }. Note: third-party Testnet wallet support for W... addresses and SEP-7 QR links varies across wallets, so Meridian verifies Rail 1 live via direct SAC transfer and the disclosed Testnet client payer.',
          },
          {
            type: 'code',
            block: {
              title: 'On-Chain CAP-84 MuxedAddress XDR Synthesis (contracts/invoice-router/src/lib.rs)',
              language: 'text',
              code: `Input  ScVal::Address -> ScAddress::Contract (C..., 40 bytes):
  [0,0,0,18] || [0,0,0,1] || contract_id[32]

Output ScVal::Address -> ScAddress::MuxedContract (W..., CAP-84, 48 bytes):
  [0,0,0,18] || [0,0,0,5] || invoice_id_be[8] || contract_id[32]

Example (Invoice #1003 on Smart Account CBXIY7BL...):
  W... = WBXIY7BLICWFHZHPDZR7O6UHYM5RS67TTDA2U74TUJLDTPTQPSWISAAAAAAAAAAD5NMJU`,
            },
          },
          {
            type: 'bullets',
            items: [
              {
                lead: 'Rail 1 — Direct W... Transfer + Owner-Attested RPC Reconciliation:',
                text: 'Direct Circle USDC SAC transfers to W... (verified live via direct SAC calls and the disclosed Testnet client payer; external Testnet wallet W.../SEP-7 support varies) are detected by scanning Soroban RPC getEvents across the RPC retention window (flagging olderThanScanWindow when an open invoice predates retention). Because Soroban contracts cannot inspect historical SAC transfers directly, clicking Reconcile signs an owner-attested record_muxed_settlement receipt replay-protected on-chain by SettledTx(tx_hash_ref) -> #5010 TxAlreadySettled. Open invoices can also be cancelled on-chain via InvoiceRouter.cancel_invoice.',
              },
              {
                lead: 'Rail 2 — Atomic InvoiceRouter.pay_invoice:',
                text: 'For Soroban-native payers, pay_invoice synthesizes the CAP-84 MuxedAddress on-chain via ToXdr/FromXdr, updates invoice status to Paid first (CEI), and executes TokenClient::transfer(payer, to_mux, amount) so the SAC event still carries to_muxed_id = invoice_id.',
              },
            ],
          },
        ],
      },
      {
        id: 'innovation-3oracle-amm',
        title: '3. Live 3-Oracle Fail-Closed Guard & Skewed Public AMM Protection',
        keywords: ['oracle', 'reflector', 'redstone', 'chainlink', 'median', 'spread', '7021', 'skewed', 'parity'],
        blocks: [
          {
            type: 'diagram',
            id: 'oracle-guard-amm',
            title: 'Live 3-Oracle Fail-Closed Guard vs Skewed & Parity AMM Pools',
            summary:
              'Visualizes live Reflector, RedStone, and Chainlink Proxy aggregation inside OracleGuard and how MeridianDeFiRouter blocks distorted public pools (#7021) while approving parity payouts.',
          },
          {
            type: 'paragraph',
            text: 'OracleGuard eliminates single-oracle failure and stale-price exploits by aggregating live Stellar Testnet feeds on-chain via try_invoke_contract so one reverting oracle cannot brick consensus while strictly failing closed whenever quorum or divergence bounds fail. Honest Testnet disclosures: (1) EURC uses Reflector CEX + Reflector FX + Chainlink Proxy (Reflector CEX and FX share the Reflector provider, whereas USDC & XLM combine Reflector CEX + RedStone + Chainlink Proxy); (2) Chainlink on Testnet is a Proxy contract (CBUF6IAD...); (3) push feeds validate within 24h heartbeat freshness windows ("valid within heartbeat").',
          },
          {
            type: 'table',
            caption: 'Live Stellar Testnet Oracle Feeds Consumed by OracleGuard (CASLGWYL...)',
            headers: ['Asset', 'Live Configured Sources (3/3)', 'Normalization & Heartbeat Rules', 'Baseline Snapshot Reading'],
            monoColumns: [0],
            rows: [
              ['USDC', 'Reflector CEX + RedStone + Chainlink Proxy', '14-dec USD median, min 2/3 valid within heartbeat (24h push window), future skew <= 300s', '$0.999700 (3/3 valid within heartbeat, 0 bps spread)'],
              ['XLM', 'Reflector CEX + RedStone + Chainlink Proxy', 'RedStone U256 (8 dec, ms->s) & Chainlink Proxy I256 normalized to 1e14', '$0.120811 (3/3 valid within heartbeat, 15 bps spread)'],
              ['EURC', 'Reflector CEX + Reflector FX + Chainlink Proxy', 'Reflector CEX/FX share provider; cross-oracle spread <= max_deviation_bps', '$1.069500 (3/3 valid within heartbeat, 16 bps spread)'],
            ],
          },
          {
            type: 'callout',
            callout: {
              tone: 'fail-closed',
              title: 'Why the Public Testnet Soroswap USDC/EURC Pool Fails Closed (#7021)',
              body: 'Because Testnet lacks profit-seeking arbitrageurs, the public Soroswap Testnet USDC/EURC pool (CDA3ZNR4...) trades far off real FX parity. MeridianDeFiRouter (Public Skewed Router CDZUMBFK...) refuses swaps against it with #7021 SwapPriceGuardRefused BEFORE pulling a single stroop from the payer (verified via live Soroban RPC enforcing simulation without wasting fees on a guaranteed-revert tx). To also prove passing end-to-end swap_and_pay with real Circle EURC, Parity Swap Router (CBYJB3D5..., same WASM hash 73a0d618..., unaudited) routes against an unmodified canonical Soroswap v1 pool (CDAVONSW...) seeded at live 3-oracle parity (maintained within OracleGuard bounds by on-chain AMM rebalance keeper).',
            },
          },
        ],
      },
      {
        id: 'innovation-cap87-mldsa',
        title: '4. Protocol 30 CAP-87 FIPS-204 ML-DSA-65 Recovery (sha256(pk) Commitment)',
        keywords: ['cap-87', 'ml-dsa-65', 'fips-204', 'post-quantum', 'sha256', 'meridian-mldsa-v1', '5261'],
        blocks: [
          {
            type: 'diagram',
            id: 'mldsa-recovery',
            title: 'Protocol 30 CAP-87 FIPS-204 ML-DSA-65 Recovery Pipeline',
            summary:
              'Shows how browser @noble/post-quantum keys map to a 32-byte sha256(pk) OZ v0.8.0 commitment and verify a 3,309-byte raw ML-DSA-65 signature inside a 5,261-byte sigData wire envelope (1,952-byte pubkey + 3,309-byte sig) via native ml_dsa_65_verify.',
          },
          {
            type: 'paragraph',
            text: 'OpenZeppelin v0.8.0 Smart Accounts enforce MAX_EXTERNAL_KEY_SIZE = 256 bytes on stored external signer key_data, whereas a FIPS-204 ML-DSA-65 public key is 1,952 bytes and its raw signature is 3,309 bytes (5,261 bytes combined in the sigData wire envelope). MeridianMlDsaVerifier bridges this cleanly without modifying OpenZeppelin\'s canonical v0.8.0 Smart Account contract:',
          },
          {
            type: 'bullets',
            items: [
              {
                lead: '32-Byte Key Commitment:',
                text: 'The Smart Account stores Signer::External(MLDSA_VERIFIER_ID, sha256(public_key)) — exactly 32 bytes, fitting comfortably under the 256-byte limit and matching Ed25519 canonical key semantics.',
              },
              {
                lead: '3,309-Byte Signature Inside 5,261-Byte Wire sigData:',
                text: 'During authorization, the client passes public_key (1,952 bytes) || raw ML-DSA-65 signature (3,309 bytes) = 5,261-byte sigData envelope as raw ScVal::Bytes in AuthPayload.signers. MeridianMlDsaVerifier recomputes sha256(sig_data[0..1952]), verifies exact equality against key_data (#4102 if mismatched), and invokes Env::crypto().ml_dsa_65_verify(&pk, &hash, &sig, b"meridian-mldsa-v1").',
              },
              {
                lead: 'Mandatory Domain Separation Context:',
                text: 'Every signature is bound to the 17-byte ASCII context "meridian-mldsa-v1" over OZ v0.8.0\'s 32-byte sha256(XDR(AuthDigestPreimage)). Signatures made with an empty context or any other context are rejected by the Protocol 30 host.',
              },
            ],
          },
        ],
      },
    ],
  },

  // =========================================================================
  // CHAPTER 5 — Backend & Live x402 API Reference
  // =========================================================================
  {
    id: 'api',
    number: '05',
    title: 'Backend & Live x402 API Reference',
    shortTitle: 'Backend & x402 API',
    summary:
      'Complete specification of all 18 core API routes (+ 3 /api/relayer/faucet/* compatibility aliases), the 15-contract allowlisted gasless relayer security model, and the zero-secret browser-signed x402 v2 payment negotiation flow.',
    keywords: ['api', 'express', 'routes', 'relayer', 'allowlist', 'x402', '402', 'prepare', 'PAYMENT-SIGNATURE', 'PAYMENT-RESPONSE'],
    subsections: [
      {
        id: 'api-routes-catalog',
        title: '18 Core API Routes (+ 3 /api/relayer/faucet/* Compatibility Aliases)',
        keywords: ['health', 'summary', 'rules', 'invoices', 'oracles', 'agents', 'proof', 'relayer', 'faucet', 'prepare', 'fx-brief', 'yield-brief'],
        blocks: [
          {
            type: 'paragraph',
            text: 'The Meridian backend (server/index.mjs, default port 4020 — proxied at /api from Vite on http://localhost:3000 in dev, or serving web/dist + API together on http://localhost:4020 via npm start) exposes 18 core API routes (7 Indexer/Proof including GET /api/account/:contractId/rules/:ruleId + 3 Relayer + 3 Faucet + 5 x402 including POST /api/x402/agent/prepare) plus 3 /api/relayer/faucet/* compatibility aliases (21 total mounted routes). Read endpoints return { ok: true, data, fetchedAt, ledger } on success and sanitized { ok: false, error, code } errors with zero secret leakage.',
          },
          { type: 'apiRoutes' },
        ],
      },
      {
        id: 'api-relayer-security',
        title: 'Gasless Relayer 15-Contract Allowlist & Security Model',
        keywords: ['relayer', 'allowlist', '15-contract', '403', 'leeway', 'cpuInstructions', 'rate limit', 'ssrf'],
        blocks: [
          {
            type: 'callout',
            callout: {
              tone: 'security',
              title: 'Defense-in-Depth Relayer Policy (server/relayer.mjs)',
              body: 'Every submitted { func, auth } or { xdr } payload is parsed and recursively inspected across the entire Soroban authorization invocation tree (depth <= 16) before sponsorship. Any call targeting an unallowlisted contract returns HTTP 403 UNAUTHORIZED (verified live against rogue contract CAOGINIU...).',
            },
          },
          {
            type: 'bullets',
            items: [
              {
                lead: '15-Contract Static Allowlist:',
                text: 'Permits only Meridian\'s 6 deployed contract instances (ML-DSA Verifier, Agent Policy, Invoice Router, Oracle Guard, DeFi Router Public & Parity), 3 official SACs (USDC, EURC, XLM), 2 canonical OZ verifiers (WebAuthn, Ed25519), XOXNO Controller + Position NFT, and Soroswap Public + Parity Routers.',
              },
              {
                lead: 'Dynamic Canonical OZ Smart Account Verification:',
                text: 'Any C... Smart Account target is verified live via rpcServer.getContractInstance(contractId) to confirm its executable matches canonical OZ v0.8.0 WASM c514d35e... (and createContract ops are restricted solely to that WASM hash).',
              },
              {
                lead: 'DeFi CPU Instruction Leeway (+2,000,000):',
                text: 'Simulations touching MeridianDeFiRouter / XOXNO automatically attach instructionLeeway: { cpuInstructions: 2_000_000 } to help avoid resource-bound failures when compound interest accrues between simulation and ledger inclusion.',
              },
              {
                lead: 'Sponsor Anti-Spoofing, HTTP Security Headers, Rate Limits & Secret Scrubbing:',
                text: 'Blocks transactions whose source is the server sponsor G-account; sends strict HTTP security headers on all responses (Content-Security-Policy with SHA-256 hashed inline script and no unsafe-inline in script-src, X-Frame-Options: DENY, X-Content-Type-Options: nosniff, Referrer-Policy, Permissions-Policy preserving WebAuthn); derives client IP from req.socket.remoteAddress (only enabling Express trust proxy when MERIDIAN_TRUST_PROXY is explicitly set, never trusting raw x-forwarded-for); enforces 120 req/min on relayer plus a stricter dedicated faucetRateLimiter (12 req/min per IP, 10s per-target-contract cooldown and 30 USDC/hour per-account cumulative cap on /api/faucet/fund-account, optional MERIDIAN_FAUCET_TOKEN header gate); binds Vite dev/preview strictly to 127.0.0.1; restricts /api/x402/agent/pay to loopback /api/x402/paid/* with HTTP 400 rejection of raw secret fields; and scrubs TESTNET_DEPLOYER_SECRET / OZ_API_KEY from all logs and error responses.',
              },
            ],
          },
        ],
      },
      {
        id: 'api-x402-flow',
        title: 'Zero-Secret Browser-Signed x402 v2 Flow (prepare → Local Sign → pay)',
        keywords: ['402', 'prepare', 'PAYMENT-REQUIRED', 'PAYMENT-SIGNATURE', 'PAYMENT-RESPONSE', 'facilitator', 'openzeppelin_channels', 'zero-secret'],
        blocks: [
          {
            type: 'diagram',
            id: 'x402-zero-secret',
            title: 'Zero-Secret Browser-Signed x402 v2 Protocol',
            summary:
              'Animated sequence diagram proving the ephemeral Ed25519 agent secret stays inside the browser vault during prepare, local Ed25519 AuthEntry signing, and live x402 settlement.',
          },
          {
            type: 'callout',
            callout: {
              tone: 'security',
              title: 'Raw Secret HTTP Mode Removed (HTTP 400 secret_not_allowed)',
              body: 'POST /api/x402/agent/pay strictly requires browser-signed signedTxXdr or paymentSignatureHeader and rejects any raw secret-key field with HTTP 400 secret_not_allowed. Both the web UI and automated Phase 3 E2E suites use the zero-secret prepare + local Ed25519 signing flow; the offline Node helper in server/x402-agent.mjs is never exposed over HTTP.',
            },
          },
          {
            type: 'code',
            block: {
              title: 'Inspect Live x402 Catalog & Trigger HTTP 402 Challenge via curl',
              language: 'bash',
              code: `# 1. Inspect live merchant payTo, active facilitator & priced routes
curl -s http://127.0.0.1:4020/api/x402/info | jq

# 2. Request a paid route without payment -> returns HTTP 402 + PAYMENT-REQUIRED header
curl -i http://127.0.0.1:4020/api/x402/paid/fx-brief`,
            },
          },
        ],
      },
    ],
  },

  // =========================================================================
  // CHAPTER 6 — Quickstart & Judge Verification Guide
  // =========================================================================
  {
    id: 'quickstart',
    number: '06',
    title: 'Quickstart & Judge Verification Guide',
    shortTitle: 'Quickstart & Judging',
    summary:
      'Zero-setup Live Testnet Demo (https://meridian-stellar.onrender.com/tour), reconciled 5/6/15 contract counts, local clone-and-run commands, .env guide, Rust/JS tests, automated Phase 1/2/3 Testnet E2E, and SEP-58 verification.',
    keywords: ['quickstart', 'live demo', 'render', 'install', 'env', 'judge', 'tour', 'e2e', 'phase1', 'phase2', 'phase3', 'sep-58'],
    subsections: [
      {
        id: 'quickstart-run',
        title: 'Option A: Live Testnet Demo (2 Min, Zero Setup) vs Option B: Local Run',
        keywords: ['render', 'meridian-stellar.onrender.com', 'git clone', 'npm install', 'npm run dev', 'localhost:3000', 'localhost:4020', 'troubleshooting', '5', '6', '15'],
        blocks: [
          {
            type: 'callout',
            callout: {
              tone: 'note',
              title: '▶ Live Testnet Demo (Recommended — Zero Setup)',
              body: 'Open https://meridian-stellar.onrender.com/tour (app home: https://meridian-stellar.onrender.com/) and click "Run Full Golden Path" to verify all 7 live Stellar Testnet transactions and itemized USDC reconciliation in ~2 minutes with zero local install. Note: hosted Render Docker omits contracts/ and target/, so live /proof honestly displays "On-chain (manifest matched · local build not compared)" while local & CI builds verify compiled .wasm bytes directly.',
            },
          },
          {
            type: 'table',
            caption: 'Contract Counts Reconciliation (5 Crates · 6 Deployed Instances · 15-Contract Allowlist)',
            headers: ['Count', 'Scope & Exact Breakdown'],
            monoColumns: [0],
            rows: [
              ['5 crates', 'Distinct Soroban Rust crates built in contracts/: MeridianMlDsaVerifier, MeridianAgentPolicy, InvoiceRouter, OracleGuard, MeridianDeFiRouter (all self-published under unverified/meridian-*).'],
              ['6 instances', 'Deployed Meridian Testnet contract IDs: MeridianDeFiRouter is immutable and zero-admin, so it is deployed twice from WASM 73a0d618... (Yield & Skewed-Pool #7021 Demo Router CDZUMBFK... + Parity Swap Router CBYJB3D5...).'],
              ['15-contract allowlist', 'Backend relayer static allowlist (server/config.mjs): those 6 deployed Meridian instances + 9 external Stellar Testnet contracts (USDC/EURC/XLM SACs, OZ WebAuthn & Ed25519 verifiers, XOXNO Controller & Position NFT, Soroswap Public & Parity Routers), plus live OZ v0.8.0 Smart Account WASM verification.'],
            ],
          },
          {
            type: 'code',
            block: {
              title: 'Option B — Local Reproducible Verification (Node 22+ Only — No Rust or Stellar CLI Required)',
              language: 'bash',
              code: `git clone https://github.com/jubayir-hub-69/Meridian.git
cd Meridian

# Copy pre-configured Stellar Testnet template (all 6 deployed Meridian instances included)
cp .env.example .env

# Install root backend + web frontend deps
npm install
npm run web:install

# Boot Express API (http://127.0.0.1:4020) + Vite React UI (http://localhost:3000)
npm run dev

# Production single-port mode: built web/dist + API together on http://localhost:4020
# npm run web:build && npm start`,
            },
          },
          {
            type: 'callout',
            callout: {
              tone: 'note',
              title: 'OZ_API_KEY Is Optional (Keyless Fallback Disclosure)',
              body: 'You do NOT need an OpenZeppelin Channels API key to run or verify Meridian. Without OZ_API_KEY, x402 falls back to the keyless public Testnet facilitator (https://testnet.agentsmith.xyz/facilitator) — note that this differs from the openzeppelin_channels facilitator used in the verified baseline proof tx (26110e58...). For local gasless sponsorship without OZ_API_KEY, set TESTNET_DEPLOYER_SECRET=S... using any Friendbot-funded Testnet keypair.',
            },
          },
          {
            type: 'bullets',
            items: [
              {
                lead: 'Quick Troubleshooting — Step 2 RPC Lag:',
                text: 'Public Soroban Testnet RPC replicas occasionally lag 1–2 ledgers behind a newly paid invoice. Tour Step 2 polls automatically and is idempotent on retry (zero duplicate paid invoices).',
              },
              {
                lead: 'Quick Troubleshooting — Account Switching & Passkeys:',
                text: 'Creating a second Ed25519 or Passkey Smart Account (auto-funded with 15 Testnet USDC) never overwrites your previous account — switch anytime in the topbar Account Switcher ("Your Saved Accounts"). Tour Step 1 automatically reuses an existing funded signing account.',
              },
            ],
          },
        ],
      },
      {
        id: 'quickstart-env',
        title: 'Key .env.example Variables',
        keywords: ['env', 'PORT', 'OZ_API_KEY', 'TESTNET_DEPLOYER_SECRET', 'SOROBAN_RPC_URL'],
        blocks: [
          {
            type: 'table',
            headers: ['Variable', 'Default / Requirement', 'Description'],
            monoColumns: [0],
            rows: [
              ['PORT', '4020', 'Express backend port (Vite proxies /api -> http://127.0.0.1:4020 in dev).'],
              ['SOROBAN_RPC_URL / HORIZON_URL', 'Testnet defaults', 'Live Stellar Testnet Soroban RPC & Horizon endpoints.'],
              ['MLDSA_VERIFIER_ID .. DEFI_ROUTER_PARITY_ID', 'Pre-filled defaults', 'All 6 deployed Testnet contract instances (also defaulted in server/config.mjs).'],
              ['TESTNET_DEPLOYER_SECRET', 'Optional (local .env)', 'Friendbot-funded Testnet S... key for local fee-sponsor fallback & CLI E2E scripts. Never commit!'],
              ['OZ_API_KEY', 'Optional (local .env)', 'OpenZeppelin Channels Testnet key for hosted gasless relayer + primary x402 facilitator.'],
              ['X402_MERCHANT_ADDRESS', 'Auto-provisioned if blank', 'Testnet G... merchant recipient with Circle USDC trustline for x402 paid APIs.'],
            ],
          },
        ],
      },
      {
        id: 'quickstart-e2e',
        title: '5-Minute UI Tour, CLI E2E Suites & SEP-58 Check',
        keywords: ['e2e:phase1', 'e2e:phase2', 'e2e:phase3', 'archive', 'sep-58', 'tour'],
        blocks: [
          {
            type: 'paragraph',
            text: 'Judges can verify every single MVP capability interactively in the browser at /tour ("Run Full Golden Path" executes all 7 real Stellar Testnet steps sequentially) or via automated Node CLI suites:',
          },
          {
            type: 'code',
            block: {
              title: 'Full Setup Verification: Rust Tests, Live Testnet E2E & SEP-58 Archive',
              language: 'bash',
              code: `# Rust Soroban workspace tests & Clippy (baseline: 89 passed, 0 Clippy warnings)
cargo test --workspace --locked
cargo clippy --workspace --all-targets --locked -- -D warnings

# Backend & regression JS unit tests (105 offline tests: security headers, CSP, WASM verification, relayer, x402, indexer & UI state guards)
npm test

# Phase 1 E2E: ML-DSA-65 PQ transfer + Zero-Event MeridianAgentPolicy + #4019/#4017/#4009 proofs
npm run e2e:phase1

# Phase 2 E2E: CAP-84 W... invoices + Live 3-Oracle Guard + XOXNO yield + Skewed (#7021) & Parity EURC swap
npm run e2e:phase2

# Phase 3 E2E: Express server + Relayer 403 check + Live x402 $0.01 settlement + 0 secret leaks
npm run e2e:phase3

# Production frontend check & standalone server (built UI + API together on http://localhost:4020)
npm run web:typecheck && npm run web:build && npm start

# Rebuild all 5 contracts fresh from source & verify local WASM hashes directly against live Testnet RPC
npm run verify:wasm:build

# SEP-58 reproducible source archive check (stellar-cli 30.1.0; excludes .env via .gitignore)
stellar contract build archive --dry-run`,
            },
          },
          {
            type: 'actionLinks',
            links: [
              {
                label: 'Open 5-Minute Live Testnet Tour',
                to: '/tour',
                description: 'Step-by-step or 1-click full Golden Path execution right inside the app.',
              },
              {
                label: 'Open Live Proof Manifest',
                to: '/proof',
                description: 'Inspect live RPC WASM hashes and baseline Stellar Expert proofs.',
              },
            ],
          },
        ],
      },
    ],
  },

  // =========================================================================
  // CHAPTER 7 — Security Model, Honest Status Matrix & Limits
  // =========================================================================
  {
    id: 'security',
    number: '07',
    title: 'Security Model, Honest Status Matrix & Limits',
    shortTitle: 'Security & Limits',
    summary:
      'Least-privilege signer architecture, fail-closed guarantees across every layer, explicit Working vs Roadmap status matrix, public component attribution, and transparent hackathon limits.',
    keywords: ['security', 'honest', 'limits', 'roadmap', 'confidential tokens', 'audit', 'attribution', 'zero-admin'],
    subsections: [
      {
        id: 'security-guarantees',
        title: 'Least-Privilege & Fail-Closed Guarantees',
        keywords: ['least-privilege', 'zero-admin', 'fail-closed', 'custody', 'kill-switch'],
        blocks: [
          {
            type: 'table',
            headers: ['Layer', 'Security Mechanism', 'Fail-Closed Behavior'],
            rows: [
              ['Smart Account Signers', 'Scoped OZ v0.8.0 Context Rules (Default Owner vs CallContract(USDC_SAC) Agent vs CAP-87 ML-DSA Recovery)', 'Agent key physically cannot call revoke(), InvoiceRouter, DeFiRouter, or any token other than Circle USDC.'],
              ['MeridianMlDsaVerifier', 'Stateless, zero storage, no admin, non-upgradeable, mandatory "meridian-mldsa-v1" context', 'Any length mismatch (#4100/#4101), pk hash mismatch (#4102), or 1-bit signature flip aborts auth.'],
              ['MeridianAgentPolicy', 'Enforces asset, fn=="transfer", from==SA, merchant allowlist, per-tx cap, rolling budget, expiry, revoke', 'Reverts with typed #4001–#4021 error; zero events emitted on enforce().'],
              ['OracleGuard', 'Admin-configured feeds — USDC/XLM: Reflector CEX + RedStone + Chainlink Proxy; EURC: Reflector CEX + Reflector FX + Chainlink Proxy (24h heartbeat windows)', 'Aborts on < min_sources (#5005), staleness (#5006), future skew (#5007), out-of-bounds (#5009), or spread (#5010). Note: OracleGuard has an admin role for feed updates.'],
              ['MeridianDeFiRouter', 'Non-custodial, zero-admin routing: immutable constructor wiring, no upgrade key, no sweep, isolated XOXNO Position NFTs', 'Refuses yield supply if OracleGuard fails; refuses skewed AMM swaps (#7021) before pulling funds.'],
              ['Backend Relayer & x402', '15-contract static allowlist (6 Meridian + 9 external) + live OZ WASM verification, zero-secret browser x402 AuthEntry signing (HTTP 400 on raw secret), strict HTTP security headers & SHA-256 CSP (no unsafe-inline in script-src), opt-in trust proxy, 120 req/min relayer + 12 req/min & 10s cooldown faucet rate limits, loopback dev binding, SSRF guard, secret redaction', 'Rogue contracts return 403 UNAUTHORIZED; raw secret fields return 400 secret_not_allowed; uninitialized x402 paid routes fail closed 503.'],
            ],
          },
        ],
      },
      {
        id: 'security-status-matrix',
        title: 'Honest Feature Status Matrix (MVP vs Roadmap)',
        keywords: ['status', 'matrix', 'mvp', 'roadmap', 'confidential tokens', 'cctp', 'sep-24'],
        blocks: [
          {
            type: 'statusMatrix',
            items: [
              {
                capability: 'Canonical OZ v0.8.0 Smart Account (default Gasless Testnet Ed25519 + optional Passkey + JSON Backup/Restore)',
                status: 'Working on Testnet',
                notes: 'Default 0-XLM Ed25519 onboarding verified live via /api/relayer with plaintext localStorage JSON backup export/restore in Account Panel & /recovery, plus live on-chain recentTransfers merged into Dashboard Activity. Optional hardware WebAuthn Passkey (smart-account-kit@0.11.1, pre-1.0) is non-displacing: Passkey creation and existing-passkey login are verified interactively with a hardware gesture; full manual transaction signing under a Passkey account requires an interactive platform biometric/PIN gesture per tx and is not claimed headless-verified.',
              },
              {
                capability: 'Protocol 30 CAP-87 FIPS-204 ML-DSA-65 Post-Quantum Recovery (MeridianMlDsaVerifier)',
                status: 'Working on Testnet',
                notes: 'Published under unverified/meridian-mldsa-verifier; verifies a 3,309-byte raw ML-DSA-65 signature inside a 5,261-byte sigData envelope (1,952-byte pubkey + 3,309-byte sig) bound to a 32-byte sha256(pk) commitment. Registers a CAP-87 post-quantum signing rule alongside Rule #0 (proves native Protocol 30 ML-DSA-65 verification on live USDC transfers; Rule #0 remains Ed25519 or Passkey secp256r1 unless removed/replaced). Safe key rotation preserves existing keys until registered on-chain; non-Rule-#0 rules can be removed via remove_context_rule.',
              },
              {
                capability: 'Zero-Event x402 Agent Policy (MeridianAgentPolicy) + Zero-Secret Browser-Signed Paid APIs',
                status: 'Working on Testnet',
                notes: 'Browser signs x402 AuthEntries locally via /api/x402/agent/prepare -> /api/x402/agent/pay (legacy HTTP raw secret mode removed and rejected with HTTP 400). Supports inline Edit Limits (update_policy), Remove Rule (remove_context_rule), and multi-rule local key preservation. Demonstrates policy-constrained UI-triggered API payments (no autonomous background LLM).',
              },
              {
                capability: 'Protocol 30 CAP-84 W... Muxed Invoices & Owner-Attested RPC Reconciliation (InvoiceRouter)',
                status: 'Working on Testnet',
                notes: 'Supports create_invoice, cancel_invoice, atomic pay_invoice, and owner-attested record_muxed_settlement verified from live RPC getEvents (with olderThanScanWindow notice and #5010 replay protection). CAP-84 W... & SEP-7 wallet support varies across Testnet wallets; verified live via direct SAC transfer and the disclosed Testnet client payer.',
              },
              {
                capability: 'Fail-Closed 3-Oracle Guard (OracleGuard — Admin-Managed Feeds)',
                status: 'Working on Testnet',
                notes: 'USDC/XLM: Reflector CEX + RedStone + Chainlink Proxy; EURC: Reflector CEX + Reflector FX + Chainlink Proxy (Reflector CEX/FX share a provider; Chainlink is Testnet proxy; 24h push heartbeat windows). Disclosure: OracleGuard has an admin address to configure feeds (unlike zero-admin MeridianDeFiRouter).',
              },
              {
                capability: 'Non-Custodial, Zero-Admin XOXNO Lending Yield Buffer (MeridianDeFiRouter CDZUMBFK...)',
                status: 'Working on Testnet',
                notes: 'Live set_buffer, custom-amount supply (2-step set_buffer + supply_excess), renew_position TTL extension, and partial/full clean withdraw_yield on XOXNO Hub 1 Core.',
              },
              {
                capability: 'Oracle-Guarded USDC → EURC Swap-and-Pay (Dynamic Quotes & Pool Capacity)',
                status: 'Working on Testnet',
                notes: 'Public Skewed Router fails closed (#7021); Parity Swap Router (same WASM hash 73a0d618..., unaudited) delivers real Circle EURC via a canonical Soroswap v1 pool seeded at live 3-oracle parity, with live per-amount quotes, price impact %, and pool capacity limits.',
              },
              {
                capability: 'Honest WASM Proof Verification & Disclosed Testnet Demo Helpers',
                status: 'Working on Testnet',
                notes: 'Contracts are self-published under unverified/meridian-*. GET /api/proof reports Matched local build (matched_local) ONLY when local .wasm builds exist and match on-chain, and On-chain (manifest matched · local build not compared) (matched_manifest) on hosted Render Docker where contracts/ & target/ are excluded. Disclosed Testnet helpers (client payer, treasury faucet, reusable supplier, seeded parity pool, fixed baseline proofs) are protected by strict HTTP security headers/CSP, loopback dev binding, and 120 req/min relayer / 12 req/min + 10s faucet cooldown rate limits.',
              },
              {
                capability: 'Confidential Tokens / Privacy-Preserving Shielded Balances',
                status: 'Roadmap',
                notes: 'Explicitly NOT shipped in MVP; deferred until Stellar confidential token standards mature.',
              },
              {
                capability: 'Circle CCTP Cross-Chain USDC Bridging',
                status: 'Roadmap',
                notes: 'Planned for cross-chain client inflows; not implemented in MVP.',
              },
              {
                capability: 'SEP-24 / SEP-31 Fiat Anchor On/Off-Ramps (Bank / Mobile Money)',
                status: 'Roadmap',
                notes: 'Planned for local fiat on/off-ramp through Stellar SEP-24/31 anchors; not implemented in MVP. Today Meridian runs live on Stellar Testnet.',
              },
              {
                capability: 'Transparent Protocol Fee / Revenue Model (FX Swap-and-Pay & Yield Routing)',
                status: 'Roadmap',
                notes: 'On Stellar Testnet today there is no user fee; planned post-MVP revenue is a small transparent fee on FX swap-and-pay and yield routing (not live in Testnet MVP).',
              },
              {
                capability: 'Automated Recurring Payroll & Scheduled Yield Sweeps',
                status: 'Roadmap',
                notes: 'All yield sweeps and supplier payouts are currently explicit owner-authorized transactions.',
              },
            ],
          },
        ],
      },
      {
        id: 'security-limits',
        title: 'Honest Limits & Reused Public Attribution',
        keywords: ['limits', 'unaudited', 'pre-1.0', 'testnet', 'attribution', 'localStorage'],
        blocks: [
          {
            type: 'callout',
            callout: {
              tone: 'fail-closed',
              title: 'Explicit Hackathon Prototype Limits',
              body: 'Meridian is a Stellar Testnet-only, unaudited hackathon prototype (all 5 contracts published under unverified/ on Stellar Registry; both DeFiRouter instances share WASM hash 73a0d618..., unaudited) — do NOT deploy to Mainnet or use with real funds. OracleGuard has an admin address to configure feeds (unlike zero-admin MeridianDeFiRouter), and InvoiceRouter.record_muxed_settlement is owner-attested reconciliation verified via live RPC getEvents. Default onboarding stores a Testnet Ed25519 session keypair in browser localStorage (meridian_testnet_accounts_v2) with JSON backup/restore strictly for Testnet evaluation; optional hardware Passkeys use smart-account-kit@0.11.1 (pre-1.0); retired read-only Varial wallet detection has been removed.',
            },
          },
          {
            type: 'table',
            caption: 'Attribution of Public Open-Source Components & Live Testnet Protocols',
            headers: ['Public Component', 'Version / Testnet Contract', 'How Meridian Uses It'],
            monoColumns: [1],
            rows: [
              ['OpenZeppelin Stellar Accounts', 'v0.8.0 (WASM c514d35e...)', 'Unmodified canonical Smart Account, WebAuthn (CC7EKIHQ...) & Ed25519 (CAAVTMCB...) verifiers.'],
              ['OpenZeppelin Smart Account Kit & Channels', 'smart-account-kit 0.11.1', 'WebAuthn passkey browser flow + hosted Testnet relayer & x402 facilitator.'],
              ['x402 Protocol SDKs', '@x402/* 2.35.0', 'Standard HTTP 402 Express middleware and Stellar exact payment scheme.'],
              ['Noble Post-Quantum', '@noble/post-quantum 0.8.1', 'FIPS-204 ML-DSA-65 client-side keygen and signing in browser & Node.'],
              ['Circle Testnet USDC & EURC', 'CBIELTK6... / CCUUDM43...', 'Official Circle Testnet Stellar Asset Contracts acquired via live Horizon SDEX & Soroswap.'],
              ['Reflector, RedStone, Chainlink Proxy', 'CCYOZJCO / CCSSOHTB / CBIHT4HV / CBUF6IAD', 'Live Testnet price oracle contracts queried on-chain by OracleGuard (USDC/XLM: Reflector CEX + RedStone + Chainlink Proxy; EURC: Reflector CEX + Reflector FX + Chainlink Proxy).'],
              ['XOXNO Lending & Soroswap v1', 'CCXRWJ6S... / CCJUD55A... / CDE2FCG4...', 'Live Testnet lending market and canonical constant-product AMM pools.'],
            ],
          },
        ],
      },
    ],
  },
];
