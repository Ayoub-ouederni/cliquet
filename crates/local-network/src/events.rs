//! Finding what contracts said, the way public nodes do it.
//! <https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getEvents>

use serde_json::{json, Value};
use soroban_env_host::xdr::{ContractEvent, ContractEventBody};

use crate::apply::Outcome;
use crate::ledger::Ledger;
use crate::rpc::{base64, invalid, Failure};

const DEFAULT_LIMIT: u64 = 100;

/// An event as a node describes it, but for the date.
fn describe(hash: &str, outcome: &Outcome, i: usize, event: &ContractEvent) -> Value {
    let ContractEventBody::V0(body) = &event.body;
    json!({
        "type": "contract",
        "ledger": outcome.ledger,
        "contractId": event.contract_id.as_ref().map(ToString::to_string).unwrap_or_default(),
        // A ledger has one transaction here. Same order as its own number.
        "id": format!("{:019}-{i:010}", (u64::from(outcome.ledger) << 32) | (1 << 12)),
        "operationIndex": 0,
        "transactionIndex": 1,
        "txHash": hash,
        "inSuccessfulContractCall": true,
        "topic": body.topics.iter().map(base64).collect::<Vec<_>>(),
        "value": base64(&body.data),
    })
}

/// Whether topics fit a pattern, where `*` is any one of them and `**`, at the
/// end, all the others.
fn fits(pattern: &[Value], topics: &[Value]) -> bool {
    match (pattern, topics) {
        ([rest], _) if rest == "**" => true,
        ([first, pattern @ ..], [topic, topics @ ..]) => {
            (first == "*" || first == topic) && fits(pattern, topics)
        }
        ([], []) => true,
        _ => false,
    }
}

/// Whether a list is missing, empty, or has something that `matches`.
fn any(list: &Value, matches: impl Fn(&Value) -> bool) -> bool {
    match list.as_array() {
        Some(list) if !list.is_empty() => list.iter().any(matches),
        _ => true,
    }
}

pub fn find(ledger: &Ledger, params: &Value) -> Result<Value, Failure> {
    let page = &params["pagination"];
    let cursor = page["cursor"].as_str();
    let start = params["startLedger"].as_u64();
    let end = params["endLedger"].as_u64().unwrap_or(u64::MAX);
    if cursor.is_none() && start.is_none() {
        return Err(invalid("expected a first ledger"));
    }
    let limit = page["limit"].as_u64().unwrap_or(DEFAULT_LIMIT) as usize;
    let wanted = |event: &Value| {
        let topics = event["topic"].as_array().expect("written above");
        let after = cursor.is_none_or(|cursor| event["id"].as_str() > Some(cursor));
        after
            && any(&params["filters"], |filter| {
                any(&filter["contractIds"], |id| *id == event["contractId"])
                    && any(&filter["topics"], |pattern| {
                        fits(pattern.as_array().map_or(&[], Vec::as_slice), topics)
                    })
            })
    };
    let mut outcomes: Vec<_> = ledger
        .transactions
        .iter()
        .filter(|(_, outcome)| {
            (start.unwrap_or_default()..end).contains(&u64::from(outcome.ledger))
        })
        .collect();
    outcomes.sort_by_key(|(_, outcome)| outcome.ledger);
    let found: Vec<Value> = outcomes
        .into_iter()
        .flat_map(|(hash, outcome)| {
            let hash = hash.to_string();
            let events = outcome.events.iter().enumerate();
            events.map(|(i, event)| describe(&hash, outcome, i, event)).collect::<Vec<_>>()
        })
        .filter(wanted)
        .take(limit)
        .collect();
    let all = format!("{:019}-{:010}", (u64::from(ledger.sequence) << 32) | 0xffff_ffff, u32::MAX);
    let cursor = match found.last() {
        Some(last) if found.len() == limit => last["id"].clone(),
        _ => json!(all),
    };
    Ok(json!({
        "events": found,
        "cursor": cursor,
        "latestLedger": ledger.sequence,
        "oldestLedger": 1,
        "latestLedgerCloseTime": ledger.now.to_string(),
        "oldestLedgerCloseTime": "0",
    }))
}
