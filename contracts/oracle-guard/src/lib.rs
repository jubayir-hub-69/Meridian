//! # Meridian OracleGuard
//!
//! 3-Oracle Fail-Closed Price Guard for Meridian on Stellar Soroban (Protocol 30).
//!
//! Directly queries live Stellar Testnet oracle contracts without mocks, hardcoded prices,
//! or silent fallbacks:
//! - **Reflector SEP-40** (CEX `CCYOZJC...`, FX `CCSSOHT...`) via `decimals()` + `lastprice(Asset)`
//! - **RedStone MultiFeed** (`CBIHT4H...`) via `read_price_data_for_feed(String)` (ms -> s timestamps)
//! - **Chainlink Data Feeds Proxy** (`CBUF6IA...`) via `latest_round(BytesN<32>, u32)`
//!
//! ## Fail-Closed Guarantees
//! - Every source is called via `try_invoke_contract` so one reverting oracle does not abort
//!   collecting remaining sources, while strictly enforcing `valid_sources >= min_sources`.
//! - Every source is normalized to `14` USD decimals (`1e14` = `$1.00`) and Unix seconds.
//! - Rejects zero/negative prices, zero timestamps, future skew (`> now + 300s`), stale prices
//!   (`now - ts > max_age_secs`), median outside `[min_price, max_price]`, cross-oracle spread
//!   `(max - min) * 10_000 / median > max_deviation_bps`, and AMM swap rates worse than the
//!   oracle-fair output minus `max_slippage_bps`.

#![no_std]

pub mod math;
pub mod oracles;
pub mod types;

#[cfg(test)]
mod test;

use soroban_sdk::{contract, contractimpl, panic_with_error, Address, Env, Vec};

use crate::math::{
    apply_slippage_bps, compute_fair_out, compute_spread_bps, median_sorted, sort_prices,
};
use crate::oracles::read_source;
pub use crate::types::{
    AdminTransferred, AssetConfigured, AssetGuardConfig, AssetRemoved, ChainlinkSource, DataKey,
    FailureReason, GuardInspection, GuardedPrice, OracleGuardError, OracleSource, RedStoneSource,
    ReflectorAsset, ReflectorSource, SourceKind, SourceReading, SourceStatus, SwapGuardQuote,
    BPS_DENOMINATOR, DAY_IN_LEDGERS, MAX_ASSET_DECIMALS, MAX_FUTURE_SKEW_SECS, MAX_SLIPPAGE_BPS,
    MAX_SOURCES, MAX_SOURCE_DECIMALS, NORMALIZED_DECIMALS, TTL_EXTEND_TO, TTL_THRESHOLD,
};

#[contract]
pub struct OracleGuard;

#[contractimpl]
impl OracleGuard {
    /// Initializes the `OracleGuard` contract with an administrator authorized to
    /// configure per-asset oracle feeds and guard parameters.
    pub fn __constructor(e: Env, admin: Address) {
        e.storage().instance().set(&DataKey::Admin, &admin);
        bump_instance_ttl(&e);
    }

    /// Returns the current administrator address.
    pub fn admin(e: Env) -> Address {
        load_admin(&e)
    }

    /// Transfers contract administration to `new_admin`. Requires current admin auth.
    pub fn transfer_admin(e: Env, new_admin: Address) {
        let old_admin = load_admin(&e);
        old_admin.require_auth();
        e.storage().instance().set(&DataKey::Admin, &new_admin);
        bump_instance_ttl(&e);
        AdminTransferred {
            old_admin,
            new_admin,
        }
        .publish(&e);
    }

    /// Configures (or updates) the fail-closed oracle policy for `asset`.
    /// Requires admin authorization and validates all bounds, source limits, and uniqueness.
    pub fn configure_asset(e: Env, asset: Address, config: AssetGuardConfig) {
        let admin = load_admin(&e);
        admin.require_auth();
        validate_config(&e, &config);

        let key = DataKey::AssetConfig(asset.clone());
        e.storage().persistent().set(&key, &config);
        bump_persistent_ttl(&e, &key);
        bump_instance_ttl(&e);

        AssetConfigured {
            asset,
            asset_decimals: config.asset_decimals,
            source_count: config.sources.len(),
            min_sources: config.min_sources,
            max_age_secs: config.max_age_secs,
            max_deviation_bps: config.max_deviation_bps,
            min_price: config.min_price,
            max_price: config.max_price,
        }
        .publish(&e);
    }

    /// Removes the oracle configuration for `asset`. Requires admin authorization.
    pub fn remove_asset(e: Env, asset: Address) {
        let admin = load_admin(&e);
        admin.require_auth();
        let key = DataKey::AssetConfig(asset.clone());
        if !e.storage().persistent().has(&key) {
            panic_with_error!(&e, OracleGuardError::AssetNotConfigured);
        }
        e.storage().persistent().remove(&key);
        bump_instance_ttl(&e);
        AssetRemoved { asset }.publish(&e);
    }

    /// Permissionless helper to extend storage TTL for an asset configuration and instance.
    pub fn extend_ttl(e: Env, asset: Address) {
        let key = DataKey::AssetConfig(asset);
        if !e.storage().persistent().has(&key) {
            panic_with_error!(&e, OracleGuardError::AssetNotConfigured);
        }
        bump_persistent_ttl(&e, &key);
        bump_instance_ttl(&e);
    }

    /// Returns the stored `AssetGuardConfig` for `asset`, or panics with `AssetNotConfigured`.
    pub fn get_config(e: Env, asset: Address) -> AssetGuardConfig {
        load_config(&e, &asset)
    }

    /// Returns `true` if `asset` has an active guard configuration.
    pub fn has_config(e: Env, asset: Address) -> bool {
        e.storage()
            .persistent()
            .has(&DataKey::AssetConfig(asset))
    }

    /// Queries every configured live oracle for `asset`, verifies freshness, quorum,
    /// sanity bounds, and cross-oracle spread, and returns the exact 14-decimal USD median.
    ///
    /// **FAILS CLOSED** with a typed `OracleGuardError` on any violation.
    pub fn assert_price(e: Env, asset: Address) -> GuardedPrice {
        let config = load_config(&e, &asset);
        match evaluate_asset(&e, &asset, &config) {
            EvaluationOutcome::Ok { guarded, .. } => guarded,
            EvaluationOutcome::Err { error, .. } => panic_with_error!(&e, error),
        }
    }

    /// Evaluates `assert_price` on both `asset_in` and `asset_out`, then computes the
    /// oracle-fair output and minimum acceptable output after `max_slippage_bps`.
    ///
    /// Token decimal differences are handled automatically from each asset's configured
    /// `asset_decimals`. **FAILS CLOSED** if either asset's oracle guard refuses.
    pub fn quote_min_out(
        e: Env,
        asset_in: Address,
        asset_out: Address,
        amount_in: i128,
        max_slippage_bps: u32,
    ) -> SwapGuardQuote {
        compute_swap_quote(&e, &asset_in, &asset_out, amount_in, max_slippage_bps)
    }

    /// Evaluates full oracle health on `asset_in` and `asset_out`, computes the oracle-guarded
    /// minimum output, and **FAILS CLOSED** with `SwapRateDeviationExceeded` if
    /// `actual_or_min_out < min_acceptable_out`.
    pub fn assert_swap_rate(
        e: Env,
        asset_in: Address,
        asset_out: Address,
        amount_in: i128,
        actual_or_min_out: i128,
        max_slippage_bps: u32,
    ) -> SwapGuardQuote {
        let quote = compute_swap_quote(&e, &asset_in, &asset_out, amount_in, max_slippage_bps);
        if actual_or_min_out < quote.min_acceptable_out {
            panic_with_error!(&e, OracleGuardError::SwapRateDeviationExceeded);
        }
        quote
    }

    /// Non-panicking diagnostic view returning every individual oracle's raw/normalized price,
    /// age in seconds, pass/fail status, aggregate median (if available), spread bps, and exact
    /// failure reason so UIs and operators can inspect *which oracle refused and why*.
    pub fn inspect_asset(e: Env, asset: Address) -> GuardInspection {
        let now = e.ledger().timestamp();
        let key = DataKey::AssetConfig(asset.clone());
        let config: AssetGuardConfig = match e.storage().persistent().get(&key) {
            Some(c) => c,
            None => {
                return GuardInspection {
                    asset,
                    configured: false,
                    healthy: false,
                    failure_reason: FailureReason::AssetNotConfigured,
                    median_price: 0,
                    decimals: NORMALIZED_DECIMALS,
                    valid_sources: 0,
                    min_sources: 0,
                    total_sources: 0,
                    spread_bps: 0,
                    max_deviation_bps: 0,
                    max_age_secs: 0,
                    ledger_timestamp: now,
                    readings: Vec::new(&e),
                };
            }
        };

        match evaluate_asset(&e, &asset, &config) {
            EvaluationOutcome::Ok { inspection, .. } => inspection,
            EvaluationOutcome::Err { inspection, .. } => inspection,
        }
    }
}

// ################## INTERNAL ENGINE ##################

enum EvaluationOutcome {
    Ok {
        guarded: GuardedPrice,
        inspection: GuardInspection,
    },
    Err {
        error: OracleGuardError,
        inspection: GuardInspection,
    },
}

fn compute_swap_quote(
    e: &Env,
    asset_in: &Address,
    asset_out: &Address,
    amount_in: i128,
    max_slippage_bps: u32,
) -> SwapGuardQuote {
    if amount_in <= 0 {
        panic_with_error!(e, OracleGuardError::InvalidAmount);
    }
    if max_slippage_bps > MAX_SLIPPAGE_BPS {
        panic_with_error!(e, OracleGuardError::InvalidSlippageBps);
    }

    let cfg_in = load_config(e, asset_in);
    let cfg_out = load_config(e, asset_out);

    let price_in = match evaluate_asset(e, asset_in, &cfg_in) {
        EvaluationOutcome::Ok { guarded, .. } => guarded.price,
        EvaluationOutcome::Err { error, .. } => panic_with_error!(e, error),
    };
    let price_out = match evaluate_asset(e, asset_out, &cfg_out) {
        EvaluationOutcome::Ok { guarded, .. } => guarded.price,
        EvaluationOutcome::Err { error, .. } => panic_with_error!(e, error),
    };

    let fair_out = compute_fair_out(
        amount_in,
        price_in,
        price_out,
        cfg_in.asset_decimals,
        cfg_out.asset_decimals,
    )
    .unwrap_or_else(|| panic_with_error!(e, OracleGuardError::MathOverflow));

    if fair_out <= 0 {
        panic_with_error!(e, OracleGuardError::InvalidAmount);
    }

    let min_acceptable_out = apply_slippage_bps(fair_out, max_slippage_bps)
        .unwrap_or_else(|| panic_with_error!(e, OracleGuardError::MathOverflow));

    if min_acceptable_out <= 0 {
        panic_with_error!(e, OracleGuardError::InvalidAmount);
    }

    SwapGuardQuote {
        fair_out,
        min_acceptable_out,
        price_in,
        price_out,
    }
}

fn evaluate_asset(e: &Env, asset: &Address, config: &AssetGuardConfig) -> EvaluationOutcome {
    let now = e.ledger().timestamp();
    let total_sources = config.sources.len();

    let mut readings = Vec::<SourceReading>::new(e);
    let mut valid_prices = [0i128; MAX_SOURCES as usize];
    let mut valid_count: usize = 0;

    let mut oldest_ts: u64 = u64::MAX;
    let mut newest_ts: u64 = 0;

    let mut stale_count: u32 = 0;
    let mut future_count: u32 = 0;
    let mut non_positive_count: u32 = 0;
    let mut other_fail_count: u32 = 0;

    for i in 0..total_sources {
        let src = config.sources.get_unchecked(i);
        let reading = read_source(e, &src, now, config.max_age_secs);

        match reading.status {
            SourceStatus::Ok => {
                if valid_count < MAX_SOURCES as usize {
                    valid_prices[valid_count] = reading.normalized_price;
                    valid_count += 1;
                }
                if reading.timestamp < oldest_ts {
                    oldest_ts = reading.timestamp;
                }
                if reading.timestamp > newest_ts {
                    newest_ts = reading.timestamp;
                }
            }
            SourceStatus::Stale | SourceStatus::InvalidTimestamp => {
                stale_count += 1;
            }
            SourceStatus::FutureTimestamp => {
                future_count += 1;
            }
            SourceStatus::NonPositivePrice => {
                non_positive_count += 1;
            }
            SourceStatus::CallFailed | SourceStatus::NoPrice | SourceStatus::PriceOverflow => {
                other_fail_count += 1;
            }
        }
        readings.push_back(reading);
    }

    let valid_u32 = valid_count as u32;
    if valid_u32 < config.min_sources {
        let (error, reason) = classify_quorum_failure(
            valid_u32,
            config.min_sources,
            stale_count,
            future_count,
            non_positive_count,
            other_fail_count,
        );
        return EvaluationOutcome::Err {
            error,
            inspection: GuardInspection {
                asset: asset.clone(),
                configured: true,
                healthy: false,
                failure_reason: reason,
                median_price: 0,
                decimals: NORMALIZED_DECIMALS,
                valid_sources: valid_u32,
                min_sources: config.min_sources,
                total_sources,
                spread_bps: 0,
                max_deviation_bps: config.max_deviation_bps,
                max_age_secs: config.max_age_secs,
                ledger_timestamp: now,
                readings,
            },
        };
    }

    sort_prices(&mut valid_prices, valid_count);
    let median = median_sorted(&valid_prices[..valid_count]);
    let min_p = valid_prices[0];
    let max_p = valid_prices[valid_count - 1];

    let spread_bps = match compute_spread_bps(min_p, max_p, median) {
        Some(bps) => bps,
        None => {
            return EvaluationOutcome::Err {
                error: OracleGuardError::MathOverflow,
                inspection: GuardInspection {
                    asset: asset.clone(),
                    configured: true,
                    healthy: false,
                    failure_reason: FailureReason::MathOverflow,
                    median_price: median,
                    decimals: NORMALIZED_DECIMALS,
                    valid_sources: valid_u32,
                    min_sources: config.min_sources,
                    total_sources,
                    spread_bps: u32::MAX,
                    max_deviation_bps: config.max_deviation_bps,
                    max_age_secs: config.max_age_secs,
                    ledger_timestamp: now,
                    readings,
                },
            };
        }
    };

    if median < config.min_price || median > config.max_price {
        return EvaluationOutcome::Err {
            error: OracleGuardError::PriceOutOfBounds,
            inspection: GuardInspection {
                asset: asset.clone(),
                configured: true,
                healthy: false,
                failure_reason: FailureReason::PriceOutOfBounds,
                median_price: median,
                decimals: NORMALIZED_DECIMALS,
                valid_sources: valid_u32,
                min_sources: config.min_sources,
                total_sources,
                spread_bps,
                max_deviation_bps: config.max_deviation_bps,
                max_age_secs: config.max_age_secs,
                ledger_timestamp: now,
                readings,
            },
        };
    }

    if spread_bps > config.max_deviation_bps {
        return EvaluationOutcome::Err {
            error: OracleGuardError::OracleDivergenceExceeded,
            inspection: GuardInspection {
                asset: asset.clone(),
                configured: true,
                healthy: false,
                failure_reason: FailureReason::OracleDivergenceExceeded,
                median_price: median,
                decimals: NORMALIZED_DECIMALS,
                valid_sources: valid_u32,
                min_sources: config.min_sources,
                total_sources,
                spread_bps,
                max_deviation_bps: config.max_deviation_bps,
                max_age_secs: config.max_age_secs,
                ledger_timestamp: now,
                readings,
            },
        };
    }

    let guarded = GuardedPrice {
        price: median,
        decimals: NORMALIZED_DECIMALS,
        valid_sources: valid_u32,
        total_sources,
        spread_bps,
        oldest_timestamp: oldest_ts,
        newest_timestamp: newest_ts,
    };

    let inspection = GuardInspection {
        asset: asset.clone(),
        configured: true,
        healthy: true,
        failure_reason: FailureReason::None,
        median_price: median,
        decimals: NORMALIZED_DECIMALS,
        valid_sources: valid_u32,
        min_sources: config.min_sources,
        total_sources,
        spread_bps,
        max_deviation_bps: config.max_deviation_bps,
        max_age_secs: config.max_age_secs,
        ledger_timestamp: now,
        readings,
    };

    EvaluationOutcome::Ok {
        guarded,
        inspection,
    }
}

fn classify_quorum_failure(
    valid_count: u32,
    min_sources: u32,
    stale_count: u32,
    future_count: u32,
    non_positive_count: u32,
    other_fail_count: u32,
) -> (OracleGuardError, FailureReason) {
    if valid_count == 0
        && stale_count > 0
        && future_count == 0
        && non_positive_count == 0
        && other_fail_count == 0
    {
        return (
            OracleGuardError::AllSourcesStale,
            FailureReason::AllSourcesStale,
        );
    }

    if non_positive_count > 0
        && valid_count + non_positive_count >= min_sources
        && stale_count == 0
        && future_count == 0
        && other_fail_count == 0
    {
        return (
            OracleGuardError::ZeroOrNegativePrice,
            FailureReason::ZeroOrNegativePrice,
        );
    }

    if future_count > 0
        && valid_count + future_count >= min_sources
        && stale_count == 0
        && non_positive_count == 0
        && other_fail_count == 0
    {
        return (
            OracleGuardError::FutureTimestampSkew,
            FailureReason::FutureTimestampSkew,
        );
    }

    (
        OracleGuardError::InsufficientFreshSources,
        FailureReason::InsufficientFreshSources,
    )
}

fn validate_config(e: &Env, config: &AssetGuardConfig) {
    let len = config.sources.len();
    if len == 0 || len > MAX_SOURCES {
        panic_with_error!(e, OracleGuardError::InvalidConfig);
    }
    if config.min_sources == 0 || config.min_sources > len {
        panic_with_error!(e, OracleGuardError::InvalidConfig);
    }
    if config.max_age_secs == 0 {
        panic_with_error!(e, OracleGuardError::InvalidConfig);
    }
    if (config.max_deviation_bps as u128) > BPS_DENOMINATOR {
        panic_with_error!(e, OracleGuardError::InvalidConfig);
    }
    if config.min_price <= 0 || config.min_price > config.max_price {
        panic_with_error!(e, OracleGuardError::InvalidConfig);
    }
    if config.asset_decimals > MAX_ASSET_DECIMALS {
        panic_with_error!(e, OracleGuardError::InvalidConfig);
    }

    for i in 0..len {
        let src = config.sources.get_unchecked(i);
        match &src {
            OracleSource::Reflector(_) => {}
            OracleSource::RedStone(rs) => {
                if rs.feed_id.is_empty() || rs.decimals > MAX_SOURCE_DECIMALS {
                    panic_with_error!(e, OracleGuardError::InvalidConfig);
                }
            }
            OracleSource::Chainlink(cl) => {
                if cl.decimals > MAX_SOURCE_DECIMALS {
                    panic_with_error!(e, OracleGuardError::InvalidConfig);
                }
            }
        }
        for j in (i + 1)..len {
            if src == config.sources.get_unchecked(j) {
                panic_with_error!(e, OracleGuardError::DuplicateSource);
            }
        }
    }
}

fn load_admin(e: &Env) -> Address {
    e.storage()
        .instance()
        .get(&DataKey::Admin)
        .unwrap_or_else(|| panic_with_error!(e, OracleGuardError::NotInitialized))
}

fn load_config(e: &Env, asset: &Address) -> AssetGuardConfig {
    e.storage()
        .persistent()
        .get(&DataKey::AssetConfig(asset.clone()))
        .unwrap_or_else(|| panic_with_error!(e, OracleGuardError::AssetNotConfigured))
}

fn bump_instance_ttl(e: &Env) {
    e.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn bump_persistent_ttl(e: &Env, key: &DataKey) {
    e.storage()
        .persistent()
        .extend_ttl(key, TTL_THRESHOLD, TTL_EXTEND_TO);
}
