//! Writes every shape of guard, for `prove.py` to read back.
//!
//! A guard depends on the rule, on how many arguments the function takes, and
//! on which one it looks at. Its size may change with the numbers in the rule,
//! but its instructions do not. So each shape comes with several sets of
//! numbers, and the proof finds out by itself where they went.

use cliquet_patch::{
    patch, Door, Period, Rule, Sink, Source, CAP_LIMIT, COUNTER_LIMIT, MAX_PERIOD,
};
use std::fmt::Write;

/// The Soroban SDK gives a function ten arguments at most.
const MOST_ARGUMENTS: u32 = 10;

struct Module(Vec<u8>);

impl Source for Module {
    fn size(&self) -> u32 {
        self.0.len() as u32
    }
    fn read(&self, at: u32, out: &mut [u8]) {
        out.copy_from_slice(&self.0[at as usize..at as usize + out.len()]);
    }
}

struct Patched<'a>(&'a [u8], Vec<u8>);

impl Sink for Patched<'_> {
    fn copy(&mut self, from: u32, to: u32) {
        self.1.extend(&self.0[from as usize..to as usize]);
    }
    fn write(&mut self, bytes: &[u8]) {
        self.1.extend(bytes);
    }
}

/// A contract with one function for each number of arguments: `f0`, `f1`, ...
fn contract() -> Module {
    let calls = [
        ("l", "0", 2),
        ("l", "1", 2),
        ("l", "_", 3),
        ("x", "4", 0),
        ("x", "3", 0),
        ("x", "0", 2),
        ("v", "3", 1),
        ("v", "1", 2),
        ("m", "1", 2),
        ("b", "j", 2),
    ];
    let params = |n: u32| "(param i64)".repeat(n as usize);
    let mut text = String::from("(module ");
    for (module, name, n) in calls {
        write!(text, r#"(import "{module}" "{name}" (func {} (result i64)))"#, params(n)).unwrap();
    }
    text += "(memory 17)";
    for n in 0..=MOST_ARGUMENTS {
        write!(text, r#"(func (export "f{n}") {} (result i64) i64.const 2)"#, params(n)).unwrap();
    }
    text += r#"(data (i32.const 1048576) "amountrequest_typekind"))"#;
    Module(wat::parse_str(text).expect("a module"))
}

/// Numbers for the rules: a cap, a period, a counter, and an item to refuse.
const NUMBERS: [(i128, u32, u32, (&str, u32)); 4] = [
    (0, 1, 0, ("kind", 0)),
    (1_000, 3_600, 7, ("request_type", 4)),
    (CAP_LIMIT - 1, MAX_PERIOD, COUNTER_LIMIT - 1, ("request_type", u32::MAX)),
    (1_234_567_891, 86_399, 31_415, ("amount", 65_537)),
];

fn main() {
    let contract = contract();
    // One line for each guard: its shape, its numbers, and the module it is in.
    let write = |shape: &str, params: u32, arg: u32, numbers: &str, rule: Rule| {
        let name = format!("f{params}");
        let mut out = Patched(&contract.0, Vec::new());
        let door = [Door { name: name.as_bytes(), arg }];
        patch(&contract, &door, rule, &mut out).unwrap_or_else(|e| panic!("{rule:?}: {e:?}"));
        let hex: String = out.1.iter().map(|byte| format!("{byte:02x}")).collect();
        println!("{shape} {params} {arg} {numbers} {hex}");
    };
    for params in 0..=MOST_ARGUMENTS {
        write("Close", params, 0, "-", Rule::Close);
        for arg in 0..params {
            for (total, period, counter, (field, value)) in NUMBERS {
                let cap = format!("total={total},counter={counter}");
                write("Cap", params, arg, &cap, Rule::Cap { total, counter });
                for (shape, clock) in [
                    ("CapPerSeconds", Period::Seconds(period)),
                    ("CapPerLedgers", Period::Ledgers(period)),
                ] {
                    let numbers = format!("{cap},period={period}");
                    let rule = Rule::CapPer { total, period: clock, counter };
                    write(shape, params, arg, &numbers, rule);
                }
                let numbers = format!("field={field},value={value}");
                let rule = Rule::Without { field: field.as_bytes(), value };
                write("Without", params, arg, &numbers, rule);
            }
            for other in (0..params).filter(|other| *other != arg) {
                let numbers = format!("other={other}");
                write("Distinct", params, arg, &numbers, Rule::Distinct { other });
            }
        }
    }
}
