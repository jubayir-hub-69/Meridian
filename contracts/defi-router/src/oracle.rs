//! Cross-contract client definitions for Meridian's `OracleGuard` contract.
//!
//! Field names, types, and signatures match `contracts/oracle-guard/` (agreed on
//! the swarm board in #24).

use soroban_sdk::{contractclient, contracttype, Address, Env};

/// Verified multi-oracle median price returned by `OracleGuard::assert_price`.
#[contracttype]
#[derive(Debug, Clone, Eq, PartialEq)]
pub struct GuardedPrice {
    /// 14-decimal USD median price (`1e14 == $1.00`).
    pub price: i128,
    /// Decimal precision of `price` (`14`).
    pub decimals: u32,
    /// Number of oracle feeds that passed freshness and validity checks.
    pub valid_sources: u32,
    /// Total configured oracle feeds for the asset.
    pub total_sources: u32,
    /// Spread across valid oracle sources in basis points.
    pub spread_bps: u32,
    /// Oldest valid oracle observation timestamp (seconds).
    pub oldest_timestamp: u64,
    /// Newest valid oracle observation timestamp (seconds).
    pub newest_timestamp: u64,
}

/// Oracle-derived fair output and slippage-adjusted floor for a token swap.
#[contracttype]
#[derive(Debug, Clone, Eq, PartialEq)]
pub struct SwapGuardQuote {
    /// Fair output amount in smallest units of `asset_out`.
    pub fair_out: i128,
    /// Minimum acceptable output: `floor(fair_out * (10_000 - max_slippage_bps) / 10_000)`.
    pub min_acceptable_out: i128,
    /// 14-decimal USD median price of `asset_in`.
    pub price_in: i128,
    /// 14-decimal USD median price of `asset_out`.
    pub price_out: i128,
}

/// Cross-contract client for Meridian's fail-closed `OracleGuard`.
#[contractclient(name = "OracleGuardClient")]
pub trait OracleGuard {
    fn assert_price(env: Env, asset: Address) -> GuardedPrice;

    fn quote_min_out(
        env: Env,
        asset_in: Address,
        asset_out: Address,
        amount_in: i128,
        max_slippage_bps: u32,
    ) -> SwapGuardQuote;

    fn assert_swap_rate(
        env: Env,
        asset_in: Address,
        asset_out: Address,
        amount_in: i128,
        actual_or_min_out: i128,
        max_slippage_bps: u32,
    ) -> SwapGuardQuote;
}
