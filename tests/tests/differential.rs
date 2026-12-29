//! The promise, checked at random: whatever a guardian installs, a call that
//! succeeds on the patched vault succeeds on the original one with the same
//! result, and a call the guard refuses is one its rule says to refuse.
//!
//! Two identical vaults receive the same calls. One of them gets patched along
//! the way. A small model of the rules, written separately from the engine,
//! says what each guard should do.

use cliquet::Rule;
use cliquet_tests::*;
use soroban_sdk::{testutils::Address as _, Address, IntoVal, TryFromVal, Val, Vec};

/// Small deterministic generator, so that a failure can be replayed.
struct Dice(u64);

impl Dice {
    fn roll(&mut self, sides: u64) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0 % sides
    }

    fn amount(&mut self) -> i128 {
        match self.roll(16) {
            0 => -(self.roll(1000) as i128),
            1 => 0,
            2 => (self.roll(u64::MAX) as i128) << self.roll(60),
            3 => cliquet_patch::CAP_LIMIT - 1 + self.roll(3) as i128,
            _ => self.roll(6000) as i128,
        }
    }
}

/// Every function a guard can be put on, and where its amount is.
const GUARDABLE: [(&str, u32); 5] =
    [("deposit", 1), ("borrow", 1), ("borrow_to", 2), ("deposit_of", 0), ("upgrade", 0)];

struct ModelGuard {
    doors: std::vec::Vec<(&'static str, u32)>,
    cap: Option<i128>,
    used: i128,
}

/// What the stack of guards should answer, newest guard first.
fn expected(guards: &mut [ModelGuard], function: &str, args: &[Option<i128>]) -> Option<u32> {
    let mut passed = vec![];
    for (i, g) in guards.iter().enumerate().rev() {
        let Some((_, arg)) = g.doors.iter().find(|(f, _)| *f == function) else { continue };
        let Some(cap) = g.cap else { return Some(ERR_CLOSED) };
        match args[*arg as usize] {
            Some(n) if (0..1 << 55).contains(&n) => {
                if g.used + n > cap {
                    return Some(ERR_CAP_REACHED);
                }
                passed.push((i, n));
            }
            _ => return Some(ERR_AMOUNT),
        }
    }
    // Remembered only if the vault then accepts the call: see `commit`.
    PENDING.with(|p| *p.borrow_mut() = passed);
    None
}

thread_local! {
    static PENDING: std::cell::RefCell<std::vec::Vec<(usize, i128)>> = const { std::cell::RefCell::new(vec![]) };
}

fn commit(guards: &mut [ModelGuard]) {
    PENDING.with(|p| {
        for (i, n) in p.borrow().iter() {
            guards[*i].used += n;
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
            let cap = (dice.roll(4) > 0).then(|| dice.roll(20_000) as i128);
            let rule = cap.map_or(Rule::Close, Rule::Cap);
            patched.emergency(&doors, rule).unwrap();
            guards.push(ModelGuard { doors, cap, used: 0 });
        }

        let (who, other) = (&people[dice.roll(3) as usize], &people[dice.roll(3) as usize]);
        let n = dice.amount();
        let function =
            ["deposit", "withdraw", "borrow", "borrow_to", "repay", "deposit_of", "debt_of"]
                [dice.roll(7) as usize];
        let mut args: Vec<Val> = soroban_sdk::vec![env, who.to_val()];
        let mut numbers = vec![None];
        if function == "borrow_to" {
            args.push_back(other.to_val());
            numbers.push(None);
        }
        if !function.ends_with("_of") {
            args.push_back(n.into_val(env));
            numbers.push(Some(n));
        }

        let should_refuse = expected(&mut guards, function, &numbers);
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
    let door = [cliquet_patch::Door { name: b"borrow_to", amount_arg: 2 }];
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
        let door = [cliquet_patch::Door { name: b"withdraw", amount_arg: 1 }];
        patch_offline(&code, &door, cliquet_patch::Rule::Cap { total: 100, counter: 0 }).unwrap()
    });
    println!(
        "caught: {swapped} with swapped arguments, {refuses_too_much} with an undeclared guard"
    );
    assert!(swapped > 0);
    assert!(refuses_too_much > 0);
}
