//! Loosening takes several signatures and a public delay.

use cliquet::{Action, Config, Error, Rule};
use cliquet_tests::*;
use soroban_sdk::testutils::{Address as _, Ledger};
use soroban_sdk::{vec, Address, Bytes, Symbol};

const BORROW: (&str, u32) = ("borrow", 1);
const DAY: u64 = 24 * 60 * 60;

/// Shorthands: signers are 0, 1 and 2, two are needed.
struct Votes<'a>(&'a Bank);

impl Votes<'_> {
    fn propose(&self, signer: usize, action: &Action) -> Result<u32, Error> {
        let (bank, signers) = (self.0, &self.0.signers);
        named(bank.cliquet.try_propose(&bank.tag, &signers[signer], action))
    }
    fn approve(&self, signer: usize, id: u32) -> Result<(), Error> {
        let (bank, signers) = (self.0, &self.0.signers);
        named(bank.cliquet.try_approve(&bank.tag, &signers[signer], &id))
    }
    fn execute(&self, signer: usize, id: u32) -> Result<(), Error> {
        let (bank, signers) = (self.0, &self.0.signers);
        let witness = Some(bank.vaults[0].clone());
        named(bank.cliquet.try_execute(&bank.tag, &signers[signer], &id, &witness))
    }
    fn cancel(&self, signer: usize, id: u32) -> Result<(), Error> {
        let (bank, signers) = (self.0, &self.0.signers);
        named(bank.cliquet.try_cancel(&bank.tag, &signers[signer], &id))
    }
    fn pass(&self, action: &Action) {
        let id = self.propose(0, action).unwrap();
        self.approve(1, id).unwrap();
        self.wait(DELAY);
        self.execute(2, id).unwrap();
    }
    fn wait(&self, seconds: u64) {
        self.0.env.ledger().with_mut(|l| l.timestamp += seconds);
    }
    fn config(&self) -> Config {
        self.0.cliquet.fleet(&self.0.tag).config
    }
}

#[allow(clippy::type_complexity)]
fn named<T, C: std::fmt::Debug>(
    r: Result<Result<T, C>, Result<Error, soroban_sdk::InvokeError>>,
) -> Result<T, Error> {
    match r {
        Ok(value) => Ok(value.unwrap()),
        Err(e) => Err(e.expect("a named refusal")),
    }
}

#[test]
fn lifting_a_guard_takes_two_signatures_and_the_delay() {
    let bank = Bank::new(2);
    let votes = Votes(&bank);
    let original = bank.live_code();
    bank.emergency(&[BORROW], Rule::Close).unwrap();

    let id = votes.propose(0, &Action::Lift(0)).unwrap();
    assert_eq!(votes.execute(0, id), Err(Error::NotEnoughApprovals));
    assert_eq!(votes.approve(0, id), Err(Error::AlreadyApproved));
    // The clock starts with the second signature, not with the proposal.
    votes.wait(10 * DELAY);
    votes.approve(1, id).unwrap();
    votes.wait(DELAY - 1);
    assert_eq!(votes.execute(0, id), Err(Error::TooEarly));
    assert!(bank.call(&bank.vaults[0], "borrow", &bank.alice, UNIT).is_err());
    votes.wait(1);
    votes.execute(0, id).unwrap();

    assert_eq!(bank.live_code(), original);
    for vault in &bank.vaults {
        assert!(bank.call(vault, "borrow", &bank.alice, UNIT).is_ok());
    }
    assert_eq!(votes.execute(0, id), Err(Error::UnknownProposal), "only once");
}

#[test]
fn guardians_and_strangers_have_no_vote() {
    let bank = Bank::new(1);
    bank.emergency(&[BORROW], Rule::Close).unwrap();
    let id = Votes(&bank).propose(0, &Action::Lift(0)).unwrap();
    let c = &bank.cliquet;
    for who in [&bank.guardian, &bank.admin, &bank.thief] {
        let no = Error::NotSigner;
        assert_eq!(named(c.try_propose(&bank.tag, who, &Action::Lift(0))), Err(no));
        assert_eq!(named(c.try_approve(&bank.tag, who, &id)), Err(no));
        assert_eq!(named(c.try_execute(&bank.tag, who, &id, &None)), Err(no));
        assert_eq!(named(c.try_cancel(&bank.tag, who, &id)), Err(no));
    }
    // And signing is really required.
    bank.env.set_auths(&[]);
    let signer = &bank.signers[1];
    assert!(c.try_propose(&bank.tag, signer, &Action::Lift(0)).is_err());
    assert!(c.try_approve(&bank.tag, signer, &id).is_err());
    assert!(c.try_execute(&bank.tag, signer, &id, &None).is_err());
    assert!(c.try_cancel(&bank.tag, signer, &id).is_err());
    assert_eq!(c.proposal(&bank.tag, &id).approvals.len(), 1);
}

#[test]
fn an_approved_proposal_does_not_live_forever() {
    let bank = Bank::new(1);
    let votes = Votes(&bank);
    bank.emergency(&[BORROW], Rule::Close).unwrap();
    let id = votes.propose(0, &Action::Lift(0)).unwrap();
    votes.approve(1, id).unwrap();
    votes.wait(DELAY + 14 * DAY + 1);
    assert_eq!(votes.execute(0, id), Err(Error::Expired));
}

#[test]
fn a_vote_cannot_remove_a_guard_it_did_not_know_about() {
    let bank = Bank::new(1);
    let votes = Votes(&bank);
    bank.emergency(&[BORROW], Rule::Close).unwrap();
    let fix = bank
        .env
        .deployer()
        .upload_contract_wasm(Bytes::from_slice(&bank.env, &artifact("demo_vault")));
    let lift = votes.propose(0, &Action::Lift(0)).unwrap();
    let replace = votes.propose(0, &Action::Replace(fix)).unwrap();
    for id in [lift, replace] {
        votes.approve(1, id).unwrap();
    }
    bank.emergency(&[("borrow_to", 2)], Rule::Close).unwrap();
    votes.wait(DELAY);
    assert_eq!(votes.execute(0, lift), Err(Error::CodeChangedSince));
    assert_eq!(votes.execute(0, replace), Err(Error::CodeChangedSince));
}

#[test]
fn lifting_goes_back_in_time() {
    let bank = Bank::new(1);
    let votes = Votes(&bank);
    bank.emergency(&[BORROW], Rule::Cap(100)).unwrap();
    let one = bank.live_code();
    bank.emergency(&[("borrow_to", 2)], Rule::Close).unwrap();
    bank.emergency(&[("deposit", 1)], Rule::Close).unwrap();
    assert_eq!(votes.propose(0, &Action::Lift(3)), Err(Error::UnknownGuard));
    votes.pass(&Action::Lift(1));
    assert_eq!(bank.live_code(), one);
    let fleet = bank.cliquet.fleet(&bank.tag);
    assert_eq!((fleet.guards.len(), fleet.next_guard), (1, 3));
    // Numbers are never reused, so a new cap never inherits an old counter.
    bank.emergency(&[BORROW], Rule::Cap(50)).unwrap();
    assert_eq!(bank.cliquet.fleet(&bank.tag).guards.last().unwrap().number, 3);
}

#[test]
fn a_real_fix_replaces_the_code_and_clears_the_guards() {
    let bank = Bank::new(2);
    bank.emergency(&[BORROW], Rule::Close).unwrap();
    // Any other valid module will do as "the fix".
    let door = [cliquet_patch::Door { name: b"borrow_to", amount_arg: 0 }];
    let fixed = patch_offline(&artifact("demo_vault"), &door, cliquet_patch::Rule::Close).unwrap();
    let hash = bank.env.deployer().upload_contract_wasm(Bytes::from_slice(&bank.env, &fixed));
    Votes(&bank).pass(&Action::Replace(hash));
    assert_eq!(bank.live_code(), fixed);
    assert!(bank.cliquet.fleet(&bank.tag).guards.is_empty());
    assert!(bank.call(&bank.vaults[1], "borrow", &bank.alice, UNIT).is_ok());
}

#[test]
fn one_signer_can_stop_a_vote_but_not_their_own_removal() {
    let bank = Bank::new(1);
    let votes = Votes(&bank);
    bank.emergency(&[BORROW], Rule::Close).unwrap();
    let id = votes.propose(0, &Action::Lift(0)).unwrap();
    votes.approve(1, id).unwrap();
    votes.cancel(2, id).unwrap();
    votes.wait(DELAY);
    assert_eq!(votes.execute(0, id), Err(Error::UnknownProposal));

    let mut config = votes.config();
    config.signers = vec![&bank.env, bank.signers[0].clone(), bank.signers[1].clone()];
    let id = votes.propose(0, &Action::Configure(config)).unwrap();
    assert_eq!(votes.cancel(2, id), Err(Error::CannotBlockOwnRemoval));
    votes.approve(1, id).unwrap();
    votes.wait(DELAY);
    votes.execute(0, id).unwrap();
    assert_eq!(votes.propose(2, &Action::Lift(0)), Err(Error::NotSigner));
}

#[test]
fn a_removed_signer_no_longer_counts() {
    let bank = Bank::new(1);
    let votes = Votes(&bank);
    bank.emergency(&[BORROW], Rule::Close).unwrap();
    let lift = votes.propose(2, &Action::Lift(0)).unwrap();
    votes.approve(1, lift).unwrap();
    let mut config = votes.config();
    config.signers = vec![&bank.env, bank.signers[0].clone(), bank.signers[1].clone()];
    votes.pass(&Action::Configure(config));
    assert_eq!(votes.execute(0, lift), Err(Error::NotEnoughApprovals));
    // A signer who stays can make up the number, and the delay starts again.
    votes.approve(0, lift).unwrap();
    votes.wait(DELAY - 1);
    assert_eq!(votes.execute(0, lift), Err(Error::TooEarly));
    votes.wait(1);
    votes.execute(0, lift).unwrap();
}

#[test]
fn an_approval_too_many_does_not_restart_the_delay() {
    let bank = Bank::new(1);
    let votes = Votes(&bank);
    bank.emergency(&[BORROW], Rule::Close).unwrap();
    let id = votes.propose(0, &Action::Lift(0)).unwrap();
    votes.approve(1, id).unwrap();
    votes.wait(DELAY);
    votes.approve(2, id).unwrap();
    votes.execute(2, id).unwrap();
}

#[test]
fn a_bad_guardian_can_be_replaced() {
    let bank = Bank::new(1);
    let votes = Votes(&bank);
    let mut config = votes.config();
    config.guardians = vec![&bank.env, Address::generate(&bank.env)];
    config.protected.push_back(Symbol::new(&bank.env, "deposit"));
    votes.pass(&Action::Configure(config));
    assert_eq!(bank.emergency(&[BORROW], Rule::Close), Err(Error::NotGuardian));

    let mut broken = votes.config();
    broken.threshold = 9;
    assert_eq!(votes.propose(0, &Action::Configure(broken)), Err(Error::BadSigners));
}
