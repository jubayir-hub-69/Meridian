//! Data types, storage keys, errors, constants, and events for `OracleGuard`.

use soroban_sdk::{contracterror, contractevent, contracttype, Address, BytesN, String, Symbol, Vec};

// ################## CONSTANTS ##################

/// Unified internal USD price precision (`10^14` = `$1.00`), matching Reflector SEP-40 natively.
pub const NORMALIZED_DECIMALS: u32 = 14;

/// Basis-points denominator (`10_000` bps = `100%`).
pub const BPS_DENOMINATOR: u128 = 10_000;

/// Maximum permitted future timestamp skew above current ledger timestamp (5 minutes).
pub const MAX_FUTURE_SKEW_SECS: u64 = 300;

/// Maximum number of oracle sources allowed per asset configuration.
pub const MAX_SOURCES: u32 = 5;

/// Maximum permitted token decimals for configured assets.
pub const MAX_ASSET_DECIMALS: u32 = 18;

/// Maximum permitted source feed decimals.
pub const MAX_SOURCE_DECIMALS: u32 = 18;

/// Maximum permitted swap slippage tolerance (`5_000` bps = `50%`).
pub const MAX_SLIPPAGE_BPS: u32 = 5_000;

/// Approximate ledgers in 24 hours (~5s per ledger).
pub const DAY_IN_LEDGERS: u32 = 17_280;

/// Persistent & instance TTL extension target (~30 days).
pub const TTL_EXTEND_TO: u32 = 30 * DAY_IN_LEDGERS;

/// TTL bump threshold (~29 days).
pub const TTL_THRESHOLD: u32 = TTL_EXTEND_TO - DAY_IN_LEDGERS;

// ################## STORAGE KEYS ##################

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    /// Contract administrator stored in instance storage.
    Admin,
    /// Per-asset oracle guard configuration stored in persistent storage.
    AssetConfig(Address),
}

// ################## ORACLE SOURCE DEFINITIONS ##################

/// SEP-40 `Asset` enum matching live Stellar Testnet Reflector CEX and FX contracts:
/// - Reflector CEX: `CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63`
/// - Reflector FX:  `CCSSOHTBL3LEWUCBBEB5NJFC2OKFRC74OWEIJIZLRJBGAAU4VMU5NV4W`
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ReflectorAsset {
    Stellar(Address),
    Other(Symbol),
}

/// Reflector SEP-40 oracle feed source (`decimals()` + `lastprice(asset)`).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReflectorSource {
    pub contract: Address,
    pub asset: ReflectorAsset,
}

/// RedStone MultiFeed oracle source (`read_price_data_for_feed(feed_id)`).
///
/// Live Testnet RedStone (`CBIHT4HVRIT5OMVLSXZ44J2ZAXYBDDGOSCN3LTN2DOC6SWHDS5IP6BK3`)
/// reports 8-decimal prices as `U256` and Unix millisecond timestamps (`package_timestamp`).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RedStoneSource {
    pub contract: Address,
    pub feed_id: String,
    pub decimals: u32,
}

/// Chainlink Data Feeds Proxy oracle source (`latest_round(data_id, decimals)`).
///
/// Live Testnet Chainlink Proxy (`CBUF6IADAWPWIDWRTHJNINKXHG2UTIQ6TU2F2HRAXWAI7OT3KJPKK6O4`)
/// accepts requested `decimals` (`>= get_min_decimals`, e.g. `14` or `18`) and returns
/// `Round { answer: I256, round_id: u64, timestamp: u64 }` in Unix seconds.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChainlinkSource {
    pub contract: Address,
    pub data_id: BytesN<32>,
    pub decimals: u32,
}

/// Configured live oracle source variant.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum OracleSource {
    Reflector(ReflectorSource),
    RedStone(RedStoneSource),
    Chainlink(ChainlinkSource),
}

/// Per-asset fail-closed oracle guard policy.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AssetGuardConfig {
    /// Underlying token decimals (e.g. `7` for Stellar SAC USDC/XLM/EURC).
    pub asset_decimals: u32,
    /// Distinct oracle sources to query (`1..=MAX_SOURCES`).
    pub sources: Vec<OracleSource>,
    /// Minimum fresh, positive sources required to form a valid median (`1..=sources.len()`).
    pub min_sources: u32,
    /// Maximum permitted age in seconds (`now - timestamp <= max_age_secs`).
    pub max_age_secs: u64,
    /// Maximum cross-oracle spread in basis points: `(max - min) * 10_000 / median <= max_deviation_bps`.
    pub max_deviation_bps: u32,
    /// Lower hard sanity bound on normalized 14-decimal USD median price (`> 0`).
    pub min_price: i128,
    /// Upper hard sanity bound on normalized 14-decimal USD median price (`>= min_price`).
    pub max_price: i128,
}

// ################## RETURN TYPES ##################

/// Validated multi-oracle median price returned by `assert_price`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GuardedPrice {
    /// Median USD price normalized to 14 decimals (`1e14` = `$1.00`).
    pub price: i128,
    /// Always `NORMALIZED_DECIMALS` (`14`).
    pub decimals: u32,
    /// Number of valid fresh sources that contributed to the median.
    pub valid_sources: u32,
    /// Total number of configured sources for this asset.
    pub total_sources: u32,
    /// Cross-oracle spread in basis points: `(max - min) * 10_000 / median`.
    pub spread_bps: u32,
    /// Oldest Unix timestamp (seconds) among valid contributing sources.
    pub oldest_timestamp: u64,
    /// Newest Unix timestamp (seconds) among valid contributing sources.
    pub newest_timestamp: u64,
}

/// Oracle-validated swap quote returned by `quote_min_out` and `assert_swap_rate`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SwapGuardQuote {
    /// Oracle-fair output in smallest units of `asset_out`.
    pub fair_out: i128,
    /// Minimum acceptable output in smallest units of `asset_out` after `max_slippage_bps`.
    pub min_acceptable_out: i128,
    /// Validated 14-decimal USD median price of `asset_in`.
    pub price_in: i128,
    /// Validated 14-decimal USD median price of `asset_out`.
    pub price_out: i128,
}

/// Oracle provider family label for diagnostic inspection.
#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum SourceKind {
    Reflector = 1,
    RedStone = 2,
    Chainlink = 3,
}

/// Individual oracle source evaluation outcome in `inspect_asset`.
#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum SourceStatus {
    /// Source returned a fresh, positive, valid price.
    Ok = 0,
    /// Cross-contract call reverted or returned malformed data.
    CallFailed = 1,
    /// Oracle returned `None` (no price recorded for asset).
    NoPrice = 2,
    /// Oracle returned `<= 0` (or downscaled to `0`).
    NonPositivePrice = 3,
    /// Price scaling overflowed `i128` or source decimals exceeded `MAX_SOURCE_DECIMALS`.
    PriceOverflow = 4,
    /// Oracle reported timestamp `0`.
    InvalidTimestamp = 5,
    /// Oracle timestamp exceeded `now + MAX_FUTURE_SKEW_SECS`.
    FutureTimestamp = 6,
    /// Oracle age exceeded `config.max_age_secs`.
    Stale = 7,
}

/// Overall guard diagnostic failure reason returned by `inspect_asset`.
#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum FailureReason {
    None = 0,
    AssetNotConfigured = 1,
    AllSourcesStale = 2,
    FutureTimestampSkew = 3,
    ZeroOrNegativePrice = 4,
    InsufficientFreshSources = 5,
    PriceOutOfBounds = 6,
    OracleDivergenceExceeded = 7,
    MathOverflow = 8,
}

/// Per-source diagnostic reading returned inside `GuardInspection`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SourceReading {
    pub source_kind: SourceKind,
    pub contract: Address,
    pub raw_price: i128,
    pub source_decimals: u32,
    pub normalized_price: i128,
    pub timestamp: u64,
    pub age_secs: u64,
    pub status: SourceStatus,
}

/// Non-panicking full diagnostic view returned by `inspect_asset`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GuardInspection {
    pub asset: Address,
    pub configured: bool,
    pub healthy: bool,
    pub failure_reason: FailureReason,
    pub median_price: i128,
    pub decimals: u32,
    pub valid_sources: u32,
    pub min_sources: u32,
    pub total_sources: u32,
    pub spread_bps: u32,
    pub max_deviation_bps: u32,
    pub max_age_secs: u64,
    pub ledger_timestamp: u64,
    pub readings: Vec<SourceReading>,
}

// ################## ERRORS ##################

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum OracleGuardError {
    /// Admin storage entry missing (contract not initialized).
    NotInitialized = 5001,
    /// Invalid `AssetGuardConfig` parameters.
    InvalidConfig = 5002,
    /// Duplicate oracle source entry inside `config.sources`.
    DuplicateSource = 5003,
    /// Requested asset has no configured oracle guard policy.
    AssetNotConfigured = 5004,
    /// Fewer than `min_sources` valid fresh sources responded.
    InsufficientFreshSources = 5005,
    /// All configured oracle sources were stale or had zero timestamps.
    AllSourcesStale = 5006,
    /// Oracle source(s) reported timestamps more than `MAX_FUTURE_SKEW_SECS` in the future.
    FutureTimestampSkew = 5007,
    /// Oracle source(s) returned a zero or negative price.
    ZeroOrNegativePrice = 5008,
    /// Computed median price fell outside `[min_price, max_price]`.
    PriceOutOfBounds = 5009,
    /// Cross-oracle spread `(max - min) * 10_000 / median` exceeded `max_deviation_bps`.
    OracleDivergenceExceeded = 5010,
    /// Swap `amount_in <= 0` or computed minimum output rounded to `0`.
    InvalidAmount = 5011,
    /// Swap `max_slippage_bps` exceeded `MAX_SLIPPAGE_BPS` (`5_000`).
    InvalidSlippageBps = 5012,
    /// Actual or minimum swap output fell below oracle-guarded `min_acceptable_out`.
    SwapRateDeviationExceeded = 5013,
    /// Arithmetic overflow during price normalization or swap quote calculation.
    MathOverflow = 5014,
}

// ################## EVENTS ##################

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AssetConfigured {
    #[topic]
    pub asset: Address,
    pub asset_decimals: u32,
    pub source_count: u32,
    pub min_sources: u32,
    pub max_age_secs: u64,
    pub max_deviation_bps: u32,
    pub min_price: i128,
    pub max_price: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AssetRemoved {
    #[topic]
    pub asset: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminTransferred {
    #[topic]
    pub old_admin: Address,
    #[topic]
    pub new_admin: Address,
}
