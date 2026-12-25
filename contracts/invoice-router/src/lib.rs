//! # Meridian InvoiceRouter (Protocol 30 CAP-84)
//!
//! On-chain invoice registry, atomic CAP-84 muxed payment router, and
//! replay-protected direct-transfer reconciliation contract for Stellar Soroban
//! Protocol 30.
//!
//! ## Protocol 30 CAP-84 Design
//! Under [CAP-84](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0084.md),
//! a contract address (`C...`) paired with a `u64` multiplexing ID forms a
//! `W...` muxed contract address (`ScAddress::MuxedContract`), and an account
//! address (`G...`) paired with a `u64` ID forms an `M...` muxed account
//! address (`ScAddress::MuxedAccount`).
//!
//! Direct Stellar Asset Contract (SAC) calls `transfer(from, to: W..., amount)`
//! credit the underlying `C...` balance and emit a SAC `transfer` event with
//! data `{ amount: i128, to_muxed_id: u64 }` without executing any receive hook.
//!
//! `InvoiceRouter` therefore supports **both** payment rails seamlessly:
//! 1. **Atomic on-chain payment (`pay_invoice`):** Constructs the recipient's
//!    native Protocol 30 `MuxedAddress` (`W...` for `C...` Smart Accounts,
//!    `M...` for `G...` accounts) using `invoice_id` as the `u64` mux ID,
//!    invokes `TokenClient::transfer(payer, to_mux, amount)` so the SAC
//!    transfer event itself carries `to_muxed_id = invoice_id`, atomically
//!    marks the invoice `Paid`, stores an [`InvoiceReceipt`], and prevents
//!    double-pay/replay.
//! 2. **Direct `W...` transfer reconciliation (`record_muxed_settlement`):**
//!    Allows the authenticated invoice owner to reconcile an off-chain-observed
//!    direct SAC `W...` (or `M...`) transfer into on-chain `Paid` state with
//!    strict `tx_hash_ref` replay protection.

#![no_std]

pub mod types;

#[cfg(test)]
mod test;

use soroban_sdk::{
    contract, contractimpl, token,
    xdr::{FromXdr, ToXdr},
    Address, Bytes, BytesN, Env, IntoVal, MuxedAddress, String, Val, Vec,
};

pub use types::{
    DataKey, Invoice, InvoiceCancelled, InvoiceCreated, InvoiceError, InvoicePaid, InvoiceReceipt,
    InvoiceReconciled, InvoiceStatus, DAY_IN_LEDGERS, FIRST_INVOICE_ID, INVOICE_TTL_EXTEND_TO,
    INVOICE_TTL_THRESHOLD, MAX_LABEL_LEN, MAX_MEMO_NOTE_LEN, MAX_OWNER_INVOICES,
};

#[contract]
pub struct InvoiceRouter;

#[contractimpl]
impl InvoiceRouter {
    /// Registers a new open invoice for `owner` and allocates the next
    /// monotonic non-zero `invoice_id` (starting at `1001`).
    ///
    /// This `invoice_id` is simultaneously the CAP-84 `u64` multiplexing ID
    /// used to derive the invoice's `W...` (for `C...` contract owners) or
    /// `M...` (for `G...` account owners) payment address.
    pub fn create_invoice(
        e: Env,
        owner: Address,
        label: String,
        asset: Address,
        expected_amount: i128,
        memo_note: String,
        expires_at: u64,
    ) -> Result<u64, InvoiceError> {
        owner.require_auth();

        if expected_amount <= 0 {
            return Err(InvoiceError::InvalidAmount);
        }
        if label.is_empty() || label.len() > MAX_LABEL_LEN {
            return Err(InvoiceError::InvalidLabel);
        }
        if memo_note.len() > MAX_MEMO_NOTE_LEN {
            return Err(InvoiceError::InvalidMemoNote);
        }

        let created_ts = e.ledger().timestamp();
        if expires_at != 0 && expires_at <= created_ts {
            return Err(InvoiceError::InvalidExpiry);
        }

        let id: u64 = e
            .storage()
            .instance()
            .get(&DataKey::NextInvoiceId)
            .unwrap_or(FIRST_INVOICE_ID);
        let next_id = id.checked_add(1).ok_or(InvoiceError::InvoiceIdOverflow)?;
        e.storage().instance().set(&DataKey::NextInvoiceId, &next_id);

        let created_ledger = e.ledger().sequence();
        let invoice = Invoice {
            id,
            owner: owner.clone(),
            label: label.clone(),
            asset: asset.clone(),
            expected_amount,
            paid_amount: 0,
            status: InvoiceStatus::Open,
            created_ledger,
            created_ts,
            expires_at,
            payer: None,
            paid_ledger: None,
            memo_note,
        };

        save_persistent(&e, &DataKey::Invoice(id), &invoice);

        let index_key = DataKey::OwnerInvoices(owner.clone());
        let mut owner_invoices: Vec<u64> = e
            .storage()
            .persistent()
            .get(&index_key)
            .unwrap_or_else(|| Vec::new(&e));
        if owner_invoices.len() >= MAX_OWNER_INVOICES {
            owner_invoices.pop_front();
        }
        owner_invoices.push_back(id);
        save_persistent(&e, &index_key, &owner_invoices);

        extend_instance_ttl(&e);

        InvoiceCreated {
            invoice_id: id,
            owner,
            asset,
            expected_amount,
            label,
            expires_at,
            created_ledger,
            created_ts,
        }
        .publish(&e);

        Ok(id)
    }

    /// Atomically pays an `Open` invoice on-chain using Protocol 30 CAP-84
    /// muxed transfer routing.
    ///
    /// Transfers `amount` of `invoice.asset` from `payer` to the CAP-84
    /// `MuxedAddress(invoice.owner, invoice_id)` (`W...` for contract owners,
    /// `M...` for account owners) via `TokenClient::transfer`, so the native
    /// SAC credits `invoice.owner` AND emits `to_muxed_id = invoice_id` in its
    /// `transfer` event.
    ///
    /// State transitions occur before the external token invocation
    /// (Checks-Effects-Interactions) to eliminate reentrancy / double-pay risk;
    /// any failure in the token transfer reverts the entire transaction.
    pub fn pay_invoice(
        e: Env,
        payer: Address,
        invoice_id: u64,
        amount: i128,
    ) -> Result<InvoiceReceipt, InvoiceError> {
        payer.require_auth();

        let invoice_key = DataKey::Invoice(invoice_id);
        let mut invoice: Invoice = e
            .storage()
            .persistent()
            .get(&invoice_key)
            .ok_or(InvoiceError::InvoiceNotFound)?;

        if invoice.status != InvoiceStatus::Open {
            return Err(InvoiceError::InvoiceNotOpen);
        }

        let now = e.ledger().timestamp();
        if invoice.expires_at != 0 && now >= invoice.expires_at {
            return Err(InvoiceError::InvoiceExpired);
        }

        if amount <= 0 || amount < invoice.expected_amount {
            return Err(InvoiceError::InsufficientPayment);
        }

        let ledger = e.ledger().sequence();
        let owner = invoice.owner.clone();
        let asset = invoice.asset.clone();

        // Build Protocol 30 CAP-84 MuxedAddress (W... for C... contracts, M... for G... accounts).
        let to_mux = build_muxed_address(&e, &owner, invoice_id);

        // Effects before external interaction (reentrancy-safe; reverts atomically if transfer fails).
        invoice.status = InvoiceStatus::Paid;
        invoice.paid_amount = amount;
        invoice.payer = Some(payer.clone());
        invoice.paid_ledger = Some(ledger);

        let receipt = InvoiceReceipt {
            invoice_id,
            payer: payer.clone(),
            recipient: owner.clone(),
            asset: asset.clone(),
            amount,
            ledger,
            timestamp: now,
            tx_ref: None,
        };

        save_persistent(&e, &invoice_key, &invoice);
        save_persistent(&e, &DataKey::Receipt(invoice_id), &receipt);
        extend_instance_ttl(&e);

        // Execute live SAC / SEP-41 transfer with CAP-84 MuxedAddress recipient.
        token::TokenClient::new(&e, &asset).transfer(&payer, &to_mux, &amount);

        InvoicePaid {
            invoice_id,
            owner,
            payer,
            asset,
            amount,
            muxed_id: invoice_id,
            ledger,
            timestamp: now,
        }
        .publish(&e);

        Ok(receipt)
    }

    /// Reconciles a direct CAP-84 `W...` (or `M...`) SAC transfer observed
    /// off-chain against an `Open` invoice.
    ///
    /// Authorized exclusively by `invoice.owner` and strictly replay-protected
    /// by both invoice status (`Open`) and `tx_hash_ref` uniqueness.
    pub fn record_muxed_settlement(
        e: Env,
        owner: Address,
        invoice_id: u64,
        payer: Address,
        paid_amount: i128,
        tx_hash_ref: BytesN<32>,
    ) -> Result<InvoiceReceipt, InvoiceError> {
        owner.require_auth();

        let invoice_key = DataKey::Invoice(invoice_id);
        let mut invoice: Invoice = e
            .storage()
            .persistent()
            .get(&invoice_key)
            .ok_or(InvoiceError::InvoiceNotFound)?;

        if owner != invoice.owner {
            return Err(InvoiceError::UnauthorizedOwner);
        }

        if invoice.status != InvoiceStatus::Open {
            return Err(InvoiceError::InvoiceNotOpen);
        }

        if tx_hash_ref == BytesN::from_array(&e, &[0u8; 32]) {
            return Err(InvoiceError::InvalidTxRef);
        }

        let settled_key = DataKey::SettledTx(tx_hash_ref.clone());
        if e.storage().persistent().has(&settled_key) {
            return Err(InvoiceError::TxAlreadySettled);
        }

        if paid_amount <= 0 || paid_amount < invoice.expected_amount {
            return Err(InvoiceError::InsufficientPayment);
        }

        let ledger = e.ledger().sequence();
        let now = e.ledger().timestamp();

        invoice.status = InvoiceStatus::Paid;
        invoice.paid_amount = paid_amount;
        invoice.payer = Some(payer.clone());
        invoice.paid_ledger = Some(ledger);

        let receipt = InvoiceReceipt {
            invoice_id,
            payer: payer.clone(),
            recipient: invoice.owner.clone(),
            asset: invoice.asset.clone(),
            amount: paid_amount,
            ledger,
            timestamp: now,
            tx_ref: Some(tx_hash_ref.clone()),
        };

        save_persistent(&e, &invoice_key, &invoice);
        save_persistent(&e, &DataKey::Receipt(invoice_id), &receipt);
        save_persistent(&e, &settled_key, &invoice_id);
        extend_instance_ttl(&e);

        InvoiceReconciled {
            invoice_id,
            owner,
            payer,
            asset: invoice.asset,
            amount: paid_amount,
            tx_hash_ref,
            ledger,
            timestamp: now,
        }
        .publish(&e);

        Ok(receipt)
    }

    /// Cancels an `Open` invoice. Authorized exclusively by `invoice.owner`.
    pub fn cancel_invoice(e: Env, owner: Address, invoice_id: u64) -> Result<(), InvoiceError> {
        owner.require_auth();

        let invoice_key = DataKey::Invoice(invoice_id);
        let mut invoice: Invoice = e
            .storage()
            .persistent()
            .get(&invoice_key)
            .ok_or(InvoiceError::InvoiceNotFound)?;

        if owner != invoice.owner {
            return Err(InvoiceError::UnauthorizedOwner);
        }

        if invoice.status != InvoiceStatus::Open {
            return Err(InvoiceError::InvoiceNotOpen);
        }

        invoice.status = InvoiceStatus::Cancelled;
        save_persistent(&e, &invoice_key, &invoice);
        extend_instance_ttl(&e);

        InvoiceCancelled {
            invoice_id,
            owner,
            ledger: e.ledger().sequence(),
            timestamp: e.ledger().timestamp(),
        }
        .publish(&e);

        Ok(())
    }

    // ################## VIEWS ##################

    /// Returns the stored [`Invoice`] for `invoice_id`, or `None` if not found.
    pub fn get_invoice(e: Env, invoice_id: u64) -> Option<Invoice> {
        e.storage().persistent().get(&DataKey::Invoice(invoice_id))
    }

    /// Returns the stored [`InvoiceReceipt`] for `invoice_id`, or `None` if unpaid / not found.
    pub fn get_receipt(e: Env, invoice_id: u64) -> Option<InvoiceReceipt> {
        e.storage().persistent().get(&DataKey::Receipt(invoice_id))
    }

    /// Returns the list of recent invoice IDs (up to `MAX_OWNER_INVOICES = 200`)
    /// created by `owner`.
    pub fn list_owner_invoices(e: Env, owner: Address) -> Vec<u64> {
        e.storage()
            .persistent()
            .get(&DataKey::OwnerInvoices(owner))
            .unwrap_or_else(|| Vec::new(&e))
    }

    /// Returns `true` if `tx_hash_ref` has already been used in
    /// `record_muxed_settlement`.
    pub fn is_tx_settled(e: Env, tx_hash_ref: BytesN<32>) -> bool {
        e.storage()
            .persistent()
            .has(&DataKey::SettledTx(tx_hash_ref))
    }

    /// Returns the next invoice ID that will be allocated by `create_invoice`.
    pub fn next_invoice_id(e: Env) -> u64 {
        e.storage()
            .instance()
            .get(&DataKey::NextInvoiceId)
            .unwrap_or(FIRST_INVOICE_ID)
    }

    /// Returns the Protocol 30 CAP-84 [`MuxedAddress`] (`W...` for `C...`
    /// contract owners, `M...` for `G...` account owners) bound to `invoice_id`.
    pub fn get_muxed_address(e: Env, invoice_id: u64) -> Result<MuxedAddress, InvoiceError> {
        let invoice: Invoice = e
            .storage()
            .persistent()
            .get(&DataKey::Invoice(invoice_id))
            .ok_or(InvoiceError::InvoiceNotFound)?;
        Ok(build_muxed_address(&e, &invoice.owner, invoice.id))
    }

    /// Returns the Stellar strkey string (`W...` for `C...` contract owners,
    /// `M...` for `G...` account owners) computed by the Protocol 30 Soroban
    /// host for `invoice_id`.
    pub fn get_muxed_strkey(e: Env, invoice_id: u64) -> Result<String, InvoiceError> {
        let muxed = Self::get_muxed_address(e, invoice_id)?;
        Ok(muxed.to_strkey())
    }
}

// ################## INTERNAL HELPERS ##################

/// Constructs a native Protocol 30 CAP-84 [`MuxedAddress`] on-chain from any
/// `Address` (`C...` or `G...`) and a `u64` multiplexing ID using Soroban's
/// built-in XDR host serialization (`ToXdr` / `FromXdr`).
///
/// XDR layouts (`ScVal::Address`, discriminant `18`):
/// - Input `ScAddress::Account` (`G...`, 44 bytes):
///   `[0,0,0,18] || [0,0,0,0] || [0,0,0,0] || ed25519[32]`
///   -> Output `ScAddress::MuxedAccount` (`M...`, 48 bytes):
///   `[0,0,0,18] || [0,0,0,2] || id_be[8] || ed25519[32]`
/// - Input `ScAddress::Contract` (`C...`, 40 bytes):
///   `[0,0,0,18] || [0,0,0,1] || contract_id[32]`
///   -> Output `ScAddress::MuxedContract` (`W...`, CAP-84, 48 bytes):
///   `[0,0,0,18] || [0,0,0,5] || id_be[8] || contract_id[32]`
fn build_muxed_address(e: &Env, owner: &Address, mux_id: u64) -> MuxedAddress {
    let addr_xdr = owner.clone().to_xdr(e);
    if addr_xdr.len() < 8 {
        return MuxedAddress::from(owner);
    }

    let addr_type_res: Result<BytesN<4>, _> = addr_xdr.slice(4..8).try_into();
    let Ok(addr_type) = addr_type_res else {
        return MuxedAddress::from(owner);
    };

    let (mux_header, payload_slice): ([u8; 8], Bytes) = match addr_type.to_array() {
        // ScAddressType::Account (0) -> ScAddressType::MuxedAccount (2)
        [0, 0, 0, 0] if addr_xdr.len() == 44 => {
            let pk_type_res: Result<BytesN<4>, _> = addr_xdr.slice(8..12).try_into();
            if pk_type_res.map(|b| b.to_array()) != Ok([0, 0, 0, 0]) {
                return MuxedAddress::from(owner);
            }
            ([0, 0, 0, 18, 0, 0, 0, 2], addr_xdr.slice(12..44))
        }
        // ScAddressType::Contract (1) -> ScAddressType::MuxedContract (5, CAP-84)
        [0, 0, 0, 1] if addr_xdr.len() == 40 => ([0, 0, 0, 18, 0, 0, 0, 5], addr_xdr.slice(8..40)),
        _ => return MuxedAddress::from(owner),
    };

    let mut muxed_xdr = Bytes::from_slice(e, &mux_header);
    muxed_xdr.append(&Bytes::from_slice(e, &mux_id.to_be_bytes()));
    muxed_xdr.append(&payload_slice);

    MuxedAddress::from_xdr(e, &muxed_xdr).unwrap_or_else(|_| MuxedAddress::from(owner))
}

fn save_persistent<V: IntoVal<Env, Val>>(e: &Env, key: &DataKey, val: &V) {
    e.storage().persistent().set(key, val);
    e.storage()
        .persistent()
        .extend_ttl(key, INVOICE_TTL_THRESHOLD, INVOICE_TTL_EXTEND_TO);
}

fn extend_instance_ttl(e: &Env) {
    e.storage()
        .instance()
        .extend_ttl(INVOICE_TTL_THRESHOLD, INVOICE_TTL_EXTEND_TO);
}
