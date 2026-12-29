//! Runs the patch engine on host-side bytes, so that a contract of 128 KiB is
//! never loaded into this contract's own memory.

use cliquet_patch::{self as patch, Sink, Source, MAX_DOORS, MAX_NAME};
use soroban_sdk::{xdr::ToXdr, Bytes, Env, Symbol, Vec};

use crate::{Door, Error, Period, Rule};

struct Live<'a>(&'a Bytes);

impl Source for Live<'_> {
    fn size(&self) -> u32 {
        self.0.len()
    }

    fn read(&self, at: u32, out: &mut [u8]) {
        self.0.slice(at..at + out.len() as u32).copy_into_slice(out);
    }
}

struct Patched<'a> {
    live: &'a Bytes,
    out: Bytes,
}

impl Sink for Patched<'_> {
    fn copy(&mut self, from: u32, to: u32) {
        self.out.append(&self.live.slice(from..to));
    }

    fn write(&mut self, bytes: &[u8]) {
        self.out.extend_from_slice(bytes);
    }
}

/// The name of a function or of a field, copied out of its `Symbol`.
#[derive(Clone, Copy)]
pub struct Name {
    bytes: [u8; MAX_NAME],
    len: usize,
}

impl Name {
    const EMPTY: Name = Name { bytes: [0; MAX_NAME], len: 0 };

    pub fn new(env: &Env, symbol: &Symbol) -> Name {
        // As XDR: four bytes of type, four of length, then the characters.
        let xdr = symbol.clone().to_xdr(env);
        let len = xdr.get_unchecked(7) as usize;
        let mut bytes = [0; MAX_NAME];
        xdr.slice(8..8 + len as u32).copy_into_slice(&mut bytes[..len]);
        Name { bytes, len }
    }

    pub fn as_bytes(&self) -> &[u8] {
        &self.bytes[..self.len]
    }

    /// Names starting with two underscores belong to the host: constructors,
    /// account checks and whatever comes next.
    pub fn is_reserved(&self) -> bool {
        self.as_bytes().starts_with(b"__")
    }
}

/// Returns `live` with `rule` applied to `doors`.
pub fn patched(
    env: &Env,
    live: &Bytes,
    doors: &Vec<Door>,
    rule: &Rule,
    counter: u32,
) -> Result<Bytes, Error> {
    let count = doors.len() as usize;
    if count > MAX_DOORS {
        return Err(Error::BadDoorCount);
    }
    let mut names = [Name::EMPTY; MAX_DOORS];
    let mut args = [0; MAX_DOORS];
    for (i, door) in doors.iter().enumerate() {
        names[i] = Name::new(env, &door.function);
        args[i] = door.arg;
    }
    let plain: [patch::Door; MAX_DOORS] =
        core::array::from_fn(|i| patch::Door { name: names[i].as_bytes(), arg: args[i] });
    let field = match rule {
        Rule::Without(field, _) => Name::new(env, field),
        _ => Name::EMPTY,
    };
    let rule = match rule {
        Rule::Close => patch::Rule::Close,
        Rule::Cap(total) => patch::Rule::Cap { total: *total, counter },
        Rule::CapPer(total, period) => {
            let period = match period {
                Period::Seconds(n) => patch::Period::Seconds(*n),
                Period::Ledgers(n) => patch::Period::Ledgers(*n),
            };
            patch::Rule::CapPer { total: *total, period, counter }
        }
        Rule::Distinct(other) => patch::Rule::Distinct { other: *other },
        Rule::Without(_, value) => patch::Rule::Without { field: field.as_bytes(), value: *value },
    };
    let mut sink = Patched { live, out: Bytes::new(env) };
    patch::patch(&Live(live), &plain[..count], rule, &mut sink)?;
    Ok(sink.out)
}

/// Tells whether `code` exports `function`.
pub fn exports(env: &Env, code: &Bytes, function: &Symbol) -> Result<bool, Error> {
    let name = Name::new(env, function);
    Ok(patch::exports_function(&Live(code), name.as_bytes())?)
}
