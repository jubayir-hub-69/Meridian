//! Storage keys, state structs, view types, error codes, constants, and events
//! for `MeridianDeFiRouter`.

use soroban_sdk::{contracterror, contractevent, contracttype, Address};

// ################## CONSTANTS ##################

/// Approximate ledgers in 24 hours (~5s per ledger).
pub const DAY_IN_LEDGERS: u32 = 17_280;

/// Instance TTL renewal threshold (~30 days, matching XOXNO protocol guidance).
pub const INSTANCE_TTL_THRESHOLD: u32 = 30 * DAY_IN_LEDGERS;

/// Instance TTL extension target (~180 days, clamped by host max TTL).
pub const INSTANCE_TTL_EXTEND_TO: u32 = 180 * DAY_IN_LEDGERS;

/// Persistent pointer/buffer TTL renewal threshold (~30 days).
pub const POINTER_TTL_THRESHOLD: u32 = 30 * DAY_IN_LEDGERS;

/// Persistent pointer/buffer TTL extension target (~120 days).
pub const POINTER_TTL_EXTEND_TO: u32 = 120 * DAY_IN_LEDGERS;

/// Maximum permitted slippage tolerance for `swap_and_pay` (50% = 5,000 bps).
pub const MAX_SLIPPAGE_BPS: u32 = 5_000;

/// Maximum hop vector length for `swap_and_pay` (up to 5 pool hops).
pub const MAX_SWAP_PATH_LEN: u32 = 6;

// ################## STORAGE KEYS ##################

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    /// Immutable protocol configuration stored in instance storage.
    Config,
    /// Per-`(owner, asset)` operating liquidity buffer in persistent storage.
    Buffer(Address, Address),
    /// Per-`(owner, asset)` XOXNO Lending position tracking in persistent storage.
    YieldPosition(Address, Address),
}

// ################## CONFIG & STATE ##################

/// Immutable external protocol addresses bound once in `__constructor`.
///
/// There is intentionally NO admin role and NO address-mutation entrypoint so
/// no privileged party can ever redirect or custody user funds.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RouterConfig {
    pub oracle_guard: Address,
    pub xoxno_controller: Address,
    pub xoxno_position_nft: Address,
    pub xoxno_pool: Address,
    pub soroswap_router: Address,
}

/// Persistent tracking metadata for an owner's isolated XOXNO Lending position.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct YieldPositionRecord {
    /// Active XOXNO Lending account ID (`0` when no position is currently open).
    pub account_id: u64,
    /// XOXNO Lending hub ID for the position (e.g., `1` = Hub 1 Core).
    pub hub_id: u32,
    /// XOXNO Lending spoke ID for the position (e.g., `1` = Spoke 1 Core).
    pub spoke_id: u32,
    /// Cumulative principal supplied through `MeridianDeFiRouter`.
    pub total_supplied: i128,
    /// Cumulative underlying withdrawn through `MeridianDeFiRouter` (includes yield).
    pub total_withdrawn: i128,
}

/// Result returned by `supply_excess` and `withdraw_yield`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct YieldActionResult {
    pub owner: Address,
    pub asset: Address,
    pub hub_id: u32,
    pub spoke_id: u32,
    /// Active XOXNO account ID after the action (`0` if a full exit closed it).
    pub xoxno_account_id: u64,
    /// Exact underlying token amount supplied or withdrawn in this call.
    pub amount: i128,
    /// Live collateral balance remaining on XOXNO Lending after the action.
    pub current_collateral: i128,
    /// `true` if a withdrawal emptied and closed the XOXNO Lending account.
    pub account_closed: bool,
}

/// Live view of an owner's guarded yield buffer and XOXNO Lending position.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct YieldPositionView {
    pub owner: Address,
    pub asset: Address,
    pub buffer: i128,
    pub xoxno_account_id: u64,
    pub hub_id: u32,
    pub spoke_id: u32,
    pub total_supplied: i128,
    pub total_withdrawn: i128,
    /// Live accrued collateral balance read directly from XOXNO Lending Controller.
    pub current_collateral: i128,
    /// Live RAY supply index (27 decimals) read from XOXNO Lending Controller (`0` if inactive).
    pub supply_index: i128,
}

/// Result returned by `swap_and_pay`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SwapPayResult {
    pub payer: Address,
    pub recipient: Address,
    pub asset_in: Address,
    pub asset_out: Address,
    pub amount_in: i128,
    pub amount_out: i128,
    pub fair_out: i128,
    pub min_acceptable_out: i128,
    pub price_in: i128,
    pub price_out: i128,
}

// ################## ERRORS ##################

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum DeFiRouterError {
    /// Contract configuration is missing.
    NotInitialized = 7001,
    /// Constructor protocol address is invalid (e.g., self-referential).
    InvalidConfig = 7002,
    /// Owner/payer address cannot be the router contract itself.
    InvalidOwner = 7003,
    /// Recipient address cannot be the router contract itself.
    InvalidRecipient = 7004,
    /// Buffer amount must be >= 0.
    InvalidBufferAmount = 7005,
    /// Token amount must be strictly > 0 and match transferred balance delta.
    InvalidAmount = 7006,
    /// Owner's real token balance does not exceed the configured liquidity buffer.
    NothingAboveBuffer = 7007,
    /// Owner has no active XOXNO Lending position for this asset.
    NoYieldPosition = 7008,
    /// Requested withdrawal exceeds the live XOXNO collateral balance.
    InsufficientYieldBalance = 7009,
    /// `hub_id` or `spoke_id` does not match the owner's active XOXNO position.
    PositionMarketMismatch = 7010,
    /// Stored XOXNO Position NFT is not owned by this router contract.
    PositionOwnershipMismatch = 7011,
    /// Stored XOXNO account mode or spoke attributes do not match expectations.
    PositionAttributesMismatch = 7012,
    /// XOXNO Controller `account_exists` lookup failed unexpectedly.
    XoxnoAccountLookupFailed = 7013,
    /// XOXNO Controller `supply` returned an invalid account ID.
    XoxnoSupplyFailed = 7014,
    /// XOXNO Controller `withdraw` returned a missing or non-positive payout.
    XoxnoWithdrawFailed = 7015,
    /// `asset_in` and `asset_out` must be distinct token contracts.
    IdenticalAssets = 7016,
    /// `max_slippage_bps` exceeds `MAX_SLIPPAGE_BPS` (5,000 = 50%).
    SlippageTooHigh = 7017,
    /// Swap `path` must have 2..=6 hops, start with `asset_in`, end with `asset_out`,
    /// and contain no consecutive duplicate tokens.
    InvalidSwapPath = 7018,
    /// Swap deadline timestamp has already passed (`ledger.timestamp() >= deadline`).
    DeadlineExpired = 7019,
    /// Soroswap Router could not quote the requested swap path (missing pair or empty reserves).
    SwapRouteUnavailable = 7020,
    /// AMM quote or actual swap output fell below `OracleGuard`'s `min_acceptable_out`.
    SwapPriceGuardRefused = 7021,
    /// Checked integer arithmetic overflowed or underflowed.
    ArithmeticOverflow = 7022,
}

// ################## EVENTS ##################

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BufferUpdated {
    #[topic]
    pub owner: Address,
    #[topic]
    pub asset: Address,
    pub buffer_amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct YieldSupplied {
    #[topic]
    pub owner: Address,
    #[topic]
    pub asset: Address,
    pub hub_id: u32,
    pub spoke_id: u32,
    pub xoxno_account_id: u64,
    pub amount: i128,
    pub buffer: i128,
    pub current_collateral: i128,
    pub oracle_price: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct YieldWithdrawn {
    #[topic]
    pub owner: Address,
    #[topic]
    pub asset: Address,
    pub hub_id: u32,
    pub spoke_id: u32,
    pub xoxno_account_id: u64,
    pub amount: i128,
    pub remaining_collateral: i128,
    pub account_closed: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GuardedSwapPaid {
    #[topic]
    pub payer: Address,
    #[topic]
    pub recipient: Address,
    pub asset_in: Address,
    pub asset_out: Address,
    pub amount_in: i128,
    pub amount_out: i128,
    pub fair_out: i128,
    pub min_acceptable_out: i128,
    pub max_slippage_bps: u32,
    pub price_in: i128,
    pub price_out: i128,
}
