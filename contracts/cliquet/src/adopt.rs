//! Bringing a contract that is already live into a fleet, without changing a
//! byte of its code.

use soroban_sdk::{
    vec, Address, Bytes, BytesN, Env, Executable, IntoVal, String, Symbol, Val, Vec,
};

use crate::{events, fleet, Error};

const TEMPLATE: &[u8] = include_bytes!("../../../artifacts/cliquet_adapter.wasm");
const PLACEHOLDER: &[u8; 56] = b"THE-ADDRESS-OF-THE-CLIQUET-CONTRACT-IS-WRITTEN-OVER-THIS";
const OWNER_AT: usize = find(TEMPLATE, PLACEHOLDER);

pub fn adopt(
    env: &Env,
    tag: String,
    member: Address,
    operator: Address,
    upgrade: Symbol,
    more_args: Vec<Val>,
) -> Result<(), Error> {
    operator.require_auth();
    let fleet = fleet::load(env, &tag)?;
    let live = fleet::live_code(env, &tag)?;

    // The contract must already run the fleet's code, as it was before any
    // guard. Otherwise its storage could be read by code it was not made for.
    let original = fleet.guards.first().map_or(live.clone(), |g| g.before);
    if member.executable() != Some(Executable::Wasm(original)) {
        return Err(Error::DifferentCode);
    }

    let adapter: BytesN<32> = env.deployer().upload_contract_wasm(adapter(env));
    let mut args = vec![env, adapter.into_val(env)];
    args.append(&more_args);
    env.invoke_contract::<Val>(&member, &upgrade, args);
    env.invoke_contract::<()>(
        &member,
        &Symbol::new(env, "join_fleet"),
        vec![env, tag.clone().into_val(env)],
    );
    if member.executable() != Some(Executable::Wasm(live)) {
        return Err(Error::NotInFleet);
    }

    fleet::keep_alive(env, &tag, &fleet, Some(&member));
    events::Adopted { tag, member }.publish(env);
    Ok(())
}

/// The adapter that can only ever lead to this contract's fleets.
fn adapter(env: &Env) -> Bytes {
    let mut code = Bytes::from_slice(env, &TEMPLATE[..OWNER_AT]);
    code.append(&env.current_contract_address().to_string().to_bytes());
    code.extend_from_slice(&TEMPLATE[OWNER_AT + PLACEHOLDER.len()..]);
    code
}

/// Position of `needle`, which must appear exactly once. Checked at build time.
const fn find(haystack: &[u8], needle: &[u8]) -> usize {
    let mut found = None;
    let mut at = 0;
    while at + needle.len() <= haystack.len() {
        let mut i = 0;
        while i < needle.len() && haystack[at + i] == needle[i] {
            i += 1;
        }
        if i == needle.len() {
            assert!(found.is_none(), "the placeholder appears twice");
            found = Some(at);
        }
        at += 1;
    }
    found.expect("the placeholder is missing")
}
