//! Exact XDR/ScVal ABI replica of OpenZeppelin `stellar-accounts` v0.8.0 types
//! and the `Policy` trait, compiled against `soroban-sdk = "30.0.0"`.
//!
//! Upstream source reference (`OpenZeppelin/stellar-contracts`, tag `v0.8.0`):
//! - `packages/accounts/src/smart_account/storage.rs` (`Signer`, `ContextRuleType`, `ContextRule`)
//! - `packages/accounts/src/policies/mod.rs` (`Policy`, `PolicyClientInterface`)
//!
//! Every enum variant name, variant ordering, tuple field type, struct field name,
//! and struct field type MUST remain byte-for-byte identical to `v0.8.0` so
//! canonical OpenZeppelin v0.8.0 Smart Accounts (WASM hash
//! `c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1`) invoke
//! `MeridianAgentPolicy` with zero XDR/ScVal decoding errors.

use soroban_sdk::{auth::Context, contracttype, Address, Bytes, BytesN, Env, FromVal, String, Val, Vec};

/// Exact replica of `stellar_accounts::smart_account::Signer` (v0.8.0).
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Signer {
    /// A delegated signer authenticated via `require_auth_for_args`.
    Delegated(Address),
    /// An external signer `(verifier_contract, key_data)`.
    External(Address, Bytes),
}

/// Exact replica of `stellar_accounts::smart_account::ContextRuleType` (v0.8.0).
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ContextRuleType {
    /// Default rules that can authorize any context.
    Default,
    /// Rules specific to calling a particular contract.
    CallContract(Address),
    /// Rules specific to creating a contract with a particular WASM hash.
    CreateContract(BytesN<32>),
    /// Rules specific to creating a contract from an executable reference `(owner, tag)`.
    /// Added in OpenZeppelin `stellar-accounts` v0.8.0 (CAP-85 / Protocol 28+).
    CreateContractExternalRef(Address, String),
}

/// Exact replica of `stellar_accounts::smart_account::ContextRule` (v0.8.0).
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct ContextRule {
    /// Unique identifier for the context rule.
    pub id: u32,
    /// The type of context this rule applies to.
    pub context_type: ContextRuleType,
    /// Human-readable name for the context rule.
    pub name: String,
    /// List of signers authorized by this rule.
    pub signers: Vec<Signer>,
    /// Global registry IDs for each signer, positionally aligned with `signers`.
    pub signer_ids: Vec<u32>,
    /// List of policy contracts that must be satisfied.
    pub policies: Vec<Address>,
    /// Global registry IDs for each policy, positionally aligned with `policies`.
    pub policy_ids: Vec<u32>,
    /// Optional expiration ledger sequence for the rule.
    pub valid_until: Option<u32>,
}

/// Exact replica of `stellar_accounts::policies::Policy` (v0.8.0).
pub trait Policy {
    type AccountParams: FromVal<Env, Val>;

    fn enforce(
        e: &Env,
        context: Context,
        authenticated_signers: Vec<Signer>,
        context_rule: ContextRule,
        smart_account: Address,
    );

    fn install(
        e: &Env,
        install_params: Self::AccountParams,
        context_rule: ContextRule,
        smart_account: Address,
    );

    fn uninstall(e: &Env, context_rule: ContextRule, smart_account: Address);
}
