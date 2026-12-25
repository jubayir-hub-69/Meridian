#![cfg(test)]

extern crate std;

use std::string::ToString;

use super::*;
use soroban_sdk::{
    testutils::{
        Address as _, AuthorizedFunction, AuthorizedInvocation, Events as _, Ledger as _,
        MockAuth, MockAuthInvoke, MuxedAddress as _,
    },
    token::{StellarAssetClient, TokenClient},
    xdr::{ContractEventBody, ScVal},
    Address, BytesN, Env, IntoVal, MuxedAddress, String, Symbol, TryFromVal, Vec,
};

fn setup_fixture() -> (Env, Address, Address, Address, Address) {
    let env = Env::default();
    env.ledger().with_mut(|li| {
        li.sequence_number = 100;
        li.timestamp = 1_700_000_000;
    });

    let router_id = env.register(InvoiceRouter, ());
    let issuer = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(issuer);
    let token_id = sac.address();

    // Address::generate creates C... contract addresses (matching Smart Account owners).
    let owner = Address::generate(&env);
    let payer = Address::generate(&env);

    (env, router_id, token_id, owner, payer)
}

fn str_s(env: &Env, s: &str) -> String {
    String::from_str(env, s)
}

/// Searches all recorded contract events for a SAC `transfer` event from
/// `token_id` and returns `(from, to, amount, to_muxed_id)` if found.
fn find_sac_transfer_event(
    env: &Env,
    token_id: &Address,
) -> Option<(Address, Address, i128, Option<u64>)> {
    let events = env.events().all().filter_by_contract(token_id);

    for event in events.events().iter() {
        let ContractEventBody::V0(body) = &event.body;
        if body.topics.len() < 3 {
            continue;
        }
        let Ok(topic0) = Symbol::try_from_val(env, &body.topics[0]) else {
            continue;
        };
        if topic0 != Symbol::new(env, "transfer") {
            continue;
        }
        let from = Address::try_from_val(env, &body.topics[1]).ok()?;
        let to = Address::try_from_val(env, &body.topics[2]).ok()?;

        match &body.data {
            ScVal::I128(parts) => {
                let amount = (i128::from(parts.hi) << 64) | i128::from(parts.lo);
                return Some((from, to, amount, None));
            }
            ScVal::Map(Some(entries)) => {
                let mut amount: Option<i128> = None;
                let mut to_muxed_id: Option<u64> = None;
                for entry in entries.iter() {
                    if let Ok(key) = Symbol::try_from_val(env, &entry.key) {
                        if key == Symbol::new(env, "amount") {
                            if let ScVal::I128(parts) = &entry.val {
                                amount =
                                    Some((i128::from(parts.hi) << 64) | i128::from(parts.lo));
                            }
                        } else if key == Symbol::new(env, "to_muxed_id") {
                            if let ScVal::U64(id) = &entry.val {
                                to_muxed_id = Some(*id);
                            }
                        }
                    }
                }
                return Some((from, to, amount?, to_muxed_id));
            }
            _ => continue,
        }
    }
    None
}

#[test]
fn test_create_invoice_monotonic_ids_and_validation() {
    let (env, router_id, token_id, owner, _payer) = setup_fixture();
    env.mock_all_auths();
    let client = InvoiceRouterClient::new(&env, &router_id);

    assert_eq!(client.next_invoice_id(), FIRST_INVOICE_ID);
    assert_eq!(client.list_owner_invoices(&owner), Vec::new(&env));
    assert_eq!(client.get_invoice(&1001), None);
    assert_eq!(client.get_receipt(&1001), None);

    // Validation failures:
    // 1. Non-positive expected_amount
    assert_eq!(
        client.try_create_invoice(&owner, &str_s(&env, "Inv 1"), &token_id, &0, &str_s(&env, ""), &0),
        Err(Ok(InvoiceError::InvalidAmount))
    );
    assert_eq!(
        client.try_create_invoice(&owner, &str_s(&env, "Inv 1"), &token_id, &-500, &str_s(&env, ""), &0),
        Err(Ok(InvoiceError::InvalidAmount))
    );

    // 2. Empty label or > 64 bytes
    assert_eq!(
        client.try_create_invoice(&owner, &str_s(&env, ""), &token_id, &100, &str_s(&env, ""), &0),
        Err(Ok(InvoiceError::InvalidLabel))
    );
    let label_65 = "a".repeat(65);
    assert_eq!(
        client.try_create_invoice(&owner, &str_s(&env, &label_65), &token_id, &100, &str_s(&env, ""), &0),
        Err(Ok(InvoiceError::InvalidLabel))
    );

    // 3. memo_note > 128 bytes
    let memo_129 = "m".repeat(129);
    assert_eq!(
        client.try_create_invoice(&owner, &str_s(&env, "Inv"), &token_id, &100, &str_s(&env, &memo_129), &0),
        Err(Ok(InvoiceError::InvalidMemoNote))
    );

    // 4. expires_at <= current timestamp (non-zero)
    assert_eq!(
        client.try_create_invoice(&owner, &str_s(&env, "Inv"), &token_id, &100, &str_s(&env, ""), &1_700_000_000),
        Err(Ok(InvoiceError::InvalidExpiry))
    );
    assert_eq!(
        client.try_create_invoice(&owner, &str_s(&env, "Inv"), &token_id, &100, &str_s(&env, ""), &1_699_999_999),
        Err(Ok(InvoiceError::InvalidExpiry))
    );

    // Counter must remain untouched after failed calls.
    assert_eq!(client.next_invoice_id(), 1001);

    // Valid invoice #1 (boundary: 64-byte label, 128-byte memo, expires_at = 0)
    let label_64 = "L".repeat(64);
    let memo_128 = "M".repeat(128);
    let id1 = client.create_invoice(
        &owner,
        &str_s(&env, &label_64),
        &token_id,
        &10_000_000,
        &str_s(&env, &memo_128),
        &0,
    );
    assert_eq!(id1, 1001);
    assert_eq!(client.next_invoice_id(), 1002);

    // Valid invoice #2 (future expiry)
    let id2 = client.create_invoice(
        &owner,
        &str_s(&env, "Q4 Retainer"),
        &token_id,
        &25_000_000,
        &str_s(&env, "Net-15 USDC"),
        &1_700_003_600,
    );
    assert_eq!(id2, 1002);
    assert_eq!(client.next_invoice_id(), 1003);

    let inv1 = client.get_invoice(&1001).expect("invoice 1001 must exist");
    assert_eq!(inv1.id, 1001);
    assert_eq!(inv1.owner, owner);
    assert_eq!(inv1.asset, token_id);
    assert_eq!(inv1.expected_amount, 10_000_000);
    assert_eq!(inv1.paid_amount, 0);
    assert_eq!(inv1.status, InvoiceStatus::Open);
    assert_eq!(inv1.created_ledger, 100);
    assert_eq!(inv1.created_ts, 1_700_000_000);
    assert_eq!(inv1.expires_at, 0);
    assert_eq!(inv1.payer, None);
    assert_eq!(inv1.paid_ledger, None);

    let mut expected_list = Vec::new(&env);
    expected_list.push_back(1001);
    expected_list.push_back(1002);
    assert_eq!(client.list_owner_invoices(&owner), expected_list);
}

#[test]
fn test_cap84_muxed_address_derivation_contract_and_account() {
    let (env, router_id, token_id, contract_owner, _payer) = setup_fixture();
    env.mock_all_auths();
    let client = InvoiceRouterClient::new(&env, &router_id);

    // 1. Contract owner (C...) -> CAP-84 W... muxed contract address
    let inv_c = client.create_invoice(
        &contract_owner,
        &str_s(&env, "Smart Account Invoice"),
        &token_id,
        &5_000_000,
        &str_s(&env, "CAP-84 W..."),
        &0,
    );
    let muxed_c = client.get_muxed_address(&inv_c);
    let strkey_c = client.get_muxed_strkey(&inv_c);
    let expected_c = MuxedAddress::new(&contract_owner, inv_c);

    assert_eq!(muxed_c, expected_c);
    assert_eq!(muxed_c.address(), contract_owner);
    assert_eq!(muxed_c.id(), Some(inv_c));
    assert_eq!(strkey_c, expected_c.to_strkey());
    assert!(
        strkey_c.to_string().starts_with('W'),
        "expected CAP-84 W... strkey for contract owner, got {strkey_c}"
    );

    // 2. Classic Stellar account owner (G...) -> M... muxed account address
    let g_owner = Address::from_str(
        &env,
        "GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ",
    );
    let inv_g = client.create_invoice(
        &g_owner,
        &str_s(&env, "Classic Account Invoice"),
        &token_id,
        &5_000_000,
        &str_s(&env, "M... muxed"),
        &0,
    );
    let muxed_g = client.get_muxed_address(&inv_g);
    let strkey_g = client.get_muxed_strkey(&inv_g);
    let expected_g = MuxedAddress::new(&g_owner, inv_g);

    assert_eq!(muxed_g, expected_g);
    assert_eq!(muxed_g.address(), g_owner);
    assert_eq!(muxed_g.id(), Some(inv_g));
    assert_eq!(strkey_g, expected_g.to_strkey());
    assert!(
        strkey_g.to_string().starts_with('M'),
        "expected M... strkey for G... account owner, got {strkey_g}"
    );

    // Non-existent invoice returns InvoiceNotFound
    assert_eq!(
        client.try_get_muxed_address(&9999),
        Err(Ok(InvoiceError::InvoiceNotFound))
    );
    assert_eq!(
        client.try_get_muxed_strkey(&9999),
        Err(Ok(InvoiceError::InvoiceNotFound))
    );
}

#[test]
fn test_pay_invoice_real_sac_cap84_event_and_replay_rejection() {
    let (env, router_id, token_id, owner, payer) = setup_fixture();
    env.mock_all_auths();

    let router = InvoiceRouterClient::new(&env, &router_id);
    let token = TokenClient::new(&env, &token_id);
    let token_admin = StellarAssetClient::new(&env, &token_id);

    // Mint 100 USDC (7 decimals) to payer via real SAC
    token_admin.mint(&payer, &1_000_000_000);
    assert_eq!(token.balance(&payer), 1_000_000_000);
    assert_eq!(token.balance(&owner), 0);

    let invoice_id = router.create_invoice(
        &owner,
        &str_s(&env, "Design Sprint"),
        &token_id,
        &250_000_000,
        &str_s(&env, "CAP-84 atomic pay"),
        &1_700_086_400,
    );

    // Advance ledger & timestamp slightly (still before expiry)
    env.ledger().with_mut(|li| {
        li.sequence_number = 105;
        li.timestamp = 1_700_000_500;
    });

    // Execute atomic pay_invoice (with slight tip/overpayment allowed: 260_000_000 >= 250_000_000)
    let receipt = router.pay_invoice(&payer, &invoice_id, &260_000_000);

    // 1. Verify native SAC emitted CAP-84 transfer event with to_muxed_id == invoice_id!
    // (Must inspect env.events().all() immediately after invocation before subsequent client calls.)
    let sac_evt = find_sac_transfer_event(&env, &token_id)
        .expect("SAC must emit a transfer event during pay_invoice");
    assert_eq!(sac_evt.0, payer);
    assert_eq!(sac_evt.1, owner);
    assert_eq!(sac_evt.2, 260_000_000);
    assert_eq!(
        sac_evt.3,
        Some(invoice_id),
        "SAC transfer event must carry CAP-84 to_muxed_id == invoice_id"
    );

    // Verify InvoicePaid event was also emitted by InvoiceRouter in the same invocation.
    let router_events = env.events().all().filter_by_contract(&router_id);
    assert_eq!(router_events.events().len(), 1);

    // 2. Verify real SAC balances moved
    assert_eq!(token.balance(&payer), 740_000_000);
    assert_eq!(token.balance(&owner), 260_000_000);

    // 3. Verify receipt & stored invoice state
    assert_eq!(receipt.invoice_id, invoice_id);
    assert_eq!(receipt.payer, payer);
    assert_eq!(receipt.recipient, owner);
    assert_eq!(receipt.asset, token_id);
    assert_eq!(receipt.amount, 260_000_000);
    assert_eq!(receipt.ledger, 105);
    assert_eq!(receipt.timestamp, 1_700_000_500);
    assert_eq!(receipt.tx_ref, None);
    assert_eq!(router.get_receipt(&invoice_id), Some(receipt));

    let paid_inv = router.get_invoice(&invoice_id).unwrap();
    assert_eq!(paid_inv.status, InvoiceStatus::Paid);
    assert_eq!(paid_inv.paid_amount, 260_000_000);
    assert_eq!(paid_inv.payer, Some(payer.clone()));
    assert_eq!(paid_inv.paid_ledger, Some(105));

    // 4. Replay / double-pay must fail with InvoiceNotOpen and leave balances untouched
    assert_eq!(
        router.try_pay_invoice(&payer, &invoice_id, &260_000_000),
        Err(Ok(InvoiceError::InvoiceNotOpen))
    );
    assert_eq!(token.balance(&payer), 740_000_000);
    assert_eq!(token.balance(&owner), 260_000_000);
}

#[test]
fn test_pay_invoice_explicit_auth_tree_with_muxed_subinvocation() {
    let (env, router_id, token_id, owner, payer) = setup_fixture();
    let router = InvoiceRouterClient::new(&env, &router_id);
    let token = TokenClient::new(&env, &token_id);
    let token_admin = StellarAssetClient::new(&env, &token_id);

    // Mint & create invoice with explicit mock_auths
    token_admin.mock_all_auths().mint(&payer, &50_000_000);
    let invoice_id = router
        .mock_auths(&[MockAuth {
            address: &owner,
            invoke: &MockAuthInvoke {
                contract: &router_id,
                fn_name: "create_invoice",
                args: (
                    owner.clone(),
                    str_s(&env, "Strict Auth"),
                    token_id.clone(),
                    10_000_000i128,
                    str_s(&env, "note"),
                    0u64,
                )
                    .into_val(&env),
                sub_invokes: &[],
            },
        }])
        .create_invoice(
            &owner,
            &str_s(&env, "Strict Auth"),
            &token_id,
            &10_000_000,
            &str_s(&env, "note"),
            &0,
        );

    let expected_mux = MuxedAddress::new(&owner, invoice_id);

    // Verify pay_invoice requires payer auth over pay_invoice -> sub-invocation SAC::transfer(payer, W..., amount)
    router
        .mock_auths(&[MockAuth {
            address: &payer,
            invoke: &MockAuthInvoke {
                contract: &router_id,
                fn_name: "pay_invoice",
                args: (payer.clone(), invoice_id, 10_000_000i128).into_val(&env),
                sub_invokes: &[MockAuthInvoke {
                    contract: &token_id,
                    fn_name: "transfer",
                    args: (payer.clone(), expected_mux.clone(), 10_000_000i128).into_val(&env),
                    sub_invokes: &[],
                }],
            },
        }])
        .pay_invoice(&payer, &invoice_id, &10_000_000);

    assert_eq!(
        env.auths(),
        std::vec![(
            payer.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    router_id.clone(),
                    Symbol::new(&env, "pay_invoice"),
                    (payer.clone(), invoice_id, 10_000_000i128).into_val(&env),
                )),
                sub_invocations: std::vec![AuthorizedInvocation {
                    function: AuthorizedFunction::Contract((
                        token_id.clone(),
                        Symbol::new(&env, "transfer"),
                        (payer.clone(), expected_mux, 10_000_000i128).into_val(&env),
                    )),
                    sub_invocations: std::vec![],
                }],
            }
        )]
    );
    assert_eq!(token.balance(&owner), 10_000_000);
}

#[test]
fn test_pay_invoice_expiry_underpayment_and_not_found() {
    let (env, router_id, token_id, owner, payer) = setup_fixture();
    env.mock_all_auths();

    let router = InvoiceRouterClient::new(&env, &router_id);
    let token = TokenClient::new(&env, &token_id);
    let token_admin = StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&payer, &500_000_000);

    // Non-existent invoice
    assert_eq!(
        router.try_pay_invoice(&payer, &4242, &100_000),
        Err(Ok(InvoiceError::InvoiceNotFound))
    );

    let inv_exp = router.create_invoice(
        &owner,
        &str_s(&env, "Expiring"),
        &token_id,
        &100_000_000,
        &str_s(&env, ""),
        &1_700_001_000,
    );

    // Underpayment & non-positive amounts fail with InsufficientPayment
    assert_eq!(
        router.try_pay_invoice(&payer, &inv_exp, &0),
        Err(Ok(InvoiceError::InsufficientPayment))
    );
    assert_eq!(
        router.try_pay_invoice(&payer, &inv_exp, &-1),
        Err(Ok(InvoiceError::InsufficientPayment))
    );
    assert_eq!(
        router.try_pay_invoice(&payer, &inv_exp, &99_999_999),
        Err(Ok(InvoiceError::InsufficientPayment))
    );

    // Advance timestamp to exact expiry boundary -> fails with InvoiceExpired
    env.ledger().with_mut(|li| {
        li.timestamp = 1_700_001_000;
    });
    assert_eq!(
        router.try_pay_invoice(&payer, &inv_exp, &100_000_000),
        Err(Ok(InvoiceError::InvoiceExpired))
    );

    // Advance well past expiry -> still fails with InvoiceExpired
    env.ledger().with_mut(|li| {
        li.timestamp = 1_800_000_000;
    });
    assert_eq!(
        router.try_pay_invoice(&payer, &inv_exp, &100_000_000),
        Err(Ok(InvoiceError::InvoiceExpired))
    );

    // Invoice with expires_at == 0 never expires
    let inv_no_exp = router.create_invoice(
        &owner,
        &str_s(&env, "No Expiry"),
        &token_id,
        &50_000_000,
        &str_s(&env, ""),
        &0,
    );
    env.ledger().with_mut(|li| {
        li.timestamp = 2_500_000_000;
    });
    router.pay_invoice(&payer, &inv_no_exp, &50_000_000);
    assert_eq!(token.balance(&owner), 50_000_000);
}

#[test]
fn test_direct_muxed_transfer_and_record_muxed_settlement_replay_protection() {
    let (env, router_id, token_id, owner, payer) = setup_fixture();
    env.mock_all_auths();

    let router = InvoiceRouterClient::new(&env, &router_id);
    let token = TokenClient::new(&env, &token_id);
    let token_admin = StellarAssetClient::new(&env, &token_id);
    let intruder = Address::generate(&env);

    token_admin.mint(&payer, &500_000_000);

    let inv1 = router.create_invoice(
        &owner,
        &str_s(&env, "Direct W... #1"),
        &token_id,
        &120_000_000,
        &str_s(&env, "Direct SAC"),
        &0,
    );
    let inv2 = router.create_invoice(
        &owner,
        &str_s(&env, "Direct W... #2"),
        &token_id,
        &120_000_000,
        &str_s(&env, "Replay check"),
        &0,
    );

    // Step 1: Payer sends directly to the CAP-84 W... address derived by InvoiceRouter!
    let muxed_target = router.get_muxed_address(&inv1);
    assert!(muxed_target.to_strkey().to_string().starts_with('W'));
    token.transfer(&payer, &muxed_target, &120_000_000);

    // Inspect SAC event immediately before subsequent client calls clear env.events().
    let sac_evt = find_sac_transfer_event(&env, &token_id)
        .expect("direct W... transfer must emit SAC transfer event");
    assert_eq!(sac_evt.1, owner);
    assert_eq!(sac_evt.2, 120_000_000);
    assert_eq!(sac_evt.3, Some(inv1));

    assert_eq!(token.balance(&owner), 120_000_000);

    let tx_hash_1 = BytesN::from_array(&env, &[0xAB; 32]);
    let tx_hash_2 = BytesN::from_array(&env, &[0xCD; 32]);
    let zero_hash = BytesN::from_array(&env, &[0u8; 32]);

    assert!(!router.is_tx_settled(&tx_hash_1));

    // Unauthorized non-owner caller fails with UnauthorizedOwner
    assert_eq!(
        router.try_record_muxed_settlement(&intruder, &inv1, &payer, &120_000_000, &tx_hash_1),
        Err(Ok(InvoiceError::UnauthorizedOwner))
    );

    // All-zero tx_hash_ref fails with InvalidTxRef
    assert_eq!(
        router.try_record_muxed_settlement(&owner, &inv1, &payer, &120_000_000, &zero_hash),
        Err(Ok(InvoiceError::InvalidTxRef))
    );

    // Underpayment fails with InsufficientPayment
    assert_eq!(
        router.try_record_muxed_settlement(&owner, &inv1, &payer, &119_999_999, &tx_hash_1),
        Err(Ok(InvoiceError::InsufficientPayment))
    );
    assert_eq!(
        router.try_record_muxed_settlement(&owner, &inv1, &payer, &0, &tx_hash_1),
        Err(Ok(InvoiceError::InsufficientPayment))
    );

    // Valid settlement succeeds once
    let receipt = router.record_muxed_settlement(&owner, &inv1, &payer, &120_000_000, &tx_hash_1);
    assert_eq!(receipt.invoice_id, inv1);
    assert_eq!(receipt.payer, payer);
    assert_eq!(receipt.recipient, owner);
    assert_eq!(receipt.amount, 120_000_000);
    assert_eq!(receipt.tx_ref, Some(tx_hash_1.clone()));
    assert!(router.is_tx_settled(&tx_hash_1));
    assert_eq!(router.get_receipt(&inv1), Some(receipt));

    let settled_inv = router.get_invoice(&inv1).unwrap();
    assert_eq!(settled_inv.status, InvoiceStatus::Paid);
    assert_eq!(settled_inv.paid_amount, 120_000_000);
    assert_eq!(settled_inv.payer, Some(payer.clone()));

    // Replaying same tx_hash_ref on ANOTHER open invoice fails with TxAlreadySettled
    assert_eq!(
        router.try_record_muxed_settlement(&owner, &inv2, &payer, &120_000_000, &tx_hash_1),
        Err(Ok(InvoiceError::TxAlreadySettled))
    );

    // Trying to settle already-paid inv1 with a fresh tx hash fails with InvoiceNotOpen
    assert_eq!(
        router.try_record_muxed_settlement(&owner, &inv1, &payer, &120_000_000, &tx_hash_2),
        Err(Ok(InvoiceError::InvoiceNotOpen))
    );
    assert!(!router.is_tx_settled(&tx_hash_2));
}

#[test]
fn test_cancel_invoice_lifecycle_and_guards() {
    let (env, router_id, token_id, owner, payer) = setup_fixture();
    env.mock_all_auths();

    let router = InvoiceRouterClient::new(&env, &router_id);
    let token_admin = StellarAssetClient::new(&env, &token_id);
    let intruder = Address::generate(&env);
    token_admin.mint(&payer, &500_000_000);

    // Non-existent invoice
    assert_eq!(
        router.try_cancel_invoice(&owner, &9999),
        Err(Ok(InvoiceError::InvoiceNotFound))
    );

    let inv_open = router.create_invoice(
        &owner,
        &str_s(&env, "Cancelable"),
        &token_id,
        &10_000_000,
        &str_s(&env, ""),
        &0,
    );

    // Non-owner cannot cancel
    assert_eq!(
        router.try_cancel_invoice(&intruder, &inv_open),
        Err(Ok(InvoiceError::UnauthorizedOwner))
    );

    // Owner cancels while Open
    router.cancel_invoice(&owner, &inv_open);
    let cancelled = router.get_invoice(&inv_open).unwrap();
    assert_eq!(cancelled.status, InvoiceStatus::Cancelled);

    // Double cancel fails with InvoiceNotOpen
    assert_eq!(
        router.try_cancel_invoice(&owner, &inv_open),
        Err(Ok(InvoiceError::InvoiceNotOpen))
    );

    // Cannot pay or reconcile a Cancelled invoice
    assert_eq!(
        router.try_pay_invoice(&payer, &inv_open, &10_000_000),
        Err(Ok(InvoiceError::InvoiceNotOpen))
    );
    let tx_hash = BytesN::from_array(&env, &[0x11; 32]);
    assert_eq!(
        router.try_record_muxed_settlement(&owner, &inv_open, &payer, &10_000_000, &tx_hash),
        Err(Ok(InvoiceError::InvoiceNotOpen))
    );

    // Cannot cancel after Paid
    let inv_paid = router.create_invoice(
        &owner,
        &str_s(&env, "Already Paid"),
        &token_id,
        &10_000_000,
        &str_s(&env, ""),
        &0,
    );
    router.pay_invoice(&payer, &inv_paid, &10_000_000);
    assert_eq!(
        router.try_cancel_invoice(&owner, &inv_paid),
        Err(Ok(InvoiceError::InvoiceNotOpen))
    );
}

#[test]
fn test_owner_invoice_index_fifo_cap() {
    let (env, router_id, token_id, owner, _payer) = setup_fixture();
    env.mock_all_auths();
    let router = InvoiceRouterClient::new(&env, &router_id);

    let total = MAX_OWNER_INVOICES + 5;
    for _ in 0..total {
        router.create_invoice(
            &owner,
            &str_s(&env, "Batch"),
            &token_id,
            &1_000,
            &str_s(&env, ""),
            &0,
        );
    }

    let list = router.list_owner_invoices(&owner);
    assert_eq!(list.len(), MAX_OWNER_INVOICES);
    // First 5 (1001..=1005) evicted from owner index; retains 1006..=1205
    assert_eq!(list.get(0), Some(FIRST_INVOICE_ID + 5));
    assert_eq!(
        list.get(MAX_OWNER_INVOICES - 1),
        Some(FIRST_INVOICE_ID + u64::from(total) - 1)
    );
    // Evicted invoice remains readable directly by ID
    assert!(router.get_invoice(&FIRST_INVOICE_ID).is_some());
}

#[test]
fn test_events_emitted_for_created_reconciled_and_cancelled() {
    let (env, router_id, token_id, owner, payer) = setup_fixture();
    env.mock_all_auths();
    let router = InvoiceRouterClient::new(&env, &router_id);

    // 1. InvoiceCreated
    let inv1 = router.create_invoice(
        &owner,
        &str_s(&env, "Event Test 1"),
        &token_id,
        &10_000,
        &str_s(&env, ""),
        &0,
    );
    assert_eq!(env.events().all().filter_by_contract(&router_id).events().len(), 1);

    // 2. InvoiceReconciled
    let tx_ref = BytesN::from_array(&env, &[0x42; 32]);
    router.record_muxed_settlement(&owner, &inv1, &payer, &10_000, &tx_ref);
    assert_eq!(env.events().all().filter_by_contract(&router_id).events().len(), 1);

    // 3. InvoiceCancelled
    let inv2 = router.create_invoice(
        &owner,
        &str_s(&env, "Event Test 2"),
        &token_id,
        &20_000,
        &str_s(&env, ""),
        &0,
    );
    router.cancel_invoice(&owner, &inv2);
    assert_eq!(env.events().all().filter_by_contract(&router_id).events().len(), 1);
}

#[test]
#[should_panic]
fn test_pay_invoice_without_payer_auth_panics() {
    let (env, router_id, token_id, owner, payer) = setup_fixture();
    let router = InvoiceRouterClient::new(&env, &router_id);
    let token_admin = StellarAssetClient::new(&env, &token_id);

    token_admin.mock_all_auths().mint(&payer, &50_000_000);
    let invoice_id = router.mock_all_auths().create_invoice(
        &owner,
        &str_s(&env, "Needs Auth"),
        &token_id,
        &10_000_000,
        &str_s(&env, ""),
        &0,
    );

    // Clear mock auths and attempt pay_invoice with NO authorization -> must panic!
    let router_no_auth = InvoiceRouterClient::new(&env, &router_id);
    router_no_auth.mock_auths(&[]).pay_invoice(&payer, &invoice_id, &10_000_000);
}
