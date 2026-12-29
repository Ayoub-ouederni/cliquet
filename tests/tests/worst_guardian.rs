//! The worst a stolen guardian key can do.

use cliquet::Rule;
use cliquet_tests::*;
use soroban_sdk::{testutils::Address as _, Address, Bytes};

/// The guardian closes every single function Cliquet lets them close. Every
/// user still walks out with everything they own.
#[test]
fn everyone_can_still_leave_with_all_their_money() {
    let bank = Bank::new(1);
    let vault = &bank.vaults[0];
    let people: Vec<Address> = (0..5).map(|_| Address::generate(&bank.env)).collect();
    for (i, p) in people.iter().enumerate() {
        let n = (i as i128 + 1) * 1_000 * UNIT;
        bank.mint(p, n);
        bank.call(vault, "deposit", p, n).unwrap();
    }
    // Two of them have an ordinary loan.
    for p in &people[..2] {
        bank.call(vault, "borrow", p, 100 * UNIT).unwrap();
    }

    let mut closed = vec![];
    for function in exported_functions(&artifact("demo_vault")) {
        if bank.emergency(&[(&function, 0)], Rule::Close).is_ok() {
            closed.push(function);
        }
    }
    println!("closed: {closed:?}");
    assert_eq!(closed.len(), 6, "all but withdraw, repay and the constructor");

    for p in &people[..2] {
        bank.call(vault, "repay", p, 100 * UNIT).unwrap();
    }
    for (i, p) in people.iter().enumerate() {
        let n = (i as i128 + 1) * 1_000 * UNIT;
        bank.call(vault, "withdraw", p, n).unwrap();
        assert_eq!(bank.balance(p), n);
    }
    bank.call(vault, "withdraw", &bank.alice, 10_000 * UNIT).unwrap();
    assert_eq!(bank.balance(vault), 0, "nothing is stuck either");
    assert_eq!(bank.balance(&bank.guardian), 0);
}

/// The guards on record are enough to rebuild the live code from the original,
/// byte for byte: nobody has to trust the contract about what it installed.
#[test]
fn anyone_can_rebuild_the_patched_code() {
    let bank = Bank::new(1);
    let original = bank.live_code();
    bank.emergency(&[("borrow", 1), ("borrow_to", 2)], Rule::Cap(5_000)).unwrap();
    bank.emergency(&[("deposit", 1)], Rule::Close).unwrap();
    bank.emergency(&[("borrow", 1)], Rule::Cap(7)).unwrap();

    let mut code = original;
    for guard in bank.cliquet.fleet(&bank.tag).guards {
        let names: Vec<String> =
            guard.doors.iter().map(|d| soroban_sdk::Symbol::to_string(&d.function)).collect();
        let doors: Vec<_> = names
            .iter()
            .zip(guard.doors.iter())
            .map(|(name, d)| cliquet_patch::Door {
                name: name.as_bytes(),
                amount_arg: d.amount_arg,
            })
            .collect();
        let rule = match guard.rule {
            Rule::Close => cliquet_patch::Rule::Close,
            Rule::Cap(total) => cliquet_patch::Rule::Cap { total, counter: guard.number },
        };
        code = patch_offline(&code, &doors, rule).unwrap();
        let hash = bank.env.crypto().sha256(&Bytes::from_slice(&bank.env, &code)).to_bytes();
        assert_eq!(hash, guard.after);
    }
    assert_eq!(code, bank.live_code());
}
