import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";

import {
  assertLiveUsdcBalanceReadable,
  canRunTourStep,
  createTourContextForAccount,
  ed25519PublicKeyToHex,
  executeTourStep1,
  executeTourStep5,
  extractInvoiceReconciliationTarget,
  findAgentRuleIdByPublicKey,
  getTourAccountIdentityKey,
  isSacBalanceAvailable,
  reconcileTourContextOnAccountChange,
  resolveActiveTourAccountId,
  resolveStep2InvoiceCreation,
} from "../web/src/lib/tourGuards.mjs";

const CONTRACT_A = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
const CONTRACT_B = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const CONTRACT_INSPECT = "CBXIY7BLICWFHZHPDZR7O6UHYM5RS67TTDA2U74TUJLDTPTQPSWIS32P";
const CONTRACT_PASSKEY = "CDORIYOAIPZIN5NCKCXQQ7SI7PGKKBYHFLF4KHT2O4YIMBPA62PMSPY6";
const USDC_SAC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const EURC_SAC = "CCUUDM434BMZMYWYDITHFXHDMIVTGGD6T2I5UKNX5BSLXLW7HVR4MCGZ";

const noSleep = async () => {};

function makeEd25519Account(contractId, suffix) {
  return {
    contractId,
    mode: "ed25519",
    label: `Session ${suffix}`,
    ownerSecret: `mock-owner-secret-${suffix}`,
    ownerPublicKey: `G_MOCK_OWNER_${suffix}`,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

// ============================================================================
// Issue #2: Clear the tour's previous account on disconnect or switch
// ============================================================================

describe("Tour #2: Clear previous account context & step access on disconnect or switch", () => {
  it("clears runCtx, resets progress, and disables Steps 2–7 on disconnect, view-only, or passkey switch", () => {
    const accountA = makeEd25519Account(CONTRACT_A, "A");
    const prevKey = getTourAccountIdentityKey(accountA);

    const populatedCtx = {
      smartAccountId: CONTRACT_A,
      ownerSecret: accountA.ownerSecret,
      ownerPublicKey: accountA.ownerPublicKey,
      agentRuleId: 1,
      agentSecret: "mock-agent-secret-A",
      agentPublicKey: "G_MOCK_AGENT_A",
      supplierPublicKey: "G_MOCK_SUPPLIER_A",
      x402PayTo: "G_MOCK_MERCHANT",
      mldsaRuleId: 2,
      mldsaKeypair: {
        publicKeyHex: "aa".repeat(1952),
        secretKeyHex: "bb".repeat(4032),
        keyHashHex: "cc".repeat(32),
        publicKeyBytes: 1952,
        secretKeyBytes: 4032,
        signatureBytes: 3309,
      },
      step2: {
        accountId: CONTRACT_A,
        runNonce: "nonce-a",
        tourMemoNote: "Protocol 30 CAP-84 Live Tour [nonce-a]",
        idempotencyKey: `tour-step2-${CONTRACT_A}-1`,
        invoiceId: "1",
      },
      step5: {
        accountId: CONTRACT_A,
        payTo: "G_MOCK_MERCHANT",
        agentRuleId: 1,
        agentSecret: "mock-agent-secret-A",
        fxPayTxHash: "11".repeat(32),
      },
    };

    // Sanity check: before switching, Steps 1–7 are runnable on signing Account A
    for (const stepId of [1, 2, 3, 4, 5, 6, 7]) {
      assert.equal(
        canRunTourStep({
          stepId,
          isBusy: false,
          runCtx: populatedCtx,
          activeAccount: accountA,
        }),
        true,
        `Expected Step ${stepId} to be runnable on active Ed25519 account A`
      );
    }

    const targets = [
      { name: "disconnect (null)", nextAccount: null },
      {
        name: "view-only (inspect)",
        nextAccount: {
          contractId: CONTRACT_INSPECT,
          mode: "inspect",
          label: "Read-Only Baseline",
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      },
      {
        name: "passkey (even with local agentSession)",
        nextAccount: {
          contractId: CONTRACT_PASSKEY,
          mode: "passkey",
          label: "Passkey Wallet",
          passkeyCredentialId: "cred-123",
          agentSession: {
            secret: "mock-passkey-agent-secret",
            publicKey: "G_MOCK_PASSKEY_AGENT",
            ruleId: 4,
            merchantAddress: "G_MOCK_MERCHANT",
            maxPerTxUsdc: "0.015",
            dailyLimitUsdc: "0.050",
          },
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      },
    ];

    for (const { name, nextAccount } of targets) {
      // Even BEFORE the effect reconciles runCtxRef, Steps 2–7 MUST NOT be runnable!
      assert.equal(
        resolveActiveTourAccountId(populatedCtx, nextAccount, false),
        undefined,
        `resolveActiveTourAccountId must immediately return undefined on ${name}`
      );
      assert.equal(
        canRunTourStep({
          stepId: 1,
          isBusy: false,
          runCtx: populatedCtx,
          activeAccount: nextAccount,
        }),
        true,
        `Step 1 must remain runnable on ${name}`
      );
      for (const stepId of [2, 3, 4, 5, 6, 7]) {
        assert.equal(
          canRunTourStep({
            stepId,
            isBusy: false,
            runCtx: populatedCtx,
            activeAccount: nextAccount,
          }),
          false,
          `Step ${stepId} must NOT be runnable immediately on ${name}`
        );
      }

      // After reconcileTourContextOnAccountChange runs, runCtx is completely wiped
      const synced = reconcileTourContextOnAccountChange(
        populatedCtx,
        nextAccount,
        prevKey
      );
      assert.deepEqual(
        synced.nextCtx,
        {},
        `runCtx must be completely cleared on ${name}`
      );
      assert.equal(
        synced.shouldResetProgress,
        true,
        `progress must reset on ${name}`
      );
      assert.equal(
        canRunTourStep({
          stepId: 3,
          isBusy: false,
          runCtx: synced.nextCtx,
          activeAccount: nextAccount,
        }),
        false,
        `Step 3 must remain disabled after reconcile on ${name}`
      );
      assert.equal(
        canRunTourStep({
          stepId: 1,
          isBusy: false,
          runCtx: synced.nextCtx,
          activeAccount: nextAccount,
        }),
        true,
        `Only Step 1 should be enabled after reconcile on ${name}`
      );
    }
  });

  it("resets checkpoints when switching between two Ed25519 accounts, but preserves checkpoints on same-account metadata updates", () => {
    const accountA = makeEd25519Account(CONTRACT_A, "A");
    const accountB = makeEd25519Account(CONTRACT_B, "B");
    const ctxA = {
      ...createTourContextForAccount(accountA),
      step2: {
        accountId: CONTRACT_A,
        runNonce: "r1",
        idempotencyKey: "k1",
        invoiceId: "12",
      },
      step5: {
        accountId: CONTRACT_A,
        payTo: "G_MERCHANT",
        agentRuleId: 1,
        agentSecret: "mock-agent-secret-A",
        fxPayTxHash: "aa".repeat(32),
      },
    };

    // Switching to different Ed25519 Account B clears A's checkpoints & resets progress
    const switched = reconcileTourContextOnAccountChange(
      ctxA,
      accountB,
      getTourAccountIdentityKey(accountA)
    );
    assert.equal(switched.shouldResetProgress, true);
    assert.equal(switched.nextCtx.smartAccountId, CONTRACT_B);
    assert.equal(switched.nextCtx.ownerSecret, accountB.ownerSecret);
    assert.equal(switched.nextCtx.step2, undefined);
    assert.equal(switched.nextCtx.step5, undefined);
    assert.equal(switched.nextCtx.agentSecret, undefined);

    // Updating metadata on the SAME Ed25519 Account A keeps checkpoints & progress intact
    const updatedA = {
      ...accountA,
      agentSession: {
        secret: "mock-agent-secret-A",
        publicKey: "G_MOCK_AGENT_A",
        ruleId: 1,
        merchantAddress: "G_MERCHANT",
        maxPerTxUsdc: "0.015",
        dailyLimitUsdc: "0.050",
      },
    };
    const sameAccountSync = reconcileTourContextOnAccountChange(
      ctxA,
      updatedA,
      getTourAccountIdentityKey(accountA)
    );
    assert.equal(sameAccountSync.shouldResetProgress, false);
    assert.equal(sameAccountSync.nextCtx.step2?.invoiceId, "12");
    assert.equal(sameAccountSync.nextCtx.step5?.fxPayTxHash, "aa".repeat(32));
  });
});

// ============================================================================
// Issue #4: Resume Tour Step 5 without installing twice or paying twice
// ============================================================================

describe("Tour #4: Step 5 checkpointing prevents duplicate rule install and double $0.01 payment", () => {
  it("resumes at Sub-stage C after 3 #4019 timeouts with exactly 1 install, 1 $0.01 payment, and x402Usdc === 0.01", async () => {
    const runCtx = {
      smartAccountId: CONTRACT_A,
      ownerSecret: "mock-owner-secret-A",
    };
    const agentKp = Keypair.random();
    const payTo = Keypair.random().publicKey();
    const installHash = "11".repeat(32);
    const fxHash = "22".repeat(32);

    let installCalls = 0;
    let fxPayCalls = 0;
    let overCapAttempts = 0;
    const persistedUpdates = [];
    const accounting = { x402Usdc: 0 };
    let accountingWrites = 0;

    const invokeStep5 = () =>
      executeTourStep5({
        runCtx,
        smartAccountId: CONTRACT_A,
        payTo,
        generateAgentKeys: () => ({
          secret: "mock-agent-secret-run1",
          publicKey: agentKp.publicKey(),
        }),
        getValidUntilLedger: async () => 1_501_000,
        installAgentRule: async () => {
          installCalls += 1;
          return {
            existingRuleId: null,
            addRuleRes: {
              ok: true,
              hash: installHash,
              explorerUrl: `https://example.test/tx/${installHash}`,
              ledger: 1_500_010,
              returnValue: 1,
              sponsorMode: "oz-channels",
            },
          };
        },
        fetchAccountSummary: async () => {
          throw new Error("Summary poll not needed when returnValue is present");
        },
        persistAgentSession: (contractId, agentSession) => {
          persistedUpdates.push({ contractId, agentSession });
        },
        payFxBrief: async ({ agentRuleId, agentSecret }) => {
          fxPayCalls += 1;
          assert.equal(agentRuleId, 1);
          assert.equal(agentSecret, "mock-agent-secret-run1");
          return {
            ok: true,
            stage: "settled",
            txHash: fxHash,
            explorerUrl: `https://example.test/tx/${fxHash}`,
            facilitatorMode: "oz-channels",
            amountUsdc: "0.01",
          };
        },
        recordAccountingX402: (amount) => {
          accountingWrites += 1;
          accounting.x402Usdc += amount;
        },
        checkOverCapRefusal: async () => {
          // Simulate 3 retries inside Sub-stage C timing out on the first Step 5 click
          for (let attempt = 1; attempt <= 3; attempt += 1) {
            overCapAttempts += 1;
            if (overCapAttempts <= 3) {
              if (attempt === 3) {
                throw new Error(
                  "Temporary network or Testnet RPC interruption while verifying over-cap #4019 refusal."
                );
              }
              continue;
            }
            return {
              ok: false,
              stage: "refused",
              errorCode: 4019,
              errorName: "PerTxCapExceeded",
            };
          }
          throw new Error("unreachable");
        },
        sleep: noSleep,
      });

    // Run 1: Sub-stage A (install) & Sub-stage B ($0.01 pay) succeed, Sub-stage C times out 3x
    await assert.rejects(invokeStep5, /verifying over-cap #4019 refusal/i);
    assert.equal(installCalls, 1);
    assert.equal(fxPayCalls, 1);
    assert.equal(overCapAttempts, 3);
    assert.equal(accounting.x402Usdc, 0.01);
    assert.equal(accountingWrites, 1);
    assert.equal(persistedUpdates.length, 1);
    assert.equal(persistedUpdates[0].contractId, CONTRACT_A);
    assert.equal(runCtx.step5?.agentRuleId, 1);
    assert.equal(runCtx.step5?.fxPayTxHash, fxHash);

    // Run 2 (Retry): resumes directly at Sub-stage C with ZERO duplicate install and ZERO second payment
    const result = await invokeStep5();
    assert.equal(installCalls, 1, "Must NOT install a second agent rule on Retry");
    assert.equal(fxPayCalls, 1, "Must NOT pay $0.01 a second time on Retry");
    assert.equal(overCapAttempts, 4, "Retry runs Sub-stage C once more and passes");
    assert.equal(accounting.x402Usdc, 0.01, "x402Usdc accounting must remain exactly 0.01");
    assert.equal(accountingWrites, 1);
    assert.equal(result.agentRuleId, 1);
    assert.equal(result.fxAmountUsdc, 0.01);
    assert.equal(result.txs.length, 2);
    assert.equal(result.txs[0].hash, installHash);
    assert.equal(result.txs[1].hash, fxHash);
  });
});

// ============================================================================
// Issue #5: Tour Step 2 reconciles the transfer that satisfied the invoice
// ============================================================================

describe("Tour #5: Step 2 reconciles strictly the validated transfer that satisfied the invoice", () => {
  const payerA = Keypair.random().publicKey();
  const payerB = Keypair.random().publicKey();
  const hashA = "aa".repeat(32);
  const hashB = "bb".repeat(32);

  const transferA = {
    eventId: "ev-a",
    txHash: hashA,
    explorerUrl: `https://example.test/tx/${hashA}`,
    ledger: 1000,
    ledgerClosedAt: "2026-01-01T00:00:00Z",
    contractId: USDC_SAC,
    assetSymbol: "USDC",
    from: payerA,
    to: CONTRACT_A,
    toMuxedId: "42",
    amountRaw: "2000000",
    amountFormatted: "0.2000000",
    amount: 0.2,
  };

  it("reconciles transfer A (0.20 USDC) even when a later 0.01 USDC transfer B is latestMuxedEvent", () => {
    const transferB = {
      ...transferA,
      eventId: "ev-b",
      txHash: hashB,
      explorerUrl: `https://example.test/tx/${hashB}`,
      ledger: 1005,
      from: payerB,
      amountRaw: "100000",
      amountFormatted: "0.0100000",
      amount: 0.01,
    };

    const invoice = {
      id: "42",
      owner: CONTRACT_A,
      asset: USDC_SAC,
      status: "Open",
      readyForReconciliation: true,
      reconciledOnChain: false,
      detectedMuxedEvents: [transferA, transferB],
      qualifyingMuxedEvent: transferA,
      latestMuxedEvent: transferB,
      reconcileSuggestion: {
        contractId: "C_INVOICE_ROUTER",
        function: "record_muxed_settlement",
        args: {
          owner: CONTRACT_A,
          invoiceId: "42",
          payer: payerA,
          paidAmountRaw: "2000000",
          txHashRef: hashA,
        },
      },
    };

    const target = extractInvoiceReconciliationTarget(invoice);
    assert.ok(target);
    assert.equal(target.source, "reconcileSuggestion");
    assert.equal(target.txHashHex, hashA);
    assert.equal(target.payer, payerA);
    assert.equal(target.paidAmountStroops, 2_000_000n);
    assert.equal(target.explorerUrl, transferA.explorerUrl);
  });

  it("reconciles transfer A via qualifyingMuxedEvent even when a later EURC transfer B is latestMuxedEvent and reconcileSuggestion is absent", () => {
    const transferEurcB = {
      ...transferA,
      eventId: "ev-eurc-b",
      txHash: hashB,
      explorerUrl: `https://example.test/tx/${hashB}`,
      ledger: 1006,
      contractId: EURC_SAC,
      assetSymbol: "EURC",
      from: payerB,
      amountRaw: "5000000",
      amountFormatted: "0.5000000",
      amount: 0.5,
    };

    const invoice = {
      id: "42",
      owner: CONTRACT_A,
      asset: USDC_SAC,
      status: "Open",
      readyForReconciliation: true,
      reconciledOnChain: false,
      detectedMuxedEvents: [transferA, transferEurcB],
      qualifyingMuxedEvent: transferA,
      latestMuxedEvent: transferEurcB,
      reconcileSuggestion: null,
    };

    const target = extractInvoiceReconciliationTarget(invoice);
    assert.ok(target);
    assert.equal(target.source, "qualifyingMuxedEvent");
    assert.equal(target.txHashHex, hashA);
    assert.equal(target.payer, payerA);
    assert.equal(target.paidAmountStroops, 2_000_000n);
  });

  it("uses exact validated overpayment amount from reconcileSuggestion instead of hardcoded 2_000_000n", () => {
    const invoice = {
      id: "42",
      owner: CONTRACT_A,
      status: "Open",
      readyForReconciliation: true,
      reconciledOnChain: false,
      latestMuxedEvent: { txHash: hashB, from: payerB, amountRaw: "100000" },
      reconcileSuggestion: {
        contractId: "C_INVOICE_ROUTER",
        function: "record_muxed_settlement",
        args: {
          owner: CONTRACT_A,
          invoiceId: "42",
          payer: payerA,
          paidAmountRaw: "2500000",
          txHashRef: hashA,
        },
      },
    };

    const target = extractInvoiceReconciliationTarget(invoice);
    assert.ok(target);
    assert.equal(target.paidAmountStroops, 2_500_000n);
    assert.equal(target.payer, payerA);
    assert.equal(target.txHashHex, hashA);
  });

  it("never falls back to unrelated latestMuxedEvent B; falls back to checkpoint ONLY when selfPaid is true", () => {
    const invoiceWithOnlyLatestB = {
      id: "42",
      owner: CONTRACT_A,
      status: "Open",
      readyForReconciliation: false,
      reconciledOnChain: false,
      qualifyingMuxedEvent: null,
      reconcileSuggestion: null,
      latestMuxedEvent: {
        txHash: hashB,
        from: payerB,
        amountRaw: "100000",
      },
    };

    // Without selfPaid checkpoint: returns null (refuses to reconcile B)
    assert.equal(
      extractInvoiceReconciliationTarget(invoiceWithOnlyLatestB, {
        accountId: CONTRACT_A,
        runNonce: "r1",
        idempotencyKey: "k1",
        selfPaid: false,
      }),
      null
    );

    // With selfPaid checkpoint from our own faucet payment: uses our own tx/client/amount, NEVER B
    const fallbackTarget = extractInvoiceReconciliationTarget(
      invoiceWithOnlyLatestB,
      {
        accountId: CONTRACT_A,
        runNonce: "r1",
        idempotencyKey: "k1",
        payTxHash: hashA,
        payClient: payerA,
        payAmountStroops: 2_000_000n,
        selfPaid: true,
      }
    );
    assert.ok(fallbackTarget);
    assert.equal(fallbackTarget.source, "checkpoint");
    assert.equal(fallbackTarget.txHashHex, hashA);
    assert.equal(fallbackTarget.payer, payerA);
    assert.equal(fallbackTarget.paidAmountStroops, 2_000_000n);
  });
});

// ============================================================================
// Issue #6: Never guess an unrelated invoice ID (#999) or agent rule ID (#3/#1)
// ============================================================================

describe("Tour #6: Strict memo matching for Step 2 invoices and strict keyDataHex matching for Step 5 rules", () => {
  it("does NOT pick unrelated invoice #999 when create_invoice returnValue is null; retries strictly by memo without duplicate creation", async () => {
    const cp = {
      accountId: CONTRACT_A,
      runNonce: "run-xyz",
      idempotencyKey: `tour-step2-${CONTRACT_A}-run-xyz`,
    };
    const expectedMemo = "Protocol 30 CAP-84 Live Tour [run-xyz]";
    const createHash = "33".repeat(32);

    const unrelatedInvoice999 = {
      id: "999",
      label: "Other Invoice",
      memoNote: "Unrelated invoice #999",
      status: "Open",
      readyForReconciliation: false,
    };

    let createCalls = 0;
    let pollCalls = 0;
    let listNowIncludesMatch = false;

    const fetchInvoices = async () => {
      pollCalls += 1;
      const invoices = [unrelatedInvoice999];
      if (listNowIncludesMatch) {
        invoices.push({
          id: "1000",
          label: "Meridian Tour Invoice",
          memoNote: expectedMemo,
          status: "Open",
          readyForReconciliation: false,
        });
        invoices.push({
          id: "1001",
          label: "Later Unrelated Invoice",
          memoNote: "Some later invoice #1001",
          status: "Open",
          readyForReconciliation: false,
        });
      }
      return { ok: true, data: { invoices } };
    };

    const createInvoice = async (memoNote) => {
      createCalls += 1;
      assert.equal(memoNote, expectedMemo);
      return {
        existingId: null,
        createRes: {
          ok: true,
          hash: createHash,
          explorerUrl: `https://example.test/tx/${createHash}`,
          ledger: 2_000_000,
          returnValue: null, // RPC lagged and returned null!
          sponsorMode: "oz-channels",
        },
      };
    };

    // Attempt 1: stale list only contains unrelated #999 -> must throw and keep checkpoint!
    await assert.rejects(
      () =>
        resolveStep2InvoiceCreation({
          cp,
          smartAccountId: CONTRACT_A,
          initialInvoices: [unrelatedInvoice999],
          createInvoice,
          fetchInvoices,
          maxPollAttempts: 5,
          pollDelayMs: 0,
          sleep: noSleep,
        }),
      /could not be resolved/i
    );
    assert.equal(createCalls, 1);
    assert.equal(pollCalls, 5);
    assert.equal(cp.invoiceId, undefined, "Must NEVER set invoiceId to #999");
    assert.equal(cp.tourMemoNote, expectedMemo, "tourMemoNote must stay checkpointed");
    assert.equal(cp.createTxHash, createHash, "createTxHash must stay checkpointed");

    // Attempt 2 (Retry): matching invoice #1000 appears alongside #999 and #1001
    listNowIncludesMatch = true;
    const resolved = await resolveStep2InvoiceCreation({
      cp,
      smartAccountId: CONTRACT_A,
      initialInvoices: [unrelatedInvoice999], // still stale in initial check, appears during poll
      createInvoice,
      fetchInvoices,
      maxPollAttempts: 5,
      pollDelayMs: 0,
      sleep: noSleep,
    });

    assert.equal(
      createCalls,
      1,
      "Retry must NOT submit a second duplicate create_invoice tx"
    );
    assert.equal(resolved.invoiceId, "1000", "Must resolve strictly to matching memo #1000");
    assert.equal(resolved.resolvedFromPendingCreate, true);
    assert.equal(cp.invoiceId, "1000");
  });

  it("matches Step 5 agent rule strictly by agentKeys.publicKey keyDataHex (never guesses max or 1)", async () => {
    const newAgentKp = Keypair.random();
    const unrelatedAgentKp = Keypair.random();

    const expectedNewHex = Buffer.from(newAgentKp.rawPublicKey()).toString("hex");
    const unrelatedHex = Buffer.from(unrelatedAgentKp.rawPublicKey()).toString("hex");

    // Verify pure Base32 StrKey decoder matches stellar-sdk's rawPublicKey() byte-for-byte
    assert.equal(ed25519PublicKeyToHex(newAgentKp.publicKey()), expectedNewHex);
    assert.equal(ed25519PublicKeyToHex(unrelatedAgentKp.publicKey()), unrelatedHex);

    const staleRulesWithUnrelatedRule3 = [
      {
        id: 0,
        category: "owner_default",
        signers: [{ role: "ed25519", keyDataHex: "00".repeat(32) }],
        policies: [],
      },
      {
        id: 3,
        category: "agent_session",
        signers: [{ role: "ed25519", keyDataHex: unrelatedHex }],
        policies: [{ kind: "meridian_agent_policy" }],
      },
    ];

    assert.equal(
      findAgentRuleIdByPublicKey(
        staleRulesWithUnrelatedRule3,
        newAgentKp.publicKey()
      ),
      null,
      "Must NOT fall back to unrelated agent rule #3 or #1"
    );

    const runCtx = {
      smartAccountId: CONTRACT_A,
      ownerSecret: "mock-owner-secret-A",
    };
    const payTo = Keypair.random().publicKey();
    const installHash = "44".repeat(32);
    const fxHash = "55".repeat(32);
    let installCalls = 0;
    let newRuleVisible = false;

    const invokeStep5 = () =>
      executeTourStep5({
        runCtx,
        smartAccountId: CONTRACT_A,
        payTo,
        generateAgentKeys: () => ({
          secret: "mock-agent-secret-strict",
          publicKey: newAgentKp.publicKey(),
        }),
        getValidUntilLedger: async () => 1_501_000,
        installAgentRule: async () => {
          installCalls += 1;
          return {
            existingRuleId: null,
            addRuleRes: {
              ok: true,
              hash: installHash,
              explorerUrl: `https://example.test/tx/${installHash}`,
              returnValue: null, // RPC returned null returnValue
              sponsorMode: "oz-channels",
            },
          };
        },
        fetchAccountSummary: async () => ({
          ok: true,
          data: {
            smartAccount: {
              rules: newRuleVisible
                ? [
                    ...staleRulesWithUnrelatedRule3,
                    {
                      id: 7,
                      category: "agent_session",
                      signers: [{ role: "ed25519", keyDataHex: expectedNewHex }],
                      policies: [{ kind: "meridian_agent_policy" }],
                    },
                  ]
                : staleRulesWithUnrelatedRule3,
            },
          },
        }),
        persistAgentSession: () => {},
        payFxBrief: async ({ agentRuleId }) => {
          assert.equal(agentRuleId, 7);
          return { ok: true, txHash: fxHash, amountUsdc: "0.01", facilitatorMode: "oz-channels" };
        },
        checkOverCapRefusal: async ({ agentRuleId }) => {
          assert.equal(agentRuleId, 7);
          return { ok: false, errorCode: 4019 };
        },
        maxRulePollAttempts: 3,
        rulePollDelayMs: 0,
        sleep: noSleep,
      });

    // Attempt 1: rule #7 not visible yet, only unrelated #3 present -> throws, never guesses #3 or #1
    await assert.rejects(invokeStep5, /matching signer key was not found/i);
    assert.equal(installCalls, 1);
    assert.equal(runCtx.step5?.agentRuleId, undefined);
    assert.equal(runCtx.step5?.addRuleTxHash, installHash);

    // Attempt 2 (Retry): rule #7 appears -> resolves to #7 without installing a duplicate rule
    newRuleVisible = true;
    const res = await invokeStep5();
    assert.equal(installCalls, 1, "Must NOT install a second agent rule on Retry");
    assert.equal(res.agentRuleId, 7);
    assert.equal(res.fxPayTxHash, fxHash);
  });
});

// ============================================================================
// Issue #8: Save freshly deployed tour account BEFORE funding & retry funding on same ID
// ============================================================================

describe("Tour #8: Step 1 persists freshly deployed account BEFORE funding and retries funding on same contractId", () => {
  it("deploys once, persists before funding, retries funding on same contractId even when deployFreshForRun is true", async () => {
    const runCtx = {};
    const events = [];
    const persistedAccounts = [];
    const fundedContractIds = [];
    const deployHash = "66".repeat(32);
    const fundHash = "77".repeat(32);

    let deployCalls = 0;
    let fundCalls = 0;
    let currentActiveAccount = makeEd25519Account(CONTRACT_A, "OLD");

    const runStep1 = () =>
      executeTourStep1({
        runCtx,
        activeAccount: currentActiveAccount,
        deployFreshForRun: true, // explicitly checked!
        fetchAccountSummary: async () => {
          throw new Error("Should not read old account when deploying fresh");
        },
        deploySmartAccount: async () => {
          deployCalls += 1;
          events.push("deploy");
          return {
            contractId: CONTRACT_B,
            ownerSecret: "mock-owner-secret-fresh-B",
            ownerPublicKey: "G_MOCK_OWNER_FRESH_B",
            txHash: deployHash,
            explorerUrl: `https://example.test/tx/${deployHash}`,
            ledger: 3_000_001,
            sponsorMode: "oz-channels",
          };
        },
        persistAccount: (acct) => {
          events.push(`persist:${acct.contractId}`);
          persistedAccounts.push(acct);
          currentActiveAccount = acct;
        },
        fundAccount: async (contractId, amountStr) => {
          fundCalls += 1;
          fundedContractIds.push({ contractId, amountStr });
          events.push(`fund:${contractId}:${fundCalls}`);
          if (fundCalls === 1) {
            throw new Error("Faucet temporarily unavailable (503)");
          }
          return {
            success: true,
            smartAccountId: contractId,
            usdcAmount: amountStr,
            balanceUsdc: "15.0000",
            transferTx: fundHash,
            ledger: 3_000_010,
            explorerUrls: {
              friendbot: null,
              trustline: null,
              sdexSwap: null,
              transfer: `https://example.test/tx/${fundHash}`,
            },
          };
        },
      });

    // Attempt 1: deploy succeeds, account persisted BEFORE funding, funding fails
    await assert.rejects(runStep1, /Faucet temporarily unavailable/);
    assert.equal(deployCalls, 1);
    assert.equal(fundCalls, 1);
    assert.deepEqual(events, [
      "deploy",
      `persist:${CONTRACT_B}`,
      `fund:${CONTRACT_B}:1`,
    ]);
    assert.equal(persistedAccounts.length, 1);
    assert.equal(persistedAccounts[0].contractId, CONTRACT_B);
    assert.equal(persistedAccounts[0].ownerSecret, "mock-owner-secret-fresh-B");
    assert.equal(runCtx.smartAccountId, CONTRACT_B);
    assert.equal(runCtx.step1PendingFunding?.contractId, CONTRACT_B);

    // Steps 2–7 remain blocked while pending funding completes
    assert.equal(
      canRunTourStep({
        stepId: 2,
        isBusy: false,
        runCtx,
        activeAccount: currentActiveAccount,
      }),
      false
    );
    assert.equal(
      canRunTourStep({
        stepId: 1,
        isBusy: false,
        runCtx,
        activeAccount: currentActiveAccount,
      }),
      true
    );

    // Attempt 2 (Retry): even with deployFreshForRun=true, retries funding on SAME CONTRACT_B!
    const result = await runStep1();
    assert.equal(deployCalls, 1, "Must NEVER deploy a second contract on Retry");
    assert.equal(fundCalls, 2);
    assert.deepEqual(fundedContractIds, [
      { contractId: CONTRACT_B, amountStr: "15" },
      { contractId: CONTRACT_B, amountStr: "15" },
    ]);
    assert.equal(result.mode, "deployed_fresh");
    assert.equal(result.resumedFunding, true);
    assert.equal(result.contractId, CONTRACT_B);
    assert.equal(result.deployTxHash, deployHash);
    assert.equal(runCtx.step1PendingFunding, undefined, "Pending marker cleared after funding");

    // Steps 2–5 & 7 are now enabled
    assert.equal(
      canRunTourStep({
        stepId: 2,
        isBusy: false,
        runCtx,
        activeAccount: currentActiveAccount,
      }),
      true
    );
  });
});

// ============================================================================
// Issue #9: Tour Step 1 requires valid live USDC balance read before top-up
// ============================================================================

describe("Tour #9: Step 1 refuses to top up when live USDC balance read fails or is unavailable", () => {
  it("throws unavailable error and NEVER calls fundAccount when balance read times out (amount: 0, readError: timeout)", async () => {
    const accountA = makeEd25519Account(CONTRACT_A, "A");
    const runCtx = createTourContextForAccount(accountA);
    let fundCalls = 0;

    assert.equal(
      isSacBalanceAvailable({ amount: 0, readError: "timeout" }),
      false
    );
    assert.equal(
      isSacBalanceAvailable({ amount: 0, available: false }),
      false
    );
    assert.equal(
      isSacBalanceAvailable({ amount: 0, available: true }),
      true
    );
    assert.throws(
      () => assertLiveUsdcBalanceReadable({ amount: 0, readError: "timeout" }),
      /Could not read live USDC balance from Stellar Testnet RPC \(timeout\)\. Click Retry before funding\./
    );

    await assert.rejects(
      () =>
        executeTourStep1({
          runCtx,
          activeAccount: accountA,
          deployFreshForRun: false,
          fetchAccountSummary: async () => ({
            ok: true,
            data: {
              address: CONTRACT_A,
              balances: {
                USDC: {
                  symbol: "USDC",
                  amount: 0,
                  available: false,
                  readError: "timeout",
                },
              },
            },
          }),
          deploySmartAccount: async () => {
            throw new Error("Should not deploy when reusing active account");
          },
          fundAccount: async () => {
            fundCalls += 1;
            throw new Error("fundAccount must NEVER be called when balance is unavailable");
          },
          persistAccount: () => {},
        }),
      /Could not read live USDC balance from Stellar Testnet RPC \(timeout\)\. Click Retry before funding\./
    );

    assert.equal(
      fundCalls,
      0,
      "Must NOT request a 16 USDC top-up when balance read failed"
    );

    // Also test readError without explicit `available: false`
    await assert.rejects(
      () =>
        executeTourStep1({
          runCtx,
          activeAccount: accountA,
          deployFreshForRun: false,
          fetchAccountSummary: async () => ({
            ok: true,
            data: {
              address: CONTRACT_A,
              balances: {
                USDC: {
                  symbol: "USDC",
                  amount: 0,
                  readError: "RPC 503",
                },
              },
            },
          }),
          deploySmartAccount: async () => {
            throw new Error("unexpected deploy");
          },
          fundAccount: async () => {
            fundCalls += 1;
            throw new Error("unexpected fund");
          },
          persistAccount: () => {},
        }),
      /RPC 503/
    );
    assert.equal(fundCalls, 0);

    // When balance IS readable and genuinely < 12 (e.g. 5 USDC), top-up proceeds cleanly (+11 USDC)
    const fundedAmounts = [];
    const okRes = await executeTourStep1({
      runCtx,
      activeAccount: accountA,
      deployFreshForRun: false,
      fetchAccountSummary: async () => ({
        ok: true,
        data: {
          address: CONTRACT_A,
          balances: {
            USDC: {
              symbol: "USDC",
              amount: 5,
              available: true,
            },
          },
        },
      }),
      deploySmartAccount: async () => {
        throw new Error("unexpected deploy");
      },
      fundAccount: async (_contractId, amountStr) => {
        fundedAmounts.push(amountStr);
        return {
          success: true,
          usdcAmount: amountStr,
          balanceUsdc: "16.0000",
          transferTx: "88".repeat(32),
          ledger: 3_100_000,
          explorerUrls: {
            friendbot: null,
            trustline: null,
            sdexSwap: null,
            transfer: "https://example.test/tx/88",
          },
        };
      },
      persistAccount: () => {},
    });
    assert.equal(okRes.mode, "reused_active");
    assert.equal(okRes.toppedUpAmount, "11");
    assert.deepEqual(fundedAmounts, ["11"]);
  });
});
