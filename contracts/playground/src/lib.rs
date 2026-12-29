//! Sets up a small bank of its own for everyone who tries the demo.
//!
//! Each visitor gets a fleet and vaults nobody else can touch, in one
//! transaction. This contract keeps no power over any of it.

#![no_std]

use soroban_sdk::{
    contract, contractimpl, contracttype, Address, Bytes, BytesN, ContractExecutable,
    ContractExecutableRef, Env, String, Vec,
};

mod cliquet {
    soroban_sdk::contractimport!(file = "../../artifacts/cliquet.wasm");
}
mod vault {
    soroban_sdk::contractimport!(file = "../../artifacts/demo_vault.wasm");
}

#[contracttype]
#[derive(Clone)]
pub struct Bank {
    pub tag: String,
    pub vaults: Vec<Address>,
}

#[contract]
pub struct Playground;

#[contractimpl]
impl Playground {
    /// Opens a fleet for `team`, deploys `vaults` vaults in it, and has
    /// `customer` deposit the same amount in each.
    #[allow(clippy::too_many_arguments)]
    pub fn create_bank(
        env: Env,
        cliquet: Address,
        team: Address,
        customer: Address,
        name: String,
        vault_code: Bytes,
        config: cliquet::Config,
        token: Address,
        vaults: u32,
        deposit: i128,
    ) -> Bank {
        team.require_auth();
        if customer != team {
            customer.require_auth();
        }
        let tag = cliquet::Client::new(&env, &cliquet).open(&team, &name, &vault_code, &config);
        let reference = ContractExecutableRef { owner: cliquet, tag: tag.clone() };
        let mut bank = Bank { tag, vaults: Vec::new(&env) };
        for i in 0..vaults {
            let mut seed = bank.tag.to_bytes();
            seed.extend_from_array(&i.to_be_bytes());
            let salt: BytesN<32> = env.crypto().sha256(&seed).into();
            let vault = env.deployer().with_current_contract(salt).deploy_contract(
                ContractExecutable::ExternalRef(reference.clone()),
                (team.clone(), token.clone()),
            );
            vault::Client::new(&env, &vault).deposit(&customer, &deposit);
            bank.vaults.push_back(vault);
        }
        bank
    }
}
