//! # Meridian ML-DSA-65 Verifier (`MeridianMlDsaVerifier`)
//!
//! Stateless, non-upgradeable post-quantum signature verifier contract for
//! OpenZeppelin `stellar-accounts` v0.8.0 Smart Accounts on Stellar Soroban
//! Protocol 30 (CAP-87).
//!
//! This contract executes native FIPS 204 ML-DSA-65 verification via the
//! Soroban Protocol 30 host function `Env::crypto().ml_dsa_65_verify`. It has
//! no constructor, no persistent/instance storage, no administrator, and no
//! upgrade mechanism.
//!
//! ## OpenZeppelin v0.8.0 `Verifier` Trait Compatibility
//!
//! OpenZeppelin's `stellar-accounts` v0.8.0 crate targets `soroban-sdk` 28,
//! while `ml_dsa_65_verify` requires `soroban-sdk` 30. Therefore this crate is
//! standalone on `soroban-sdk = "30.0.0"` and exports the exact three `Verifier`
//! entry points expected by `VerifierClient` in `stellar-accounts` v0.8.0:
//!
//! - `verify(hash: Bytes, key_data: Bytes, sig_data: Bytes) -> bool`
//! - `canonicalize_key(key_data: Bytes) -> Bytes`
//! - `batch_canonicalize_key(key_data: Vec<Bytes>) -> Vec<Bytes>`
//!
//! ## Wire Encoding (Client & Smart Account Format)
//!
//! Because OpenZeppelin Smart Accounts cap external signer `key_data` at
//! `MAX_EXTERNAL_KEY_SIZE = 256` bytes and an ML-DSA-65 public key is 1,952
//! bytes, the Smart Account stores a 32-byte SHA-256 commitment to the public
//! key, and each authorization supplies the full public key alongside the
//! signature:
//!
//! - **`hash`** (`ScVal::Bytes`): The message signed by ML-DSA-65. OpenZeppelin
//!   v0.8.0 Smart Accounts pass their 32-byte authorization digest:
//!   `sha256(XDR(AuthDigestPreimage { account, signature_payload, context_rule_ids }))`.
//! - **`key_data`** (`ScVal::Bytes`, exact **32 bytes**):
//!   `sha256(public_key)` stored in `Signer::External(verifier_address, key_data)`.
//!   Any length other than 32 bytes is rejected with
//!   [`MlDsaVerifierError::InvalidKeyLength`].
//! - **`sig_data`** (`ScVal::Bytes`, exact **5,261 bytes**):
//!   Raw byte concatenation `public_key (1,952 bytes) || signature (3,309 bytes)`
//!   with no length prefix and no XDR struct wrapper, supplied as the value in
//!   `AuthPayload.signers: Map<Signer, Bytes>`.
//!   - Bytes `0..1952`: FIPS 204 encoded ML-DSA-65 public key.
//!   - Bytes `1952..5261`: FIPS 204 encoded ML-DSA-65 signature (pure ML-DSA,
//!     not HashML-DSA).
//! - **Domain separation context**: [`CONTEXT`] = `b"meridian-mldsa-v1"` (17
//!   ASCII bytes). Signatures created with an empty context (`b""`) or any
//!   other context are rejected by `ml_dsa_65_verify`.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractimpl, panic_with_error, Bytes, BytesN, Env, Vec,
};

/// Size in bytes of an encoded FIPS 204 ML-DSA-65 public key.
pub const PUBLIC_KEY_LEN: usize = 1952;

/// Size in bytes of an encoded FIPS 204 ML-DSA-65 signature.
pub const SIGNATURE_LEN: usize = 3309;

/// Exact byte length of `sig_data`: `public_key (1952) || signature (3309)`.
pub const SIG_DATA_LEN: usize = PUBLIC_KEY_LEN + SIGNATURE_LEN;

/// Exact byte length of `key_data`: `sha256(public_key)`.
pub const KEY_HASH_LEN: usize = 32;

/// Mandatory FIPS 204 domain separation context string.
///
/// Signatures created under an empty context (`b""`) or any other context fail
/// verification inside the Protocol 30 host primitive.
pub const CONTEXT: &[u8] = b"meridian-mldsa-v1";

/// Contract error codes returned by [`MeridianMlDsaVerifier`].
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum MlDsaVerifierError {
    /// `key_data` is not exactly 32 bytes (`sha256(public_key)`).
    InvalidKeyLength = 4100,
    /// `sig_data` is not exactly 5,261 bytes (`public_key (1952) || signature (3309)`).
    InvalidSigDataLength = 4101,
    /// `sha256(sig_data[0..1952])` does not match the committed `key_data`.
    PublicKeyHashMismatch = 4102,
}

/// Stateless Protocol 30 ML-DSA-65 signature verifier for OpenZeppelin v0.8.0
/// Smart Accounts.
#[contract]
pub struct MeridianMlDsaVerifier;

#[contractimpl]
impl MeridianMlDsaVerifier {
    /// Verifies an ML-DSA-65 signature over `hash` against the committed
    /// public key hash in `key_data`.
    ///
    /// # Arguments
    ///
    /// * `e` - Soroban environment handle.
    /// * `hash` - Signed message bytes (32-byte `AuthDigestPreimage` digest when
    ///   invoked by an OpenZeppelin v0.8.0 Smart Account).
    /// * `key_data` - Exact 32-byte `sha256(public_key)` commitment.
    /// * `sig_data` - Exact 5,261-byte raw concatenation
    ///   `public_key (1952 bytes) || signature (3309 bytes)`.
    ///
    /// # Returns
    ///
    /// Returns `true` if and only if:
    /// 1. `key_data.len() == 32`,
    /// 2. `sig_data.len() == 5261`,
    /// 3. `sha256(sig_data[0..1952]) == key_data`, and
    /// 4. Native CAP-87 `ml_dsa_65_verify(pk, hash, sig, b"meridian-mldsa-v1")`
    ///    succeeds.
    ///
    /// # Errors / Panics
    ///
    /// * [`MlDsaVerifierError::InvalidKeyLength`] - `key_data` is not 32 bytes.
    /// * [`MlDsaVerifierError::InvalidSigDataLength`] - `sig_data` is not 5,261 bytes.
    /// * [`MlDsaVerifierError::PublicKeyHashMismatch`] - `public_key` in `sig_data`
    ///   does not hash to `key_data`.
    /// * Host trap (`Error(Crypto, InvalidInput)`) if the ML-DSA-65 signature,
    ///   public key encoding, payload, or domain separation context is invalid.
    pub fn verify(e: &Env, hash: Bytes, key_data: Bytes, sig_data: Bytes) -> bool {
        let expected_hash = parse_key_hash(e, &key_data);

        if sig_data.len() != SIG_DATA_LEN as u32 {
            panic_with_error!(e, MlDsaVerifierError::InvalidSigDataLength);
        }

        let pk_bytes = sig_data.slice(0..PUBLIC_KEY_LEN as u32);
        let actual_hash = e.crypto().sha256(&pk_bytes).to_bytes();
        if actual_hash != expected_hash {
            panic_with_error!(e, MlDsaVerifierError::PublicKeyHashMismatch);
        }

        let sig_bytes = sig_data.slice(PUBLIC_KEY_LEN as u32..SIG_DATA_LEN as u32);

        let pk: BytesN<PUBLIC_KEY_LEN> = pk_bytes
            .try_into()
            .unwrap_or_else(|_| panic_with_error!(e, MlDsaVerifierError::InvalidSigDataLength));
        let sig: BytesN<SIGNATURE_LEN> = sig_bytes
            .try_into()
            .unwrap_or_else(|_| panic_with_error!(e, MlDsaVerifierError::InvalidSigDataLength));
        let context = Bytes::from_slice(e, CONTEXT);

        e.crypto().ml_dsa_65_verify(&pk, &hash, &sig, &context);

        true
    }

    /// Returns the canonical 32-byte key identifier for an ML-DSA-65 signer.
    ///
    /// Matches OpenZeppelin v0.8.0 `ed25519::canonicalize_key` semantics:
    /// validates exact 32-byte length and returns the canonical `Bytes`.
    ///
    /// # Errors / Panics
    ///
    /// * [`MlDsaVerifierError::InvalidKeyLength`] - `key_data` is not 32 bytes.
    pub fn canonicalize_key(e: &Env, key_data: Bytes) -> Bytes {
        parse_key_hash(e, &key_data).into()
    }

    /// Canonicalizes a batch of ML-DSA-65 key hashes in a single call,
    /// preserving input order.
    ///
    /// Used by OpenZeppelin v0.8.0 Smart Accounts during signer registration
    /// (`validate_no_canonical_duplicates`) to validate key lengths and reject
    /// duplicate cryptographic identities.
    ///
    /// # Errors / Panics
    ///
    /// * [`MlDsaVerifierError::InvalidKeyLength`] - Any element in `key_data`
    ///   is not 32 bytes.
    pub fn batch_canonicalize_key(e: &Env, key_data: Vec<Bytes>) -> Vec<Bytes> {
        let mut canonical = Vec::new(e);
        for key in key_data.iter() {
            canonical.push_back(parse_key_hash(e, &key).into());
        }
        canonical
    }
}

/// Computes the 32-byte key commitment `sha256(public_key)` used as `key_data`.
pub fn key_commitment(e: &Env, public_key: &Bytes) -> BytesN<KEY_HASH_LEN> {
    e.crypto().sha256(public_key).to_bytes()
}

/// Validates that `key_data` is an exact 32-byte SHA-256 hash and converts it
/// into `BytesN<32>`.
fn parse_key_hash(e: &Env, key_data: &Bytes) -> BytesN<KEY_HASH_LEN> {
    if key_data.len() != KEY_HASH_LEN as u32 {
        panic_with_error!(e, MlDsaVerifierError::InvalidKeyLength);
    }
    key_data
        .clone()
        .try_into()
        .unwrap_or_else(|_| panic_with_error!(e, MlDsaVerifierError::InvalidKeyLength))
}

#[cfg(test)]
mod test;
