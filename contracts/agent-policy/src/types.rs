//! Data types, storage keys, errors, constants, and management events for
//! `MeridianAgentPolicy`.
//!
//! IMPORTANT: Management events defined here are emitted ONLY by administrative
//! entrypoints (`install`, `uninstall`, `revoke`, `unrevoke`, `update_policy`).
//! `enforce()` MUST NEVER emit any contract event so transactions remain 100%
//! compatible with `@x402/stellar` facilitators.

use soroban_sdk::{contracterror, contractevent, contracttype, Address, Vec};

// ################## CONSTANTS ##################

/// Approximate ledgers in 24 hours (~5s per ledger).
pub const DAY_IN_LEDGERS: u32 = 17_280;

/// Persistent TTL extension target (~30 days).
pub const POLICY_TTL_EXTEND_TO: u32 = 30 * DAY_IN_LEDGERS;

/// Persistent TTL bump threshold (~29 days).
pub const POLICY_TTL_THRESHOLD: u32 = POLICY_TTL_EXTEND_TO - DAY_IN_LEDGERS;

/// Maximum number of allowlisted merchant addresses per policy.
pub const MAX_ALLOWED_MERCHANTS: u32 = 50;

/// Maximum number of distinct-ledger rolling window spend buckets retained.
/// Same-ledger spends are coalesced into one bucket, so this supports up to
/// 500 distinct active ledgers inside a single rolling period well below
/// Soroban's 64 KiB ledger entry limit.
pub const MAX_SPEND_ENTRIES: u32 = 500;

/// Maximum number of on-chain audit receipts retained in the FIFO ring buffer
/// per `(smart_account, context_rule_id)`.
pub const MAX_RECEIPTS: u32 = 100;

// ################## STORAGE KEYS ##################

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DataKey {
    /// Core policy configuration & revocation state per `(smart_account, context_rule_id)`.
    Policy(Address, u32),
    /// Rolling window spend entries per `(smart_account, context_rule_id)`.
    SpendWindow(Address, u32),
    /// Ring-buffered on-chain audit receipts per `(smart_account, context_rule_id)`.
    Receipts(Address, u32),
}

// ################## PARAMETERS & STATE ##################

/// Installation parameters passed as `install_params` when attaching
/// `MeridianAgentPolicy` to an OpenZeppelin v0.8.0 Smart Account context rule.
///
/// ScVal Map wire order (lexicographically sorted by field name):
/// 1. `allowed_merchants`: `ScvVec<ScvAddress>`
/// 2. `asset`: `ScvAddress`
/// 3. `daily_limit`: `ScvI128`
/// 4. `expiry_ledger`: `ScvU32`
/// 5. `max_per_tx`: `ScvI128`
/// 6. `period_ledgers`: `ScvU32`
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AgentPolicyInstallParams {
    /// Locked token contract (e.g., Circle Testnet USDC SAC).
    pub asset: Address,
    /// Maximum single-transfer amount (strictly > 0).
    pub max_per_tx: i128,
    /// Maximum cumulative spend within `period_ledgers` (>= `max_per_tx`).
    pub daily_limit: i128,
    /// Rolling budget window in ledgers (strictly > 0; e.g., 17280 ≈ 24h).
    pub period_ledgers: u32,
    /// Non-empty allowlist of permitted transfer recipient addresses.
    pub allowed_merchants: Vec<Address>,
    /// Optional policy-level expiry ledger (`0` = no extra expiry beyond rule's
    /// `valid_until`; otherwise enforces `current_ledger <= expiry_ledger`).
    pub expiry_ledger: u32,
}

/// Stored policy state for a `(smart_account, context_rule_id)` pair.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AgentPolicy {
    pub asset: Address,
    pub max_per_tx: i128,
    pub daily_limit: i128,
    pub period_ledgers: u32,
    pub allowed_merchants: Vec<Address>,
    pub expiry_ledger: u32,
    pub revoked: bool,
    pub receipt_count: u64,
}

/// Single rolling-window spend bucket (coalesced per ledger sequence).
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SpendEntry {
    pub ledger: u32,
    pub amount: i128,
}

/// On-chain audit receipt recorded silently in persistent storage during `enforce()`.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AgentReceipt {
    pub seq: u64,
    pub recipient: Address,
    pub amount: i128,
    pub ledger: u32,
    pub timestamp: u64,
}

// ################## ERRORS ##################

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum AgentPolicyError {
    /// No policy is installed for this `(smart_account, context_rule_id)`.
    NotInstalled = 4001,
    /// A policy is already installed for this `(smart_account, context_rule_id)`.
    AlreadyInstalled = 4002,
    /// Only `ContextRuleType::CallContract` rules may install this policy.
    OnlyCallContractAllowed = 4003,
    /// `context_rule.context_type`'s contract address does not match `params.asset`.
    AssetMismatch = 4004,
    /// `max_per_tx` must be > 0 and `daily_limit` must be >= `max_per_tx`.
    InvalidLimits = 4005,
    /// `period_ledgers` must be > 0.
    InvalidPeriod = 4006,
    /// `allowed_merchants` must contain at least one recipient address.
    EmptyAllowlist = 4007,
    /// `allowed_merchants` exceeds `MAX_ALLOWED_MERCHANTS`.
    TooManyMerchants = 4008,
    /// Policy has been revoked by the smart account owner.
    PolicyRevoked = 4009,
    /// Current ledger sequence exceeds `expiry_ledger` (or rule `valid_until`).
    PolicyExpired = 4010,
    /// Zero authenticated signers were provided for the context rule.
    NoAuthenticatedSigners = 4011,
    /// Authorization context is not `Context::Contract`.
    OnlyContractCallAllowed = 4012,
    /// Target contract does not match the policy's locked `asset`.
    AssetNotAllowed = 4013,
    /// Invoked function is not `transfer`.
    FunctionNotAllowed = 4014,
    /// `transfer` arguments are missing or have unexpected types.
    InvalidTransferArgs = 4015,
    /// `transfer` `from` argument does not equal `smart_account`.
    InvalidSender = 4016,
    /// `transfer` `to` recipient is not in `allowed_merchants`.
    MerchantNotAllowed = 4017,
    /// `transfer` `amount` is <= 0.
    InvalidAmount = 4018,
    /// `transfer` `amount` exceeds `max_per_tx`.
    PerTxCapExceeded = 4019,
    /// Cumulative rolling-window spend + `amount` exceeds `daily_limit`.
    DailyLimitExceeded = 4020,
    /// Rolling spend history bucket vector has reached `MAX_SPEND_ENTRIES`.
    SpendHistoryFull = 4021,
}

// ################## MANAGEMENT EVENTS (NEVER USED IN ENFORCE) ##################

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AgentPolicyInstalled {
    #[topic]
    pub smart_account: Address,
    #[topic]
    pub context_rule_id: u32,
    pub asset: Address,
    pub max_per_tx: i128,
    pub daily_limit: i128,
    pub period_ledgers: u32,
    pub expiry_ledger: u32,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AgentPolicyUninstalled {
    #[topic]
    pub smart_account: Address,
    #[topic]
    pub context_rule_id: u32,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AgentPolicyRevoked {
    #[topic]
    pub smart_account: Address,
    #[topic]
    pub context_rule_id: u32,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AgentPolicyUnrevoked {
    #[topic]
    pub smart_account: Address,
    #[topic]
    pub context_rule_id: u32,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AgentPolicyUpdated {
    #[topic]
    pub smart_account: Address,
    #[topic]
    pub context_rule_id: u32,
    pub max_per_tx: i128,
    pub daily_limit: i128,
    pub expiry_ledger: u32,
}
