//! Copying entries from another network, and playing calls on the copy as if
//! everyone had signed. No public node answers these calls. They only change
//! the memory of this module.

use serde_json::{json, Value};
use soroban_env_host::e2e_invoke::RecordingInvocationAuthMode;
use soroban_env_host::xdr::{InvokeHostFunctionOp, LedgerEntryData, LedgerKey, OperationBody};

use crate::ledger::{entry, Ledger};
use crate::rpc::{base64, invalid, merge, operation, parse, run, Failure};

/// How long copies live, in ledgers: 60 days. The real date stays behind.
const LIFETIME: u32 = 60 * 17_280;

fn live_until(ledger: &Ledger, data: &LedgerEntryData) -> Option<u32> {
    match data {
        LedgerEntryData::ContractData(_) | LedgerEntryData::ContractCode(_) => {
            Some(ledger.sequence.saturating_add(LIFETIME))
        }
        _ => None,
    }
}

/// Moves to a ledger number, if there is one in the request.
fn go_to(ledger: &mut Ledger, params: &Value) -> Result<(), Failure> {
    if let Some(sequence) = params.get("ledger") {
        let sequence = sequence.as_u64().and_then(|n| u32::try_from(n).ok());
        ledger.sequence = sequence.ok_or_else(|| invalid("expected a ledger number"))?;
    }
    Ok(())
}

/// Puts entries in, as `xdr`, or takes them out if there is none.
pub fn set(ledger: &mut Ledger, params: &Value) -> Result<Value, Failure> {
    go_to(ledger, params)?;
    let entries = params["entries"].as_array().ok_or_else(|| invalid("expected entries"))?;
    for given in entries {
        if given["xdr"].is_null() {
            ledger.entries.remove(&parse::<LedgerKey>(&given["key"])?);
            continue;
        }
        let data: LedgerEntryData = parse(&given["xdr"])?;
        let live_until = live_until(ledger, &data);
        ledger.write(entry(data), live_until).map_err(|e| invalid(format!("{e:?}")))?;
    }
    Ok(json!({ "latestLedger": ledger.sequence }))
}

/// Runs a call and keeps what it changed. Nobody needs to have signed. The
/// answer also lists the entries the call looked for and did not find: they may
/// exist where the copy comes from.
pub fn play(ledger: &mut Ledger, params: &Value) -> Result<Value, Failure> {
    go_to(ledger, params)?;
    let (body, source, _) = operation(params)?;
    let OperationBody::InvokeHostFunction(InvokeHostFunctionOp { host_function, .. }) = body else {
        return Err(invalid("only contract calls can be played"));
    };
    ledger.entries.take_missing();
    let done =
        run(ledger, host_function, &source, RecordingInvocationAuthMode::recording(false, false))?;
    let missing: Vec<String> = ledger.entries.take_missing().iter().map(base64).collect();
    let base = json!({
        "latestLedger": ledger.sequence,
        "missing": missing,
        "events": done.contract_events.iter().map(base64).collect::<Vec<_>>(),
        "diagnosticEventsXdr": done.diagnostic_events.iter().map(base64).collect::<Vec<_>>(),
    });
    let value = match &done.invoke_result {
        Err(e) => return Ok(merge(base, json!({ "error": format!("{e:?}") }))),
        Ok(value) => value,
    };
    if params["keep"].as_bool() == Some(true) {
        for diff in done.modified_entries {
            match (diff.state_before, diff.state_after) {
                (_, Some(after)) => {
                    let live_until = live_until(ledger, &after.data);
                    ledger.write(after, live_until).map_err(|e| invalid(format!("{e:?}")))?;
                }
                (Some(before), None) => ledger.entries.remove(&before.to_key()),
                (None, None) => {}
            }
        }
    }
    Ok(merge(base, json!({ "result": base64(value) })))
}
