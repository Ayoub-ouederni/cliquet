//! A Stellar network in one process, for playing the demo without internet.
//!
//! Contracts run in `soroban-env-host`, the engine of the real network, under
//! the limits and prices of the public test network (`settings.json`).
//! Simulation is the code public nodes use. What is missing is everything
//! around the engine: there is one node, a ledger closes as soon as a
//! transaction arrives, and only the operations of the demo are handled.
//!
//! It answers the same JSON-RPC calls as a public node, so the page, the
//! command line and the bot cannot tell the difference. `client/practice.js` is
//! the other half: it moves the text in and out of this module.
//!
//! It can also hold a copy of a few contracts of another network, and play
//! calls on it without their signatures, to see what would have happened. See
//! `copy.rs`.

mod apply;
mod copy;
mod events;
mod ledger;
mod rpc;

use std::cell::RefCell;

use ledger::Ledger;

pub const PASSPHRASE: &str = "Cliquet practice network ; December 2026";

thread_local! {
    static LEDGER: RefCell<Ledger> = RefCell::new(Ledger::new());
    static ANSWER: RefCell<String> = const { RefCell::new(String::new()) };
}

/// Room for a request of `len` bytes. [`answer`] takes it back.
#[no_mangle]
pub extern "C" fn allocate(len: usize) -> *mut u8 {
    Box::into_raw(vec![0u8; len].into_boxed_slice()).cast()
}

/// Answers the request written at `request`, and returns the size of the
/// answer, found at [`answer_at`]. `now` is the time in seconds.
///
/// # Safety
/// `request` must come from `allocate(len)`, and is no longer valid afterwards.
#[no_mangle]
pub unsafe extern "C" fn answer(request: *mut u8, len: usize, now: u64) -> usize {
    let request = Box::from_raw(std::ptr::slice_from_raw_parts_mut(request, len));
    let text = LEDGER.with_borrow_mut(|ledger| {
        ledger.now = now;
        rpc::answer(ledger, &request).to_string()
    });
    ANSWER.with_borrow_mut(|answer| {
        *answer = text;
        answer.len()
    })
}

#[no_mangle]
pub extern "C" fn answer_at() -> *const u8 {
    ANSWER.with_borrow(|answer| answer.as_ptr())
}
