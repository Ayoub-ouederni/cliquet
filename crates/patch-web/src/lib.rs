//! The patch engine as a plain Wasm module, for browsers and Node.
//!
//! The page uses it to announce, before anything is sent, the exact bytes the
//! contract will install. `client/engine.js` is the other half of this
//! interface: it writes the request into [`request`], calls [`run`], and reads
//! the result from [`output`].

#![cfg_attr(target_family = "wasm", no_std)]

use core::cell::UnsafeCell;

use cliquet_patch::{patch, Door, PatchError, Period, Rule, Sink, Source, MAX_DOORS, MAX_NAME};

/// Largest contract the network accepts.
const MAX_CODE: usize = 128 * 1024;
/// Room for eight guards and the few bytes the section headers can grow.
const MAX_OUTPUT: usize = MAX_CODE + 4096;

#[repr(C)]
pub struct Name {
    len: u32,
    bytes: [u8; MAX_NAME],
}

impl Name {
    const EMPTY: Name = Name { len: 0, bytes: [0; MAX_NAME] };

    fn as_bytes(&self) -> &[u8] {
        &self.bytes[..(self.len as usize).min(MAX_NAME)]
    }
}

#[repr(C)]
pub struct RequestDoor {
    arg: u32,
    name: Name,
}

#[repr(C)]
pub struct Request {
    code_len: u32,
    door_count: u32,
    /// Which rule: 0 for `Close`, then in the order of [`Rule`], with the two
    /// clocks of `CapPer` as 2 and 3.
    rule: u32,
    counter: u32,
    total: i64,
    /// The one number of the rule: its period, other argument or value.
    number: u32,
    field: Name,
    doors: [RequestDoor; MAX_DOORS],
    code: [u8; MAX_CODE],
}

struct Shared<T>(UnsafeCell<T>);
// SAFETY: the module is single-threaded, and JavaScript never touches the
// memory while `run` is executing.
unsafe impl<T> Sync for Shared<T> {}

static REQUEST: Shared<Request> = Shared(UnsafeCell::new(Request {
    code_len: 0,
    door_count: 0,
    rule: 0,
    counter: 0,
    total: 0,
    number: 0,
    field: Name::EMPTY,
    doors: [const { RequestDoor { arg: 0, name: Name::EMPTY } }; MAX_DOORS],
    code: [0; MAX_CODE],
}));
static OUTPUT: Shared<[u8; MAX_OUTPUT]> = Shared(UnsafeCell::new([0; MAX_OUTPUT]));

struct Live<'a>(&'a [u8]);

impl Source for Live<'_> {
    fn size(&self) -> u32 {
        self.0.len() as u32
    }

    fn read(&self, at: u32, out: &mut [u8]) {
        out.copy_from_slice(&self.0[at as usize..at as usize + out.len()]);
    }
}

struct Output<'a> {
    live: &'a [u8],
    out: &'a mut [u8],
    len: usize,
}

impl Sink for Output<'_> {
    fn copy(&mut self, from: u32, to: u32) {
        let live = self.live;
        self.write(&live[from as usize..to as usize]);
    }

    fn write(&mut self, bytes: &[u8]) {
        self.out[self.len..self.len + bytes.len()].copy_from_slice(bytes);
        self.len += bytes.len();
    }
}

#[no_mangle]
pub extern "C" fn request() -> *mut Request {
    REQUEST.0.get()
}

#[no_mangle]
pub extern "C" fn output() -> *const u8 {
    OUTPUT.0.get().cast()
}

/// Returns the size of the patched code, or a negative error number.
#[no_mangle]
pub extern "C" fn run() -> i32 {
    // SAFETY: see `Shared`. These are the only references taken to either.
    let (request, out) = unsafe { (&*REQUEST.0.get(), &mut *OUTPUT.0.get()) };
    let (code_len, count) = (request.code_len as usize, request.door_count as usize);
    if code_len > MAX_CODE {
        return error(PatchError::Malformed);
    }
    if count > MAX_DOORS {
        return error(PatchError::DoorCount);
    }
    let live = &request.code[..code_len];
    let doors: [Door; MAX_DOORS] = core::array::from_fn(|i| {
        let door = &request.doors[i];
        Door { name: door.name.as_bytes(), arg: door.arg }
    });
    let (total, counter, number) = (request.total as i128, request.counter, request.number);
    let rule = match request.rule {
        0 => Rule::Close,
        1 => Rule::Cap { total, counter },
        2 => Rule::CapPer { total, period: Period::Seconds(number), counter },
        3 => Rule::CapPer { total, period: Period::Ledgers(number), counter },
        4 => Rule::Distinct { other: number },
        _ => Rule::Without { field: request.field.as_bytes(), value: number },
    };
    let mut sink = Output { live, out, len: 0 };
    match patch(&Live(live), &doors[..count], rule, &mut sink) {
        Ok(()) => sink.len as i32,
        Err(e) => error(e),
    }
}

/// Keep in step with `REFUSALS` in `client/engine.js`.
fn error(e: PatchError) -> i32 {
    match e {
        PatchError::Malformed => -1,
        PatchError::DoorCount => -2,
        PatchError::DuplicateDoor => -3,
        PatchError::UnknownFunction => -4,
        PatchError::UnsupportedSignature => -5,
        PatchError::NoSuchArgument => -6,
        PatchError::BadCap => -7,
        PatchError::BadCounter => -8,
        PatchError::NoStorage => -9,
        PatchError::BadPeriod => -10,
        PatchError::NoClock => -11,
        PatchError::NoComparison => -12,
        PatchError::NoLists => -13,
        PatchError::UnknownField => -14,
    }
}

#[cfg(target_family = "wasm")]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}
