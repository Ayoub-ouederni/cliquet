//! The JSON-RPC calls of a public node that the demo uses.
//! <https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods>

use std::rc::Rc;

use serde_json::{json, Value};
use soroban_env_host::e2e_invoke::RecordingInvocationAuthMode;
use soroban_env_host::xdr::{
    AccountId, Hash, HostFunction, InvokeHostFunctionOp, LedgerKey, Limits, MuxedAccount,
    OperationBody, PublicKey, ReadXdr, SorobanTransactionData, TransactionEnvelope, TransactionExt,
    TransactionResult, TransactionResultExt, WriteXdr,
};
use soroban_simulation::simulation::{
    simulate_extend_ttl_op, simulate_invoke_host_function_op, InvokeHostFunctionSimulationResult,
    SimulationAdjustmentConfig,
};

use crate::ledger::Ledger;
use crate::{apply, copy, events, PASSPHRASE};

/// What the faucet gives: 10 000 XLM, like the public one.
const GIFT: i64 = 100_000_000_000;

pub struct Failure(pub i64, pub String);

pub fn invalid(what: impl ToString) -> Failure {
    Failure(-32602, what.to_string())
}

pub fn base64(value: &impl WriteXdr) -> String {
    value.to_xdr_base64(Limits::none()).expect("values built here can be written")
}

pub fn parse<T: ReadXdr>(value: &Value) -> Result<T, Failure> {
    let text = value.as_str().ok_or_else(|| invalid("expected base64 text"))?;
    T::from_xdr_base64(text, Limits::none()).map_err(invalid)
}

pub fn answer(ledger: &mut Ledger, request: &[u8]) -> Value {
    let request: Value = match serde_json::from_slice(request) {
        Ok(request) => request,
        Err(e) => {
            return json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32700, "message": e.to_string() } })
        }
    };
    let params = &request["params"];
    let result = match request["method"].as_str().unwrap_or_default() {
        "getHealth" => Ok(health(ledger)),
        "getNetwork" => Ok(
            json!({ "passphrase": PASSPHRASE, "protocolVersion": ledger.info().protocol_version }),
        ),
        "getLatestLedger" => Ok(json!({
            "id": "0".repeat(64),
            "protocolVersion": ledger.info().protocol_version,
            "sequence": ledger.sequence,
        })),
        "getLedgerEntries" => entries(ledger, params),
        "simulateTransaction" => simulate(ledger, params),
        "sendTransaction" => send(ledger, params),
        "getTransaction" => transaction(ledger, params),
        "getEvents" => events::find(ledger, params),
        "setLedgerEntries" => copy::set(ledger, params),
        "playTransaction" => copy::play(ledger, params),
        "friendbot" => fund(ledger, params),
        other => Err(Failure(-32601, format!("this network has no {other}"))),
    };
    let id = &request["id"];
    match result {
        Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
        Err(Failure(code, message)) => {
            json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
        }
    }
}

fn health(ledger: &Ledger) -> Value {
    json!({
        "status": "healthy",
        "latestLedger": ledger.sequence,
        "oldestLedger": 1,
        "ledgerRetentionWindow": u32::MAX,
    })
}

fn entries(ledger: &Ledger, params: &Value) -> Result<Value, Failure> {
    let keys = params["keys"].as_array().ok_or_else(|| invalid("expected keys"))?;
    let mut found = vec![];
    for key in keys {
        let Some((entry, live_until)) = ledger.entries.get(&parse::<LedgerKey>(key)?) else {
            continue;
        };
        found.push(json!({
            "key": key,
            "xdr": base64(&entry.data),
            "lastModifiedLedgerSeq": entry.last_modified_ledger_seq,
            "liveUntilLedgerSeq": live_until,
        }));
    }
    Ok(json!({ "entries": found, "latestLedger": ledger.sequence }))
}

/// The only operation of a transaction, who sends it, and what comes with it.
pub fn operation(params: &Value) -> Result<(OperationBody, AccountId, TransactionExt), Failure> {
    let envelope: TransactionEnvelope = parse(&params["transaction"])?;
    let TransactionEnvelope::Tx(envelope) = envelope else { return Err(invalid("old format")) };
    let [operation] = envelope.tx.operations.as_slice() else {
        return Err(invalid("contract transactions have one operation"));
    };
    let MuxedAccount::Ed25519(source) = envelope.tx.source_account else {
        return Err(invalid("muxed accounts are not handled"));
    };
    let source = AccountId(PublicKey::PublicKeyTypeEd25519(source));
    Ok((operation.body.clone(), source, envelope.tx.ext))
}

/// Runs a contract call on the current ledger, without changing it.
pub fn run(
    ledger: &Ledger,
    host_function: HostFunction,
    source: &AccountId,
    auth_mode: RecordingInvocationAuthMode,
) -> Result<InvokeHostFunctionSimulationResult, Failure> {
    let entries: Rc<_> = ledger.entries.clone();
    simulate_invoke_host_function_op(
        entries,
        &ledger.config,
        &SimulationAdjustmentConfig::default_adjustment(),
        &ledger.info(),
        host_function,
        auth_mode,
        source,
        [0; 32],
        true,
    )
    .map_err(|e| Failure(-32603, format!("{e:#}")))
}

fn simulate(ledger: &Ledger, params: &Value) -> Result<Value, Failure> {
    let (body, source, ext) = operation(params)?;
    let adjust = SimulationAdjustmentConfig::default_adjustment();
    let base = json!({ "latestLedger": ledger.sequence });

    match (&body, &ext) {
        (OperationBody::InvokeHostFunction(op), _) => {
            let InvokeHostFunctionOp { host_function, auth } = op.clone();
            let auth_mode = match auth.is_empty() {
                true => RecordingInvocationAuthMode::recording(true, false),
                false => RecordingInvocationAuthMode::Enforcing(auth.into()),
            };
            let run = run(ledger, host_function, &source, auth_mode)?;
            let events: Vec<String> = run.diagnostic_events.iter().map(base64).collect();
            Ok(match (&run.invoke_result, &run.transaction_data) {
                (Ok(value), Some(data)) => merge(
                    base,
                    json!({
                        "events": events,
                        "results": [{
                            "xdr": base64(value),
                            "auth": run.auth.iter().map(base64).collect::<Vec<_>>(),
                        }],
                        "transactionData": base64(data),
                        "minResourceFee": data.resource_fee.to_string(),
                    }),
                ),
                (Ok(_), None) => {
                    merge(base, json!({ "events": events, "error": "over the network's limits" }))
                }
                (Err(e), _) => merge(base, json!({ "events": events, "error": format!("{e:?}") })),
            })
        }
        (OperationBody::ExtendFootprintTtl(op), TransactionExt::V1(data)) => {
            let keys = data.resources.footprint.read_only.as_slice();
            let (entries, info) = (&*ledger.entries, ledger.info());
            let run =
                simulate_extend_ttl_op(entries, &ledger.config, &adjust, &info, keys, op.extend_to)
                    .map_err(|e| Failure(-32603, format!("{e:#}")))?;
            let data: SorobanTransactionData = run.transaction_data;
            Ok(merge(
                base,
                json!({
                    "transactionData": base64(&data),
                    "minResourceFee": data.resource_fee.to_string(),
                }),
            ))
        }
        _ => Err(invalid("this operation cannot be simulated")),
    }
}

pub fn merge(mut into: Value, from: Value) -> Value {
    if let (Value::Object(into), Value::Object(from)) = (&mut into, from) {
        into.extend(from);
    }
    into
}

fn send(ledger: &mut Ledger, params: &Value) -> Result<Value, Failure> {
    let envelope: TransactionEnvelope = parse(&params["transaction"])?;
    let hash = match &envelope {
        TransactionEnvelope::Tx(v1) => apply::hash(&v1.tx),
        _ => return Err(invalid("old format")),
    };
    let submitted = apply::submit(ledger, envelope);
    let base = json!({
        "hash": hash.to_string(),
        "latestLedger": ledger.sequence,
        "latestLedgerCloseTime": ledger.now.to_string(),
    });
    Ok(match submitted {
        Ok(_) => merge(base, json!({ "status": "PENDING" })),
        Err(result) => {
            let result =
                TransactionResult { fee_charged: 0, result, ext: TransactionResultExt::V0 };
            merge(base, json!({ "status": "ERROR", "errorResultXdr": base64(&result) }))
        }
    })
}

fn transaction(ledger: &Ledger, params: &Value) -> Result<Value, Failure> {
    let hash: Hash =
        params["hash"].as_str().and_then(|h| h.parse().ok()).ok_or_else(|| invalid("bad hash"))?;
    let base = json!({
        "txHash": hash.to_string(),
        "latestLedger": ledger.sequence,
        "latestLedgerCloseTime": ledger.now.to_string(),
        "oldestLedger": 1,
        "oldestLedgerCloseTime": "0",
    });
    let Some(outcome) = ledger.transactions.get(&hash) else {
        return Ok(merge(base, json!({ "status": "NOT_FOUND" })));
    };
    Ok(merge(
        base,
        json!({
            "status": if outcome.success { "SUCCESS" } else { "FAILED" },
            "ledger": outcome.ledger,
            "createdAt": outcome.time.to_string(),
            "applicationOrder": 1,
            "feeBump": false,
            "envelopeXdr": base64(&outcome.envelope),
            "resultXdr": base64(&outcome.result),
            "resultMetaXdr": base64(&outcome.meta),
            "diagnosticEventsXdr": outcome.diagnostics.iter().map(base64).collect::<Vec<_>>(),
            "events": {
                "transactionEventsXdr": [],
                "contractEventsXdr": [outcome.events.iter().map(base64).collect::<Vec<_>>()],
            },
        }),
    ))
}

fn fund(ledger: &mut Ledger, params: &Value) -> Result<Value, Failure> {
    let id: AccountId = params["address"]
        .as_str()
        .and_then(|a| a.parse().ok())
        .ok_or_else(|| invalid("expected an account address"))?;
    ledger.sequence += 1;
    match ledger.create_account(id, GIFT) {
        true => Ok(json!({ "ledger": ledger.sequence })),
        false => Err(invalid("this account already has its money")),
    }
}
