#![cfg(test)]
extern crate std;

use ml_dsa::{ExpandedSigningKey, MlDsa65};
use soroban_sdk::{
    contractclient,
    testutils::BytesN as _,
    vec,
    xdr::{ScErrorCode, ScErrorType},
    Bytes, BytesN, Env, Error, IntoVal, Val, Vec,
};

use crate::{
    key_commitment, MeridianMlDsaVerifier, MeridianMlDsaVerifierClient, MlDsaVerifierError,
    CONTEXT, PUBLIC_KEY_LEN, SIGNATURE_LEN, SIG_DATA_LEN,
};

/// Exact replica of OpenZeppelin `stellar-accounts` v0.8.0 `VerifierClientInterface`
/// (`packages/accounts/src/verifiers/mod.rs`) used to verify wire-level ABI
/// compatibility with canonical OpenZeppelin v0.8.0 Smart Accounts.
#[allow(unused)]
#[contractclient(name = "OzVerifierClient")]
trait OzVerifierClientInterface {
    fn verify(e: &Env, hash: Bytes, key_data: Val, sig_data: Val) -> bool;
    fn canonicalize_key(e: &Env, key_data: Val) -> Bytes;
    fn batch_canonicalize_key(e: &Env, key_data: Vec<Val>) -> Vec<Bytes>;
}

fn generate_keypair(seed: u8) -> ExpandedSigningKey<MlDsa65> {
    ExpandedSigningKey::from_seed(&[seed; 32].into())
}

fn encode_pk(e: &Env, signer: &ExpandedSigningKey<MlDsa65>) -> Bytes {
    let encoded: [u8; PUBLIC_KEY_LEN] = signer.verifying_key().encode().into();
    Bytes::from_slice(e, &encoded)
}

fn key_data_for(e: &Env, signer: &ExpandedSigningKey<MlDsa65>) -> Bytes {
    let pk = encode_pk(e, signer);
    key_commitment(e, &pk).into()
}

fn sign_sig_data(
    e: &Env,
    signer: &ExpandedSigningKey<MlDsa65>,
    payload: &Bytes,
    context: &[u8],
) -> Bytes {
    let mut payload_buf = std::vec![0u8; payload.len() as usize];
    payload.copy_into_slice(&mut payload_buf);

    let signature = signer
        .sign_deterministic(&payload_buf, context)
        .expect("ML-DSA-65 deterministic signing must succeed");

    let pk_bytes: [u8; PUBLIC_KEY_LEN] = signer.verifying_key().encode().into();
    let sig_bytes: [u8; SIGNATURE_LEN] = signature.encode().into();

    let mut wire = std::vec::Vec::with_capacity(SIG_DATA_LEN);
    wire.extend_from_slice(&pk_bytes);
    wire.extend_from_slice(&sig_bytes);
    assert_eq!(wire.len(), SIG_DATA_LEN);

    Bytes::from_slice(e, &wire)
}

fn random_payload(e: &Env) -> Bytes {
    BytesN::<32>::random(e).into()
}

fn contract_error(err: MlDsaVerifierError) -> Error {
    Error::from_contract_error(err as u32)
}

fn host_verification_trap_error() -> Error {
    Error::from_type_and_code(ScErrorType::Context, ScErrorCode::InvalidAction)
}

#[test]
fn test_verify_valid_signature() {
    let env = Env::default();
    let contract_id = env.register(MeridianMlDsaVerifier, ());
    let client = MeridianMlDsaVerifierClient::new(&env, &contract_id);

    let signer = generate_keypair(1);
    let payload = random_payload(&env);
    let key_data = key_data_for(&env, &signer);
    let sig_data = sign_sig_data(&env, &signer, &payload, CONTEXT);

    assert!(client.verify(&payload, &key_data, &sig_data));
}

#[test]
fn test_verify_and_canonicalize_via_oz_v080_verifier_client_abi() {
    let env = Env::default();
    let contract_id = env.register(MeridianMlDsaVerifier, ());
    let oz_client = OzVerifierClient::new(&env, &contract_id);

    let signer1 = generate_keypair(10);
    let signer2 = generate_keypair(11);
    let payload = random_payload(&env);
    let key_data_1 = key_data_for(&env, &signer1);
    let key_data_2 = key_data_for(&env, &signer2);
    let sig_data_1 = sign_sig_data(&env, &signer1, &payload, CONTEXT);

    // Mirrors OZ smart_account/storage.rs authenticate() call with Val args.
    assert!(oz_client.verify(
        &payload,
        &key_data_1.clone().into_val(&env),
        &sig_data_1.into_val(&env),
    ));

    // Mirrors OZ VerifierClient::canonicalize_key with Val arg.
    assert_eq!(
        oz_client.canonicalize_key(&key_data_1.clone().into_val(&env)),
        key_data_1
    );

    // Mirrors OZ smart_account/storage.rs validate_no_canonical_duplicates() call.
    let key_batch: Vec<Val> = vec![
        &env,
        key_data_1.clone().into_val(&env),
        key_data_2.clone().into_val(&env),
    ];
    let canonical = oz_client.batch_canonicalize_key(&key_batch);
    assert_eq!(canonical, vec![&env, key_data_1, key_data_2]);
}

#[test]
fn test_verify_tampered_signature_byte_fails() {
    let env = Env::default();
    let contract_id = env.register(MeridianMlDsaVerifier, ());
    let client = MeridianMlDsaVerifierClient::new(&env, &contract_id);

    let signer = generate_keypair(2);
    let payload = random_payload(&env);
    let key_data = key_data_for(&env, &signer);
    let sig_data = sign_sig_data(&env, &signer, &payload, CONTEXT);

    // Flip 1 byte inside the signature region (after the 1,952-byte public key).
    let mut tampered = [0u8; SIG_DATA_LEN];
    sig_data.copy_into_slice(&mut tampered);
    tampered[PUBLIC_KEY_LEN + 42] ^= 0x01;
    let tampered_sig_data = Bytes::from_slice(&env, &tampered);

    assert_eq!(
        client.try_verify(&payload, &key_data, &tampered_sig_data),
        Err(Ok(host_verification_trap_error()))
    );
}

#[test]
fn test_verify_tampered_payload_fails() {
    let env = Env::default();
    let contract_id = env.register(MeridianMlDsaVerifier, ());
    let client = MeridianMlDsaVerifierClient::new(&env, &contract_id);

    let signer = generate_keypair(3);
    let payload = random_payload(&env);
    let key_data = key_data_for(&env, &signer);
    let sig_data = sign_sig_data(&env, &signer, &payload, CONTEXT);

    let mut wrong_payload = [0u8; 32];
    payload.copy_into_slice(&mut wrong_payload);
    wrong_payload[0] ^= 0x80;
    let tampered_payload = Bytes::from_slice(&env, &wrong_payload);

    assert_eq!(
        client.try_verify(&tampered_payload, &key_data, &sig_data),
        Err(Ok(host_verification_trap_error()))
    );
}

#[test]
fn test_verify_empty_context_fails() {
    let env = Env::default();
    let contract_id = env.register(MeridianMlDsaVerifier, ());
    let client = MeridianMlDsaVerifierClient::new(&env, &contract_id);

    let signer = generate_keypair(4);
    let payload = random_payload(&env);
    let key_data = key_data_for(&env, &signer);
    let sig_data_empty_ctx = sign_sig_data(&env, &signer, &payload, b"");

    assert_eq!(
        client.try_verify(&payload, &key_data, &sig_data_empty_ctx),
        Err(Ok(host_verification_trap_error()))
    );
}

#[test]
fn test_verify_wrong_context_fails() {
    let env = Env::default();
    let contract_id = env.register(MeridianMlDsaVerifier, ());
    let client = MeridianMlDsaVerifierClient::new(&env, &contract_id);

    let signer = generate_keypair(5);
    let payload = random_payload(&env);
    let key_data = key_data_for(&env, &signer);
    let sig_data_wrong_ctx = sign_sig_data(&env, &signer, &payload, b"other-app-v1");

    assert_eq!(
        client.try_verify(&payload, &key_data, &sig_data_wrong_ctx),
        Err(Ok(host_verification_trap_error()))
    );
}

#[test]
fn test_verify_wrong_public_key_hash_mismatch() {
    let env = Env::default();
    let contract_id = env.register(MeridianMlDsaVerifier, ());
    let client = MeridianMlDsaVerifierClient::new(&env, &contract_id);

    let committed_signer = generate_keypair(6);
    let attacker_signer = generate_keypair(7);
    let payload = random_payload(&env);

    // key_data commits to committed_signer, while sig_data carries attacker_signer's key + valid sig.
    let committed_key_data = key_data_for(&env, &committed_signer);
    let attacker_sig_data = sign_sig_data(&env, &attacker_signer, &payload, CONTEXT);

    assert_eq!(
        client.try_verify(&payload, &committed_key_data, &attacker_sig_data),
        Err(Ok(contract_error(MlDsaVerifierError::PublicKeyHashMismatch)))
    );
}

#[test]
fn test_verify_mismatched_signature_for_committed_public_key_fails() {
    let env = Env::default();
    let contract_id = env.register(MeridianMlDsaVerifier, ());
    let client = MeridianMlDsaVerifierClient::new(&env, &contract_id);

    let committed_signer = generate_keypair(8);
    let other_signer = generate_keypair(9);
    let payload = random_payload(&env);

    // Construct sig_data with committed_signer's public key (passes sha256 check)
    // paired with other_signer's signature (must fail ml_dsa_65_verify).
    let committed_key_data = key_data_for(&env, &committed_signer);
    let committed_sig_data = sign_sig_data(&env, &committed_signer, &payload, CONTEXT);
    let other_sig_data = sign_sig_data(&env, &other_signer, &payload, CONTEXT);

    let mut mixed = [0u8; SIG_DATA_LEN];
    let mut other = [0u8; SIG_DATA_LEN];
    committed_sig_data.copy_into_slice(&mut mixed);
    other_sig_data.copy_into_slice(&mut other);
    mixed[PUBLIC_KEY_LEN..].copy_from_slice(&other[PUBLIC_KEY_LEN..]);
    let mixed_sig_data = Bytes::from_slice(&env, &mixed);

    assert_eq!(
        client.try_verify(&payload, &committed_key_data, &mixed_sig_data),
        Err(Ok(host_verification_trap_error()))
    );
}

#[test]
fn test_verify_invalid_key_data_length() {
    let env = Env::default();
    let contract_id = env.register(MeridianMlDsaVerifier, ());
    let client = MeridianMlDsaVerifierClient::new(&env, &contract_id);

    let signer = generate_keypair(12);
    let payload = random_payload(&env);
    let sig_data = sign_sig_data(&env, &signer, &payload, CONTEXT);

    for bad_len in [0usize, 1, 31, 33, 64] {
        let bad_key = Bytes::from_slice(&env, &std::vec![0xABu8; bad_len]);
        assert_eq!(
            client.try_verify(&payload, &bad_key, &sig_data),
            Err(Ok(contract_error(MlDsaVerifierError::InvalidKeyLength))),
            "expected InvalidKeyLength for key_data len {bad_len}"
        );
    }
}

#[test]
fn test_verify_invalid_sig_data_length() {
    let env = Env::default();
    let contract_id = env.register(MeridianMlDsaVerifier, ());
    let client = MeridianMlDsaVerifierClient::new(&env, &contract_id);

    let signer = generate_keypair(13);
    let payload = random_payload(&env);
    let key_data = key_data_for(&env, &signer);

    for bad_len in [0usize, 32, PUBLIC_KEY_LEN, SIGNATURE_LEN, SIG_DATA_LEN - 1, SIG_DATA_LEN + 1] {
        let bad_sig = Bytes::from_slice(&env, &std::vec![0xCDu8; bad_len]);
        assert_eq!(
            client.try_verify(&payload, &key_data, &bad_sig),
            Err(Ok(contract_error(MlDsaVerifierError::InvalidSigDataLength))),
            "expected InvalidSigDataLength for sig_data len {bad_len}"
        );
    }
}

#[test]
fn test_canonicalize_key_valid() {
    let env = Env::default();
    let contract_id = env.register(MeridianMlDsaVerifier, ());
    let client = MeridianMlDsaVerifierClient::new(&env, &contract_id);

    let signer = generate_keypair(14);
    let key_data = key_data_for(&env, &signer);
    assert_eq!(key_data.len(), 32);
    assert_eq!(client.canonicalize_key(&key_data), key_data);
}

#[test]
fn test_canonicalize_key_invalid_length() {
    let env = Env::default();
    let contract_id = env.register(MeridianMlDsaVerifier, ());
    let client = MeridianMlDsaVerifierClient::new(&env, &contract_id);

    for bad_len in [0usize, 16, 31, 33, 65] {
        let bad_key = Bytes::from_slice(&env, &std::vec![0xEFu8; bad_len]);
        assert_eq!(
            client.try_canonicalize_key(&bad_key),
            Err(Ok(contract_error(MlDsaVerifierError::InvalidKeyLength))),
            "expected InvalidKeyLength for canonicalize_key len {bad_len}"
        );
    }
}

#[test]
fn test_batch_canonicalize_key_valid_and_order_preserved() {
    let env = Env::default();
    let contract_id = env.register(MeridianMlDsaVerifier, ());
    let client = MeridianMlDsaVerifierClient::new(&env, &contract_id);

    // Empty batch returns empty Vec.
    let empty: Vec<Bytes> = Vec::new(&env);
    assert_eq!(client.batch_canonicalize_key(&empty), empty);

    // Multiple distinct keys preserve exact order.
    let k1 = key_data_for(&env, &generate_keypair(20));
    let k2 = key_data_for(&env, &generate_keypair(21));
    let k3 = key_data_for(&env, &generate_keypair(22));
    let input = vec![&env, k1.clone(), k2.clone(), k3.clone()];

    let output = client.batch_canonicalize_key(&input);
    assert_eq!(output.len(), 3);
    assert_eq!(output.get(0).unwrap(), k1);
    assert_eq!(output.get(1).unwrap(), k2);
    assert_eq!(output.get(2).unwrap(), k3);
}

#[test]
fn test_batch_canonicalize_key_invalid_element_fails() {
    let env = Env::default();
    let contract_id = env.register(MeridianMlDsaVerifier, ());
    let client = MeridianMlDsaVerifierClient::new(&env, &contract_id);

    let valid_key = key_data_for(&env, &generate_keypair(23));
    let short_key = Bytes::from_slice(&env, &[0x11u8; 31]);
    let long_key = Bytes::from_slice(&env, &[0x22u8; 33]);

    assert_eq!(
        client.try_batch_canonicalize_key(&vec![&env, valid_key.clone(), short_key]),
        Err(Ok(contract_error(MlDsaVerifierError::InvalidKeyLength)))
    );
    assert_eq!(
        client.try_batch_canonicalize_key(&vec![&env, long_key, valid_key]),
        Err(Ok(contract_error(MlDsaVerifierError::InvalidKeyLength)))
    );
}
