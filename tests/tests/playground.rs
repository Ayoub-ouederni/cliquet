//! The contract that gives every visitor of the demo a bank of their own.

use cliquet::Rule;
use cliquet_tests::*;
use soroban_sdk::{
    contracttype, testutils::Address as _, vec, Address, Bytes, IntoVal, String, TryFromVal, Val,
    Vec as SorobanVec,
};

#[contracttype]
struct PlaygroundBank {
    tag: String,
    vaults: SorobanVec<Address>,
}

fn create(bank: &Bank, playground: &Address, visitor: &Address, name: &str) -> PlaygroundBank {
    let env = &bank.env;
    let mut config = bank.cliquet.fleet(&bank.tag).config;
    config.guardians = vec![env, visitor.clone()];
    let code = Bytes::from_slice(env, &artifact("demo_vault"));
    let mut args: SorobanVec<Val> = vec![env];
    args.push_back(bank.cliquet.address.to_val());
    args.push_back(visitor.to_val()); // team
    args.push_back(visitor.to_val()); // customer
    args.push_back(String::from_str(env, name).to_val());
    args.push_back(code.to_val());
    args.push_back(config.into_val(env));
    args.push_back(bank.token.to_val());
    args.push_back(3u32.into());
    args.push_back((500 * UNIT).into_val(env));
    let made = call(env, playground, "create_bank", args).unwrap();
    PlaygroundBank::try_from_val(env, &made).unwrap()
}

#[test]
fn two_visitors_do_not_disturb_each_other() {
    let bank = Bank::new(1);
    let env = &bank.env;
    let playground = env.register(artifact("cliquet_playground").as_slice(), ());
    let [ana, ben] = [(); 2].map(|_| Address::generate(env));
    for visitor in [&ana, &ben] {
        bank.mint(visitor, 1_500 * UNIT);
    }
    let hers = create(&bank, &playground, &ana, "visit");
    let his = create(&bank, &playground, &ben, "visit");
    assert_ne!(hers.tag, his.tag);
    assert_eq!((hers.vaults.len(), his.vaults.len()), (3, 3));
    for vault in hers.vaults.iter().chain(his.vaults.iter()) {
        assert_eq!(bank.balance(&vault), 500 * UNIT);
    }

    // She closes her doors. His stay open, and he cannot touch hers.
    let code = Bytes::from_slice(env, &artifact("demo_vault"));
    let doors = doors_of(&bank.env, &[("borrow", 1)]);
    let close = Rule::Close;
    let refused = bank.cliquet.try_emergency(&hers.tag, &ben, &code, &doors, &close, &None);
    assert_eq!(refused, Err(Ok(cliquet::Error::NotGuardian)));
    bank.cliquet.emergency(&hers.tag, &ana, &code, &doors, &close, &hers.vaults.first());
    for vault in hers.vaults.iter() {
        let closed = bank.call(&vault, "borrow", &bank.thief, UNIT);
        assert_eq!(closed, Err(Refusal::Contract(cliquet_patch::ERR_CLOSED)));
    }
    assert!(bank.call(&his.vaults.get(0).unwrap(), "borrow", &bank.thief, UNIT).is_ok());

    // The customer leaves through the front door.
    let out = bank.call(&hers.vaults.get(0).unwrap(), "withdraw", &ana, 500 * UNIT);
    assert_eq!(out, Ok(0));
}
