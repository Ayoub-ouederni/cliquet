//! Taking a signed transaction and changing the ledger.

use ed25519_dalek::{Signature, VerifyingKey};
use sha2::{Digest, Sha256};
use soroban_env_host::e2e_invoke::{
    entry_size_for_rent, invoke_host_function, InvokeHostFunctionResult, TtlLedgerEntryMeta,
};
use soroban_env_host::xdr::{
    AccountId, ContractEvent, DiagnosticEvent, Hash, InvokeHostFunctionOp,
    InvokeHostFunctionResult as OpResult, LedgerEntry, LedgerEntryChange, LedgerEntryChanges,
    LedgerKey, Limits, MuxedAccount, Operation, OperationBody, OperationMetaV2, OperationResult,
    OperationResultTr, PublicKey, ReadXdr, ScVal, SequenceNumber, SorobanTransactionData,
    SorobanTransactionMetaExt, SorobanTransactionMetaV2, Transaction, TransactionEnvelope,
    TransactionExt, TransactionMeta, TransactionMetaV4, TransactionResult, TransactionResultExt,
    TransactionResultResult, TransactionSignaturePayload,
    TransactionSignaturePayloadTaggedTransaction, TransactionV1Envelope, Uint256,
};
use soroban_env_host::xdr::{
    CreateAccountOp, CreateAccountResult, ExtendFootprintTtlOp, ExtendFootprintTtlResult,
    ExtensionPoint,
};
use soroban_env_host::HostError;

use crate::ledger::{budget, xdr, Ledger};

/// Same as the real network's lowest fee for one operation.
const BASE_FEE: i64 = 100;

/// A transaction that made it into a ledger.
pub struct Outcome {
    pub envelope: TransactionEnvelope,
    pub result: TransactionResult,
    pub meta: TransactionMeta,
    pub events: Vec<ContractEvent>,
    pub diagnostics: Vec<DiagnosticEvent>,
    pub success: bool,
    pub ledger: u32,
    pub time: u64,
}

/// What one operation did.
struct Done {
    result: OperationResultTr,
    success: bool,
    return_value: Option<ScVal>,
    /// The entries a contract call wrote, before and after.
    changes: Vec<LedgerEntryChange>,
    events: Vec<ContractEvent>,
    diagnostics: Vec<DiagnosticEvent>,
}

impl Done {
    fn plain(result: OperationResultTr, success: bool) -> Done {
        let (changes, events, diagnostics) = Default::default();
        Done { result, success, return_value: None, changes, events, diagnostics }
    }
}

/// Why a transaction does not even make it into a ledger.
pub type Rejection = TransactionResultResult;

pub fn hash(tx: &Transaction) -> Hash {
    let payload = TransactionSignaturePayload {
        network_id: Hash(Ledger::network_id()),
        tagged_transaction: TransactionSignaturePayloadTaggedTransaction::Tx(tx.clone()),
    };
    Hash(Sha256::digest(xdr(&payload)).into())
}

fn account_id(account: &MuxedAccount) -> AccountId {
    let key = match account {
        MuxedAccount::Ed25519(key) => key.clone(),
        MuxedAccount::MuxedEd25519(muxed) => muxed.ed25519.clone(),
    };
    AccountId(PublicKey::PublicKeyTypeEd25519(key))
}

fn signed_by(id: &AccountId, hash: &Hash, envelope: &TransactionV1Envelope) -> bool {
    let AccountId(PublicKey::PublicKeyTypeEd25519(Uint256(key))) = id;
    let Ok(key) = VerifyingKey::from_bytes(key) else { return false };
    envelope.signatures.iter().any(|s| {
        Signature::from_slice(s.signature.0.as_slice())
            .is_ok_and(|signature| key.verify_strict(&hash.0, &signature).is_ok())
    })
}

/// Checks a transaction, closes a ledger with it, and returns its hash.
pub fn submit(ledger: &mut Ledger, envelope: TransactionEnvelope) -> Result<Hash, Rejection> {
    let TransactionEnvelope::Tx(v1) = &envelope else {
        return Err(TransactionResultResult::TxNotSupported);
    };
    let tx = v1.tx.clone();
    let hash = hash(&tx);
    if ledger.transactions.contains_key(&hash) {
        return Ok(hash);
    }
    let source = account_id(&tx.source_account);
    let mut account = ledger.account(&source).ok_or(TransactionResultResult::TxNoAccount)?;
    if tx.seq_num.0 != account.seq_num.0 + 1 {
        return Err(TransactionResultResult::TxBadSeq);
    }
    let owners = tx.operations.iter().filter_map(|o| o.source_account.as_ref()).map(account_id);
    if !std::iter::once(source).chain(owners).all(|id| signed_by(&id, &hash, v1)) {
        return Err(TransactionResultResult::TxBadAuth);
    }

    // The real network gives back what was set aside and not used. This one
    // keeps it, so the fees it reports are a little high.
    let resource_fee = match &tx.ext {
        TransactionExt::V1(data) => data.resource_fee,
        TransactionExt::V0 => 0,
    };
    let fee = resource_fee + BASE_FEE * tx.operations.len() as i64;
    if i64::from(tx.fee) < fee {
        return Err(TransactionResultResult::TxInsufficientFee);
    }
    if account.balance < fee {
        return Err(TransactionResultResult::TxInsufficientBalance);
    }
    if matches!(&tx.ext, TransactionExt::V1(data) if !within_limits(ledger, data)) {
        return Err(TransactionResultResult::TxSorobanInvalid);
    }

    ledger.sequence += 1;
    account.balance -= fee;
    account.seq_num = SequenceNumber(tx.seq_num.0);
    ledger.set_account(account);

    let mut results = vec![];
    let mut success = true;
    let mut return_value = None;
    let mut events = vec![];
    let mut diagnostics = vec![];
    let mut operations = vec![];
    for operation in tx.operations.iter() {
        let done = match apply(ledger, &tx, operation, &hash) {
            Some(done) => done,
            None => return Err(TransactionResultResult::TxNotSupported),
        };
        success &= done.success;
        return_value = done.return_value;
        diagnostics = done.diagnostics;
        results.push(OperationResult::OpInner(done.result));
        events.extend(done.events.iter().cloned());
        operations.push(OperationMetaV2 {
            ext: ExtensionPoint::V0,
            changes: LedgerEntryChanges(done.changes.try_into().expect("a list")),
            events: done.events.try_into().expect("a list"),
        });
    }

    let results = results.try_into().expect("as many as there are operations");
    let result = TransactionResult {
        fee_charged: fee,
        result: match success {
            true => TransactionResultResult::TxSuccess(results),
            false => TransactionResultResult::TxFailed(results),
        },
        ext: TransactionResultExt::V0,
    };
    let meta = TransactionMeta::V4(TransactionMetaV4 {
        ext: ExtensionPoint::V0,
        tx_changes_before: Default::default(),
        operations: operations.try_into().expect("as many as there are operations"),
        tx_changes_after: Default::default(),
        soroban_meta: Some(SorobanTransactionMetaV2 {
            ext: SorobanTransactionMetaExt::V0,
            return_value,
        }),
        events: Default::default(),
        diagnostic_events: Default::default(),
    });
    let (time, sequence) = (ledger.now, ledger.sequence);
    let outcome =
        Outcome { envelope, result, meta, events, diagnostics, success, ledger: sequence, time };
    ledger.transactions.insert(hash.clone(), outcome);
    Ok(hash)
}

/// Whether a transaction asks for no more than one may use.
fn within_limits(ledger: &Ledger, data: &SorobanTransactionData) -> bool {
    let (limits, asked) = (&ledger.limits, &data.resources);
    i64::from(asked.instructions) <= ledger.config.tx_max_instructions
        && asked.disk_read_bytes <= limits.tx_max_disk_read_bytes
        && asked.write_bytes <= limits.tx_max_write_bytes
        && asked.footprint.read_write.len() <= limits.tx_max_write_ledger_entries as usize
}

/// Returns `None` for operations this network does not handle.
fn apply(ledger: &Ledger, tx: &Transaction, operation: &Operation, hash: &Hash) -> Option<Done> {
    let source = account_id(operation.source_account.as_ref().unwrap_or(&tx.source_account));
    match (&operation.body, &tx.ext) {
        (OperationBody::CreateAccount(op), _) => Some(create_account(ledger, &source, op)),
        (OperationBody::ExtendFootprintTtl(op), TransactionExt::V1(data)) => {
            Some(extend(ledger, op, data))
        }
        (OperationBody::InvokeHostFunction(op), TransactionExt::V1(data)) => {
            let mut diagnostics = vec![];
            let invoked = invoke(ledger, &source, op, data, hash, &mut diagnostics);
            let within = |done: &InvokeHostFunctionResult| {
                let new = done.ledger_changes.iter().filter_map(|c| c.encoded_new_value.as_ref());
                new.map(Vec::len).sum::<usize>() <= data.resources.write_bytes as usize
            };
            let mut changes = vec![];
            let mut events = vec![];
            let value = invoked.ok().filter(within).and_then(|done| {
                let value = done.encoded_invoke_result.as_ref().ok()?;
                let value = ScVal::from_xdr(value, Limits::none()).ok()?;
                changes = commit(ledger, &done);
                let read = |event| ContractEvent::from_xdr(event, Limits::none());
                events = done.encoded_contract_events.iter().flat_map(read).collect();
                Some(value)
            });
            let result = match &value {
                Some(value) => OpResult::Success(Hash(Sha256::digest(xdr(value)).into())),
                None => OpResult::Trapped,
            };
            Some(Done {
                result: OperationResultTr::InvokeHostFunction(result),
                success: value.is_some(),
                return_value: value,
                changes,
                events,
                diagnostics,
            })
        }
        _ => None,
    }
}

fn create_account(ledger: &Ledger, source: &AccountId, op: &CreateAccountOp) -> Done {
    let payer = ledger.account(source).filter(|a| a.balance > op.starting_balance);
    let result = match payer {
        None => CreateAccountResult::Underfunded,
        Some(mut payer) => match ledger.create_account(op.destination.clone(), op.starting_balance)
        {
            false => CreateAccountResult::AlreadyExist,
            true => {
                payer.balance -= op.starting_balance;
                ledger.set_account(payer);
                CreateAccountResult::Success
            }
        },
    };
    let success = result == CreateAccountResult::Success;
    Done::plain(OperationResultTr::CreateAccount(result), success)
}

fn extend(ledger: &Ledger, op: &ExtendFootprintTtlOp, data: &SorobanTransactionData) -> Done {
    for key in data.resources.footprint.read_only.iter() {
        ledger.entries.live_until(key, ledger.sequence + op.extend_to);
    }
    let result = ExtendFootprintTtlResult::Success;
    Done::plain(OperationResultTr::ExtendFootprintTtl(result), true)
}

fn invoke(
    ledger: &Ledger,
    source: &AccountId,
    op: &InvokeHostFunctionOp,
    data: &SorobanTransactionData,
    hash: &Hash,
    diagnostics: &mut Vec<DiagnosticEvent>,
) -> Result<InvokeHostFunctionResult, HostError> {
    let config = &ledger.config;
    let limit = u64::from(data.resources.instructions).min(config.tx_max_instructions as u64);

    let footprint = &data.resources.footprint;
    let sizes = budget(config, u64::MAX, u64::MAX);
    let entries = footprint
        .read_only
        .iter()
        .chain(footprint.read_write.iter())
        .map(|key| {
            let Some((entry, live_until)) = ledger.entries.get(key) else {
                return Ok((None, None));
            };
            let bytes = xdr(&*entry);
            let size = entry_size_for_rent(&sizes, &entry, bytes.len() as u32)?;
            let ttl = live_until.map(|live_until_ledger| TtlLedgerEntryMeta {
                live_until_ledger,
                entry_size_for_rent: size,
            });
            Ok((Some(bytes), ttl))
        })
        .collect::<Result<Vec<_>, HostError>>()?;

    invoke_host_function(
        &budget(config, limit, config.tx_memory_limit.into()),
        true,
        xdr(&op.host_function),
        xdr(&data.resources),
        &[],
        xdr(source),
        op.auth.iter().map(xdr).collect::<Vec<_>>().into_iter(),
        ledger.info(),
        entries.into_iter(),
        Sha256::digest(hash.0).to_vec(),
        diagnostics,
        None,
        Some(ledger.modules()),
    )
}

/// Writes what a successful call changed, and says what was there before.
fn commit(ledger: &Ledger, done: &InvokeHostFunctionResult) -> Vec<LedgerEntryChange> {
    let mut changes = vec![];
    for change in &done.ledger_changes {
        let key = LedgerKey::from_xdr(&change.encoded_key, Limits::none()).expect("a key");
        let live_until = change.ttl_change.as_ref().map(|ttl| ttl.new_live_until_ledger);
        if change.read_only {
            if let Some(live_until) = live_until {
                ledger.entries.live_until(&key, live_until);
            }
            continue;
        }
        let before = ledger.entries.get(&key).map(|(entry, _)| (*entry).clone());
        let existed = before.is_some();
        changes.extend(before.map(LedgerEntryChange::State));
        match &change.encoded_new_value {
            Some(value) => {
                let entry = LedgerEntry::from_xdr(value, Limits::none()).expect("an entry");
                ledger
                    .write(entry.clone(), live_until)
                    .expect("the engine checked this code before storing it");
                changes.push(match existed {
                    true => LedgerEntryChange::Updated(entry),
                    false => LedgerEntryChange::Created(entry),
                });
            }
            None => {
                ledger.entries.remove(&key);
                if existed {
                    changes.push(LedgerEntryChange::Removed(key));
                }
            }
        }
    }
    changes
}
