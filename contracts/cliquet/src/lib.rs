//! Cliquet: emergency patches that can only say no.
//!
//! A *fleet* is a set of contracts that all run the code named by one
//! executable reference (CAP-85) owned by this contract. During an attack, a
//! guardian closes or caps functions of the whole fleet in one transaction.
//! The guardian never supplies code: this contract takes the code that is
//! live, adds a guard that can only refuse, installs the result and points the
//! fleet at it.
//!
//! This contract has no administrator and cannot be upgraded.

#![no_std]

mod code;
mod emergency;
mod error;
mod events;
mod fleet;
mod types;

pub use error::Error;
pub use types::{Config, Door, Fleet, Guard, Rule};

use soroban_sdk::{contract, contractimpl, Address, Bytes, BytesN, Env, String, Vec};

#[contract]
pub struct Cliquet;

#[contractimpl]
impl Cliquet {
    /// Opens a fleet running `code`, which must already be installed on the
    /// network, and returns its tag: `<creator>/<name>`.
    ///
    /// Contracts join by being deployed with, or updated to, the executable
    /// reference `(this contract, tag)`.
    pub fn open(
        env: Env,
        creator: Address,
        name: String,
        code: Bytes,
        config: Config,
    ) -> Result<String, Error> {
        fleet::open(&env, creator, name, code, config)
    }

    /// Applies `rule` to `doors` on every contract of the fleet, at once.
    /// Returns the hash of the patched code.
    ///
    /// `code` is the live code of the fleet. Anyone can read it from the
    /// ledger, and its hash is checked, so a guardian cannot slip in anything
    /// else. `witness` is any contract of the fleet: the call only succeeds if
    /// that contract really ends up on the patched code.
    pub fn emergency(
        env: Env,
        tag: String,
        guardian: Address,
        code: Bytes,
        doors: Vec<Door>,
        rule: Rule,
        witness: Option<Address>,
    ) -> Result<BytesN<32>, Error> {
        emergency::emergency(&env, tag, guardian, code, doors, rule, witness)
    }

    /// Extends the life of a fleet's entries and code. Anyone can pay for it.
    pub fn keep_alive(env: Env, tag: String, member: Option<Address>) -> Result<(), Error> {
        let fleet = fleet::load(&env, &tag)?;
        fleet::keep_alive(&env, &tag, &fleet, member.as_ref());
        Ok(())
    }

    /// The fleet's settings and the guards in force, oldest first.
    pub fn fleet(env: Env, tag: String) -> Result<Fleet, Error> {
        fleet::load(&env, &tag)
    }

    /// Hash of the code the fleet runs now.
    pub fn live_code(env: Env, tag: String) -> Result<BytesN<32>, Error> {
        fleet::live_code(&env, &tag)
    }
}
