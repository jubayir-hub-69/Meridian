#![cfg(test)]

extern crate std;

use soroban_sdk::testutils::{Address as _, AuthorizedFunction, AuthorizedInvocation, Ledger as _};
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, panic_with_error, symbol_short, token,
    vec, Address, Env, IntoVal, Symbol, Vec,
};

use crate::oracle::{GuardedPrice, SwapGuardQuote};
use crate::types::{DeFiRouterError, MAX_SLIPPAGE_BPS};
use crate::xoxno::{AccountAttributes, HubAssetKey, MarketIndexRaw, PositionMode, XOXNO_WITHDRAW_ALL};
use crate::{MeridianDeFiRouter, MeridianDeFiRouterClient};

const SCALE_14: i128 = 100_000_000_000_000; // 1e14 USD price scale
const USDC_PRICE: i128 = 99_971_900_000_000; // $0.999719 (live testnet probe)
const EURC_PRICE: i128 = 107_004_900_000_000; // $1.070049 (live testnet probe)
const ONE_TOKEN: i128 = 10_000_000; // 7-decimal Stellar asset

// ################## TEST-ONLY STUB: ORACLE GUARD ##################

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
enum StubOracleError {
    OracleRefused = 5001,
}

#[contracttype]
#[derive(Clone)]
enum StubOracleKey {
    Price(Address),
    Refuse(Address),
}

#[contract]
struct StubOracleGuard;

#[contractimpl]
impl StubOracleGuard {
    pub fn set_price(e: Env, asset: Address, price: i128) {
        e.storage()
            .instance()
            .set(&StubOracleKey::Price(asset), &price);
    }

    pub fn set_refuse(e: Env, asset: Address, refuse: bool) {
        e.storage()
            .instance()
            .set(&StubOracleKey::Refuse(asset), &refuse);
    }

    pub fn assert_price(e: Env, asset: Address) -> GuardedPrice {
        let refused: bool = e
            .storage()
            .instance()
            .get(&StubOracleKey::Refuse(asset.clone()))
            .unwrap_or(false);
        if refused {
            panic_with_error!(&e, StubOracleError::OracleRefused);
        }
        let price: i128 = e
            .storage()
            .instance()
            .get(&StubOracleKey::Price(asset))
            .unwrap_or_else(|| panic_with_error!(&e, StubOracleError::OracleRefused));
        let now = e.ledger().timestamp();
        GuardedPrice {
            price,
            decimals: 14,
            valid_sources: 3,
            total_sources: 3,
            spread_bps: 10,
            oldest_timestamp: now,
            newest_timestamp: now,
        }
    }

    pub fn quote_min_out(
        e: Env,
        asset_in: Address,
        asset_out: Address,
        amount_in: i128,
        max_slippage_bps: u32,
    ) -> SwapGuardQuote {
        let p_in = Self::assert_price(e.clone(), asset_in).price;
        let p_out = Self::assert_price(e, asset_out).price;
        let fair_out = amount_in * p_in / p_out;
        let min_acceptable_out = fair_out * (10_000 - i128::from(max_slippage_bps)) / 10_000;
        SwapGuardQuote {
            fair_out,
            min_acceptable_out,
            price_in: p_in,
            price_out: p_out,
        }
    }

    pub fn assert_swap_rate(
        e: Env,
        asset_in: Address,
        asset_out: Address,
        amount_in: i128,
        actual_or_min_out: i128,
        max_slippage_bps: u32,
    ) -> SwapGuardQuote {
        let quote = Self::quote_min_out(e.clone(), asset_in, asset_out, amount_in, max_slippage_bps);
        if actual_or_min_out < quote.min_acceptable_out {
            panic_with_error!(&e, StubOracleError::OracleRefused);
        }
        quote
    }
}

// ################## TEST-ONLY STUBS: XOXNO LENDING ##################

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
enum StubXoxnoError {
    AmountMustBePositive = 14,
    AccountNotFound = 24,
    NotAuthorized = 44,
    SpokeMismatch = 45,
}

#[contracttype]
#[derive(Clone)]
enum StubNftKey {
    NextId,
    Owner(u32),
}

#[contract]
struct StubXoxnoNft;

#[contractimpl]
impl StubXoxnoNft {
    pub fn mint(e: Env, to: Address) -> u32 {
        let next: u32 = e
            .storage()
            .instance()
            .get(&StubNftKey::NextId)
            .unwrap_or(1);
        e.storage().instance().set(&StubNftKey::NextId, &(next + 1));
        e.storage().instance().set(&StubNftKey::Owner(next), &to);
        next
    }

    pub fn burn(e: Env, token_id: u32) {
        e.storage().instance().remove(&StubNftKey::Owner(token_id));
    }

    pub fn owner_of(e: Env, token_id: u32) -> Address {
        e.storage()
            .instance()
            .get(&StubNftKey::Owner(token_id))
            .unwrap_or_else(|| panic_with_error!(&e, StubXoxnoError::AccountNotFound))
    }

    pub fn renew(_e: Env, _token_id: u32) {}
}

#[contract]
struct StubXoxnoPool;

#[contractimpl]
impl StubXoxnoPool {
    pub fn payout(e: Env, asset: Address, to: Address, amount: i128) {
        token::Client::new(&e, &asset).transfer(&e.current_contract_address(), &to, &amount);
    }
}

#[contracttype]
#[derive(Clone)]
enum StubCtrlKey {
    Pool,
    Nft,
    AccountSpoke(u64),
    Collateral(u64, HubAssetKey),
    SupplyIndex(HubAssetKey),
    RenewCount(u64),
}

#[contract]
struct StubXoxnoController;

#[contractimpl]
impl StubXoxnoController {
    pub fn __constructor(e: Env, pool: Address, nft: Address) {
        e.storage().instance().set(&StubCtrlKey::Pool, &pool);
        e.storage().instance().set(&StubCtrlKey::Nft, &nft);
    }

    pub fn get_pool_address(e: Env) -> Address {
        e.storage().instance().get(&StubCtrlKey::Pool).unwrap()
    }

    pub fn account_exists(e: Env, account_id: u64) -> bool {
        e.storage()
            .instance()
            .has(&StubCtrlKey::AccountSpoke(account_id))
    }

    pub fn get_account_attributes(e: Env, account_id: u64) -> AccountAttributes {
        let spoke_id: u32 = e
            .storage()
            .instance()
            .get(&StubCtrlKey::AccountSpoke(account_id))
            .unwrap_or_else(|| panic_with_error!(&e, StubXoxnoError::AccountNotFound));
        AccountAttributes {
            mode: PositionMode::Normal,
            spoke_id,
        }
    }

    pub fn get_collateral_amount(e: Env, account_id: u64, hub_asset: HubAssetKey) -> i128 {
        e.storage()
            .instance()
            .get(&StubCtrlKey::Collateral(account_id, hub_asset))
            .unwrap_or(0)
    }

    pub fn get_market_index(e: Env, hub_asset: HubAssetKey) -> MarketIndexRaw {
        let supply_index: i128 = e
            .storage()
            .instance()
            .get(&StubCtrlKey::SupplyIndex(hub_asset))
            .unwrap_or(1_002_465_103_467_312_062_474_250_299);
        MarketIndexRaw {
            borrow_index: 1_009_709_893_312_886_062_329_730_533,
            supply_index,
        }
    }

    /// Simulates real accrued yield on a live XOXNO supply position (test helper).
    pub fn accrue_yield(
        e: Env,
        account_id: u64,
        hub_asset: HubAssetKey,
        yield_amount: i128,
        new_supply_index: i128,
    ) {
        let cur: i128 = e
            .storage()
            .instance()
            .get(&StubCtrlKey::Collateral(account_id, hub_asset.clone()))
            .unwrap_or(0);
        e.storage().instance().set(
            &StubCtrlKey::Collateral(account_id, hub_asset.clone()),
            &(cur + yield_amount),
        );
        e.storage()
            .instance()
            .set(&StubCtrlKey::SupplyIndex(hub_asset), &new_supply_index);
    }

    pub fn get_renew_count(e: Env, account_id: u64) -> u32 {
        e.storage()
            .instance()
            .get(&StubCtrlKey::RenewCount(account_id))
            .unwrap_or(0)
    }

    pub fn supply(
        e: Env,
        caller: Address,
        account_id: u64,
        spoke_id: u32,
        assets: Vec<(HubAssetKey, i128)>,
    ) -> u64 {
        caller.require_auth();
        let pool: Address = e.storage().instance().get(&StubCtrlKey::Pool).unwrap();
        let nft_addr: Address = e.storage().instance().get(&StubCtrlKey::Nft).unwrap();
        let nft = StubXoxnoNftClient::new(&e, &nft_addr);

        let acct_id = if account_id == 0 {
            let minted = nft.mint(&caller);
            let id = u64::from(minted);
            e.storage()
                .instance()
                .set(&StubCtrlKey::AccountSpoke(id), &spoke_id);
            id
        } else {
            let stored_spoke: u32 = e
                .storage()
                .instance()
                .get(&StubCtrlKey::AccountSpoke(account_id))
                .unwrap_or_else(|| panic_with_error!(&e, StubXoxnoError::AccountNotFound));
            if stored_spoke != spoke_id {
                panic_with_error!(&e, StubXoxnoError::SpokeMismatch);
            }
            if nft.owner_of(&(account_id as u32)) != caller {
                panic_with_error!(&e, StubXoxnoError::NotAuthorized);
            }
            account_id
        };

        for (hub_asset, amount) in assets.iter() {
            if amount <= 0 {
                panic_with_error!(&e, StubXoxnoError::AmountMustBePositive);
            }
            // Pulls exact tokens from `caller` to `pool` — requires real nested auth!
            token::Client::new(&e, &hub_asset.asset).transfer(&caller, &pool, &amount);
            let cur: i128 = e
                .storage()
                .instance()
                .get(&StubCtrlKey::Collateral(acct_id, hub_asset.clone()))
                .unwrap_or(0);
            e.storage().instance().set(
                &StubCtrlKey::Collateral(acct_id, hub_asset),
                &(cur + amount),
            );
        }

        acct_id
    }

    pub fn withdraw(
        e: Env,
        caller: Address,
        account_id: u64,
        withdrawals: Vec<(HubAssetKey, i128)>,
        to: Option<Address>,
    ) -> Vec<(HubAssetKey, i128)> {
        caller.require_auth();
        if !Self::account_exists(e.clone(), account_id) {
            panic_with_error!(&e, StubXoxnoError::AccountNotFound);
        }
        let nft_addr: Address = e.storage().instance().get(&StubCtrlKey::Nft).unwrap();
        let nft = StubXoxnoNftClient::new(&e, &nft_addr);
        if nft.owner_of(&(account_id as u32)) != caller {
            panic_with_error!(&e, StubXoxnoError::NotAuthorized);
        }

        let pool_addr: Address = e.storage().instance().get(&StubCtrlKey::Pool).unwrap();
        let pool = StubXoxnoPoolClient::new(&e, &pool_addr);
        let recipient = to.unwrap_or(caller);

        let mut results: Vec<(HubAssetKey, i128)> = Vec::new(&e);
        let mut emptied = true;
        for (hub_asset, requested) in withdrawals.iter() {
            if requested <= 0 {
                panic_with_error!(&e, StubXoxnoError::AmountMustBePositive);
            }
            let bal: i128 = e
                .storage()
                .instance()
                .get(&StubCtrlKey::Collateral(account_id, hub_asset.clone()))
                .unwrap_or(0);
            let actual = if requested == i128::MAX || requested >= bal {
                bal
            } else {
                requested
            };
            if actual <= 0 {
                panic_with_error!(&e, StubXoxnoError::AmountMustBePositive);
            }
            let remaining = bal - actual;
            if remaining == 0 {
                e.storage()
                    .instance()
                    .remove(&StubCtrlKey::Collateral(account_id, hub_asset.clone()));
            } else {
                emptied = false;
                e.storage().instance().set(
                    &StubCtrlKey::Collateral(account_id, hub_asset.clone()),
                    &remaining,
                );
            }
            pool.payout(&hub_asset.asset, &recipient, &actual);
            results.push_back((hub_asset, actual));
        }

        if emptied {
            e.storage()
                .instance()
                .remove(&StubCtrlKey::AccountSpoke(account_id));
            nft.burn(&(account_id as u32));
        }

        results
    }

    pub fn renew_account(e: Env, caller: Address, account_id: u64) {
        caller.require_auth();
        let nft_addr: Address = e.storage().instance().get(&StubCtrlKey::Nft).unwrap();
        let nft = StubXoxnoNftClient::new(&e, &nft_addr);
        if nft.owner_of(&(account_id as u32)) != caller {
            panic_with_error!(&e, StubXoxnoError::NotAuthorized);
        }
        let c: u32 = e
            .storage()
            .instance()
            .get(&StubCtrlKey::RenewCount(account_id))
            .unwrap_or(0);
        e.storage()
            .instance()
            .set(&StubCtrlKey::RenewCount(account_id), &(c + 1));
    }
}

// ################## TEST-ONLY STUBS: SOROSWAP AMM ##################

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
enum StubRouterError {
    DeadlineExpired = 503,
    InsufficientOutputAmount = 507,
    PairDoesNotExist = 509,
}

#[contract]
struct StubSoroswapPair;

#[contractimpl]
impl StubSoroswapPair {
    pub fn send_out(e: Env, token_out: Address, to: Address, amount_out: i128) {
        token::Client::new(&e, &token_out).transfer(
            &e.current_contract_address(),
            &to,
            &amount_out,
        );
    }
}

#[contracttype]
#[derive(Clone)]
enum StubRouterKey {
    Factory,
    Pair(Address, Address),
    Reserves(Address, Address),
    Shortfall,
}

#[contract]
struct StubSoroswapRouter;

#[contractimpl]
impl StubSoroswapRouter {
    pub fn __constructor(e: Env, factory: Address) {
        e.storage().instance().set(&StubRouterKey::Factory, &factory);
    }

    pub fn set_pair(
        e: Env,
        token_a: Address,
        token_b: Address,
        pair: Address,
        reserve_a: i128,
        reserve_b: i128,
    ) {
        e.storage()
            .instance()
            .set(&StubRouterKey::Pair(token_a.clone(), token_b.clone()), &pair);
        e.storage()
            .instance()
            .set(&StubRouterKey::Pair(token_b.clone(), token_a.clone()), &pair);
        e.storage().instance().set(
            &StubRouterKey::Reserves(token_a.clone(), token_b.clone()),
            &(reserve_a, reserve_b),
        );
        e.storage().instance().set(
            &StubRouterKey::Reserves(token_b, token_a),
            &(reserve_b, reserve_a),
        );
    }

    /// Causes `swap_exact_tokens_for_tokens` to deliver `actual_out - 2` while
    /// still returning the optimistic vector, testing the router's post-swap
    /// measured balance-delta guard.
    pub fn set_shortfall(e: Env, enabled: bool) {
        e.storage()
            .instance()
            .set(&StubRouterKey::Shortfall, &enabled);
    }

    pub fn get_factory(e: Env) -> Address {
        e.storage().instance().get(&StubRouterKey::Factory).unwrap()
    }

    pub fn router_pair_for(e: Env, token_a: Address, token_b: Address) -> Address {
        e.storage()
            .instance()
            .get(&StubRouterKey::Pair(token_a, token_b))
            .unwrap_or_else(|| panic_with_error!(&e, StubRouterError::PairDoesNotExist))
    }

    pub fn router_get_amounts_out(e: Env, amount_in: i128, path: Vec<Address>) -> Vec<i128> {
        let mut amounts = vec![&e, amount_in];
        let mut cur_in = amount_in;
        for i in 0..(path.len() - 1) {
            let a = path.get_unchecked(i);
            let b = path.get_unchecked(i + 1);
            let (res_in, res_out): (i128, i128) = e
                .storage()
                .instance()
                .get(&StubRouterKey::Reserves(a, b))
                .unwrap_or_else(|| panic_with_error!(&e, StubRouterError::PairDoesNotExist));
            // Soroswap rounds the fee up before computing the output.
            let amount_in_with_fee = cur_in * 997 / 1000;
            let numerator = amount_in_with_fee * res_out;
            let denominator = res_in + amount_in_with_fee;
            cur_in = numerator / denominator;
            amounts.push_back(cur_in);
        }
        amounts
    }

    pub fn swap_exact_tokens_for_tokens(
        e: Env,
        amount_in: i128,
        amount_out_min: i128,
        path: Vec<Address>,
        to: Address,
        deadline: u64,
    ) -> Vec<i128> {
        // Exact Soroswap Router semantics: `to.require_auth()`, pulls from `to`
        // into `first_pair`, and sends output to `to`.
        to.require_auth();
        if e.ledger().timestamp() >= deadline {
            panic_with_error!(&e, StubRouterError::DeadlineExpired);
        }
        let amounts = Self::router_get_amounts_out(e.clone(), amount_in, path.clone());
        let final_out = amounts.get_unchecked(amounts.len() - 1);
        if final_out < amount_out_min {
            panic_with_error!(&e, StubRouterError::InsufficientOutputAmount);
        }

        let token_in = path.get_unchecked(0);
        let token_out = path.get_unchecked(path.len() - 1);
        let first_pair = Self::router_pair_for(e.clone(), token_in.clone(), path.get_unchecked(1));
        token::Client::new(&e, &token_in).transfer(&to, &first_pair, &amount_in);

        let shortfall: bool = e
            .storage()
            .instance()
            .get(&StubRouterKey::Shortfall)
            .unwrap_or(false);
        let deliver_amount = if shortfall {
            // Simulate a rogue/shortfalling pool delivering below min_out.
            amount_out_min - 1
        } else {
            final_out
        };
        let last_pair = Self::router_pair_for(
            e.clone(),
            path.get_unchecked(path.len() - 2),
            token_out.clone(),
        );
        StubSoroswapPairClient::new(&e, &last_pair).send_out(&token_out, &to, &deliver_amount);
        amounts
    }
}

// ################## FIXTURE ##################

struct TestFixture<'a> {
    env: Env,
    usdc_id: Address,
    eurc_id: Address,
    usdc_admin: token::StellarAssetClient<'a>,
    usdc: token::Client<'a>,
    eurc: token::Client<'a>,
    oracle_id: Address,
    oracle: StubOracleGuardClient<'a>,
    xoxno_ctrl_id: Address,
    xoxno_ctrl: StubXoxnoControllerClient<'a>,
    xoxno_pool_id: Address,
    xoxno_nft_id: Address,
    soroswap_id: Address,
    soroswap: StubSoroswapRouterClient<'a>,
    pair_id: Address,
    router_id: Address,
    router: MeridianDeFiRouterClient<'a>,
}

fn setup_fixture<'a>() -> TestFixture<'a> {
    let env = Env::default();
    env.ledger().with_mut(|li| {
        li.sequence_number = 10_000;
        li.timestamp = 1_750_000_000;
    });

    let token_admin = Address::generate(&env);
    let usdc_sac = env.register_stellar_asset_contract_v2(token_admin.clone());
    let eurc_sac = env.register_stellar_asset_contract_v2(token_admin);
    let usdc_id = usdc_sac.address();
    let eurc_id = eurc_sac.address();

    let oracle_id = env.register(StubOracleGuard, ());
    let oracle = StubOracleGuardClient::new(&env, &oracle_id);
    oracle.set_price(&usdc_id, &USDC_PRICE);
    oracle.set_price(&eurc_id, &EURC_PRICE);

    let xoxno_pool_id = env.register(StubXoxnoPool, ());
    let xoxno_nft_id = env.register(StubXoxnoNft, ());
    let xoxno_ctrl_id = env.register(
        StubXoxnoController,
        (xoxno_pool_id.clone(), xoxno_nft_id.clone()),
    );
    let xoxno_ctrl = StubXoxnoControllerClient::new(&env, &xoxno_ctrl_id);

    let factory_id = Address::generate(&env);
    let soroswap_id = env.register(StubSoroswapRouter, (factory_id,));
    let soroswap = StubSoroswapRouterClient::new(&env, &soroswap_id);
    let pair_id = env.register(StubSoroswapPair, ());

    // Seed pair at live oracle parity: 100,000 USDC / 93,427.404 EURC (~0.934274 EURC/USDC).
    let usdc_res = 100_000 * ONE_TOKEN;
    let eurc_res = 934_274_040_000_i128; // 93,427.4040000 EURC
    soroswap.set_pair(&usdc_id, &eurc_id, &pair_id, &usdc_res, &eurc_res);

    // Fund the pair contract with real EURC & USDC so swaps settle actual SAC balances.
    let usdc_admin_tmp = token::StellarAssetClient::new(&env, &usdc_id);
    let eurc_admin_tmp = token::StellarAssetClient::new(&env, &eurc_id);
    env.mock_all_auths();
    usdc_admin_tmp.mint(&pair_id, &usdc_res);
    eurc_admin_tmp.mint(&pair_id, &eurc_res);
    // Reset auths so individual tests choose explicit `mock_auths` or `mock_all_auths`.
    env.set_auths(&[]);

    let router_id = env.register(
        MeridianDeFiRouter,
        (
            oracle_id.clone(),
            xoxno_ctrl_id.clone(),
            xoxno_nft_id.clone(),
            soroswap_id.clone(),
        ),
    );
    let router = MeridianDeFiRouterClient::new(&env, &router_id);

    // SAFETY: Env is cloned into owned struct fields below; clients share the same Rc<Env>.
    let env_ref = env.clone();
    TestFixture {
        usdc_admin: token::StellarAssetClient::new(&env_ref, &usdc_id),
        usdc: token::Client::new(&env_ref, &usdc_id),
        eurc: token::Client::new(&env_ref, &eurc_id),
        oracle_id,
        oracle,
        xoxno_ctrl_id,
        xoxno_ctrl,
        xoxno_pool_id,
        xoxno_nft_id,
        soroswap_id,
        soroswap,
        pair_id,
        router_id,
        router,
        usdc_id,
        eurc_id,
        env,
    }
}

fn mint_usdc(f: &TestFixture, to: &Address, amount: i128) {
    f.env.mock_all_auths();
    f.usdc_admin.mint(to, &amount);
    f.env.set_auths(&[]);
}

// ################## UNIT TESTS ##################

#[test]
fn constructor_binds_immutable_config_and_resolves_xoxno_pool() {
    let f = setup_fixture();
    let cfg = f.router.get_config();
    assert_eq!(cfg.oracle_guard, f.oracle_id);
    assert_eq!(cfg.xoxno_controller, f.xoxno_ctrl_id);
    assert_eq!(cfg.xoxno_position_nft, f.xoxno_nft_id);
    assert_eq!(cfg.xoxno_pool, f.xoxno_pool_id);
    assert_eq!(cfg.soroswap_router, f.soroswap_id);
}

#[test]
fn set_buffer_stores_and_rejects_negative_and_unauthorized() {
    let f = setup_fixture();
    let owner = Address::generate(&f.env);

    // Without owner auth -> fails.
    assert!(f.router.try_set_buffer(&owner, &f.usdc_id, &(50 * ONE_TOKEN)).is_err());

    // Negative buffer -> InvalidBufferAmount.
    f.env.mock_all_auths();
    let err = f
        .router
        .try_set_buffer(&owner, &f.usdc_id, &-1)
        .unwrap_err()
        .unwrap();
    assert_eq!(err, DeFiRouterError::InvalidBufferAmount.into());

    // Router as owner -> InvalidOwner.
    let err_self = f
        .router
        .try_set_buffer(&f.router_id, &f.usdc_id, &(10 * ONE_TOKEN))
        .unwrap_err()
        .unwrap();
    assert_eq!(err_self, DeFiRouterError::InvalidOwner.into());

    // Valid buffer set & view.
    f.router.set_buffer(&owner, &f.usdc_id, &(50 * ONE_TOKEN));
    let view = f.router.get_yield_position(&owner, &f.usdc_id);
    assert_eq!(view.buffer, 50 * ONE_TOKEN);
    assert_eq!(view.xoxno_account_id, 0);
    assert_eq!(view.current_collateral, 0);
}

#[test]
fn supply_excess_verifies_real_nested_contract_auth_and_buffer_math() {
    let f = setup_fixture();
    let owner = Address::generate(&f.env);
    mint_usdc(&f, &owner, 150 * ONE_TOKEN);

    // Set 40 USDC operating buffer with explicit owner auth only (NO mock_all_auths).
    f.env.mock_auths(&[soroban_sdk::testutils::MockAuth {
        address: &owner,
        invoke: &soroban_sdk::testutils::MockAuthInvoke {
            contract: &f.router_id,
            fn_name: "set_buffer",
            args: (&owner, &f.usdc_id, 40 * ONE_TOKEN).into_val(&f.env),
            sub_invokes: &[],
        },
    }]);
    f.router.set_buffer(&owner, &f.usdc_id, &(40 * ONE_TOKEN));

    // Supply excess (150 - 40 = 110 USDC) with explicit owner auth ONLY.
    // This proves `authorize_transfer_as_current` is genuinely verified by the
    // Soroban host when StubXoxnoController pulls 110 USDC from router -> pool!
    let expected_excess = 110 * ONE_TOKEN;
    f.env.mock_auths(&[soroban_sdk::testutils::MockAuth {
        address: &owner,
        invoke: &soroban_sdk::testutils::MockAuthInvoke {
            contract: &f.router_id,
            fn_name: "supply_excess",
            args: (&owner, &f.usdc_id, 1u32, 1u32).into_val(&f.env),
            sub_invokes: &[soroban_sdk::testutils::MockAuthInvoke {
                contract: &f.usdc_id,
                fn_name: "transfer",
                args: (&owner, &f.router_id, expected_excess).into_val(&f.env),
                sub_invokes: &[],
            }],
        },
    }]);

    let res = f.router.supply_excess(&owner, &f.usdc_id, &1, &1);
    assert_eq!(res.amount, expected_excess);
    assert_eq!(res.xoxno_account_id, 1);
    assert_eq!(res.current_collateral, expected_excess);
    assert!(!res.account_closed);

    // Owner keeps exact 40 USDC liquid buffer; XOXNO Pool holds 110 USDC; Router holds 0.
    assert_eq!(f.usdc.balance(&owner), 40 * ONE_TOKEN);
    assert_eq!(f.usdc.balance(&f.xoxno_pool_id), expected_excess);
    assert_eq!(f.usdc.balance(&f.router_id), 0);

    // View reflects live XOXNO collateral + supply index.
    let view = f.router.get_yield_position(&owner, &f.usdc_id);
    assert_eq!(view.buffer, 40 * ONE_TOKEN);
    assert_eq!(view.xoxno_account_id, 1);
    assert_eq!(view.total_supplied, expected_excess);
    assert_eq!(view.total_withdrawn, 0);
    assert_eq!(view.current_collateral, expected_excess);
    assert!(view.supply_index > 0);
}

#[test]
fn supply_excess_rejects_when_balance_at_or_below_buffer() {
    let f = setup_fixture();
    let owner = Address::generate(&f.env);
    mint_usdc(&f, &owner, 50 * ONE_TOKEN);

    f.env.mock_all_auths();
    f.router.set_buffer(&owner, &f.usdc_id, &(50 * ONE_TOKEN));

    let err = f
        .router
        .try_supply_excess(&owner, &f.usdc_id, &1, &1)
        .unwrap_err()
        .unwrap();
    assert_eq!(err, DeFiRouterError::NothingAboveBuffer.into());

    // Raise buffer above balance -> still NothingAboveBuffer.
    f.router.set_buffer(&owner, &f.usdc_id, &(80 * ONE_TOKEN));
    let err2 = f
        .router
        .try_supply_excess(&owner, &f.usdc_id, &1, &1)
        .unwrap_err()
        .unwrap();
    assert_eq!(err2, DeFiRouterError::NothingAboveBuffer.into());
    assert_eq!(f.usdc.balance(&owner), 50 * ONE_TOKEN);
}

#[test]
fn supply_excess_fails_closed_when_oracle_guard_refuses() {
    let f = setup_fixture();
    let owner = Address::generate(&f.env);
    mint_usdc(&f, &owner, 100 * ONE_TOKEN);

    f.env.mock_all_auths();
    f.router.set_buffer(&owner, &f.usdc_id, &(20 * ONE_TOKEN));
    f.oracle.set_refuse(&f.usdc_id, &true);

    let res = f.router.try_supply_excess(&owner, &f.usdc_id, &1, &1);
    assert!(res.is_err());

    // Zero funds moved, no XOXNO position opened.
    assert_eq!(f.usdc.balance(&owner), 100 * ONE_TOKEN);
    assert_eq!(f.usdc.balance(&f.xoxno_pool_id), 0);
    assert_eq!(f.router.get_yield_position(&owner, &f.usdc_id).xoxno_account_id, 0);
}

#[test]
fn supply_excess_reuses_account_and_withdraw_handles_partial_and_full_yield_exit() {
    let f = setup_fixture();
    let owner = Address::generate(&f.env);
    mint_usdc(&f, &owner, 100 * ONE_TOKEN);

    f.env.mock_all_auths();
    f.router.set_buffer(&owner, &f.usdc_id, &(20 * ONE_TOKEN));

    // First supply: 80 USDC -> creates XOXNO account #1.
    let s1 = f.router.supply_excess(&owner, &f.usdc_id, &1, &1);
    assert_eq!(s1.xoxno_account_id, 1);
    assert_eq!(s1.amount, 80 * ONE_TOKEN);

    // Mismatched hub_id/spoke_id while position #1 is open -> PositionMarketMismatch.
    mint_usdc(&f, &owner, 30 * ONE_TOKEN);
    f.env.mock_all_auths();
    let err_mismatch = f
        .router
        .try_supply_excess(&owner, &f.usdc_id, &2, &1)
        .unwrap_err()
        .unwrap();
    assert_eq!(err_mismatch, DeFiRouterError::PositionMarketMismatch.into());

    // Second supply: 30 USDC -> reuses exact same XOXNO account #1!
    let s2 = f.router.supply_excess(&owner, &f.usdc_id, &1, &1);
    assert_eq!(s2.xoxno_account_id, 1);
    assert_eq!(s2.amount, 30 * ONE_TOKEN);
    assert_eq!(s2.current_collateral, 110 * ONE_TOKEN);

    // Simulate 5 USDC real yield accrued inside XOXNO Lending pool.
    let accrued_yield = 5 * ONE_TOKEN;
    mint_usdc(&f, &f.xoxno_pool_id, accrued_yield);
    f.env.mock_all_auths();
    f.xoxno_ctrl.accrue_yield(
        &1,
        &HubAssetKey {
            asset: f.usdc_id.clone(),
            hub_id: 1,
        },
        &accrued_yield,
        &1_050_000_000_000_000_000_000_000_000,
    );

    // Partial withdraw of 25 USDC -> leaves 90 USDC in account #1.
    let w1 = f
        .router
        .withdraw_yield(&owner, &f.usdc_id, &1, &(25 * ONE_TOKEN));
    assert_eq!(w1.amount, 25 * ONE_TOKEN);
    assert_eq!(w1.current_collateral, 90 * ONE_TOKEN);
    assert_eq!(w1.xoxno_account_id, 1);
    assert!(!w1.account_closed);
    assert_eq!(f.usdc.balance(&owner), 45 * ONE_TOKEN); // 20 buffer + 25 withdrawn

    // Overdraw above live collateral -> InsufficientYieldBalance.
    let err_over = f
        .router
        .try_withdraw_yield(&owner, &f.usdc_id, &1, &(91 * ONE_TOKEN))
        .unwrap_err()
        .unwrap();
    assert_eq!(err_over, DeFiRouterError::InsufficientYieldBalance.into());

    // Full exit via XOXNO_WITHDRAW_ALL (i128::MAX) -> closes account #1 & pays all 90 USDC!
    let w2 = f
        .router
        .withdraw_yield(&owner, &f.usdc_id, &1, &XOXNO_WITHDRAW_ALL);
    assert_eq!(w2.amount, 90 * ONE_TOKEN);
    assert_eq!(w2.current_collateral, 0);
    assert_eq!(w2.xoxno_account_id, 0);
    assert!(w2.account_closed);
    assert_eq!(f.usdc.balance(&owner), 135 * ONE_TOKEN); // 130 principal + 5 yield
    assert_eq!(f.usdc.balance(&f.router_id), 0);
    assert!(!f.xoxno_ctrl.account_exists(&1));

    let view = f.router.get_yield_position(&owner, &f.usdc_id);
    assert_eq!(view.xoxno_account_id, 0);
    assert_eq!(view.total_supplied, 110 * ONE_TOKEN);
    assert_eq!(view.total_withdrawn, 115 * ONE_TOKEN);
    assert_eq!(view.current_collateral, 0);

    // Supplying again after full exit opens a brand-new XOXNO account #2.
    let s3 = f.router.supply_excess(&owner, &f.usdc_id, &1, &1);
    assert_eq!(s3.xoxno_account_id, 2);
    assert_eq!(s3.amount, 115 * ONE_TOKEN);

    // Full exit by passing exact collateral balance also triggers XOXNO_WITHDRAW_ALL cleanly.
    let w3 = f
        .router
        .withdraw_yield(&owner, &f.usdc_id, &1, &(115 * ONE_TOKEN));
    assert!(w3.account_closed);
    assert_eq!(w3.xoxno_account_id, 0);
    assert_eq!(w3.amount, 115 * ONE_TOKEN);
}

#[test]
fn withdraw_yield_rejects_unauthorized_caller_and_isolates_owners() {
    let f = setup_fixture();
    let owner_a = Address::generate(&f.env);
    let owner_b = Address::generate(&f.env);
    mint_usdc(&f, &owner_a, 100 * ONE_TOKEN);
    mint_usdc(&f, &owner_b, 60 * ONE_TOKEN);

    f.env.mock_all_auths();
    f.router.set_buffer(&owner_a, &f.usdc_id, &(10 * ONE_TOKEN));
    f.router.set_buffer(&owner_b, &f.usdc_id, &(10 * ONE_TOKEN));

    let sa = f.router.supply_excess(&owner_a, &f.usdc_id, &1, &1);
    let sb = f.router.supply_excess(&owner_b, &f.usdc_id, &1, &1);
    assert_eq!(sa.xoxno_account_id, 1);
    assert_eq!(sb.xoxno_account_id, 2);
    assert_eq!(sa.amount, 90 * ONE_TOKEN);
    assert_eq!(sb.amount, 50 * ONE_TOKEN);

    // Unauthenticated withdrawal attempt for owner_a fails.
    f.env.set_auths(&[]);
    assert!(f
        .router
        .try_withdraw_yield(&owner_a, &f.usdc_id, &1, &(10 * ONE_TOKEN))
        .is_err());

    // Owner B authorizing a call for Owner A's address fails auth!
    f.env.mock_auths(&[soroban_sdk::testutils::MockAuth {
        address: &owner_b,
        invoke: &soroban_sdk::testutils::MockAuthInvoke {
            contract: &f.router_id,
            fn_name: "withdraw_yield",
            args: (&owner_a, &f.usdc_id, 1u32, 10 * ONE_TOKEN).into_val(&f.env),
            sub_invokes: &[],
        },
    }]);
    assert!(f
        .router
        .try_withdraw_yield(&owner_a, &f.usdc_id, &1, &(10 * ONE_TOKEN))
        .is_err());

    // Zero or negative amount rejected.
    f.env.mock_all_auths();
    let err_zero = f
        .router
        .try_withdraw_yield(&owner_a, &f.usdc_id, &1, &0)
        .unwrap_err()
        .unwrap();
    assert_eq!(err_zero, DeFiRouterError::InvalidAmount.into());

    // Wrong hub_id rejected.
    let err_hub = f
        .router
        .try_withdraw_yield(&owner_a, &f.usdc_id, &99, &(10 * ONE_TOKEN))
        .unwrap_err()
        .unwrap();
    assert_eq!(err_hub, DeFiRouterError::PositionMarketMismatch.into());

    // Owner A withdrawing full position leaves Owner B's position completely intact.
    f.router
        .withdraw_yield(&owner_a, &f.usdc_id, &1, &XOXNO_WITHDRAW_ALL);
    assert_eq!(f.usdc.balance(&owner_a), 100 * ONE_TOKEN);
    assert_eq!(
        f.router
            .get_yield_position(&owner_b, &f.usdc_id)
            .current_collateral,
        50 * ONE_TOKEN
    );
}

#[test]
fn renew_position_forwards_to_xoxno_and_returns_zero_when_inactive() {
    let f = setup_fixture();
    let owner = Address::generate(&f.env);
    mint_usdc(&f, &owner, 50 * ONE_TOKEN);

    f.env.mock_all_auths();
    assert_eq!(f.router.renew_position(&owner, &f.usdc_id), 0);

    let s = f.router.supply_excess(&owner, &f.usdc_id, &1, &1);
    assert_eq!(f.router.renew_position(&owner, &f.usdc_id), s.xoxno_account_id);
    assert_eq!(f.xoxno_ctrl.get_renew_count(&s.xoxno_account_id), 1);
}

#[test]
fn swap_and_pay_passes_at_oracle_parity_with_real_nested_auth() {
    let f = setup_fixture();
    let payer = Address::generate(&f.env);
    let supplier = Address::generate(&f.env);
    let amount_in = 100 * ONE_TOKEN; // 100 USDC
    mint_usdc(&f, &payer, amount_in);

    let path = vec![&f.env, f.usdc_id.clone(), f.eurc_id.clone()];
    let deadline = f.env.ledger().timestamp() + 300;
    let max_slippage_bps = 100u32; // 1.00%

    // Explicit auth for `payer` ONLY (NO `mock_all_auths`) — verifies real
    // `authorize_transfer_as_current` for SoroswapRouter (`router -> pair`)
    // AND proves `supplier` needs ZERO auth to receive EURC!
    f.env.mock_auths(&[soroban_sdk::testutils::MockAuth {
        address: &payer,
        invoke: &soroban_sdk::testutils::MockAuthInvoke {
            contract: &f.router_id,
            fn_name: "swap_and_pay",
            args: (
                &payer,
                &supplier,
                &f.usdc_id,
                &f.eurc_id,
                amount_in,
                max_slippage_bps,
                &path,
                deadline,
            )
                .into_val(&f.env),
            sub_invokes: &[soroban_sdk::testutils::MockAuthInvoke {
                contract: &f.usdc_id,
                fn_name: "transfer",
                args: (&payer, &f.router_id, amount_in).into_val(&f.env),
                sub_invokes: &[],
            }],
        },
    }]);

    let res = f.router.swap_and_pay(
        &payer,
        &supplier,
        &f.usdc_id,
        &f.eurc_id,
        &amount_in,
        &max_slippage_bps,
        &path,
        &deadline,
    );
    let recorded_auths = f.env.auths();

    assert_eq!(res.payer, payer);
    assert_eq!(res.recipient, supplier);
    assert_eq!(res.amount_in, amount_in);
    assert!(res.amount_out >= res.min_acceptable_out);
    assert_eq!(res.price_in, USDC_PRICE);
    assert_eq!(res.price_out, EURC_PRICE);

    // Supplier received exact swapped EURC; payer spent 100 USDC; router holds 0 of both!
    assert_eq!(f.usdc.balance(&payer), 0);
    assert_eq!(f.eurc.balance(&supplier), res.amount_out);
    assert_eq!(f.usdc.balance(&f.router_id), 0);
    assert_eq!(f.eurc.balance(&f.router_id), 0);

    // Verify top-level authorized invocation recorded `payer` only.
    assert_eq!(
        recorded_auths,
        std::vec![(
            payer,
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    f.router_id.clone(),
                    Symbol::new(&f.env, "swap_and_pay"),
                    (
                        res.payer.clone(),
                        res.recipient,
                        f.usdc_id.clone(),
                        f.eurc_id.clone(),
                        amount_in,
                        max_slippage_bps,
                        path,
                        deadline,
                    )
                        .into_val(&f.env),
                )),
                sub_invocations: std::vec![AuthorizedInvocation {
                    function: AuthorizedFunction::Contract((
                        f.usdc_id.clone(),
                        symbol_short!("transfer"),
                        (&res.payer, &f.router_id, amount_in).into_val(&f.env),
                    )),
                    sub_invocations: std::vec![],
                }],
            }
        )]
    );
}

#[test]
fn swap_and_pay_supports_multi_hop_path_at_oracle_parity() {
    let f = setup_fixture();
    let token_admin = Address::generate(&f.env);
    let xlm_sac = f.env.register_stellar_asset_contract_v2(token_admin);
    let xlm_id = xlm_sac.address();
    let pair_usdc_xlm = f.env.register(StubSoroswapPair, ());
    let pair_xlm_eurc = f.env.register(StubSoroswapPair, ());

    // Seed USDC/XLM (100k USDC / 828k XLM) and XLM/EURC (828k XLM / 93,427.4 EURC)
    // so 2-hop USDC -> XLM -> EURC matches oracle parity!
    f.soroswap.set_pair(
        &f.usdc_id,
        &xlm_id,
        &pair_usdc_xlm,
        &(100_000 * ONE_TOKEN),
        &(828_000 * ONE_TOKEN),
    );
    f.soroswap.set_pair(
        &xlm_id,
        &f.eurc_id,
        &pair_xlm_eurc,
        &(828_000 * ONE_TOKEN),
        &934_274_040_000_i128,
    );
    f.env.mock_all_auths();
    token::StellarAssetClient::new(&f.env, &f.eurc_id)
        .mint(&pair_xlm_eurc, &934_274_040_000_i128);
    f.env.set_auths(&[]);

    let payer = Address::generate(&f.env);
    let supplier = Address::generate(&f.env);
    let amount_in = 10 * ONE_TOKEN;
    mint_usdc(&f, &payer, amount_in);

    let path = vec![&f.env, f.usdc_id.clone(), xlm_id, f.eurc_id.clone()];
    let deadline = f.env.ledger().timestamp() + 300;

    f.env.mock_auths(&[soroban_sdk::testutils::MockAuth {
        address: &payer,
        invoke: &soroban_sdk::testutils::MockAuthInvoke {
            contract: &f.router_id,
            fn_name: "swap_and_pay",
            args: (
                &payer,
                &supplier,
                &f.usdc_id,
                &f.eurc_id,
                amount_in,
                150u32,
                &path,
                deadline,
            )
                .into_val(&f.env),
            sub_invokes: &[soroban_sdk::testutils::MockAuthInvoke {
                contract: &f.usdc_id,
                fn_name: "transfer",
                args: (&payer, &f.router_id, amount_in).into_val(&f.env),
                sub_invokes: &[],
            }],
        },
    }]);

    let res = f.router.swap_and_pay(
        &payer,
        &supplier,
        &f.usdc_id,
        &f.eurc_id,
        &amount_in,
        &150,
        &path,
        &deadline,
    );
    // Round the fee up on each hop. Deferring rounding pays one extra stroop.
    assert_eq!(res.amount_out, 92_849_193);
    assert!(res.amount_out >= res.min_acceptable_out);
    assert_eq!(f.eurc.balance(&supplier), res.amount_out);
    assert_eq!(f.usdc.balance(&pair_usdc_xlm), amount_in);
    assert_eq!(f.usdc.balance(&f.router_id), 0);
    assert_eq!(f.eurc.balance(&f.router_id), 0);
}

#[test]
fn swap_and_pay_fails_closed_on_skewed_testnet_pool_reserves() {
    let f = setup_fixture();
    let payer = Address::generate(&f.env);
    let supplier = Address::generate(&f.env);
    let amount_in = 10 * ONE_TOKEN; // 10 USDC
    mint_usdc(&f, &payer, amount_in);

    // Exact LIVE Stellar Testnet Soroswap USDC/EURC pair reserves (`CDA3ZNR4...`):
    // 6,251.6503083 USDC vs 3.8475888 EURC -> severely skewed!
    f.soroswap.set_pair(
        &f.usdc_id,
        &f.eurc_id,
        &f.pair_id,
        &62_516_503_083,
        &38_475_888,
    );

    let path = vec![&f.env, f.usdc_id.clone(), f.eurc_id.clone()];
    let deadline = f.env.ledger().timestamp() + 300;

    f.env.mock_all_auths();
    let err = f
        .router
        .try_swap_and_pay(
            &payer,
            &supplier,
            &f.usdc_id,
            &f.eurc_id,
            &amount_in,
            &200, // 2% max slippage
            &path,
            &deadline,
        )
        .unwrap_err()
        .unwrap();
    assert_eq!(err, DeFiRouterError::SwapPriceGuardRefused.into());

    // Zero funds moved on refusal!
    assert_eq!(f.usdc.balance(&payer), amount_in);
    assert_eq!(f.eurc.balance(&supplier), 0);
    assert_eq!(f.usdc.balance(&f.router_id), 0);
}

#[test]
fn swap_and_pay_fails_closed_when_oracle_guard_refuses() {
    let f = setup_fixture();
    let payer = Address::generate(&f.env);
    let supplier = Address::generate(&f.env);
    let amount_in = 10 * ONE_TOKEN;
    mint_usdc(&f, &payer, amount_in);

    f.oracle.set_refuse(&f.eurc_id, &true);

    let path = vec![&f.env, f.usdc_id.clone(), f.eurc_id.clone()];
    let deadline = f.env.ledger().timestamp() + 300;

    f.env.mock_all_auths();
    let res = f.router.try_swap_and_pay(
        &payer,
        &supplier,
        &f.usdc_id,
        &f.eurc_id,
        &amount_in,
        &100,
        &path,
        &deadline,
    );
    assert!(res.is_err());
    assert_eq!(f.usdc.balance(&payer), amount_in);
    assert_eq!(f.eurc.balance(&supplier), 0);
}

#[test]
fn swap_and_pay_fails_closed_when_actual_output_shortfalls_min_out() {
    let f = setup_fixture();
    let payer = Address::generate(&f.env);
    let supplier = Address::generate(&f.env);
    let amount_in = 50 * ONE_TOKEN;
    mint_usdc(&f, &payer, amount_in);

    // Pre-quote looks fine, but pool actually delivers 1 stroop less than min_out!
    f.soroswap.set_shortfall(&true);

    let path = vec![&f.env, f.usdc_id.clone(), f.eurc_id.clone()];
    let deadline = f.env.ledger().timestamp() + 300;

    f.env.mock_all_auths();
    let err = f
        .router
        .try_swap_and_pay(
            &payer,
            &supplier,
            &f.usdc_id,
            &f.eurc_id,
            &amount_in,
            &100,
            &path,
            &deadline,
        )
        .unwrap_err()
        .unwrap();
    assert_eq!(err, DeFiRouterError::SwapPriceGuardRefused.into());

    // Entire tx reverted atomically — payer keeps full balance!
    assert_eq!(f.usdc.balance(&payer), amount_in);
    assert_eq!(f.eurc.balance(&supplier), 0);
}

#[test]
fn swap_and_pay_validates_inputs_deadline_slippage_path_and_auth() {
    let f = setup_fixture();
    let payer = Address::generate(&f.env);
    let supplier = Address::generate(&f.env);
    let other_token = Address::generate(&f.env);
    let amount_in = 10 * ONE_TOKEN;
    mint_usdc(&f, &payer, amount_in);

    let valid_path = vec![&f.env, f.usdc_id.clone(), f.eurc_id.clone()];
    let now = f.env.ledger().timestamp();
    let deadline = now + 300;

    // 1. Missing payer auth -> fails.
    assert!(f
        .router
        .try_swap_and_pay(
            &payer,
            &supplier,
            &f.usdc_id,
            &f.eurc_id,
            &amount_in,
            &100,
            &valid_path,
            &deadline,
        )
        .is_err());

    f.env.mock_all_auths();

    // 2. Identical assets -> IdenticalAssets.
    assert_eq!(
        f.router
            .try_swap_and_pay(
                &payer,
                &supplier,
                &f.usdc_id,
                &f.usdc_id,
                &amount_in,
                &100,
                &vec![&f.env, f.usdc_id.clone(), f.usdc_id.clone()],
                &deadline,
            )
            .unwrap_err()
            .unwrap(),
        DeFiRouterError::IdenticalAssets.into()
    );

    // 3. Amount <= 0 -> InvalidAmount.
    assert_eq!(
        f.router
            .try_swap_and_pay(
                &payer,
                &supplier,
                &f.usdc_id,
                &f.eurc_id,
                &0,
                &100,
                &valid_path,
                &deadline,
            )
            .unwrap_err()
            .unwrap(),
        DeFiRouterError::InvalidAmount.into()
    );

    // 4. Slippage > MAX_SLIPPAGE_BPS -> SlippageTooHigh.
    assert_eq!(
        f.router
            .try_swap_and_pay(
                &payer,
                &supplier,
                &f.usdc_id,
                &f.eurc_id,
                &amount_in,
                &(MAX_SLIPPAGE_BPS + 1),
                &valid_path,
                &deadline,
            )
            .unwrap_err()
            .unwrap(),
        DeFiRouterError::SlippageTooHigh.into()
    );

    // 5. Expired deadline (`now >= deadline`) -> DeadlineExpired.
    assert_eq!(
        f.router
            .try_swap_and_pay(
                &payer,
                &supplier,
                &f.usdc_id,
                &f.eurc_id,
                &amount_in,
                &100,
                &valid_path,
                &now,
            )
            .unwrap_err()
            .unwrap(),
        DeFiRouterError::DeadlineExpired.into()
    );

    // 6. Path too short / wrong endpoints / consecutive duplicates -> InvalidSwapPath.
    assert_eq!(
        f.router
            .try_swap_and_pay(
                &payer,
                &supplier,
                &f.usdc_id,
                &f.eurc_id,
                &amount_in,
                &100,
                &vec![&f.env, f.usdc_id.clone()],
                &deadline,
            )
            .unwrap_err()
            .unwrap(),
        DeFiRouterError::InvalidSwapPath.into()
    );
    assert_eq!(
        f.router
            .try_swap_and_pay(
                &payer,
                &supplier,
                &f.usdc_id,
                &f.eurc_id,
                &amount_in,
                &100,
                &vec![&f.env, f.usdc_id.clone(), other_token.clone()],
                &deadline,
            )
            .unwrap_err()
            .unwrap(),
        DeFiRouterError::InvalidSwapPath.into()
    );
    assert_eq!(
        f.router
            .try_swap_and_pay(
                &payer,
                &supplier,
                &f.usdc_id,
                &f.eurc_id,
                &amount_in,
                &100,
                &vec![&f.env, f.usdc_id.clone(), f.usdc_id.clone(), f.eurc_id.clone()],
                &deadline,
            )
            .unwrap_err()
            .unwrap(),
        DeFiRouterError::InvalidSwapPath.into()
    );

    // 7. Recipient == router contract -> InvalidRecipient.
    assert_eq!(
        f.router
            .try_swap_and_pay(
                &payer,
                &f.router_id,
                &f.usdc_id,
                &f.eurc_id,
                &amount_in,
                &100,
                &valid_path,
                &deadline,
            )
            .unwrap_err()
            .unwrap(),
        DeFiRouterError::InvalidRecipient.into()
    );

    // 8. Missing pool pair -> SwapRouteUnavailable.
    f.oracle.set_price(&other_token, &SCALE_14);
    assert_eq!(
        f.router
            .try_swap_and_pay(
                &payer,
                &supplier,
                &f.usdc_id,
                &other_token,
                &amount_in,
                &100,
                &vec![&f.env, f.usdc_id.clone(), other_token.clone()],
                &deadline,
            )
            .unwrap_err()
            .unwrap(),
        DeFiRouterError::SwapRouteUnavailable.into()
    );
}
