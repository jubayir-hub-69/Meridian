//! Overflow-safe 256-bit unsigned arithmetic and decimal scaling for `OracleGuard`.
//!
//! All helpers are `#![no_std]`, zero-allocation, and return `Option` rather than panicking.

use crate::types::{BPS_DENOMINATOR, MAX_SOURCES};

/// Returns `10^exp` as `u128` for `exp <= 38`.
pub fn pow10_u128(exp: u32) -> Option<u128> {
    if exp > 38 {
        return None;
    }
    let mut acc: u128 = 1;
    let mut i = 0;
    while i < exp {
        acc = acc.checked_mul(10)?;
        i += 1;
    }
    Some(acc)
}

/// Exact 128x128 -> 256-bit unsigned multiplication returning `(high, low)`.
#[inline]
pub fn mul_u128_wide(a: u128, b: u128) -> (u128, u128) {
    let a_lo = (a as u64) as u128;
    let a_hi = a >> 64;
    let b_lo = (b as u64) as u128;
    let b_hi = b >> 64;

    let p0 = a_lo * b_lo;
    let p1 = a_lo * b_hi;
    let p2 = a_hi * b_lo;
    let p3 = a_hi * b_hi;

    let mid = (p0 >> 64) + ((p1 as u64) as u128) + ((p2 as u64) as u128);
    let lo = (p0 & (u64::MAX as u128)) | (mid << 64);
    let hi = p3 + (p1 >> 64) + (p2 >> 64) + (mid >> 64);
    (hi, lo)
}

/// Exact 256-bit `(a * b) / denom` returning `(quotient, remainder)`.
///
/// Returns `None` if `denom == 0` or the quotient does not fit in `u128`.
pub fn mul_div_rem_u128(a: u128, b: u128, denom: u128) -> Option<(u128, u128)> {
    if denom == 0 {
        return None;
    }
    let (hi, lo) = mul_u128_wide(a, b);
    if hi >= denom {
        return None;
    }
    if hi == 0 {
        return Some((lo / denom, lo % denom));
    }

    let mut rem = hi;
    let mut q = lo;
    let mut i = 0;
    while i < 128 {
        let top_bit = rem >> 127;
        rem = (rem << 1) | (q >> 127);
        q <<= 1;
        if top_bit != 0 || rem >= denom {
            rem = rem.wrapping_sub(denom);
            q |= 1;
        }
        i += 1;
    }
    Some((q, rem))
}

/// Exact floor `(a * b) / denom` returning `Option<u128>`.
#[inline]
pub fn mul_div_u128(a: u128, b: u128, denom: u128) -> Option<u128> {
    mul_div_rem_u128(a, b, denom).map(|(q, _)| q)
}

/// Computes `floor(amount_in * price_in * 10^decimals_out / (price_out * 10^decimals_in))`
/// with full 256-bit intermediate precision and zero intermediate truncation.
pub fn compute_fair_out(
    amount_in: i128,
    price_in: i128,
    price_out: i128,
    decimals_in: u32,
    decimals_out: u32,
) -> Option<i128> {
    if amount_in <= 0 || price_in <= 0 || price_out <= 0 {
        return None;
    }
    let amt = amount_in as u128;
    let p_in = price_in as u128;
    let p_out = price_out as u128;

    let result_u128 = if decimals_out == decimals_in {
        mul_div_u128(amt, p_in, p_out)?
    } else if decimals_out > decimals_in {
        let scale = pow10_u128(decimals_out - decimals_in)?;
        if let Some(scaled_amt) = amt.checked_mul(scale) {
            mul_div_u128(scaled_amt, p_in, p_out)?
        } else if let Some(scaled_price) = p_in.checked_mul(scale) {
            mul_div_u128(amt, scaled_price, p_out)?
        } else {
            // Exact identity: floor((amt * p_in * scale) / p_out)
            //   = q * scale + floor((rem * scale) / p_out)
            // where amt * p_in = q * p_out + rem.
            let (q, rem) = mul_div_rem_u128(amt, p_in, p_out)?;
            let high = q.checked_mul(scale)?;
            let low = mul_div_u128(rem, scale, p_out)?;
            high.checked_add(low)?
        }
    } else {
        let scale = pow10_u128(decimals_in - decimals_out)?;
        if let Some(scaled_denom) = p_out.checked_mul(scale) {
            mul_div_u128(amt, p_in, scaled_denom)?
        } else {
            // Exact identity: floor(floor((amt * p_in) / p_out) / scale)
            //   == floor((amt * p_in) / (p_out * scale)) for all positive integers.
            let q = mul_div_u128(amt, p_in, p_out)?;
            q / scale
        }
    };

    if result_u128 > i128::MAX as u128 {
        return None;
    }
    Some(result_u128 as i128)
}

/// Computes `floor(fair_out * (10_000 - max_slippage_bps) / 10_000)` without overflow.
pub fn apply_slippage_bps(fair_out: i128, max_slippage_bps: u32) -> Option<i128> {
    if fair_out <= 0 || (max_slippage_bps as u128) > BPS_DENOMINATOR {
        return None;
    }
    let keep_bps = BPS_DENOMINATOR - (max_slippage_bps as u128);
    let min_out = mul_div_u128(fair_out as u128, keep_bps, BPS_DENOMINATOR)?;
    if min_out > i128::MAX as u128 {
        return None;
    }
    Some(min_out as i128)
}

/// Computes `floor((max_p - min_p) * 10_000 / median)` safely as `u32` (clamping to `u32::MAX`
/// only if callers inspect; returns `None` if overflow past `u32::MAX` or `median <= 0`).
pub fn compute_spread_bps(min_p: i128, max_p: i128, median: i128) -> Option<u32> {
    if median <= 0 || max_p < min_p {
        return None;
    }
    let diff = (max_p - min_p) as u128;
    let bps = mul_div_u128(diff, BPS_DENOMINATOR, median as u128)?;
    u32::try_from(bps).ok()
}

/// In-place ascending insertion sort for the first `len` items of a fixed-capacity buffer.
pub fn sort_prices(prices: &mut [i128; MAX_SOURCES as usize], len: usize) {
    let mut i = 1;
    while i < len {
        let key = prices[i];
        let mut j = i;
        while j > 0 && prices[j - 1] > key {
            prices[j] = prices[j - 1];
            j -= 1;
        }
        prices[j] = key;
        i += 1;
    }
}

/// Computes exact median of a non-empty ascending sorted slice without overflow.
pub fn median_sorted(sorted: &[i128]) -> i128 {
    let n = sorted.len();
    if n % 2 == 1 {
        sorted[n / 2]
    } else {
        let a = sorted[n / 2 - 1];
        let b = sorted[n / 2];
        a + (b - a) / 2
    }
}
