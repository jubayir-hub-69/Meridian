//! # MeridianAgentPolicy
//!
//! x402-compatible OpenZeppelin v0.8.0 Smart Account spending & merchant policy
//! contract for autonomous AI agents on Stellar Soroban (Protocol 30).
//!
//! ## Why this contract exists
//! Public `@x402/stellar` facilitators (`exact/facilitator/scheme.ts`) reject any
//! transaction that emits ANY `contract` event other than the single SAC
//! `["transfer", from, to]` event (`invalid_exact_stellar_payload_event_not_transfer`).
//! Stock OpenZeppelin `SpendingLimitPolicy::enforce()` publishes a
//! `SpendingLimitEnforced` contract event, breaking x402 facilitators.
//!
//! `MeridianAgentPolicy` plugs directly into canonical OpenZeppelin v0.8.0 Smart
//! Accounts (`c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1`)
//! and enforces:
//! - Locked token asset (e.g. Circle USDC SAC)
//! - Strict `transfer(from, to, amount)` function lock (`from == smart_account`)
//! - Non-empty merchant recipient allowlist
//! - Per-transaction maximum (`max_per_tx`)
//! - Rolling-window cumulative spend cap (`daily_limit` over `period_ledgers`)
//! - Policy-level ledger expiry (`expiry_ledger`) & rule `valid_until`
//! - Instant owner kill-switch (`revoke` / `unrevoke`)
//! - Silent on-chain audit receipts (`AgentReceipt` ring buffer in persistent storage)
//!
//! **ZERO contract events are ever emitted inside `enforce()`.**

#![no_std]

pub mod oz_types;
pub mod types;

#[cfg(test)]
mod test;

use soroban_sdk::{
    auth::Context, contract, contractimpl, panic_with_error, symbol_short, Address, Env,
    TryFromVal, Vec,
};

pub use oz_types::{ContextRule, ContextRuleType, Policy, Signer};
pub use types::{
    AgentPolicy, AgentPolicyError, AgentPolicyInstallParams, AgentPolicyInstalled,
    AgentPolicyRevoked, AgentPolicyUninstalled, AgentPolicyUnrevoked, AgentPolicyUpdated,
    AgentReceipt, DataKey, SpendEntry, DAY_IN_LEDGERS, MAX_ALLOWED_MERCHANTS, MAX_RECEIPTS,
    MAX_SPEND_ENTRIES, POLICY_TTL_EXTEND_TO, POLICY_TTL_THRESHOLD,
};

#[contract]
pub struct MeridianAgentPolicy;

#[contractimpl]
impl Policy for MeridianAgentPolicy {
    type AccountParams = AgentPolicyInstallParams;

    /// Enforces all agent spending, merchant allowlist, asset lock, expiry, and
    /// revocation constraints on a Smart Account authorization context.
    ///
    /// **CRITICAL INVARIANT:** Emits **ZERO** contract events so that x402
    /// facilitators see ONLY the single SAC `transfer` contract event.
    fn enforce(
        e: &Env,
        context: Context,
        authenticated_signers: Vec<Signer>,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        // Direct contract-to-contract call from `smart_account.__check_auth`
        // satisfies this automatically without nested `__check_auth` or events,
        // while blocking unauthorized third-party state manipulation.
        smart_account.require_auth();

        // OZ Smart Accounts defer signer validation to policies whenever a rule
        // has policies attached. Require at least one authenticated signer.
        if authenticated_signers.is_empty() {
            panic_with_error!(e, AgentPolicyError::NoAuthenticatedSigners);
        }

        let policy_key = DataKey::Policy(smart_account.clone(), context_rule.id);
        let mut policy = load_policy(e, &policy_key);

        if policy.revoked {
            panic_with_error!(e, AgentPolicyError::PolicyRevoked);
        }

        let current_ledger = e.ledger().sequence();
        if policy.expiry_ledger > 0 && current_ledger > policy.expiry_ledger {
            panic_with_error!(e, AgentPolicyError::PolicyExpired);
        }
        if let Some(valid_until) = context_rule.valid_until {
            if current_ledger > valid_until {
                panic_with_error!(e, AgentPolicyError::PolicyExpired);
            }
        }

        let contract_ctx = match context {
            Context::Contract(ctx) => ctx,
            _ => panic_with_error!(e, AgentPolicyError::OnlyContractCallAllowed),
        };

        if contract_ctx.contract != policy.asset {
            panic_with_error!(e, AgentPolicyError::AssetNotAllowed);
        }

        if contract_ctx.fn_name != symbol_short!("transfer") {
            panic_with_error!(e, AgentPolicyError::FunctionNotAllowed);
        }

        if contract_ctx.args.len() != 3 {
            panic_with_error!(e, AgentPolicyError::InvalidTransferArgs);
        }

        let from = Address::try_from_val(e, &contract_ctx.args.get_unchecked(0))
            .unwrap_or_else(|_| panic_with_error!(e, AgentPolicyError::InvalidTransferArgs));
        let to = Address::try_from_val(e, &contract_ctx.args.get_unchecked(1))
            .unwrap_or_else(|_| panic_with_error!(e, AgentPolicyError::InvalidTransferArgs));
        let amount = i128::try_from_val(e, &contract_ctx.args.get_unchecked(2))
            .unwrap_or_else(|_| panic_with_error!(e, AgentPolicyError::InvalidTransferArgs));

        if from != smart_account {
            panic_with_error!(e, AgentPolicyError::InvalidSender);
        }

        if !policy.allowed_merchants.contains(&to) {
            panic_with_error!(e, AgentPolicyError::MerchantNotAllowed);
        }

        if amount <= 0 {
            panic_with_error!(e, AgentPolicyError::InvalidAmount);
        }

        if amount > policy.max_per_tx {
            panic_with_error!(e, AgentPolicyError::PerTxCapExceeded);
        }

        // Prune expired buckets and verify rolling cumulative budget.
        let window_key = DataKey::SpendWindow(smart_account.clone(), context_rule.id);
        let mut spend_window: Vec<SpendEntry> = e
            .storage()
            .persistent()
            .get(&window_key)
            .unwrap_or_else(|| Vec::new(e));

        let spent_in_window =
            prune_and_sum_window(e, &mut spend_window, current_ledger, policy.period_ledgers);

        let new_total = spent_in_window
            .checked_add(amount)
            .unwrap_or_else(|| panic_with_error!(e, AgentPolicyError::DailyLimitExceeded));

        if new_total > policy.daily_limit {
            panic_with_error!(e, AgentPolicyError::DailyLimitExceeded);
        }

        // Record spend into rolling window (coalescing entries on the same ledger).
        record_spend(e, &mut spend_window, current_ledger, amount);

        // Append on-chain audit receipt (capped FIFO ring buffer).
        let receipts_key = DataKey::Receipts(smart_account.clone(), context_rule.id);
        let mut receipts: Vec<AgentReceipt> = e
            .storage()
            .persistent()
            .get(&receipts_key)
            .unwrap_or_else(|| Vec::new(e));

        let next_seq = policy.receipt_count.saturating_add(1);
        policy.receipt_count = next_seq;

        let receipt = AgentReceipt {
            seq: next_seq,
            recipient: to,
            amount,
            ledger: current_ledger,
            timestamp: e.ledger().timestamp(),
        };
        if receipts.len() >= MAX_RECEIPTS {
            receipts.pop_front();
        }
        receipts.push_back(receipt);

        // Persist updated state and extend persistent TTL — emitting ZERO events!
        save_and_extend(e, &policy_key, &policy);
        save_and_extend(e, &window_key, &spend_window);
        save_and_extend(e, &receipts_key, &receipts);
    }

    /// Installs this policy for `(smart_account, context_rule.id)`.
    ///
    /// Called by the Smart Account during `add_context_rule` / `add_policy`.
    fn install(
        e: &Env,
        install_params: Self::AccountParams,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        smart_account.require_auth();

        match &context_rule.context_type {
            ContextRuleType::CallContract(rule_asset) => {
                if *rule_asset != install_params.asset {
                    panic_with_error!(e, AgentPolicyError::AssetMismatch);
                }
            }
            _ => panic_with_error!(e, AgentPolicyError::OnlyCallContractAllowed),
        }

        validate_limits_and_merchants(
            e,
            install_params.max_per_tx,
            install_params.daily_limit,
            &install_params.allowed_merchants,
            install_params.expiry_ledger,
        );

        if install_params.period_ledgers == 0 {
            panic_with_error!(e, AgentPolicyError::InvalidPeriod);
        }

        let policy_key = DataKey::Policy(smart_account.clone(), context_rule.id);
        if e.storage().persistent().has(&policy_key) {
            panic_with_error!(e, AgentPolicyError::AlreadyInstalled);
        }

        let policy = AgentPolicy {
            asset: install_params.asset.clone(),
            max_per_tx: install_params.max_per_tx,
            daily_limit: install_params.daily_limit,
            period_ledgers: install_params.period_ledgers,
            allowed_merchants: install_params.allowed_merchants,
            expiry_ledger: install_params.expiry_ledger,
            revoked: false,
            receipt_count: 0,
        };

        let window_key = DataKey::SpendWindow(smart_account.clone(), context_rule.id);
        let receipts_key = DataKey::Receipts(smart_account.clone(), context_rule.id);

        save_and_extend(e, &policy_key, &policy);
        save_and_extend(e, &window_key, &Vec::<SpendEntry>::new(e));
        save_and_extend(e, &receipts_key, &Vec::<AgentReceipt>::new(e));

        AgentPolicyInstalled {
            smart_account,
            context_rule_id: context_rule.id,
            asset: policy.asset,
            max_per_tx: policy.max_per_tx,
            daily_limit: policy.daily_limit,
            period_ledgers: policy.period_ledgers,
            expiry_ledger: policy.expiry_ledger,
        }
        .publish(e);
    }

    /// Uninstalls this policy for `(smart_account, context_rule.id)` and removes
    /// all persistent storage entries.
    fn uninstall(e: &Env, context_rule: ContextRule, smart_account: Address) {
        smart_account.require_auth();

        let policy_key = DataKey::Policy(smart_account.clone(), context_rule.id);
        if !e.storage().persistent().has(&policy_key) {
            panic_with_error!(e, AgentPolicyError::NotInstalled);
        }

        let window_key = DataKey::SpendWindow(smart_account.clone(), context_rule.id);
        let receipts_key = DataKey::Receipts(smart_account.clone(), context_rule.id);

        e.storage().persistent().remove(&policy_key);
        e.storage().persistent().remove(&window_key);
        e.storage().persistent().remove(&receipts_key);

        AgentPolicyUninstalled {
            smart_account,
            context_rule_id: context_rule.id,
        }
        .publish(e);
    }
}

#[contractimpl]
impl MeridianAgentPolicy {
    /// Immediately revokes an installed agent policy (owner kill-switch).
    ///
    /// Requires `smart_account.require_auth()`, which cannot be satisfied by a
    /// `CallContract(USDC_SAC)` agent session rule — only by the account owner's
    /// `Default` (or policy-authorized) rule.
    pub fn revoke(e: Env, context_rule_id: u32, smart_account: Address) {
        smart_account.require_auth();

        let policy_key = DataKey::Policy(smart_account.clone(), context_rule_id);
        let mut policy = load_policy(&e, &policy_key);
        policy.revoked = true;
        save_and_extend(&e, &policy_key, &policy);

        AgentPolicyRevoked {
            smart_account,
            context_rule_id,
        }
        .publish(&e);
    }

    /// Clears the revocation flag on an installed agent policy.
    pub fn unrevoke(e: Env, context_rule_id: u32, smart_account: Address) {
        smart_account.require_auth();

        let policy_key = DataKey::Policy(smart_account.clone(), context_rule_id);
        let mut policy = load_policy(&e, &policy_key);
        policy.revoked = false;
        save_and_extend(&e, &policy_key, &policy);

        AgentPolicyUnrevoked {
            smart_account,
            context_rule_id,
        }
        .publish(&e);
    }

    /// Updates mutable spending limits, merchant allowlist, and expiry ledger
    /// for an installed policy without resetting rolling spend history or receipts.
    pub fn update_policy(
        e: Env,
        context_rule_id: u32,
        smart_account: Address,
        max_per_tx: i128,
        daily_limit: i128,
        allowed_merchants: Vec<Address>,
        expiry_ledger: u32,
    ) {
        smart_account.require_auth();

        validate_limits_and_merchants(
            &e,
            max_per_tx,
            daily_limit,
            &allowed_merchants,
            expiry_ledger,
        );

        let policy_key = DataKey::Policy(smart_account.clone(), context_rule_id);
        let mut policy = load_policy(&e, &policy_key);
        policy.max_per_tx = max_per_tx;
        policy.daily_limit = daily_limit;
        policy.allowed_merchants = allowed_merchants;
        policy.expiry_ledger = expiry_ledger;

        save_and_extend(&e, &policy_key, &policy);

        AgentPolicyUpdated {
            smart_account,
            context_rule_id,
            max_per_tx,
            daily_limit,
            expiry_ledger,
        }
        .publish(&e);
    }

    /// Returns the stored `AgentPolicy` configuration and revocation status.
    pub fn get_policy(e: Env, context_rule_id: u32, smart_account: Address) -> AgentPolicy {
        let policy_key = DataKey::Policy(smart_account, context_rule_id);
        load_policy(&e, &policy_key)
    }

    /// Returns the active cumulative spend inside the current rolling window
    /// (excluding entries older than or equal to `period_ledgers` ago).
    pub fn get_spent_in_period(e: Env, context_rule_id: u32, smart_account: Address) -> i128 {
        let policy_key = DataKey::Policy(smart_account.clone(), context_rule_id);
        let policy = load_policy(&e, &policy_key);

        let window_key = DataKey::SpendWindow(smart_account, context_rule_id);
        let spend_window: Vec<SpendEntry> = e
            .storage()
            .persistent()
            .get(&window_key)
            .inspect(|_| extend_persistent_ttl(&e, &window_key))
            .unwrap_or_else(|| Vec::new(&e));

        let current_ledger = e.ledger().sequence();
        let mut total: i128 = 0;
        for entry in spend_window.iter() {
            if current_ledger.saturating_sub(entry.ledger) < policy.period_ledgers {
                total = total.saturating_add(entry.amount);
            }
        }
        total
    }

    /// Returns the ring-buffered on-chain `AgentReceipt` audit log for this policy.
    pub fn get_receipts(e: Env, context_rule_id: u32, smart_account: Address) -> Vec<AgentReceipt> {
        let policy_key = DataKey::Policy(smart_account.clone(), context_rule_id);
        let _ = load_policy(&e, &policy_key);

        let receipts_key = DataKey::Receipts(smart_account, context_rule_id);
        e.storage()
            .persistent()
            .get(&receipts_key)
            .inspect(|_| extend_persistent_ttl(&e, &receipts_key))
            .unwrap_or_else(|| Vec::new(&e))
    }
}

// ################## INTERNAL HELPERS ##################

fn load_policy(e: &Env, policy_key: &DataKey) -> AgentPolicy {
    e.storage()
        .persistent()
        .get(policy_key)
        .inspect(|_| extend_persistent_ttl(e, policy_key))
        .unwrap_or_else(|| panic_with_error!(e, AgentPolicyError::NotInstalled))
}

fn save_and_extend<V: soroban_sdk::IntoVal<Env, soroban_sdk::Val>>(
    e: &Env,
    key: &DataKey,
    val: &V,
) {
    e.storage().persistent().set(key, val);
    extend_persistent_ttl(e, key);
}

fn extend_persistent_ttl(e: &Env, key: &DataKey) {
    e.storage()
        .persistent()
        .extend_ttl(key, POLICY_TTL_THRESHOLD, POLICY_TTL_EXTEND_TO);
}

fn validate_limits_and_merchants(
    e: &Env,
    max_per_tx: i128,
    daily_limit: i128,
    allowed_merchants: &Vec<Address>,
    expiry_ledger: u32,
) {
    if max_per_tx <= 0 || daily_limit < max_per_tx {
        panic_with_error!(e, AgentPolicyError::InvalidLimits);
    }
    if allowed_merchants.is_empty() {
        panic_with_error!(e, AgentPolicyError::EmptyAllowlist);
    }
    if allowed_merchants.len() > MAX_ALLOWED_MERCHANTS {
        panic_with_error!(e, AgentPolicyError::TooManyMerchants);
    }
    if expiry_ledger > 0 && e.ledger().sequence() > expiry_ledger {
        panic_with_error!(e, AgentPolicyError::PolicyExpired);
    }
}

/// Evicts rolling-window buckets whose age `current_ledger - entry.ledger >= period_ledgers`
/// and returns the sum of all remaining active entries.
fn prune_and_sum_window(
    e: &Env,
    spend_window: &mut Vec<SpendEntry>,
    current_ledger: u32,
    period_ledgers: u32,
) -> i128 {
    while let Some(front) = spend_window.get(0) {
        if current_ledger.saturating_sub(front.ledger) >= period_ledgers {
            spend_window.pop_front();
        } else {
            break;
        }
    }

    let mut total: i128 = 0;
    for entry in spend_window.iter() {
        total = total
            .checked_add(entry.amount)
            .unwrap_or_else(|| panic_with_error!(e, AgentPolicyError::DailyLimitExceeded));
    }
    total
}

/// Appends `(current_ledger, amount)` to `spend_window`, coalescing consecutive
/// spends in the same ledger to conserve storage buckets.
fn record_spend(
    e: &Env,
    spend_window: &mut Vec<SpendEntry>,
    current_ledger: u32,
    amount: i128,
) {
    let len = spend_window.len();
    if len > 0 {
        let last_idx = len - 1;
        let last = spend_window.get_unchecked(last_idx);
        if last.ledger == current_ledger {
            let combined = last
                .amount
                .checked_add(amount)
                .unwrap_or_else(|| panic_with_error!(e, AgentPolicyError::DailyLimitExceeded));
            spend_window.set(
                last_idx,
                SpendEntry {
                    ledger: current_ledger,
                    amount: combined,
                },
            );
            return;
        }
    }

    if len >= MAX_SPEND_ENTRIES {
        panic_with_error!(e, AgentPolicyError::SpendHistoryFull);
    }

    spend_window.push_back(SpendEntry {
        ledger: current_ledger,
        amount,
    });
}
