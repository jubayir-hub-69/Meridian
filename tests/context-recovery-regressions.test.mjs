import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  classifyBalanceDisplay,
  clearRemovedRuleFromAccount,
  confirmRuleAbsentOnChain,
  extractRuleIdFromReturnValue,
  findMlDsaRuleIdByKeyHash,
  isActiveAccountMatch,
  isBalanceUnavailable,
  normalizeAccountAgentSessions,
  patchAccountById,
  pickLatestAgentSession,
  removeAgentSessionByRule,
  shouldClearMlDsaForRemovedRule,
  shouldPublishSummaryResult,
} from "../web/src/lib/accountGuards.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

const ACCOUNT_A = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const ACCOUNT_B = "CBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";

function makeFakeMlDsaKeypair(tag) {
  const byte = tag.slice(0, 2).padEnd(2, "a").toLowerCase();
  return {
    publicKeyHex: byte.repeat(1952),
    secretKeyHex: byte.repeat(4032),
    keyHashHex: byte.repeat(32),
    publicKeyBytes: 1952,
    secretKeyBytes: 4032,
    signatureBytes: 3309,
  };
}

function makeFakeAgentSession(ruleId, tag) {
  return {
    // Intentionally short placeholder (never a 56-char Stellar S... seed)
    secret: `TEST_AGENT_SEED_${tag}_${ruleId}`,
    publicKey: `GTESTAGENTPUBLICKEY_${tag}_${ruleId}`,
    ruleId,
    merchantAddress: "GTESTMERCHANTADDRESS000000000000000000000000000000000000",
    maxPerTxUsdc: "0.01",
    dailyLimitUsdc: "0.05",
  };
}

function makeAccount(contractId, extras = {}) {
  return {
    contractId,
    mode: "ed25519",
    label: contractId === ACCOUNT_A ? "Account A" : "Account B",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...extras,
  };
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// ============================================================================
// Issue #1 — Late results & account-scoped state updates
// ============================================================================

describe("Issue #1: Late async results stay scoped to the initiating account", () => {
  it("reproduces A recovery registration -> switch to B -> B loads -> A resolves late without corrupting B", async () => {
    const keyA = makeFakeMlDsaKeypair("aa");
    const keyB = makeFakeMlDsaKeypair("bb");

    let accountsState = {
      activeAccountId: ACCOUNT_A,
      accounts: [
        makeAccount(ACCOUNT_A),
        makeAccount(ACCOUNT_B, { mldsaKeypair: keyB, mldsaRuleId: 4 }),
      ],
    };

    // Simulated MeridianContext view state + monotonic request sequence + SWR cache
    const summaryCache = new Map();
    const summaryCacheSeq = new Map();
    let summaryReqSeq = 0;
    let activeView = {
      summary: null,
      ledger: null,
      loading: false,
      error: null,
    };

    const refreshSummaryWithFetcher = async (targetId, fetcher) => {
      const startedForActive = isActiveAccountMatch(
        accountsState.activeAccountId,
        targetId
      );
      const reqSeq = startedForActive ? ++summaryReqSeq : -1;
      const cacheSeq = (summaryCacheSeq.get(targetId) ?? 0) + 1;
      summaryCacheSeq.set(targetId, cacheSeq);
      if (startedForActive) {
        activeView = { ...activeView, loading: true, error: null };
      }
      try {
        const res = await fetcher(targetId);
        if (summaryCacheSeq.get(targetId) === cacheSeq) {
          summaryCache.set(targetId, { data: res.data, ledger: res.ledger });
        }
        if (
          shouldPublishSummaryResult({
            targetAccountId: targetId,
            activeAccountId: accountsState.activeAccountId,
            requestSeq: reqSeq,
            latestActiveSeq: summaryReqSeq,
          })
        ) {
          activeView = {
            summary: res.data,
            ledger: res.ledger,
            loading: false,
            error: null,
          };
        }
        return res.data;
      } catch (err) {
        if (
          shouldPublishSummaryResult({
            targetAccountId: targetId,
            activeAccountId: accountsState.activeAccountId,
            requestSeq: reqSeq,
            latestActiveSeq: summaryReqSeq,
          })
        ) {
          activeView = {
            ...activeView,
            loading: false,
            error: err.message,
          };
        }
        return null;
      }
    };

    // 1. Start summary refresh & recovery registration for Account A
    const summaryADeferred = createDeferred();
    const regADeferred = createDeferred();
    const pendingSummaryA = refreshSummaryWithFetcher(
      ACCOUNT_A,
      () => summaryADeferred.promise
    );

    const targetAccountIdForReg = accountsState.activeAccountId;
    let recoveryUiNotice = null;
    const pendingRegA = (async () => {
      const regResult = await regADeferred.promise;
      const assignedRuleId =
        extractRuleIdFromReturnValue(regResult.returnValue) ??
        findMlDsaRuleIdByKeyHash(regResult.rules, keyA.keyHashHex);
      accountsState = patchAccountById(accountsState, targetAccountIdForReg, {
        mldsaKeypair: keyA,
        mldsaRuleId: assignedRuleId ?? undefined,
      });
      if (
        isActiveAccountMatch(accountsState.activeAccountId, targetAccountIdForReg)
      ) {
        recoveryUiNotice = `Registered Rule #${assignedRuleId} for ${targetAccountIdForReg}`;
      }
    })();

    // 2. Switch to Account B while A's summary and registration are still in-flight
    accountsState = { ...accountsState, activeAccountId: ACCOUNT_B };
    summaryReqSeq += 1;
    activeView = { summary: null, ledger: null, loading: true, error: null };

    // 3. Account B's summary loads cleanly
    const summaryBData = { address: ACCOUNT_B, balances: { USDC: { amount: 42 } } };
    await refreshSummaryWithFetcher(ACCOUNT_B, async () => ({
      data: summaryBData,
      ledger: 5002,
    }));

    assert.equal(accountsState.activeAccountId, ACCOUNT_B);
    assert.deepEqual(activeView.summary, summaryBData);
    assert.equal(activeView.ledger, 5002);
    assert.equal(activeView.loading, false);
    assert.equal(activeView.error, null);

    // 4. Now Account A's late summary AND late registration resolve!
    const summaryAData = { address: ACCOUNT_A, balances: { USDC: { amount: 15 } } };
    summaryADeferred.resolve({ data: summaryAData, ledger: 5001 });
    regADeferred.resolve({ returnValue: { id: 3 }, rules: [] });
    await Promise.all([pendingSummaryA, pendingRegA]);

    // 5. Verify Account B stays selected with B's summary & B's local recovery key untouched
    assert.equal(accountsState.activeAccountId, ACCOUNT_B);
    assert.deepEqual(activeView.summary, summaryBData);
    assert.equal(activeView.ledger, 5002);
    assert.equal(activeView.loading, false);
    assert.equal(activeView.error, null);
    assert.equal(
      recoveryUiNotice,
      null,
      "Late completion for A must not display a notice on B's screen"
    );

    const savedA = accountsState.accounts.find((a) => a.contractId === ACCOUNT_A);
    const savedB = accountsState.accounts.find((a) => a.contractId === ACCOUNT_B);
    assert.equal(savedA.mldsaRuleId, 3);
    assert.equal(savedA.mldsaKeypair.keyHashHex, keyA.keyHashHex);
    assert.equal(savedB.mldsaRuleId, 4);
    assert.equal(savedB.mldsaKeypair.keyHashHex, keyB.keyHashHex);

    // Cache for A was still updated safely under A's own key
    assert.deepEqual(summaryCache.get(ACCOUNT_A)?.data, summaryAData);
    assert.deepEqual(summaryCache.get(ACCOUNT_B)?.data, summaryBData);
  });

  it("blocks older in-flight summary responses for the SAME account via monotonic sequence", () => {
    assert.equal(
      shouldPublishSummaryResult({
        targetAccountId: ACCOUNT_A,
        activeAccountId: ACCOUNT_A,
        requestSeq: 1,
        latestActiveSeq: 2,
      }),
      false
    );
    assert.equal(
      shouldPublishSummaryResult({
        targetAccountId: ACCOUNT_A,
        activeAccountId: ACCOUNT_A,
        requestSeq: 2,
        latestActiveSeq: 2,
      }),
      true
    );
    // Background fetch started while another account was active (requestSeq: -1)
    assert.equal(
      shouldPublishSummaryResult({
        targetAccountId: ACCOUNT_A,
        activeAccountId: ACCOUNT_A,
        requestSeq: -1,
        latestActiveSeq: 2,
      }),
      false
    );
    // Account switched away even when sequence matched before switch
    assert.equal(
      shouldPublishSummaryResult({
        targetAccountId: ACCOUNT_A,
        activeAccountId: ACCOUNT_B,
        requestSeq: 2,
        latestActiveSeq: 2,
      }),
      false
    );
    // Disconnected (activeAccountId: null)
    assert.equal(
      shouldPublishSummaryResult({
        targetAccountId: ACCOUNT_A,
        activeAccountId: null,
        requestSeq: 2,
        latestActiveSeq: 2,
      }),
      false
    );
  });

  it("patchAccountById never switches activeAccountId, ignores unknown IDs, and preserves other accounts", () => {
    const sessA1 = makeFakeAgentSession(1, "A");
    const sessB2 = makeFakeAgentSession(2, "B");
    const initial = {
      activeAccountId: ACCOUNT_B,
      accounts: [
        makeAccount(ACCOUNT_A, { agentSession: sessA1 }),
        makeAccount(ACCOUNT_B, { agentSession: sessB2 }),
      ],
    };

    // Patch Account A while Account B is active
    const keyA = makeFakeMlDsaKeypair("11");
    const afterPatch = patchAccountById(initial, ACCOUNT_A, {
      mldsaKeypair: keyA,
      mldsaRuleId: 5,
    });
    assert.equal(afterPatch.activeAccountId, ACCOUNT_B);
    assert.equal(afterPatch.accounts[0].mldsaRuleId, 5);
    assert.equal(afterPatch.accounts[0].mldsaKeypair.keyHashHex, keyA.keyHashHex);
    assert.equal(afterPatch.accounts[0].agentSession.ruleId, 1);
    assert.equal(afterPatch.accounts[1].mldsaKeypair, undefined);
    assert.equal(afterPatch.accounts[1].agentSession.ruleId, 2);

    // Patch nonexistent account -> exact no-op
    const unchanged = patchAccountById(
      afterPatch,
      "CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC",
      { label: "Should Not Mutate" }
    );
    assert.equal(unchanged, afterPatch);

    // Functional updater cannot drift contractId or activeAccountId
    const afterFn = patchAccountById(afterPatch, ACCOUNT_A, (prev) => ({
      ...prev,
      contractId: ACCOUNT_B,
      label: "Updated A",
    }));
    assert.equal(afterFn.activeAccountId, ACCOUNT_B);
    assert.equal(afterFn.accounts[0].contractId, ACCOUNT_A);
    assert.equal(afterFn.accounts[0].label, "Updated A");
  });

  it("removeAgentSessionByRule targets explicit contractId even after switching away", () => {
    const sessA1 = makeFakeAgentSession(1, "A");
    const sessA3 = makeFakeAgentSession(3, "A");
    const sessB3 = makeFakeAgentSession(3, "B");

    const state = {
      activeAccountId: ACCOUNT_B,
      accounts: [
        normalizeAccountAgentSessions(
          makeAccount(ACCOUNT_A, {
            agentSession: sessA3,
            agentSessionsByRule: { 1: sessA1, 3: sessA3 },
          })
        ),
        normalizeAccountAgentSessions(
          makeAccount(ACCOUNT_B, {
            agentSession: sessB3,
            agentSessionsByRule: { 3: sessB3 },
          })
        ),
      ],
    };

    // Remove rule #3 from Account A while Account B is active (B also has rule #3!)
    const next = removeAgentSessionByRule(state, 3, ACCOUNT_A);
    assert.equal(next.activeAccountId, ACCOUNT_B);
    assert.equal(next.accounts[0].agentSessionsByRule[3], undefined);
    assert.equal(next.accounts[0].agentSessionsByRule[1].ruleId, 1);
    assert.equal(next.accounts[0].agentSession.ruleId, 1);
    // Account B's rule #3 is completely untouched!
    assert.equal(next.accounts[1].agentSession.ruleId, 3);
    assert.equal(next.accounts[1].agentSessionsByRule[3].secret, sessB3.secret);
    assert.equal(pickLatestAgentSession(next.accounts[0].agentSessionsByRule).ruleId, 1);
  });

  it("does not fabricate a rule ID when neither returnValue nor matching keyDataHex is found", () => {
    assert.equal(extractRuleIdFromReturnValue(null), null);
    assert.equal(extractRuleIdFromReturnValue(undefined), null);
    assert.equal(extractRuleIdFromReturnValue({ id: 7 }), 7);
    assert.equal(extractRuleIdFromReturnValue(4n), 4);
    assert.equal(extractRuleIdFromReturnValue(-1), null);

    const keyA = makeFakeMlDsaKeypair("ab");
    const otherKey = makeFakeMlDsaKeypair("cd");
    const existingRules = [
      { id: 0, signers: [{ role: "ed25519", keyDataHex: "00".repeat(32) }] },
      { id: 2, signers: [{ role: "pq_recovery", keyDataHex: otherKey.keyHashHex }] },
    ];

    // No matching keyDataHex -> returns null (NEVER fabricates existingMax + 1 = 3)
    assert.equal(findMlDsaRuleIdByKeyHash(existingRules, keyA.keyHashHex), null);

    // Exact match returns the exact on-chain rule ID
    const withMatch = [
      ...existingRules,
      {
        id: 7,
        signers: [
          { role: "pq_recovery", keyDataHex: keyA.keyHashHex.toUpperCase() },
        ],
      },
    ];
    assert.equal(findMlDsaRuleIdByKeyHash(withMatch, keyA.keyHashHex), 7);
  });
});

// ============================================================================
// Issue #3 — Definitive rule removal verification
// ============================================================================

describe("Issue #3: Rule removal requires a definitive 'absent' read", () => {
  it("returns false and preserves local ML-DSA + agent state when presence returns 'unknown' (RPC timeout)", async () => {
    const keyA = makeFakeMlDsaKeypair("ef");
    const sessA2 = makeFakeAgentSession(2, "A");
    let accountsState = {
      activeAccountId: ACCOUNT_A,
      accounts: [
        normalizeAccountAgentSessions(
          makeAccount(ACCOUNT_A, {
            mldsaKeypair: keyA,
            mldsaRuleId: 2,
            agentSession: sessA2,
          })
        ),
      ],
    };

    const calls = [];
    const sleepDelays = [];
    let refreshedAfterConfirm = false;

    const confirmed = await confirmRuleAbsentOnChain({
      contractId: ACCOUNT_A,
      ruleId: 2,
      attempts: 2,
      retryDelayMs: 1200,
      sleep: async (ms) => {
        sleepDelays.push(ms);
      },
      fetchRulePresence: async (contractId, ruleId) => {
        calls.push({ contractId, ruleId });
        return {
          ok: true,
          data: {
            status: "unknown",
            exists: null,
            ruleId,
            error: "Soroban RPC timed out",
          },
          fetchedAt: "2026-01-01T00:00:00.000Z",
          ledger: null,
        };
      },
      onConfirmedAbsent: () => {
        refreshedAfterConfirm = true;
      },
    });

    assert.equal(confirmed, false);
    assert.equal(calls.length, 2);
    assert.deepEqual(sleepDelays, [1200]);
    assert.equal(refreshedAfterConfirm, false);

    // Simulate RecoveryPage handler: cleanup only runs if `confirmed === true`
    if (confirmed) {
      accountsState = patchAccountById(accountsState, ACCOUNT_A, (prev) =>
        clearRemovedRuleFromAccount(prev, 2, null)
      );
      accountsState = removeAgentSessionByRule(accountsState, 2, ACCOUNT_A);
    }

    assert.equal(accountsState.accounts[0].mldsaRuleId, 2);
    assert.equal(accountsState.accounts[0].mldsaKeypair.keyHashHex, keyA.keyHashHex);
    assert.equal(accountsState.accounts[0].agentSession.ruleId, 2);
  });

  it("returns false when presence returns 'present' or throws a network error", async () => {
    const presentConfirmed = await confirmRuleAbsentOnChain({
      contractId: ACCOUNT_A,
      ruleId: 2,
      attempts: 2,
      retryDelayMs: 0,
      fetchRulePresence: async (_id, ruleId) => ({
        ok: true,
        data: { status: "present", exists: true, ruleId, rule: { id: ruleId } },
        fetchedAt: "2026-01-01T00:00:00.000Z",
        ledger: 100,
      }),
    });
    assert.equal(presentConfirmed, false);

    const errorConfirmed = await confirmRuleAbsentOnChain({
      contractId: ACCOUNT_A,
      ruleId: 2,
      attempts: 2,
      retryDelayMs: 0,
      fetchRulePresence: async () => {
        throw new Error("ETIMEDOUT");
      },
    });
    assert.equal(errorConfirmed, false);
  });

  it("returns true ONLY on 'absent', triggers refresh callback, and clears matching local recovery data", async () => {
    const keyA = makeFakeMlDsaKeypair("55");
    let accountsState = {
      activeAccountId: ACCOUNT_B, // Switched to B while A's removal check resolves
      accounts: [
        makeAccount(ACCOUNT_A, { mldsaKeypair: keyA, mldsaRuleId: 7 }),
        makeAccount(ACCOUNT_B, {
          mldsaKeypair: makeFakeMlDsaKeypair("66"),
          mldsaRuleId: 7,
        }),
      ],
    };

    let attemptCount = 0;
    const confirmedCalls = [];

    const confirmed = await confirmRuleAbsentOnChain({
      contractId: ACCOUNT_A,
      ruleId: 7,
      attempts: 2,
      retryDelayMs: 0,
      fetchRulePresence: async (_id, ruleId) => {
        attemptCount += 1;
        if (attemptCount === 1) {
          return {
            ok: true,
            data: { status: "present", exists: true, ruleId },
            fetchedAt: "2026-01-01T00:00:00.000Z",
            ledger: 200,
          };
        }
        return {
          ok: true,
          data: { status: "absent", exists: false, ruleId },
          fetchedAt: "2026-01-01T00:00:00.000Z",
          ledger: 201,
        };
      },
      onConfirmedAbsent: (contractId, ruleId) => {
        confirmedCalls.push({ contractId, ruleId });
      },
    });

    assert.equal(confirmed, true);
    assert.equal(attemptCount, 2);
    assert.deepEqual(confirmedCalls, [{ contractId: ACCOUNT_A, ruleId: 7 }]);

    assert.equal(
      shouldClearMlDsaForRemovedRule(accountsState.accounts[0], 7, null),
      true
    );

    accountsState = patchAccountById(accountsState, ACCOUNT_A, (prev) =>
      clearRemovedRuleFromAccount(prev, 7, null)
    );

    // Account A's rule #7 key cleared; Account B's rule #7 key & active selection untouched!
    assert.equal(accountsState.activeAccountId, ACCOUNT_B);
    assert.equal(accountsState.accounts[0].mldsaKeypair, undefined);
    assert.equal(accountsState.accounts[0].mldsaRuleId, undefined);
    assert.equal(accountsState.accounts[1].mldsaRuleId, 7);
    assert.ok(accountsState.accounts[1].mldsaKeypair);
  });
});

// ============================================================================
// Issue #9 — Distinguish unavailable balance from legitimate zero balance
// ============================================================================

describe("Issue #9: Unavailable balance is classified distinctly from 0.00", () => {
  it("flags readError and available: false as unavailable rather than 0.00", () => {
    const failedWithFlag = {
      symbol: "USDC",
      raw: "0",
      formatted: "0.0000000",
      amount: 0,
      available: false,
      readError: "Soroban RPC timeout",
    };
    assert.equal(isBalanceUnavailable(failedWithFlag), true);
    assert.deepEqual(classifyBalanceDisplay(failedWithFlag), {
      status: "unavailable",
      available: false,
      amount: null,
      readError: "Soroban RPC timeout",
    });

    const failedErrorOnly = {
      symbol: "EURC",
      raw: "0",
      formatted: "0.0000000",
      amount: 0,
      readError: "HTTP 503",
    };
    assert.equal(isBalanceUnavailable(failedErrorOnly), true);
    assert.equal(classifyBalanceDisplay(failedErrorOnly).status, "unavailable");

    const failedFlagOnly = {
      symbol: "USDC",
      raw: "0",
      formatted: "0.0000000",
      amount: 0,
      available: false,
    };
    assert.equal(isBalanceUnavailable(failedFlagOnly), true);
    assert.equal(classifyBalanceDisplay(failedFlagOnly).status, "unavailable");
  });

  it("treats genuine zero balances and positive balances as available", () => {
    const genuineZero = {
      symbol: "USDC",
      raw: "0",
      formatted: "0.0000000",
      amount: 0,
      available: true,
    };
    assert.equal(isBalanceUnavailable(genuineZero), false);
    assert.deepEqual(classifyBalanceDisplay(genuineZero), {
      status: "available",
      available: true,
      amount: 0,
      readError: null,
    });

    const positive = {
      symbol: "USDC",
      raw: "150000000",
      formatted: "15.0000000",
      amount: 15,
      available: true,
    };
    assert.equal(isBalanceUnavailable(positive), false);
    assert.equal(classifyBalanceDisplay(positive).amount, 15);

    assert.equal(isBalanceUnavailable(null), false);
    assert.equal(classifyBalanceDisplay(undefined).status, "missing");
  });
});

// ============================================================================
// CI Hygiene Guard — web/src/lib/api.ts zero-secret verification
// ============================================================================

describe("CI hygiene: web/src/lib/api.ts contains zero prohibited secret fields", () => {
  it("exposes fetchRulePresence and contains zero prohibited secret identifiers", () => {
    const apiPath = path.join(REPO_ROOT, "web", "src", "lib", "api.ts");
    const src = fs.readFileSync(apiPath, "utf8");
    assert.match(src, /export\s+interface\s+RulePresenceResult\b/);
    assert.match(src, /export\s+function\s+fetchRulePresence\b/);
    assert.doesNotMatch(
      src,
      /\b(agentSecret|ownerSecret|secretKeyHex|secretKey|agentSecretKey)\b/
    );
  });
});
