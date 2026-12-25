//! Cross-contract client definitions for LIVE XOXNO Lending on Stellar Soroban.
//!
//! All types and entrypoint signatures match the verified live Stellar Testnet
//! deployments probed via `stellar contract info interface`:
//! - Controller: `CCXRWJ6SIU2WPFEGLFGJVITPL57QAYIMIO6OAM2NBGNDQSSCK2FFV3F3`
//! - Position NFT: `CDVN5JU675MEDPVRPCYC45AHFC275UH57WEU5OTFE4WFGZBNN7HTLPSY`
//! - Pool (resolved dynamically via `get_pool_address()`):
//!   `CBSGF6QOQAMPFBEVSYPEQHSZRIHJ6RCGUPCRDMUX36DEKRWFAO2PZB5A`

use soroban_sdk::auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation};
use soroban_sdk::{contractclient, contracttype, vec, Address, Env, IntoVal, Symbol, Vec};

/// Market key passed to XOXNO Lending Controller entrypoints.
///
/// Field names and types match live XOXNO Controller ABI (`asset`, `hub_id`).
#[contracttype]
#[derive(Debug, Clone, Eq, PartialEq)]
pub struct HubAssetKey {
    pub asset: Address,
    pub hub_id: u32,
}

/// XOXNO Lending position mode (serialized as `u32` matching live ABI).
#[contracttype]
#[derive(Debug, Copy, Clone, Eq, PartialEq)]
pub enum PositionMode {
    Normal = 0,
    Multiply = 1,
    Long = 2,
    Short = 3,
}

/// Account attributes returned by `XoxnoController::get_account_attributes`.
#[contracttype]
#[derive(Debug, Clone, Eq, PartialEq)]
pub struct AccountAttributes {
    pub mode: PositionMode,
    pub spoke_id: u32,
}

/// Accrued supply/borrow RAY indexes returned by `XoxnoController::get_market_index`.
#[contracttype]
#[derive(Debug, Clone, Eq, PartialEq)]
pub struct MarketIndexRaw {
    pub borrow_index: i128,
    pub supply_index: i128,
}

/// Full-exit sentinel required by XOXNO Lending v2.x (`withdraw(0)` fails with
/// `AmountMustBePositive` #14; passing `i128::MAX` exits 100% cleanly).
pub const XOXNO_WITHDRAW_ALL: i128 = i128::MAX;

/// Cross-contract client for the XOXNO Lending Controller.
#[contractclient(name = "XoxnoControllerClient")]
pub trait XoxnoController {
    fn get_pool_address(env: Env) -> Address;

    fn account_exists(env: Env, account_id: u64) -> bool;

    fn get_account_attributes(env: Env, account_id: u64) -> AccountAttributes;

    fn get_collateral_amount(env: Env, account_id: u64, hub_asset: HubAssetKey) -> i128;

    fn get_market_index(env: Env, hub_asset: HubAssetKey) -> MarketIndexRaw;

    fn supply(
        env: Env,
        caller: Address,
        account_id: u64,
        spoke_id: u32,
        assets: Vec<(HubAssetKey, i128)>,
    ) -> u64;

    fn withdraw(
        env: Env,
        caller: Address,
        account_id: u64,
        withdrawals: Vec<(HubAssetKey, i128)>,
        to: Option<Address>,
    ) -> Vec<(HubAssetKey, i128)>;

    fn renew_account(env: Env, caller: Address, account_id: u64);
}

/// Cross-contract client for the XOXNO Lending Position NFT.
#[contractclient(name = "XoxnoPositionNftClient")]
pub trait XoxnoPositionNft {
    fn owner_of(env: Env, token_id: u32) -> Address;

    fn renew(env: Env, token_id: u32);
}

/// Authorizes the very next cross-contract invocation to pull `amount` of `token`
/// from `from` (this contract) to `to` (e.g., XOXNO Pool or Soroswap Pair).
///
/// IMPORTANT: All read-only cross-contract calls MUST complete BEFORE calling
/// this helper; the spending contract call MUST be the very next invocation.
pub fn authorize_transfer_as_current(
    env: &Env,
    token: &Address,
    from: &Address,
    to: &Address,
    amount: i128,
) {
    let auth_entry = InvokerContractAuthEntry::Contract(SubContractInvocation {
        context: ContractContext {
            contract: token.clone(),
            fn_name: Symbol::new(env, "transfer"),
            args: (from.clone(), to.clone(), amount).into_val(env),
        },
        sub_invocations: vec![env],
    });
    env.authorize_as_current_contract(vec![env, auth_entry]);
}
