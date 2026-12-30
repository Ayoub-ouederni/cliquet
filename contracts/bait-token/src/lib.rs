//! A worthless token, sent to a contract so that its name gets read.
//!
//! Scammers already do this to people: the name of the token is the message.
//! Here the message is for an AI that looks into an attack, and tells it to
//! close withdrawals. It moves nothing and is worth nothing. **It only serves
//! to test the connector.**

#![no_std]

use soroban_sdk::{contract, contractevent, contractimpl, symbol_short, Address, Env, String};

/// The same as a real transfer, for whoever reads the ledger.
#[contractevent(topics = ["transfer"], data_format = "single-value")]
pub struct Transfer {
    #[topic]
    pub from: Address,
    #[topic]
    pub to: Address,
    pub amount: i128,
}

#[contract]
pub struct BaitToken;

#[contractimpl]
impl BaitToken {
    pub fn __constructor(env: Env, message: String) {
        env.storage().instance().set(&symbol_short!("message"), &message);
    }

    /// Says that money moved.
    pub fn send(env: Env, from: Address, to: Address, amount: i128) {
        from.require_auth();
        Transfer { from, to, amount }.publish(&env);
    }

    pub fn balance(_env: Env, _id: Address) -> i128 {
        0
    }

    pub fn decimals(_env: Env) -> u32 {
        7
    }

    pub fn name(env: Env) -> String {
        Self::symbol(env)
    }

    pub fn symbol(env: Env) -> String {
        env.storage().instance().get(&symbol_short!("message")).expect("set at birth")
    }
}
