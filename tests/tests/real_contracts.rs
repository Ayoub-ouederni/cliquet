//! Contracts written by others and live on the public test network: does the
//! patch hold on code it was not designed around?
//!
//! Every exported function of every contract is patched with every rule. The
//! Soroban host must accept the result, and nothing but the guard may have
//! changed.

use cliquet::Config;
use cliquet_patch::{Door, PatchError, Period, Rule};
use cliquet_tests::*;
use soroban_sdk::{testutils::Address as _, vec, Address, Bytes, Env, Symbol};

const DAY: u32 = 86_400;
const RULES: [(&str, u32, Rule); 9] = [
    ("close", 0, Rule::Close),
    ("cap", 0, Rule::Cap { total: 10_000_000_000, counter: 0 }),
    ("cap", 1, Rule::Cap { total: 0, counter: 12_345 }),
    ("cap", 2, Rule::Cap { total: cliquet_patch::CAP_LIMIT - 1, counter: 99_999 }),
    (
        "per day",
        0,
        Rule::CapPer { total: 10_000_000_000, period: Period::Seconds(DAY), counter: 0 },
    ),
    ("per ledgers", 1, Rule::CapPer { total: 7, period: Period::Ledgers(17_280), counter: 99_999 }),
    ("distinct", 0, Rule::Distinct { other: 1 }),
    ("distinct", 2, Rule::Distinct { other: 0 }),
    ("without", 0, Rule::Without { field: b"request_type", value: 4 }),
];

/// A name the contract holds in memory, to stand for the field of a list.
fn some_field(code: &[u8]) -> &'static [u8] {
    let names: [&[u8]; 6] = [b"request_type", b"amount", b"admin", b"owner", b"key", b"a"];
    let function = &exported_functions(code)[0];
    let door = Door { name: function.as_bytes(), arg: 0 };
    let unknown = |field| {
        let rule = Rule::Without { field, value: 0 };
        patch_offline(code, &[door], rule) == Err(PatchError::UnknownField)
    };
    names.into_iter().find(|name| !unknown(name)).unwrap_or(names[0])
}

fn every_patch_is_accepted(shard: usize) {
    // For each rule: patches the host took, then the reasons not to make one.
    let mut tally = std::collections::BTreeMap::<&str, (u32, Vec<String>)>::new();
    for (name, code) in real_contracts().into_iter().skip(shard).step_by(4) {
        // `_` is an empty marker left by the SDK. It takes and returns nothing,
        // so the host cannot call it and there is no door to guard.
        for function in exported_functions(&code).into_iter().filter(|f| f != "_") {
            for (label, arg, rule) in RULES {
                let door = Door { name: function.as_bytes(), arg };
                let rule = match rule {
                    Rule::Without { value, .. } => {
                        Rule::Without { field: some_field(&code), value }
                    }
                    rule => rule,
                };
                let (accepted, reasons) = tally.entry(label).or_default();
                match patch_offline(&code, &[door], rule) {
                    Ok(patched) => {
                        assert_only_guards_added(&code, &patched, &[&function]);
                        let env = bench_env();
                        env.deployer().upload_contract_wasm(Bytes::from_slice(&env, &patched));
                        *accepted += 1;
                    }
                    Err(PatchError::NoSuchArgument) => {}
                    Err(
                        e @ (PatchError::NoClock
                        | PatchError::NoComparison
                        | PatchError::NoLists
                        | PatchError::UnknownField),
                    ) => {
                        let reason = format!("{name}: {e:?}");
                        if !reasons.contains(&reason) {
                            reasons.push(reason);
                        }
                    }
                    Err(e) => panic!("{name}.{function} {rule:?}: {e:?}"),
                }
            }
        }
    }
    for (label, (accepted, reasons)) in tally {
        println!("shard {shard}, {label}: {accepted} accepted. Not possible: {reasons:?}");
    }
}

#[test]
#[ignore = "run `npm run fetch-real` first"]
fn every_patch_is_accepted_0() {
    every_patch_is_accepted(0)
}
#[test]
#[ignore = "run `npm run fetch-real` first"]
fn every_patch_is_accepted_1() {
    every_patch_is_accepted(1)
}
#[test]
#[ignore = "run `npm run fetch-real` first"]
fn every_patch_is_accepted_2() {
    every_patch_is_accepted(2)
}
#[test]
#[ignore = "run `npm run fetch-real` first"]
fn every_patch_is_accepted_3() {
    every_patch_is_accepted(3)
}

/// What one transaction may write.
const WRITE_LIMIT: u32 = 132_096;

struct Cost {
    instructions: u64,
    memory: u64,
    written: u32,
}

/// The whole emergency, as one transaction would run it.
fn emergency_cost(env: &Env, code: &[u8], function: &str, rule: cliquet::Rule) -> Cost {
    let cliquet = CliquetClient::new(env, &env.register(artifact("cliquet").as_slice(), ()));
    let bytes = Bytes::from_slice(env, code);
    env.deployer().upload_contract_wasm(bytes.clone());
    let who = Address::generate(env);
    let other = exported_functions(code).into_iter().find(|f| f != function).unwrap();
    let config = Config {
        guardians: vec![env, who.clone()],
        signers: vec![env, who.clone()],
        threshold: 1,
        delay: 0,
        protected: vec![env, Symbol::new(env, &other)],
        keep_alive: 100_000,
    };
    let tag = cliquet.open(&who, &soroban_sdk::String::from_str(env, "real"), &bytes, &config);
    let doors = vec![env, cliquet::Door { function: Symbol::new(env, function), arg: 0 }];
    env.cost_estimate().budget().reset_unlimited();
    let hash = cliquet.emergency(&tag, &who, &bytes, &doors, &rule, &None);
    let budget = env.cost_estimate().budget();
    let cost = Cost {
        instructions: budget.cpu_instruction_cost(),
        memory: budget.memory_bytes_cost(),
        written: env.cost_estimate().resources().write_bytes,
    };

    // The contract installed exactly what the engine predicts off-chain.
    let door = [Door { name: function.as_bytes(), arg: 0 }];
    let mut field = String::new();
    let rule = for_the_engine(&rule, 0, &mut field);
    let predicted = Bytes::from_slice(env, &patch_offline(code, &door, rule).unwrap());
    assert_eq!(hash, env.crypto().sha256(&predicted).to_bytes());
    cost
}

#[test]
#[ignore = "run `npm run fetch-real` first"]
fn emergencies_fit_in_a_transaction() {
    let mut contracts = real_contracts();
    // The largest one again, padded to just under the size limit.
    if let Some((_, code)) = contracts.iter().max_by_key(|(_, c)| c.len()).cloned() {
        contracts.push(("(padded)".into(), pad(code, 130_000)));
    }
    println!("{:28}{:>9}{:>14}{:>6}{:>10}", "contract", "bytes", "instructions", "MiB", "written");
    for (name, code) in contracts {
        let functions = exported_functions(&code);
        let field = some_field(&code);
        for (label, _, wanted) in RULES.into_iter().filter(|(_, arg, _)| *arg == 0) {
            let wanted = match wanted {
                Rule::Without { value, .. } => Rule::Without { field, value },
                rule => rule,
            };
            let possible = |f: &&String| {
                let door = Door { name: f.as_bytes(), arg: 0 };
                !f.starts_with('_') && patch_offline(&code, &[door], wanted).is_ok()
            };
            let Some(function) = functions.iter().rfind(possible) else { continue };
            let env = bench_env();
            let rule = match wanted {
                Rule::Close => cliquet::Rule::Close,
                Rule::Cap { total, .. } => cliquet::Rule::Cap(total),
                Rule::CapPer { total, .. } => {
                    cliquet::Rule::CapPer(total, cliquet::Period::Seconds(DAY))
                }
                Rule::Distinct { other } => cliquet::Rule::Distinct(other),
                Rule::Without { field, value } => {
                    let field = std::str::from_utf8(field).unwrap();
                    cliquet::Rule::Without(Symbol::new(&env, field), value)
                }
            };
            let Cost { instructions, memory, written } =
                emergency_cost(&env, &code, function, rule);
            let mib = memory as f64 / 1048576.0;
            let name = format!("{name} {label}");
            println!("{name:28}{:>9}{instructions:>14}{mib:>6.1}{written:>10}", code.len());
            assert!(instructions < 200_000_000, "{name}: over half of the instructions");
            assert!(memory < 20 << 20, "{name}: over half of the memory");
            // The new code is written whole, so a large contract gets close.
            assert!(written <= WRITE_LIMIT, "{name}: too much to write");
        }
    }
}

/// Each patch writes the whole code and the list of guards, both a little
/// longer than the last time. How many fit, for contracts close to the limit?
#[test]
fn large_contracts_have_room_for_fewer_patches() {
    let room = |size: usize| {
        let bank = Bank::with_code(1, &pad(artifact("demo_vault"), size));
        bank.env.cost_estimate().disable_resource_limits();
        (0..32)
            .take_while(|_| {
                bank.emergency(&[("borrow", 1), ("borrow_to", 2)], cliquet::Rule::Cap(1)).is_ok()
                    && bank.env.cost_estimate().resources().write_bytes <= WRITE_LIMIT
            })
            .count()
    };
    let rooms = [105_000, 120_000, 130_000].map(room);
    println!("room for {rooms:?} patches of two functions");
    assert_eq!(rooms, [32, 15, 1]);
}

/// Grows a module with a custom section, which the host ignores.
fn pad(mut code: Vec<u8>, size: usize) -> Vec<u8> {
    let content = size - code.len() - 4;
    let leb = [content as u8 | 0x80, (content >> 7) as u8 | 0x80, (content >> 14) as u8];
    code.push(0);
    code.extend(leb);
    code.extend([1, b'z']);
    code.resize(size, 0);
    code
}
