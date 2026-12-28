/**
 * Pure, testable state-machine and checkpoint helpers for the 7-Step Live Tour (`TourPage.tsx`).
 *
 * Covers:
 * - #2: Clearing previous tour account state & step enablement on disconnect or account switch
 * - #4: Step 5 checkpointing (no duplicate rule installation or double $0.01 x402 payment on Retry)
 * - #5: Step 2 reconciliation strictly using the single validated transfer (`reconcileSuggestion` / `qualifyingMuxedEvent`)
 * - #6: Strict memo matching for Step 2 invoice ID and strict public-key `keyDataHex` matching for Step 5 rule ID
 * - #8: Saving freshly deployed tour Smart Account BEFORE funding and resuming funding on the same contract ID
 * - #9: Requiring a valid live USDC balance read before checking `< 12` / requesting a faucet top-up
 */

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const ED25519_PUBLIC_KEY_VERSION_BYTE = 6 << 3; // 'G'

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clearObjectKeys(obj) {
  for (const key of Object.keys(obj)) {
    delete obj[key];
  }
}

function crc16XModem(bytes) {
  let crc = 0x0000;
  for (let i = 0; i < bytes.length; i += 1) {
    crc ^= bytes[i] << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc;
}

function decodeBase32(input) {
  const clean = String(input || "").trim().toUpperCase();
  if (!clean || !/^[A-Z2-7]+$/.test(clean)) {
    return null;
  }
  let bits = 0;
  let value = 0;
  const out = [];
  for (let i = 0; i < clean.length; i += 1) {
    const idx = BASE32_ALPHABET.indexOf(clean[i]);
    if (idx < 0) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  if (bits > 0 && (value & ((1 << bits) - 1)) !== 0) {
    return null;
  }
  return Uint8Array.from(out);
}

/**
 * Decodes a Stellar Ed25519 `G...` StrKey public key (or 64-char hex raw public key)
 * into its 64-character lowercase hex representation matching `DecodedSigner.keyDataHex`.
 */
export function ed25519PublicKeyToHex(publicKey) {
  const raw = String(publicKey || "").trim();
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    return raw.toLowerCase();
  }
  if (raw.length !== 56 || !raw.startsWith("G")) {
    return null;
  }
  const decoded = decodeBase32(raw);
  if (!decoded || decoded.length !== 35) {
    return null;
  }
  if (decoded[0] !== ED25519_PUBLIC_KEY_VERSION_BYTE) {
    return null;
  }
  const payload = decoded.subarray(0, 33);
  const expectedCrc = decoded[33] | (decoded[34] << 8);
  if (crc16XModem(payload) !== expectedCrc) {
    return null;
  }
  const keyBytes = decoded.subarray(1, 33);
  let hex = "";
  for (let i = 0; i < keyBytes.length; i += 1) {
    hex += keyBytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

export function extractRuleIdFromReturnValue(val) {
  if (typeof val === "number" && Number.isInteger(val) && val >= 0) return val;
  if (typeof val === "bigint" && val >= 0n) return Number(val);
  if (val && typeof val === "object" && "id" in val) {
    const rawId = val.id;
    if (typeof rawId === "number" && Number.isInteger(rawId) && rawId >= 0) {
      return rawId;
    }
    if (typeof rawId === "bigint" && rawId >= 0n) return Number(rawId);
  }
  return null;
}

// ============================================================================
// Item #2: Account Sync, Reset on Disconnect/Switch, & Step Enablement
// ============================================================================

export function hasSigningTourAccount(account) {
  return Boolean(
    account &&
      account.mode === "ed25519" &&
      typeof account.contractId === "string" &&
      account.contractId.length > 0 &&
      typeof account.ownerSecret === "string" &&
      account.ownerSecret.length > 0
  );
}

export function getTourAccountIdentityKey(account) {
  if (!account || !account.contractId) return "none";
  const signFlag =
    account.mode === "ed25519" && account.ownerSecret ? "sign" : "nosign";
  return `${account.mode}:${account.contractId}:${signFlag}`;
}

export function createTourContextForAccount(account, options = {}) {
  if (!hasSigningTourAccount(account)) {
    return {};
  }
  if (options.clearSessions) {
    return {
      smartAccountId: account.contractId,
      ownerSecret: account.ownerSecret,
      ownerPublicKey: account.ownerPublicKey,
    };
  }
  return {
    smartAccountId: account.contractId,
    ownerSecret: account.ownerSecret,
    ownerPublicKey: account.ownerPublicKey,
    agentRuleId: account.agentSession?.ruleId,
    agentSecret: account.agentSession?.secret,
    agentPublicKey: account.agentSession?.publicKey,
    mldsaKeypair: account.mldsaKeypair,
    mldsaRuleId: account.mldsaRuleId,
  };
}

function hasAnyTourContextState(ctx) {
  if (!ctx || typeof ctx !== "object") return false;
  return Boolean(
    ctx.smartAccountId ||
      ctx.ownerSecret ||
      ctx.ownerPublicKey ||
      ctx.supplierPublicKey ||
      ctx.agentRuleId !== undefined ||
      ctx.agentSecret ||
      ctx.agentPublicKey ||
      ctx.x402PayTo ||
      ctx.mldsaKeypair ||
      ctx.mldsaRuleId !== undefined ||
      ctx.step1PendingFunding ||
      ctx.step2 ||
      ctx.step5
  );
}

/**
 * Reconciles `TourRunContext` whenever `activeAccount` changes outside an active run.
 *
 * - Disconnecting (`null`) or switching to `inspect` / `passkey` / unsigned account:
 *   ALWAYS clears `nextCtx` to `{}` and signals `shouldResetProgress = true` whenever
 *   previous tour state existed or the account identity changed.
 * - Switching to a different `ed25519` signing account:
 *   Initializes `nextCtx` strictly for the new account (dropping all previous account
 *   checkpoints/secrets) and signals `shouldResetProgress = true`.
 * - Updating metadata in-place on the SAME `ed25519` signing account:
 *   Preserves active tour checkpoints (`step1PendingFunding`, `step2`, `step5`) and
 *   signals `shouldResetProgress = false`.
 */
export function reconcileTourContextOnAccountChange(
  prevCtx,
  nextAccount,
  prevAccountKey
) {
  const nextAccountKey = getTourAccountIdentityKey(nextAccount);
  const accountChanged =
    prevAccountKey !== undefined && prevAccountKey !== nextAccountKey;

  if (!hasSigningTourAccount(nextAccount)) {
    const hadState = hasAnyTourContextState(prevCtx);
    return {
      nextCtx: {},
      nextAccountKey,
      shouldResetProgress: hadState || accountChanged,
      changed: hadState || accountChanged,
    };
  }

  if (
    prevCtx &&
    prevCtx.smartAccountId === nextAccount.contractId &&
    prevCtx.ownerSecret
  ) {
    const merged = {
      ...prevCtx,
      smartAccountId: nextAccount.contractId,
      ownerSecret: nextAccount.ownerSecret,
      ownerPublicKey: nextAccount.ownerPublicKey ?? prevCtx.ownerPublicKey,
      agentRuleId: prevCtx.agentRuleId ?? nextAccount.agentSession?.ruleId,
      agentSecret: prevCtx.agentSecret ?? nextAccount.agentSession?.secret,
      agentPublicKey:
        prevCtx.agentPublicKey ?? nextAccount.agentSession?.publicKey,
      mldsaKeypair: prevCtx.mldsaKeypair ?? nextAccount.mldsaKeypair,
      mldsaRuleId: prevCtx.mldsaRuleId ?? nextAccount.mldsaRuleId,
    };
    return {
      nextCtx: merged,
      nextAccountKey,
      shouldResetProgress: false,
      changed: accountChanged,
    };
  }

  return {
    nextCtx: createTourContextForAccount(nextAccount),
    nextAccountKey,
    shouldResetProgress: true,
    changed: true,
  };
}

/**
 * Resolves the active signing Smart Account ID available to Tour steps.
 * Outside an active run, NEVER returns a stale `runCtx.smartAccountId` after
 * disconnecting or switching to a view-only (`inspect`) or `passkey` account.
 */
export function resolveActiveTourAccountId(runCtx, activeAccount, isBusy) {
  if (isBusy) {
    return runCtx?.smartAccountId && runCtx?.ownerSecret
      ? runCtx.smartAccountId
      : undefined;
  }
  if (!hasSigningTourAccount(activeAccount)) {
    return undefined;
  }
  return activeAccount.contractId;
}

/**
 * Resolves agent session credentials scoped strictly to `smartAccountId`.
 */
export function resolveTourAgentCredentials(
  runCtx,
  activeAccount,
  smartAccountId
) {
  if (!smartAccountId) return null;

  if (
    runCtx?.step5 &&
    runCtx.step5.accountId === smartAccountId &&
    runCtx.step5.agentRuleId !== undefined &&
    runCtx.step5.agentSecret
  ) {
    return {
      agentRuleId: runCtx.step5.agentRuleId,
      agentSecret: runCtx.step5.agentSecret,
      agentPublicKey: runCtx.step5.agentPublicKey,
    };
  }

  if (
    runCtx &&
    runCtx.smartAccountId === smartAccountId &&
    runCtx.agentRuleId !== undefined &&
    runCtx.agentSecret
  ) {
    return {
      agentRuleId: runCtx.agentRuleId,
      agentSecret: runCtx.agentSecret,
      agentPublicKey: runCtx.agentPublicKey,
    };
  }

  if (
    hasSigningTourAccount(activeAccount) &&
    activeAccount.contractId === smartAccountId &&
    activeAccount.agentSession &&
    activeAccount.agentSession.ruleId !== undefined &&
    activeAccount.agentSession.secret
  ) {
    return {
      agentRuleId: activeAccount.agentSession.ruleId,
      agentSecret: activeAccount.agentSession.secret,
      agentPublicKey: activeAccount.agentSession.publicKey,
    };
  }

  return null;
}

/**
 * Determines whether an individual Tour step button is enabled.
 * After disconnect or switching to view-only/passkey, ONLY Step 1 is runnable.
 */
export function canRunTourStep({ stepId, isBusy, runCtx, activeAccount }) {
  if (isBusy) return false;
  if (stepId === 1) return true;

  const activeTourAccountId = resolveActiveTourAccountId(
    runCtx,
    activeAccount,
    isBusy
  );
  if (!activeTourAccountId) return false;

  // If Step 1 deployed a fresh account whose initial funding failed, require
  // retrying Step 1 to finish funding before running Steps 2–7.
  if (
    runCtx?.step1PendingFunding &&
    runCtx.step1PendingFunding.contractId === activeTourAccountId
  ) {
    return false;
  }

  if (stepId === 6) {
    const creds = resolveTourAgentCredentials(
      runCtx,
      activeAccount,
      activeTourAccountId
    );
    return Boolean(creds && creds.agentRuleId !== undefined && creds.agentSecret);
  }

  return true;
}

// ============================================================================
// Item #9: Balance Read Availability Guard
// ============================================================================

export function isSacBalanceAvailable(balance) {
  if (!balance || typeof balance !== "object") return false;
  if (balance.available === false) return false;
  if (typeof balance.readError === "string" && balance.readError.trim().length > 0) {
    return false;
  }
  if (balance.readError) return false;
  return typeof balance.amount === "number" && Number.isFinite(balance.amount);
}

export function assertLiveUsdcBalanceReadable(balance) {
  if (!isSacBalanceAvailable(balance)) {
    const readError =
      balance && typeof balance.readError === "string" && balance.readError.trim()
        ? balance.readError.trim()
        : "balance unavailable";
    throw new Error(
      `Could not read live USDC balance from Stellar Testnet RPC (${readError}). Click Retry before funding.`
    );
  }
  return balance.amount;
}

export function computeStep1TopUpAmount(liveUsdc) {
  if (liveUsdc >= 12) return null;
  return String(Math.max(5, Math.ceil(15.5 - liveUsdc)));
}

// ============================================================================
// Item #8 & #9: Step 1 Execution (Save Before Fund + Pending-Funding Retry)
// ============================================================================

export async function executeTourStep1({
  runCtx,
  activeAccount,
  deployFreshForRun,
  fetchAccountSummary,
  deploySmartAccount,
  fundAccount,
  persistAccount,
  onDeployTx,
  onFundTx,
  onSubstatus,
}) {
  // 1. Resume funding for a freshly deployed account whose initial faucet call failed
  //    (even when `deployFreshForRun` is checked — never deploy a duplicate contract!).
  if (runCtx.step1PendingFunding) {
    const pending = runCtx.step1PendingFunding;
    runCtx.smartAccountId = pending.contractId;
    runCtx.ownerSecret = pending.ownerSecret;
    runCtx.ownerPublicKey = pending.ownerPublicKey;
    delete runCtx.step5;

    onSubstatus?.(
      `Retrying ${pending.targetUsdcAmount} official Circle Testnet USDC funding on deployed Smart Account (${pending.contractId.slice(0, 8)}...)...`
    );
    const funded = await fundAccount(
      pending.contractId,
      pending.targetUsdcAmount
    );
    onFundTx?.(funded, pending.contractId, { isTopUp: false });

    delete runCtx.step1PendingFunding;
    delete runCtx.step2;
    delete runCtx.step5;

    return {
      mode: "deployed_fresh",
      resumedFunding: true,
      contractId: pending.contractId,
      deployTxHash: pending.deployTxHash,
      deployExplorerUrl: pending.deployExplorerUrl,
      sponsorMode: pending.sponsorMode || "relayer",
      funded,
    };
  }

  // 2. Reuse active connected Ed25519 Smart Account (default unless deployFreshForRun is checked)
  const canReuseActive = Boolean(
    !deployFreshForRun && hasSigningTourAccount(activeAccount)
  );
  if (canReuseActive) {
    onSubstatus?.(
      `Checking live Circle USDC balance on active Smart Account (${activeAccount.contractId.slice(0, 8)}...)...`
    );
    const liveSum = await fetchAccountSummary(activeAccount.contractId);
    const liveUsdc = assertLiveUsdcBalanceReadable(liveSum?.data?.balances?.USDC);

    if (runCtx.smartAccountId !== activeAccount.contractId) {
      clearObjectKeys(runCtx);
      Object.assign(runCtx, createTourContextForAccount(activeAccount));
    } else {
      runCtx.smartAccountId = activeAccount.contractId;
      runCtx.ownerSecret = activeAccount.ownerSecret;
      runCtx.ownerPublicKey = activeAccount.ownerPublicKey;
      delete runCtx.step1PendingFunding;
      delete runCtx.step5;
    }

    const topUpStr = computeStep1TopUpAmount(liveUsdc);
    let funded = null;
    if (topUpStr) {
      onSubstatus?.(
        `Active account holds ${liveUsdc.toFixed(2)} USDC (< 12 USDC) — topping up +${topUpStr} real Circle Testnet USDC...`
      );
      funded = await fundAccount(activeAccount.contractId, topUpStr);
      onFundTx?.(funded, activeAccount.contractId, { isTopUp: true });
    }

    return {
      mode: "reused_active",
      resumedFunding: false,
      contractId: activeAccount.contractId,
      liveUsdc,
      toppedUpAmount: funded ? funded.usdcAmount : null,
      funded,
    };
  }

  // 3. Deploy a brand-new 0-XLM Smart Account and persist it BEFORE attempting funding
  onSubstatus?.(
    "Deploying brand-new 0-XLM Smart Account gaslessly via /api/relayer..."
  );
  const deployed = await deploySmartAccount();
  onDeployTx?.(deployed);

  // Immediately checkpoint & persist the freshly deployed account BEFORE funding!
  clearObjectKeys(runCtx);
  runCtx.smartAccountId = deployed.contractId;
  runCtx.ownerSecret = deployed.ownerSecret;
  runCtx.ownerPublicKey = deployed.ownerPublicKey;
  runCtx.step1PendingFunding = {
    contractId: deployed.contractId,
    ownerSecret: deployed.ownerSecret,
    ownerPublicKey: deployed.ownerPublicKey,
    deployTxHash: deployed.txHash,
    deployExplorerUrl: deployed.explorerUrl,
    sponsorMode: deployed.sponsorMode,
    targetUsdcAmount: "15",
  };

  persistAccount({
    contractId: deployed.contractId,
    mode: "ed25519",
    label: `Live Tour Account (${deployed.contractId.slice(0, 6)})`,
    ownerSecret: deployed.ownerSecret,
    ownerPublicKey: deployed.ownerPublicKey,
    createdAt: new Date().toISOString(),
    deployTxHash: deployed.txHash,
  });

  onSubstatus?.(
    "Funding brand-new Smart Account with 15 official Circle Testnet USDC..."
  );
  const funded = await fundAccount(deployed.contractId, "15");
  onFundTx?.(funded, deployed.contractId, { isTopUp: false });

  delete runCtx.step1PendingFunding;

  return {
    mode: "deployed_fresh",
    resumedFunding: false,
    contractId: deployed.contractId,
    deployTxHash: deployed.txHash,
    deployExplorerUrl: deployed.explorerUrl,
    sponsorMode: deployed.sponsorMode,
    funded,
  };
}

// ============================================================================
// Item #6: Strict Invoice Creation & Memo Resolution (Never Guess #999)
// ============================================================================

export function findInvoiceByExactMemo(invoices, memoNote) {
  if (!Array.isArray(invoices) || !memoNote) return null;
  return invoices.find((inv) => inv && inv.memoNote === memoNote) ?? null;
}

export async function pollInvoiceByExactMemo({
  fetchInvoices,
  owner,
  memoNote,
  maxAttempts = 5,
  delayMs = 1200,
  sleep = defaultSleep,
}) {
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await fetchInvoices(owner);
      const matched = findInvoiceByExactMemo(res?.data?.invoices, memoNote);
      if (matched) return matched;
    } catch {
      // Absorb transient RPC/network blips while polling
    }
    if (attempt < maxAttempts && delayMs > 0) {
      await sleep(delayMs);
    }
  }
  return null;
}

/**
 * Resolves or creates the Tour Step 2 invoice without ever guessing an unrelated
 * invoice ID (e.g. `invoices[invoices.length - 1]`) or creating duplicates on Retry.
 */
export async function resolveStep2InvoiceCreation({
  cp,
  smartAccountId,
  initialInvoices,
  createInvoice,
  fetchInvoices,
  maxPollAttempts = 5,
  pollDelayMs = 1200,
  sleep = defaultSleep,
  onCreateSubmitted,
}) {
  const tourMemoNote =
    cp.tourMemoNote || `Protocol 30 CAP-84 Live Tour [${cp.runNonce}]`;
  cp.tourMemoNote = tourMemoNote;

  // 1. Already have checkpointed invoice ID
  if (cp.invoiceId) {
    const existingInv = Array.isArray(initialInvoices)
      ? initialInvoices.find((i) => i.id === cp.invoiceId) ?? null
      : null;
    return {
      invoiceId: cp.invoiceId,
      existingInv,
      createRes: null,
      resolvedFromPendingCreate: false,
    };
  }

  // 2. Match strictly by this run's unique memoNote in initial list
  const exactInitial = findInvoiceByExactMemo(initialInvoices, tourMemoNote);
  if (exactInitial) {
    cp.invoiceId = exactInitial.id;
    return {
      invoiceId: exactInitial.id,
      existingInv: exactInitial,
      createRes: null,
      resolvedFromPendingCreate: Boolean(cp.createTxHash),
    };
  }

  // 3. Prior attempt already submitted `create_invoice`, but returnValue was null & RPC lagged.
  //    Re-poll strictly by `cp.tourMemoNote` — NEVER create a duplicate invoice or guess another ID!
  if (cp.createTxHash) {
    const matched = await pollInvoiceByExactMemo({
      fetchInvoices,
      owner: smartAccountId,
      memoNote: tourMemoNote,
      maxAttempts: maxPollAttempts,
      delayMs: pollDelayMs,
      sleep,
    });
    if (!matched) {
      throw new Error(
        `Invoice creation tx (${cp.createTxHash.slice(0, 12)}...) was submitted, but invoice with memo "${tourMemoNote}" has not appeared on Stellar Testnet RPC yet. Click Retry to re-check without creating a duplicate invoice.`
      );
    }
    cp.invoiceId = matched.id;
    return {
      invoiceId: matched.id,
      existingInv: matched,
      createRes: null,
      resolvedFromPendingCreate: true,
    };
  }

  // 4. Submit fresh `create_invoice`
  const createOutcome = await createInvoice(tourMemoNote);
  if (createOutcome.existingId) {
    cp.invoiceId = createOutcome.existingId;
    return {
      invoiceId: createOutcome.existingId,
      existingInv: createOutcome.existingInv ?? null,
      createRes: null,
      resolvedFromPendingCreate: false,
    };
  }

  const createRes = createOutcome.createRes;
  if (!createRes) {
    throw new Error("Invoice creation did not return a transaction response.");
  }

  // Checkpoint memoNote and createTxHash immediately once submitted!
  cp.tourMemoNote = tourMemoNote;
  cp.createTxHash = createRes.hash;
  cp.createExplorerUrl = createRes.explorerUrl;
  cp.createLedger = createRes.ledger;
  cp.createSponsorMode = createRes.sponsorMode;
  onCreateSubmitted?.(createRes);

  let resolvedInvoiceId =
    createRes.returnValue !== null && createRes.returnValue !== undefined
      ? BigInt(String(createRes.returnValue)).toString()
      : "";
  let matchedInv = null;

  if (!resolvedInvoiceId) {
    matchedInv = await pollInvoiceByExactMemo({
      fetchInvoices,
      owner: smartAccountId,
      memoNote: tourMemoNote,
      maxAttempts: maxPollAttempts,
      delayMs: pollDelayMs,
      sleep,
    });
    if (!matchedInv) {
      throw new Error(
        `Invoice creation tx (${createRes.hash.slice(0, 12)}...) submitted, but invoice ID for memo "${tourMemoNote}" could not be resolved from Stellar Testnet RPC yet. Click Retry to re-check without creating a duplicate invoice.`
      );
    }
    resolvedInvoiceId = matchedInv.id;
  }

  cp.invoiceId = resolvedInvoiceId;
  return {
    invoiceId: resolvedInvoiceId,
    existingInv: matchedInv,
    createRes,
    resolvedFromPendingCreate: false,
  };
}

// ============================================================================
// Item #5: Single Validated Transfer Extraction for Invoice Reconciliation
// ============================================================================

/**
 * Extracts `{ payer, paidAmountStroops, txHashHex, explorerUrl }` strictly from
 * the ONE validated transfer that satisfied the invoice (`reconcileSuggestion` or
 * `qualifyingMuxedEvent`).
 *
 * NEVER falls back to `invoice.latestMuxedEvent` (which can be an unrelated later
 * underpayment or different-asset transfer). Only falls back to `checkpoint` when
 * `checkpoint.selfPaid === true` (we sent the remote client payment in this run).
 */
export function extractInvoiceReconciliationTarget(invoice, checkpoint) {
  const suggestionArgs = invoice?.reconcileSuggestion?.args;
  if (
    suggestionArgs &&
    suggestionArgs.payer &&
    suggestionArgs.txHashRef &&
    suggestionArgs.paidAmountRaw !== undefined &&
    suggestionArgs.paidAmountRaw !== null &&
    String(suggestionArgs.paidAmountRaw).length > 0
  ) {
    const matchingEvent =
      invoice?.qualifyingMuxedEvent?.txHash === suggestionArgs.txHashRef
        ? invoice.qualifyingMuxedEvent
        : Array.isArray(invoice?.detectedMuxedEvents)
          ? invoice.detectedMuxedEvents.find(
              (ev) => ev?.txHash === suggestionArgs.txHashRef
            )
          : undefined;
    return {
      source: "reconcileSuggestion",
      payer: suggestionArgs.payer,
      paidAmountStroops: BigInt(String(suggestionArgs.paidAmountRaw)),
      txHashHex: suggestionArgs.txHashRef,
      explorerUrl: matchingEvent?.explorerUrl,
    };
  }

  const qualifying = invoice?.qualifyingMuxedEvent;
  if (
    qualifying &&
    qualifying.from &&
    qualifying.txHash &&
    qualifying.amountRaw !== undefined &&
    qualifying.amountRaw !== null &&
    String(qualifying.amountRaw).length > 0
  ) {
    return {
      source: "qualifyingMuxedEvent",
      payer: qualifying.from,
      paidAmountStroops: BigInt(String(qualifying.amountRaw)),
      txHashHex: qualifying.txHash,
      explorerUrl: qualifying.explorerUrl,
    };
  }

  if (invoice?.reconciledOnChain || invoice?.status === "Paid") {
    if (invoice?.receipt?.txRef && invoice?.receipt?.payer) {
      return {
        source: "receipt",
        payer: invoice.receipt.payer,
        paidAmountStroops: BigInt(
          String(invoice.receipt.amountRaw ?? invoice.paidAmountRaw ?? "0")
        ),
        txHashHex: invoice.receipt.txRef,
        explorerUrl: invoice.receipt.txRefExplorerUrl ?? undefined,
      };
    }
    return null;
  }

  if (checkpoint?.selfPaid && checkpoint.payTxHash && checkpoint.payClient) {
    return {
      source: "checkpoint",
      payer: checkpoint.payClient,
      paidAmountStroops: BigInt(checkpoint.payAmountStroops ?? 2_000_000n),
      txHashHex: checkpoint.payTxHash,
      explorerUrl: checkpoint.payExplorerUrl,
    };
  }

  return null;
}

// ============================================================================
// Item #4 & #6: Step 5 Checkpointing & Strict Agent Rule ID Matching
// ============================================================================

export function findAgentRuleIdByPublicKey(rules, agentPublicKey) {
  if (!Array.isArray(rules) || !agentPublicKey) return null;
  const expectedHex = ed25519PublicKeyToHex(agentPublicKey);
  if (!expectedHex) return null;

  const matched = rules.find((r) => {
    if (!r || typeof r.id !== "number") return false;
    const isAgentRule =
      r.category === "agent_session" ||
      (Array.isArray(r.policies) &&
        r.policies.some((p) => p?.kind === "meridian_agent_policy"));
    if (!isAgentRule) return false;
    return (
      Array.isArray(r.signers) &&
      r.signers.some(
        (s) =>
          typeof s?.keyDataHex === "string" &&
          s.keyDataHex.toLowerCase() === expectedHex
      )
    );
  });

  return matched ? matched.id : null;
}

export function findPqRuleIdByKeyHash(rules, keyHashHex) {
  if (!Array.isArray(rules) || !keyHashHex) return null;
  const expectedHash = String(keyHashHex).trim().toLowerCase();
  const matched = rules.find(
    (r) =>
      r &&
      typeof r.id === "number" &&
      Array.isArray(r.signers) &&
      r.signers.some(
        (s) =>
          s?.role === "pq_recovery" &&
          typeof s?.keyDataHex === "string" &&
          s.keyDataHex.toLowerCase() === expectedHash
      )
  );
  return matched ? matched.id : null;
}

export async function pollAgentRuleIdByPublicKey({
  fetchAccountSummary,
  smartAccountId,
  agentPublicKey,
  maxAttempts = 5,
  delayMs = 1200,
  sleep = defaultSleep,
}) {
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const sumRes = await fetchAccountSummary(smartAccountId);
      const found = findAgentRuleIdByPublicKey(
        sumRes?.data?.smartAccount?.rules,
        agentPublicKey
      );
      if (found !== null) return found;
    } catch {
      // Absorb transient RPC/network blips while polling
    }
    if (attempt < maxAttempts && delayMs > 0) {
      await sleep(delayMs);
    }
  }
  return null;
}

export function ensureStep5Checkpoint(runCtx, smartAccountId, payTo) {
  if (
    runCtx.step5 &&
    runCtx.step5.accountId === smartAccountId &&
    runCtx.step5.payTo === payTo
  ) {
    return runCtx.step5;
  }
  const fresh = {
    accountId: smartAccountId,
    payTo,
  };
  runCtx.step5 = fresh;
  return fresh;
}

/**
 * Executes Tour Step 5 with full per-sub-stage checkpointing:
 * - Sub-stage A: Install agent policy rule (skipped if already checkpointed; resolves null returnValue strictly by `agentPublicKey` `keyDataHex`).
 * - Sub-stage B: Execute live $0.01 x402 `fx-brief` payment (skipped if `fxPayTxHash` is already checkpointed; records accounting once).
 * - Sub-stage C: Verify over-cap $0.02 `#4019` refusal (safely retriable without duplicating A or B).
 */
export async function executeTourStep5({
  runCtx,
  smartAccountId,
  payTo,
  generateAgentKeys,
  getValidUntilLedger,
  installAgentRule,
  fetchAccountSummary,
  persistAgentSession,
  recordInstallTx,
  payFxBrief,
  recordFxTx,
  recordAccountingX402,
  checkOverCapRefusal,
  maxRulePollAttempts = 5,
  rulePollDelayMs = 1200,
  sleep = defaultSleep,
  onSubstatus,
}) {
  const cp5 = ensureStep5Checkpoint(runCtx, smartAccountId, payTo);

  // ------------------------------------------------------------------
  // Sub-stage A: Install expiring Agent Session + MeridianAgentPolicy
  // ------------------------------------------------------------------
  if (cp5.agentRuleId !== undefined && cp5.agentSecret) {
    runCtx.agentRuleId = cp5.agentRuleId;
    runCtx.agentSecret = cp5.agentSecret;
    runCtx.agentPublicKey = cp5.agentPublicKey;
  } else {
    if (cp5.addRuleTxHash && cp5.agentPublicKey && cp5.agentSecret) {
      // Previous run submitted add_context_rule but RPC lagged before rule ID resolved.
      onSubstatus?.(
        "Resolving installed Agent Policy rule ID from Stellar Testnet RPC..."
      );
      const resolvedId = await pollAgentRuleIdByPublicKey({
        fetchAccountSummary,
        smartAccountId,
        agentPublicKey: cp5.agentPublicKey,
        maxAttempts: maxRulePollAttempts,
        delayMs: rulePollDelayMs,
        sleep,
      });
      if (resolvedId === null) {
        throw new Error(
          `Agent Policy rule tx (${cp5.addRuleTxHash.slice(0, 12)}...) was submitted, but the matching signer rule has not appeared on Stellar Testnet RPC yet. Click Retry to re-check without installing a duplicate rule.`
        );
      }
      cp5.agentRuleId = resolvedId;
    } else {
      onSubstatus?.(
        "Installing expiring Agent Session + MeridianAgentPolicy ($0.015/tx cap, $0.05/day)..."
      );
      const agentKeys = generateAgentKeys();
      const validUntilLedger = await getValidUntilLedger();

      const installOutcome = await installAgentRule({
        agentKeys,
        validUntilLedger,
      });
      const addRuleRes = installOutcome?.addRuleRes ?? null;

      // Checkpoint immediately so retries never install a second rule if ID lookup lags
      cp5.agentSecret = agentKeys.secret;
      cp5.agentPublicKey = agentKeys.publicKey;
      cp5.validUntilLedger = validUntilLedger;
      if (addRuleRes) {
        cp5.addRuleTxHash = addRuleRes.hash;
        cp5.addRuleExplorerUrl = addRuleRes.explorerUrl;
        cp5.addRuleLedger = addRuleRes.ledger;
        cp5.addRuleSponsorMode = addRuleRes.sponsorMode;
      }

      let resolvedRuleId =
        installOutcome?.existingRuleId !== undefined &&
        installOutcome?.existingRuleId !== null
          ? installOutcome.existingRuleId
          : extractRuleIdFromReturnValue(addRuleRes?.returnValue);

      if (resolvedRuleId === null) {
        resolvedRuleId = await pollAgentRuleIdByPublicKey({
          fetchAccountSummary,
          smartAccountId,
          agentPublicKey: agentKeys.publicKey,
          maxAttempts: maxRulePollAttempts,
          delayMs: rulePollDelayMs,
          sleep,
        });
      }

      if (resolvedRuleId === null) {
        throw new Error(
          `Agent Policy rule tx (${(cp5.addRuleTxHash || "").slice(0, 12)}...) submitted, but the matching signer key was not found in Smart Account rules yet. Click Retry to re-check without installing a duplicate rule.`
        );
      }
      cp5.agentRuleId = resolvedRuleId;
    }

    runCtx.agentRuleId = cp5.agentRuleId;
    runCtx.agentSecret = cp5.agentSecret;
    runCtx.agentPublicKey = cp5.agentPublicKey;

    persistAgentSession(smartAccountId, {
      secret: cp5.agentSecret,
      publicKey: cp5.agentPublicKey,
      ruleId: cp5.agentRuleId,
      merchantAddress: payTo,
      maxPerTxUsdc: "0.015",
      dailyLimitUsdc: "0.050",
      validUntilLedger: cp5.validUntilLedger,
    });

    if (cp5.addRuleTxHash && !cp5.installTxRecorded) {
      recordInstallTx?.({
        ruleId: cp5.agentRuleId,
        hash: cp5.addRuleTxHash,
        explorerUrl: cp5.addRuleExplorerUrl,
        ledger: cp5.addRuleLedger,
        sponsorMode: cp5.addRuleSponsorMode,
      });
      cp5.installTxRecorded = true;
    }
  }

  // ------------------------------------------------------------------
  // Sub-stage B: Live $0.01 browser-signed x402 fx-brief payment
  // ------------------------------------------------------------------
  if (!cp5.fxPayTxHash) {
    onSubstatus?.(
      "Signing x402 AuthEntry in-browser & settling live $0.01 fx-brief via facilitator..."
    );
    const fxPay = await payFxBrief({
      agentRuleId: cp5.agentRuleId,
      agentSecret: cp5.agentSecret,
    });
    if (!fxPay?.ok || !fxPay?.txHash) {
      throw new Error(
        fxPay?.message ||
          `Expected live $0.01 x402 settlement to pass, got stage=${fxPay?.stage}`
      );
    }

    const parsedPaid = Number(fxPay.amountUsdc || "0.01");
    const fxAmountUsdc =
      Number.isFinite(parsedPaid) && parsedPaid > 0 ? parsedPaid : 0.01;

    cp5.fxPayTxHash = fxPay.txHash;
    cp5.fxPayExplorerUrl = fxPay.explorerUrl;
    cp5.fxFacilitatorMode = fxPay.facilitatorMode || "x402 facilitator";
    cp5.fxAmountUsdc = fxAmountUsdc;

    recordFxTx?.({
      hash: fxPay.txHash,
      explorerUrl: fxPay.explorerUrl,
      facilitatorMode: fxPay.facilitatorMode,
    });
    recordAccountingX402?.(fxAmountUsdc);
  }

  // ------------------------------------------------------------------
  // Sub-stage C: Over-cap $0.02 yield-brief refusal proof (#4019)
  // ------------------------------------------------------------------
  onSubstatus?.(
    "Proving over-cap refusal: signing $0.02 yield-brief in-browser (> $0.015 max_per_tx)..."
  );
  const overCapPay = await checkOverCapRefusal({
    agentRuleId: cp5.agentRuleId,
    agentSecret: cp5.agentSecret,
  });
  if (overCapPay?.ok || overCapPay?.errorCode !== 4019) {
    throw new Error(
      `Expected #4019 PerTxCapExceeded refusal for $0.02 request, got ok=${overCapPay?.ok} code=${overCapPay?.errorCode}`
    );
  }

  const txs = [];
  if (cp5.addRuleTxHash) {
    txs.push({
      label: `Install Agent Rule #${cp5.agentRuleId}`,
      hash: cp5.addRuleTxHash,
      explorerUrl: cp5.addRuleExplorerUrl,
    });
  }
  txs.push({
    label: "Live x402 $0.01 Settle",
    hash: cp5.fxPayTxHash,
    explorerUrl: cp5.fxPayExplorerUrl,
  });

  return {
    agentRuleId: cp5.agentRuleId,
    addRuleTxHash: cp5.addRuleTxHash,
    addRuleExplorerUrl: cp5.addRuleExplorerUrl,
    fxPayTxHash: cp5.fxPayTxHash,
    fxPayExplorerUrl: cp5.fxPayExplorerUrl,
    fxFacilitatorMode: cp5.fxFacilitatorMode || "x402 facilitator",
    fxAmountUsdc: cp5.fxAmountUsdc ?? 0.01,
    txs,
  };
}
