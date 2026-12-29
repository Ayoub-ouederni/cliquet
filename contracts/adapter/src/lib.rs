//! The code a live contract runs for an instant while it joins a fleet.
//!
//! A contract that was deployed without Cliquet in mind can only change its
//! own code to a Wasm hash, through its `upgrade` function. This adapter is
//! that Wasm: its single function swaps the hash for the fleet's executable
//! reference. `Cliquet::adopt` does both in one transaction, so the adapter is
//! never left in place, and the contract ends up on the exact code it had.
//!
//! The compiled file is a template. Cliquet writes its own address over
//! [`OWNER`] before installing it.

#![no_std]

use soroban_sdk::{
    contract, contractimpl, Address, ContractExecutable, ContractExecutableRef, Env, String,
};

/// Same length as a contract address. Cliquet looks for these exact bytes.
const OWNER: &str = "THE-ADDRESS-OF-THE-CLIQUET-CONTRACT-IS-WRITTEN-OVER-THIS";

#[contract]
pub struct Adapter;

#[contractimpl]
impl Adapter {
    /// Only the Cliquet contract itself can call this.
    pub fn join_fleet(env: Env, tag: String) {
        let owner = Address::from_str(&env, OWNER);
        owner.require_auth();
        let reference = ContractExecutableRef { owner, tag };
        env.deployer().update_current_contract(ContractExecutable::ExternalRef(reference));
    }
}
