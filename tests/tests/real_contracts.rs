//! Contracts written by others and live on the public test network: does the
//! patch hold on code it was not designed around?
//!
//! Every exported function of every contract is patched four ways. The Soroban
//! host must accept the result, and nothing but the guard may have changed.

use cliquet::Config;
use cliquet_patch::{Door, PatchError, Rule};
use cliquet_tests::*;
use soroban_sdk::{testutils::Address as _, vec, Address, Bytes, Env, Symbol};

const RULES: [(u32, Rule); 4] = [
    (0, Rule::Close),
    (0, Rule::Cap { total: 10_000_000_000, counter: 0 }),
    (1, Rule::Cap { total: 0, counter: 12_345 }),
    (2, Rule::Cap { total: cliquet_patch::CAP_LIMIT - 1, counter: 99_999 }),
];

fn every_patch_is_accepted(shard: usize) {
    let (mut accepted, mut no_such_argument) = (0, 0);
    for (name, code) in real_contracts().into_iter().skip(shard).step_by(4) {
        // `_` is an empty marker left by the SDK. It takes and returns nothing,
        // so the host cannot call it and there is no door to guard.
        for function in exported_functions(&code).into_iter().filter(|f| f != "_") {
            for (amount_arg, rule) in RULES {
                let door = Door { name: function.as_bytes(), amount_arg };
                match patch_offline(&code, &[door], rule) {
                    Ok(patched) => {
                        assert_only_guards_added(&code, &patched, &[&function]);
                        let env = bench_env();
                        env.deployer().upload_contract_wasm(Bytes::from_slice(&env, &patched));
                        accepted += 1;
                    }
                    Err(PatchError::NoSuchArgument) => no_such_argument += 1,
                    Err(e) => panic!("{name}.{function} {rule:?}: {e:?}"),
                }
            }
        }
    }
    println!("shard {shard}: {accepted} accepted, {no_such_argument} without that argument");
}

#[test]
fn every_patch_is_accepted_0() {
    every_patch_is_accepted(0)
}
#[test]
fn every_patch_is_accepted_1() {
    every_patch_is_accepted(1)
}
#[test]
fn every_patch_is_accepted_2() {
    every_patch_is_accepted(2)
}
#[test]
fn every_patch_is_accepted_3() {
    every_patch_is_accepted(3)
}

/// The whole emergency, as one transaction would run it.
fn emergency_cost(env: &Env, code: &[u8], function: &str, rule: cliquet::Rule) -> (u64, u64) {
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
    let doors = vec![env, cliquet::Door { function: Symbol::new(env, function), amount_arg: 0 }];
    env.cost_estimate().budget().reset_unlimited();
    let hash = cliquet.emergency(&tag, &who, &bytes, &doors, &rule, &None);
    let budget = env.cost_estimate().budget();
    let cost = (budget.cpu_instruction_cost(), budget.memory_bytes_cost());

    // The contract installed exactly what the engine predicts off-chain.
    let door = [Door { name: function.as_bytes(), amount_arg: 0 }];
    let rule = match rule {
        cliquet::Rule::Close => Rule::Close,
        cliquet::Rule::Cap(total) => Rule::Cap { total, counter: 0 },
    };
    let predicted = Bytes::from_slice(env, &patch_offline(code, &door, rule).unwrap());
    assert_eq!(hash, env.crypto().sha256(&predicted).to_bytes());
    cost
}

#[test]
fn emergencies_fit_in_a_transaction() {
    let mut contracts = real_contracts();
    // The largest one again, padded to just under the size limit.
    if let Some((_, code)) = contracts.iter().max_by_key(|(_, c)| c.len()).cloned() {
        contracts.push(("(padded)".into(), pad(code, 130_000)));
    }
    println!("{:20}{:>9}{:>16}{:>12}", "contract", "bytes", "instructions", "MiB");
    for (name, code) in contracts {
        let takes_an_argument = |f: &str| {
            let door = Door { name: f.as_bytes(), amount_arg: 0 };
            patch_offline(&code, &[door], RULES[1].1).is_ok()
        };
        let functions = exported_functions(&code);
        let function = functions.iter().rfind(|f| !f.starts_with("__") && takes_an_argument(f));
        let (rule, function) = match function {
            Some(f) => (cliquet::Rule::Cap(1), f),
            None => (cliquet::Rule::Close, functions.last().unwrap()),
        };
        let (cpu, mem) = emergency_cost(&bench_env(), &code, function, rule);
        println!("{name:20}{:>9}{cpu:>16}{:>12.1}", code.len(), mem as f64 / 1048576.0);
        assert!(cpu < 200_000_000 && mem < 20 << 20, "{name} costs over half the network limit");
    }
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
