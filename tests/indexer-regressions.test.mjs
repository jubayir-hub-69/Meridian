import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import express from "express";
import { Keypair, scValToNative } from "@stellar/stellar-sdk";

import { config } from "../server/config.mjs";
import { createApp } from "../server/index.mjs";
import {
  getAgentPolicyState,
  getInvoicesWithLiveMuxedEvents,
  getSmartAccountRulePresence,
  introspectSmartAccountRules,
  isRuleNotFoundContractError,
  matchInvoiceMuxedEvents,
  readSacBalance,
} from "../server/indexer.mjs";
import { createAccountRouter } from "../server/routes/account.mjs";

const TEST_SMART_ACCOUNT =
  "CDORIYOAIPZIN5NCKCXQQ7SI7PGKKBYHFLF4KHT2O4YIMBPA62PMSPY6";
const TEST_PAYER_A = Keypair.random().publicKey();
const TEST_PAYER_B = Keypair.random().publicKey();
const TEST_PAYER_C = Keypair.random().publicKey();
const TEST_MERCHANT = Keypair.random().publicKey();

function makeContractNotFoundError(code = 3001) {
  const err = new Error(
    `Simulation ${TEST_SMART_ACCOUNT}.get_context_rule failed: HostError: Error(Contract, #${code})`
  );
  err.contractErrorCode = code;
  err.simulationError = `HostError: Error(Contract, #${code})`;
  return err;
}

function makePasskeyRule(id, validUntil = null) {
  return {
    id,
    name: `Passkey Rule #${id}`,
    context_type: ["Default"],
    signer_ids: [1],
    signers: [
      ["External", config.ozWebauthnVerifier, new Uint8Array(65).fill(0x04)],
    ],
    policy_ids: [],
    policies: [],
    valid_until: validUntil,
  };
}

function makePqRule(id, validUntil = null) {
  return {
    id,
    name: `PQ Recovery #${id}`,
    context_type: ["Default"],
    signer_ids: [2],
    signers: [
      ["External", config.mldsaVerifierId, new Uint8Array(32).fill(0xab)],
    ],
    policy_ids: [],
    policies: [],
    valid_until: validUntil,
  };
}

function makeAgentSessionRule(id, validUntil) {
  return {
    id,
    name: `Agent Session #${id}`,
    context_type: ["CallContract", config.usdcSac],
    signer_ids: [10],
    signers: [
      ["External", config.ozEd25519Verifier, new Uint8Array(32).fill(0x22)],
    ],
    policy_ids: [1],
    policies: [config.agentPolicyId],
    valid_until: validUntil,
  };
}

// ============================================================================
// Item #3 — Definitive Rule Lookup & Complete Sparse Rule Discovery
// ============================================================================

describe("Item #3: isRuleNotFoundContractError & getSmartAccountRulePresence", () => {
  it("distinguishes explicit contract not-found errors from RPC/network/timeout/5xx errors", () => {
    assert.equal(isRuleNotFoundContractError(makeContractNotFoundError(3001)), true);
    assert.equal(isRuleNotFoundContractError(makeContractNotFoundError(502)), true);
    assert.equal(
      isRuleNotFoundContractError(new Error("ContextRuleNotFound")),
      true
    );
    assert.equal(
      isRuleNotFoundContractError(new Error("Soroban ContractError: rule missing")),
      true
    );
    assert.equal(
      isRuleNotFoundContractError(new Error("HostError: Error(Contract, #12)")),
      true
    );

    const abortErr = new Error("The operation was aborted");
    abortErr.name = "AbortError";
    assert.equal(isRuleNotFoundContractError(abortErr), false);

    const timeoutErr = new Error("RPC request timed out after 10000ms");
    timeoutErr.code = "ETIMEDOUT";
    assert.equal(isRuleNotFoundContractError(timeoutErr), false);

    const badGatewayErr = new Error("HTTP 502 Bad Gateway");
    badGatewayErr.status = 502;
    assert.equal(isRuleNotFoundContractError(badGatewayErr), false);

    assert.equal(isRuleNotFoundContractError(new Error("fetch failed")), false);
    assert.equal(
      isRuleNotFoundContractError(new Error("504 Gateway Timeout")),
      false
    );
    assert.equal(
      isRuleNotFoundContractError(new Error("429 Too Many Requests")),
      false
    );
    assert.equal(
      isRuleNotFoundContractError(
        new Error("HostError: Error(Budget, ExceededLimit)")
      ),
      false
    );
  });

  it("validates contractId and ruleId with HTTP 400 metadata", async () => {
    await assert.rejects(
      () => getSmartAccountRulePresence("NOT_A_CONTRACT", "0", { readView: async () => null }),
      (err) => err.statusCode === 400 && err.code === "INVALID_CONTRACT_ID"
    );

    await assert.rejects(
      () => getSmartAccountRulePresence(TEST_PAYER_A, "0", { readView: async () => null }),
      (err) => err.statusCode === 400 && err.code === "INVALID_CONTRACT_ID"
    );

    for (const badRuleId of ["-1", "abc", "1.5", "", "4294967296", "01"]) {
      await assert.rejects(
        () =>
          getSmartAccountRulePresence(TEST_SMART_ACCOUNT, badRuleId, {
            readView: async () => null,
          }),
        (err) => err.statusCode === 400 && err.code === "INVALID_RULE_ID"
      );
    }
  });

  it("returns present, absent, and unknown accurately from direct get_context_rule reads", async () => {
    const present = await getSmartAccountRulePresence(TEST_SMART_ACCOUNT, 7, {
      latestLedger: 5000,
      readView: async (cid, fn, args) => {
        assert.equal(cid, TEST_SMART_ACCOUNT);
        assert.equal(fn, "get_context_rule");
        assert.equal(scValToNative(args[0]), 7);
        return makePqRule(7, 9000);
      },
    });
    assert.equal(present.ledger, 5000);
    assert.equal(present.data.status, "present");
    assert.equal(present.data.exists, true);
    assert.equal(present.data.ruleId, 7);
    assert.equal(present.data.rule.id, 7);
    assert.equal(present.data.rule.category, "pq_recovery");
    assert.doesNotThrow(() => JSON.stringify(present));

    const absent = await getSmartAccountRulePresence(TEST_SMART_ACCOUNT, 3, {
      latestLedger: 5001,
      readView: async () => {
        throw makeContractNotFoundError(3001);
      },
    });
    assert.equal(absent.data.status, "absent");
    assert.equal(absent.data.exists, false);
    assert.equal(absent.data.ruleId, 3);
    assert.equal("error" in absent.data, false);

    const unknown = await getSmartAccountRulePresence(TEST_SMART_ACCOUNT, 3, {
      latestLedger: 5002,
      readView: async () => {
        const err = new Error("Soroban RPC timeout after 15000ms");
        err.code = "ETIMEDOUT";
        throw err;
      },
    });
    assert.equal(unknown.data.status, "unknown");
    assert.equal(unknown.data.exists, null);
    assert.equal(unknown.data.ruleId, 3);
    assert.match(unknown.data.error, /timeout/i);
  });
});

describe("Item #3: GET /api/account/:contractId/rules/:ruleId HTTP route", () => {
  let server;
  let baseUrl;
  let mockReadView = async () => null;

  before(async () => {
    const app = express();
    app.use(
      "/api",
      createAccountRouter({
        getSmartAccountRulePresence: (contractId, ruleId) =>
          getSmartAccountRulePresence(contractId, ruleId, {
            latestLedger: 7777,
            readView: (...args) => mockReadView(...args),
          }),
      })
    );
    server = await new Promise((resolve) => {
      const srv = app.listen(0, "127.0.0.1", () => resolve(srv));
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    if (server) {
      await new Promise((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }
  });

  it("returns 400 for invalid contractId and invalid ruleId", async () => {
    const badContract = await fetch(`${baseUrl}/api/account/INVALID_CID/rules/0`);
    assert.equal(badContract.status, 400);
    const badContractJson = await badContract.json();
    assert.equal(badContractJson.ok, false);
    assert.equal(badContractJson.code, "INVALID_CONTRACT_ID");

    const badRule = await fetch(
      `${baseUrl}/api/account/${TEST_SMART_ACCOUNT}/rules/-5`
    );
    assert.equal(badRule.status, 400);
    const badRuleJson = await badRule.json();
    assert.equal(badRuleJson.ok, false);
    assert.equal(badRuleJson.code, "INVALID_RULE_ID");
  });

  it("serves present, absent, and unknown envelopes over HTTP", async () => {
    mockReadView = async () => makePqRule(7);
    const presentRes = await fetch(
      `${baseUrl}/api/account/${TEST_SMART_ACCOUNT}/rules/7`
    );
    assert.equal(presentRes.status, 200);
    const presentJson = await presentRes.json();
    assert.equal(presentJson.ok, true);
    assert.equal(presentJson.ledger, 7777);
    assert.equal(presentJson.data.status, "present");
    assert.equal(presentJson.data.exists, true);
    assert.equal(presentJson.data.ruleId, 7);

    mockReadView = async () => {
      throw makeContractNotFoundError(3001);
    };
    const absentRes = await fetch(
      `${baseUrl}/api/account/${TEST_SMART_ACCOUNT}/rules/3`
    );
    assert.equal(absentRes.status, 200);
    const absentJson = await absentRes.json();
    assert.equal(absentJson.ok, true);
    assert.equal(absentJson.data.status, "absent");
    assert.equal(absentJson.data.exists, false);

    mockReadView = async () => {
      throw new Error("HTTP 503 Service Unavailable");
    };
    const unknownRes = await fetch(
      `${baseUrl}/api/account/${TEST_SMART_ACCOUNT}/rules/3`
    );
    assert.equal(unknownRes.status, 200);
    const unknownJson = await unknownRes.json();
    assert.equal(unknownJson.ok, true);
    assert.equal(unknownJson.data.status, "unknown");
    assert.equal(unknownJson.data.exists, null);
    assert.match(unknownJson.data.error, /503/);
  });

  it("wires GET /api/account/:contractId/rules/:ruleId into createApp() (not shadowed by 404)", async () => {
    const app = createApp({ enableLogging: false });
    const fullServer = await new Promise((resolve) => {
      const srv = app.listen(0, "127.0.0.1", () => resolve(srv));
    });
    try {
      const url = `http://127.0.0.1:${fullServer.address().port}`;
      const res = await fetch(
        `${url}/api/account/${TEST_SMART_ACCOUNT}/rules/not-a-number`
      );
      assert.equal(res.status, 400);
      const json = await res.json();
      assert.equal(json.ok, false);
      assert.equal(json.code, "INVALID_RULE_ID");
    } finally {
      await new Promise((resolve, reject) =>
        fullServer.close((err) => (err ? reject(err) : resolve()))
      );
    }
  });
});

describe("Item #3: introspectSmartAccountRules sparse discovery & failed read tracking", () => {
  it("discovers sparse rule IDs 0 and 7 (6 consecutive misses) and marks rulesComplete: true", async () => {
    const rulesById = new Map([
      [0, makePasskeyRule(0)],
      [7, makePqRule(7)],
    ]);

    const result = await introspectSmartAccountRules(TEST_SMART_ACCOUNT, 1000, {
      readView: async (_cid, fn, args = []) => {
        if (fn === "get_context_rules_count") return 2;
        if (fn === "get_context_rule") {
          const id = Number(scValToNative(args[0]));
          if (rulesById.has(id)) return rulesById.get(id);
          throw makeContractNotFoundError(3001);
        }
        throw new Error(`Unexpected call: ${fn}`);
      },
    });

    assert.equal(result.isSmartAccount, true);
    assert.equal(result.contextRulesCount, 2);
    assert.deepEqual(
      result.rules.map((r) => r.id),
      [0, 7]
    );
    assert.equal(result.hasPasskeySigner, true);
    assert.equal(result.hasPqRecoverySigner, true);
    assert.equal(result.rulesComplete, true);
    assert.equal(result.failedRuleReadCount, 0);
  });

  it("discovers even sparser rule IDs (0 and 45) within maxProbeId", async () => {
    const rulesById = new Map([
      [0, makePasskeyRule(0)],
      [45, makePqRule(45)],
    ]);

    const result = await introspectSmartAccountRules(TEST_SMART_ACCOUNT, 1000, {
      readView: async (_cid, fn, args = []) => {
        if (fn === "get_context_rules_count") return 2;
        if (fn === "get_context_rule") {
          const id = Number(scValToNative(args[0]));
          if (rulesById.has(id)) return rulesById.get(id);
          throw makeContractNotFoundError(3001);
        }
        throw new Error(`Unexpected call: ${fn}`);
      },
    });

    assert.deepEqual(
      result.rules.map((r) => r.id),
      [0, 45]
    );
    assert.equal(result.rulesComplete, true);
    assert.equal(result.failedRuleReadCount, 0);
  });

  it("tracks timed-out rule reads and marks rulesComplete: false", async () => {
    const result = await introspectSmartAccountRules(TEST_SMART_ACCOUNT, 1000, {
      readView: async (_cid, fn, args = []) => {
        if (fn === "get_context_rules_count") return 2;
        if (fn === "get_context_rule") {
          const id = Number(scValToNative(args[0]));
          if (id === 0) return makePasskeyRule(0);
          if (id === 7) {
            const err = new Error("RPC timeout while reading rule 7");
            err.code = "ETIMEDOUT";
            throw err;
          }
          throw makeContractNotFoundError(3001);
        }
        throw new Error(`Unexpected call: ${fn}`);
      },
    });

    assert.deepEqual(
      result.rules.map((r) => r.id),
      [0]
    );
    assert.equal(result.rulesComplete, false);
    assert.equal(result.failedRuleReadCount, 1);
    assert.deepEqual(result.failedRuleIds, [7]);
  });

  it("marks rulesComplete: false when an intermediate read timed out even if later IDs fill rulesCount", async () => {
    const result = await introspectSmartAccountRules(TEST_SMART_ACCOUNT, 1000, {
      readView: async (_cid, fn, args = []) => {
        if (fn === "get_context_rules_count") return 2;
        if (fn === "get_context_rule") {
          const id = Number(scValToNative(args[0]));
          if (id === 0) return makePasskeyRule(0);
          if (id === 1) throw new Error("fetch failed: ECONNRESET");
          if (id === 7) return makePqRule(7);
          throw makeContractNotFoundError(3001);
        }
        throw new Error(`Unexpected call: ${fn}`);
      },
    });

    assert.deepEqual(
      result.rules.map((r) => r.id),
      [0, 7]
    );
    assert.equal(result.failedRuleReadCount, 1);
    assert.deepEqual(result.failedRuleIds, [1]);
    assert.equal(result.rulesComplete, false);
  });
});

// ============================================================================
// Item #5 — Invoice Event Filtering & Single Validated Settlement Event
// ============================================================================

describe("Item #5: matchInvoiceMuxedEvents & single validated settlement transfer", () => {
  const baseUsdcInvoice = {
    owner: TEST_SMART_ACCOUNT,
    asset: config.usdcSac,
    expected_amount: 2_000_000n, // 0.20 USDC
    created_ledger: 1000,
    status: ["Open"],
  };

  it("keeps payer A (0.20 USDC) across qualifying, latest, paymentLedger, and reconcileSuggestion even after later 0.01 USDC from B or EURC", async () => {
    const eventA = {
      eventId: "ev-a",
      txHash: "a".repeat(64),
      explorerUrl: "https://stellar.expert/explorer/testnet/tx/" + "a".repeat(64),
      ledger: 1005,
      ledgerClosedAt: "2026-12-28T00:00:05Z",
      contractId: config.usdcSac,
      assetSymbol: "USDC",
      from: TEST_PAYER_A,
      to: TEST_SMART_ACCOUNT,
      toMuxedId: "1001",
      amountRaw: "2000000",
      amountFormatted: "0.2000000",
      amount: 0.2,
    };
    const eventB = {
      eventId: "ev-b",
      txHash: "b".repeat(64),
      explorerUrl: "https://stellar.expert/explorer/testnet/tx/" + "b".repeat(64),
      ledger: 1006,
      ledgerClosedAt: "2026-12-28T00:00:10Z",
      contractId: config.usdcSac,
      assetSymbol: "USDC",
      from: TEST_PAYER_B,
      to: TEST_SMART_ACCOUNT,
      toMuxedId: "1001",
      amountRaw: "100000",
      amountFormatted: "0.0100000",
      amount: 0.01,
    };
    const eventEurc = {
      eventId: "ev-c",
      txHash: "c".repeat(64),
      explorerUrl: "https://stellar.expert/explorer/testnet/tx/" + "c".repeat(64),
      ledger: 1007,
      ledgerClosedAt: "2026-12-28T00:00:15Z",
      contractId: config.eurcSac,
      assetSymbol: "EURC",
      from: TEST_PAYER_C,
      to: TEST_SMART_ACCOUNT,
      toMuxedId: "1001",
      amountRaw: "5000000",
      amountFormatted: "0.5000000",
      amount: 0.5,
    };

    const matched = matchInvoiceMuxedEvents(baseUsdcInvoice, [
      eventA,
      eventB,
      eventEurc,
    ]);

    assert.equal(matched.matchingEvents.length, 2);
    assert.deepEqual(
      matched.matchingEvents.map((e) => e.eventId),
      ["ev-a", "ev-b"]
    );
    assert.equal(matched.qualifyingMuxedEvent.txHash, eventA.txHash);
    assert.equal(matched.latestMuxedEvent.txHash, eventA.txHash);
    assert.equal(matched.paymentLedger, 1005);
    assert.equal(matched.readyForReconciliation, true);
    assert.equal(matched.reconciliationState, "ready_to_reconcile");

    // Verify full getInvoicesWithLiveMuxedEvents aligns reconcileSuggestion with qualifying/latest/paymentLedger
    const full = await getInvoicesWithLiveMuxedEvents(TEST_SMART_ACCOUNT, {
      getNetworkState: async () => ({
        sequence: 1010,
        oldestLedger: 500,
        ledgerRetentionWindow: 1000,
      }),
      readView: async (_cid, fn) => {
        if (fn === "list_owner_invoices") return [1001n];
        if (fn === "get_invoice") {
          return {
            ...baseUsdcInvoice,
            label: "Design sprint",
            memo_note: "",
            paid_amount: 0n,
            created_ts: 1700000000,
            expires_at: 0,
            payer: null,
            paid_ledger: null,
          };
        }
        if (fn === "get_receipt") return null;
        if (fn === "get_muxed_strkey") return "M-TEST-MUXED";
        throw new Error(`Unexpected call: ${fn}`);
      },
      scanEvents: async () => ({
        muxedEvents: [eventA, eventB, eventEurc],
        scanWindow: {
          startLedger: 500,
          latestLedger: 1010,
          oldestLedger: 500,
          scannedContracts: [config.usdcSac, config.eurcSac],
          scanError: null,
          pagesFetched: 1,
          truncated: false,
        },
      }),
    });

    const inv = full.data.invoices[0];
    assert.equal(inv.qualifyingMuxedEvent.txHash, eventA.txHash);
    assert.equal(inv.latestMuxedEvent.txHash, eventA.txHash);
    assert.equal(inv.paymentLedger, 1005);
    assert.equal(inv.reconcileSuggestion.args.payer, TEST_PAYER_A);
    assert.equal(inv.reconcileSuggestion.args.paidAmountRaw, "2000000");
    assert.equal(inv.reconcileSuggestion.args.txHashRef, eventA.txHash);
  });

  it("ignores EURC-only events on a USDC invoice (neither detectedOnChain nor underpaid_detected)", () => {
    const eurcOnly = {
      eventId: "ev-eurc",
      txHash: "e".repeat(64),
      ledger: 1005,
      contractId: config.eurcSac,
      assetSymbol: "EURC",
      from: TEST_PAYER_C,
      to: TEST_SMART_ACCOUNT,
      toMuxedId: "1001",
      amountRaw: "2000000",
    };

    const matched = matchInvoiceMuxedEvents(baseUsdcInvoice, [eurcOnly]);

    assert.deepEqual(matched.matchingEvents, []);
    assert.equal(matched.qualifyingMuxedEvent, null);
    assert.equal(matched.latestMuxedEvent, null);
    assert.equal(matched.paymentLedger, null);
    assert.equal(matched.detectedOnChain, false);
    assert.equal(matched.readyForReconciliation, false);
    assert.equal(matched.reconciliationState, "awaiting_payment");
  });

  it("excludes pre-creation ledger events (ledger 990 for invoice created at 1000) and includes same-ledger events", () => {
    const preCreationEvent = {
      eventId: "ev-old",
      txHash: "1".repeat(64),
      ledger: 990,
      contractId: config.usdcSac,
      assetSymbol: "USDC",
      from: TEST_PAYER_A,
      to: TEST_SMART_ACCOUNT,
      toMuxedId: "1001",
      amountRaw: "2000000",
    };

    const preOnly = matchInvoiceMuxedEvents(baseUsdcInvoice, [preCreationEvent]);
    assert.deepEqual(preOnly.matchingEvents, []);
    assert.equal(preOnly.qualifyingMuxedEvent, null);
    assert.equal(preOnly.latestMuxedEvent, null);
    assert.equal(preOnly.paymentLedger, null);
    assert.equal(preOnly.detectedOnChain, false);
    assert.equal(preOnly.reconciliationState, "awaiting_payment");

    const sameLedgerEvent = {
      ...preCreationEvent,
      eventId: "ev-same",
      ledger: 1000,
    };
    const withSameLedger = matchInvoiceMuxedEvents(baseUsdcInvoice, [
      preCreationEvent,
      sameLedgerEvent,
    ]);
    assert.deepEqual(
      withSameLedger.matchingEvents.map((e) => e.eventId),
      ["ev-same"]
    );
    assert.equal(withSameLedger.qualifyingMuxedEvent.eventId, "ev-same");
    assert.equal(withSameLedger.paymentLedger, 1000);
    assert.equal(withSameLedger.readyForReconciliation, true);
  });
});

// ============================================================================
// Item #9 — Balance Availability Flag (`readSacBalance`)
// ============================================================================

describe("Item #9: readSacBalance available flag", () => {
  it("sets available: true on successful reads including legitimate zero balances", async () => {
    const positive = await readSacBalance(config.usdcSac, TEST_SMART_ACCOUNT, {
      readView: async () => 15_500_000n,
    });
    assert.equal(positive.available, true);
    assert.equal(positive.raw, "15500000");
    assert.equal(positive.amount, 1.55);
    assert.equal("readError" in positive, false);

    const zero = await readSacBalance(config.usdcSac, TEST_SMART_ACCOUNT, {
      readView: async () => 0n,
    });
    assert.equal(zero.available, true);
    assert.equal(zero.raw, "0");
    assert.equal(zero.amount, 0);
    assert.equal("readError" in zero, false);
  });

  it("sets available: false while preserving amount: 0, raw: '0', and readError on failure", async () => {
    const failed = await readSacBalance(config.usdcSac, TEST_SMART_ACCOUNT, {
      readView: async () => {
        throw new Error("Soroban RPC simulation timeout");
      },
    });
    assert.equal(failed.available, false);
    assert.equal(failed.amount, 0);
    assert.equal(failed.raw, "0");
    assert.equal(failed.formatted, "0.0000000");
    assert.match(failed.readError, /timeout/i);
  });
});

// ============================================================================
// Item #10 — Partial Invoice Reads & Truncated/Errored Scan Reporting
// ============================================================================

describe("Item #10: Partial invoice read tracking & incomplete scan reporting", () => {
  function makeRawInvoice(createdLedger, status = "Open") {
    return {
      owner: TEST_SMART_ACCOUNT,
      label: `Invoice @ ${createdLedger}`,
      memo_note: "",
      asset: config.usdcSac,
      expected_amount: 1_000_000n,
      paid_amount: 0n,
      status: [status],
      created_ledger: createdLedger,
      created_ts: 1700000000,
      expires_at: 0,
      payer: null,
      paid_ledger: null,
    };
  }

  it("tracks failed or null get_invoice reads in failedInvoiceIds instead of silently dropping them", async () => {
    const res = await getInvoicesWithLiveMuxedEvents(TEST_SMART_ACCOUNT, {
      getNetworkState: async () => ({
        sequence: 2000,
        oldestLedger: 1000,
        ledgerRetentionWindow: 1000,
      }),
      readView: async (_cid, fn, args = []) => {
        if (fn === "list_owner_invoices") return [101n, 102n, 103n];
        const id = BigInt(scValToNative(args[0])).toString();
        if (fn === "get_invoice") {
          if (id === "101") return makeRawInvoice(1500);
          if (id === "102") throw new Error("RPC timeout reading invoice 102");
          if (id === "103") return null;
        }
        if (fn === "get_receipt") return null;
        if (fn === "get_muxed_strkey") return `M-INV-${id}`;
        throw new Error(`Unexpected call: ${fn}`);
      },
      scanEvents: async () => ({
        muxedEvents: [],
        scanWindow: {
          startLedger: 1000,
          latestLedger: 2000,
          oldestLedger: 1000,
          scannedContracts: [config.usdcSac, config.eurcSac],
          scanError: null,
          pagesFetched: 1,
          truncated: false,
        },
      }),
    });

    assert.equal(res.data.totalOnChainInvoiceIds, 3);
    assert.equal(res.data.totalInvoices, 1);
    assert.deepEqual(res.data.failedInvoiceIds, ["102", "103"]);
    assert.equal(res.data.failedInvoiceReadsCount, 2);
    assert.equal(res.data.partialInvoiceRead, true);
    assert.equal(res.data.scanWindow.coversAllOpenInvoices, true);
    assert.equal(res.data.scanWindow.incompleteReason, null);
  });

  it("sets coversAllOpenInvoices: false and incompleteReason: 'truncated' when event scan is truncated", async () => {
    const res = await getInvoicesWithLiveMuxedEvents(TEST_SMART_ACCOUNT, {
      getNetworkState: async () => ({
        sequence: 2000,
        oldestLedger: 1000,
        ledgerRetentionWindow: 1000,
      }),
      readView: async (_cid, fn) => {
        if (fn === "list_owner_invoices") return [201n];
        if (fn === "get_invoice") return makeRawInvoice(1800);
        if (fn === "get_receipt") return null;
        if (fn === "get_muxed_strkey") return "M-INV-201";
        throw new Error(`Unexpected call: ${fn}`);
      },
      scanEvents: async () => ({
        muxedEvents: [],
        scanWindow: {
          startLedger: 1000,
          latestLedger: 2000,
          oldestLedger: 1000,
          scannedContracts: [config.usdcSac, config.eurcSac],
          scanError: null,
          pagesFetched: 20,
          truncated: true,
        },
      }),
    });

    assert.equal(res.data.partialInvoiceRead, false);
    assert.equal(res.data.failedInvoiceReadsCount, 0);
    assert.equal(res.data.scanWindow.truncated, true);
    assert.equal(res.data.scanWindow.coversAllOpenInvoices, false);
    assert.equal(res.data.scanWindow.incompleteReason, "truncated");
  });

  it("sets incompleteReason: 'scan_error' on RPC scan errors and 'older_than_retention' only when older open invoices exist", async () => {
    const errRes = await getInvoicesWithLiveMuxedEvents(TEST_SMART_ACCOUNT, {
      getNetworkState: async () => ({
        sequence: 2000,
        oldestLedger: 1500,
        ledgerRetentionWindow: 500,
      }),
      readView: async (_cid, fn) => {
        if (fn === "list_owner_invoices") return [301n];
        if (fn === "get_invoice") return makeRawInvoice(1200);
        if (fn === "get_receipt") return null;
        if (fn === "get_muxed_strkey") return "M-INV-301";
        throw new Error(`Unexpected call: ${fn}`);
      },
      scanEvents: async () => ({
        muxedEvents: [],
        scanWindow: {
          startLedger: 1500,
          latestLedger: 2000,
          oldestLedger: 1500,
          scannedContracts: [config.usdcSac, config.eurcSac],
          scanError: "HTTP 504 Gateway Timeout",
          pagesFetched: 1,
          truncated: true,
        },
      }),
    });

    assert.equal(errRes.data.scanWindow.coversAllOpenInvoices, false);
    assert.equal(errRes.data.scanWindow.incompleteReason, "scan_error");

    const retentionRes = await getInvoicesWithLiveMuxedEvents(
      TEST_SMART_ACCOUNT,
      {
        getNetworkState: async () => ({
          sequence: 2000,
          oldestLedger: 1500,
          ledgerRetentionWindow: 500,
        }),
        readView: async (_cid, fn) => {
          if (fn === "list_owner_invoices") return [302n];
          if (fn === "get_invoice") return makeRawInvoice(1200);
          if (fn === "get_receipt") return null;
          if (fn === "get_muxed_strkey") return "M-INV-302";
          throw new Error(`Unexpected call: ${fn}`);
        },
        scanEvents: async () => ({
          muxedEvents: [],
          scanWindow: {
            startLedger: 1500,
            latestLedger: 2000,
            oldestLedger: 1500,
            scannedContracts: [config.usdcSac, config.eurcSac],
            scanError: null,
            pagesFetched: 1,
            truncated: false,
          },
        }),
      }
    );

    assert.equal(retentionRes.data.scanWindow.coversAllOpenInvoices, false);
    assert.equal(
      retentionRes.data.scanWindow.incompleteReason,
      "older_than_retention"
    );
  });
});

// ============================================================================
// Item #12 — Effective Policy Expiry Parity Between Summary/Home and Agents
// ============================================================================

describe("Item #12: Effective policy expiry in introspectSmartAccountRules & getAgentPolicyState", () => {
  function createExpiryFixtureReadView({
    policyExpiryLedger = 100,
    ruleValidUntil = 200,
  } = {}) {
    const rulesById = new Map([
      [0, makePasskeyRule(0, null)],
      [1, makeAgentSessionRule(1, ruleValidUntil)],
    ]);

    return async (cid, fn, args = []) => {
      if (cid === TEST_SMART_ACCOUNT) {
        if (fn === "get_context_rules_count") return 2;
        if (fn === "get_context_rule") {
          const id = Number(scValToNative(args[0]));
          if (rulesById.has(id)) return rulesById.get(id);
          throw makeContractNotFoundError(3001);
        }
      }
      if (cid === config.agentPolicyId) {
        if (fn === "get_policy") {
          return {
            asset: config.usdcSac,
            max_per_tx: 500_000n,
            daily_limit: 2_000_000n,
            period_ledgers: 17_280,
            allowed_merchants: [TEST_MERCHANT],
            expiry_ledger: policyExpiryLedger,
            revoked: false,
            receipt_count: 0,
          };
        }
        if (fn === "get_spent_in_period") return 0n;
        if (fn === "get_receipts") return [];
      }
      throw new Error(`Unexpected call: ${cid}.${fn}`);
    };
  }

  it("treats policy expiry 100 vs outer rule expiry 200 as Active at ledger 100 and Expired at ledger 101 across BOTH summary and Agents", async () => {
    const readView = createExpiryFixtureReadView({
      policyExpiryLedger: 100,
      ruleValidUntil: 200,
    });

    // At ledger 100: Active in both summary and Agents
    const summaryAt100 = await introspectSmartAccountRules(
      TEST_SMART_ACCOUNT,
      100,
      { readView }
    );
    const agentRuleAt100 = summaryAt100.rules.find((r) => r.id === 1);
    assert.equal(agentRuleAt100.expired, false);
    assert.equal(agentRuleAt100.ruleExpired, false);
    assert.equal(agentRuleAt100.policyExpired, false);
    assert.equal(agentRuleAt100.active, true);
    assert.equal(summaryAt100.hasActiveAgentSessionRule, true);
    assert.equal(summaryAt100.agentPolicyStatus, "active");
    assert.equal(summaryAt100.activeContextRulesCount, 2);

    const agentsAt100 = await getAgentPolicyState(TEST_SMART_ACCOUNT, 1, {
      readView,
      getNetworkState: async () => ({ sequence: 100 }),
    });
    assert.equal(agentsAt100.data.policyExpired, false);
    assert.equal(agentsAt100.data.ruleExpired, false);
    assert.equal(agentsAt100.data.expired, false);
    assert.equal(agentsAt100.data.active, true);

    // At ledger 101: Expired in BOTH summary/Home AND Agents!
    const summaryAt101 = await introspectSmartAccountRules(
      TEST_SMART_ACCOUNT,
      101,
      { readView }
    );
    const agentRuleAt101 = summaryAt101.rules.find((r) => r.id === 1);
    assert.equal(agentRuleAt101.expired, true);
    assert.equal(agentRuleAt101.ruleExpired, false);
    assert.equal(agentRuleAt101.policyExpired, true);
    assert.equal(agentRuleAt101.active, false);
    assert.equal(summaryAt101.hasActiveAgentSessionRule, false);
    assert.equal(summaryAt101.agentPolicyStatus, "expired");
    assert.equal(summaryAt101.activeContextRulesCount, 1);

    const agentsAt101 = await getAgentPolicyState(TEST_SMART_ACCOUNT, 1, {
      readView,
      getNetworkState: async () => ({ sequence: 101 }),
    });
    assert.equal(agentsAt101.data.policyExpired, true);
    assert.equal(agentsAt101.data.ruleExpired, false);
    assert.equal(agentsAt101.data.expired, true);
    assert.equal(agentsAt101.data.active, false);
  });

  it("also expires when outer rule valid_until expires before policy expiry", async () => {
    const readView = createExpiryFixtureReadView({
      policyExpiryLedger: 200,
      ruleValidUntil: 100,
    });

    const summaryAt101 = await introspectSmartAccountRules(
      TEST_SMART_ACCOUNT,
      101,
      { readView }
    );
    const agentRuleAt101 = summaryAt101.rules.find((r) => r.id === 1);
    assert.equal(agentRuleAt101.expired, true);
    assert.equal(agentRuleAt101.ruleExpired, true);
    assert.equal(agentRuleAt101.policyExpired, false);
    assert.equal(agentRuleAt101.active, false);
    assert.equal(summaryAt101.hasActiveAgentSessionRule, false);
    assert.equal(summaryAt101.agentPolicyStatus, "expired");
    assert.equal(summaryAt101.activeContextRulesCount, 1);
  });
});
