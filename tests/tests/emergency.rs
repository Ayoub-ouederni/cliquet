//! The whole story, on three vaults: theft, emergency, honest users, hostile
//! guardian.

use cliquet::{Error, Period, Rule};
use cliquet_tests::*;
use soroban_sdk::testutils::{Address as _, Ledger as _, MockAuth, MockAuthInvoke};
use soroban_sdk::{vec, Address, Bytes, IntoVal, Symbol};

const BORROW: (&str, u32) = ("borrow", 1);
const BORROW_TO: (&str, u32) = ("borrow_to", 2);

#[test]
fn the_hole_is_real() {
    let bank = Bank::new(1);
    bank.call(&bank.vaults[0], "borrow", &bank.thief, 10_000 * UNIT).unwrap();
    assert_eq!(bank.balance(&bank.thief), 10_000 * UNIT);
    assert_eq!(bank.balance(&bank.vaults[0]), 0);
}

#[test]
fn one_call_closes_a_door_on_the_whole_fleet() {
    let bank = Bank::new(3);
    bank.emergency(&[BORROW, BORROW_TO], Rule::Close).unwrap();
    for vault in &bank.vaults {
        let refused = Err(Refusal::Contract(ERR_CLOSED));
        assert_eq!(bank.call(vault, "borrow", &bank.thief, UNIT), refused);
        assert_eq!(bank.borrow_to(vault, &bank.thief, UNIT), refused);
        bank.call(vault, "withdraw", &bank.alice, 10_000 * UNIT).unwrap();
    }
    assert_eq!(bank.balance(&bank.alice), 30_000 * UNIT);
    assert_eq!(bank.balance(&bank.thief), 0);
}

#[test]
fn a_cap_is_a_total_not_a_limit_per_call() {
    let bank = Bank::new(2);
    bank.emergency(&[BORROW], Rule::Cap(1_000 * UNIT)).unwrap();
    let borrow = |vault: usize, n| bank.call(&bank.vaults[vault], "borrow", &bank.thief, n);
    let reached = Err(Refusal::Contract(ERR_CAP_REACHED));
    assert!(borrow(0, 600 * UNIT).is_ok());
    assert!(borrow(0, 300 * UNIT).is_ok());
    assert_eq!(borrow(0, 200 * UNIT), reached);
    assert!(borrow(0, 100 * UNIT).is_ok());
    assert_eq!(borrow(0, 1), reached);
    // Each vault counts for itself.
    assert!(borrow(1, 1_000 * UNIT).is_ok());
    assert_eq!(borrow(1, 1), reached);
    assert_eq!(bank.balance(&bank.thief), 2_000 * UNIT);
}

#[test]
fn a_cap_per_period_fills_up_again_with_time() {
    let bank = Bank::new(1);
    let vault = &bank.vaults[0];
    let day = 86_400;
    let per_day = Rule::CapPer(1_000 * UNIT, Period::Seconds(day as u32));
    bank.emergency(&[BORROW, BORROW_TO], per_day).unwrap();
    let borrow = |n| bank.call(vault, "borrow", &bank.thief, n);
    let wait = |seconds| {
        let ledger = bank.env.ledger();
        ledger.set_timestamp(ledger.timestamp() + seconds);
    };
    let reached = Err(Refusal::Contract(ERR_CAP_REACHED));
    assert!(borrow(1_000 * UNIT).is_ok());
    assert_eq!(borrow(1), reached);
    assert_eq!(bank.borrow_to(vault, &bank.thief, 1), reached, "one counter for both doors");
    // A quarter of a day later, a quarter of the cap, to the unit.
    wait(day / 4);
    assert_eq!(borrow(250 * UNIT + 1), reached);
    assert!(borrow(250 * UNIT).is_ok());
    // However long it waits, never more than the cap at once.
    wait(30 * day);
    assert_eq!(borrow(1_000 * UNIT + 1), reached);
    assert!(borrow(1_000 * UNIT).is_ok());
    assert_eq!(borrow(1), reached);
}

/// Guards are numbered in each fleet, so a contract that comes from another one
/// can bring a counter with the same name, from a cap without a period.
#[test]
fn an_old_counter_does_not_block_a_cap_per_period() {
    let bank = Bank::new(1);
    let (vault, original) = (&bank.vaults[0], artifact("demo_vault"));
    let run = |rule| {
        let door = cliquet_patch::Door { name: b"borrow", arg: 1 };
        let code = patch_offline(&original, &[door], rule).unwrap();
        let hash = bank.env.deployer().upload_contract_wasm(code.as_slice());
        call(&bank.env, vault, "upgrade", vec![&bank.env, hash.to_val()]).unwrap();
    };
    let borrow = |n| bank.call(vault, "borrow", &bank.thief, n);
    run(cliquet_patch::Rule::Cap { total: 900, counter: 0 });
    borrow(900).unwrap();
    let period = cliquet_patch::Period::Seconds(60);
    run(cliquet_patch::Rule::CapPer { total: 100, period, counter: 0 });
    borrow(100).unwrap();
    assert_eq!(borrow(1), Err(Refusal::Contract(ERR_CAP_REACHED)));
}

#[test]
fn doors_of_one_patch_share_one_counter() {
    let bank = Bank::new(1);
    bank.emergency(&[BORROW, BORROW_TO], Rule::Cap(1_000 * UNIT)).unwrap();
    let vault = &bank.vaults[0];
    assert!(bank.call(vault, "borrow", &bank.thief, 700 * UNIT).is_ok());
    assert_eq!(
        bank.borrow_to(vault, &bank.thief, 400 * UNIT),
        Err(Refusal::Contract(ERR_CAP_REACHED))
    );
    assert!(bank.borrow_to(vault, &bank.thief, 300 * UNIT).is_ok());
    assert_eq!(bank.balance(&bank.thief), 1_000 * UNIT);
}

#[test]
fn amounts_a_guard_cannot_read_are_refused() {
    let bank = Bank::new(1);
    bank.emergency(&[BORROW], Rule::Cap(cliquet_patch::CAP_LIMIT - 1)).unwrap();
    for amount in [-1, i128::MIN, i128::MAX, 1 << 55, 1 << 56, 1 << 64, 1 << 100] {
        assert_eq!(
            bank.call(&bank.vaults[0], "borrow", &bank.thief, amount),
            Err(Refusal::Contract(ERR_AMOUNT)),
            "{amount}"
        );
    }
}

#[test]
fn a_failed_call_does_not_use_up_the_cap() {
    let bank = Bank::new(1);
    let vault = &bank.vaults[0];
    bank.call(vault, "withdraw", &bank.alice, 9_500 * UNIT).unwrap();
    bank.emergency(&[BORROW], Rule::Cap(1_000 * UNIT)).unwrap();
    // The vault itself refuses: only 500 left.
    let not_enough = Err(Refusal::Contract(3));
    assert_eq!(bank.call(vault, "borrow", &bank.thief, 900 * UNIT), not_enough);
    assert_eq!(bank.call(vault, "borrow", &bank.thief, 900 * UNIT), not_enough);
    assert!(bank.call(vault, "borrow", &bank.thief, 500 * UNIT).is_ok());
}

#[test]
fn the_cap_can_only_go_down() {
    let bank = Bank::new(1);
    bank.emergency(&[BORROW], Rule::Cap(1_000 * UNIT)).unwrap();
    // Accepted, and useless: the new guard calls the old one.
    bank.emergency(&[BORROW], Rule::Cap(9_000 * UNIT)).unwrap();
    assert_eq!(
        bank.call(&bank.vaults[0], "borrow", &bank.thief, 5_000 * UNIT),
        Err(Refusal::Contract(ERR_CAP_REACHED))
    );
    bank.emergency(&[BORROW], Rule::Cap(100 * UNIT)).unwrap();
    assert!(bank.call(&bank.vaults[0], "borrow", &bank.thief, 100 * UNIT).is_ok());
    assert_eq!(
        bank.call(&bank.vaults[0], "borrow", &bank.thief, 1),
        Err(Refusal::Contract(ERR_CAP_REACHED))
    );
}

#[test]
fn a_hostile_guardian_is_refused_by_name() {
    let bank = Bank::new(1);
    let original = bank.live_code();
    let refused = |doors: &[(&str, u32)], rule| bank.emergency(doors, rule).unwrap_err();

    for function in ["withdraw", "repay", "__constructor", "__check_auth", "__anything"] {
        assert_eq!(refused(&[(function, 1)], Rule::Close), Error::ProtectedFunction);
        assert_eq!(refused(&[BORROW, (function, 1)], Rule::Cap(0)), Error::ProtectedFunction);
    }
    assert_eq!(refused(&[("steal", 0)], Rule::Close), Error::UnknownFunction);
    assert_eq!(refused(&[], Rule::Close), Error::BadDoorCount);
    assert_eq!(refused(&[BORROW, BORROW], Rule::Close), Error::DuplicateDoor);
    assert_eq!(refused(&[("borrow", 2)], Rule::Cap(1)), Error::NoSuchArgument);
    assert_eq!(refused(&[BORROW], Rule::Cap(-1)), Error::BadCap);
    assert_eq!(refused(&[BORROW], Rule::Cap(1 << 55)), Error::BadCap);
    let hour = Period::Seconds(3_600);
    assert_eq!(refused(&[BORROW], Rule::CapPer(-1, hour)), Error::BadCap);
    assert_eq!(refused(&[BORROW], Rule::CapPer(1, Period::Seconds(0))), Error::BadPeriod);
    assert_eq!(refused(&[BORROW], Rule::CapPer(1, Period::Seconds(1 << 31))), Error::BadPeriod);
    assert_eq!(refused(&[("borrow_to", 0)], Rule::Distinct(0)), Error::NoSuchArgument);
    assert_eq!(refused(&[("borrow_to", 0)], Rule::Distinct(3)), Error::NoSuchArgument);

    // A guard can only make the host calls the vault already makes. It reads
    // the time, but not the number of the ledger, it compares nothing, and it
    // takes no list.
    assert_eq!(refused(&[BORROW], Rule::CapPer(1, Period::Ledgers(1))), Error::NoClock);
    assert_eq!(refused(&[("borrow_to", 0)], Rule::Distinct(1)), Error::NoComparison);
    let field = |name| Symbol::new(&bank.env, name);
    assert_eq!(refused(&[BORROW], Rule::Without(field("amount"), 4)), Error::UnknownField);
    assert_eq!(refused(&[BORROW], Rule::Without(field("Admin"), 4)), Error::NoLists);

    // Someone else's code, or the vault's with one byte changed.
    let foreign = artifact("cliquet");
    let mut tampered = original.clone();
    *tampered.last_mut().unwrap() ^= 1;
    for code in [&foreign, &tampered] {
        let r = bank.emergency_with(code, &[BORROW], Rule::Close);
        assert_eq!(r, Err(Error::WrongCode));
    }

    // Replaying the original code would drop the guard.
    bank.emergency(&[BORROW], Rule::Close).unwrap();
    let r = bank.emergency_with(&original, &[BORROW_TO], Rule::Close);
    assert_eq!(r, Err(Error::WrongCode));
    assert_eq!(bank.cliquet.fleet(&bank.tag).guards.len(), 1);
}

#[test]
fn strangers_and_forged_signatures_are_refused() {
    let bank = Bank::new(1);
    let env = &bank.env;
    let code = Bytes::from_slice(env, &bank.live_code());
    let hash = env.crypto().sha256(&code).to_bytes();
    let doors = doors_of(&bank.env, &[BORROW]);
    let witness = Some(bank.vaults[0].clone());
    let stranger = Address::generate(env);
    let r = bank.cliquet.try_emergency(&bank.tag, &stranger, &code, &doors, &Rule::Close, &witness);
    assert_eq!(r, Err(Ok(Error::NotGuardian)));

    let signed = |rule: Rule| MockAuth {
        address: &bank.guardian,
        invoke: Box::leak(Box::new(MockAuthInvoke {
            contract: &bank.cliquet.address,
            fn_name: "emergency",
            args: (bank.tag.clone(), hash.clone(), doors.clone(), rule, witness.clone())
                .into_val(env),
            sub_invokes: &[],
        })),
    };
    let submit = || {
        bank.cliquet.try_emergency(&bank.tag, &bank.guardian, &code, &doors, &Rule::Close, &witness)
    };
    // No signature, then a signature for something else, then the right one.
    env.set_auths(&[]);
    assert!(submit().is_err());
    env.mock_auths(&[signed(Rule::Cap(5))]);
    assert!(submit().is_err());
    env.mock_auths(&[signed(Rule::Close)]);
    assert!(submit().is_ok());
}

#[test]
fn the_witness_must_belong_to_the_fleet() {
    let bank = Bank::new(1);
    let env = &bank.env;
    let loner =
        env.register(artifact("demo_vault").as_slice(), (bank.admin.clone(), bank.token.clone()));
    let code = Bytes::from_slice(env, &bank.live_code());
    let doors = doors_of(&bank.env, &[BORROW]);
    for witness in [loner, bank.token.clone(), Address::generate(env)] {
        let r = bank.cliquet.try_emergency(
            &bank.tag,
            &bank.guardian,
            &code,
            &doors,
            &Rule::Close,
            &Some(witness),
        );
        assert_eq!(r, Err(Ok(Error::NotInFleet)));
    }
    // Hardening a fleet before anyone joins it is allowed.
    let r =
        bank.cliquet.try_emergency(&bank.tag, &bank.guardian, &code, &doors, &Rule::Close, &None);
    assert!(r.is_ok());
}

#[test]
fn guards_cannot_be_stacked_forever() {
    let bank = Bank::new(1);
    for i in 0..32 {
        bank.emergency(&[BORROW, BORROW_TO], Rule::Cap(1_000 - i)).unwrap();
    }
    assert_eq!(bank.emergency(&[BORROW], Rule::Close), Err(Error::TooManyGuards));
    assert!(bank.call(&bank.vaults[0], "borrow", &bank.thief, 969).is_ok());
    assert!(bank.call(&bank.vaults[0], "withdraw", &bank.alice, UNIT).is_ok());
}

#[test]
fn opening_a_fleet_checks_its_settings() {
    let bank = Bank::new(1);
    let env = &bank.env;
    let good = bank.cliquet.fleet(&bank.tag).config;
    let code = Bytes::from_slice(env, &bank.live_code());
    let open = |name: &str, change: &dyn Fn(&mut cliquet::Config)| {
        let mut config = good.clone();
        change(&mut config);
        let name = soroban_sdk::String::from_str(env, name);
        bank.cliquet
            .try_open(&bank.admin, &name, &code, &config)
            .map(|_| ())
            .map_err(|e| e.unwrap())
    };
    assert_eq!(open("vaults", &|_| {}), Err(Error::FleetExists));
    for name in ["", "Vaults", "a/b", "with space", &"x".repeat(33)] {
        assert_eq!(open(name, &|_| {}), Err(Error::BadName), "{name}");
    }
    let who = Address::generate(env);
    let twice = vec![env, who.clone(), who];
    assert_eq!(open("a", &|c| c.guardians = vec![env]), Err(Error::BadGuardians));
    assert_eq!(open("a", &|c| c.guardians = twice.clone()), Err(Error::BadGuardians));
    assert_eq!(open("a", &|c| c.signers = twice.clone()), Err(Error::BadSigners));
    assert_eq!(open("a", &|c| c.threshold = 0), Err(Error::BadSigners));
    assert_eq!(open("a", &|c| c.threshold = 4), Err(Error::BadSigners));
    assert_eq!(open("a", &|c| c.delay = u64::MAX), Err(Error::BadDelay));
    assert_eq!(open("a", &|c| c.protected = vec![env]), Err(Error::NothingProtected));
    let typo = vec![env, soroban_sdk::Symbol::new(env, "withdrow")];
    assert_eq!(open("a", &|c| c.protected = typo.clone()), Err(Error::ProtectedNotFound));
    assert_eq!(open("a", &|_| {}), Ok(()));
}
