//! Data types, storage keys, errors, constants, and events for
//! [`crate::InvoiceRouter`].

use soroban_sdk::{contracterror, contractevent, contracttype, Address, BytesN, String};

// ################## CONSTANTS ##################

/// Approximate ledgers in 24 hours (~5s per ledger).
pub const DAY_IN_LEDGERS: u32 = 17_280;

/// Persistent & instance TTL extension target (~30 days).
pub const INVOICE_TTL_EXTEND_TO: u32 = 30 * DAY_IN_LEDGERS;

/// Persistent & instance TTL bump threshold (~29 days).
pub const INVOICE_TTL_THRESHOLD: u32 = INVOICE_TTL_EXTEND_TO - DAY_IN_LEDGERS;

/// First monotonically allocated non-zero invoice / CAP-84 muxed ID.
pub const FIRST_INVOICE_ID: u64 = 1001;

/// Maximum byte length of an invoice `label`.
pub const MAX_LABEL_LEN: u32 = 64;

/// Maximum byte length of an invoice `memo_note`.
pub const MAX_MEMO_NOTE_LEN: u32 = 128;

/// Maximum number of recent invoice IDs retained in an owner's FIFO index list.
pub const MAX_OWNER_INVOICES: u32 = 200;

// ################## STORAGE KEYS ##################

/// Storage keys used by [`crate::InvoiceRouter`].
///
/// NOTE: Multiplexed addresses (`MuxedAddress`) are NEVER used as storage keys
/// in accordance with CAP-84 / Soroban host rules.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DataKey {
    /// Monotonic invoice ID counter stored in instance storage (starts at `1001`).
    NextInvoiceId,
    /// Persistent [`Invoice`] record keyed by `invoice_id`.
    Invoice(u64),
    /// Persistent [`InvoiceReceipt`] record keyed by `invoice_id`.
    Receipt(u64),
    /// Persistent FIFO index (max 200) of invoice IDs owned by `owner`.
    OwnerInvoices(Address),
    /// Persistent replay-protection record for settled direct-transfer `tx_hash_ref`s.
    SettledTx(BytesN<32>),
}

// ################## DOMAIN TYPES ##################

/// Lifecycle state of an on-chain invoice.
#[contracttype]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InvoiceStatus {
    Open,
    Paid,
    Cancelled,
}

/// On-chain invoice record stored in persistent storage.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Invoice {
    pub id: u64,
    pub owner: Address,
    pub label: String,
    pub asset: Address,
    pub expected_amount: i128,
    pub paid_amount: i128,
    pub status: InvoiceStatus,
    pub created_ledger: u32,
    pub created_ts: u64,
    pub expires_at: u64,
    pub payer: Option<Address>,
    pub paid_ledger: Option<u32>,
    pub memo_note: String,
}

/// Immutable settlement receipt created when an invoice is paid atomically via
/// `pay_invoice` or reconciled via `record_muxed_settlement`.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InvoiceReceipt {
    pub invoice_id: u64,
    pub payer: Address,
    pub recipient: Address,
    pub asset: Address,
    pub amount: i128,
    pub ledger: u32,
    pub timestamp: u64,
    pub tx_ref: Option<BytesN<32>>,
}

// ################## ERRORS ##################

/// Typed contract errors returned by [`crate::InvoiceRouter`].
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum InvoiceError {
    /// Expected invoice amount must be strictly greater than zero.
    InvalidAmount = 5001,
    /// Invoice label must be non-empty and at most 64 bytes.
    InvalidLabel = 5002,
    /// Invoice memo_note must be at most 128 bytes.
    InvalidMemoNote = 5003,
    /// Expiry timestamp must be `0` (no expiry) or strictly greater than current ledger timestamp.
    InvalidExpiry = 5004,
    /// Invoice ID does not exist.
    InvoiceNotFound = 5005,
    /// Invoice is not `Open` (already `Paid` or `Cancelled`).
    InvoiceNotOpen = 5006,
    /// Current ledger timestamp is at or past `expires_at`.
    InvoiceExpired = 5007,
    /// Payment amount is `<= 0` or strictly less than `expected_amount`.
    InsufficientPayment = 5008,
    /// Caller does not match `invoice.owner`.
    UnauthorizedOwner = 5009,
    /// Direct-transfer `tx_hash_ref` has already been settled for an invoice.
    TxAlreadySettled = 5010,
    /// Direct-transfer `tx_hash_ref` cannot be all-zero bytes.
    InvalidTxRef = 5011,
    /// Monotonic invoice ID counter overflowed `u64::MAX`.
    InvoiceIdOverflow = 5012,
}

// ################## EVENTS ##################

/// Emitted when a new invoice is registered.
#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InvoiceCreated {
    #[topic]
    pub invoice_id: u64,
    #[topic]
    pub owner: Address,
    pub asset: Address,
    pub expected_amount: i128,
    pub label: String,
    pub expires_at: u64,
    pub created_ledger: u32,
    pub created_ts: u64,
}

/// Emitted when an invoice is paid atomically via `pay_invoice` (after SAC
/// CAP-84 muxed transfer succeeds).
#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InvoicePaid {
    #[topic]
    pub invoice_id: u64,
    #[topic]
    pub owner: Address,
    #[topic]
    pub payer: Address,
    pub asset: Address,
    pub amount: i128,
    pub muxed_id: u64,
    pub ledger: u32,
    pub timestamp: u64,
}

/// Emitted when a direct CAP-84 `W...` (or `M...`) SAC transfer is reconciled
/// on-chain by the invoice owner.
#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InvoiceReconciled {
    #[topic]
    pub invoice_id: u64,
    #[topic]
    pub owner: Address,
    #[topic]
    pub payer: Address,
    pub asset: Address,
    pub amount: i128,
    pub tx_hash_ref: BytesN<32>,
    pub ledger: u32,
    pub timestamp: u64,
}

/// Emitted when an `Open` invoice is cancelled by its owner.
#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InvoiceCancelled {
    #[topic]
    pub invoice_id: u64,
    #[topic]
    pub owner: Address,
    pub ledger: u32,
    pub timestamp: u64,
}
