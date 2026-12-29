//! Everything that loosens a fleet: several signatures, then a public delay.

use soroban_sdk::{contracttype, Address, BytesN, Env, String, Vec};

use crate::{events, fleet, Action, Config, Error, Fleet, Proposal};

/// An approved proposal that nobody executes dies after 14 days.
const GRACE: u64 = 14 * 24 * 60 * 60;

#[contracttype]
enum Key {
    Proposal(String, u32),
}

pub fn propose(env: &Env, tag: String, signer: Address, action: Action) -> Result<u32, Error> {
    let mut fleet = fleet::load(env, &tag)?;
    check_signer(&fleet, &signer)?;
    signer.require_auth();
    match &action {
        Action::Lift(number) => {
            position(&fleet, *number)?;
        }
        Action::Configure(config) => fleet::check_config(config)?,
        Action::Replace(_) => {}
    }

    let id = fleet.next_proposal;
    fleet.next_proposal += 1;
    fleet::save(env, &tag, &fleet);
    let mut proposal = Proposal {
        action,
        code: fleet::live_code(env, &tag)?,
        approvals: Vec::new(env),
        ready_at: None,
    };
    add_approval(env, &fleet.config, &mut proposal, signer);
    save(env, &tag, id, &fleet.config, &proposal);
    events::Proposed { tag, id, proposal }.publish(env);
    Ok(id)
}

pub fn approve(env: &Env, tag: String, signer: Address, id: u32) -> Result<(), Error> {
    let fleet = fleet::load(env, &tag)?;
    check_signer(&fleet, &signer)?;
    signer.require_auth();
    let mut proposal = load(env, &tag, id)?;
    if proposal.approvals.contains(&signer) {
        return Err(Error::AlreadyApproved);
    }
    add_approval(env, &fleet.config, &mut proposal, signer.clone());
    save(env, &tag, id, &fleet.config, &proposal);
    events::Approved { tag, id, signer, ready_at: proposal.ready_at }.publish(env);
    Ok(())
}

pub fn execute(
    env: &Env,
    tag: String,
    signer: Address,
    id: u32,
    witness: Option<Address>,
) -> Result<(), Error> {
    let mut fleet = fleet::load(env, &tag)?;
    check_signer(&fleet, &signer)?;
    signer.require_auth();
    let proposal = load(env, &tag, id)?;
    check_ready(env, &fleet.config, &proposal)?;

    match &proposal.action {
        Action::Configure(config) => fleet.config = config.clone(),
        Action::Replace(code) => {
            check_code_unchanged(env, &tag, &proposal)?;
            env.executable_refs().set(&tag, code);
            fleet.guards = Vec::new(env);
        }
        Action::Lift(number) => {
            check_code_unchanged(env, &tag, &proposal)?;
            let at = position(&fleet, *number)?;
            env.executable_refs().set(&tag, &fleet.guards.get_unchecked(at).before);
            fleet.guards = fleet.guards.slice(..at);
        }
    }

    env.storage().persistent().remove(&Key::Proposal(tag.clone(), id));
    fleet::save(env, &tag, &fleet);
    fleet::check_witness(env, &tag, witness.as_ref())?;
    fleet::keep_alive(env, &tag, &fleet, witness.as_ref());
    events::Executed { tag, id, action: proposal.action }.publish(env);
    Ok(())
}

pub fn cancel(env: &Env, tag: String, signer: Address, id: u32) -> Result<(), Error> {
    let fleet = fleet::load(env, &tag)?;
    check_signer(&fleet, &signer)?;
    signer.require_auth();
    // One signer is enough to stop a proposal, or a thief holding enough keys
    // could never be stopped. But a stolen key must not be able to block the
    // vote that removes it.
    if let Action::Configure(config) = &load(env, &tag, id)?.action {
        if !config.signers.contains(&signer) {
            return Err(Error::CannotBlockOwnRemoval);
        }
    }
    env.storage().persistent().remove(&Key::Proposal(tag.clone(), id));
    events::Cancelled { tag, id, signer }.publish(env);
    Ok(())
}

pub fn load(env: &Env, tag: &String, id: u32) -> Result<Proposal, Error> {
    let key = Key::Proposal(tag.clone(), id);
    env.storage().persistent().get(&key).ok_or(Error::UnknownProposal)
}

fn save(env: &Env, tag: &String, id: u32, config: &Config, proposal: &Proposal) {
    let key = Key::Proposal(tag.clone(), id);
    env.storage().persistent().set(&key, proposal);
    env.storage().persistent().extend_ttl(&key, config.keep_alive, config.keep_alive);
}

fn check_signer(fleet: &Fleet, signer: &Address) -> Result<(), Error> {
    if fleet.config.signers.contains(signer) {
        Ok(())
    } else {
        Err(Error::NotSigner)
    }
}

/// Approvals only count while their author is still a signer.
fn has_enough_approvals(config: &Config, proposal: &Proposal) -> bool {
    let valid = proposal.approvals.iter().filter(|a| config.signers.contains(a)).count();
    valid as u32 >= config.threshold
}

/// The delay runs from the last approval needed, not from the proposal:
/// otherwise one stolen key could start the clock long before the others.
/// For the same reason it starts again if approvals stopped counting since,
/// because their authors are no longer signers or because it now takes more.
fn add_approval(env: &Env, config: &Config, proposal: &mut Proposal, signer: Address) {
    if !has_enough_approvals(config, proposal) {
        proposal.ready_at = None;
    }
    proposal.approvals.push_back(signer);
    if proposal.ready_at.is_none() && has_enough_approvals(config, proposal) {
        proposal.ready_at = Some(env.ledger().timestamp() + config.delay);
    }
}

fn check_ready(env: &Env, config: &Config, proposal: &Proposal) -> Result<(), Error> {
    let Some(ready_at) = proposal.ready_at else {
        return Err(Error::NotEnoughApprovals);
    };
    if !has_enough_approvals(config, proposal) {
        return Err(Error::NotEnoughApprovals);
    }
    let now = env.ledger().timestamp();
    if now < ready_at {
        return Err(Error::TooEarly);
    }
    if now > ready_at + GRACE {
        return Err(Error::Expired);
    }
    Ok(())
}

/// A guard added after the vote must not disappear without a new vote.
fn check_code_unchanged(env: &Env, tag: &String, proposal: &Proposal) -> Result<(), Error> {
    let live: BytesN<32> = fleet::live_code(env, tag)?;
    if live == proposal.code {
        Ok(())
    } else {
        Err(Error::CodeChangedSince)
    }
}

/// Where a guard sits in the stack.
fn position(fleet: &Fleet, number: u32) -> Result<u32, Error> {
    let at = fleet.guards.iter().position(|g| g.number == number);
    at.map(|i| i as u32).ok_or(Error::UnknownGuard)
}
