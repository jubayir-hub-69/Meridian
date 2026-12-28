/**
 * Pure, deterministic account/summary/rule/balance guard helpers shared between
 * `MeridianContext.tsx`, `DashboardPage.tsx`, `RecoveryPage.tsx`, and offline
 * Node regression tests (`tests/context-recovery-regressions.test.mjs`).
 */

/**
 * Returns `true` only when `targetAccountId` is a non-empty contract ID that
 * matches the currently active account ID.
 */
export function isActiveAccountMatch(activeAccountId, targetAccountId) {
  return Boolean(
    typeof targetAccountId === "string" &&
      targetAccountId.length > 0 &&
      activeAccountId === targetAccountId
  );
}

/**
 * Guard for publishing an async summary fetch result (data, error, or loading
 * transition) into active React view state.
 *
 * Returns `true` ONLY when:
 * 1. `targetAccountId` is still the active account (`activeAccountId === targetAccountId`), AND
 * 2. `requestSeq` matches `latestActiveSeq` (preventing older in-flight responses
 *    for the same account or background fetches started while another account was
 *    active from clobbering newer view state).
 */
export function shouldPublishSummaryResult({
  targetAccountId,
  activeAccountId,
  requestSeq,
  latestActiveSeq,
}) {
  return Boolean(
    isActiveAccountMatch(activeAccountId, targetAccountId) &&
      typeof requestSeq === "number" &&
      requestSeq > 0 &&
      requestSeq === latestActiveSeq
  );
}

function isValidLocalAgentSessionObject(val) {
  if (!val || typeof val !== "object") return false;
  return (
    typeof val.secret === "string" &&
    typeof val.publicKey === "string" &&
    typeof val.ruleId === "number" &&
    Number.isInteger(val.ruleId) &&
    val.ruleId >= 0
  );
}

export function pickLatestAgentSession(byRule) {
  if (!byRule || typeof byRule !== "object") return undefined;
  const ruleIds = Object.keys(byRule)
    .map((k) => Number.parseInt(k, 10))
    .filter((n) => Number.isInteger(n) && n >= 0)
    .sort((a, b) => b - a);
  return ruleIds.length > 0 ? byRule[ruleIds[0]] : undefined;
}

export function normalizeAccountAgentSessions(account) {
  const byRule = {};

  if (account.agentSessionsByRule && typeof account.agentSessionsByRule === "object") {
    for (const [rawKey, entry] of Object.entries(account.agentSessionsByRule)) {
      const parsedKey = Number.parseInt(rawKey, 10);
      if (
        Number.isInteger(parsedKey) &&
        parsedKey >= 0 &&
        isValidLocalAgentSessionObject(entry)
      ) {
        const normalizedEntry = { ...entry, ruleId: entry.ruleId };
        byRule[normalizedEntry.ruleId] = normalizedEntry;
      }
    }
  }

  let activeSession = isValidLocalAgentSessionObject(account.agentSession)
    ? account.agentSession
    : undefined;

  if (activeSession) {
    byRule[activeSession.ruleId] = activeSession;
  } else {
    activeSession = pickLatestAgentSession(byRule);
  }

  const hasMapEntries = Object.keys(byRule).length > 0;
  return {
    ...account,
    agentSession: activeSession,
    agentSessionsByRule: hasMapEntries ? byRule : undefined,
  };
}

/**
 * Pure account-scoped state patcher.
 *
 * Updates ONLY the saved account matching `contractId` without ever changing
 * `state.activeAccountId` or mutating any other account. If `contractId` does
 * not exist in `state.accounts`, returns `state` unchanged.
 */
export function patchAccountById(state, contractId, patch) {
  const cleanId = typeof contractId === "string" ? contractId.trim() : "";
  if (!state || !Array.isArray(state.accounts) || !cleanId) {
    return state;
  }
  const idx = state.accounts.findIndex((a) => a.contractId === cleanId);
  if (idx < 0) return state;

  const current = normalizeAccountAgentSessions(state.accounts[idx]);
  let next;
  if (typeof patch === "function") {
    const patched = patch(current);
    next = normalizeAccountAgentSessions({
      ...patched,
      contractId: current.contractId,
    });
  } else {
    const hasExplicitMap = "agentSessionsByRule" in patch;
    const byRule = hasExplicitMap
      ? { ...(patch.agentSessionsByRule ?? {}) }
      : { ...(current.agentSessionsByRule ?? {}) };
    if (patch.agentSession) {
      byRule[patch.agentSession.ruleId] = patch.agentSession;
    }
    const hasEntries = Object.keys(byRule).length > 0;
    const nextActiveSession =
      "agentSession" in patch
        ? patch.agentSession
        : hasExplicitMap
          ? current.agentSession && byRule[current.agentSession.ruleId]
            ? byRule[current.agentSession.ruleId]
            : pickLatestAgentSession(byRule)
          : current.agentSession;

    next = {
      ...current,
      ...patch,
      contractId: current.contractId,
      agentSession: nextActiveSession,
      agentSessionsByRule: hasEntries ? byRule : undefined,
    };
  }

  const nextAccounts = [...state.accounts];
  nextAccounts[idx] = next;
  return {
    activeAccountId: state.activeAccountId,
    accounts: nextAccounts,
  };
}

/**
 * Pure account-scoped agent session remover.
 *
 * Removes `ruleId` from the account identified by `contractId` (or
 * `state.activeAccountId` when omitted), preserving `state.activeAccountId`
 * and leaving every other account untouched.
 */
export function removeAgentSessionByRule(state, ruleId, contractId) {
  if (!Number.isInteger(ruleId) || ruleId < 0) return state;
  if (!state || !Array.isArray(state.accounts)) return state;
  const targetId =
    typeof contractId === "string" && contractId.trim().length > 0
      ? contractId.trim()
      : state.activeAccountId;
  if (!targetId) return state;

  const idx = state.accounts.findIndex((a) => a.contractId === targetId);
  if (idx < 0) return state;

  const current = normalizeAccountAgentSessions(state.accounts[idx]);
  const nextByRule = { ...(current.agentSessionsByRule ?? {}) };
  delete nextByRule[ruleId];

  const nextActiveSession =
    current.agentSession && current.agentSession.ruleId !== ruleId
      ? current.agentSession
      : pickLatestAgentSession(nextByRule);

  const hasEntries = Object.keys(nextByRule).length > 0;
  const nextAccount = {
    ...current,
    agentSession: nextActiveSession,
    agentSessionsByRule: hasEntries ? nextByRule : undefined,
  };

  const nextAccounts = [...state.accounts];
  nextAccounts[idx] = nextAccount;
  return {
    activeAccountId: state.activeAccountId,
    accounts: nextAccounts,
  };
}

/**
 * Extracts a non-negative integer context rule ID from a Soroban simulation/tx
 * `returnValue`. Never fabricates an ID.
 */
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

/**
 * Finds the exact on-chain PQ recovery rule ID matching `expectedKeyHashHex`.
 * Returns `null` when no rule matches (never guesses `existingMax + 1`).
 */
export function findMlDsaRuleIdByKeyHash(rules, expectedKeyHashHex) {
  if (!Array.isArray(rules) || typeof expectedKeyHashHex !== "string") {
    return null;
  }
  const expected = expectedKeyHashHex.trim().toLowerCase();
  if (!expected) return null;
  for (const rule of rules) {
    if (!rule || !Array.isArray(rule.signers)) continue;
    const matched = rule.signers.some(
      (s) =>
        s &&
        s.role === "pq_recovery" &&
        typeof s.keyDataHex === "string" &&
        s.keyDataHex.toLowerCase() === expected
    );
    if (matched && Number.isInteger(rule.id) && rule.id >= 0) {
      return rule.id;
    }
  }
  return null;
}

/**
 * Returns `true` when removing `ruleId` corresponds to the account's stored
 * local ML-DSA-65 recovery key.
 */
export function shouldClearMlDsaForRemovedRule(account, ruleId, ruleFromSummary) {
  if (!account || !Number.isInteger(ruleId) || ruleId < 0) return false;
  if (account.mldsaRuleId === ruleId) return true;
  const localHash = account.mldsaKeypair?.keyHashHex?.toLowerCase();
  if (!localHash || !Array.isArray(ruleFromSummary?.signers)) return false;
  return ruleFromSummary.signers.some(
    (s) =>
      s &&
      s.role === "pq_recovery" &&
      typeof s.keyDataHex === "string" &&
      s.keyDataHex.toLowerCase() === localHash
  );
}

/**
 * Clears local ML-DSA key references from `account` only if the removed rule
 * matches the account's stored ML-DSA key/rule.
 */
export function clearRemovedRuleFromAccount(account, ruleId, ruleFromSummary) {
  if (!shouldClearMlDsaForRemovedRule(account, ruleId, ruleFromSummary)) {
    return account;
  }
  return {
    ...account,
    mldsaKeypair: undefined,
    mldsaRuleId: undefined,
  };
}

/**
 * Definitively confirms whether `ruleId` has been removed on-chain using direct
 * `GET /api/account/:contractId/rules/:ruleId` presence lookups.
 *
 * Returns `true` ONLY when `res.data.status === "absent"` (and `exists !== true`).
 * Returns `false` on `"present"`, `"unknown"`, malformed responses, or any
 * network/RPC error or timeout — preserving local state unless absence is proven.
 */
export async function confirmRuleAbsentOnChain({
  contractId,
  ruleId,
  fetchRulePresence,
  attempts = 2,
  retryDelayMs = 1200,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  onConfirmedAbsent,
}) {
  const cleanId = typeof contractId === "string" ? contractId.trim() : "";
  if (!cleanId || !Number.isInteger(ruleId) || ruleId < 0) {
    return false;
  }
  const totalAttempts = Math.max(1, attempts);
  for (let attempt = 1; attempt <= totalAttempts; attempt += 1) {
    try {
      const res = await fetchRulePresence(cleanId, ruleId);
      const data = res?.data;
      if (data?.status === "absent" && data.exists !== true) {
        if (typeof onConfirmedAbsent === "function") {
          try {
            onConfirmedAbsent(cleanId, ruleId);
          } catch {
            // Non-blocking callback must not turn a confirmed absence into false
          }
        }
        return true;
      }
    } catch {
      // Never treat network/RPC/timeout errors as rule absence
    }
    if (attempt < totalAttempts && retryDelayMs > 0) {
      await sleep(retryDelayMs);
    }
  }
  return false;
}

/**
 * Returns `true` when a SAC balance entry represents a failed/unavailable RPC
 * read (`available === false` or non-empty `readError`) rather than a valid
 * balance (such as a real `0.00` balance).
 */
export function isBalanceUnavailable(balance) {
  return Boolean(
    balance &&
      (balance.available === false ||
        (typeof balance.readError === "string"
          ? balance.readError.trim().length > 0
          : Boolean(balance.readError)))
  );
}

/**
 * Classifies a SAC balance for UI display so failed reads are rendered as
 * `"unavailable"` instead of `"0.00"`.
 */
export function classifyBalanceDisplay(balance) {
  if (!balance) {
    return {
      status: "missing",
      available: false,
      amount: null,
      readError: null,
    };
  }
  if (isBalanceUnavailable(balance)) {
    const readError =
      typeof balance.readError === "string" && balance.readError.trim().length > 0
        ? balance.readError.trim()
        : "Balance read failed";
    return {
      status: "unavailable",
      available: false,
      amount: null,
      readError,
    };
  }
  return {
    status: "available",
    available: true,
    amount: typeof balance.amount === "number" ? balance.amount : 0,
    readError: null,
  };
}
