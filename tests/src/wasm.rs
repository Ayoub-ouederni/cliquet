//! Looking at modules from the outside, with an independent parser.

/// Names of the functions a module exports.
pub fn exported_functions(module: &[u8]) -> Vec<String> {
    let mut names = Vec::new();
    for payload in wasmparser::Parser::new(0).parse_all(module) {
        if let wasmparser::Payload::ExportSection(s) = payload.unwrap() {
            for e in s.into_iter().map(|e| e.unwrap()) {
                if e.kind == wasmparser::ExternalKind::Func {
                    names.push(e.name.to_string());
                }
            }
        }
    }
    names
}

/// Runs the patch engine directly, outside any contract.
pub fn patch_offline(
    module: &[u8],
    doors: &[cliquet_patch::Door],
    rule: cliquet_patch::Rule,
) -> Result<Vec<u8>, cliquet_patch::PatchError> {
    struct Live<'a>(&'a [u8]);
    impl cliquet_patch::Source for Live<'_> {
        fn size(&self) -> u32 {
            self.0.len() as u32
        }
        fn read(&self, at: u32, out: &mut [u8]) {
            out.copy_from_slice(&self.0[at as usize..at as usize + out.len()]);
        }
    }
    struct Out<'a>(&'a [u8], Vec<u8>);
    impl cliquet_patch::Sink for Out<'_> {
        fn copy(&mut self, from: u32, to: u32) {
            self.1.extend(&self.0[from as usize..to as usize]);
        }
        fn write(&mut self, bytes: &[u8]) {
            self.1.extend(bytes);
        }
    }
    let mut out = Out(module, Vec::new());
    cliquet_patch::patch(&Live(module), doors, rule, &mut out)?;
    Ok(out.1)
}

/// A module cut into what a patch may touch and what it may not.
#[derive(PartialEq, Eq)]
pub struct Anatomy {
    /// Every section except functions, exports and code, whole.
    pub untouched: Vec<Vec<u8>>,
    pub function_types: Vec<u32>,
    pub exports: Vec<(String, u32)>,
    pub bodies: Vec<Vec<u8>>,
}

pub fn anatomy(module: &[u8]) -> Anatomy {
    use wasmparser::{Parser, Payload::*};
    let mut a =
        Anatomy { untouched: vec![], function_types: vec![], exports: vec![], bodies: vec![] };
    for payload in Parser::new(0).parse_all(module) {
        let payload = payload.expect("valid Wasm");
        match &payload {
            FunctionSection(s) => {
                a.function_types.extend(s.clone().into_iter().map(|t| t.unwrap()))
            }
            ExportSection(s) => a.exports.extend(
                s.clone().into_iter().map(|e| e.unwrap()).map(|e| (e.name.to_string(), e.index)),
            ),
            CodeSectionEntry(body) => a.bodies.push(module[body.range()].to_vec()),
            CodeSectionStart { .. } => {}
            other => {
                if let Some((_, range)) = other.as_section() {
                    a.untouched.push(module[range].to_vec());
                }
            }
        }
    }
    a
}

/// Panics unless `after` is `before` plus guards on `doors`, and nothing else.
pub fn assert_only_guards_added(before: &[u8], after: &[u8], doors: &[&str]) {
    let (a, b) = (anatomy(before), anatomy(after));
    let old = a.bodies.len();
    assert!(a.untouched == b.untouched, "another section changed");
    assert!(a.bodies == b.bodies[..old], "an existing function changed");
    assert!(a.function_types == b.function_types[..old], "an existing type changed");
    assert_eq!(b.bodies.len(), old + doors.len());
    assert_eq!(a.exports.len(), b.exports.len());
    for ((name, was), (same_name, is)) in a.exports.iter().zip(&b.exports) {
        assert_eq!(name, same_name);
        assert_eq!(was != is, doors.contains(&name.as_str()), "export {name}");
    }
}
