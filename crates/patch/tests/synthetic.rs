//! The engine on small hand-written modules, including shapes that no compiler
//! would normally produce.

use cliquet_patch::*;

struct Bytes(Vec<u8>);

impl Source for Bytes {
    fn size(&self) -> u32 {
        self.0.len() as u32
    }
    fn read(&self, at: u32, out: &mut [u8]) {
        out.copy_from_slice(&self.0[at as usize..at as usize + out.len()]);
    }
}

struct Out<'a>(&'a [u8], Vec<u8>);

impl Sink for Out<'_> {
    fn copy(&mut self, from: u32, to: u32) {
        self.1.extend(&self.0[from as usize..to as usize]);
    }
    fn write(&mut self, bytes: &[u8]) {
        self.1.extend(bytes);
    }
}

fn run(module: &[u8], doors: &[Door], rule: Rule) -> Result<Vec<u8>, PatchError> {
    let src = Bytes(module.to_vec());
    let mut out = Out(module, Vec::new());
    patch(&src, doors, rule, &mut out)?;
    wasmparser::validate(&out.1).expect("the patched module is valid Wasm");
    Ok(out.1)
}

fn door(name: &str, arg: u32) -> Door<'_> {
    Door { name: name.as_bytes(), arg }
}

const CAP: Rule = Rule::Cap { total: 1000, counter: 7 };

const STORAGE: &str = r#"
    (import "l" "0" (func $has (param i64 i64) (result i64)))
    (import "l" "1" (func $get (param i64 i64) (result i64)))
    (import "l" "_" (func $put (param i64 i64 i64) (result i64)))"#;

/// Every other host call a guard can make.
const THE_REST: &str = r#"
    (import "x" "4" (func (result i64)))
    (import "x" "3" (func (result i64)))
    (import "x" "0" (func (param i64 i64) (result i64)))
    (import "v" "3" (func (param i64) (result i64)))
    (import "v" "1" (func (param i64 i64) (result i64)))
    (import "m" "1" (func (param i64 i64) (result i64)))
    (import "b" "j" (func (param i64 i64) (result i64)))"#;

const FIELD: &[u8] = b"request_type";

/// Every rule, with the numbers that take the most room.
fn every_rule() -> [Rule<'static>; 6] {
    let (total, counter) = (CAP_LIMIT - 1, COUNTER_LIMIT - 1);
    [
        Rule::Close,
        Rule::Cap { total, counter },
        Rule::CapPer { total, period: Period::Seconds(MAX_PERIOD), counter },
        Rule::CapPer { total, period: Period::Ledgers(MAX_PERIOD - 1), counter },
        Rule::Distinct { other: 0 },
        Rule::Without { field: FIELD, value: u32::MAX },
    ]
}

fn module(body: &str) -> Vec<u8> {
    wat::parse_str(format!("(module {body})")).unwrap()
}

fn two_doors() -> Vec<u8> {
    module(&format!(
        r#"{STORAGE}
        (memory (export "memory") 1)
        (func $a (param i64 i64) (result i64) local.get 0)
        (func $b (param i64) (result i64) local.get 0)
        (func $c (result i64) i64.const 2)
        (export "alpha" (func $a)) (export "beta" (func $b)) (export "gamma" (func $c))
        (export "beta_again" (func $b))
        (data (i32.const 0) "hello")"#
    ))
}

/// (export name, function index) pairs.
fn exports(module: &[u8]) -> Vec<(String, u32)> {
    let mut all = Vec::new();
    for payload in wasmparser::Parser::new(0).parse_all(module) {
        if let wasmparser::Payload::ExportSection(s) = payload.unwrap() {
            all.extend(s.into_iter().map(|e| e.unwrap()).map(|e| (e.name.to_string(), e.index)));
        }
    }
    all
}

fn bodies(module: &[u8]) -> Vec<Vec<u8>> {
    let mut all = Vec::new();
    for payload in wasmparser::Parser::new(0).parse_all(module) {
        if let wasmparser::Payload::CodeSectionEntry(body) = payload.unwrap() {
            all.push(module[body.range()].to_vec());
        }
    }
    all
}

#[test]
fn only_the_doors_move() {
    let before = two_doors();
    // Listed in the opposite order from the export section, on purpose.
    let after = run(&before, &[door("gamma", 0), door("alpha", 0)], Rule::Close).unwrap();
    assert_eq!(bodies(&after)[..3], bodies(&before)[..]);
    assert_eq!(bodies(&after).len(), 5);
    let expected = [("memory", 0), ("alpha", 7), ("beta", 4), ("gamma", 6), ("beta_again", 4)];
    assert_eq!(exports(&after), expected.map(|(n, i)| (n.to_string(), i)));
}

#[test]
fn two_names_for_one_function_are_two_doors() {
    let after = run(&two_doors(), &[door("beta", 0)], Rule::Close).unwrap();
    assert_eq!(exports(&after)[2].1, 6);
    assert_eq!(exports(&after)[4].1, 4, "the other name still leads to the original");
}

#[test]
fn guards_stack() {
    let one = run(&two_doors(), &[door("alpha", 1)], CAP).unwrap();
    let two = run(&one, &[door("alpha", 0), door("beta", 0)], CAP).unwrap();
    assert_eq!(bodies(&two)[..4], bodies(&one)[..]);
}

#[test]
fn refusals_have_names() {
    let m = two_doors();
    let refused = |doors: &[Door], rule| run(&m, doors, rule).unwrap_err();
    let cap = |total, counter| Rule::Cap { total, counter };
    assert_eq!(refused(&[], Rule::Close), PatchError::DoorCount);
    assert_eq!(refused(&[door("alpha", 0); 9], Rule::Close), PatchError::DoorCount);
    assert_eq!(refused(&[door("beta", 0); 2], Rule::Close), PatchError::DuplicateDoor);
    assert_eq!(refused(&[door("alph", 0)], Rule::Close), PatchError::UnknownFunction);
    assert_eq!(refused(&[door("memory", 0)], Rule::Close), PatchError::UnknownFunction);
    assert_eq!(refused(&[door("alpha", 2)], CAP), PatchError::NoSuchArgument);
    assert_eq!(refused(&[door("gamma", 0)], CAP), PatchError::NoSuchArgument);
    assert_eq!(refused(&[door("alpha", 0)], cap(-1, 0)), PatchError::BadCap);
    assert_eq!(refused(&[door("alpha", 0)], cap(CAP_LIMIT, 0)), PatchError::BadCap);
    assert_eq!(refused(&[door("alpha", 0)], cap(1, COUNTER_LIMIT)), PatchError::BadCounter);
}

#[test]
fn unsupported_shapes_are_refused() {
    let no_storage = module(r#"(func (export "f") (param i64) (result i64) local.get 0)"#);
    assert_eq!(run(&no_storage, &[door("f", 0)], CAP), Err(PatchError::NoStorage));
    assert!(run(&no_storage, &[door("f", 0)], Rule::Close).is_ok());

    let raw = module(
        r#"(func (export "int") (param i32) (result i64) i64.const 0)
           (func (export "none") (param i64))
           (func (export "two") (result i64 i64) i64.const 0 i64.const 0)"#,
    );
    for name in ["int", "none", "two"] {
        let e = run(&raw, &[door(name, 0)], Rule::Close);
        assert_eq!(e, Err(PatchError::UnsupportedSignature), "{name}");
        assert_eq!(exports_function(&Bytes(raw.clone()), name.as_bytes()), Ok(true));
    }

    let import = module(
        r#"(import "l" "0" (func $has (param i64 i64) (result i64)))
           (func) (export "has" (func $has))"#,
    );
    assert_eq!(run(&import, &[door("has", 0)], Rule::Close), Err(PatchError::UnsupportedSignature));
}

#[test]
fn largest_guards_fit() {
    let params = "i64 ".repeat(MAX_PARAMS as usize);
    let m = module(&format!(
        r#"{STORAGE}{THE_REST} (memory 1)
        (func (export "wide") (param {params}) (result i64) local.get 0)
        (data (i32.const 65000) "request_type")"#
    ));
    for rule in every_rule() {
        run(&m, &[door("wide", MAX_PARAMS - 1)], rule).unwrap();
    }
}

#[test]
fn rules_that_ask_too_much_are_refused() {
    let args = "(param i64 i64) (result i64) local.get 0";
    let full = module(&format!(
        r#"{STORAGE}{THE_REST} (memory 1) (func (export "f") {args})
        (data (i32.const 8) "request_typo request_type")"#
    ));
    let bare = module(&format!(r#"{STORAGE} (func (export "f") {args})"#));
    let f = [door("f", 0)];
    let per = |period| Rule::CapPer { total: 1, period, counter: 0 };
    let without = |field| Rule::Without { field, value: 4 };

    for n in [0, MAX_PERIOD + 1] {
        assert_eq!(run(&full, &f, per(Period::Seconds(n))), Err(PatchError::BadPeriod));
        assert_eq!(run(&full, &f, per(Period::Ledgers(n))), Err(PatchError::BadPeriod));
    }
    let bad_cap = Rule::CapPer { total: CAP_LIMIT, period: Period::Seconds(1), counter: 0 };
    assert_eq!(run(&full, &f, bad_cap), Err(PatchError::BadCap));
    assert_eq!(run(&bare, &f, per(Period::Seconds(1))), Err(PatchError::NoClock));
    assert_eq!(run(&bare, &f, per(Period::Ledgers(1))), Err(PatchError::NoClock));

    assert_eq!(run(&bare, &f, Rule::Distinct { other: 1 }), Err(PatchError::NoComparison));
    for other in [0, 2] {
        let e = run(&full, &f, Rule::Distinct { other });
        assert_eq!(e, Err(PatchError::NoSuchArgument), "itself, or nothing");
    }

    assert_eq!(run(&bare, &f, without(FIELD)), Err(PatchError::UnknownField), "no data at all");
    for unknown in [&b""[..], b"request_types", &[b'a'; MAX_NAME + 1]] {
        assert_eq!(run(&full, &f, without(unknown)), Err(PatchError::UnknownField));
    }
    let no_lists = module(&format!(
        r#"{STORAGE} (memory 1) (func (export "f") {args}) (data (i32.const 0) "request_type")"#
    ));
    assert_eq!(run(&no_lists, &f, without(FIELD)), Err(PatchError::NoLists));
}

/// The name of a field is found wherever it is, and its address is right.
#[test]
fn names_are_found_in_memory() {
    let address = |data: &str| {
        let m = module(&format!(
            r#"{STORAGE}{THE_REST} (memory 1)
            (func (export "f") (param i64) (result i64) local.get 0) {data}"#
        ));
        let rule = Rule::Without { field: b"aab", value: 0 };
        let after = run(&m, &[door("f", 0)], rule)?;
        // The guard starts with its locals, then the address as a constant.
        let guard = bodies(&after).pop().unwrap();
        assert_eq!(guard[..4], [1, 2, 0x7e, 0x42]);
        let value = guard[4..]
            .iter()
            .enumerate()
            .take_while(|(i, _)| *i == 0 || guard[4 + i - 1] & 0x80 != 0);
        Ok::<_, PatchError>(value.fold(0i64, |n, (i, b)| n | ((b & 0x7f) as i64) << (7 * i)) >> 32)
    };
    assert_eq!(address(r#"(data (i32.const 0) "aab")"#), Ok(0));
    assert_eq!(address(r#"(data (i32.const 40000) "aaab")"#), Ok(40001));
    assert_eq!(address(r#"(data (i32.const 9) "aa") (data (i32.const 70) "xaabaab")"#), Ok(71));
    let far = format!(r#"(data (i32.const 1000) "{}aab")"#, "aa".repeat(300));
    assert_eq!(address(&far), Ok(1600));
    assert_eq!(
        address(r#"(data (i32.const 9) "aa") (data (i32.const 11) "b")"#),
        Err(PatchError::UnknownField),
        "two pieces that touch are not searched as one"
    );
    assert_eq!(address(r#"(data "aab")"#), Err(PatchError::Malformed), "nowhere in memory yet");
}

/// Past 127 functions, indices take two bytes and every section size shifts.
#[test]
fn index_width_changes() {
    for functions in 118..=130 {
        let mut body = STORAGE.to_string();
        for i in 0..functions {
            body += &format!(r#"(func (export "f{i}") (param i64) (result i64) i64.const {i})"#);
        }
        let m = module(&body);
        let names: Vec<String> = (0..MAX_DOORS).map(|i| format!("f{}", i * 14)).collect();
        let doors: Vec<Door> = names.iter().map(|n| door(n, 0)).collect();
        let after = run(&m, &doors, CAP).unwrap();
        assert_eq!(bodies(&after)[..functions], bodies(&m)[..]);
    }
}

#[test]
fn truncated_or_corrupted_modules_never_panic() {
    let m = module(&format!(
        r#"{STORAGE}{THE_REST} (memory 1)
        (func $a (param i64 i64) (result i64) local.get 0) (export "alpha" (func $a))
        (data (i32.const 9) "request_type")"#
    ));
    let doors = [door("alpha", 1)];
    let attempt =
        |bad: &[u8], rule| patch(&Bytes(bad.to_vec()), &doors, rule, &mut Out(bad, vec![]));
    for rule in every_rule() {
        for n in 0..m.len() {
            // Cutting off the whole data section still leaves a valid module.
            assert!(attempt(&m[..n], rule).is_err() || wasmparser::validate(&m[..n]).is_ok());
        }
        for at in 0..m.len() {
            for bit in 0..8 {
                let mut bad = m.clone();
                bad[at] ^= 1 << bit;
                let _ = attempt(&bad, rule);
            }
        }
    }
}
