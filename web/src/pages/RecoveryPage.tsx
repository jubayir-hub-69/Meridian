import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { StrKey } from "@stellar/stellar-sdk";
import {
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  Coins,
  Copy,
  Fingerprint,
  KeyRound,
  Lock,
  RefreshCw,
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
  ActionToast,
  AddressPill,
  Button,
  Card,
  DetailRow,
  Disclosure,
  EmptyState,
  Expander,
  PageHeader,
  Segmented,
  SkeletonRows,
  SmartAccountRequiredBanner,
  Spinner,
  StatusBadge,
  TxHashLink,
  cx,
  truncateMiddle,
  useCopy,
  type ActionNotice,
} from "../components/UiPrimitives";

function Step({
  number,
  title,
  description,
  done,
  active,
  last = false,
  children,
}: {
  number: number;
  title: string;
  description: ReactNode;
  done: boolean;
  active: boolean;
  last?: boolean;
  children?: ReactNode;
}) {
  return (
    <li className="relative flex gap-4">
      {!last ? (
        <span
          aria-hidden="true"
          className={cx(
            "absolute top-9 bottom-1 left-[15px] w-px transition-colors duration-500",
            done ? "bg-ok" : "bg-line"
          )}
        />
      ) : null}
      <span
        className={cx(
          "flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[13px] font-semibold transition-colors duration-300",
          done ? "bg-ok-soft text-ok" : active ? "bg-primary text-white" : "bg-sunken text-subtle"
        )}
      >
        {done ? <Check className="h-4 w-4 animate-pop" /> : number}
      </span>
      <div className={cx("min-w-0 flex-1", !last && "pb-7")}>
        <p className={cx("pt-1 text-sm font-semibold", active || done ? "text-ink" : "text-subtle")}>
          {title}
        </p>
        <p className="mt-0.5 text-[13px] leading-relaxed text-subtle">{description}</p>
        {children}
      </div>
    </li>
  );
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
  const { copied, copy } = useCopy();
  const [openRuleId, setOpenRuleId] = useState<number | null>(null);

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
  const [passkeyStatus, setPasskeyStatus] = useState<string | null>(null);
  const [varialBusy, setVarialBusy] = useState<boolean>(false);
  const [varialCheckedAt, setVarialCheckedAt] = useState<string | null>(null);
  const [ruleView, setRuleView] = useState<"active" | "all">("active");

  const [notice, setNotice] = useState<ActionNotice | null>(null);
  const noticeAccountRef = useRef<string | null>(activeAccount?.contractId ?? null);

  const webAuthnSupported = useMemo(() => isWebAuthnSupported(), []);
  const mldsaKeypair = activeAccount?.mldsaKeypair ?? ephemeralMlDsa;

  // Always refresh live on-chain signer & policy statuses when entering /recovery,
  // and clear stale notices/receipts whenever the user switches or disconnects accounts.
  useEffect(() => {
    const currId = activeAccount?.contractId ?? null;
    if (noticeAccountRef.current !== currId) {
      setNotice(null);
      setPasskeyStatus(null);
      setLastPqTransfer(null);
      noticeAccountRef.current = currId;
    }
    if (currId) {
      void refreshSummary(currId);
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

  const handleCreateAndFund = async () => {
    setNotice(null);
    try {
      const { account, deployTxHash } = await createFreshAccount({
        fundUsdc: "15",
      });
      noticeAccountRef.current = account.contractId;
      if (ephemeralMlDsa) {
        updateActiveAccount({ mldsaKeypair: ephemeralMlDsa });
      }
      setNotice({
        tone: "success",
        title: "Smart Account deployed & funded (15 USDC)",
        message: `Account ${account.contractId.slice(0, 8)}... is live on Stellar Testnet.`,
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
    setPasskeyStatus("Waiting for your browser/device Passkey creation prompt...");
    setNotice(null);
    try {
      const { account, deployTxHash, fundResult, fundWarning } =
        await createPasskeyAccount(passkeyName.trim() || "meridian-owner");
      noticeAccountRef.current = account.contractId;
      setNotice({
        tone: fundWarning ? "warning" : "success",
        title: fundWarning
          ? "Passkey Smart Account Deployed (Funding Pending)"
          : "Passkey Smart Account Deployed & Funded",
        message: fundWarning
          ? `Account ${account.contractId.slice(0, 8)}... is live. ${fundWarning}`
          : `Account ${account.contractId.slice(0, 8)}... deployed and funded with ${fundResult?.usdcAmount ?? "15"} Testnet USDC.`,
        txHash: deployTxHash,
      });
    } catch (err) {
      setNotice({
        tone: "warning",
        title: "Passkey creation not completed",
        message:
          err instanceof Error
            ? err.message
            : "WebAuthn prompt cancelled or unavailable in this browser.",
      });
    } finally {
      setPasskeyStatus(null);
      setPasskeyBusy(null);
    }
  };

  const handleFundPasskeyAccount = async () => {
    setPasskeyBusy("fund");
    setNotice(null);
    try {
      const res = await fundActiveAccount("15");
      noticeAccountRef.current = activeAccount?.contractId ?? null;
      setNotice({
        tone: "success",
        title: `Funded ${res.usdcAmount} Testnet Circle USDC`,
        message: `Added ${res.usdcAmount} Circle Testnet USDC to your active Passkey Smart Account.`,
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
    setPasskeyStatus(
      "Waiting for your browser/device biometric or PIN Passkey verification..."
    );
    setNotice(null);
    try {
      const connected = await connectPasskeyAccount();
      if (connected) {
        noticeAccountRef.current = connected.contractId;
        setNotice({
          tone: "success",
          title: "Passkey Verified & Connected",
          message: `Verified WebAuthn assertion and connected ${connected.contractId.slice(0, 8)}....`,
        });
      } else {
        setNotice({
          tone: "warning",
          title: "No Passkey selected",
          message:
            "No Passkey was returned by the authenticator dialog. Select a saved Passkey or create a new one.",
        });
      }
    } catch (err) {
      setNotice({
        tone: "error",
        title: "Passkey verification failed",
        message:
          err instanceof Error ? err.message : "Could not verify Passkey.",
      });
    } finally {
      setPasskeyStatus(null);
      setPasskeyBusy(null);
    }
  };

  const handleConnectVarial = async () => {
    setVarialBusy(true);
    try {
      await connectVarial();
      setVarialCheckedAt(new Date().toLocaleTimeString());
    } finally {
      setVarialBusy(false);
    }
  };

  const rules = summary?.smartAccount.rules ?? [];
  // Security invariant: NEVER hide active on-chain signers (including all active permanent PQ rules).
  // `activeRules` matches Overview's `activeContextRulesCount` exactly; only revoked/expired rules collapse.
  const { activeRules, inactiveRulesCount } = useMemo(() => {
    const visible = rules.filter((r) => r.active || r.policyStatusUnknown);
    return {
      activeRules: visible,
      inactiveRulesCount: Math.max(0, rules.length - visible.length),
    };
  }, [rules]);

  const displayedRules =
    ruleView === "all" || inactiveRulesCount === 0 ? rules : activeRules;

  const activeUsdcBalanceRaw = BigInt(summary?.balances.USDC.raw ?? "0");
  const showPasskeyTopUp = Boolean(
    activeAccount?.mode === "passkey" &&
      summary &&
      activeUsdcBalanceRaw === 0n
  );

  const step1Done = Boolean(mldsaKeypair);
  const step2Done = step1Done && isLocalKeyRegisteredOnChain;
  const step3Done = Boolean(lastPqTransfer);

  return (
    <div className="space-y-5">
      <PageHeader
        title="Security"
        subtitle="Choose who can move your money, and add a second key that quantum computers can't forge."
        badge={
          summary?.smartAccount.hasPqRecoverySigner ? (
            <StatusBadge variant="emerald" dot>
              Quantum-safe key added
            </StatusBadge>
          ) : null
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
              Refresh
            </Button>
          ) : null
        }
      />

      {!canSign ? (
        <SmartAccountRequiredBanner
          featureName="a quantum-safe key"
          onCreateAndFund={handleCreateAndFund}
          busy={accountActionBusy}
          readOnlyMode={activeAccount?.mode === "inspect"}
        />
      ) : null}

      <ActionToast notice={notice} onDismiss={() => setNotice(null)} />

      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-12">
        <div className="min-w-0 lg:col-span-7">
          <Card title="Quantum-safe key" subtitle="ML-DSA-65, a NIST post-quantum signature.">
            <ol className="pt-1">
              <Step
                number={1}
                title="Create the key"
                description="Generated in your browser. It stays here."
                done={step1Done}
                active={!step1Done}
              >
                <Button
                  variant={mldsaKeypair ? "outline" : "primary"}
                  size="sm"
                  className="mt-3"
                  icon={<KeyRound className="h-3.5 w-3.5" />}
                  onClick={handleGenerateMlDsaKeypair}
                >
                  {mldsaKeypair ? "Make a new key" : "Create key"}
                </Button>
                {mldsaKeypair ? (
                  <details className="mt-3 animate-rise">
                    <summary className="text-[13px] font-medium text-muted hover:text-ink">
                      Key details
                    </summary>
                    <div className="mt-2 space-y-2 rounded-xl bg-sunken p-3 text-xs">
                      <p className="text-subtle">
                        Public key {mldsaKeypair.publicKeyBytes.toLocaleString()} B · signature{" "}
                        {mldsaKeypair.signatureBytes.toLocaleString()} B · context “
                        {new TextDecoder().decode(MLDSA_CONTEXT)}”
                      </p>
                      <div className="flex items-start gap-2">
                        <p className="mono-num min-w-0 flex-1 break-all text-ink">
                          0x{mldsaKeypair.keyHashHex}
                        </p>
                        <Button
                          variant="outline"
                          size="sm"
                          icon={
                            copied === "keyHash" ? (
                              <Check className="h-3.5 w-3.5 animate-pop text-ok" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )
                          }
                          onClick={() => void copy(mldsaKeypair.keyHashHex, "keyHash")}
                        >
                          {copied === "keyHash" ? "Copied" : "Copy"}
                        </Button>
                      </div>
                      <p className="text-subtle">sha256 of the public key, stored on-chain.</p>
                      <details>
                        <summary className="font-medium text-muted">Full public key</summary>
                        <pre className="meridian-scroll mt-2 max-h-32 overflow-auto break-all whitespace-pre-wrap text-[11px] text-muted">
                          {mldsaKeypair.publicKeyHex}
                        </pre>
                      </details>
                    </div>
                  </details>
                ) : null}
              </Step>

              <Step
                number={2}
                title="Register the key"
                description={
                  step2Done
                    ? `Registered on rule #${effectiveMldsaRuleId}.`
                    : "Adds the key to your account. No fee."
                }
                done={step2Done}
                active={step1Done && !step2Done}
              >
                {!step2Done ? (
                  <Button
                    size="sm"
                    className="mt-3"
                    loading={registeringPq}
                    disabled={!canSign || !mldsaKeypair}
                    onClick={() => void handleRegisterPqRule()}
                  >
                    Turn on
                  </Button>
                ) : null}
              </Step>

              <Step
                number={3}
                title="Send a test payment with it"
                description="Signed only by the quantum-safe key."
                done={step3Done}
                active={step2Done && !step3Done}
                last
              >
                <Expander open={step2Done}>
                  <form onSubmit={handleExecutePqTransfer} className="space-y-3 pt-3">
                    <div>
                      <label htmlFor="pq-recipient" className="field-label">
                        To
                      </label>
                      <input
                        id="pq-recipient"
                        type="text"
                        value={pqRecipient}
                        onChange={(e) => setPqRecipient(e.target.value)}
                        placeholder="G… or C… address that accepts USDC"
                        className="field mono-num"
                      />
                      <Button
                        variant="ghost"
                        size="sm"
                        className="mt-1.5 -ml-3"
                        loading={creatingRecipient}
                        icon={<UserPlus className="h-3.5 w-3.5" />}
                        onClick={() => void handleCreateRecipient()}
                      >
                        Create a test recipient
                      </Button>
                    </div>
                    <div className="flex items-end gap-2">
                      <div className="w-32">
                        <label htmlFor="pq-amount" className="field-label">
                          USDC
                        </label>
                        <input
                          id="pq-amount"
                          type="text"
                          inputMode="decimal"
                          value={pqAmountUsdc}
                          onChange={(e) => setPqAmountUsdc(e.target.value)}
                          placeholder="0.25"
                          className="field mono-num"
                        />
                      </div>
                      <Button
                        type="submit"
                        loading={sendingPqTx}
                        disabled={!canSign || !step2Done || effectiveMldsaRuleId === null}
                      >
                        Sign and send
                      </Button>
                    </div>
                  </form>
                </Expander>

                {lastPqTransfer ? (
                  <div className="mt-3 animate-rise space-y-2 rounded-xl bg-ok-soft p-3.5 text-xs">
                    <p className="flex items-center gap-2 text-sm font-semibold text-ink">
                      <CheckCircle2 className="h-4 w-4 text-ok" />
                      Sent {lastPqTransfer.amountUsdc} USDC with ML-DSA-65 only
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <AddressPill
                        label="To"
                        address={lastPqTransfer.recipient}
                        explorerUrl={accountExplorerUrl(lastPqTransfer.recipient)}
                        className="bg-surface"
                      />
                      <TxHashLink hash={lastPqTransfer.txHash} explorerUrl={lastPqTransfer.explorerUrl} />
                    </div>
                    <p className="text-muted">
                      Rule #{lastPqTransfer.ruleId} · fees paid by {lastPqTransfer.sponsorMode}
                    </p>
                  </div>
                ) : null}
              </Step>
            </ol>
          </Card>
        </div>

        <div className="min-w-0 space-y-5 lg:col-span-5">
          <Card title="Passkey" subtitle="Sign with your fingerprint, face or device PIN.">
            <form onSubmit={handleCreatePasskey} className="space-y-3">
              <div>
                <label htmlFor="passkey-username" className="field-label">
                  Name this account
                </label>
                <input
                  id="passkey-username"
                  type="text"
                  value={passkeyName}
                  onChange={(e) => setPasskeyName(e.target.value)}
                  placeholder="meridian-owner"
                  className="field"
                />
              </div>
              <Button
                type="submit"
                fullWidth
                loading={passkeyBusy === "create"}
                disabled={!webAuthnSupported || passkeyBusy !== null}
                icon={<Fingerprint className="h-4 w-4" />}
              >
                Create passkey account
              </Button>
              <Button
                variant="outline"
                fullWidth
                loading={passkeyBusy === "connect"}
                disabled={!webAuthnSupported || passkeyBusy !== null}
                onClick={() => void handleConnectPasskey()}
              >
                Use an existing passkey
              </Button>
              {showPasskeyTopUp ? (
                <Button
                  variant="emerald"
                  fullWidth
                  loading={passkeyBusy === "fund"}
                  disabled={passkeyBusy !== null || accountActionBusy}
                  icon={<Coins className="h-4 w-4" />}
                  onClick={() => void handleFundPasskeyAccount()}
                >
                  Add 15 USDC
                </Button>
              ) : null}
              {passkeyStatus ? (
                <p role="status" className="flex animate-rise items-center gap-2 rounded-lg bg-accent-soft px-3 py-2 text-xs text-ink">
                  <Spinner size="xs" />
                  {passkeyStatus}
                </p>
              ) : null}
              <p className="text-xs text-subtle">
                {webAuthnSupported
                  ? "A new account is added alongside your others and funded with 15 test USDC."
                  : "This browser doesn't support passkeys."}
              </p>
            </form>
          </Card>
        </div>
      </div>

      <Card
        title="Who can sign"
        subtitle="Access rules read live from your smart account."
        padding="none"
        headerAction={
          inactiveRulesCount > 0 ? (
            <Segmented
              ariaLabel="Rule visibility filter"
              value={ruleView}
              onChange={setRuleView}
              options={[
                { value: "active", label: "Active", count: activeRules.length },
                { value: "all", label: "All", count: rules.length },
              ]}
            />
          ) : null
        }
      >
        {!activeAccount ? (
          <EmptyState
            icon={<Shield className="h-5 w-5" />}
            title="No account connected"
            description="Create a test account or a passkey account to see its rules."
          />
        ) : summaryLoading && !summary ? (
          <SkeletonRows rows={3} label="Loading access rules" className="px-5" />
        ) : rules.length === 0 ? (
          <EmptyState
            icon={<Lock className="h-5 w-5" />}
            title="No access rules found"
            description="This address doesn't expose smart account rules."
          />
        ) : (
          <ul key={ruleView} className="stagger divide-y divide-line">
            {displayedRules.map((rule) => {
              const open = openRuleId === rule.id;
              const RuleIcon =
                rule.category === "agent_session"
                  ? Bot
                  : rule.category === "pq_recovery"
                    ? ShieldCheck
                    : rule.category === "passkey_owner"
                      ? Fingerprint
                      : KeyRound;
              return (
                <li key={rule.id}>
                  <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => setOpenRuleId(open ? null : rule.id)}
                    className="flex w-full items-center gap-3 px-5 py-3.5 text-left transition-colors hover:bg-sunken/60"
                  >
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-sunken text-muted">
                      <RuleIcon className="h-4 w-4" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-ink">
                        {rule.name || "Unnamed rule"}
                      </span>
                      <span className="block truncate text-xs text-subtle">
                        #{rule.id} · {rule.contextType.kind}
                        {rule.contextType.targetLabel ? ` (${rule.contextType.targetLabel})` : ""}
                      </span>
                    </span>
                    <span className="hidden sm:block">{ruleCategoryBadge(rule.category)}</span>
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
                        ? "Unknown"
                        : rule.active
                          ? "Active"
                          : rule.expired
                            ? "Expired"
                            : "Revoked"}
                    </StatusBadge>
                    <ChevronDown
                      className={cx(
                        "h-4 w-4 shrink-0 text-subtle transition-transform duration-300",
                        open && "rotate-180"
                      )}
                    />
                  </button>
                  <Expander open={open}>
                    {open ? (
                      <div className="space-y-3 px-5 pb-4">
                        {rule.signers.map((signer, idx) => (
                          <div key={`${rule.id}-signer-${idx}`} className="rounded-xl bg-sunken px-3.5 py-2.5 text-xs">
                            <p className="font-medium text-ink">
                              {signer.label || signer.kind}
                              {signer.keyDataLength ? (
                                <span className="ml-2 font-normal text-subtle">{signer.keyDataLength} bytes</span>
                              ) : null}
                            </p>
                            <div className="mt-1.5 flex flex-wrap gap-1.5">
                              {signer.verifier ? (
                                <AddressPill
                                  label="Verifier"
                                  address={signer.verifier}
                                  explorerUrl={signer.verifierExplorerUrl}
                                  className="bg-surface"
                                />
                              ) : null}
                              {signer.address ? (
                                <AddressPill
                                  label="Delegated"
                                  address={signer.address}
                                  explorerUrl={signer.addressExplorerUrl}
                                  className="bg-surface"
                                />
                              ) : null}
                            </div>
                            {signer.keyDataHex ? (
                              <p className="mono-num mt-1.5 truncate text-subtle" title={signer.keyDataHex}>
                                0x{truncateMiddle(signer.keyDataHex, 10, 8)}
                              </p>
                            ) : null}
                          </div>
                        ))}
                        <div className="divide-y divide-line">
                          <DetailRow label="Valid until ledger">
                            <span className="tabular-nums">
                              {rule.validUntil ? rule.validUntil.toLocaleString() : "No expiry"}
                            </span>
                          </DetailRow>
                          {rule.policies.length > 0 ? (
                            rule.policies.map((pol, idx) => (
                              <DetailRow key={`${rule.id}-pol-${idx}`} label={pol.label}>
                                <AddressPill address={pol.contract} explorerUrl={pol.explorerUrl} />
                              </DetailRow>
                            ))
                          ) : (
                            <DetailRow label="Spending limit">None</DetailRow>
                          )}
                        </div>
                      </div>
                    ) : null}
                  </Expander>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <Disclosure
        title="Browser wallet (read-only)"
        meta={varialWallet.connected ? "Connected" : varialWallet.installed ? "Detected" : "Not installed"}
      >
        <div className="space-y-3">
          <p className="text-[13px] leading-relaxed text-muted">
            {varialWallet.message} Varial is only detected and read; it never signs transactions here.
          </p>
          {varialWallet.connected && varialWallet.publicKey ? (
            <div className="flex flex-wrap items-center gap-2">
              <AddressPill
                label="Varial key"
                address={varialWallet.publicKey}
                explorerUrl={accountExplorerUrl(varialWallet.publicKey)}
              />
              {varialWallet.network ? (
                <StatusBadge variant="emerald">{varialWallet.network}</StatusBadge>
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
                ? "Refresh public key"
                : varialWallet.installed
                  ? "Read public key"
                  : "Check again"}
            </Button>
            {varialCheckedAt && !varialWallet.installed ? (
              <span className="text-xs text-subtle">Checked {varialCheckedAt}, not found.</span>
            ) : null}
          </div>
        </div>
      </Disclosure>

      <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-subtle">
        <span className="flex flex-wrap gap-2">
          <AddressPill
            label="ML-DSA verifier"
            address={contracts.mldsaVerifierId}
            explorerUrl={contractExplorerUrl(contracts.mldsaVerifierId)}
          />
          <AddressPill
            label="Passkey verifier"
            address={contracts.ozWebauthnVerifier}
            explorerUrl={contractExplorerUrl(contracts.ozWebauthnVerifier)}
          />
        </span>
        <Link to="/docs" className="link">
          ML-DSA-65 specification
        </Link>
      </div>
    </div>
  );
}

export default RecoveryPage;
