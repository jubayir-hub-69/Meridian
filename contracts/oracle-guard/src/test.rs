#![cfg(test)]

extern crate std;

use soroban_sdk::{
    contract, contracterror, contractimpl, symbol_short,
    testutils::{Address as _, Ledger as _},
    vec, Address, BytesN, Env, Error as SdkError, String, Symbol, I256, U256,
};

use crate::math::{
    apply_slippage_bps, compute_fair_out, compute_spread_bps, mul_div_rem_u128, mul_div_u128,
};
use crate::oracles::{ChainlinkRound, RedStonePriceData, ReflectorPriceData};
use crate::{
    AssetGuardConfig, ChainlinkSource, FailureReason, OracleGuard, OracleGuardClient,
    OracleGuardError, OracleSource, RedStoneSource, ReflectorAsset, ReflectorSource, SourceKind,
    SourceStatus, NORMALIZED_DECIMALS,
};

// ============================================================================
// TEST-ONLY ORACLE HARNESS CONTRACTS (MATCHING LIVE TESTNET ABIs 1:1)
// ============================================================================

#[contract]
pub struct TestReflectorOracle;

#[contractimpl]
impl TestReflectorOracle {
    pub fn set_decimals(e: Env, decimals: u32) {
        e.storage().instance().set(&symbol_short!("dec"), &decimals);
    }

    pub fn set_price(e: Env, asset: ReflectorAsset, price: i128, timestamp: u64) {
        e.storage().instance().set(&symbol_short!("panic"), &false);
        e.storage()
            .persistent()
            .set(&asset, &ReflectorPriceData { price, timestamp });
    }

    pub fn clear_price(e: Env, asset: ReflectorAsset) {
        e.storage().persistent().remove(&asset);
    }

    pub fn set_should_panic(e: Env, should_panic: bool) {
        e.storage()
            .instance()
            .set(&symbol_short!("panic"), &should_panic);
    }

    pub fn decimals(e: Env) -> u32 {
        if e.storage()
            .instance()
            .get(&symbol_short!("panic"))
            .unwrap_or(false)
        {
            panic!("reflector forced revert");
        }
        e.storage()
            .instance()
            .get(&symbol_short!("dec"))
            .unwrap_or(14u32)
    }

    pub fn lastprice(e: Env, asset: ReflectorAsset) -> Option<ReflectorPriceData> {
        if e.storage()
            .instance()
            .get(&symbol_short!("panic"))
            .unwrap_or(false)
        {
            panic!("reflector forced revert");
        }
        e.storage().persistent().get(&asset)
    }
}

#[contract]
pub struct TestRedStoneOracle;

#[contractimpl]
impl TestRedStoneOracle {
    pub fn set_price(
        e: Env,
        feed_id: String,
        price: U256,
        package_timestamp_ms: u64,
        write_timestamp_ms: u64,
    ) {
        e.storage().persistent().set(
            &feed_id,
            &RedStonePriceData {
                package_timestamp: package_timestamp_ms,
                price,
                write_timestamp: write_timestamp_ms,
            },
        );
    }

    pub fn remove_feed(e: Env, feed_id: String) {
        e.storage().persistent().remove(&feed_id);
    }

    pub fn read_price_data_for_feed(e: Env, feed_id: String) -> Result<RedStonePriceData, SdkError> {
        e.storage()
            .persistent()
            .get(&feed_id)
            .ok_or_else(|| SdkError::from_contract_error(404))
    }
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum TestChainlinkError {
    NoDataPresent = 50,
    InvalidDecimals = 51,
}

#[contract]
pub struct TestChainlinkProxy;

#[contractimpl]
impl TestChainlinkProxy {
    pub fn set_round(
        e: Env,
        data_id: BytesN<32>,
        answer_18d: I256,
        round_id: u64,
        timestamp: u64,
    ) {
        e.storage().persistent().set(
            &data_id,
            &ChainlinkRound {
                answer: answer_18d,
                round_id,
                timestamp,
            },
        );
    }

    pub fn clear_round(e: Env, data_id: BytesN<32>) {
        e.storage().persistent().remove(&data_id);
    }

    pub fn latest_round(
        e: Env,
        data_id: BytesN<32>,
        decimals: u32,
    ) -> Result<ChainlinkRound, TestChainlinkError> {
        if !(8..=18).contains(&decimals) {
            return Err(TestChainlinkError::InvalidDecimals);
        }
        let stored: ChainlinkRound = e
            .storage()
            .persistent()
            .get(&data_id)
            .ok_or(TestChainlinkError::NoDataPresent)?;
        let scaled = if decimals == 18 {
            stored.answer
        } else {
            let mut divisor: i128 = 1;
            for _ in 0..(18 - decimals) {
                divisor *= 10;
            }
            stored.answer.div(&I256::from_i128(&e, divisor))
        };
        Ok(ChainlinkRound {
            answer: scaled,
            round_id: stored.round_id,
            timestamp: stored.timestamp,
        })
    }
}

// ============================================================================
// TEST FIXTURE HELPERS
// ============================================================================

const NOW: u64 = 1_798_180_300;
const ONE_USD_14D: i128 = 100_000_000_000_000; // 1e14

struct Fixture<'a> {
    e: Env,
    admin: Address,
    guard: OracleGuardClient<'a>,
    reflector_cex: TestReflectorOracleClient<'a>,
    reflector_fx: TestReflectorOracleClient<'a>,
    redstone: TestRedStoneOracleClient<'a>,
    chainlink: TestChainlinkProxyClient<'a>,
    usdc: Address,
    eurc: Address,
    xlm: Address,
}

fn setup_fixture<'a>() -> Fixture<'a> {
    let e = Env::default();
    e.mock_all_auths();
    e.ledger().with_mut(|li| {
        li.timestamp = NOW;
        li.sequence_number = 100_000;
    });

    let admin = Address::generate(&e);
    let guard_id = e.register(OracleGuard, (&admin,));
    let guard = OracleGuardClient::new(&e, &guard_id);

    let ref_cex_id = e.register(TestReflectorOracle, ());
    let reflector_cex = TestReflectorOracleClient::new(&e, &ref_cex_id);
    reflector_cex.set_decimals(&14);

    let ref_fx_id = e.register(TestReflectorOracle, ());
    let reflector_fx = TestReflectorOracleClient::new(&e, &ref_fx_id);
    reflector_fx.set_decimals(&14);

    let rs_id = e.register(TestRedStoneOracle, ());
    let redstone = TestRedStoneOracleClient::new(&e, &rs_id);

    let cl_id = e.register(TestChainlinkProxy, ());
    let chainlink = TestChainlinkProxyClient::new(&e, &cl_id);

    let usdc = Address::generate(&e);
    let eurc = Address::generate(&e);
    let xlm = Address::generate(&e);

    Fixture {
        e,
        admin,
        guard,
        reflector_cex,
        reflector_fx,
        redstone,
        chainlink,
        usdc,
        eurc,
        xlm,
    }
}

fn data_id(e: &Env, seed: u8) -> BytesN<32> {
    let mut bytes = [0u8; 32];
    bytes[0] = 0x01;
    bytes[1] = seed;
    BytesN::from_array(e, &bytes)
}

fn configure_usdc_3_oracles(f: &Fixture, min_sources: u32, max_age_secs: u64, max_dev_bps: u32) {
    let cl_id = data_id(&f.e, 0xA8);
    // Realistic live Testnet prices observed during probing:
    // Reflector CEX: $0.99971945877457 (14 dec)
    // RedStone:      $0.99969972       (8 dec, ms timestamp)
    // Chainlink:     $0.99970000       (18 dec, s timestamp)
    f.reflector_cex.set_price(
        &ReflectorAsset::Other(Symbol::new(&f.e, "USDC")),
        &99_971_945_877_457,
        &(NOW - 100),
    );
    f.redstone.set_price(
        &String::from_str(&f.e, "USDC"),
        &U256::from_u128(&f.e, 99_969_972),
        &((NOW - 120) * 1_000),
        &((NOW - 111) * 1_000),
    );
    f.chainlink.set_round(
        &cl_id,
        &I256::from_i128(&f.e, 999_700_000_000_000_000),
        &100,
        &(NOW - 150),
    );

    let sources = vec![
        &f.e,
        OracleSource::Reflector(ReflectorSource {
            contract: f.reflector_cex.address.clone(),
            asset: ReflectorAsset::Other(Symbol::new(&f.e, "USDC")),
        }),
        OracleSource::RedStone(RedStoneSource {
            contract: f.redstone.address.clone(),
            feed_id: String::from_str(&f.e, "USDC"),
            decimals: 8,
        }),
        OracleSource::Chainlink(ChainlinkSource {
            contract: f.chainlink.address.clone(),
            data_id: cl_id,
            decimals: 18,
        }),
    ];

    f.guard.configure_asset(
        &f.usdc,
        &AssetGuardConfig {
            asset_decimals: 7,
            sources,
            min_sources,
            max_age_secs,
            max_deviation_bps: max_dev_bps,
            min_price: 90_000_000_000_000,  // $0.90
            max_price: 110_000_000_000_000, // $1.10
        },
    );
}

fn configure_eurc_3_oracles(f: &Fixture, min_sources: u32, max_age_secs: u64, max_dev_bps: u32) {
    let cl_id = data_id(&f.e, 0x96);
    // Realistic live Testnet EURC prices:
    // Reflector CEX EURC: $1.07004873962451
    // Reflector FX  EUR:  $1.06950041496616
    // Chainlink     EURC: $1.06817561386567 (requested directly at 14 decimals)
    f.reflector_cex.set_price(
        &ReflectorAsset::Other(Symbol::new(&f.e, "EURC")),
        &107_004_873_962_451,
        &(NOW - 100),
    );
    f.reflector_fx.set_price(
        &ReflectorAsset::Other(Symbol::new(&f.e, "EUR")),
        &106_950_041_496_616,
        &(NOW - 100),
    );
    f.chainlink.set_round(
        &cl_id,
        &I256::from_i128(&f.e, 1_068_175_613_865_671_400),
        &114,
        &(NOW - 200),
    );

    let sources = vec![
        &f.e,
        OracleSource::Reflector(ReflectorSource {
            contract: f.reflector_cex.address.clone(),
            asset: ReflectorAsset::Other(Symbol::new(&f.e, "EURC")),
        }),
        OracleSource::Reflector(ReflectorSource {
            contract: f.reflector_fx.address.clone(),
            asset: ReflectorAsset::Other(Symbol::new(&f.e, "EUR")),
        }),
        OracleSource::Chainlink(ChainlinkSource {
            contract: f.chainlink.address.clone(),
            data_id: cl_id,
            decimals: 14,
        }),
    ];

    f.guard.configure_asset(
        &f.eurc,
        &AssetGuardConfig {
            asset_decimals: 7,
            sources,
            min_sources,
            max_age_secs,
            max_deviation_bps: max_dev_bps,
            min_price: 80_000_000_000_000,  // $0.80
            max_price: 150_000_000_000_000, // $1.50
        },
    );
}

// ============================================================================
// CORE MEDIAN, CONSENSUS & ADAPTER TESTS
// ============================================================================

#[test]
fn test_3_of_3_median_reflector_redstone_chainlink() {
    let f = setup_fixture();
    configure_usdc_3_oracles(&f, 3, 3_600, 100);

    let guarded = f.guard.assert_price(&f.usdc);
    // Sorted: 99_969_972_000_000 (RS), 99_970_000_000_000 (CL), 99_971_945_877_457 (Ref)
    assert_eq!(guarded.price, 99_970_000_000_000);
    assert_eq!(guarded.decimals, NORMALIZED_DECIMALS);
    assert_eq!(guarded.valid_sources, 3);
    assert_eq!(guarded.total_sources, 3);
    assert_eq!(guarded.spread_bps, 0); // 0.197 bps floors to 0
    assert_eq!(guarded.oldest_timestamp, NOW - 150);
    assert_eq!(guarded.newest_timestamp, NOW - 100);

    let inspection = f.guard.inspect_asset(&f.usdc);
    assert!(inspection.configured);
    assert!(inspection.healthy);
    assert_eq!(inspection.failure_reason, FailureReason::None);
    assert_eq!(inspection.median_price, 99_970_000_000_000);
    assert_eq!(inspection.readings.len(), 3);
    assert_eq!(inspection.readings.get_unchecked(0).source_kind, SourceKind::Reflector);
    assert_eq!(inspection.readings.get_unchecked(1).source_kind, SourceKind::RedStone);
    assert_eq!(inspection.readings.get_unchecked(1).source_decimals, 8);
    assert_eq!(inspection.readings.get_unchecked(1).normalized_price, 99_969_972_000_000);
    assert_eq!(inspection.readings.get_unchecked(1).age_secs, 120);
    assert_eq!(inspection.readings.get_unchecked(2).source_kind, SourceKind::Chainlink);
    assert_eq!(inspection.readings.get_unchecked(2).source_decimals, 18);
    assert_eq!(inspection.readings.get_unchecked(2).normalized_price, 99_970_000_000_000);
}

#[test]
fn test_eurc_reflector_cex_fx_and_chainlink_14d() {
    let f = setup_fixture();
    configure_eurc_3_oracles(&f, 3, 3_600, 100);

    let guarded = f.guard.assert_price(&f.eurc);
    // Sorted: 106_817_561_386_567 (CL), 106_950_041_496_616 (FX), 107_004_873_962_451 (CEX)
    assert_eq!(guarded.price, 106_950_041_496_616);
    assert_eq!(guarded.valid_sources, 3);
    // (107_004_873_962_451 - 106_817_561_386_567) * 10_000 / 106_950_041_496_616 = 17 bps
    assert_eq!(guarded.spread_bps, 17);
}

#[test]
fn test_2_of_2_even_median_consensus() {
    let f = setup_fixture();
    let cl_id = data_id(&f.e, 0x7B);

    // Reflector = $0.1200, Chainlink = $0.1206 -> midpoint = $0.1203
    f.reflector_cex.set_price(
        &ReflectorAsset::Other(Symbol::new(&f.e, "XLM")),
        &12_000_000_000_000,
        &(NOW - 30),
    );
    f.chainlink.set_round(
        &cl_id,
        &I256::from_i128(&f.e, 120_600_000_000_000_000),
        &1,
        &(NOW - 60),
    );

    f.guard.configure_asset(
        &f.xlm,
        &AssetGuardConfig {
            asset_decimals: 7,
            sources: vec![
                &f.e,
                OracleSource::Reflector(ReflectorSource {
                    contract: f.reflector_cex.address.clone(),
                    asset: ReflectorAsset::Other(Symbol::new(&f.e, "XLM")),
                }),
                OracleSource::Chainlink(ChainlinkSource {
                    contract: f.chainlink.address.clone(),
                    data_id: cl_id,
                    decimals: 18,
                }),
            ],
            min_sources: 2,
            max_age_secs: 300,
            max_deviation_bps: 100,
            min_price: 1_000_000_000_000,   // $0.01
            max_price: 500_000_000_000_000, // $5.00
        },
    );

    let guarded = f.guard.assert_price(&f.xlm);
    assert_eq!(guarded.price, 12_030_000_000_000);
    assert_eq!(guarded.valid_sources, 2);
    // (12_06 - 12_00) * 10_000 / 12_03 = 49 bps
    assert_eq!(guarded.spread_bps, 49);
}

// ============================================================================
// STALENESS, QUORUM, REVERTING ORACLE & FUTURE SKEW TESTS
// ============================================================================

#[test]
fn test_1_stale_2_fresh_passes_when_min_2_fails_when_min_3() {
    let f = setup_fixture();
    configure_usdc_3_oracles(&f, 2, 600, 100);

    // Make Chainlink stale (700s old > 600s max_age_secs)
    f.chainlink.set_round(
        &data_id(&f.e, 0xA8),
        &I256::from_i128(&f.e, 999_700_000_000_000_000),
        &100,
        &(NOW - 700),
    );

    // min_sources = 2 -> PASSES using Reflector + RedStone!
    let guarded = f.guard.assert_price(&f.usdc);
    assert_eq!(guarded.valid_sources, 2);
    assert_eq!(guarded.total_sources, 3);
    // Midpoint of 99_969_972_000_000 and 99_971_945_877_457
    assert_eq!(
        guarded.price,
        99_969_972_000_000 + (99_971_945_877_457 - 99_969_972_000_000) / 2
    );

    // Inspect still reports Chainlink as Stale while overall is healthy
    let insp = f.guard.inspect_asset(&f.usdc);
    assert!(insp.healthy);
    assert_eq!(insp.readings.get_unchecked(0).status, SourceStatus::Ok);
    assert_eq!(insp.readings.get_unchecked(1).status, SourceStatus::Ok);
    assert_eq!(insp.readings.get_unchecked(2).status, SourceStatus::Stale);
    assert_eq!(insp.readings.get_unchecked(2).age_secs, 700);

    // Now tighten min_sources = 3 -> MUST FAIL CLOSED with InsufficientFreshSources!
    let mut cfg = f.guard.get_config(&f.usdc);
    cfg.min_sources = 3;
    f.guard.configure_asset(&f.usdc, &cfg);

    let err = f.guard.try_assert_price(&f.usdc).unwrap_err().unwrap();
    assert_eq!(err, OracleGuardError::InsufficientFreshSources.into());

    let insp_fail = f.guard.inspect_asset(&f.usdc);
    assert!(!insp_fail.healthy);
    assert_eq!(insp_fail.failure_reason, FailureReason::InsufficientFreshSources);
    assert_eq!(insp_fail.valid_sources, 2);
}

#[test]
fn test_reverting_and_none_oracle_handled_without_crashing_remaining_sources() {
    let f = setup_fixture();
    configure_usdc_3_oracles(&f, 2, 3_600, 100);

    // RedStone feed missing -> reverts on-chain (Error 404)
    f.redstone.remove_feed(&String::from_str(&f.e, "USDC"));

    // Still passes with min_sources = 2 via Reflector + Chainlink
    let guarded = f.guard.assert_price(&f.usdc);
    assert_eq!(guarded.valid_sources, 2);

    let insp = f.guard.inspect_asset(&f.usdc);
    assert!(insp.healthy);
    assert_eq!(insp.readings.get_unchecked(1).status, SourceStatus::CallFailed);

    // Now also clear Reflector price -> returns None -> only 1 valid source -> fails closed!
    f.reflector_cex
        .clear_price(&ReflectorAsset::Other(Symbol::new(&f.e, "USDC")));

    let err = f.guard.try_assert_price(&f.usdc).unwrap_err().unwrap();
    assert_eq!(err, OracleGuardError::InsufficientFreshSources.into());

    let insp2 = f.guard.inspect_asset(&f.usdc);
    assert!(!insp2.healthy);
    assert_eq!(insp2.readings.get_unchecked(0).status, SourceStatus::NoPrice);
    assert_eq!(insp2.readings.get_unchecked(1).status, SourceStatus::CallFailed);
    assert_eq!(insp2.readings.get_unchecked(2).status, SourceStatus::Ok);

    // Also verify Reflector hard panic is caught by try_invoke_contract
    f.reflector_cex.set_should_panic(&true);
    let insp3 = f.guard.inspect_asset(&f.usdc);
    assert_eq!(insp3.readings.get_unchecked(0).status, SourceStatus::CallFailed);
}

#[test]
fn test_all_sources_stale_and_zero_timestamp() {
    let f = setup_fixture();
    configure_usdc_3_oracles(&f, 2, 600, 100);

    // Advance ledger time past all 3 timestamps
    f.e.ledger().with_mut(|li| li.timestamp = NOW + 5_000);

    let err = f.guard.try_assert_price(&f.usdc).unwrap_err().unwrap();
    assert_eq!(err, OracleGuardError::AllSourcesStale.into());

    let insp = f.guard.inspect_asset(&f.usdc);
    assert!(!insp.healthy);
    assert_eq!(insp.failure_reason, FailureReason::AllSourcesStale);
    for i in 0..3 {
        assert_eq!(insp.readings.get_unchecked(i).status, SourceStatus::Stale);
    }

    // Also test timestamp == 0 specifically
    f.e.ledger().with_mut(|li| li.timestamp = NOW);
    f.reflector_cex.set_price(
        &ReflectorAsset::Other(Symbol::new(&f.e, "USDC")),
        &ONE_USD_14D,
        &0,
    );
    f.redstone.set_price(
        &String::from_str(&f.e, "USDC"),
        &U256::from_u128(&f.e, 100_000_000),
        &0,
        &0,
    );
    f.chainlink.set_round(
        &data_id(&f.e, 0xA8),
        &I256::from_i128(&f.e, 1_000_000_000_000_000_000),
        &1,
        &0,
    );

    let err_zero = f.guard.try_assert_price(&f.usdc).unwrap_err().unwrap();
    assert_eq!(err_zero, OracleGuardError::AllSourcesStale.into());
    let insp_zero = f.guard.inspect_asset(&f.usdc);
    for i in 0..3 {
        assert_eq!(
            insp_zero.readings.get_unchecked(i).status,
            SourceStatus::InvalidTimestamp
        );
    }
}

#[test]
fn test_future_timestamp_skew_exact_300s_passes_301s_fails() {
    let f = setup_fixture();
    configure_usdc_3_oracles(&f, 3, 600, 100);

    // Exact +300s future skew is allowed (age_secs == 0, no underflow)
    f.reflector_cex.set_price(
        &ReflectorAsset::Other(Symbol::new(&f.e, "USDC")),
        &99_970_000_000_000,
        &(NOW + 300),
    );
    let ok = f.guard.assert_price(&f.usdc);
    assert_eq!(ok.valid_sources, 3);
    assert_eq!(ok.newest_timestamp, NOW + 300);

    // +301s future skew MUST BE REJECTED
    f.reflector_cex.set_price(
        &ReflectorAsset::Other(Symbol::new(&f.e, "USDC")),
        &99_970_000_000_000,
        &(NOW + 301),
    );
    let err = f.guard.try_assert_price(&f.usdc).unwrap_err().unwrap();
    assert_eq!(err, OracleGuardError::FutureTimestampSkew.into());

    let insp = f.guard.inspect_asset(&f.usdc);
    assert!(!insp.healthy);
    assert_eq!(insp.failure_reason, FailureReason::FutureTimestampSkew);
    assert_eq!(
        insp.readings.get_unchecked(0).status,
        SourceStatus::FutureTimestamp
    );
}

// ============================================================================
// ZERO/NEGATIVE PRICE, SANITY BOUNDS & EXACT SPREAD BOUNDARY TESTS
// ============================================================================

#[test]
fn test_zero_and_negative_prices_rejected() {
    let f = setup_fixture();
    configure_usdc_3_oracles(&f, 3, 3_600, 100);

    // Negative price on Reflector
    f.reflector_cex.set_price(
        &ReflectorAsset::Other(Symbol::new(&f.e, "USDC")),
        &-100,
        &(NOW - 10),
    );
    let err1 = f.guard.try_assert_price(&f.usdc).unwrap_err().unwrap();
    assert_eq!(err1, OracleGuardError::ZeroOrNegativePrice.into());
    assert_eq!(
        f.guard.inspect_asset(&f.usdc).readings.get_unchecked(0).status,
        SourceStatus::NonPositivePrice
    );

    // Restore Reflector, set zero on RedStone
    f.reflector_cex.set_price(
        &ReflectorAsset::Other(Symbol::new(&f.e, "USDC")),
        &99_970_000_000_000,
        &(NOW - 10),
    );
    f.redstone.set_price(
        &String::from_str(&f.e, "USDC"),
        &U256::from_u32(&f.e, 0),
        &((NOW - 10) * 1_000),
        &((NOW - 10) * 1_000),
    );
    let err2 = f.guard.try_assert_price(&f.usdc).unwrap_err().unwrap();
    assert_eq!(err2, OracleGuardError::ZeroOrNegativePrice.into());
    assert_eq!(
        f.guard.inspect_asset(&f.usdc).readings.get_unchecked(1).status,
        SourceStatus::NonPositivePrice
    );

    // Restore RedStone, set negative I256 on Chainlink
    f.redstone.set_price(
        &String::from_str(&f.e, "USDC"),
        &U256::from_u128(&f.e, 99_970_000),
        &((NOW - 10) * 1_000),
        &((NOW - 10) * 1_000),
    );
    f.chainlink.set_round(
        &data_id(&f.e, 0xA8),
        &I256::from_i128(&f.e, -1_000_000_000_000_000_000),
        &101,
        &(NOW - 10),
    );
    let err3 = f.guard.try_assert_price(&f.usdc).unwrap_err().unwrap();
    assert_eq!(err3, OracleGuardError::ZeroOrNegativePrice.into());
    assert_eq!(
        f.guard.inspect_asset(&f.usdc).readings.get_unchecked(2).status,
        SourceStatus::NonPositivePrice
    );

    // Tiny positive 18-dec answer that downscales to 0 at 14 dec -> also NonPositivePrice!
    f.chainlink.set_round(
        &data_id(&f.e, 0xA8),
        &I256::from_i128(&f.e, 9_999), // / 10_000 == 0
        &102,
        &(NOW - 10),
    );
    let err4 = f.guard.try_assert_price(&f.usdc).unwrap_err().unwrap();
    assert_eq!(err4, OracleGuardError::ZeroOrNegativePrice.into());
}

#[test]
fn test_hard_sanity_bounds_below_min_and_above_max() {
    let f = setup_fixture();
    configure_usdc_3_oracles(&f, 3, 3_600, 100);
    // USDC bounds: [$0.90, $1.10]

    // Set all 3 to $0.89 -> below min_price
    f.reflector_cex.set_price(
        &ReflectorAsset::Other(Symbol::new(&f.e, "USDC")),
        &89_000_000_000_000,
        &(NOW - 10),
    );
    f.redstone.set_price(
        &String::from_str(&f.e, "USDC"),
        &U256::from_u128(&f.e, 89_000_000),
        &((NOW - 10) * 1_000),
        &((NOW - 10) * 1_000),
    );
    f.chainlink.set_round(
        &data_id(&f.e, 0xA8),
        &I256::from_i128(&f.e, 890_000_000_000_000_000),
        &101,
        &(NOW - 10),
    );
    let err_low = f.guard.try_assert_price(&f.usdc).unwrap_err().unwrap();
    assert_eq!(err_low, OracleGuardError::PriceOutOfBounds.into());
    assert_eq!(
        f.guard.inspect_asset(&f.usdc).failure_reason,
        FailureReason::PriceOutOfBounds
    );

    // Set all 3 to $1.11 -> above max_price
    f.reflector_cex.set_price(
        &ReflectorAsset::Other(Symbol::new(&f.e, "USDC")),
        &111_000_000_000_000,
        &(NOW - 10),
    );
    f.redstone.set_price(
        &String::from_str(&f.e, "USDC"),
        &U256::from_u128(&f.e, 111_000_000),
        &((NOW - 10) * 1_000),
        &((NOW - 10) * 1_000),
    );
    f.chainlink.set_round(
        &data_id(&f.e, 0xA8),
        &I256::from_i128(&f.e, 1_110_000_000_000_000_000),
        &102,
        &(NOW - 10),
    );
    let err_high = f.guard.try_assert_price(&f.usdc).unwrap_err().unwrap();
    assert_eq!(err_high, OracleGuardError::PriceOutOfBounds.into());

    // Exact boundary $0.90 PASSES
    f.reflector_cex.set_price(
        &ReflectorAsset::Other(Symbol::new(&f.e, "USDC")),
        &90_000_000_000_000,
        &(NOW - 10),
    );
    f.redstone.set_price(
        &String::from_str(&f.e, "USDC"),
        &U256::from_u128(&f.e, 90_000_000),
        &((NOW - 10) * 1_000),
        &((NOW - 10) * 1_000),
    );
    f.chainlink.set_round(
        &data_id(&f.e, 0xA8),
        &I256::from_i128(&f.e, 900_000_000_000_000_000),
        &103,
        &(NOW - 10),
    );
    assert_eq!(f.guard.assert_price(&f.usdc).price, 90_000_000_000_000);
}

#[test]
fn test_max_deviation_bps_exact_boundary_passes_plus_1_bps_fails() {
    let f = setup_fixture();
    configure_usdc_3_oracles(&f, 3, 3_600, 100); // max_deviation_bps = 100 (1.00%)

    // Median = $1.0000, min = $0.9950, max = $1.0050 -> spread = (0.0100 / 1.0000) * 10_000 = EXACTLY 100 bps!
    f.reflector_cex.set_price(
        &ReflectorAsset::Other(Symbol::new(&f.e, "USDC")),
        &100_000_000_000_000, // $1.0000 (median)
        &(NOW - 10),
    );
    f.redstone.set_price(
        &String::from_str(&f.e, "USDC"),
        &U256::from_u128(&f.e, 99_500_000), // $0.9950 (min)
        &((NOW - 10) * 1_000),
        &((NOW - 10) * 1_000),
    );
    f.chainlink.set_round(
        &data_id(&f.e, 0xA8),
        &I256::from_i128(&f.e, 1_005_000_000_000_000_000), // $1.0050 (max)
        &101,
        &(NOW - 10),
    );

    let pass = f.guard.assert_price(&f.usdc);
    assert_eq!(pass.price, ONE_USD_14D);
    assert_eq!(pass.spread_bps, 100);

    // Bump max by +1 bp ($1.0051) -> spread = 101 bps > 100 -> FAILS CLOSED!
    f.chainlink.set_round(
        &data_id(&f.e, 0xA8),
        &I256::from_i128(&f.e, 1_005_100_000_000_000_000), // $1.0051
        &102,
        &(NOW - 10),
    );

    let err = f.guard.try_assert_price(&f.usdc).unwrap_err().unwrap();
    assert_eq!(err, OracleGuardError::OracleDivergenceExceeded.into());

    let insp = f.guard.inspect_asset(&f.usdc);
    assert!(!insp.healthy);
    assert_eq!(insp.spread_bps, 101);
    assert_eq!(insp.failure_reason, FailureReason::OracleDivergenceExceeded);
}

// ============================================================================
// SWAP QUOTE & ASSERT_SWAP_RATE (PASS, FAIL-CLOSED, DECIMALS, OVERFLOW)
// ============================================================================

#[test]
fn test_quote_min_out_and_assert_swap_rate_usdc_to_eurc() {
    let f = setup_fixture();
    configure_usdc_3_oracles(&f, 3, 3_600, 100);
    configure_eurc_3_oracles(&f, 3, 3_600, 100);

    // 100 USDC (7 decimals = 1_000_000_000 stroops), max slippage = 100 bps (1%)
    let amount_in: i128 = 1_000_000_000;
    let quote = f.guard.quote_min_out(&f.usdc, &f.eurc, &amount_in, &100);

    // price_in = 99_970_000_000_000, price_out = 106_950_041_496_616
    // fair_out = floor(1_000_000_000 * 99_970_000_000_000 / 106_950_041_496_616) = 934_735_495 (93.4735495 EURC)
    let expected_fair: i128 = 934_735_495;
    let expected_min: i128 = expected_fair * 9_900 / 10_000; // 925_388_140
    assert_eq!(quote.price_in, 99_970_000_000_000);
    assert_eq!(quote.price_out, 106_950_041_496_616);
    assert_eq!(quote.fair_out, expected_fair);
    assert_eq!(quote.min_acceptable_out, expected_min);

    // Exact boundary passes
    let ok = f
        .guard
        .assert_swap_rate(&f.usdc, &f.eurc, &amount_in, &expected_min, &100);
    assert_eq!(ok, quote);

    // Above boundary passes
    let ok_above = f
        .guard
        .assert_swap_rate(&f.usdc, &f.eurc, &amount_in, &(expected_fair + 500), &100);
    assert_eq!(ok_above, quote);

    // 1 stroop below min_acceptable_out FAILS CLOSED!
    let err_1 = f
        .guard
        .try_assert_swap_rate(&f.usdc, &f.eurc, &amount_in, &(expected_min - 1), &100)
        .unwrap_err()
        .unwrap();
    assert_eq!(err_1, OracleGuardError::SwapRateDeviationExceeded.into());

    // Skewed testnet pool simulation (10 USDC -> 0.11 EURC) FAILS CLOSED!
    let skewed_err = f
        .guard
        .try_assert_swap_rate(&f.usdc, &f.eurc, &100_000_000, &1_100_000, &200)
        .unwrap_err()
        .unwrap();
    assert_eq!(skewed_err, OracleGuardError::SwapRateDeviationExceeded.into());
}

#[test]
fn test_cross_decimal_swap_and_large_amount_overflow_safety() {
    let f = setup_fixture();

    let token_6d = Address::generate(&f.e);
    let token_18d = Address::generate(&f.e);

    // Token A (6 decimals) = $2.00; Token B (18 decimals) = $0.50
    f.reflector_cex.set_price(
        &ReflectorAsset::Other(Symbol::new(&f.e, "TOKA")),
        &200_000_000_000_000,
        &(NOW - 10),
    );
    f.reflector_cex.set_price(
        &ReflectorAsset::Other(Symbol::new(&f.e, "TOKB")),
        &50_000_000_000_000,
        &(NOW - 10),
    );

    f.guard.configure_asset(
        &token_6d,
        &AssetGuardConfig {
            asset_decimals: 6,
            sources: vec![
                &f.e,
                OracleSource::Reflector(ReflectorSource {
                    contract: f.reflector_cex.address.clone(),
                    asset: ReflectorAsset::Other(Symbol::new(&f.e, "TOKA")),
                }),
            ],
            min_sources: 1,
            max_age_secs: 600,
            max_deviation_bps: 100,
            min_price: 10_000_000_000_000,
            max_price: 1_000_000_000_000_000,
        },
    );
    f.guard.configure_asset(
        &token_18d,
        &AssetGuardConfig {
            asset_decimals: 18,
            sources: vec![
                &f.e,
                OracleSource::Reflector(ReflectorSource {
                    contract: f.reflector_cex.address.clone(),
                    asset: ReflectorAsset::Other(Symbol::new(&f.e, "TOKB")),
                }),
            ],
            min_sources: 1,
            max_age_secs: 600,
            max_deviation_bps: 100,
            min_price: 10_000_000_000_000,
            max_price: 1_000_000_000_000_000,
        },
    );

    // 10_000_000 (10 Token A @ $2 = $20) -> 40 Token B (40 * 10^18)
    let q_up = f
        .guard
        .quote_min_out(&token_6d, &token_18d, &10_000_000, &50);
    assert_eq!(q_up.fair_out, 40_000_000_000_000_000_000);
    assert_eq!(q_up.min_acceptable_out, 39_800_000_000_000_000_000);

    // Reverse direction: 40_000_000_000_000_000_000 (40 Token B @ $0.50 = $20) -> 10 Token A (10_000_000)
    let q_down = f.guard.quote_min_out(
        &token_18d,
        &token_6d,
        &40_000_000_000_000_000_000,
        &50,
    );
    assert_eq!(q_down.fair_out, 10_000_000);
    assert_eq!(q_down.min_acceptable_out, 9_950_000);

    // Huge amount that would overflow naive `amount_in * price_in` in i128:
    // 10^25 * 2e14 = 2e39 > i128::MAX (~1.7e38)! Our 256-bit math handles it cleanly!
    let huge_in: i128 = 10_000_000_000_000_000_000_000_000; // 1e25 (10M Token B at 18 dec)
    let q_huge = f.guard.quote_min_out(&token_18d, &token_6d, &huge_in, &100);
    // 10M Token B ($5M) -> 2.5M Token A (6 dec = 2_500_000_000_000)
    assert_eq!(q_huge.fair_out, 2_500_000_000_000);
    assert_eq!(q_huge.min_acceptable_out, 2_475_000_000_000);
}

#[test]
fn test_swap_rejects_unhealthy_oracle_and_invalid_inputs() {
    let f = setup_fixture();
    configure_usdc_3_oracles(&f, 3, 600, 100);
    configure_eurc_3_oracles(&f, 3, 600, 100);

    // Invalid amount <= 0
    assert_eq!(
        f.guard
            .try_quote_min_out(&f.usdc, &f.eurc, &0, &100)
            .unwrap_err()
            .unwrap(),
        OracleGuardError::InvalidAmount.into()
    );
    assert_eq!(
        f.guard
            .try_quote_min_out(&f.usdc, &f.eurc, &-50, &100)
            .unwrap_err()
            .unwrap(),
        OracleGuardError::InvalidAmount.into()
    );

    // Slippage > 5000 bps rejected
    assert_eq!(
        f.guard
            .try_quote_min_out(&f.usdc, &f.eurc, &1_000_000, &5_001)
            .unwrap_err()
            .unwrap(),
        OracleGuardError::InvalidSlippageBps.into()
    );

    // Dust amount whose min_acceptable_out rounds to 0 rejected
    assert_eq!(
        f.guard
            .try_quote_min_out(&f.usdc, &f.eurc, &1, &100)
            .unwrap_err()
            .unwrap(),
        OracleGuardError::InvalidAmount.into()
    );

    // Make EURC stale -> quote_min_out MUST fail closed!
    f.reflector_fx.set_price(
        &ReflectorAsset::Other(Symbol::new(&f.e, "EUR")),
        &106_950_041_496_616,
        &(NOW - 10_000),
    );
    assert_eq!(
        f.guard
            .try_quote_min_out(&f.usdc, &f.eurc, &1_000_000_000, &100)
            .unwrap_err()
            .unwrap(),
        OracleGuardError::InsufficientFreshSources.into()
    );
}

// ============================================================================
// UNCONFIGURED ASSET, ADMIN AUTH & CONFIG VALIDATION TESTS
// ============================================================================

#[test]
fn test_inspect_unconfigured_asset_never_panics() {
    let f = setup_fixture();
    let unknown = Address::generate(&f.e);

    assert!(!f.guard.has_config(&unknown));
    assert_eq!(
        f.guard.try_get_config(&unknown).unwrap_err().unwrap(),
        OracleGuardError::AssetNotConfigured.into()
    );
    assert_eq!(
        f.guard.try_assert_price(&unknown).unwrap_err().unwrap(),
        OracleGuardError::AssetNotConfigured.into()
    );

    let insp = f.guard.inspect_asset(&unknown);
    assert_eq!(insp.asset, unknown);
    assert!(!insp.configured);
    assert!(!insp.healthy);
    assert_eq!(insp.failure_reason, FailureReason::AssetNotConfigured);
    assert_eq!(insp.readings.len(), 0);
}

#[test]
fn test_config_validation_duplicates_and_admin_lifecycle() {
    let f = setup_fixture();
    assert_eq!(f.guard.admin(), f.admin);

    let ref_src = OracleSource::Reflector(ReflectorSource {
        contract: f.reflector_cex.address.clone(),
        asset: ReflectorAsset::Other(Symbol::new(&f.e, "USDC")),
    });

    // Duplicate source rejected
    let dup_cfg = AssetGuardConfig {
        asset_decimals: 7,
        sources: vec![&f.e, ref_src.clone(), ref_src.clone()],
        min_sources: 2,
        max_age_secs: 600,
        max_deviation_bps: 100,
        min_price: 90_000_000_000_000,
        max_price: 110_000_000_000_000,
    };
    assert_eq!(
        f.guard
            .try_configure_asset(&f.usdc, &dup_cfg)
            .unwrap_err()
            .unwrap(),
        OracleGuardError::DuplicateSource.into()
    );

    // Empty sources rejected
    let empty_cfg = AssetGuardConfig {
        asset_decimals: 7,
        sources: vec![&f.e],
        min_sources: 1,
        max_age_secs: 600,
        max_deviation_bps: 100,
        min_price: 90_000_000_000_000,
        max_price: 110_000_000_000_000,
    };
    assert_eq!(
        f.guard
            .try_configure_asset(&f.usdc, &empty_cfg)
            .unwrap_err()
            .unwrap(),
        OracleGuardError::InvalidConfig.into()
    );

    // min_sources > sources.len() rejected
    let bad_min = AssetGuardConfig {
        asset_decimals: 7,
        sources: vec![&f.e, ref_src.clone()],
        min_sources: 2,
        max_age_secs: 600,
        max_deviation_bps: 100,
        min_price: 90_000_000_000_000,
        max_price: 110_000_000_000_000,
    };
    assert_eq!(
        f.guard
            .try_configure_asset(&f.usdc, &bad_min)
            .unwrap_err()
            .unwrap(),
        OracleGuardError::InvalidConfig.into()
    );

    // min_price > max_price rejected
    let bad_bounds = AssetGuardConfig {
        asset_decimals: 7,
        sources: vec![&f.e, ref_src.clone()],
        min_sources: 1,
        max_age_secs: 600,
        max_deviation_bps: 100,
        min_price: 120_000_000_000_000,
        max_price: 110_000_000_000_000,
    };
    assert_eq!(
        f.guard
            .try_configure_asset(&f.usdc, &bad_bounds)
            .unwrap_err()
            .unwrap(),
        OracleGuardError::InvalidConfig.into()
    );

    // Empty RedStone feed_id rejected
    let bad_rs = AssetGuardConfig {
        asset_decimals: 7,
        sources: vec![
            &f.e,
            OracleSource::RedStone(RedStoneSource {
                contract: f.redstone.address.clone(),
                feed_id: String::from_str(&f.e, ""),
                decimals: 8,
            }),
        ],
        min_sources: 1,
        max_age_secs: 600,
        max_deviation_bps: 100,
        min_price: 90_000_000_000_000,
        max_price: 110_000_000_000_000,
    };
    assert_eq!(
        f.guard
            .try_configure_asset(&f.usdc, &bad_rs)
            .unwrap_err()
            .unwrap(),
        OracleGuardError::InvalidConfig.into()
    );

    // Valid configure -> extend_ttl -> remove -> transfer_admin
    configure_usdc_3_oracles(&f, 3, 3_600, 100);
    assert!(f.guard.has_config(&f.usdc));
    f.guard.extend_ttl(&f.usdc);
    f.guard.remove_asset(&f.usdc);
    assert!(!f.guard.has_config(&f.usdc));

    let new_admin = Address::generate(&f.e);
    f.guard.transfer_admin(&new_admin);
    assert_eq!(f.guard.admin(), new_admin);
}

#[test]
#[should_panic]
fn test_configure_asset_rejects_unauthorized_caller() {
    let e = Env::default();
    // Do NOT call mock_all_auths() — missing admin signature must fail!
    let admin = Address::generate(&e);
    let guard_id = e.register(OracleGuard, (&admin,));
    let guard = OracleGuardClient::new(&e, &guard_id);
    let ref_id = e.register(TestReflectorOracle, ());
    let asset = Address::generate(&e);

    guard.configure_asset(
        &asset,
        &AssetGuardConfig {
            asset_decimals: 7,
            sources: vec![
                &e,
                OracleSource::Reflector(ReflectorSource {
                    contract: ref_id,
                    asset: ReflectorAsset::Other(Symbol::new(&e, "USDC")),
                }),
            ],
            min_sources: 1,
            max_age_secs: 600,
            max_deviation_bps: 100,
            min_price: 90_000_000_000_000,
            max_price: 110_000_000_000_000,
        },
    );
}

// ============================================================================
// PURE 256-BIT MATH PROPERTY & BOUNDARY TESTS
// ============================================================================

#[test]
fn test_math_256bit_mul_div_properties() {
    // Exact identity: (u128::MAX * 1000) / 1000 == u128::MAX
    assert_eq!(mul_div_rem_u128(u128::MAX, 1_000, 1_000), Some((u128::MAX, 0)));

    // Overflow past u128::MAX returns None cleanly
    assert_eq!(mul_div_u128(u128::MAX, 2, 1), None);

    // Division by zero returns None cleanly
    assert_eq!(mul_div_u128(100, 200, 0), None);

    // High-bit stress: (2^120 * 2^120) / 2^125 == 2^115
    let a: u128 = 1u128 << 120;
    let b: u128 = 1u128 << 120;
    let d: u128 = 1u128 << 125;
    assert_eq!(mul_div_rem_u128(a, b, d), Some((1u128 << 115, 0)));

    // Non-zero remainder check
    let (q, rem) = mul_div_rem_u128((1u128 << 100) + 7, (1u128 << 50) + 3, 1u128 << 50).unwrap();
    // (2^100 + 7)*(2^50 + 3) = 2^150 + 3*2^100 + 7*2^50 + 21
    // divided by 2^50 => q = 2^100 + 3*2^50 + 7, rem = 21
    assert_eq!(q, (1u128 << 100) + 3 * (1u128 << 50) + 7);
    assert_eq!(rem, 21);

    // Spread bps exact checks
    assert_eq!(compute_spread_bps(100, 101, 100), Some(100));
    assert_eq!(compute_spread_bps(100, 100, 100), Some(0));
    assert_eq!(compute_spread_bps(101, 100, 100), None);

    // Slippage checks — including i128::MAX where naive `fair_out * 9_900` overflows u128!
    assert_eq!(apply_slippage_bps(10_000, 100), Some(9_900));
    let max_u128 = i128::MAX as u128;
    let expected_max_slipped = ((max_u128 / 10_000) * 9_900 + ((max_u128 % 10_000) * 9_900) / 10_000) as i128;
    assert_eq!(apply_slippage_bps(i128::MAX, 100), Some(expected_max_slipped));

    // Cross-decimal fair out exactness
    assert_eq!(
        compute_fair_out(1_000_000, 100_000_000_000_000, 100_000_000_000_000, 6, 18),
        Some(1_000_000_000_000_000_000)
    );
    assert_eq!(
        compute_fair_out(1_000_000_000_000_000_000, 100_000_000_000_000, 100_000_000_000_000, 18, 6),
        Some(1_000_000)
    );
}
