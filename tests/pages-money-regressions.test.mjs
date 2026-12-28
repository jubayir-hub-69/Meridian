import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Keypair, StrKey } from "@stellar/stellar-sdk";

import {
  canShowPriorBufferRestore,
  classifyInvoiceLoadCompleteness,
  computeEditExpiryState,
  ed25519PublicKeyToHex,
  evaluatePayQuoteState,
  evaluatePreSupplyLiveBalance,
  evaluateX402EndpointEligibility,
  extractRuleIdFromReturnValue,
  extractYieldActionAmountStroops,
  findAgentRuleIdBySignerKey,
  formatFixedPointDecimal,
  isSameAccount,
  resolveEditPolicyExpiryLedger,
  resolveFreshBaseLedger,
  resolveInstalledAgentRuleId,
  resolveInvoiceReconcileArgs,
  selectInvoiceDisplayEvent,
  shouldApplyScopedResponse,
  shouldPersistPriorBufferAfterStep1,
} from "../web/src/lib/pageGuards.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

function readWebPage(name) {
  return fs.readFileSync(
    path.join(REPO_ROOT, "web", "src", "pages", name),
    "utf8"
  );
}

// ============================================================================
// #1 — Late Invoice / Agent Responses Never Overwrite a Switched Account
// ============================================================================

describe("Item #1: Account-scoped stale-response guards (InvoicesPage & AgentsPage)", () => {
  const ACCOUNT_A = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
  const ACCOUNT_B = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";

  it("rejects late responses for account A after switching to account B", () => {
    assert.equal(isSameAccount(ACCOUNT_A, ACCOUNT_A), true);
    assert.equal(isSameAccount(ACCOUNT_A, ACCOUNT_B), false);
    assert.equal(isSameAccount(ACCOUNT_A, null), false);

    assert.equal(
      shouldApplyScopedResponse({
        requestSeq: 1,
        latestSeq: 2,
        targetAccountId: ACCOUNT_A,
        activeAccountId: ACCOUNT_B,
      }),
      false
    );
    assert.equal(
      shouldApplyScopedResponse({
        requestSeq: 2,
        latestSeq: 2,
        targetAccountId: ACCOUNT_A,
        activeAccountId: ACCOUNT_B,
      }),
      false
    );
    assert.equal(
      shouldApplyScopedResponse({
        requestSeq: 2,
        latestSeq: 3,
        targetAccountId: ACCOUNT_B,
        activeAccountId: ACCOUNT_B,
      }),
      false
    );
    assert.equal(
      shouldApplyScopedResponse({
        requestSeq: 3,
        latestSeq: 3,
        targetAccountId: ACCOUNT_B,
        activeAccountId: ACCOUNT_B,
      }),
      true
    );
  });

  it("simulates slow invoice load for A resolving & failing after B already loaded", async () => {
    let activeAccountId = ACCOUNT_A;
    let loadReqSeq = 0;
    let invoicesData = null;
    let loadError = null;

    let resolveA;
    const reqAPromise = new Promise((resolve) => {
      resolveA = resolve;
    });

    const loadInvoices = async (targetOwner, fetcher) => {
      const reqSeq = ++loadReqSeq;
      try {
        const data = await fetcher();
        if (
          shouldApplyScopedResponse({
            requestSeq: reqSeq,
            latestSeq: loadReqSeq,
            targetAccountId: targetOwner,
            activeAccountId,
          })
        ) {
          invoicesData = data;
          loadError = null;
        }
      } catch (err) {
        if (
          shouldApplyScopedResponse({
            requestSeq: reqSeq,
            latestSeq: loadReqSeq,
            targetAccountId: targetOwner,
            activeAccountId,
          })
        ) {
          loadError = err.message;
        }
      }
    };

    // Start slow load for A
    const loadA = loadInvoices(ACCOUNT_A, () => reqAPromise);

    // Switch to B and load B cleanly
    activeAccountId = ACCOUNT_B;
    await loadInvoices(ACCOUNT_B, async () => ({ owner: ACCOUNT_B, invoices: [{ id: "9" }] }));
    assert.deepEqual(invoicesData, { owner: ACCOUNT_B, invoices: [{ id: "9" }] });
    assert.equal(loadError, null);

    // Late resolution for A arrives -> MUST NOT overwrite B
    resolveA({ owner: ACCOUNT_A, invoices: [{ id: "1" }] });
    await loadA;
    assert.deepEqual(invoicesData, { owner: ACCOUNT_B, invoices: [{ id: "9" }] });
    assert.equal(loadError, null);

    // Late rejection for A -> MUST NOT set B's loadError
    const loadAFail = loadInvoices(ACCOUNT_A, async () => {
      throw new Error("A RPC timeout");
    });
    activeAccountId = ACCOUNT_B;
    loadReqSeq += 1;
    await loadAFail;
    assert.equal(loadError, null);
    assert.deepEqual(invoicesData, { owner: ACCOUNT_B, invoices: [{ id: "9" }] });
  });

  it("verifies InvoicesPage and AgentsPage use account-scoped guards and updateAccountById", () => {
    const invoicesSrc = readWebPage("InvoicesPage.tsx");
    assert.match(invoicesSrc, /activeAccountIdRef/);
    assert.match(invoicesSrc, /loadReqSeqRef/);
    assert.match(invoicesSrc, /shouldApplyScopedResponse/);

    const agentsSrc = readWebPage("AgentsPage.tsx");
    assert.match(agentsSrc, /updateAccountById/);
    assert.doesNotMatch(agentsSrc, /\bupdateActiveAccount\b/);
    assert.match(agentsSrc, /removeAgentSessionForRule\([^)]+,\s*targetAccountId\s*\)/);
    assert.match(agentsSrc, /verifyRuleRemovedOnChain\([^)]+,\s*targetAccountId\s*\)/);
  });
});

// ============================================================================
// #5 — Single Validated Transfer Event for Invoice Display & Reconcile Args
// ============================================================================

describe("Item #5: Single validated invoice event selection & reconciliation consistency", () => {
  const OWNER = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
  const PAYER_A = Keypair.random().publicKey();
  const PAYER_B = Keypair.random().publicKey();
  const HASH_A = "a".repeat(64);
  const HASH_B = "b".repeat(64);
  const HASH_EURC = "c".repeat(64);

  const eventA = {
    eventId: "ev-a",
    txHash: HASH_A,
    explorerUrl: `https://stellar.expert/explorer/testnet/tx/${HASH_A}`,
    ledger: 1010,
    ledgerClosedAt: "2026-12-28T00:00:00Z",
    contractId: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
    assetSymbol: "USDC",
    from: PAYER_A,
    to: OWNER,
    toMuxedId: "42",
    amountRaw: "2000000",
    amountFormatted: "0.2000000",
    amount: 0.2,
  };

  const eventB = {
    eventId: "ev-b",
    txHash: HASH_B,
    explorerUrl: `https://stellar.expert/explorer/testnet/tx/${HASH_B}`,
    ledger: 1020,
    ledgerClosedAt: "2026-12-28T00:01:00Z",
    contractId: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
    assetSymbol: "USDC",
    from: PAYER_B,
    to: OWNER,
    toMuxedId: "42",
    amountRaw: "100000",
    amountFormatted: "0.0100000",
    amount: 0.01,
  };

  const eventEurc = {
    ...eventB,
    eventId: "ev-eurc",
    txHash: HASH_EURC,
    contractId: "CCUUDM434BMZMYWYDITHFXHDMIVTGGD6T2I5UKNX5BSLXLW7HVR4MCGZ",
    assetSymbol: "EURC",
    ledger: 1025,
  };

  it("prefers qualifyingMuxedEvent over latestMuxedEvent so displayed details & reconcile args match A", () => {
    const invoice = {
      id: "42",
      owner: OWNER,
      expectedAmountRaw: "2000000",
      expectedAmountFormatted: "0.2000000",
      detectedMuxedEvents: [eventA, eventB, eventEurc],
      qualifyingMuxedEvent: eventA,
      // Simulate mismatched latestMuxedEvent (e.g. smaller transfer from B or EURC)
      latestMuxedEvent: eventB,
      reconcileSuggestion: {
        contractId: "CDBFKNKNJ67WTGQJ6MDD4HFZGIO3HSVTEHYZCR7C334U2XIT2HZICUPH",
        function: "record_muxed_settlement",
        args: {
          owner: OWNER,
          invoiceId: "42",
          payer: PAYER_A,
          paidAmountRaw: "2000000",
          txHashRef: HASH_A,
        },
      },
    };

    const displayEvent = selectInvoiceDisplayEvent(invoice);
    const reconcileArgs = resolveInvoiceReconcileArgs(invoice);

    assert.equal(displayEvent.from, PAYER_A);
    assert.equal(displayEvent.amountRaw, "2000000");
    assert.equal(displayEvent.txHash, HASH_A);
    assert.equal(displayEvent.ledger, 1010);

    assert.deepEqual(reconcileArgs, {
      owner: OWNER,
      invoiceId: "42",
      payer: PAYER_A,
      paidAmountRaw: "2000000",
      txHashRef: HASH_A,
    });
  });

  it("matches detectedMuxedEvents by reconcileSuggestion.args.txHashRef when qualifyingMuxedEvent is omitted", () => {
    const invoice = {
      id: "42",
      owner: OWNER,
      detectedMuxedEvents: [eventA, eventB],
      latestMuxedEvent: eventB,
      reconcileSuggestion: {
        contractId: "CDBFKNKNJ67WTGQJ6MDD4HFZGIO3HSVTEHYZCR7C334U2XIT2HZICUPH",
        function: "record_muxed_settlement",
        args: {
          owner: OWNER,
          invoiceId: "42",
          payer: PAYER_A,
          paidAmountRaw: "2000000",
          txHashRef: HASH_A,
        },
      },
    };

    const displayEvent = selectInvoiceDisplayEvent(invoice);
    const reconcileArgs = resolveInvoiceReconcileArgs(invoice);

    assert.equal(displayEvent.txHash, HASH_A);
    assert.equal(displayEvent.from, PAYER_A);
    assert.equal(reconcileArgs.txHashRef, HASH_A);
    assert.equal(reconcileArgs.payer, PAYER_A);
  });

  it("falls back to latestMuxedEvent for underpaid invoices with no reconcileSuggestion", () => {
    const invoice = {
      id: "42",
      owner: OWNER,
      detectedMuxedEvents: [eventB],
      qualifyingMuxedEvent: null,
      latestMuxedEvent: eventB,
      reconcileSuggestion: null,
    };

    assert.equal(selectInvoiceDisplayEvent(invoice), eventB);
    assert.equal(resolveInvoiceReconcileArgs(invoice), null);
  });
});

// ============================================================================
// #6 — Match Newly Installed Agent Rule ID Only by Exact Ed25519 Signer Key
// ============================================================================

describe("Item #6: Exact Ed25519 signer pubkey matching without guessing old rule #3", () => {
  it("decodes Stellar G... Ed25519 public keys identically to StrKey.decodeEd25519PublicKey", () => {
    for (let i = 0; i < 5; i += 1) {
      const kp = Keypair.random();
      const expectedHex = Buffer.from(
        StrKey.decodeEd25519PublicKey(kp.publicKey())
      ).toString("hex");
      assert.equal(ed25519PublicKeyToHex(kp.publicKey()), expectedHex);
      assert.equal(ed25519PublicKeyToHex(expectedHex.toUpperCase()), expectedHex);
    }

    assert.equal(ed25519PublicKeyToHex("not-a-key"), null);
    assert.equal(ed25519PublicKeyToHex("CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4"), null);
    // Corrupt last checksum character of a valid G... key
    const validPk = Keypair.random().publicKey();
    const badLast = validPk.endsWith("A") ? "B" : "A";
    assert.equal(ed25519PublicKeyToHex(validPk.slice(0, -1) + badLast), null);
  });

  it("returns exact rule ID from returnValue when available", () => {
    assert.equal(extractRuleIdFromReturnValue(7), 7);
    assert.equal(extractRuleIdFromReturnValue(7n), 7);
    assert.equal(extractRuleIdFromReturnValue({ id: 7n }), 7);
    assert.equal(extractRuleIdFromReturnValue(null), null);
  });

  it("matches newly generated Ed25519 key to its exact rule and NEVER falls back to old rule #3", () => {
    const oldKp = Keypair.random();
    const newKp = Keypair.random();
    const oldHex = Buffer.from(StrKey.decodeEd25519PublicKey(oldKp.publicKey())).toString("hex");
    const newHex = Buffer.from(StrKey.decodeEd25519PublicKey(newKp.publicKey())).toString("hex");

    const staleRulesWithOnlyOldRule3 = [
      {
        id: 3,
        name: "x402-agent-session",
        signers: [
          {
            kind: "External",
            role: "ed25519",
            keyDataHex: oldHex,
          },
        ],
      },
    ];

    // RPC lag: returnValue is null and only old Rule #3 is indexed -> MUST return null (NOT 3!)
    assert.equal(
      resolveInstalledAgentRuleId({
        returnValue: null,
        agentSessionRules: staleRulesWithOnlyOldRule3,
        agentPublicKey: newKp.publicKey(),
      }),
      null
    );
    assert.equal(
      findAgentRuleIdBySignerKey(staleRulesWithOnlyOldRule3, newKp.publicKey()),
      null
    );

    // Once new Rule #7 is indexed with newHex -> matches 7 exactly
    const indexedRules = [
      ...staleRulesWithOnlyOldRule3,
      {
        id: 7,
        name: "x402-agent-session",
        signers: [
          {
            kind: "External",
            role: "ed25519",
            keyDataHex: newHex,
          },
        ],
      },
    ];
    assert.equal(
      resolveInstalledAgentRuleId({
        returnValue: null,
        agentSessionRules: indexedRules,
        agentPublicKey: newKp.publicKey(),
      }),
      7
    );

    // Ensure AgentsPage.tsx removed old max-rule / contextRulesCount - 1 fallback guesses
    const agentsSrc = readWebPage("AgentsPage.tsx");
    assert.doesNotMatch(agentsSrc, /agentRules\.reduce/);
    assert.doesNotMatch(agentsSrc, /contextRulesCount\s*\?\?\s*2/);
  });
});

// ============================================================================
// #7 — Grow Balance-Change Re-check Before Step 2 & Confirmed YieldActionResult.amount
// ============================================================================

describe("Item #7: Grow live pre-Step-2 balance check & YieldActionResult.amount extraction", () => {
  it("approves Step 2 only when live excess exactly matches intended supply", () => {
    const res = evaluatePreSupplyLiveBalance({
      freshSummary: {
        balances: {
          USDC: { raw: "150000000", available: true },
        },
      },
      nextBufferStroops: 130_000_000n, // keep 13 USDC
      intendedSupplyStroops: 20_000_000n, // supply 2 USDC
    });

    assert.equal(res.ok, true);
    assert.equal(res.reason, "matched");
    assert.equal(res.liveBalanceStroops, 150_000_000n);
    assert.equal(res.liveExcessStroops, 20_000_000n);
  });

  it("stops before Step 2 when incoming payment changed balance during Step 1 (3 USDC instead of 2 USDC)", () => {
    const res = evaluatePreSupplyLiveBalance({
      freshSummary: {
        balances: {
          USDC: { raw: "160000000", available: true }, // +1 USDC arrived mid-Step-1
        },
      },
      nextBufferStroops: 130_000_000n,
      intendedSupplyStroops: 20_000_000n,
    });

    assert.equal(res.ok, false);
    assert.equal(res.reason, "balance_changed");
    assert.equal(res.liveBalanceStroops, 160_000_000n);
    assert.equal(res.liveExcessStroops, 30_000_000n);
  });

  it("stops before Step 2 when balance dropped below buffer or balance read is unavailable", () => {
    const noExcess = evaluatePreSupplyLiveBalance({
      freshSummary: {
        balances: {
          USDC: { raw: "120000000", available: true },
        },
      },
      nextBufferStroops: 130_000_000n,
      intendedSupplyStroops: 20_000_000n,
    });
    assert.equal(noExcess.ok, false);
    assert.equal(noExcess.reason, "no_excess_remaining");
    assert.equal(noExcess.liveExcessStroops, 0n);

    const unavailableFlag = evaluatePreSupplyLiveBalance({
      freshSummary: {
        balances: {
          USDC: { raw: "0", available: false, readError: "RPC 503" },
        },
      },
      nextBufferStroops: 130_000_000n,
      intendedSupplyStroops: 20_000_000n,
    });
    assert.equal(unavailableFlag.ok, false);
    assert.equal(unavailableFlag.reason, "balance_unavailable");
    assert.match(unavailableFlag.readError, /RPC 503/);

    const readErrOnly = evaluatePreSupplyLiveBalance({
      freshSummary: {
        balances: {
          USDC: { raw: "0", readError: "timeout" },
        },
      },
      nextBufferStroops: 130_000_000n,
      intendedSupplyStroops: 20_000_000n,
    });
    assert.equal(readErrOnly.ok, false);
    assert.equal(readErrOnly.reason, "balance_unavailable");
  });

  it("extracts exact YieldActionResult.amount from bigint, string, or safe integer", () => {
    assert.equal(
      extractYieldActionAmountStroops({ amount: 30_000_000n, account_closed: false }),
      30_000_000n
    );
    assert.equal(
      extractYieldActionAmountStroops({ amount: "30000000" }),
      30_000_000n
    );
    assert.equal(
      extractYieldActionAmountStroops({ amount: 30000000 }),
      30_000_000n
    );
    assert.equal(extractYieldActionAmountStroops({ amount: -1n }), null);
    assert.equal(extractYieldActionAmountStroops({ amount: "bad" }), null);
    assert.equal(extractYieldActionAmountStroops(null), null);
  });
});

// ============================================================================
// #10 — Honest Invoice Partial-Read & Scan-Incomplete UI Classification
// ============================================================================

describe("Item #10: Invoice partial reads, scan errors, truncation vs retention", () => {
  const baseScan = {
    startLedger: 1000,
    latestLedger: 2000,
    oldestLedger: 500,
    scannedContracts: [],
    scanError: null,
    coversAllOpenInvoices: true,
    earliestOpenInvoiceCreatedLedger: 1100,
    pagesFetched: 1,
    truncated: false,
    incompleteReason: null,
  };

  it("classifies partial invoice detail reads distinctly", () => {
    const status = classifyInvoiceLoadCompleteness({
      totalInvoices: 3,
      totalOnChainInvoiceIds: 5,
      failedInvoiceIds: ["2", "4"],
      failedInvoiceReadsCount: 2,
      partialInvoiceRead: true,
      invoices: [{ id: "1" }, { id: "3" }, { id: "5" }],
      scanWindow: baseScan,
    });

    assert.equal(status.partialInvoiceRead, true);
    assert.equal(status.failedInvoiceReadsCount, 2);
    assert.equal(status.totalOnChainInvoiceIds, 5);
    assert.match(status.partialBannerTitle, /2 of 5 invoices couldn't be loaded/i);
    assert.equal(status.scanStatus, "complete");
  });

  it("classifies scan_error without falsely blaming RPC retention", () => {
    const status = classifyInvoiceLoadCompleteness({
      totalInvoices: 1,
      invoices: [{ id: "1" }],
      scanWindow: {
        ...baseScan,
        scanError: "Soroban RPC getEvents timed out",
        coversAllOpenInvoices: false,
        incompleteReason: "scan_error",
      },
    });

    assert.equal(status.scanStatus, "scan_error");
    assert.equal(status.scanBannerTitle, "Event scan interrupted");
    assert.match(status.scanBannerMessage, /timed out/i);
    assert.ok(!status.footerNote.includes("predate RPC retention"));
  });

  it("classifies truncated scan without falsely blaming RPC retention", () => {
    const status = classifyInvoiceLoadCompleteness({
      totalInvoices: 1,
      invoices: [{ id: "1" }],
      scanWindow: {
        ...baseScan,
        truncated: true,
        coversAllOpenInvoices: false,
        incompleteReason: "truncated",
      },
    });

    assert.equal(status.scanStatus, "truncated");
    assert.match(status.scanBannerTitle, /page limit before latest ledger/i);
    assert.ok(!status.footerNote.includes("predate RPC retention"));
  });

  it("classifies genuine older_than_retention accurately", () => {
    const status = classifyInvoiceLoadCompleteness({
      totalInvoices: 1,
      invoices: [{ id: "1" }],
      scanWindow: {
        ...baseScan,
        coversAllOpenInvoices: false,
        incompleteReason: "older_than_retention",
      },
    });

    assert.equal(status.scanStatus, "older_than_retention");
    assert.equal(status.scanBannerTitle, null);
    assert.equal(
      status.footerNote,
      "(older open invoices predate RPC retention)"
    );
  });
});

// ============================================================================
// #11 — Small Invoice Amounts Stay Fixed-Point Decimal (Never 1e-7)
// ============================================================================

describe("Item #11: Fixed-point decimal formatting for 1..9 stroop invoices", () => {
  it("preserves 0.0000001 through 0.0000009 as fixed-point strings without scientific notation", () => {
    for (let stroops = 1; stroops <= 9; stroops += 1) {
      const formatted = `0.000000${stroops}`;
      const result = formatFixedPointDecimal(formatted, String(stroops), 7);
      assert.equal(result, formatted);
      assert.doesNotMatch(result, /[eE]/);
      assert.match(result, /^\d+(?:\.\d+)?$/);
    }
  });

  it("trims trailing fractional zeros cleanly and recovers from rawStroops if formatted is scientific", () => {
    assert.equal(formatFixedPointDecimal("0.2000000", "2000000"), "0.2");
    assert.equal(formatFixedPointDecimal("15.0000000", "150000000"), "15");
    assert.equal(formatFixedPointDecimal("0.0000010", "10"), "0.000001");
    assert.equal(formatFixedPointDecimal("1,250.5000000", "12505000000"), "1250.5");
    // Even if a caller accidentally passes "1e-7", rawStroops yields clean fixed-point
    assert.equal(formatFixedPointDecimal("1e-7", "1"), "0.0000001");
  });

  it("verifies InvoicesPage.tsx never uses Number(invoice.expectedAmountFormatted).toString()", () => {
    const invoicesSrc = readWebPage("InvoicesPage.tsx");
    assert.doesNotMatch(
      invoicesSrc,
      /Number\(\s*invoice\.expectedAmountFormatted\s*\)\.toString\(\)/
    );
    assert.match(invoicesSrc, /formatFixedPointDecimal/);
  });
});

// ============================================================================
// #13 — Fresh Live Ledger for Install & Edit Limits Near Expiry (<10 Ledgers)
// ============================================================================

describe("Item #13: Fresh live ledger & Edit Limits near rule expiry", () => {
  it("fetches fresh live RPC ledger instead of stale cached summaryLedger for 20-ledger lifetimes", async () => {
    const staleSummaryLedger = 6_500_000;
    const liveRpcLedger = 6_500_035;

    const base = await resolveFreshBaseLedger({
      getLatestLedger: async () => ({ sequence: liveRpcLedger }),
      fetchHealthLedger: async () => ({ data: { latestLedger: 6_500_030 } }),
      fallbackLedgers: [staleSummaryLedger],
    });
    assert.equal(base, liveRpcLedger);
    assert.equal(base + 20, 6_500_055);
    assert.ok(base + 20 > liveRpcLedger);

    // Falls back to fresh health when RPC throws
    const viaHealth = await resolveFreshBaseLedger({
      getLatestLedger: async () => {
        throw new Error("RPC down");
      },
      fetchHealthLedger: async () => ({ data: { latestLedger: 6_500_030 } }),
      fallbackLedgers: [staleSummaryLedger],
    });
    assert.equal(viaHealth, 6_500_030);

    // Falls back to newest cached ledger only if both live lookups fail
    const viaFallback = await resolveFreshBaseLedger({
      getLatestLedger: async () => {
        throw new Error("RPC down");
      },
      fetchHealthLedger: async () => {
        throw new Error("Health down");
      },
      fallbackLedgers: [staleSummaryLedger, 6_500_010],
    });
    assert.equal(viaFallback, 6_500_010);
  });

  it("does not block Save limits when rule has <10 ledgers left and preserves existing policy.expiryLedger", () => {
    // Rule expires in 5 ledgers (1005 vs 1000) and policy had expiryLedger = 1004
    // Even if hidden state held "4", disabled state MUST NOT trigger editExpiryTooShort
    const state = computeEditExpiryState({
      editExpiryLedgers: "4",
      currentLedger: 1000,
      ruleValidUntil: 1005,
    });
    assert.equal(state.maxRuleRemainingLedgers, 5);
    assert.equal(state.editExpiryDisabled, true);
    assert.equal(state.editExpiryTooShort, false);
    assert.equal(state.editExpiryExceedsRuleCap, false);

    // Submitting a cap-only edit preserves existing policy.expiryLedger (1004), NOT wiping it to 0
    const nextExpiry = resolveEditPolicyExpiryLedger({
      editExpiryLedgers: "4",
      existingExpiryLedger: 1004,
      currentLedger: 1000,
      ruleValidUntil: 1005,
      ruleId: 2,
    });
    assert.equal(nextExpiry, 1004);

    // Also when enabled and blank -> preserves existing policy.expiryLedger (1080)
    const blankPreserved = resolveEditPolicyExpiryLedger({
      editExpiryLedgers: "",
      existingExpiryLedger: 1080,
      currentLedger: 1000,
      ruleValidUntil: 1200,
      ruleId: 2,
    });
    assert.equal(blankPreserved, 1080);

    // Explicit "0" while enabled -> intentionally clears policy-level expiry to 0
    const explicitZero = resolveEditPolicyExpiryLedger({
      editExpiryLedgers: "0",
      existingExpiryLedger: 1080,
      currentLedger: 1000,
      ruleValidUntil: 1200,
      ruleId: 2,
    });
    assert.equal(explicitZero, 0);

    // Valid shortening while enabled -> computes currentLedger + input
    const shortened = resolveEditPolicyExpiryLedger({
      editExpiryLedgers: "50",
      existingExpiryLedger: 1080,
      currentLedger: 1000,
      ruleValidUntil: 1200,
      ruleId: 2,
    });
    assert.equal(shortened, 1050);

    // Too short (<10) or exceeding rule cap (>200) while enabled -> flagged & rejected
    const tooShortState = computeEditExpiryState({
      editExpiryLedgers: "5",
      currentLedger: 1000,
      ruleValidUntil: 1200,
    });
    assert.equal(tooShortState.editExpiryDisabled, false);
    assert.equal(tooShortState.editExpiryTooShort, true);
    assert.throws(() =>
      resolveEditPolicyExpiryLedger({
        editExpiryLedgers: "5",
        existingExpiryLedger: 1080,
        currentLedger: 1000,
        ruleValidUntil: 1200,
        ruleId: 2,
      })
    );

    const overCapState = computeEditExpiryState({
      editExpiryLedgers: "250",
      currentLedger: 1000,
      ruleValidUntil: 1200,
    });
    assert.equal(overCapState.editExpiryExceedsRuleCap, true);
    assert.throws(() =>
      resolveEditPolicyExpiryLedger({
        editExpiryLedgers: "250",
        existingExpiryLedger: 1080,
        currentLedger: 1000,
        ruleValidUntil: 1200,
        ruleId: 2,
      })
    );
  });
});

// ============================================================================
// #14 — Merchant Allowlist Checked in x402 Paid API Eligibility (#4017)
// ============================================================================

describe("Item #14: Merchant allowlist (#4017) prediction in x402 Paid APIs", () => {
  const MERCHANT_M1 = Keypair.random().publicKey();
  const MERCHANT_M2 = Keypair.random().publicKey();

  const basePolicy = {
    installed: true,
    revoked: false,
    expired: false,
    maxPerTx: 0.015,
    maxPerTxRaw: "150000",
    remainingDailyBudget: 0.05,
    remainingDailyBudgetRaw: "500000",
    allowedMerchants: [MERCHANT_M1],
  };

  const fxEndpoint = {
    priceUsd: "$0.01",
    priceUsdc: "0.0100000",
    amountStroops: "100000",
    payTo: MERCHANT_M2,
  };

  it("predicts #4017 refusal when policy allows M1 and endpoint pays M2", () => {
    const res = evaluateX402EndpointEligibility({
      policy: basePolicy,
      endpoint: fxEndpoint,
      serverPayTo: MERCHANT_M2,
    });

    assert.equal(res.willBeRefusedByMerchant, true);
    assert.equal(res.willBeRefused, true);
    assert.equal(res.statusLabel, "Will be refused: merchant not allowed (#4017)");
    assert.equal(res.buttonLabel, "Test refusal ($0.01)");
  });

  it("also checks serverPayTo when endpoint.payTo is null", () => {
    const res = evaluateX402EndpointEligibility({
      policy: basePolicy,
      endpoint: { ...fxEndpoint, payTo: null },
      serverPayTo: MERCHANT_M2,
    });

    assert.equal(res.willBeRefusedByMerchant, true);
    assert.equal(res.willBeRefused, true);
    assert.equal(res.statusLabel, "Will be refused: merchant not allowed (#4017)");
    assert.equal(res.buttonLabel, "Test refusal ($0.01)");
  });

  it("approves when endpoint merchant is in allowedMerchants and amount is within caps", () => {
    const res = evaluateX402EndpointEligibility({
      policy: basePolicy,
      endpoint: { ...fxEndpoint, payTo: MERCHANT_M1 },
      serverPayTo: MERCHANT_M1,
    });

    assert.equal(res.willBeRefusedByMerchant, false);
    assert.equal(res.willBeRefused, false);
    assert.equal(res.statusLabel, "Within your limits");
    assert.equal(res.buttonLabel, "Pay $0.01");
  });
});

// ============================================================================
// #15 — PayPage Distinguishes Cached Estimates from Fresh Live 3-Oracle Quotes
// ============================================================================

describe("Item #15: PayPage quote freshness & fail-closed swap submission", () => {
  const baseInputs = {
    canSign: true,
    testingRefusal: false,
    executingSwap: false,
    recipientValid: true,
    amountValid: true,
    amountExceedsBalance: false,
    slippageBps: 250,
  };

  it("disables submit and never claims Passes live when initial oracle load fails", () => {
    const state = evaluatePayQuoteState({
      ...baseInputs,
      oracles: null,
      activeQuote: null,
      oraclesError: "503 Service Unavailable",
      loadingOracles: false,
      quotingLive: false,
      quotedParams: null,
      amountUsdc: "0.10",
    });

    assert.equal(state.hasLiveQuoteForCurrentInputs, false);
    assert.equal(state.canSubmitSwap, false);
    assert.equal(state.canClaimPassesLive, false);
    assert.equal(state.quoteStatusKind, "unavailable");
    assert.doesNotMatch(state.statusMessage, /Passes live/i);
  });

  it("disables submit and never claims Passes live when amount changes and refresh fails (cached reserves)", () => {
    const state = evaluatePayQuoteState({
      ...baseInputs,
      // Stale oracles remain in state so activeQuote computed a cached instant_reserves estimate with passesGuard=true
      oracles: { allHealthy: true },
      activeQuote: { passesGuard: true },
      oraclesError: "Network timeout",
      loadingOracles: false,
      quotingLive: false,
      quotedParams: null, // cleared on refresh error
      amountUsdc: "0.50",
    });

    assert.equal(state.hasLiveQuoteForCurrentInputs, false);
    assert.equal(state.canSubmitSwap, false);
    assert.equal(state.canClaimPassesLive, false);
    assert.equal(state.quoteStatusKind, "unavailable");
    assert.match(state.statusMessage, /Live 3-oracle quote unavailable/i);
    assert.doesNotMatch(state.statusMessage, /Passes live/i);
  });

  it("disables submit while user changed inputs and live quote refresh is pending", () => {
    const state = evaluatePayQuoteState({
      ...baseInputs,
      oracles: { allHealthy: true },
      activeQuote: { passesGuard: true },
      oraclesError: null,
      loadingOracles: false,
      quotingLive: false,
      // quotedParams is still for 0.10 while user typed 0.50
      quotedParams: { amountUsdc: "0.10", slippageBps: 250 },
      amountUsdc: "0.50",
    });

    assert.equal(state.hasLiveQuoteForCurrentInputs, false);
    assert.equal(state.canSubmitSwap, false);
    assert.equal(state.canClaimPassesLive, false);
    assert.equal(state.quoteStatusKind, "refreshing");
    assert.match(state.statusMessage, /Refreshing live 3-oracle quote/i);
  });

  it("enables submit and allows Passes live ONLY when fresh live quote matches current inputs and passes guard", () => {
    const passing = evaluatePayQuoteState({
      ...baseInputs,
      oracles: { allHealthy: true },
      activeQuote: { passesGuard: true },
      oraclesError: null,
      loadingOracles: false,
      quotingLive: false,
      quotedParams: { amountUsdc: "0.50", slippageBps: 250 },
      amountUsdc: "0.50",
    });

    assert.equal(passing.hasLiveQuoteForCurrentInputs, true);
    assert.equal(passing.canSubmitSwap, true);
    assert.equal(passing.canClaimPassesLive, true);
    assert.equal(passing.quoteStatusKind, "passes_live");

    const refused = evaluatePayQuoteState({
      ...baseInputs,
      oracles: { allHealthy: true },
      activeQuote: { passesGuard: false },
      oraclesError: null,
      loadingOracles: false,
      quotingLive: false,
      quotedParams: { amountUsdc: "0.50", slippageBps: 250 },
      amountUsdc: "0.50",
    });

    assert.equal(refused.hasLiveQuoteForCurrentInputs, true);
    assert.equal(refused.guardRefusingQuote, true);
    assert.equal(refused.canSubmitSwap, false);
    assert.equal(refused.canClaimPassesLive, false);
    assert.equal(refused.quoteStatusKind, "refused_live");
  });
});

// ============================================================================
// #16 — Grow Saves Prior Buffer Immediately After Step 1 & Offers Restore at 0 Collateral
// ============================================================================

describe("Item #16: Grow prior reserve persistence immediately after Step 1 & recovery at 0 collateral", () => {
  it("computes prior buffer to persist right after Step 1 and preserves earliest target on re-adjust", () => {
    // Step 1 changes reserve from 5 USDC -> 13 USDC
    assert.equal(
      shouldPersistPriorBufferAfterStep1({
        requiresBufferStep: true,
        existingPriorBufferStroops: null,
        previousBufferStroops: 50_000_000n,
        nextBufferStroops: 130_000_000n,
      }),
      50_000_000n
    );

    // Re-adjusting reserve from 13 USDC -> 14 USDC still preserves original 5 USDC
    assert.equal(
      shouldPersistPriorBufferAfterStep1({
        requiresBufferStep: true,
        existingPriorBufferStroops: 50_000_000n,
        previousBufferStroops: 130_000_000n,
        nextBufferStroops: 140_000_000n,
      }),
      50_000_000n
    );

    // 1-step supply does not alter buffer
    assert.equal(
      shouldPersistPriorBufferAfterStep1({
        requiresBufferStep: false,
        existingPriorBufferStroops: null,
        previousBufferStroops: 50_000_000n,
        nextBufferStroops: 50_000_000n,
      }),
      null
    );
  });

  it("enables Restore reserve target action whenever priorBuffer !== currentBuffer even at 0 collateral", () => {
    assert.equal(
      canShowPriorBufferRestore({
        priorBufferStroops: 50_000_000n,
        currentBufferStroops: 130_000_000n,
      }),
      true
    );
    assert.equal(
      canShowPriorBufferRestore({
        priorBufferStroops: 50_000_000n,
        currentBufferStroops: 50_000_000n,
      }),
      false
    );
    assert.equal(
      canShowPriorBufferRestore({
        priorBufferStroops: null,
        currentBufferStroops: 130_000_000n,
      }),
      false
    );
  });

  it("verifies GrowPage.tsx persists prior buffer BEFORE Step 2 (supply_excess) runs", () => {
    const growSrc = readWebPage("GrowPage.tsx");
    const handleSupplyStart = growSrc.indexOf("const handleSupply = async");
    assert.ok(handleSupplyStart > 0);
    const handleSupplyBody = growSrc.slice(handleSupplyStart, handleSupplyStart + 7000);
    const persistIdx = handleSupplyBody.indexOf("shouldPersistPriorBufferAfterStep1");
    const checkBalanceIdx = handleSupplyBody.indexOf("evaluatePreSupplyLiveBalance");
    const step2Idx = handleSupplyBody.indexOf("executeSupplyExcessStep");

    assert.ok(persistIdx > 0, "Expected shouldPersistPriorBufferAfterStep1 in handleSupply");
    assert.ok(checkBalanceIdx > persistIdx, "Expected live balance check after persisting prior buffer");
    assert.ok(step2Idx > checkBalanceIdx, "Expected Step 2 supply_excess after live balance check");
  });
});
