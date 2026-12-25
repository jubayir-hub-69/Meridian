import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { StrKey } from "@stellar/stellar-sdk";
import {
  Check,
  CheckCircle2,
  Coins,
  Copy,
  Cpu,
  Fingerprint,
  KeyRound,
  Lock,
  RefreshCw,
  Send,
  Shield,
  ShieldCheck,
  UserPlus,
  Wallet,
} from "lucide-react";
import { createSupplierFaucet } from "../lib/api";
import {
  MLDSA_CONTEXT,
  accountExplorerUrl,
  buildAddContextRuleTx,
  buildUsdcTransferCall,
  contractExplorerUrl,
  fromStroops,
  generateMlDsa65Keypair,
  isWebAuthnSupported,
  toStroops,
  type MlDsaKeypairHex,
} from "../lib/stellar";
import { useMeridian } from "../context/MeridianContext";
import {
  AddressPill,
  AlertBanner,
  Button,
  Card,
  EmptyState,
  PageHeader,
  SectionDivider,
  SmartAccountRequiredBanner,
  Spinner,
  StatusBadge,
  TxHashLink,
  truncateMiddle,
} from "../components/UiPrimitives";

interface ActionNotice {
  tone: "info" | "success" | "warning" | "error";
  title: string;
  message: string;
  txHash?: string;
  explorerUrl?: string;
}

function extractRuleIdFromReturnValue(val: unknown): number | null {
  if (typeof val === "number" && Number.isInteger(val) && val >= 0) return val;
  if (typeof val === "bigint" && val >= 0n) return Number(val);
  if (val && typeof val === "object" && "id" in val) {
    const rawId = (val as { id: unknown }).id;
    if (typeof rawId === "number" && Number.isInteger(rawId) && rawId >= 0) {
      return rawId;
    }
    if (typeof rawId === "bigint" && rawId >= 0n) return Number(rawId);
  }
  return null;
}

function ruleCategoryBadge(category: string) {
  switch (category) {
    case "pq_recovery":
      return (
        <StatusBadge variant="indigo" dot>
          ML-DSA-65 PQ Recovery
        </StatusBadge>
      );
    case "agent_session":
      return (
        <StatusBadge variant="amber" dot>
          x402 Agent Session
        </StatusBadge>
      );
    case "passkey_owner":
      return (
        <StatusBadge variant="emerald" dot>
          Passkey Owner
        </StatusBadge>
      );
    case "owner_default":
      return (
        <StatusBadge variant="neutral" dot>
          Owner Default
        </StatusBadge>
      );
    default:
      return <StatusBadge variant="neutral">Scoped Rule</StatusBadge>;
  }
}

export function RecoveryPage() {
  const {
    contracts,
    activeAccount,
    canSign,
    summary,
    summaryLoading,
    varialWallet,
    accountActionBusy,
    createFreshAccount,
    createPasskeyAccount,
    connectPasskeyAccount,
    connectVarial,
    fundActiveAccount,
    updateActiveAccount,
    executeSmartAccountCall,
    refreshSummary,
    recordSessionTx,
  } = useMeridian();

  // Local fallback ML-DSA-65 keypair when generated before account creation
  const [ephemeralMlDsa, setEphemeralMlDsa] = useState<MlDsaKeypairHex | null>(
    null
  );
  const [copiedField, setCopiedField] = useState<string | null>(null);

  // Registration & PQ transfer form state
  const [registeringPq, setRegisteringPq] = useState<boolean>(false);
  const [pqRecipient, setPqRecipient] = useState<string>("");
  const [pqAmountUsdc, setPqAmountUsdc] = useState<string>("0.25");
  const [creatingRecipient, setCreatingRecipient] = useState<boolean>(false);
  const [sendingPqTx, setSendingPqTx] = useState<boolean>(false);
  const [lastPqTransfer, setLastPqTransfer] = useState<{
    txHash: string;
    explorerUrl: string;
    recipient: string;
    amountUsdc: string;
    ruleId: number;
    sponsorMode: string;
  } | null>(null);

  // Passkey & Varial state
  const [passkeyName, setPasskeyName] = useState<string>("meridian-owner");
  const [passkeyBusy, setPasskeyBusy] = useState<"create" | "connect" | "fund" | null>(
    null
  );
  const [varialBusy, setVarialBusy] = useState<boolean>(false);
  const [ruleView, setRuleView] = useState<"current" | "all">("current");

  const [notice, setNotice] = useState<ActionNotice | null>(null);

  const webAuthnSupported = useMemo(() => isWebAuthnSupported(), []);
  const mldsaKeypair = activeAccount?.mldsaKeypair ?? ephemeralMlDsa;

  // Always refresh live on-chain signer & policy statuses when entering /recovery
  // so revocations performed on /tour or /agents are reflected immediately.
  useEffect(() => {
    if (activeAccount?.contractId) {
      void refreshSummary(activeAccount.contractId);
    }
  }, [activeAccount?.contractId, refreshSummary]);

  // Match local ML-DSA keypair against live on-chain rules to detect registered rule ID
  const matchedOnChainPqRule = useMemo(() => {
    const rules = summary?.smartAccount.rules ?? [];
    if (!mldsaKeypair) return null;
    const expectedHash = mldsaKeypair.keyHashHex.toLowerCase();
    for (const rule of rules) {
      const hasMatch = rule.signers.some(
        (s) =>
          s.role === "pq_recovery" &&
          s.keyDataHex?.toLowerCase() === expectedHash
      );
      if (hasMatch) return rule;
    }
    return null;
  }, [summary?.smartAccount.rules, mldsaKeypair]);

  const effectiveMldsaRuleId =
    matchedOnChainPqRule?.id ?? activeAccount?.mldsaRuleId ?? null;
  const isLocalKeyRegisteredOnChain = Boolean(
    matchedOnChainPqRule ||
      (activeAccount?.mldsaKeypair && activeAccount?.mldsaRuleId !== undefined)
  );

  const handleCopy = async (field: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      setTimeout(() => setCopiedField(null), 1600);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleCreateAndFund = async () => {
    setNotice(null);
    try {
      const { account, deployTxHash } = await createFreshAccount({
        fundUsdc: "15",
      });
      if (ephemeralMlDsa) {
        updateActiveAccount({ mldsaKeypair: ephemeralMlDsa });
      }
      setNotice({
        tone: "success",
        title: "Smart Account deployed & funded with 15 REAL Circle USDC",
        message: `Your Smart Account (${account.contractId.slice(0, 8)}...) is live on Stellar Testnet and ready to register Protocol 30 ML-DSA-65 recovery.`,
        txHash: deployTxHash,
      });
    } catch (err) {
      setNotice({
        tone: "error",
        title: "Account creation failed",
        message:
          err instanceof Error
            ? err.message
            : "Unable to deploy and fund Smart Account.",
      });
    }
  };

  const handleGenerateMlDsaKeypair = () => {
    setNotice(null);
    try {
      const kp = generateMlDsa65Keypair();
      setEphemeralMlDsa(kp);
      if (activeAccount) {
        updateActiveAccount({
          mldsaKeypair: kp,
          mldsaRuleId: undefined,
        });
      }
      setLastPqTransfer(null);
      setNotice({
        tone: "info",
        title: "FIPS-204 ML-DSA-65 Keypair Generated in Browser",
        message: `Generated a real 1,952-byte ML-DSA-65 public key and 32-byte sha256(pk) commitment (${kp.keyHashHex.slice(0, 14)}...) using @noble/post-quantum.`,
      });
    } catch (err) {
      setNotice({
        tone: "error",
        title: "ML-DSA-65 key generation failed",
        message:
          err instanceof Error ? err.message : "Unexpected cryptographic error.",
      });
    }
  };

  const handleRegisterPqRule = async () => {
    if (!activeAccount || !canSign || !mldsaKeypair) return;
    setRegisteringPq(true);
    setNotice(null);

    try {
      const call = buildAddContextRuleTx({
        mode: "mldsa",
        smartAccountId: activeAccount.contractId,
        mldsaKeyHashHex: mldsaKeypair.keyHashHex,
        ruleName: "pq-recovery",
        contracts,
      });

      const res = await executeSmartAccountCall({
        contractId: call.contractId,
        method: call.method,
        args: call.args,
        ruleId: 0,
        txLabel: "Register Protocol 30 ML-DSA-65 Post-Quantum Recovery Rule",
        txCategory: "recovery",
        skipSummaryRefresh: true,
      });

      let assignedRuleId = extractRuleIdFromReturnValue(res.returnValue);
      const refreshedSummary = await refreshSummary(activeAccount.contractId);
      if (assignedRuleId === null && refreshedSummary) {
        const expected = mldsaKeypair.keyHashHex.toLowerCase();
        const found = refreshedSummary.smartAccount.rules.find((r) =>
          r.signers.some(
            (s) =>
              s.role === "pq_recovery" &&
              s.keyDataHex?.toLowerCase() === expected
          )
        );
        if (found) assignedRuleId = found.id;
      }
      if (assignedRuleId === null) {
        assignedRuleId =
          (refreshedSummary?.smartAccount.contextRulesCount ?? 2) - 1;
      }

      updateActiveAccount({
        mldsaKeypair,
        mldsaRuleId: assignedRuleId,
      });

      setNotice({
        tone: "success",
        title: `ML-DSA-65 Post-Quantum Signer Registered (Rule #${assignedRuleId})`,
        message: `Attached Signer::External(MeridianMlDsaVerifier, sha256(pk)) on your Smart Account via gasless relayer. You can now authorize real Circle USDC transfers exclusively with ML-DSA-65.`,
        txHash: res.hash,
        explorerUrl: res.explorerUrl,
      });
    } catch (err) {
      setNotice({
        tone: "error",
        title: "Failed to register ML-DSA-65 signer",
        message:
          err instanceof Error
            ? err.message
            : "add_context_rule failed on-chain.",
      });
    } finally {
      setRegisteringPq(false);
    }
  };

  const handleCreateRecipient = async () => {
    setCreatingRecipient(true);
    setNotice(null);
    try {
      const res = await createSupplierFaucet(false);
      setPqRecipient(res.publicKey);
      if (res.trustlineTx) {
        recordSessionTx({
          hash: res.trustlineTx,
          explorerUrl: res.explorerUrls.trustline ?? undefined,
          label: "Provision Real Testnet USDC Recovery Recipient",
          category: "faucet",
        });
      }
      setNotice({
        tone: "success",
        title: "Real Testnet USDC Recipient Ready",
        message: `Created ${res.publicKey.slice(0, 8)}... with an official Circle Testnet USDC trustline for your ML-DSA-65 transfer.`,
        txHash: res.trustlineTx ?? res.friendbotTx ?? undefined,
      });
    } catch (err) {
      setNotice({
        tone: "error",
        title: "Could not provision Testnet recipient",
        message:
          err instanceof Error
            ? err.message
            : "POST /api/faucet/create-supplier failed.",
      });
    } finally {
      setCreatingRecipient(false);
    }
  };

  const handleExecutePqTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (
      !activeAccount ||
      !canSign ||
      !mldsaKeypair ||
      effectiveMldsaRuleId === null
    ) {
      return;
    }

    const target = pqRecipient.trim();
    if (
      !target ||
      (!StrKey.isValidEd25519PublicKey(target) && !StrKey.isValidContract(target))
    ) {
      setNotice({
        tone: "error",
        title: "Valid recipient address required",
        message:
          'Enter a valid Stellar G... or C... address with a Circle USDC trustline, or click "Create Testnet Recipient".',
      });
      return;
    }

    let stroops: bigint;
    try {
      stroops = toStroops(pqAmountUsdc, 7);
      if (stroops <= 0n) throw new Error("Amount must be greater than 0");
    } catch (err) {
      setNotice({
        tone: "error",
        title: "Invalid USDC amount",
        message:
          err instanceof Error ? err.message : "Enter a valid USDC amount.",
      });
      return;
    }

    setSendingPqTx(true);
    setNotice(null);

    try {
      const call = buildUsdcTransferCall({
        from: activeAccount.contractId,
        to: target,
        amountStroops: stroops,
        contracts,
      });

      const res = await executeSmartAccountCall({
        contractId: call.contractId,
        method: call.method,
        args: call.args,
        ruleId: effectiveMldsaRuleId,
        signerType: "mldsa",
        mldsaKeypairOverride: mldsaKeypair,
        cpuLeeway: 2_000_000,
        txLabel: `Post-Quantum ML-DSA-65 Transfer (${pqAmountUsdc} Circle USDC)`,
        txCategory: "recovery",
      });

      setLastPqTransfer({
        txHash: res.hash,
        explorerUrl: res.explorerUrl,
        recipient: target,
        amountUsdc: fromStroops(stroops, 7),
        ruleId: effectiveMldsaRuleId,
        sponsorMode: res.sponsorMode,
      });

      setNotice({
        tone: "success",
        title: "Post-Quantum Authorized Circle USDC Transfer Confirmed!",
        message: `Authorized exclusively by a 3,309-byte FIPS-204 ML-DSA-65 signature (context "meridian-mldsa-v1") verified natively on Soroban Protocol 30 (CAP-87).`,
        txHash: res.hash,
        explorerUrl: res.explorerUrl,
      });
    } catch (err) {
      setNotice({
        tone: "error",
        title: "ML-DSA-65 transfer failed",
        message:
          err instanceof Error
            ? err.message
            : "Post-quantum authorized transfer failed.",
      });
    } finally {
      setSendingPqTx(false);
    }
  };

  const handleCreatePasskey = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasskeyBusy("create");
    setNotice(null);
    try {
      const { account, deployTxHash, fundResult, fundWarning } =
        await createPasskeyAccount(passkeyName.trim() || "meridian-owner");
      setNotice({
        tone: fundWarning ? "warning" : "success",
        title: fundWarning
          ? "WebAuthn Passkey Smart Account Deployed (Funding Pending)"
          : "WebAuthn Passkey Smart Account Deployed & Funded",
        message: fundWarning
          ? `Your Passkey Smart Account (${account.contractId.slice(0, 8)}...) is live and your previous account stays saved in the Account Switcher. Auto-funding warning: ${fundWarning} — click +15 USDC below to fund.`
          : `Your hardware-backed Passkey Smart Account (${account.contractId.slice(0, 8)}...) is live on Stellar Testnet and auto-funded with ${fundResult?.usdcAmount ?? "15"} Testnet USDC. Your previous account remains saved in the topbar Account Switcher.`,
        txHash: deployTxHash,
      });
    } catch (err) {
      setNotice({
        tone: "warning",
        title: "Passkey creation was not completed",
        message:
          err instanceof Error
            ? err.message
            : "WebAuthn prompt cancelled or unavailable in this browser.",
      });
    } finally {
      setPasskeyBusy(null);
    }
  };

  const handleFundPasskeyAccount = async () => {
    setPasskeyBusy("fund");
    setNotice(null);
    try {
      const res = await fundActiveAccount("15");
      setNotice({
        tone: "success",
        title: `Funded ${res.usdcAmount} Testnet Circle USDC`,
        message: `Added ${res.usdcAmount} real Circle Testnet USDC to your active Passkey Smart Account.`,
        txHash: res.transferTx,
        explorerUrl: res.explorerUrls.transfer,
      });
    } catch (err) {
      setNotice({
        tone: "error",
        title: "Testnet USDC funding failed",
        message:
          err instanceof Error
            ? err.message
            : "Could not fund Passkey Smart Account via /api/faucet/fund-account.",
      });
    } finally {
      setPasskeyBusy(null);
    }
  };

  const handleConnectPasskey = async () => {
    setPasskeyBusy("connect");
    setNotice(null);
    try {
      const connected = await connectPasskeyAccount();
      if (connected) {
        setNotice({
          tone: "success",
          title: "Passkey Smart Account Connected",
          message: `Reconnected to ${connected.contractId.slice(0, 8)}... using your browser Passkey.`,
        });
      } else {
        setNotice({
          tone: "info",
          title: "No existing Passkey selected",
          message:
            "Create a new Passkey Smart Account or continue using your Testnet Smart Account.",
        });
      }
    } catch (err) {
      setNotice({
        tone: "warning",
        title: "Passkey connection unavailable",
        message:
          err instanceof Error ? err.message : "Could not connect Passkey.",
      });
    } finally {
      setPasskeyBusy(null);
    }
  };

  const handleConnectVarial = async () => {
    setVarialBusy(true);
    try {
      await connectVarial();
    } finally {
      setVarialBusy(false);
    }
  };

  const rules = summary?.smartAccount.rules ?? [];
  const { currentRules, historicalRulesCount } = useMemo(() => {
    const pqRules = rules.filter((r) => r.category === "pq_recovery" && r.active);
    const primaryPqRuleId =
      matchedOnChainPqRule?.id ??
      (pqRules.length > 0
        ? pqRules.reduce((max, r) => (r.id > max ? r.id : max), pqRules[0].id)
        : null);

    const visible = rules.filter((r) => {
      if (r.category === "pq_recovery") {
        return r.active && r.id === primaryPqRuleId;
      }
      return r.active || r.policyStatusUnknown;
    });

    return {
      currentRules: visible,
      historicalRulesCount: Math.max(0, rules.length - visible.length),
    };
  }, [rules, matchedOnChainPqRule?.id]);

  const displayedRules =
    ruleView === "all" || historicalRulesCount === 0 ? rules : currentRules;

  const activeUsdcBalanceRaw = BigInt(summary?.balances.USDC.raw ?? "0");
  const showPasskeyTopUp = Boolean(
    activeAccount?.mode === "passkey" &&
      summary &&
      activeUsdcBalanceRaw === 0n
  );

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Security · Protocol 30 CAP-87 Post-Quantum Recovery"
        title="Signers, Passkeys & ML-DSA-65 Recovery"
        subtitle="Manage your Smart Account signers, hardware Passkeys, optional Varial Wallet detection, and live NIST FIPS-204 ML-DSA-65 post-quantum recovery transfers."
        badge={
          summary?.smartAccount.hasPqRecoverySigner ? (
            <StatusBadge variant="emerald" dot>
              ML-DSA-65 Recovery Armed
            </StatusBadge>
          ) : (
            <StatusBadge variant="indigo" dot>
              CAP-87 Native Verification
            </StatusBadge>
          )
        }
        actions={
          activeAccount ? (
            <Button
              variant="outline"
              size="sm"
              loading={summaryLoading}
              icon={<RefreshCw className="h-3.5 w-3.5" />}
              onClick={() => void refreshSummary(activeAccount.contractId)}
            >
              Refresh Rules
            </Button>
          ) : null
        }
      />

      {!canSign ? (
        <SmartAccountRequiredBanner
          featureName="Post-Quantum ML-DSA-65 Recovery"
          onCreateAndFund={handleCreateAndFund}
          busy={accountActionBusy}
          readOnlyMode={activeAccount?.mode === "inspect"}
        />
      ) : null}

      {notice ? (
        <AlertBanner
          tone={notice.tone}
          title={notice.title}
          onDismiss={() => setNotice(null)}
          action={
            notice.txHash ? (
              <TxHashLink
                hash={notice.txHash}
                explorerUrl={notice.explorerUrl}
                label="Testnet Tx"
              />
            ) : undefined
          }
        >
          {notice.message}
        </AlertBanner>
      ) : null}

      {/* Section 1: Protocol 30 CAP-87 ML-DSA-65 Post-Quantum Recovery Card */}
      <Card
        title="Quantum-Resistant Recovery (ML-DSA-65)"
        subtitle="Generate a NIST FIPS-204 ML-DSA-65 keypair in your browser, activate it on your Smart Account, and authorize a live Circle USDC transfer exclusively with ML-DSA-65."
        headerAction={
          <AddressPill
            label="Verifier"
            address={contracts.mldsaVerifierId}
            explorerUrl={contractExplorerUrl(contracts.mldsaVerifierId)}
          />
        }
      >
        <div className="space-y-6">
          {/* Step 1: Generate Real FIPS-204 Keypair */}
          <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/60 p-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-slate-900">
                  Step 1 · Generate Post-Quantum Keypair (ML-DSA-65)
                </h3>
                <p className="text-xs text-slate-500">
                  Generates a real NIST FIPS-204 ML-DSA-65 keypair locally in your browser
                  (1,952-byte public key · 3,309-byte signature · context{" "}
                  <code className="text-slate-700">
                    &ldquo;{new TextDecoder().decode(MLDSA_CONTEXT)}&rdquo;
                  </code>
                  ).
                </p>
              </div>
              <Button
                variant={mldsaKeypair ? "outline" : "primary"}
                size="sm"
                icon={<Cpu className="h-3.5 w-3.5" />}
                onClick={handleGenerateMlDsaKeypair}
              >
                {mldsaKeypair ? "Regenerate Keypair" : "Generate ML-DSA-65 Keypair"}
              </Button>
            </div>

            {mldsaKeypair ? (
              <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-3.5 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge variant="indigo">NIST FIPS-204 ML-DSA-65</StatusBadge>
                  <StatusBadge variant="neutral">
                    Public Key: {mldsaKeypair.publicKeyBytes.toLocaleString()} bytes
                  </StatusBadge>
                  <StatusBadge variant="neutral">
                    Signature: {mldsaKeypair.signatureBytes.toLocaleString()} bytes
                  </StatusBadge>
                  <StatusBadge variant="neutral">
                    On-Chain Commitment: 32 bytes (sha256)
                  </StatusBadge>
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-slate-500">
                      32-Byte On-Chain Key Commitment — sha256(public_key)
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        void handleCopy("keyHash", mldsaKeypair.keyHashHex)
                      }
                      className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                    >
                      {copiedField === "keyHash" ? (
                        <>
                          <Check className="h-3 w-3 text-emerald-600" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" />
                          <span>Copy Hex</span>
                        </>
                      )}
                    </button>
                  </div>
                  <p className="mono-num break-all rounded-md bg-slate-50 px-2.5 py-2 text-[11px] text-slate-800">
                    0x{mldsaKeypair.keyHashHex}
                  </p>
                </div>

                <details>
                  <summary className="cursor-pointer font-medium text-[#1E3A8A] hover:underline">
                    Inspect 1,952-byte ML-DSA-65 public key (3,904 hex chars)
                  </summary>
                  <pre className="meridian-scroll mt-2 max-h-32 overflow-x-auto rounded-lg bg-slate-900 p-2.5 text-[11px] break-all whitespace-pre-wrap text-slate-200">
                    {mldsaKeypair.publicKeyHex}
                  </pre>
                </details>
              </div>
            ) : null}
          </div>

          {/* Step 2: Activate Quantum-Resistant Recovery */}
          <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold text-slate-900">
                  Step 2 · Activate Quantum-Resistant Recovery
                </h3>
                {isLocalKeyRegisteredOnChain ? (
                  <StatusBadge variant="emerald" dot>
                    Registered on Rule #{effectiveMldsaRuleId}
                  </StatusBadge>
                ) : null}
              </div>
              <p className="text-xs leading-relaxed text-slate-500">
                Registers your 32-byte ML-DSA-65 public-key commitment on your Smart
                Account gaslessly so future recovery transfers are verified natively
                on Stellar Protocol 30.{" "}
                <Link
                  to="/docs"
                  className="font-medium text-[#1E3A8A] hover:underline"
                >
                  Deep ML-DSA-65 specs in Docs →
                </Link>
              </p>
            </div>
            <Button
              variant={isLocalKeyRegisteredOnChain ? "outline" : "primary"}
              size="sm"
              loading={registeringPq}
              disabled={!canSign || !mldsaKeypair || isLocalKeyRegisteredOnChain}
              icon={<KeyRound className="h-3.5 w-3.5" />}
              onClick={() => void handleRegisterPqRule()}
            >
              {isLocalKeyRegisteredOnChain
                ? `Activated (Rule #${effectiveMldsaRuleId})`
                : "Activate Recovery Key"}
            </Button>
          </div>

          {/* Step 3: Test Post-Quantum USDC Transfer */}
          <form
            onSubmit={handleExecutePqTransfer}
            className="space-y-4 rounded-xl border border-indigo-200/80 bg-indigo-50/30 p-4"
          >
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-slate-900">
                Step 3 · Test Post-Quantum USDC Transfer
              </h3>
              <p className="text-xs leading-relaxed text-slate-600">
                Signs a live Circle USDC transfer from your Smart Account{" "}
                <strong>exclusively</strong> with your ML-DSA-65 recovery key (no
                Ed25519 or Passkey signatures attached).
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3.5 md:grid-cols-12">
              <div className="min-w-0 md:col-span-8">
                <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor="pq-recipient"
                    className="text-xs font-medium text-slate-700"
                  >
                    USDC Recipient Address (G... or C...)
                  </label>
                  <Button
                    variant="outline"
                    size="sm"
                    loading={creatingRecipient}
                    icon={<UserPlus className="h-3.5 w-3.5" />}
                    onClick={() => void handleCreateRecipient()}
                  >
                    Create Testnet Recipient
                  </Button>
                </div>
                <input
                  id="pq-recipient"
                  type="text"
                  value={pqRecipient}
                  onChange={(e) => setPqRecipient(e.target.value)}
                  placeholder="G... or C... with Circle Testnet USDC trustline"
                  className="mono-num w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#1E3A8A] sm:text-sm"
                />
              </div>

              <div className="min-w-0 md:col-span-4">
                <label
                  htmlFor="pq-amount"
                  className="mb-1.5 block text-xs font-medium text-slate-700"
                >
                  Amount (Circle USDC)
                </label>
                <input
                  id="pq-amount"
                  type="text"
                  inputMode="decimal"
                  value={pqAmountUsdc}
                  onChange={(e) => setPqAmountUsdc(e.target.value)}
                  placeholder="0.25"
                  className="mono-num w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-[#1E3A8A]"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-xs text-slate-500">
                {effectiveMldsaRuleId !== null
                  ? `Will authorize via Context Rule #${effectiveMldsaRuleId} using ML-DSA-65.`
                  : "Complete Step 1 and Step 2 first to arm ML-DSA-65 signing."}
              </span>
              <Button
                type="submit"
                variant="emerald"
                className="w-full max-w-full sm:w-auto"
                loading={sendingPqTx}
                disabled={
                  !canSign ||
                  !mldsaKeypair ||
                  effectiveMldsaRuleId === null ||
                  !isLocalKeyRegisteredOnChain
                }
                icon={<Send className="h-4 w-4" />}
              >
                Sign ML-DSA-65 & Send USDC
              </Button>
            </div>

            {lastPqTransfer ? (
              <div className="space-y-2 rounded-xl border border-emerald-300 bg-emerald-50 p-3.5 text-xs text-emerald-950">
                <div className="flex items-center gap-2 font-semibold text-emerald-900">
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                  <span>
                    Confirmed On-Chain: {lastPqTransfer.amountUsdc} Circle USDC
                    Transferred via ML-DSA-65 Only
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <TxHashLink
                    hash={lastPqTransfer.txHash}
                    explorerUrl={lastPqTransfer.explorerUrl}
                    label="Post-Quantum Tx"
                  />
                  <AddressPill
                    label="Recipient"
                    address={lastPqTransfer.recipient}
                    explorerUrl={accountExplorerUrl(lastPqTransfer.recipient)}
                  />
                  <StatusBadge variant="emerald">
                    Rule #{lastPqTransfer.ruleId} · {lastPqTransfer.sponsorMode}
                  </StatusBadge>
                </div>
              </div>
            ) : null}
          </form>
        </div>
      </Card>

      {/* Section 2: Smart Account Context Rules & Signers */}
      <Card
        title="Smart Account Signers & Rules"
        subtitle="Live context rules, authorized signers, and spending policies configured on your Smart Account."
        headerAction={
          summary ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {historicalRulesCount > 0 ? (
                <div
                  role="tablist"
                  aria-label="Rule visibility filter"
                  className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-[11px] font-medium"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={ruleView === "current"}
                    onClick={() => setRuleView("current")}
                    className={`rounded-md px-2 py-0.5 transition-colors ${
                      ruleView === "current"
                        ? "bg-white text-slate-900 shadow-xs"
                        : "text-slate-500 hover:text-slate-800"
                    }`}
                  >
                    Current ({currentRules.length})
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={ruleView === "all"}
                    onClick={() => setRuleView("all")}
                    className={`rounded-md px-2 py-0.5 transition-colors ${
                      ruleView === "all"
                        ? "bg-white text-slate-900 shadow-xs"
                        : "text-slate-500 hover:text-slate-800"
                    }`}
                  >
                    All On-Chain ({rules.length})
                  </button>
                </div>
              ) : (
                <StatusBadge variant="neutral">
                  {summary.smartAccount.activeContextRulesCount ??
                    summary.smartAccount.rules.filter((r) => r.active).length}{" "}
                  Active / {summary.smartAccount.contextRulesCount} Rule(s)
                </StatusBadge>
              )}
              {summary.smartAccount.hasPasskeySigner ? (
                <StatusBadge variant="emerald">Passkey</StatusBadge>
              ) : null}
              {summary.smartAccount.hasPqRecoverySigner ? (
                <StatusBadge variant="indigo">ML-DSA-65</StatusBadge>
              ) : null}
              {summary.smartAccount.hasAgentSessionRule ? (
                <StatusBadge
                  variant={
                    summary.smartAccount.agentPolicyStatus === "active"
                      ? "indigo"
                      : "amber"
                  }
                >
                  {summary.smartAccount.agentPolicyStatus === "revoked"
                    ? "Agent Policy: Revoked"
                    : summary.smartAccount.agentPolicyStatus === "expired"
                      ? "Agent Policy: Expired"
                      : summary.smartAccount.agentPolicyStatus === "unknown"
                        ? "Agent Policy: Status Unavailable"
                        : "Agent Policy: Active"}
                </StatusBadge>
              ) : null}
            </div>
          ) : null
        }
      >
        {!activeAccount ? (
          <EmptyState
            icon={<Shield className="h-5 w-5" />}
            title="No Smart Account Active"
            description="Create a gasless Smart Account above (or deploy a WebAuthn Passkey account below) to inspect live on-chain context rules and signers."
          />
        ) : summaryLoading && !summary ? (
          <div className="flex items-center justify-center gap-3 py-10 text-sm text-slate-500">
            <Spinner size="md" />
            <span>Introspecting OpenZeppelin v0.8.0 Smart Account rules...</span>
          </div>
        ) : rules.length === 0 ? (
          <EmptyState
            icon={<Lock className="h-5 w-5" />}
            title="No context rules returned"
            description="This address does not expose OpenZeppelin v0.8.0 Smart Account context rules."
          />
        ) : (
          <div className="space-y-3">
            {displayedRules.map((rule) => (
              <div
                key={rule.id}
                className="min-w-0 rounded-xl border border-slate-200 bg-slate-50/50 p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="mono-num rounded-md bg-white px-2 py-0.5 text-xs font-semibold text-slate-800 border border-slate-200">
                      Rule #{rule.id}
                    </span>
                    <span className="text-sm font-semibold text-slate-900">
                      {rule.name || "Unnamed Rule"}
                    </span>
                    {ruleCategoryBadge(rule.category)}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge
                      variant={
                        rule.policyStatusUnknown
                          ? "amber"
                          : rule.active
                            ? "emerald"
                            : rule.expired
                              ? "amber"
                              : "rose"
                      }
                      dot
                    >
                      {rule.policyStatusUnknown
                        ? "Status Unavailable"
                        : rule.active
                          ? "Active"
                          : rule.expired
                            ? "Expired"
                            : "Revoked"}
                    </StatusBadge>
                    <span className="mono-num text-xs text-slate-500">
                      Scope:{" "}
                      <strong className="text-slate-700">
                        {rule.contextType.kind}
                        {rule.contextType.targetLabel
                          ? ` (${rule.contextType.targetLabel})`
                          : ""}
                      </strong>
                    </span>
                  </div>
                </div>

                <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
                  {/* Signers list */}
                  <div className="min-w-0 space-y-1.5">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      Authorized Signers ({rule.signers.length})
                    </p>
                    {rule.signers.map((signer, idx) => (
                      <div
                        key={`${rule.id}-signer-${idx}`}
                        className="flex flex-col gap-1.5 rounded-lg border border-slate-200 bg-white p-2.5 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <span className="font-medium text-slate-800">
                            {signer.label || signer.kind}
                          </span>
                          {signer.keyDataLength ? (
                            <span className="mono-num text-[11px] text-slate-500">
                              {signer.keyDataLength} bytes
                            </span>
                          ) : null}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {signer.verifier ? (
                            <AddressPill
                              label="Verifier"
                              address={signer.verifier}
                              explorerUrl={signer.verifierExplorerUrl}
                            />
                          ) : null}
                          {signer.address ? (
                            <AddressPill
                              label="Delegated"
                              address={signer.address}
                              explorerUrl={signer.addressExplorerUrl}
                            />
                          ) : null}
                        </div>
                        {signer.keyDataHex ? (
                          <p className="mono-num truncate text-[11px] text-slate-500" title={signer.keyDataHex}>
                            Key Data: 0x{truncateMiddle(signer.keyDataHex, 10, 8)}
                          </p>
                        ) : null}
                      </div>
                    ))}
                  </div>

                  {/* Policies & Expiry */}
                  <div className="min-w-0 space-y-1.5">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      Attached Policies & Expiry
                    </p>
                    <div className="space-y-2 rounded-lg border border-slate-200 bg-white p-2.5 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-500">Valid Until Ledger</span>
                        <span className="mono-num font-medium text-slate-800">
                          {rule.validUntil
                            ? rule.validUntil.toLocaleString()
                            : "No expiry (Permanent)"}
                        </span>
                      </div>
                      {rule.policies.length > 0 ? (
                        <div className="space-y-1.5 border-t border-slate-100 pt-2">
                          {rule.policies.map((pol, idx) => (
                            <div
                              key={`${rule.id}-pol-${idx}`}
                              className="flex flex-wrap items-center justify-between gap-2"
                            >
                              <span className="font-medium text-slate-700">
                                {pol.label}
                              </span>
                              <AddressPill
                                address={pol.contract}
                                explorerUrl={pol.explorerUrl}
                              />
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="border-t border-slate-100 pt-2 text-slate-500">
                          No spending policy attached (owner / recovery privilege).
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            ))}
            {historicalRulesCount > 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-xs text-slate-600">
                <span>
                  {ruleView === "current"
                    ? `Hiding ${historicalRulesCount} revoked, expired, or prior rotated on-chain rule${historicalRulesCount === 1 ? "" : "s"} for readability.`
                    : `Showing all ${rules.length} on-chain context rules (${historicalRulesCount} historical / revoked).`}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setRuleView((prev) => (prev === "current" ? "all" : "current"))
                  }
                  className="font-semibold text-[#1E3A8A] hover:underline"
                >
                  {ruleView === "current"
                    ? `Show all ${rules.length} on-chain rules`
                    : "Show current rules only"}
                </button>
              </div>
            ) : null}
          </div>
        )}
      </Card>

      <SectionDivider label="Passkeys & External Wallets" />

      {/* Section 3: Passkey & External Wallet Cards */}
      <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
        {/* WebAuthn Passkey Smart Account */}
        <Card
          title="WebAuthn Passkey Smart Account (Optional)"
          subtitle="Hardware-backed secp256r1 passkey (TouchID / FaceID / Windows Hello) deployed gaslessly via /api/relayer."
          headerAction={
            <StatusBadge
              variant={webAuthnSupported ? "emerald" : "amber"}
              dot
            >
              {webAuthnSupported ? "WebAuthn Ready" : "Browser Unsupported"}
            </StatusBadge>
          }
        >
          <form onSubmit={handleCreatePasskey} className="space-y-4">
            <div className="rounded-lg border border-indigo-200/80 bg-indigo-50/50 p-3 text-xs leading-relaxed text-slate-700">
              <strong className="font-semibold text-slate-900">
                Non-displacing &amp; Auto-Funded:
              </strong>{" "}
              Creating a Passkey Smart Account keeps your existing account saved in the
              topbar <strong>Account Switcher</strong> so you are never stranded, and
              auto-funds the new Passkey account with <strong>15 Testnet USDC</strong>.
            </div>

            <div className="min-w-0">
              <label
                htmlFor="passkey-username"
                className="mb-1.5 block text-xs font-medium text-slate-700"
              >
                Passkey Account Label
              </label>
              <input
                id="passkey-username"
                type="text"
                value={passkeyName}
                onChange={(e) => setPasskeyName(e.target.value)}
                placeholder="meridian-owner"
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-[#1E3A8A]"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <Button
                type="submit"
                variant="primary"
                size="sm"
                loading={passkeyBusy === "create"}
                disabled={!webAuthnSupported || passkeyBusy !== null}
                icon={<Fingerprint className="h-3.5 w-3.5" />}
              >
                Create Passkey Smart Account
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                loading={passkeyBusy === "connect"}
                disabled={!webAuthnSupported || passkeyBusy !== null}
                icon={<ShieldCheck className="h-3.5 w-3.5" />}
                onClick={() => void handleConnectPasskey()}
              >
                Connect Existing Passkey
              </Button>
              {showPasskeyTopUp ? (
                <Button
                  type="button"
                  variant="emerald"
                  size="sm"
                  loading={passkeyBusy === "fund"}
                  disabled={passkeyBusy !== null || accountActionBusy}
                  icon={<Coins className="h-3.5 w-3.5" />}
                  onClick={() => void handleFundPasskeyAccount()}
                >
                  +15 USDC
                </Button>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1 text-xs text-slate-500">
              <span>OZ WebAuthn Verifier:</span>
              <AddressPill
                address={contracts.ozWebauthnVerifier}
                explorerUrl={contractExplorerUrl(contracts.ozWebauthnVerifier)}
              />
            </div>
          </form>
        </Card>

        {/* Varial / Freighter External Wallet */}
        <Card
          title="Varial Wallet (@stellar/varial-sdk)"
          subtitle="Optional browser extension detection & public-key read only (not browser transaction signing)."
          headerAction={
            <StatusBadge
              variant={
                varialWallet.connected
                  ? "emerald"
                  : varialWallet.installed
                    ? "indigo"
                    : "neutral"
              }
              dot
            >
              {varialWallet.connected
                ? "Connected"
                : varialWallet.installed
                  ? "Extension Detected"
                  : "Not Installed"}
            </StatusBadge>
          }
        >
          <div className="space-y-4">
            <p className="text-xs leading-relaxed text-slate-600">
              {varialWallet.message}
            </p>

            {varialWallet.connected && varialWallet.publicKey ? (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 p-3 text-xs">
                <AddressPill
                  label="Varial Key"
                  address={varialWallet.publicKey}
                  explorerUrl={accountExplorerUrl(varialWallet.publicKey)}
                />
                {varialWallet.network ? (
                  <StatusBadge variant="emerald">
                    {varialWallet.network}
                  </StatusBadge>
                ) : null}
              </div>
            ) : null}

            <div className="flex flex-wrap items-center gap-2.5">
              <Button
                variant="outline"
                size="sm"
                loading={varialBusy}
                icon={<Wallet className="h-3.5 w-3.5" />}
                onClick={() => void handleConnectVarial()}
              >
                {varialWallet.connected
                  ? "Reconnect Varial Wallet"
                  : "Detect & Read Varial Public Key"}
              </Button>
            </div>

            <p className="text-[11px] leading-relaxed text-slate-500">
              Varial Wallet support is strictly optional extension detection and public-key
              read only (no browser transaction signing). Default Gasless Testnet Ed25519 and
              optional Passkey Smart Accounts sign natively in-browser.
            </p>
          </div>
        </Card>
      </div>
    </div>
  );
}

export default RecoveryPage;
