#![cfg(test)]

extern crate std;

use soroban_sdk::{
    auth::{
        Context, ContractContext, ContractExecutable, CreateContractHostFnContext,
    },
    contractclient, symbol_short,
    testutils::{Address as _, Events, Ledger},
    vec, Address, Bytes, BytesN, Env, Error, IntoVal, Map, String, Symbol, Val, Vec,
};

use crate::{
    AgentPolicyError, AgentPolicyInstallParams, ContextRule, ContextRuleType, MeridianAgentPolicy,
    MeridianAgentPolicyClient, Signer, MAX_ALLOWED_MERCHANTS, MAX_RECEIPTS,
};

/// Exact replica of OpenZeppelin `stellar-accounts` v0.8.0 `PolicyClientInterface`
/// (from `packages/accounts/src/policies/mod.rs`), verifying that a canonical OZ
/// v0.8.0 Smart Account passing `install_params: Val` invokes our contract with
/// zero XDR/ScVal decoding errors.
#[allow(unused)]
#[contractclient(name = "OzPolicyClient")]
trait OzPolicyClientInterface {
    fn enforce(
        e: &Env,
        context: Context,
        authenticated_signers: Vec<Signer>,
        context_rule: ContextRule,
        smart_account: Address,
    );

    fn install(e: &Env, install_params: Val, context_rule: ContextRule, smart_account: Address);

    fn uninstall(e: &Env, context_rule: ContextRule, smart_account: Address);
}

struct TestFixture<'a> {
    e: Env,
    policy_id: Address,
    smart_account: Address,
    asset: Address,
    merchant: Address,
    other_merchant: Address,
    agent_signer: Signer,
    _marker: core::marker::PhantomData<&'a ()>,
}

impl<'a> TestFixture<'a> {
    fn new() -> Self {
        let e = Env::default();
        e.mock_all_auths();
        e.ledger().with_mut(|li| {
            li.sequence_number = 100_000;
            li.timestamp = 1_750_000_000;
        });

        let policy_id = e.register(MeridianAgentPolicy, ());
        let smart_account = Address::generate(&e);
        let asset = Address::generate(&e);
        let merchant = Address::generate(&e);
        let other_merchant = Address::generate(&e);
        let verifier = Address::generate(&e);
        let agent_signer = Signer::External(verifier, Bytes::from_array(&e, &[7u8; 32]));

        Self {
            e,
            policy_id,
            smart_account,
            asset,
            merchant,
            other_merchant,
            agent_signer,
            _marker: core::marker::PhantomData,
        }
    }

    fn client(&self) -> MeridianAgentPolicyClient<'_> {
        MeridianAgentPolicyClient::new(&self.e, &self.policy_id)
    }

    fn oz_client(&self) -> OzPolicyClient<'_> {
        OzPolicyClient::new(&self.e, &self.policy_id)
    }

    fn rule(&self, id: u32, context_type: ContextRuleType, valid_until: Option<u32>) -> ContextRule {
        ContextRule {
            id,
            context_type,
            name: String::from_str(&self.e, "agent-usdc"),
            signers: vec![&self.e, self.agent_signer.clone()],
            signer_ids: vec![&self.e, 1],
            policies: vec![&self.e, self.policy_id.clone()],
            policy_ids: vec![&self.e, 0],
            valid_until,
        }
    }

    fn default_params(&self) -> AgentPolicyInstallParams {
        AgentPolicyInstallParams {
            asset: self.asset.clone(),
            max_per_tx: 20_000_000,   // 2 USDC (7 decimals)
            daily_limit: 50_000_000,  // 5 USDC
            period_ledgers: 17_280,   // ~24h
            allowed_merchants: vec![&self.e, self.merchant.clone()],
            expiry_ledger: 0,
        }
    }

    fn install_default(&self, rule_id: u32) -> ContextRule {
        let rule = self.rule(
            rule_id,
            ContextRuleType::CallContract(self.asset.clone()),
            None,
        );
        let params = self.default_params();
        // Install through OZ v0.8.0's `Val`-typed PolicyClient to prove wire compatibility.
        self.oz_client()
            .install(&params.into_val(&self.e), &rule, &self.smart_account);
        rule
    }

    fn transfer_ctx(&self, asset: &Address, from: &Address, to: &Address, amount: i128) -> Context {
        let mut args: Vec<Val> = Vec::new(&self.e);
        args.push_back(from.into_val(&self.e));
        args.push_back(to.into_val(&self.e));
        args.push_back(amount.into_val(&self.e));
        Context::Contract(ContractContext {
            contract: asset.clone(),
            fn_name: symbol_short!("transfer"),
            args,
        })
    }

    fn signers(&self) -> Vec<Signer> {
        vec![&self.e, self.agent_signer.clone()]
    }
}

// ################## INSTALL VALIDATION TESTS ##################

#[test]
fn install_and_views_succeed_via_oz_policy_client() {
    let f = TestFixture::new();
    let rule = f.install_default(1);

    // Management `install` emits 1 contract event (also proves `e.events().all()`
    // genuinely captures emitted contract events in this test harness).
    assert_eq!(f.e.events().all().events().len(), 1);

    let stored = f.client().get_policy(&rule.id, &f.smart_account);
    assert_eq!(stored.asset, f.asset);
    assert_eq!(stored.max_per_tx, 20_000_000);
    assert_eq!(stored.daily_limit, 50_000_000);
    assert_eq!(stored.period_ledgers, 17_280);
    assert_eq!(stored.allowed_merchants, vec![&f.e, f.merchant.clone()]);
    assert_eq!(stored.expiry_ledger, 0);
    assert!(!stored.revoked);
    assert_eq!(stored.receipt_count, 0);

    assert_eq!(f.client().get_spent_in_period(&rule.id, &f.smart_account), 0);
    assert_eq!(f.client().get_receipts(&rule.id, &f.smart_account).len(), 0);
}

#[test]
fn install_accepts_raw_scval_map_matching_ts_wire_layout() {
    // Proves that a TypeScript caller constructing `AgentPolicyInstallParams` as
    // a raw Soroban ScMap (keys sorted alphabetically) and passing it via
    // OpenZeppelin v0.8.0 `add_context_rule(..., policies: Map<Address, Val>)`
    // decodes cleanly with zero XDR errors.
    let f = TestFixture::new();
    let rule = f.rule(
        7,
        ContextRuleType::CallContract(f.asset.clone()),
        Some(200_000),
    );

    let mut raw_map: Map<Symbol, Val> = Map::new(&f.e);
    raw_map.set(
        Symbol::new(&f.e, "allowed_merchants"),
        vec![&f.e, f.merchant.clone()].into_val(&f.e),
    );
    raw_map.set(Symbol::new(&f.e, "asset"), f.asset.into_val(&f.e));
    raw_map.set(Symbol::new(&f.e, "daily_limit"), 50_000_000i128.into_val(&f.e));
    raw_map.set(Symbol::new(&f.e, "expiry_ledger"), 150_000u32.into_val(&f.e));
    raw_map.set(Symbol::new(&f.e, "max_per_tx"), 20_000_000i128.into_val(&f.e));
    raw_map.set(Symbol::new(&f.e, "period_ledgers"), 17_280u32.into_val(&f.e));

    f.oz_client()
        .install(&raw_map.into_val(&f.e), &rule, &f.smart_account);

    let stored = f.client().get_policy(&7, &f.smart_account);
    assert_eq!(stored.asset, f.asset);
    assert_eq!(stored.max_per_tx, 20_000_000);
    assert_eq!(stored.daily_limit, 50_000_000);
    assert_eq!(stored.period_ledgers, 17_280);
    assert_eq!(stored.expiry_ledger, 150_000);
    assert_eq!(stored.allowed_merchants, vec![&f.e, f.merchant.clone()]);
}

#[test]
#[should_panic]
fn revoke_without_smart_account_auth_fails() {
    let e = Env::default();
    let policy_id = e.register(MeridianAgentPolicy, ());
    let client = MeridianAgentPolicyClient::new(&e, &policy_id);
    let smart_account = Address::generate(&e);
    let asset = Address::generate(&e);
    let merchant = Address::generate(&e);
    let rule = ContextRule {
        id: 1,
        context_type: ContextRuleType::CallContract(asset.clone()),
        name: String::from_str(&e, "agent"),
        signers: vec![&e, Signer::Delegated(Address::generate(&e))],
        signer_ids: vec![&e, 1],
        policies: vec![&e, policy_id.clone()],
        policy_ids: vec![&e, 0],
        valid_until: None,
    };
    let params = AgentPolicyInstallParams {
        asset,
        max_per_tx: 10_000_000,
        daily_limit: 50_000_000,
        period_ledgers: 17_280,
        allowed_merchants: vec![&e, merchant],
        expiry_ledger: 0,
    };

    // Install with mocked auth, then clear auths and attempt unauthorized revoke.
    e.mock_all_auths();
    client.install(&params, &rule, &smart_account);
    e.set_auths(&[]);
    client.revoke(&1, &smart_account);
}

#[test]
#[should_panic(expected = "Error(Contract, #4007)")]
fn install_rejects_empty_allowlist() {
    let f = TestFixture::new();
    let rule = f.rule(1, ContextRuleType::CallContract(f.asset.clone()), None);
    let mut params = f.default_params();
    params.allowed_merchants = Vec::new(&f.e);
    f.client().install(&params, &rule, &f.smart_account);
}

#[test]
#[should_panic(expected = "Error(Contract, #4008)")]
fn install_rejects_too_many_merchants() {
    let f = TestFixture::new();
    let rule = f.rule(1, ContextRuleType::CallContract(f.asset.clone()), None);
    let mut params = f.default_params();
    let mut merchants = Vec::new(&f.e);
    for _ in 0..=MAX_ALLOWED_MERCHANTS {
        merchants.push_back(Address::generate(&f.e));
    }
    params.allowed_merchants = merchants;
    f.client().install(&params, &rule, &f.smart_account);
}

#[test]
#[should_panic(expected = "Error(Contract, #4005)")]
fn install_rejects_zero_max_per_tx() {
    let f = TestFixture::new();
    let rule = f.rule(1, ContextRuleType::CallContract(f.asset.clone()), None);
    let mut params = f.default_params();
    params.max_per_tx = 0;
    f.client().install(&params, &rule, &f.smart_account);
}

#[test]
#[should_panic(expected = "Error(Contract, #4005)")]
fn install_rejects_daily_limit_below_max_per_tx() {
    let f = TestFixture::new();
    let rule = f.rule(1, ContextRuleType::CallContract(f.asset.clone()), None);
    let mut params = f.default_params();
    params.max_per_tx = 30_000_000;
    params.daily_limit = 20_000_000;
    f.client().install(&params, &rule, &f.smart_account);
}

#[test]
#[should_panic(expected = "Error(Contract, #4006)")]
fn install_rejects_zero_period_ledgers() {
    let f = TestFixture::new();
    let rule = f.rule(1, ContextRuleType::CallContract(f.asset.clone()), None);
    let mut params = f.default_params();
    params.period_ledgers = 0;
    f.client().install(&params, &rule, &f.smart_account);
}

#[test]
#[should_panic(expected = "Error(Contract, #4004)")]
fn install_rejects_asset_mismatch() {
    let f = TestFixture::new();
    let wrong_asset = Address::generate(&f.e);
    let rule = f.rule(1, ContextRuleType::CallContract(wrong_asset), None);
    let params = f.default_params();
    f.client().install(&params, &rule, &f.smart_account);
}

#[test]
#[should_panic(expected = "Error(Contract, #4003)")]
fn install_rejects_non_call_contract_rule_default() {
    let f = TestFixture::new();
    let rule = f.rule(1, ContextRuleType::Default, None);
    let params = f.default_params();
    f.client().install(&params, &rule, &f.smart_account);
}

#[test]
#[should_panic(expected = "Error(Contract, #4003)")]
fn install_rejects_create_contract_external_ref_rule() {
    // Also exercises the OZ v0.8.0 `CreateContractExternalRef(Address, String)` enum variant.
    let f = TestFixture::new();
    let rule = f.rule(
        1,
        ContextRuleType::CreateContractExternalRef(
            Address::generate(&f.e),
            String::from_str(&f.e, "tag-v1"),
        ),
        None,
    );
    let params = f.default_params();
    f.client().install(&params, &rule, &f.smart_account);
}

#[test]
#[should_panic(expected = "Error(Contract, #4010)")]
fn install_rejects_already_expired_ledger() {
    let f = TestFixture::new();
    let rule = f.rule(1, ContextRuleType::CallContract(f.asset.clone()), None);
    let mut params = f.default_params();
    params.expiry_ledger = 99_999; // current ledger is 100_000
    f.client().install(&params, &rule, &f.smart_account);
}

#[test]
#[should_panic(expected = "Error(Contract, #4002)")]
fn install_rejects_duplicate_installation() {
    let f = TestFixture::new();
    let rule = f.install_default(1);
    let params = f.default_params();
    f.client().install(&params, &rule, &f.smart_account);
}

// ################## CRITICAL X402 ZERO-EVENT & HAPPY PATH TESTS ##################

#[test]
fn enforce_valid_transfer_emits_zero_contract_events_and_records_receipt() {
    let f = TestFixture::new();
    let rule = f.install_default(1);

    let ctx = f.transfer_ctx(&f.asset, &f.smart_account, &f.merchant, 10_000_000);
    f.oz_client()
        .enforce(&ctx, &f.signers(), &rule, &f.smart_account);

    // CRITICAL X402 INVARIANT: `enforce()` MUST emit ZERO contract events!
    // In Soroban `Env`, `e.events().all()` captures events emitted during the
    // most recent top-level contract invocation.
    assert!(
        f.e.events().all().events().is_empty(),
        "x402 facilitator incompatibility: enforce() MUST emit ZERO contract events!"
    );

    assert_eq!(
        f.client().get_spent_in_period(&rule.id, &f.smart_account),
        10_000_000
    );

    let receipts = f.client().get_receipts(&rule.id, &f.smart_account);
    assert_eq!(receipts.len(), 1);
    let r = receipts.get(0).unwrap();
    assert_eq!(r.seq, 1);
    assert_eq!(r.recipient, f.merchant);
    assert_eq!(r.amount, 10_000_000);
    assert_eq!(r.ledger, 100_000);
    assert_eq!(r.timestamp, 1_750_000_000);

    // Second transfer on same ledger (coalesces spend bucket, increments receipt seq)
    let ctx2 = f.transfer_ctx(&f.asset, &f.smart_account, &f.merchant, 20_000_000);
    f.oz_client()
        .enforce(&ctx2, &f.signers(), &rule, &f.smart_account);
    assert!(f.e.events().all().events().is_empty());

    assert_eq!(
        f.client().get_spent_in_period(&rule.id, &f.smart_account),
        30_000_000
    );
    let receipts = f.client().get_receipts(&rule.id, &f.smart_account);
    assert_eq!(receipts.len(), 2);
    assert_eq!(receipts.get(1).unwrap().seq, 2);
    assert_eq!(receipts.get(1).unwrap().amount, 20_000_000);
}

// ################## ALL REFUSAL PATH TESTS ##################

#[test]
#[should_panic(expected = "Error(Contract, #4001)")]
fn enforce_rejects_not_installed() {
    let f = TestFixture::new();
    let rule = f.rule(99, ContextRuleType::CallContract(f.asset.clone()), None);
    let ctx = f.transfer_ctx(&f.asset, &f.smart_account, &f.merchant, 10_000_000);
    f.client()
        .enforce(&ctx, &f.signers(), &rule, &f.smart_account);
}

#[test]
#[should_panic(expected = "Error(Contract, #4011)")]
fn enforce_rejects_empty_authenticated_signers() {
    let f = TestFixture::new();
    let rule = f.install_default(1);
    let ctx = f.transfer_ctx(&f.asset, &f.smart_account, &f.merchant, 10_000_000);
    f.client()
        .enforce(&ctx, &Vec::new(&f.e), &rule, &f.smart_account);
}

#[test]
#[should_panic(expected = "Error(Contract, #4019)")]
fn enforce_rejects_over_per_tx_cap() {
    let f = TestFixture::new();
    let rule = f.install_default(1);
    // max_per_tx is 20_000_000; 20_000_001 must fail
    let ctx = f.transfer_ctx(&f.asset, &f.smart_account, &f.merchant, 20_000_001);
    f.client()
        .enforce(&ctx, &f.signers(), &rule, &f.smart_account);
}

#[test]
#[should_panic(expected = "Error(Contract, #4020)")]
fn enforce_rejects_cumulative_over_daily_limit() {
    let f = TestFixture::new();
    let rule = f.install_default(1);
    // daily_limit is 50_000_000, max_per_tx is 20_000_000
    let ctx20 = f.transfer_ctx(&f.asset, &f.smart_account, &f.merchant, 20_000_000);
    f.client()
        .enforce(&ctx20, &f.signers(), &rule, &f.smart_account);
    f.client()
        .enforce(&ctx20, &f.signers(), &rule, &f.smart_account);
    // Spent 40_000_000; next 10_000_001 pushes to 50_000_001 > 50_000_000
    let ctx_over = f.transfer_ctx(&f.asset, &f.smart_account, &f.merchant, 10_000_001);
    f.client()
        .enforce(&ctx_over, &f.signers(), &rule, &f.smart_account);
}

#[test]
#[should_panic(expected = "Error(Contract, #4017)")]
fn enforce_rejects_unallowlisted_merchant() {
    let f = TestFixture::new();
    let rule = f.install_default(1);
    let ctx = f.transfer_ctx(&f.asset, &f.smart_account, &f.other_merchant, 10_000_000);
    f.client()
        .enforce(&ctx, &f.signers(), &rule, &f.smart_account);
}

#[test]
#[should_panic(expected = "Error(Contract, #4013)")]
fn enforce_rejects_wrong_asset() {
    let f = TestFixture::new();
    let rule = f.install_default(1);
    let fake_token = Address::generate(&f.e);
    let ctx = f.transfer_ctx(&fake_token, &f.smart_account, &f.merchant, 10_000_000);
    f.client()
        .enforce(&ctx, &f.signers(), &rule, &f.smart_account);
}

#[test]
#[should_panic(expected = "Error(Contract, #4014)")]
fn enforce_rejects_wrong_fn_name_approve() {
    let f = TestFixture::new();
    let rule = f.install_default(1);
    let mut args: Vec<Val> = Vec::new(&f.e);
    args.push_back(f.smart_account.into_val(&f.e));
    args.push_back(f.merchant.into_val(&f.e));
    args.push_back(10_000_000i128.into_val(&f.e));
    let ctx = Context::Contract(ContractContext {
        contract: f.asset.clone(),
        fn_name: Symbol::new(&f.e, "approve"),
        args,
    });
    f.client()
        .enforce(&ctx, &f.signers(), &rule, &f.smart_account);
}

#[test]
#[should_panic(expected = "Error(Contract, #4012)")]
fn enforce_rejects_non_contract_context() {
    let f = TestFixture::new();
    let rule = f.install_default(1);
    let ctx = Context::CreateContractHostFn(CreateContractHostFnContext {
        salt: BytesN::from_array(&f.e, &[1u8; 32]),
        executable: ContractExecutable::Wasm(BytesN::from_array(&f.e, &[2u8; 32])),
    });
    f.client()
        .enforce(&ctx, &f.signers(), &rule, &f.smart_account);
}

#[test]
#[should_panic(expected = "Error(Contract, #4015)")]
fn enforce_rejects_wrong_args_length() {
    let f = TestFixture::new();
    let rule = f.install_default(1);
    let mut args: Vec<Val> = Vec::new(&f.e);
    args.push_back(f.smart_account.into_val(&f.e));
    args.push_back(f.merchant.into_val(&f.e));
    let ctx = Context::Contract(ContractContext {
        contract: f.asset.clone(),
        fn_name: symbol_short!("transfer"),
        args,
    });
    f.client()
        .enforce(&ctx, &f.signers(), &rule, &f.smart_account);
}

#[test]
#[should_panic(expected = "Error(Contract, #4015)")]
fn enforce_rejects_malformed_arg_types() {
    let f = TestFixture::new();
    let rule = f.install_default(1);
    let mut args: Vec<Val> = Vec::new(&f.e);
    args.push_back(f.smart_account.into_val(&f.e));
    args.push_back(f.merchant.into_val(&f.e));
    args.push_back(symbol_short!("not_i128").into_val(&f.e));
    let ctx = Context::Contract(ContractContext {
        contract: f.asset.clone(),
        fn_name: symbol_short!("transfer"),
        args,
    });
    f.client()
        .enforce(&ctx, &f.signers(), &rule, &f.smart_account);
}

#[test]
#[should_panic(expected = "Error(Contract, #4016)")]
fn enforce_rejects_wrong_sender() {
    let f = TestFixture::new();
    let rule = f.install_default(1);
    let stranger = Address::generate(&f.e);
    let ctx = f.transfer_ctx(&f.asset, &stranger, &f.merchant, 10_000_000);
    f.client()
        .enforce(&ctx, &f.signers(), &rule, &f.smart_account);
}

#[test]
#[should_panic(expected = "Error(Contract, #4018)")]
fn enforce_rejects_zero_amount() {
    let f = TestFixture::new();
    let rule = f.install_default(1);
    let ctx = f.transfer_ctx(&f.asset, &f.smart_account, &f.merchant, 0);
    f.client()
        .enforce(&ctx, &f.signers(), &rule, &f.smart_account);
}

#[test]
#[should_panic(expected = "Error(Contract, #4018)")]
fn enforce_rejects_negative_amount() {
    let f = TestFixture::new();
    let rule = f.install_default(1);
    let ctx = f.transfer_ctx(&f.asset, &f.smart_account, &f.merchant, -100);
    f.client()
        .enforce(&ctx, &f.signers(), &rule, &f.smart_account);
}

#[test]
#[should_panic(expected = "Error(Contract, #4010)")]
fn enforce_rejects_expired_policy_ledger() {
    let f = TestFixture::new();
    let rule = f.rule(1, ContextRuleType::CallContract(f.asset.clone()), None);
    let mut params = f.default_params();
    params.expiry_ledger = 100_050;
    f.client().install(&params, &rule, &f.smart_account);

    // At ledger 100_050 (inclusive), transfer still succeeds.
    f.e.ledger().with_mut(|li| li.sequence_number = 100_050);
    let ctx = f.transfer_ctx(&f.asset, &f.smart_account, &f.merchant, 10_000_000);
    f.client()
        .enforce(&ctx, &f.signers(), &rule, &f.smart_account);
    assert!(f.e.events().all().events().is_empty());

    // At ledger 100_051 (> expiry_ledger), transfer MUST fail with PolicyExpired.
    f.e.ledger().with_mut(|li| li.sequence_number = 100_051);
    f.client()
        .enforce(&ctx, &f.signers(), &rule, &f.smart_account);
}

// ################## ROLLING WINDOW ROLL-OVER TESTS ##################

#[test]
fn rolling_window_restores_budget_after_period_ledgers() {
    let f = TestFixture::new();
    let rule = f.install_default(1); // daily_limit = 50_000_000, period = 17_280

    // Ledger 100_000: spend 20M
    let ctx20 = f.transfer_ctx(&f.asset, &f.smart_account, &f.merchant, 20_000_000);
    f.client()
        .enforce(&ctx20, &f.signers(), &rule, &f.smart_account);
    assert!(f.e.events().all().events().is_empty());

    // Ledger 105_000: spend 20M (total active = 40M)
    f.e.ledger().with_mut(|li| li.sequence_number = 105_000);
    f.client()
        .enforce(&ctx20, &f.signers(), &rule, &f.smart_account);
    assert!(f.e.events().all().events().is_empty());
    assert_eq!(
        f.client().get_spent_in_period(&rule.id, &f.smart_account),
        40_000_000
    );

    // Ledger 117_279 (17_279 ledgers after first spend — still in window!): 20M must fail
    f.e.ledger().with_mut(|li| li.sequence_number = 117_279);
    let res = f
        .client()
        .try_enforce(&ctx20, &f.signers(), &rule, &f.smart_account);
    assert_eq!(
        res,
        Err(Ok(Error::from_contract_error(
            AgentPolicyError::DailyLimitExceeded as u32
        )))
    );

    // Ledger 117_280 (exact period_ledgers after first spend!): first 20M expires!
    // Active spend drops to 20M (from ledger 105_000), so another 20M succeeds!
    f.e.ledger().with_mut(|li| li.sequence_number = 117_280);
    assert_eq!(
        f.client().get_spent_in_period(&rule.id, &f.smart_account),
        20_000_000
    );
    f.client()
        .enforce(&ctx20, &f.signers(), &rule, &f.smart_account);
    assert!(f.e.events().all().events().is_empty());
    assert_eq!(
        f.client().get_spent_in_period(&rule.id, &f.smart_account),
        40_000_000
    );

    // Ledger 135_000: both previous spends expired, full 50M budget restored!
    f.e.ledger().with_mut(|li| li.sequence_number = 135_000);
    assert_eq!(
        f.client().get_spent_in_period(&rule.id, &f.smart_account),
        0
    );
}

#[test]
fn rolling_window_handles_ledger_zero_without_premature_eviction() {
    let f = TestFixture::new();
    f.e.ledger().with_mut(|li| li.sequence_number = 0);
    let rule = f.install_default(1);

    let ctx20 = f.transfer_ctx(&f.asset, &f.smart_account, &f.merchant, 20_000_000);
    f.client()
        .enforce(&ctx20, &f.signers(), &rule, &f.smart_account);
    f.client()
        .enforce(&ctx20, &f.signers(), &rule, &f.smart_account);

    // Ledger 50 is still < period_ledgers (17_280), so earlier 40M MUST still count!
    f.e.ledger().with_mut(|li| li.sequence_number = 50);
    assert_eq!(
        f.client().get_spent_in_period(&rule.id, &f.smart_account),
        40_000_000
    );
    let res = f
        .client()
        .try_enforce(&ctx20, &f.signers(), &rule, &f.smart_account);
    assert_eq!(
        res,
        Err(Ok(Error::from_contract_error(
            AgentPolicyError::DailyLimitExceeded as u32
        )))
    );
}

// ################## REVOKE / UNREVOKE / UPDATE / UNINSTALL TESTS ##################

#[test]
fn revoke_blocks_and_unrevoke_restores_enforcement() {
    let f = TestFixture::new();
    let rule = f.install_default(1);
    let ctx = f.transfer_ctx(&f.asset, &f.smart_account, &f.merchant, 10_000_000);

    // Works initially (zero events)
    f.client()
        .enforce(&ctx, &f.signers(), &rule, &f.smart_account);
    assert!(f.e.events().all().events().is_empty());

    // Revoke immediately blocks
    f.client().revoke(&rule.id, &f.smart_account);
    assert!(f.client().get_policy(&rule.id, &f.smart_account).revoked);

    let res = f
        .client()
        .try_enforce(&ctx, &f.signers(), &rule, &f.smart_account);
    assert_eq!(
        res,
        Err(Ok(Error::from_contract_error(
            AgentPolicyError::PolicyRevoked as u32
        )))
    );

    // Unrevoke restores enforcement
    f.client().unrevoke(&rule.id, &f.smart_account);
    assert!(!f.client().get_policy(&rule.id, &f.smart_account).revoked);

    f.client()
        .enforce(&ctx, &f.signers(), &rule, &f.smart_account);
    assert!(f.e.events().all().events().is_empty());
    assert_eq!(
        f.client().get_spent_in_period(&rule.id, &f.smart_account),
        20_000_000
    );
}

#[test]
fn update_policy_updates_caps_merchants_and_expiry_preserving_spend() {
    let f = TestFixture::new();
    let rule = f.install_default(1);

    let ctx10 = f.transfer_ctx(&f.asset, &f.smart_account, &f.merchant, 10_000_000);
    f.client()
        .enforce(&ctx10, &f.signers(), &rule, &f.smart_account);

    // Add `other_merchant`, raise per-tx cap to 30M, daily limit to 60M, set expiry
    f.client().update_policy(
        &rule.id,
        &f.smart_account,
        &30_000_000,
        &60_000_000,
        &vec![&f.e, f.merchant.clone(), f.other_merchant.clone()],
        &100_500,
    );

    let updated = f.client().get_policy(&rule.id, &f.smart_account);
    assert_eq!(updated.max_per_tx, 30_000_000);
    assert_eq!(updated.daily_limit, 60_000_000);
    assert_eq!(updated.expiry_ledger, 100_500);
    assert_eq!(updated.receipt_count, 1);
    assert_eq!(
        f.client().get_spent_in_period(&rule.id, &f.smart_account),
        10_000_000
    );

    // Transfer of 25M to newly allowlisted `other_merchant` now succeeds with ZERO events
    let ctx25 = f.transfer_ctx(&f.asset, &f.smart_account, &f.other_merchant, 25_000_000);
    f.client()
        .enforce(&ctx25, &f.signers(), &rule, &f.smart_account);
    assert!(f.e.events().all().events().is_empty());
    assert_eq!(
        f.client().get_spent_in_period(&rule.id, &f.smart_account),
        35_000_000
    );
}

#[test]
fn uninstall_clears_storage_and_allows_reinstall() {
    let f = TestFixture::new();
    let rule = f.install_default(1);

    let ctx10 = f.transfer_ctx(&f.asset, &f.smart_account, &f.merchant, 10_000_000);
    f.client()
        .enforce(&ctx10, &f.signers(), &rule, &f.smart_account);

    f.oz_client().uninstall(&rule, &f.smart_account);

    assert_eq!(
        f.client().try_get_policy(&rule.id, &f.smart_account),
        Err(Ok(Error::from_contract_error(
            AgentPolicyError::NotInstalled as u32
        )))
    );
    assert_eq!(
        f.client()
            .try_enforce(&ctx10, &f.signers(), &rule, &f.smart_account),
        Err(Ok(Error::from_contract_error(
            AgentPolicyError::NotInstalled as u32
        )))
    );

    // Reinstall starts clean (0 spent, 0 receipts)
    let _ = f.install_default(1);
    assert_eq!(
        f.client().get_spent_in_period(&rule.id, &f.smart_account),
        0
    );
    assert_eq!(f.client().get_receipts(&rule.id, &f.smart_account).len(), 0);
}

#[test]
fn receipt_ring_buffer_caps_at_max_receipts_and_keeps_latest() {
    let f = TestFixture::new();
    let rule = f.rule(1, ContextRuleType::CallContract(f.asset.clone()), None);
    let params = AgentPolicyInstallParams {
        asset: f.asset.clone(),
        max_per_tx: 1_000,
        daily_limit: 1_000_000,
        period_ledgers: 17_280,
        allowed_merchants: vec![&f.e, f.merchant.clone()],
        expiry_ledger: 0,
    };
    f.client().install(&params, &rule, &f.smart_account);

    let total_txs = MAX_RECEIPTS + 15;
    for i in 1..=total_txs {
        let ctx = f.transfer_ctx(&f.asset, &f.smart_account, &f.merchant, i as i128);
        f.client()
            .enforce(&ctx, &f.signers(), &rule, &f.smart_account);
        assert!(f.e.events().all().events().is_empty());
    }

    let policy = f.client().get_policy(&rule.id, &f.smart_account);
    assert_eq!(policy.receipt_count, total_txs as u64);

    let receipts = f.client().get_receipts(&rule.id, &f.smart_account);
    assert_eq!(receipts.len(), MAX_RECEIPTS);
    // Oldest retained receipt is seq = 16, newest is seq = 115.
    assert_eq!(receipts.get(0).unwrap().seq, 16);
    assert_eq!(receipts.get(MAX_RECEIPTS - 1).unwrap().seq, total_txs as u64);
    assert_eq!(
        receipts.get(MAX_RECEIPTS - 1).unwrap().amount,
        total_txs as i128
    );
}
