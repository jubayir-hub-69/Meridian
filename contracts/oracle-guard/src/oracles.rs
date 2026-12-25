//! Cross-contract oracle adapters for live Stellar Testnet oracle ABIs:
//! - Reflector SEP-40 CEX & FX (`decimals()`, `lastprice(Asset) -> Option<PriceData>`)
//! - RedStone MultiFeed (`read_price_data_for_feed(String) -> Result<PriceData, Error>`)
//! - Chainlink Data Feeds Proxy (`latest_round(BytesN<32>, u32) -> Result<Round, ProxyReadError>`)
//!
//! Every cross-contract call uses `Env::try_invoke_contract` so a single reverting,
//! missing, or malformed oracle never aborts collection of the remaining configured sources.

use soroban_sdk::{
    contracttype, vec, Address, Env, IntoVal, InvokeError, Symbol, Val, Vec, I256, U256,
};

use crate::math::pow10_u128;
use crate::types::{
    ChainlinkSource, OracleSource, RedStoneSource, ReflectorSource, SourceKind, SourceReading,
    SourceStatus, MAX_FUTURE_SKEW_SECS, MAX_SOURCE_DECIMALS, NORMALIZED_DECIMALS,
};

// ################## EXTERNAL WIRE TYPES (LIVE TESTNET VERIFIED) ##################

/// Reflector SEP-40 `PriceData` wire layout (`{"price": i128, "timestamp": u64}`).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReflectorPriceData {
    pub price: i128,
    pub timestamp: u64,
}

/// RedStone MultiFeed `PriceData` wire layout
/// (`{"package_timestamp": u64, "price": U256, "write_timestamp": u64}`).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RedStonePriceData {
    pub package_timestamp: u64,
    pub price: U256,
    pub write_timestamp: u64,
}

/// Chainlink Data Feeds Proxy `Round` wire layout
/// (`{"answer": I256, "round_id": u64, "timestamp": u64}`).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChainlinkRound {
    pub answer: I256,
    pub round_id: u64,
    pub timestamp: u64,
}

// ################## SOURCE EVALUATION ##################

/// Queries a single configured oracle source, normalizes its price to 14 decimals and its
/// timestamp to Unix seconds, and validates freshness without panicking.
pub fn read_source(
    e: &Env,
    source: &OracleSource,
    now: u64,
    max_age_secs: u64,
) -> SourceReading {
    match source {
        OracleSource::Reflector(src) => read_reflector(e, src, now, max_age_secs),
        OracleSource::RedStone(src) => read_redstone(e, src, now, max_age_secs),
        OracleSource::Chainlink(src) => read_chainlink(e, src, now, max_age_secs),
    }
}

fn read_reflector(
    e: &Env,
    src: &ReflectorSource,
    now: u64,
    max_age_secs: u64,
) -> SourceReading {
    let decimals = match e.try_invoke_contract::<u32, InvokeError>(
        &src.contract,
        &Symbol::new(e, "decimals"),
        Vec::<Val>::new(e),
    ) {
        Ok(Ok(d)) => d,
        _ => return failed_reading(SourceKind::Reflector, src.contract.clone(), 0, SourceStatus::CallFailed),
    };

    if decimals > MAX_SOURCE_DECIMALS {
        return failed_reading(
            SourceKind::Reflector,
            src.contract.clone(),
            decimals,
            SourceStatus::PriceOverflow,
        );
    }

    let args: Vec<Val> = vec![e, src.asset.clone().into_val(e)];
    let maybe_data = match e.try_invoke_contract::<Option<ReflectorPriceData>, InvokeError>(
        &src.contract,
        &Symbol::new(e, "lastprice"),
        args,
    ) {
        Ok(Ok(opt)) => opt,
        _ => {
            return failed_reading(
                SourceKind::Reflector,
                src.contract.clone(),
                decimals,
                SourceStatus::CallFailed,
            )
        }
    };

    let data = match maybe_data {
        Some(d) => d,
        None => {
            return failed_reading(
                SourceKind::Reflector,
                src.contract.clone(),
                decimals,
                SourceStatus::NoPrice,
            )
        }
    };

    if data.price <= 0 {
        return SourceReading {
            source_kind: SourceKind::Reflector,
            contract: src.contract.clone(),
            raw_price: data.price,
            source_decimals: decimals,
            normalized_price: 0,
            timestamp: data.timestamp,
            age_secs: now.saturating_sub(data.timestamp),
            status: SourceStatus::NonPositivePrice,
        };
    }

    let normalized = match scale_i128_to_14(data.price, decimals) {
        Some(p) if p > 0 => p,
        Some(_) => {
            return SourceReading {
                source_kind: SourceKind::Reflector,
                contract: src.contract.clone(),
                raw_price: data.price,
                source_decimals: decimals,
                normalized_price: 0,
                timestamp: data.timestamp,
                age_secs: now.saturating_sub(data.timestamp),
                status: SourceStatus::NonPositivePrice,
            }
        }
        None => {
            return SourceReading {
                source_kind: SourceKind::Reflector,
                contract: src.contract.clone(),
                raw_price: data.price,
                source_decimals: decimals,
                normalized_price: 0,
                timestamp: data.timestamp,
                age_secs: now.saturating_sub(data.timestamp),
                status: SourceStatus::PriceOverflow,
            }
        }
    };

    finalize_reading(
        SourceKind::Reflector,
        src.contract.clone(),
        data.price,
        decimals,
        normalized,
        data.timestamp,
        now,
        max_age_secs,
    )
}

fn read_redstone(
    e: &Env,
    src: &RedStoneSource,
    now: u64,
    max_age_secs: u64,
) -> SourceReading {
    if src.decimals > MAX_SOURCE_DECIMALS {
        return failed_reading(
            SourceKind::RedStone,
            src.contract.clone(),
            src.decimals,
            SourceStatus::PriceOverflow,
        );
    }

    let args: Vec<Val> = vec![e, src.feed_id.clone().into_val(e)];
    let data = match e.try_invoke_contract::<RedStonePriceData, InvokeError>(
        &src.contract,
        &Symbol::new(e, "read_price_data_for_feed"),
        args,
    ) {
        Ok(Ok(d)) => d,
        _ => {
            return failed_reading(
                SourceKind::RedStone,
                src.contract.clone(),
                src.decimals,
                SourceStatus::CallFailed,
            )
        }
    };

    // RedStone MultiFeed stores `package_timestamp` in Unix milliseconds (13 digits).
    let ts_secs = data.package_timestamp / 1_000;
    let raw_i128 = data
        .price
        .to_u128()
        .and_then(|v| i128::try_from(v).ok())
        .unwrap_or(0);

    if data.price == U256::from_u32(e, 0) {
        return SourceReading {
            source_kind: SourceKind::RedStone,
            contract: src.contract.clone(),
            raw_price: 0,
            source_decimals: src.decimals,
            normalized_price: 0,
            timestamp: ts_secs,
            age_secs: now.saturating_sub(ts_secs),
            status: SourceStatus::NonPositivePrice,
        };
    }

    let normalized = match scale_u256_to_14(e, &data.price, src.decimals) {
        Some(p) if p > 0 => p,
        Some(_) => {
            return SourceReading {
                source_kind: SourceKind::RedStone,
                contract: src.contract.clone(),
                raw_price: raw_i128,
                source_decimals: src.decimals,
                normalized_price: 0,
                timestamp: ts_secs,
                age_secs: now.saturating_sub(ts_secs),
                status: SourceStatus::NonPositivePrice,
            }
        }
        None => {
            return SourceReading {
                source_kind: SourceKind::RedStone,
                contract: src.contract.clone(),
                raw_price: raw_i128,
                source_decimals: src.decimals,
                normalized_price: 0,
                timestamp: ts_secs,
                age_secs: now.saturating_sub(ts_secs),
                status: SourceStatus::PriceOverflow,
            }
        }
    };

    finalize_reading(
        SourceKind::RedStone,
        src.contract.clone(),
        raw_i128,
        src.decimals,
        normalized,
        ts_secs,
        now,
        max_age_secs,
    )
}

fn read_chainlink(
    e: &Env,
    src: &ChainlinkSource,
    now: u64,
    max_age_secs: u64,
) -> SourceReading {
    if src.decimals > MAX_SOURCE_DECIMALS {
        return failed_reading(
            SourceKind::Chainlink,
            src.contract.clone(),
            src.decimals,
            SourceStatus::PriceOverflow,
        );
    }

    let args: Vec<Val> = vec![e, src.data_id.clone().into_val(e), src.decimals.into_val(e)];
    let round = match e.try_invoke_contract::<ChainlinkRound, InvokeError>(
        &src.contract,
        &Symbol::new(e, "latest_round"),
        args,
    ) {
        Ok(Ok(r)) => r,
        _ => {
            return failed_reading(
                SourceKind::Chainlink,
                src.contract.clone(),
                src.decimals,
                SourceStatus::CallFailed,
            )
        }
    };

    let raw_i128 = round.answer.to_i128().unwrap_or(0);
    let zero = I256::from_i32(e, 0);
    if round.answer <= zero {
        return SourceReading {
            source_kind: SourceKind::Chainlink,
            contract: src.contract.clone(),
            raw_price: raw_i128,
            source_decimals: src.decimals,
            normalized_price: 0,
            timestamp: round.timestamp,
            age_secs: now.saturating_sub(round.timestamp),
            status: SourceStatus::NonPositivePrice,
        };
    }

    let normalized = match scale_i256_to_14(e, &round.answer, src.decimals) {
        Some(p) if p > 0 => p,
        Some(_) => {
            return SourceReading {
                source_kind: SourceKind::Chainlink,
                contract: src.contract.clone(),
                raw_price: raw_i128,
                source_decimals: src.decimals,
                normalized_price: 0,
                timestamp: round.timestamp,
                age_secs: now.saturating_sub(round.timestamp),
                status: SourceStatus::NonPositivePrice,
            }
        }
        None => {
            return SourceReading {
                source_kind: SourceKind::Chainlink,
                contract: src.contract.clone(),
                raw_price: raw_i128,
                source_decimals: src.decimals,
                normalized_price: 0,
                timestamp: round.timestamp,
                age_secs: now.saturating_sub(round.timestamp),
                status: SourceStatus::PriceOverflow,
            }
        }
    };

    finalize_reading(
        SourceKind::Chainlink,
        src.contract.clone(),
        raw_i128,
        src.decimals,
        normalized,
        round.timestamp,
        now,
        max_age_secs,
    )
}

// ################## HELPERS ##################

#[allow(clippy::too_many_arguments)]
fn finalize_reading(
    source_kind: SourceKind,
    contract: Address,
    raw_price: i128,
    source_decimals: u32,
    normalized_price: i128,
    timestamp: u64,
    now: u64,
    max_age_secs: u64,
) -> SourceReading {
    let age_secs = now.saturating_sub(timestamp);
    let status = if timestamp == 0 {
        SourceStatus::InvalidTimestamp
    } else if timestamp > now.saturating_add(MAX_FUTURE_SKEW_SECS) {
        SourceStatus::FutureTimestamp
    } else if age_secs > max_age_secs {
        SourceStatus::Stale
    } else {
        SourceStatus::Ok
    };

    SourceReading {
        source_kind,
        contract,
        raw_price,
        source_decimals,
        normalized_price,
        timestamp,
        age_secs,
        status,
    }
}

fn failed_reading(
    source_kind: SourceKind,
    contract: Address,
    source_decimals: u32,
    status: SourceStatus,
) -> SourceReading {
    SourceReading {
        source_kind,
        contract,
        raw_price: 0,
        source_decimals,
        normalized_price: 0,
        timestamp: 0,
        age_secs: 0,
        status,
    }
}

fn scale_i128_to_14(price: i128, decimals: u32) -> Option<i128> {
    if price <= 0 {
        return Some(0);
    }
    if decimals == NORMALIZED_DECIMALS {
        Some(price)
    } else if decimals < NORMALIZED_DECIMALS {
        let factor = pow10_u128(NORMALIZED_DECIMALS - decimals)?;
        let factor_i128 = i128::try_from(factor).ok()?;
        price.checked_mul(factor_i128)
    } else {
        let factor = pow10_u128(decimals - NORMALIZED_DECIMALS)?;
        let factor_i128 = i128::try_from(factor).ok()?;
        Some(price / factor_i128)
    }
}

fn scale_u256_to_14(e: &Env, price: &U256, decimals: u32) -> Option<i128> {
    if decimals == NORMALIZED_DECIMALS {
        let v = price.to_u128()?;
        i128::try_from(v).ok()
    } else if decimals < NORMALIZED_DECIMALS {
        let v = price.to_u128()?;
        let v_i128 = i128::try_from(v).ok()?;
        let factor = pow10_u128(NORMALIZED_DECIMALS - decimals)?;
        let factor_i128 = i128::try_from(factor).ok()?;
        v_i128.checked_mul(factor_i128)
    } else {
        let factor = pow10_u128(decimals - NORMALIZED_DECIMALS)?;
        let scaled = price.div(&U256::from_u128(e, factor));
        let v = scaled.to_u128()?;
        i128::try_from(v).ok()
    }
}

fn scale_i256_to_14(e: &Env, price: &I256, decimals: u32) -> Option<i128> {
    if decimals == NORMALIZED_DECIMALS {
        price.to_i128()
    } else if decimals < NORMALIZED_DECIMALS {
        let v = price.to_i128()?;
        let factor = pow10_u128(NORMALIZED_DECIMALS - decimals)?;
        let factor_i128 = i128::try_from(factor).ok()?;
        v.checked_mul(factor_i128)
    } else {
        let factor = pow10_u128(decimals - NORMALIZED_DECIMALS)?;
        let factor_i128 = i128::try_from(factor).ok()?;
        let scaled = price.div(&I256::from_i128(e, factor_i128));
        scaled.to_i128()
    }
}
