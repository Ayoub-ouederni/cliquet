//! Builds an emergency patch for a Soroban contract that can only refuse.
//!
//! Given the Wasm of a live contract, [`patch`] produces the same module with
//! one small *guard* function added per guarded export ("door"). Nothing that
//! was already in the module changes:
//!
//! * the guards are appended after the last function, so no index moves;
//! * the existing function bodies are copied byte for byte;
//! * the guarded exports are pointed at their guard, which either returns an
//!   error or calls the original function with the same arguments.
//!
//! A guarded call that succeeds has therefore run the original function on the
//! original arguments. Stacking guards can only refuse more, never less: that
//! is the ratchet.
//!
//! The crate has no dependencies and no allocator. The on-chain contract, the
//! browser and the command line all run this same code, so anyone can predict
//! the exact bytes the contract will install.

#![no_std]
#![forbid(unsafe_code)]

mod code;
mod encode;
mod guard;
mod module;
mod read;

use encode::{uleb_len, Buf};
use module::{Module, Target};

/// Most doors one rule can cover.
pub const MAX_DOORS: usize = 8;
/// Longest name of a Soroban contract function, or of a field.
pub const MAX_NAME: usize = 32;
/// Most parameters a guarded function can have (the Soroban host limit).
pub const MAX_PARAMS: u32 = 32;
/// Caps must stay below this. Soroban packs smaller amounts directly in the
/// argument, where a guard can read them; larger ones are always refused.
pub const CAP_LIMIT: i128 = 1 << 55;
/// The longest period of a cap, in seconds or in ledgers: 366 days of seconds.
pub const MAX_PERIOD: u32 = 366 * 24 * 60 * 60;
/// Counter numbers must stay below this (five digits in the storage key).
pub const COUNTER_LIMIT: u32 = 100_000;

/// Contract error returned by a closed door.
pub const ERR_CLOSED: u32 = 9001;
/// Contract error returned when the amount is negative, too large to be
/// packed, or not an `i128`/`u128` at all.
pub const ERR_AMOUNT: u32 = 9002;
/// Contract error returned when a call would go past the total cap.
pub const ERR_CAP_REACHED: u32 = 9003;
/// Contract error returned when two arguments that must differ are the same.
pub const ERR_SAME: u32 = 9004;
/// Contract error returned when a list holds an item the rule refuses.
pub const ERR_ITEM: u32 = 9005;

/// Random access to the module being patched.
pub trait Source {
    /// Size of the module in bytes.
    fn size(&self) -> u32;
    /// Fills `out` with the bytes starting at `at`. Never called out of range.
    fn read(&self, at: u32, out: &mut [u8]);
}

/// Receives the patched module, in order.
pub trait Sink {
    /// Appends bytes `from..to` of the source, unchanged.
    fn copy(&mut self, from: u32, to: u32);
    /// Appends new bytes.
    fn write(&mut self, bytes: &[u8]);
}

/// An exported function to guard.
#[derive(Clone, Copy, Debug)]
pub struct Door<'a> {
    pub name: &'a [u8],
    /// Position of the argument the rule looks at: the amount for a cap, the
    /// list for [`Rule::Without`]. Ignored by [`Rule::Close`].
    pub arg: u32,
}

/// The closed list of rules a guard can apply.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Rule<'a> {
    /// Refuse every call.
    Close,
    /// Let calls through until their amounts add up to `total`, counted
    /// together over all the doors of the same patch.
    ///
    /// The running total lives in the instance storage of each guarded
    /// contract, under a key derived from `counter`.
    Cap { total: i128, counter: u32 },
    /// The same cap, but the count goes down with time, by `total` over each
    /// `period`. At most `total` goes through at once, and at most twice that
    /// over any stretch of one period.
    CapPer { total: i128, period: Period, counter: u32 },
    /// Refuse when the argument equals the one at position `other`.
    Distinct { other: u32 },
    /// Refuse when any item of the list has this value in this field. The
    /// items are structures, and the field holds a `u32`.
    Without { field: &'a [u8], value: u32 },
}

/// A length of time, on a clock the contract already reads: a guard can only
/// make the host calls its contract imports.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Period {
    Seconds(u32),
    Ledgers(u32),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PatchError {
    /// Not a Wasm module, or one that is not shaped like a Soroban contract.
    Malformed,
    /// No doors, or more than [`MAX_DOORS`].
    DoorCount,
    /// The same door is listed twice.
    DuplicateDoor,
    /// The module does not export a function with that name.
    UnknownFunction,
    /// The function does not take and return plain Soroban values.
    UnsupportedSignature,
    /// The function has no argument at that position, or not two different ones.
    NoSuchArgument,
    /// The cap is negative or not below [`CAP_LIMIT`].
    BadCap,
    /// The period is zero or above [`MAX_PERIOD`].
    BadPeriod,
    /// The counter number is not below [`COUNTER_LIMIT`].
    BadCounter,
    /// A cap needs storage, and the module never imports the storage calls.
    NoStorage,
    /// The module never reads the clock the period is on.
    NoClock,
    /// The module never imports the call that compares two values.
    NoComparison,
    /// The module never imports the calls that read a list of structures.
    NoLists,
    /// The name of the field is nowhere in the module's data.
    UnknownField,
}

/// Writes to `out` the module `src` with `rule` applied to every door.
pub fn patch<S: Source, O: Sink>(
    src: &S,
    doors: &[Door],
    rule: Rule,
    out: &mut O,
) -> Result<(), PatchError> {
    check_request(doors, rule)?;
    let module = Module::scan(src)?;
    let mut targets = [Target::default(); MAX_DOORS];
    let targets = &mut targets[..doors.len()];
    module.locate(src, doors, targets)?;

    let field_at = match rule {
        Rule::Without { field, .. } => module.address_of(src, field)?,
        _ => 0,
    };
    let mut bodies = Buf::<{ MAX_DOORS * code::MAX_BODY }>::new();
    for (door, target) in doors.iter().zip(targets.iter()) {
        guard::body(&mut bodies, door, target, rule, &module.host, field_at)?;
    }

    write_functions(&module, targets, out);
    write_exports(&module, targets, out);
    write_code(&module, targets, bodies.as_slice(), out);
    out.copy(module.code.end, src.size());
    Ok(())
}

/// Tells whether the module exports a function called `name`.
pub fn exports_function<S: Source>(src: &S, name: &[u8]) -> Result<bool, PatchError> {
    let door = [Door { name, arg: 0 }];
    match Module::scan(src)?.locate(src, &door, &mut [Target::default()]) {
        Ok(()) | Err(PatchError::UnsupportedSignature) => Ok(true),
        Err(PatchError::UnknownFunction) => Ok(false),
        Err(e) => Err(e),
    }
}

fn check_request(doors: &[Door], rule: Rule) -> Result<(), PatchError> {
    if doors.is_empty() || doors.len() > MAX_DOORS {
        return Err(PatchError::DoorCount);
    }
    for (i, door) in doors.iter().enumerate() {
        if doors[..i].iter().any(|other| other.name == door.name) {
            return Err(PatchError::DuplicateDoor);
        }
    }
    if let Rule::CapPer { period: Period::Seconds(n) | Period::Ledgers(n), .. } = rule {
        if n == 0 || n > MAX_PERIOD {
            return Err(PatchError::BadPeriod);
        }
    }
    if let Rule::Cap { total, counter } | Rule::CapPer { total, counter, .. } = rule {
        if !(0..CAP_LIMIT).contains(&total) {
            return Err(PatchError::BadCap);
        }
        if counter >= COUNTER_LIMIT {
            return Err(PatchError::BadCounter);
        }
    }
    Ok(())
}

/// Function section: declare one more function per door, with the same type as
/// the function it guards.
fn write_functions<O: Sink>(m: &Module, targets: &[Target], out: &mut O) {
    out.copy(0, m.functions.start);
    let mut types = Buf::<{ MAX_DOORS * 5 }>::new();
    for t in targets {
        types.uleb(t.type_index);
    }
    let count = m.function_count + targets.len() as u32;
    let kept = m.functions.end - m.function_entries;
    let mut head = Buf::<11>::new();
    head.byte(module::FUNCTION);
    head.uleb(uleb_len(count) + kept + types.len());
    head.uleb(count);
    out.write(head.as_slice());
    out.copy(m.function_entries, m.functions.end);
    out.write(types.as_slice());
    out.copy(m.functions.end, m.exports.start);
}

/// Export section: same names, same order, but the doors now lead to their
/// guard.
fn write_exports<O: Sink>(m: &Module, targets: &[Target], out: &mut O) {
    let guard_index = |i: usize| m.import_count + m.function_count + i as u32;
    let mut size = m.exports.end - m.exports.body;
    for (i, t) in targets.iter().enumerate() {
        size = size - (t.index_end - t.index_at) + uleb_len(guard_index(i));
    }
    let mut head = Buf::<6>::new();
    head.byte(module::EXPORT);
    head.uleb(size);
    out.write(head.as_slice());

    // The doors come in any order; the section has to be written in its own.
    let mut at = m.exports.body;
    for _ in targets {
        let next = targets.iter().enumerate().filter(|(_, t)| t.index_at >= at);
        if let Some((i, t)) = next.min_by_key(|(_, t)| t.index_at) {
            out.copy(at, t.index_at);
            let mut index = Buf::<5>::new();
            index.uleb(guard_index(i));
            out.write(index.as_slice());
            at = t.index_end;
        }
    }
    out.copy(at, m.exports.end);
    out.copy(m.exports.end, m.code.start);
}

/// Code section: every existing body unchanged, then the guards.
fn write_code<O: Sink>(m: &Module, targets: &[Target], bodies: &[u8], out: &mut O) {
    let count = m.function_count + targets.len() as u32;
    let kept = m.code.end - m.code_entries;
    let mut head = Buf::<11>::new();
    head.byte(module::CODE);
    head.uleb(uleb_len(count) + kept + bodies.len() as u32);
    head.uleb(count);
    out.write(head.as_slice());
    out.copy(m.code_entries, m.code.end);
    out.write(bodies);
}
