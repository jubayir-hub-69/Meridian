//! Cross-contract client definition for LIVE Soroswap Router on Stellar Soroban.
//!
//! Verified via `stellar contract info interface` on Stellar Testnet:
//! - Router: `CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD`
//! - Factory: `CDP3HMUH6SMS3S7NPGNDJLULCOXXEPSHY4JKUKMBNQMATHDHWXRRJTBY`
//!
//! Note on Soroswap auth semantics:
//! `swap_exact_tokens_for_tokens` calls `to.require_auth()`, pulls `path[0]`
//! FROM `to` TO `pair_for(path[0], path[1])`, and sends `path[last]` TO `to`.
//! `MeridianDeFiRouter` therefore pulls `asset_in` from `payer` into itself,
//! authorizes `self -> first_pair`, swaps with `to = self`, validates
//! `actual_out >= oracle_min_out`, and transfers `actual_out` to `recipient`.

use soroban_sdk::{contractclient, Address, Env, Vec};

/// Cross-contract client for the Soroswap Router.
#[contractclient(name = "SoroswapRouterClient")]
pub trait SoroswapRouter {
    fn get_factory(env: Env) -> Address;

    fn router_pair_for(env: Env, token_a: Address, token_b: Address) -> Address;

    fn router_get_amounts_out(env: Env, amount_in: i128, path: Vec<Address>) -> Vec<i128>;

    fn swap_exact_tokens_for_tokens(
        env: Env,
        amount_in: i128,
        amount_out_min: i128,
        path: Vec<Address>,
        to: Address,
        deadline: u64,
    ) -> Vec<i128>;
}
