//! The promise, checked at random: whatever a guardian installs, a call that
//! succeeds on the patched vault succeeds on the original one with the same
//! result, and a call the guard refuses is one its rule says to refuse.
//!
//! Two identical vaults receive the same calls. One of them gets patched along
//! the way. A small model of the rules, written separately from the engine,
//! says what each guard should do. The rules that need more than an amount are
//! compared the same way on the contracts they were made for: see `comet.rs`
//! and `blend.rs`.

use cliquet::{Period, Rule};
use cliquet_tests::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger as _},
    Address, IntoVal, TryFromVal, Val, Vec,
};

fn amount(dice: &mut Dice) -> i128 {
    match dice.roll(16) {
        0 => -(dice.roll(1000) as i128),
        1 => 0,
        2 => (dice.roll(u64::MAX) as i128) << dice.roll(60),
        3 => cliquet_patch::CAP_LIMIT - 1 + dice.roll(3) as i128,
        _ => dice.roll(6000) as i128,
    }
}

/// Every function a guard can be put on, and where its amount is.
const GUARDABLE: [(&str, u32); 5] =
    [("deposit", 1), ("borrow", 1), ("borrow_to", 2), ("deposit_of", 0), ("upgrade", 0)];

struct ModelGuard {
    doors: std::vec::Vec<(&'static str, u32)>,
    limit: Limit,
    used: i128,
    /// When something last went through.
    since: u64,
}

#[derive(Clone, Copy)]
enum Limit {
    Closed,
    Total(i128),
    /// So much every so many seconds, or ledgers.
    Per(i128, i128, bool),
}

/// What the stack of guards should answer, newest guard first.
fn expected(
    guards: &mut [ModelGuard],
    function: &str,
    args: &[Option<i128>],
    clock: [u64; 2],
) -> Option<u32> {
    let mut passed = vec![];
    for (i, g) in guards.iter().enumerate().rev() {
        let Some((_, arg)) = g.doors.iter().find(|(f, _)| *f == function) else { continue };
        let (cap, used, now) = match g.limit {
            Limit::Closed => return Some(ERR_CLOSED),
            Limit::Total(cap) => (cap, g.used, 0),
            Limit::Per(cap, period, ledgers) => {
                let now = clock[ledgers as usize];
                let gone = (now - g.since) as i128 * cap / period;
                (cap, (g.used - gone).max(0), now)
            }
        };
        match args[*arg as usize] {
            Some(n) if (0..1 << 55).contains(&n) => {
                if used + n > cap {
                    return Some(ERR_CAP_REACHED);
                }
                passed.push((i, used + n, now));
            }
            _ => return Some(ERR_AMOUNT),
        }
    }
    // Remembered only if the vault then accepts the call: see `commit`.
    PENDING.with(|p| *p.borrow_mut() = passed);
    None
}

thread_local! {
    static PENDING: std::cell::RefCell<std::vec::Vec<(usize, i128, u64)>> = const { std::cell::RefCell::new(vec![]) };
}

fn commit(guards: &mut [ModelGuard]) {
    PENDING.with(|p| {
        for (i, used, now) in p.borrow().iter() {
            (guards[*i].used, guards[*i].since) = (*used, *now);
        }
    });
}

#[derive(Default, Debug)]
struct Tally {
    same_result: u32,
    refused_by_guard: u32,
    refused_by_both: u32,
    violations: std::vec::Vec<String>,
}

/// One random story. `tamper` replaces the patched code with something else, to
/// prove that this test can fail.
fn story(seed: u64, tamper: Option<&dyn Fn(std::vec::Vec<u8>) -> std::vec::Vec<u8>>) -> Tally {
    let mut dice = Dice(seed);
    let mut tally = Tally::default();
    let patched = Bank::new(1);
    let env = &patched.env;
    let original = env.register(
        artifact("demo_vault").as_slice(),
        (patched.admin.clone(), patched.token.clone()),
    );
    patched.mint(&patched.alice, 10_000 * UNIT);
    patched.call(&original, "deposit", &patched.alice, 10_000 * UNIT).unwrap();
    let mut target = patched.vaults[0].clone();
    if let Some(tamper) = tamper {
        let code = tamper(artifact("demo_vault"));
        target = env.register(code.as_slice(), (patched.admin.clone(), patched.token.clone()));
        patched.mint(&patched.alice, 10_000 * UNIT);
        patched.call(&target, "deposit", &patched.alice, 10_000 * UNIT).unwrap();
    }
    let people: std::vec::Vec<Address> = (0..3).map(|_| Address::generate(env)).collect();
    for p in &people {
        patched.mint(p, 1_000_000);
    }

    let mut guards: std::vec::Vec<ModelGuard> = vec![];
    for step in 0..80 {
        if tamper.is_none() && step % 20 == 0 && dice.roll(4) > 0 {
            let first = dice.roll(3) as usize;
            let doors = GUARDABLE[first..first + 1 + dice.roll(2) as usize].to_vec();
            let (cap, period) = (dice.roll(20_000) as i128, 1 + dice.roll(5_000) as u32);
            let (doors, rule, limit) = match dice.roll(8) {
                0 => (doors, Rule::Close, Limit::Closed),
                1..=3 => (doors, Rule::Cap(cap), Limit::Total(cap)),
                n => {
                    let unit = if n < 6 { Period::Seconds } else { Period::Ledgers };
                    let limit = Limit::Per(cap, period as i128, n >= 6);
                    (doors, Rule::CapPer(cap, unit(period)), limit)
                }
            };
            match patched.emergency(&doors, rule) {
                Ok(_) => guards.push(ModelGuard { doors, limit, used: 0, since: 0 }),
                // The vault reads the time, but never the number of the ledger.
                Err(e) => {
                    assert!(e == cliquet::Error::NoClock && matches!(limit, Limit::Per(.., true)))
                }
            }
        }
        let later = dice.roll(3) * dice.roll(2_000);
        env.ledger().set_timestamp(env.ledger().timestamp() + later);

        let (who, other) = (&people[dice.roll(3) as usize], &people[dice.roll(3) as usize]);
        let n = amount(&mut dice);
        let function =
            ["deposit", "withdraw", "borrow", "borrow_to", "repay", "deposit_of", "debt_of"]
                [dice.roll(7) as usize];
        let mut args: Vec<Val> = soroban_sdk::vec![env, who.to_val()];
        let mut seen = vec![None];
        if function == "borrow_to" {
            args.push_back(other.to_val());
            seen.push(None);
        }
        if !function.ends_with("_of") {
            args.push_back(n.into_val(env));
            seen.push(Some(n));
        }

        let clock = [env.ledger().timestamp(), env.ledger().sequence() as u64];
        let should_refuse = expected(&mut guards, function, &seen, clock);
        let label = format!("seed {seed} step {step}: {function}({n})");
        let number = |r: Result<Val, Refusal>| r.map(|v| i128::try_from_val(env, &v).unwrap());
        let got = number(call(env, &target, function, args.clone()));
        if let Some(code) = should_refuse {
            if got == Err(Refusal::Contract(code)) {
                tally.refused_by_guard += 1;
            } else {
                tally.violations.push(format!("{label}: expected {code}, got {got:?}"));
            }
            continue;
        }
        let reference = number(call(env, &original, function, args));
        // A host failure says where it happened, which differs by nature.
        let same = match (&got, &reference) {
            (Err(Refusal::Host(_)), Err(Refusal::Host(_))) => true,
            (a, b) => a == b,
        };
        if !same {
            tally.violations.push(format!("{label}: original {reference:?}, patched {got:?}"));
        } else if got.is_ok() {
            commit(&mut guards);
            tally.same_result += 1;
        } else {
            tally.refused_by_both += 1;
        }
    }
    if patched.balance(&target) != patched.balance(&original) {
        tally.violations.push(format!("seed {seed}: the vaults do not hold the same amount"));
    }
    tally
}

fn stories(shard: u64) {
    let mut total = Tally::default();
    for i in 0..40 {
        let t = story(0x9E37_79B9_7F4A_7C15u64.wrapping_mul(shard * 1000 + i + 1), None);
        total.same_result += t.same_result;
        total.refused_by_guard += t.refused_by_guard;
        total.refused_by_both += t.refused_by_both;
        total.violations.extend(t.violations);
    }
    println!(
        "shard {shard}: {} same result, {} refused by the guard, {} refused by both, {} violations",
        total.same_result,
        total.refused_by_guard,
        total.refused_by_both,
        total.violations.len()
    );
    assert!(total.violations.is_empty(), "{:#?}", total.violations);
    assert!(total.same_result > 500 && total.refused_by_guard > 200, "the test tests something");
}

#[test]
fn patched_and_original_agree_0() {
    stories(0)
}
#[test]
fn patched_and_original_agree_1() {
    stories(1)
}
#[test]
fn patched_and_original_agree_2() {
    stories(2)
}
#[test]
fn patched_and_original_agree_3() {
    stories(3)
}

/// A guard that lets everything through, on `borrow_to`.
fn loose_guard(code: &[u8]) -> std::vec::Vec<u8> {
    let door = [cliquet_patch::Door { name: b"borrow_to", arg: 2 }];
    let rule = cliquet_patch::Rule::Cap { total: cliquet_patch::CAP_LIMIT - 1, counter: 0 };
    patch_offline(code, &door, rule).unwrap()
}

/// Rewrites the last occurrence of `from`, which is inside the guard.
fn edit(mut code: std::vec::Vec<u8>, from: &[u8], to: &[u8]) -> std::vec::Vec<u8> {
    let at = code.windows(from.len()).rposition(|w| w == from).expect("found in the guard");
    code[at..at + from.len()].copy_from_slice(to);
    code
}

const PASS_ARGUMENTS: [u8; 7] = [0x20, 0, 0x20, 1, 0x20, 2, 0x10];

fn violations(tamper: &dyn Fn(std::vec::Vec<u8>) -> std::vec::Vec<u8>) -> usize {
    (1..=8).map(|seed| story(seed * 0x1234_5678_9ABC_DEF1, Some(tamper)).violations.len()).sum()
}

/// If the engine were wrong, this file would notice.
#[test]
fn broken_guards_are_caught() {
    assert_eq!(violations(&|code| code), 0, "the untouched code agrees with itself");
    let swapped = violations(&|code| {
        edit(loose_guard(&code), &PASS_ARGUMENTS, &[0x20, 1, 0x20, 0, 0x20, 2, 0x10])
    });
    let refuses_too_much = violations(&|code| {
        let door = [cliquet_patch::Door { name: b"withdraw", arg: 1 }];
        patch_offline(&code, &door, cliquet_patch::Rule::Cap { total: 100, counter: 0 }).unwrap()
    });
    println!(
        "caught: {swapped} with swapped arguments, {refuses_too_much} with an undeclared guard"
    );
    assert!(swapped > 0);
    assert!(refuses_too_much > 0);
}
