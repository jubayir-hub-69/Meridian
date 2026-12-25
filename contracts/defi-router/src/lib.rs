//! # MeridianDeFiRouter
//!
//! Non-custodial, oracle-guarded DeFi yield buffer and AMM swap-and-pay router
//! for Meridian Phase 2 on Stellar Soroban (Protocol 30).
//!
//! ## Security & Zero-Admin Guarantees
//! - All protocol dependencies (`oracle_guard`, `xoxno_controller`,
//!   `xoxno_position_nft`, resolved `xoxno_pool`, `soroswap_router`) are bound
//!   once in `__constructor` and are permanently immutable.
//! - There is NO admin role, NO upgrade key, and NO sweep entrypoint.
//! - Every mutating entrypoint enforces strict `owner.require_auth()` /
//!   `payer.require_auth()`.
//! - Each `(owner, asset)` receives its own isolated XOXNO Lending Position
//!   account (following the official XOXNO DeFindex per-owner adapter pattern).
//! - Withdrawals transfer real tokens directly from the XOXNO Pool to `owner`.
//! - Both `supply_excess` and `swap_and_pay` fail closed via Meridian's
//!   multi-oracle `OracleGuard` before moving user funds on-chain.

#![no_std]

pub mod oracle;
pub mod soroswap;
pub mod types;
pub mod xoxno;

#[cfg(test)]
mod test;

use soroban_sdk::{contract, contractimpl, panic_with_error, token, vec, Address, Env, Vec};

pub use oracle::{GuardedPrice, OracleGuardClient, SwapGuardQuote};
pub use soroswap::SoroswapRouterClient;
pub use types::{
    BufferUpdated, DataKey, DeFiRouterError, GuardedSwapPaid, RouterConfig, SwapPayResult,
    YieldActionResult, YieldPositionRecord, YieldPositionView, YieldSupplied, YieldWithdrawn,
    DAY_IN_LEDGERS, INSTANCE_TTL_EXTEND_TO, INSTANCE_TTL_THRESHOLD, MAX_SLIPPAGE_BPS,
    MAX_SWAP_PATH_LEN, POINTER_TTL_EXTEND_TO, POINTER_TTL_THRESHOLD,
};
pub use xoxno::{
    authorize_transfer_as_current, AccountAttributes, HubAssetKey, MarketIndexRaw, PositionMode,
    XoxnoControllerClient, XoxnoPositionNftClient, XOXNO_WITHDRAW_ALL,
};

#[contract]
pub struct MeridianDeFiRouter;

#[contractimpl]
impl MeridianDeFiRouter {
    /// Initializes immutable protocol addresses and resolves the live XOXNO
    /// Lending Pool address from `xoxno_controller`.
    ///
    /// Fails fast if `xoxno_controller` or `soroswap_router` are unreachable or
    /// uninitialized, or if any address equals this router contract.
    pub fn __constructor(
        e: Env,
        oracle_guard: Address,
        xoxno_controller: Address,
        xoxno_position_nft: Address,
        soroswap_router: Address,
    ) {
        let me = e.current_contract_address();
        if oracle_guard == me
            || xoxno_controller == me
            || xoxno_position_nft == me
            || soroswap_router == me
        {
            panic_with_error!(&e, DeFiRouterError::InvalidConfig);
        }

        let xoxno_pool = XoxnoControllerClient::new(&e, &xoxno_controller).get_pool_address();
        if xoxno_pool == me {
            panic_with_error!(&e, DeFiRouterError::InvalidConfig);
        }

        // Verify Soroswap Router is initialized and reachable on-chain.
        let _factory = SoroswapRouterClient::new(&e, &soroswap_router).get_factory();

        let cfg = RouterConfig {
            oracle_guard,
            xoxno_controller,
            xoxno_position_nft,
            xoxno_pool,
            soroswap_router,
        };
        e.storage().instance().set(&DataKey::Config, &cfg);
        extend_instance_ttl(&e);
    }

    /// Returns the immutable protocol wiring stored at deployment.
    pub fn get_config(e: Env) -> RouterConfig {
        extend_instance_ttl(&e);
        load_config(&e)
    }

    /// Configures the minimum operating token balance (`buffer_amount`) that
    /// `owner` keeps liquid in their wallet/Smart Account before `supply_excess`
    /// deploys idle surplus to XOXNO Lending.
    pub fn set_buffer(e: Env, owner: Address, asset: Address, buffer_amount: i128) {
        extend_instance_ttl(&e);
        owner.require_auth();

        if owner == e.current_contract_address() {
            panic_with_error!(&e, DeFiRouterError::InvalidOwner);
        }
        if buffer_amount < 0 {
            panic_with_error!(&e, DeFiRouterError::InvalidBufferAmount);
        }

        let key = DataKey::Buffer(owner.clone(), asset.clone());
        save_persistent(&e, &key, &buffer_amount);

        BufferUpdated {
            owner,
            asset,
            buffer_amount,
        }
        .publish(&e);
    }

    /// Supplies `owner`'s idle token balance strictly above their configured
    /// liquidity buffer into LIVE XOXNO Lending (`hub_id`, `spoke_id`).
    ///
    /// **Fail-closed guarantee:** Invokes `OracleGuard::assert_price(&asset)`
    /// BEFORE touching any tokens. If oracle feeds are stale, divergent, or
    /// below quorum, the transaction aborts with zero balance changes.
    pub fn supply_excess(
        e: Env,
        owner: Address,
        asset: Address,
        hub_id: u32,
        spoke_id: u32,
    ) -> YieldActionResult {
        extend_instance_ttl(&e);
        owner.require_auth();

        let me = e.current_contract_address();
        if owner == me {
            panic_with_error!(&e, DeFiRouterError::InvalidOwner);
        }

        let cfg = load_config(&e);

        // 1. Fail-closed multi-oracle price check BEFORE moving funds.
        let oracle_client = OracleGuardClient::new(&e, &cfg.oracle_guard);
        let guarded_price = oracle_client.assert_price(&asset);

        // 2. Compute idle surplus above owner's liquidity buffer.
        let token_client = token::Client::new(&e, &asset);
        let owner_balance = token_client.balance(&owner);
        let buffer = load_buffer(&e, &owner, &asset);

        let excess = owner_balance
            .checked_sub(buffer)
            .unwrap_or_else(|| panic_with_error!(&e, DeFiRouterError::ArithmeticOverflow));
        if excess <= 0 {
            panic_with_error!(&e, DeFiRouterError::NothingAboveBuffer);
        }

        // 3. Resolve and validate existing isolated XOXNO account pointer (if any).
        let controller = XoxnoControllerClient::new(&e, &cfg.xoxno_controller);
        let nft = XoxnoPositionNftClient::new(&e, &cfg.xoxno_position_nft);
        let pos_key = DataKey::YieldPosition(owner.clone(), asset.clone());
        let mut record = load_position_record(&e, &pos_key);

        let resolved_account_id = resolve_account_for_supply(
            &e,
            &controller,
            &nft,
            &me,
            &mut record,
            hub_id,
            spoke_id,
        );

        // 4. Pull exact surplus from owner into router, measuring received delta.
        let received = transfer_measured(&e, &token_client, &owner, &me, excess);
        if received <= 0 {
            panic_with_error!(&e, DeFiRouterError::InvalidAmount);
        }

        // 5. All reads are complete. Authorize exact transfer self -> xoxno_pool
        //    and immediately invoke XOXNO Controller `supply`.
        let hub_asset = HubAssetKey {
            asset: asset.clone(),
            hub_id,
        };
        authorize_transfer_as_current(&e, &asset, &me, &cfg.xoxno_pool, received);
        let returned_account_id = controller.supply(
            &me,
            &resolved_account_id,
            &spoke_id,
            &vec![&e, (hub_asset.clone(), received)],
        );
        if returned_account_id == 0 {
            panic_with_error!(&e, DeFiRouterError::XoxnoSupplyFailed);
        }

        // 6. Query live accrued collateral and persist position state + TTLs.
        let current_collateral = controller.get_collateral_amount(&returned_account_id, &hub_asset);
        record.account_id = returned_account_id;
        record.hub_id = hub_id;
        record.spoke_id = spoke_id;
        record.total_supplied = record
            .total_supplied
            .checked_add(received)
            .unwrap_or_else(|| panic_with_error!(&e, DeFiRouterError::ArithmeticOverflow));
        save_persistent(&e, &pos_key, &record);

        YieldSupplied {
            owner: owner.clone(),
            asset: asset.clone(),
            hub_id,
            spoke_id,
            xoxno_account_id: returned_account_id,
            amount: received,
            buffer,
            current_collateral,
            oracle_price: guarded_price.price,
        }
        .publish(&e);

        YieldActionResult {
            owner,
            asset,
            hub_id,
            spoke_id,
            xoxno_account_id: returned_account_id,
            amount: received,
            current_collateral,
            account_closed: false,
        }
    }

    /// Withdraws `amount` of underlying tokens (principal + accrued yield) from
    /// `owner`'s XOXNO Lending position directly back to `owner`.
    ///
    /// Pass `i128::MAX` (or the exact live `current_collateral`) for a clean
    /// full exit that closes the XOXNO account and burns its Position NFT
    /// without leaving rounding dust.
    pub fn withdraw_yield(
        e: Env,
        owner: Address,
        asset: Address,
        hub_id: u32,
        amount: i128,
    ) -> YieldActionResult {
        extend_instance_ttl(&e);
        owner.require_auth();

        let me = e.current_contract_address();
        if owner == me {
            panic_with_error!(&e, DeFiRouterError::InvalidOwner);
        }
        if amount <= 0 {
            panic_with_error!(&e, DeFiRouterError::InvalidAmount);
        }

        let cfg = load_config(&e);
        let pos_key = DataKey::YieldPosition(owner.clone(), asset.clone());
        let mut record = load_position_record(&e, &pos_key);
        let account_id = record.account_id;
        if account_id == 0 {
            panic_with_error!(&e, DeFiRouterError::NoYieldPosition);
        }
        if record.hub_id != hub_id {
            panic_with_error!(&e, DeFiRouterError::PositionMarketMismatch);
        }

        let controller = XoxnoControllerClient::new(&e, &cfg.xoxno_controller);
        let nft = XoxnoPositionNftClient::new(&e, &cfg.xoxno_position_nft);

        match controller.try_account_exists(&account_id) {
            Ok(Ok(true)) => {}
            Ok(Ok(false)) => panic_with_error!(&e, DeFiRouterError::NoYieldPosition),
            _ => panic_with_error!(&e, DeFiRouterError::XoxnoAccountLookupFailed),
        }

        verify_nft_owner(&e, &nft, account_id, &me);

        let hub_asset = HubAssetKey {
            asset: asset.clone(),
            hub_id,
        };
        let collateral = controller.get_collateral_amount(&account_id, &hub_asset);
        if collateral <= 0 {
            panic_with_error!(&e, DeFiRouterError::NoYieldPosition);
        }

        let withdraw_request = if amount == XOXNO_WITHDRAW_ALL || amount == collateral {
            XOXNO_WITHDRAW_ALL
        } else if amount > collateral {
            panic_with_error!(&e, DeFiRouterError::InsufficientYieldBalance);
        } else {
            amount
        };

        // Withdraw directly from XOXNO Pool to `owner` (never custody in router).
        let paid = controller.withdraw(
            &me,
            &account_id,
            &vec![&e, (hub_asset.clone(), withdraw_request)],
            &Some(owner.clone()),
        );

        let actual_withdrawn = match paid.get(0) {
            Some((paid_key, paid_amt)) if paid_key == hub_asset && paid_amt > 0 => paid_amt,
            _ => panic_with_error!(&e, DeFiRouterError::XoxnoWithdrawFailed),
        };

        // Reconcile account closure per XOXNO lifecycle rules.
        let (account_closed, remaining_collateral) = match controller.try_account_exists(&account_id)
        {
            Ok(Ok(true)) => {
                let rem = controller.get_collateral_amount(&account_id, &hub_asset);
                (false, rem)
            }
            Ok(Ok(false)) => {
                record.account_id = 0;
                (true, 0)
            }
            _ => panic_with_error!(&e, DeFiRouterError::XoxnoAccountLookupFailed),
        };

        record.total_withdrawn = record
            .total_withdrawn
            .checked_add(actual_withdrawn)
            .unwrap_or_else(|| panic_with_error!(&e, DeFiRouterError::ArithmeticOverflow));
        save_persistent(&e, &pos_key, &record);

        YieldWithdrawn {
            owner: owner.clone(),
            asset: asset.clone(),
            hub_id,
            spoke_id: record.spoke_id,
            xoxno_account_id: account_id,
            amount: actual_withdrawn,
            remaining_collateral,
            account_closed,
        }
        .publish(&e);

        YieldActionResult {
            owner,
            asset,
            hub_id,
            spoke_id: record.spoke_id,
            xoxno_account_id: record.account_id,
            amount: actual_withdrawn,
            current_collateral: remaining_collateral,
            account_closed,
        }
    }

    /// Returns `owner`'s liquidity buffer, cumulative stats, and live on-chain
    /// accrued collateral + RAY supply index queried directly from XOXNO Lending.
    pub fn get_yield_position(e: Env, owner: Address, asset: Address) -> YieldPositionView {
        extend_instance_ttl(&e);
        let cfg = load_config(&e);
        let buffer = load_buffer(&e, &owner, &asset);
        let pos_key = DataKey::YieldPosition(owner.clone(), asset.clone());
        let record = load_position_record(&e, &pos_key);

        let (active_account_id, current_collateral, supply_index) = if record.account_id == 0 {
            (0, 0, 0)
        } else {
            let controller = XoxnoControllerClient::new(&e, &cfg.xoxno_controller);
            match controller.try_account_exists(&record.account_id) {
                Ok(Ok(true)) => {
                    let hub_asset = HubAssetKey {
                        asset: asset.clone(),
                        hub_id: record.hub_id,
                    };
                    let collateral =
                        controller.get_collateral_amount(&record.account_id, &hub_asset);
                    let index = controller.get_market_index(&hub_asset).supply_index;
                    (record.account_id, collateral, index)
                }
                Ok(Ok(false)) => (0, 0, 0),
                _ => panic_with_error!(&e, DeFiRouterError::XoxnoAccountLookupFailed),
            }
        };

        YieldPositionView {
            owner,
            asset,
            buffer,
            xoxno_account_id: active_account_id,
            hub_id: record.hub_id,
            spoke_id: record.spoke_id,
            total_supplied: record.total_supplied,
            total_withdrawn: record.total_withdrawn,
            current_collateral,
            supply_index,
        }
    }

    /// Renews local persistent TTLs and calls `XoxnoController::renew_account`
    /// for `owner`'s active XOXNO Lending position.
    pub fn renew_position(e: Env, owner: Address, asset: Address) -> u64 {
        extend_instance_ttl(&e);
        owner.require_auth();

        let cfg = load_config(&e);
        let _ = load_buffer(&e, &owner, &asset);
        let pos_key = DataKey::YieldPosition(owner, asset);
        let mut record = load_position_record(&e, &pos_key);
        if record.account_id == 0 {
            return 0;
        }

        let controller = XoxnoControllerClient::new(&e, &cfg.xoxno_controller);
        match controller.try_account_exists(&record.account_id) {
            Ok(Ok(true)) => {
                controller.renew_account(&e.current_contract_address(), &record.account_id);
                save_persistent(&e, &pos_key, &record);
                record.account_id
            }
            Ok(Ok(false)) => {
                record.account_id = 0;
                save_persistent(&e, &pos_key, &record);
                0
            }
            _ => panic_with_error!(&e, DeFiRouterError::XoxnoAccountLookupFailed),
        }
    }

    /// Executes an oracle-guarded Soroswap AMM swap (`asset_in -> asset_out`)
    /// funded by `payer` and delivers `asset_out` directly to `recipient`.
    ///
    /// **3-Layer Fail-Closed Guard:**
    /// 1. Queries `OracleGuard::quote_min_out` — aborts immediately if either
    ///    asset's oracle feeds are stale, divergent, or below quorum.
    /// 2. Pre-checks `SoroswapRouter::router_get_amounts_out` against
    ///    `oracle_quote.min_acceptable_out` — refuses skewed pools with
    ///    `SwapPriceGuardRefused` before pulling a single stroop from `payer`.
    /// 3. Executes `SoroswapRouter::swap_exact_tokens_for_tokens` with
    ///    `amount_out_min = oracle_quote.min_acceptable_out` AND verifies the
    ///    actual measured `asset_out` balance delta `>= min_acceptable_out`
    ///    before forwarding `actual_out` to `recipient`.
    #[allow(clippy::too_many_arguments)]
    pub fn swap_and_pay(
        e: Env,
        payer: Address,
        recipient: Address,
        asset_in: Address,
        asset_out: Address,
        amount_in: i128,
        max_slippage_bps: u32,
        path: Vec<Address>,
        deadline: u64,
    ) -> SwapPayResult {
        extend_instance_ttl(&e);
        payer.require_auth();

        let me = e.current_contract_address();
        if payer == me {
            panic_with_error!(&e, DeFiRouterError::InvalidOwner);
        }
        if recipient == me {
            panic_with_error!(&e, DeFiRouterError::InvalidRecipient);
        }
        if asset_in == asset_out {
            panic_with_error!(&e, DeFiRouterError::IdenticalAssets);
        }
        if amount_in <= 0 {
            panic_with_error!(&e, DeFiRouterError::InvalidAmount);
        }
        if max_slippage_bps > MAX_SLIPPAGE_BPS {
            panic_with_error!(&e, DeFiRouterError::SlippageTooHigh);
        }
        if e.ledger().timestamp() >= deadline {
            panic_with_error!(&e, DeFiRouterError::DeadlineExpired);
        }

        validate_swap_path(&e, &path, &asset_in, &asset_out);

        let cfg = load_config(&e);

        // 1. Fail-closed multi-oracle quote for `(asset_in -> asset_out)`.
        let oracle_client = OracleGuardClient::new(&e, &cfg.oracle_guard);
        let oracle_quote =
            oracle_client.quote_min_out(&asset_in, &asset_out, &amount_in, &max_slippage_bps);
        if oracle_quote.min_acceptable_out <= 0 {
            panic_with_error!(&e, DeFiRouterError::SwapPriceGuardRefused);
        }

        // 2. Pre-check live AMM output against the oracle floor BEFORE moving funds.
        let router = SoroswapRouterClient::new(&e, &cfg.soroswap_router);
        let quoted_amounts = match router.try_router_get_amounts_out(&amount_in, &path) {
            Ok(Ok(amounts)) if amounts.len() == path.len() => amounts,
            _ => panic_with_error!(&e, DeFiRouterError::SwapRouteUnavailable),
        };
        let quoted_out = quoted_amounts
            .get(quoted_amounts.len() - 1)
            .unwrap_or_else(|| panic_with_error!(&e, DeFiRouterError::SwapRouteUnavailable));
        if quoted_out < oracle_quote.min_acceptable_out {
            panic_with_error!(&e, DeFiRouterError::SwapPriceGuardRefused);
        }

        // Resolve first-hop pair address while still in the read phase.
        let hop0 = path.get_unchecked(0);
        let hop1 = path.get_unchecked(1);
        let first_pair = match router.try_router_pair_for(&hop0, &hop1) {
            Ok(Ok(pair)) => pair,
            _ => panic_with_error!(&e, DeFiRouterError::SwapRouteUnavailable),
        };

        // 3. Pull exact `amount_in` from `payer` into router and snapshot `asset_out` balance.
        let token_in = token::Client::new(&e, &asset_in);
        let token_out = token::Client::new(&e, &asset_out);
        let actual_in = transfer_measured(&e, &token_in, &payer, &me, amount_in);
        if actual_in != amount_in {
            panic_with_error!(&e, DeFiRouterError::InvalidAmount);
        }
        let out_bal_before = token_out.balance(&me);

        // 4. All reads are complete. Authorize Soroswap Router's pull `self -> first_pair`
        //    and execute the live AMM swap with `to = self` (Soroswap pulls from `to`
        //    and delivers output to `to`).
        authorize_transfer_as_current(&e, &asset_in, &me, &first_pair, actual_in);
        let swap_amounts = match router.try_swap_exact_tokens_for_tokens(
            &actual_in,
            &oracle_quote.min_acceptable_out,
            &path,
            &me,
            &deadline,
        ) {
            Ok(Ok(amounts)) if amounts.len() == path.len() => amounts,
            _ => panic_with_error!(&e, DeFiRouterError::SwapPriceGuardRefused),
        };

        // 5. Measure actual output balance delta and enforce oracle floor (fail-closed).
        let out_bal_after = token_out.balance(&me);
        let actual_out = out_bal_after
            .checked_sub(out_bal_before)
            .unwrap_or_else(|| panic_with_error!(&e, DeFiRouterError::ArithmeticOverflow));
        let reported_out = swap_amounts
            .get(swap_amounts.len() - 1)
            .unwrap_or_else(|| panic_with_error!(&e, DeFiRouterError::SwapPriceGuardRefused));

        if actual_out < oracle_quote.min_acceptable_out
            || reported_out < oracle_quote.min_acceptable_out
        {
            panic_with_error!(&e, DeFiRouterError::SwapPriceGuardRefused);
        }

        // 6. Deliver swapped `asset_out` directly to `recipient`.
        token_out.transfer(&me, &recipient, &actual_out);

        GuardedSwapPaid {
            payer: payer.clone(),
            recipient: recipient.clone(),
            asset_in: asset_in.clone(),
            asset_out: asset_out.clone(),
            amount_in: actual_in,
            amount_out: actual_out,
            fair_out: oracle_quote.fair_out,
            min_acceptable_out: oracle_quote.min_acceptable_out,
            max_slippage_bps,
            price_in: oracle_quote.price_in,
            price_out: oracle_quote.price_out,
        }
        .publish(&e);

        SwapPayResult {
            payer,
            recipient,
            asset_in,
            asset_out,
            amount_in: actual_in,
            amount_out: actual_out,
            fair_out: oracle_quote.fair_out,
            min_acceptable_out: oracle_quote.min_acceptable_out,
            price_in: oracle_quote.price_in,
            price_out: oracle_quote.price_out,
        }
    }
}

// ################## INTERNAL HELPERS ##################

fn extend_instance_ttl(e: &Env) {
    e.storage()
        .instance()
        .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND_TO);
}

fn load_config(e: &Env) -> RouterConfig {
    e.storage()
        .instance()
        .get(&DataKey::Config)
        .unwrap_or_else(|| panic_with_error!(e, DeFiRouterError::NotInitialized))
}

fn save_persistent<V: soroban_sdk::IntoVal<Env, soroban_sdk::Val>>(
    e: &Env,
    key: &DataKey,
    val: &V,
) {
    e.storage().persistent().set(key, val);
    e.storage()
        .persistent()
        .extend_ttl(key, POINTER_TTL_THRESHOLD, POINTER_TTL_EXTEND_TO);
}

fn load_buffer(e: &Env, owner: &Address, asset: &Address) -> i128 {
    let key = DataKey::Buffer(owner.clone(), asset.clone());
    match e.storage().persistent().get::<DataKey, i128>(&key) {
        Some(buf) => {
            e.storage()
                .persistent()
                .extend_ttl(&key, POINTER_TTL_THRESHOLD, POINTER_TTL_EXTEND_TO);
            buf
        }
        None => 0,
    }
}

fn load_position_record(e: &Env, key: &DataKey) -> YieldPositionRecord {
    match e
        .storage()
        .persistent()
        .get::<DataKey, YieldPositionRecord>(key)
    {
        Some(rec) => {
            e.storage()
                .persistent()
                .extend_ttl(key, POINTER_TTL_THRESHOLD, POINTER_TTL_EXTEND_TO);
            rec
        }
        None => YieldPositionRecord {
            account_id: 0,
            hub_id: 0,
            spoke_id: 0,
            total_supplied: 0,
            total_withdrawn: 0,
        },
    }
}

/// Resolves an owner's stored XOXNO Lending `account_id` before supplying.
///
/// Follows XOXNO's canonical pointer reconciliation rules:
/// - `Ok(Ok(true))`: verifies NFT ownership (`me`), `Normal` mode, and matching
///   `hub_id` / `spoke_id`.
/// - `Ok(Ok(false))`: clears the stale pointer and returns `0` to open a new account.
/// - Any lookup error: panics with `XoxnoAccountLookupFailed` (never silently wipes).
fn resolve_account_for_supply(
    e: &Env,
    controller: &XoxnoControllerClient,
    nft: &XoxnoPositionNftClient,
    me: &Address,
    record: &mut YieldPositionRecord,
    hub_id: u32,
    spoke_id: u32,
) -> u64 {
    if record.account_id == 0 {
        return 0;
    }

    match controller.try_account_exists(&record.account_id) {
        Ok(Ok(true)) => {
            if record.hub_id != hub_id || record.spoke_id != spoke_id {
                panic_with_error!(e, DeFiRouterError::PositionMarketMismatch);
            }
            verify_nft_owner(e, nft, record.account_id, me);
            let attrs = controller.get_account_attributes(&record.account_id);
            if attrs.mode != PositionMode::Normal || attrs.spoke_id != spoke_id {
                panic_with_error!(e, DeFiRouterError::PositionAttributesMismatch);
            }
            record.account_id
        }
        Ok(Ok(false)) => {
            record.account_id = 0;
            0
        }
        _ => panic_with_error!(e, DeFiRouterError::XoxnoAccountLookupFailed),
    }
}

fn verify_nft_owner(
    e: &Env,
    nft: &XoxnoPositionNftClient,
    account_id: u64,
    expected_owner: &Address,
) {
    let token_id = u32::try_from(account_id)
        .unwrap_or_else(|_| panic_with_error!(e, DeFiRouterError::XoxnoAccountLookupFailed));
    match nft.try_owner_of(&token_id) {
        Ok(Ok(actual_owner)) if actual_owner == *expected_owner => {}
        Ok(Ok(_)) => panic_with_error!(e, DeFiRouterError::PositionOwnershipMismatch),
        _ => panic_with_error!(e, DeFiRouterError::XoxnoAccountLookupFailed),
    }
}

fn transfer_measured(
    e: &Env,
    token_client: &token::Client,
    from: &Address,
    to: &Address,
    amount: i128,
) -> i128 {
    let before = token_client.balance(to);
    token_client.transfer(from, to, &amount);
    let after = token_client.balance(to);
    after
        .checked_sub(before)
        .unwrap_or_else(|| panic_with_error!(e, DeFiRouterError::ArithmeticOverflow))
}

fn validate_swap_path(e: &Env, path: &Vec<Address>, asset_in: &Address, asset_out: &Address) {
    let len = path.len();
    if !(2..=MAX_SWAP_PATH_LEN).contains(&len) {
        panic_with_error!(e, DeFiRouterError::InvalidSwapPath);
    }
    if path.get_unchecked(0) != *asset_in || path.get_unchecked(len - 1) != *asset_out {
        panic_with_error!(e, DeFiRouterError::InvalidSwapPath);
    }
    for i in 0..(len - 1) {
        if path.get_unchecked(i) == path.get_unchecked(i + 1) {
            panic_with_error!(e, DeFiRouterError::InvalidSwapPath);
        }
    }
}
