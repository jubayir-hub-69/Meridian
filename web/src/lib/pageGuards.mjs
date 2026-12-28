/**
 * Pure, testable guard & formatting helpers for InvoicesPage, AgentsPage, GrowPage, and PayPage.
 * Zero external runtime dependencies so Node --test (Node 22/24) and Vite/TypeScript share identical logic.
 */

// ============================================================================
// 1. Account-Scoped Stale-Response Guards (#1)
// ============================================================================

export function isSameAccount(targetAccountId, activeAccountId) {
  return Boolean(targetAccountId) && targetAccountId === activeAccountId;
}

export function shouldApplyScopedResponse({
  requestSeq,
  latestSeq,
  targetAccountId,
  activeAccountId,
}) {
  return (
    requestSeq === latestSeq &&
    isSameAccount(targetAccountId, activeAccountId)
  );
}

// ============================================================================
// 2. InvoicesPage Helpers (#5, #10, #11)
// ============================================================================

/**
 * Selects the single validated transfer event to display and reconcile (#5).
 * Priority:
 *  1) `qualifyingMuxedEvent` (server-validated same-asset, post-creation, sufficient event)
 *  2) event in `detectedMuxedEvents` matching `reconcileSuggestion.args.txHashRef`
 *  3) `latestMuxedEvent`
 */
export function selectInvoiceDisplayEvent(invoice) {
  if (!invoice) return null;
  if (invoice.qualifyingMuxedEvent) {
    return invoice.qualifyingMuxedEvent;
  }
  const suggestedHash = invoice.reconcileSuggestion?.args?.txHashRef;
  if (suggestedHash && Array.isArray(invoice.detectedMuxedEvents)) {
    const matched = invoice.detectedMuxedEvents.find(
      (ev) => ev && ev.txHash === suggestedHash
    );
    if (matched) return matched;
  }
  return invoice.latestMuxedEvent ?? null;
}

/**
 * Builds `record_muxed_settlement` arguments strictly aligned with the single
 * validated event (`qualifyingMuxedEvent` / `reconcileSuggestion`) (#5).
 */
export function resolveInvoiceReconcileArgs(invoice) {
  const suggestionArgs = invoice?.reconcileSuggestion?.args;
  if (!suggestionArgs) return null;

  const displayEvent = selectInvoiceDisplayEvent(invoice);
  if (invoice.qualifyingMuxedEvent) {
    return {
      owner: suggestionArgs.owner ?? invoice.owner,
      invoiceId: suggestionArgs.invoiceId ?? invoice.id,
      payer: invoice.qualifyingMuxedEvent.from,
      paidAmountRaw: invoice.qualifyingMuxedEvent.amountRaw,
      txHashRef: invoice.qualifyingMuxedEvent.txHash,
    };
  }
  if (displayEvent && displayEvent.txHash === suggestionArgs.txHashRef) {
    return {
      owner: suggestionArgs.owner ?? invoice.owner,
      invoiceId: suggestionArgs.invoiceId ?? invoice.id,
      payer: displayEvent.from,
      paidAmountRaw: displayEvent.amountRaw,
      txHashRef: displayEvent.txHash,
    };
  }
  return {
    owner: suggestionArgs.owner,
    invoiceId: suggestionArgs.invoiceId,
    payer: suggestionArgs.payer,
    paidAmountRaw: suggestionArgs.paidAmountRaw,
    txHashRef: suggestionArgs.txHashRef,
  };
}

/**
 * Classifies invoice list read completeness and RPC event scan completeness (#10).
 * Never mislabels a scan error/timeout or page-limit truncation as "older open invoices predate RPC retention".
 */
export function classifyInvoiceLoadCompleteness(invoicesData) {
  if (!invoicesData) {
    return {
      partialInvoiceRead: false,
      failedInvoiceReadsCount: 0,
      totalOnChainInvoiceIds: 0,
      partialBannerTitle: null,
      partialBannerMessage: null,
      scanStatus: "complete",
      scanBannerTitle: null,
      scanBannerMessage: null,
      footerNote: null,
    };
  }

  const failedIdsLen = Array.isArray(invoicesData.failedInvoiceIds)
    ? invoicesData.failedInvoiceIds.length
    : 0;
  const failedCount =
    typeof invoicesData.failedInvoiceReadsCount === "number" &&
    invoicesData.failedInvoiceReadsCount > 0
      ? invoicesData.failedInvoiceReadsCount
      : failedIdsLen;
  const partialInvoiceRead = Boolean(
    invoicesData.partialInvoiceRead || failedCount > 0
  );
  const loadedCount = Array.isArray(invoicesData.invoices)
    ? invoicesData.invoices.length
    : 0;
  const totalIds =
    typeof invoicesData.totalOnChainInvoiceIds === "number" &&
    invoicesData.totalOnChainInvoiceIds >= loadedCount + failedCount
      ? invoicesData.totalOnChainInvoiceIds
      : loadedCount + failedCount;

  const partialBannerTitle = partialInvoiceRead
    ? `${failedCount} of ${totalIds} ${totalIds === 1 ? "invoice" : "invoices"} couldn't be loaded`
    : null;
  const partialBannerMessage = partialInvoiceRead
    ? `${failedCount} of ${totalIds} on-chain ${totalIds === 1 ? "invoice" : "invoices"} couldn't be read due to an RPC error. Click Retry to reload the complete invoice list.`
    : null;

  const sw = invoicesData.scanWindow ?? null;
  let scanStatus = "complete";
  let scanBannerTitle = null;
  let scanBannerMessage = null;
  let footerNote = null;

  if (sw) {
    const reason = sw.incompleteReason ?? null;
    if (reason === "scan_error" || Boolean(sw.scanError)) {
      scanStatus = "scan_error";
      scanBannerTitle = "Event scan interrupted";
      scanBannerMessage = sw.scanError
        ? `Payment event scan was interrupted (${sw.scanError}). Some incoming transfers may not appear yet — click Retry.`
        : "Payment event scan was interrupted before completing. Some incoming transfers may not appear yet — click Retry.";
      footerNote = "(event scan interrupted — retry)";
    } else if (reason === "truncated" || Boolean(sw.truncated)) {
      scanStatus = "truncated";
      scanBannerTitle = "Event scan reached page limit before latest ledger";
      scanBannerMessage =
        "Event scan reached page limit before latest ledger. Recent incoming transfers may not be shown yet — click Retry.";
      footerNote = "(event scan reached page limit before latest ledger)";
    } else if (
      reason === "older_than_retention" ||
      sw.coversAllOpenInvoices === false
    ) {
      scanStatus = "older_than_retention";
      scanBannerTitle = null;
      scanBannerMessage = null;
      footerNote = "(older open invoices predate RPC retention)";
    }
  }

  return {
    partialInvoiceRead,
    failedInvoiceReadsCount: failedCount,
    totalOnChainInvoiceIds: totalIds,
    partialBannerTitle,
    partialBannerMessage,
    scanStatus,
    scanBannerTitle,
    scanBannerMessage,
    footerNote,
  };
}

/**
 * Formats an invoice USDC amount as a clean fixed-point decimal string (#11).
 * Never uses `Number(...).toString()` so tiny amounts like 1 stroop ("0.0000001")
 * stay "0.0000001" instead of becoming "1e-7".
 */
export function formatFixedPointDecimal(formatted, rawStroops, decimals = 7) {
  if (typeof formatted === "string") {
    const clean = formatted.replace(/,/g, "").trim();
    if (/^\d+(?:\.\d+)?$/.test(clean)) {
      if (!clean.includes(".")) {
        return clean.replace(/^0+(?=\d)/, "") || "0";
      }
      const [wholeRaw, fracRaw] = clean.split(".");
      const whole = wholeRaw.replace(/^0+(?=\d)/, "") || "0";
      const frac = fracRaw.replace(/0+$/, "");
      return frac.length > 0 ? `${whole}.${frac}` : whole;
    }
  }

  if (
    rawStroops !== undefined &&
    rawStroops !== null &&
    String(rawStroops).trim() !== ""
  ) {
    const rawStr = String(rawStroops).trim();
    if (/^\d+$/.test(rawStr)) {
      const value = BigInt(rawStr);
      const scale = 10n ** BigInt(decimals);
      const whole = (value / scale).toString();
      const frac = (value % scale)
        .toString()
        .padStart(decimals, "0")
        .replace(/0+$/, "");
      return frac.length > 0 ? `${whole}.${frac}` : whole;
    }
  }

  throw new Error(
    `Invalid fixed-point decimal amount: "${String(formatted ?? rawStroops ?? "")}"`
  );
}

// ============================================================================
// 3. AgentsPage Helpers (#6, #13, #14)
// ============================================================================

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

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function crc16Xmodem(bytes) {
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

/**
 * Pure Stellar Ed25519 public key (`G...` StrKey or 64-char hex) -> lowercase 32-byte hex.
 * Validates version byte (`6 << 3 === 48`) and CRC16-XMODEM checksum for StrKeys.
 */
export function ed25519PublicKeyToHex(publicKeyOrHex) {
  if (typeof publicKeyOrHex !== "string") return null;
  const trimmed = publicKeyOrHex.trim();
  if (!trimmed) return null;

  const maybeHex = trimmed.replace(/^0x/i, "");
  if (/^[0-9a-f]{64}$/i.test(maybeHex)) {
    return maybeHex.toLowerCase();
  }

  if (trimmed.length !== 56 || !trimmed.startsWith("G")) {
    return null;
  }

  const out = new Uint8Array(35);
  let bits = 0;
  let value = 0;
  let outIdx = 0;

  for (let i = 0; i < trimmed.length; i += 1) {
    const idx = BASE32_ALPHABET.indexOf(trimmed[i]);
    if (idx < 0) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out[outIdx] = (value >>> bits) & 0xff;
      outIdx += 1;
    }
  }

  if (outIdx !== 35 || bits !== 0) return null;
  // Version byte for Ed25519 public key (G...) is 6 << 3 = 48 (0x30)
  if (out[0] !== 48) return null;

  const expectedCrc = out[33] | (out[34] << 8);
  if (crc16Xmodem(out.subarray(0, 33)) !== expectedCrc) {
    return null;
  }

  let hex = "";
  for (let i = 1; i < 33; i += 1) {
    hex += out[i].toString(16).padStart(2, "0");
  }
  return hex;
}

/**
 * Finds the exact agent context rule ID matching a newly generated Ed25519 public key (#6).
 * NEVER guesses by max rule ID or `contextRulesCount - 1`.
 */
export function findAgentRuleIdBySignerKey(
  agentSessionRules,
  expectedPublicKeyOrHex
) {
  const expectedHex = ed25519PublicKeyToHex(expectedPublicKeyOrHex);
  if (!expectedHex || !Array.isArray(agentSessionRules)) return null;

  for (const rule of agentSessionRules) {
    if (
      !rule ||
      typeof rule.id !== "number" ||
      !Number.isInteger(rule.id) ||
      rule.id < 0 ||
      !Array.isArray(rule.signers)
    ) {
      continue;
    }
    const hasMatchingSigner = rule.signers.some((signer) => {
      if (!signer || typeof signer.keyDataHex !== "string") return false;
      if (signer.kind === "Delegated") return false;
      const normalized = signer.keyDataHex
        .trim()
        .replace(/^0x/i, "")
        .toLowerCase();
      return normalized === expectedHex;
    });
    if (hasMatchingSigner) {
      return rule.id;
    }
  }
  return null;
}

/**
 * Resolves the newly installed agent rule ID from `returnValue` first, then exact signer
 * public-key match on `agentSessionRules`. Returns `null` if not definitively identified (#6).
 */
export function resolveInstalledAgentRuleId({
  returnValue,
  agentSessionRules,
  agentPublicKey,
}) {
  const fromReturn = extractRuleIdFromReturnValue(returnValue);
  if (fromReturn !== null) return fromReturn;
  return findAgentRuleIdBySignerKey(agentSessionRules, agentPublicKey);
}

/**
 * Fetches a fresh live ledger sequence before computing an agent rule's `validUntilLedger` (#13a).
 * Order: live RPC `getLatestLedger()` -> fresh `/api/health` -> fallback cached ledgers.
 */
export async function resolveFreshBaseLedger({
  getLatestLedger,
  fetchHealthLedger,
  fallbackLedgers = [],
}) {
  if (typeof getLatestLedger === "function") {
    try {
      const res = await getLatestLedger();
      const seq = typeof res === "number" ? res : res?.sequence;
      if (typeof seq === "number" && Number.isInteger(seq) && seq > 0) {
        return seq;
      }
    } catch {
      // Fall through to fresh health check
    }
  }

  if (typeof fetchHealthLedger === "function") {
    try {
      const res = await fetchHealthLedger();
      const seq =
        typeof res === "number"
          ? res
          : res?.data?.latestLedger ?? res?.ledger ?? res?.latestLedger;
      if (typeof seq === "number" && Number.isInteger(seq) && seq > 0) {
        return seq;
      }
    } catch {
      // Fall through to cached ledgers
    }
  }

  let bestFallback = null;
  for (const candidate of fallbackLedgers) {
    if (
      typeof candidate === "number" &&
      Number.isInteger(candidate) &&
      candidate > 0
    ) {
      if (bestFallback === null || candidate > bestFallback) {
        bestFallback = candidate;
      }
    }
  }
  if (bestFallback !== null) {
    return bestFallback;
  }

  throw new Error(
    "Unable to fetch a live Stellar ledger sequence. Check RPC connectivity and retry."
  );
}

/**
 * Computes Edit Limits expiry validation state (#13b).
 * When `editExpiryDisabled` (`maxRuleRemainingLedgers < 10`), ignores any hidden/stale
 * input value so `editExpiryTooShort` and `editExpiryExceedsRuleCap` are both `false`.
 */
export function computeEditExpiryState({
  editExpiryLedgers,
  currentLedger,
  ruleValidUntil,
}) {
  const maxRuleRemainingLedgers =
    typeof ruleValidUntil === "number" && ruleValidUntil > 0
      ? Math.max(0, ruleValidUntil - currentLedger)
      : null;
  const editExpiryDisabled =
    maxRuleRemainingLedgers !== null && maxRuleRemainingLedgers < 10;

  if (editExpiryDisabled) {
    return {
      maxRuleRemainingLedgers,
      editExpiryDisabled: true,
      parsedEditExpiry: null,
      editExpiryExceedsRuleCap: false,
      editExpiryTooShort: false,
    };
  }

  const trimmed = String(editExpiryLedgers ?? "").trim();
  if (trimmed === "" || trimmed === "0") {
    return {
      maxRuleRemainingLedgers,
      editExpiryDisabled: false,
      parsedEditExpiry: null,
      editExpiryExceedsRuleCap: false,
      editExpiryTooShort: false,
    };
  }

  const isDigits = /^\d+$/.test(trimmed);
  const parsedEditExpiry = isDigits ? Number.parseInt(trimmed, 10) : Number.NaN;
  const isValidInt = isDigits && Number.isInteger(parsedEditExpiry);

  const editExpiryExceedsRuleCap = Boolean(
    maxRuleRemainingLedgers !== null &&
      isValidInt &&
      parsedEditExpiry > maxRuleRemainingLedgers
  );
  const editExpiryTooShort = Boolean(!isValidInt || parsedEditExpiry < 10);

  return {
    maxRuleRemainingLedgers,
    editExpiryDisabled: false,
    parsedEditExpiry: isValidInt ? parsedEditExpiry : null,
    editExpiryExceedsRuleCap,
    editExpiryTooShort,
  };
}

/**
 * Resolves the `expiryLedger` value to submit in `MeridianAgentPolicy.update_policy` (#13b):
 * - When `editExpiryDisabled` (< 10 ledgers left on rule) OR input is blank: preserves `existingExpiryLedger ?? 0`.
 * - When enabled AND user explicitly entered `"0"`: sets `0` (removes policy-level expiry).
 * - Otherwise validates `>= 10` and `<= maxRuleRemainingLedgers` and returns `currentLedger + ledgersFromNow`.
 */
export function resolveEditPolicyExpiryLedger({
  editExpiryLedgers,
  existingExpiryLedger,
  currentLedger,
  ruleValidUntil,
  ruleId,
}) {
  const preserved =
    typeof existingExpiryLedger === "number" &&
    Number.isInteger(existingExpiryLedger) &&
    existingExpiryLedger > 0
      ? existingExpiryLedger
      : 0;

  const state = computeEditExpiryState({
    editExpiryLedgers,
    currentLedger,
    ruleValidUntil,
  });

  if (state.editExpiryDisabled) {
    return preserved;
  }

  const rawExpiry = String(editExpiryLedgers ?? "").trim();
  if (rawExpiry === "") {
    return preserved;
  }
  if (rawExpiry === "0") {
    return 0;
  }

  if (state.editExpiryTooShort || state.parsedEditExpiry === null) {
    throw new Error(
      "Expiry must be at least 10 ledgers from now (or leave blank to keep current expiry, or enter 0 to clear policy-level expiry)."
    );
  }
  if (
    state.editExpiryExceedsRuleCap &&
    state.maxRuleRemainingLedgers !== null &&
    typeof ruleValidUntil === "number"
  ) {
    const ruleTag =
      typeof ruleId === "number" ? `Rule #${ruleId}` : "this rule";
    throw new Error(
      `Cannot extend expiry beyond ${ruleTag}'s immutable on-chain cap (${state.maxRuleRemainingLedgers.toLocaleString()} ledgers left, ledger ${ruleValidUntil.toLocaleString()}). Enter a smaller value to shorten it, or create a new agent key for a longer lifetime.`
    );
  }

  return currentLedger + state.parsedEditExpiry;
}

/**
 * Evaluates whether a paid x402 endpoint will be approved or refused by the active agent policy (#14).
 * Includes merchant allowlist checking (`#4017`) alongside revoked, expired, per-tx, and daily limits.
 */
export function evaluateX402EndpointEligibility({
  policy,
  endpoint,
  serverPayTo,
}) {
  const priceUsd = endpoint?.priceUsd ?? "";
  if (!policy?.installed) {
    return {
      isRevoked: false,
      isExpired: false,
      willBeRefusedByMerchant: false,
      willExceedPerTxCap: false,
      dailyBudgetExhausted: false,
      willExceedDailyBudget: false,
      willBeRefused: false,
      statusLabel: "",
      buttonLabel: `Pay ${priceUsd}`,
    };
  }

  const isRevoked = Boolean(policy.revoked);
  const isExpired = Boolean(policy.expired);
  const isPolicyInactive = isRevoked || isExpired;

  const targetMerchant =
    (typeof endpoint?.payTo === "string" && endpoint.payTo.trim()) ||
    (typeof serverPayTo === "string" && serverPayTo.trim()) ||
    null;
  const allowedMerchants = Array.isArray(policy.allowedMerchants)
    ? policy.allowedMerchants
    : [];
  const willBeRefusedByMerchant = Boolean(
    allowedMerchants.length > 0 &&
      targetMerchant &&
      !allowedMerchants.includes(targetMerchant)
  );

  let priceStroops = null;
  try {
    if (endpoint?.amountStroops !== undefined && endpoint?.amountStroops !== null && String(endpoint.amountStroops).trim() !== "") {
      priceStroops = BigInt(endpoint.amountStroops);
    }
  } catch {
    priceStroops = null;
  }

  const maxPerTxStroops =
    policy.maxPerTxRaw !== undefined && policy.maxPerTxRaw !== null
      ? BigInt(policy.maxPerTxRaw)
      : null;
  const remainingDailyStroops =
    policy.remainingDailyBudgetRaw !== undefined &&
    policy.remainingDailyBudgetRaw !== null
      ? BigInt(policy.remainingDailyBudgetRaw)
      : null;
  const perTxCap = policy.maxPerTx ?? 0;
  const remainingDaily = policy.remainingDailyBudget ?? 0;

  const willExceedPerTxCap =
    !isPolicyInactive &&
    (priceStroops !== null && maxPerTxStroops !== null
      ? priceStroops > maxPerTxStroops
      : Number(endpoint?.priceUsdc ?? "0") > perTxCap);

  const willExceedDailyBudget =
    !isPolicyInactive &&
    (priceStroops !== null && remainingDailyStroops !== null
      ? remainingDailyStroops <= 0n || priceStroops > remainingDailyStroops
      : remainingDaily <= 0 || Number(endpoint?.priceUsdc ?? "0") > remainingDaily);

  const dailyBudgetExhausted =
    !isPolicyInactive &&
    (remainingDailyStroops !== null
      ? remainingDailyStroops <= 0n
      : remainingDaily <= 0);

  const willBeRefused =
    isRevoked ||
    isExpired ||
    willBeRefusedByMerchant ||
    willExceedPerTxCap ||
    willExceedDailyBudget;

  let statusLabel;
  if (isRevoked && isExpired) {
    statusLabel = "Will be refused: revoked & expired";
  } else if (isRevoked) {
    statusLabel = "Will be refused: revoked";
  } else if (isExpired) {
    statusLabel = "Will be refused: expired";
  } else if (willBeRefusedByMerchant) {
    statusLabel = "Will be refused: merchant not allowed (#4017)";
  } else if (willExceedPerTxCap) {
    statusLabel = "Will be refused: over per-payment cap";
  } else if (dailyBudgetExhausted) {
    statusLabel = "Will be refused: daily limit reached";
  } else if (willExceedDailyBudget) {
    statusLabel = "Will be refused: exceeds remaining daily budget";
  } else {
    statusLabel = "Within your limits";
  }

  return {
    isRevoked,
    isExpired,
    willBeRefusedByMerchant,
    willExceedPerTxCap,
    dailyBudgetExhausted,
    willExceedDailyBudget,
    willBeRefused,
    statusLabel,
    buttonLabel: willBeRefused ? `Test refusal (${priceUsd})` : `Pay ${priceUsd}`,
  };
}

// ============================================================================
// 4. GrowPage Helpers (#7, #16)
// ============================================================================

/**
 * Extracts exact confirmed `YieldActionResult.amount` (stroops as BigInt) from
 * `MeridianDeFiRouter.supply_excess` or `withdraw_yield` returnValue (#7).
 */
export function extractYieldActionAmountStroops(returnValue) {
  if (!returnValue || typeof returnValue !== "object") return null;
  const raw = returnValue.amount;
  if (typeof raw === "bigint") {
    return raw >= 0n ? raw : null;
  }
  if (typeof raw === "number") {
    return Number.isSafeInteger(raw) && raw >= 0 ? BigInt(raw) : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) {
      return BigInt(trimmed);
    }
  }
  return null;
}

/**
 * Verifies live USDC balance right before Step 2 (`supply_excess`) after Step 1 (`set_buffer`) (#7).
 * Stops before executing Step 2 if balance read failed or live excess differs from intended supply.
 */
export function evaluatePreSupplyLiveBalance({
  freshSummary,
  nextBufferStroops,
  intendedSupplyStroops,
  fetchError = null,
}) {
  const usdc = freshSummary?.balances?.USDC;
  if (
    fetchError ||
    !usdc ||
    usdc.available === false ||
    Boolean(usdc.readError) ||
    typeof usdc.raw !== "string" ||
    !/^\d+$/.test(usdc.raw.trim())
  ) {
    return {
      ok: false,
      reason: "balance_unavailable",
      liveBalanceStroops: null,
      liveExcessStroops: null,
      intendedSupplyStroops,
      nextBufferStroops,
      readError:
        fetchError ||
        usdc?.readError ||
        "Live USDC balance could not be verified from RPC.",
    };
  }

  const liveBalanceStroops = BigInt(usdc.raw.trim());
  const liveExcessStroops =
    liveBalanceStroops > nextBufferStroops
      ? liveBalanceStroops - nextBufferStroops
      : 0n;

  if (liveExcessStroops !== intendedSupplyStroops) {
    return {
      ok: false,
      reason:
        liveExcessStroops <= 0n ? "no_excess_remaining" : "balance_changed",
      liveBalanceStroops,
      liveExcessStroops,
      intendedSupplyStroops,
      nextBufferStroops,
      readError: null,
    };
  }

  return {
    ok: true,
    reason: "matched",
    liveBalanceStroops,
    liveExcessStroops,
    intendedSupplyStroops,
    nextBufferStroops,
    readError: null,
  };
}

/**
 * Determines which prior buffer target (in stroops) must be saved IMMEDIATELY after
 * Step 1 (`set_buffer`) confirms on-chain, BEFORE Step 2 (`supply_excess`) runs (#16).
 */
export function shouldPersistPriorBufferAfterStep1({
  requiresBufferStep,
  existingPriorBufferStroops,
  previousBufferStroops,
  nextBufferStroops,
}) {
  if (!requiresBufferStep) return null;
  if (existingPriorBufferStroops !== null && existingPriorBufferStroops !== undefined) {
    return existingPriorBufferStroops !== nextBufferStroops
      ? existingPriorBufferStroops
      : null;
  }
  if (previousBufferStroops !== nextBufferStroops) {
    return previousBufferStroops;
  }
  return null;
}

/**
 * Returns true whenever a saved prior reserve target differs from the current on-chain buffer,
 * enabling recovery even when `collateralRaw === 0n` after an interrupted Step 2 (#16).
 */
export function canShowPriorBufferRestore({
  priorBufferStroops,
  currentBufferStroops,
}) {
  return (
    priorBufferStroops !== null &&
    priorBufferStroops !== undefined &&
    priorBufferStroops !== currentBufferStroops
  );
}

// ============================================================================
// 5. PayPage Helpers (#15)
// ============================================================================

/**
 * Evaluates live quote freshness and swap submission eligibility for PayPage (#15).
 * Ensures cached reserve estimates or failed quote refreshes NEVER enable submit
 * or display "Passes live 3-oracle".
 */
export function evaluatePayQuoteState({
  oracles,
  activeQuote,
  oraclesError,
  loadingOracles,
  quotingLive,
  quotedParams,
  amountUsdc,
  slippageBps,
  canSign,
  testingRefusal,
  executingSwap,
  recipientValid,
  amountValid,
  amountExceedsBalance,
}) {
  const trimmedAmount = String(amountUsdc ?? "").trim();
  const hasLiveQuoteForCurrentInputs = Boolean(
    oracles &&
      activeQuote &&
      !oraclesError &&
      !loadingOracles &&
      !quotingLive &&
      quotedParams &&
      quotedParams.amountUsdc === trimmedAmount &&
      quotedParams.slippageBps === slippageBps
  );

  const guardRefusingQuote = Boolean(activeQuote && !activeQuote.passesGuard);
  const canClaimPassesLive = Boolean(
    hasLiveQuoteForCurrentInputs && activeQuote?.passesGuard
  );

  const canSubmitSwap = Boolean(
    canSign &&
      !testingRefusal &&
      !executingSwap &&
      recipientValid &&
      amountValid &&
      !amountExceedsBalance &&
      hasLiveQuoteForCurrentInputs &&
      !guardRefusingQuote
  );

  let quoteStatusKind;
  let statusMessage;

  if (!amountValid) {
    quoteStatusKind = "invalid_amount";
    statusMessage =
      "Enter a valid USDC amount above 0 to check live oracle price protection.";
  } else if (oraclesError) {
    quoteStatusKind = "unavailable";
    statusMessage =
      "Live 3-oracle quote unavailable — refresh rates to verify before paying";
  } else if (loadingOracles || quotingLive || !hasLiveQuoteForCurrentInputs) {
    if (!oracles && !loadingOracles && !quotingLive) {
      quoteStatusKind = "unavailable";
      statusMessage =
        "Live 3-oracle quote unavailable — refresh rates to verify before paying";
    } else {
      quoteStatusKind = "refreshing";
      statusMessage = "Refreshing live 3-oracle quote…";
    }
  } else if (activeQuote?.passesGuard) {
    quoteStatusKind = "passes_live";
    statusMessage = `Passes live 3-oracle ${slippageBps / 100}% check for ${trimmedAmount || "0"} USDC`;
  } else {
    quoteStatusKind = "refused_live";
    statusMessage = `Refused at ${slippageBps / 100}% (#7021)`;
  }

  return {
    hasLiveQuoteForCurrentInputs,
    guardRefusingQuote,
    canClaimPassesLive,
    canSubmitSwap,
    quoteStatusKind,
    statusMessage,
  };
}
