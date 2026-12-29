//! Writes the body of a guard function.
//!
//! This file is the whole of what a patch adds to a contract. Each guard ends
//! in one of two ways: it returns an error, or it calls the original function
//! with the arguments it was given and returns the result untouched.

use crate::{
    encode::{uleb_len, Buf},
    module::{StorageImports, Target},
    Door, PatchError, Rule, ERR_AMOUNT, ERR_CAP_REACHED, ERR_CLOSED,
};

/// Upper bound on the size of one guard, length prefix included.
pub const MAX_BODY: usize = 256;

const IF: u8 = 0x04;
const ELSE: u8 = 0x05;
const END: u8 = 0x0b;
const RETURN: u8 = 0x0f;
const CALL: u8 = 0x10;
const DROP: u8 = 0x1a;
const LOCAL_GET: u8 = 0x20;
const LOCAL_TEE: u8 = 0x22;
const I64_CONST: u8 = 0x42;
const I64_EQ: u8 = 0x51;
const I64_NE: u8 = 0x52;
const I64_LT_S: u8 = 0x53;
const I64_GT_S: u8 = 0x55;
const I32_OR: u8 = 0x72;
const I64_ADD: u8 = 0x7c;
const I64_AND: u8 = 0x83;
const I64_OR: u8 = 0x84;
const I64_SHL: u8 = 0x86;
const I64_SHR_S: u8 = 0x87;

const NO_RESULT: u8 = 0x40;
const RESULT_I64: u8 = 0x7e;

// Soroban passes every argument as a 64-bit value whose low byte is a type tag
// and whose upper 56 bits hold small integers directly.
const TAG_ERROR: i64 = 3;
const TAG_U128_SMALL: i64 = 10;
const TAG_I128_SMALL: i64 = 11;
const TAG_SYMBOL_SMALL: i64 = 14;
const VALUE_SHIFT: i64 = 8;
const VALUE_TRUE: i64 = 1;
/// Everything in the tag except the bit that tells `u128` from `i128`.
const TAG_128_MASK: i64 = 0xfe;
const INSTANCE_STORAGE: i64 = 2;

type Code = Buf<MAX_BODY>;

/// Appends to `out` the guard of `door`, prefixed with its size.
pub fn body<const N: usize>(
    out: &mut Buf<N>,
    door: &Door,
    target: &Target,
    rule: Rule,
    storage: &StorageImports,
) -> Result<(), PatchError> {
    let mut code = Code::new();
    match rule {
        Rule::Close => {
            code.byte(0); // no locals
            constant(&mut code, contract_error(ERR_CLOSED));
        }
        Rule::Cap { total, counter } => {
            if door.amount_arg >= target.params {
                return Err(PatchError::NoSuchArgument);
            }
            let (Some(has), Some(get), Some(put)) = (storage.has, storage.get, storage.put) else {
                return Err(PatchError::NoStorageImports);
            };
            // One extra local, after the parameters: the new running total.
            code.extend(&[1, 1, RESULT_I64]);
            refuse_unreadable_amount(&mut code, door.amount_arg);
            let key = counter_key(counter);
            let new_total = target.params;
            add_to_counter(&mut code, door.amount_arg, key, new_total, has, get);
            refuse_above(&mut code, total as i64);
            store_counter(&mut code, key, new_total, put);
            for param in 0..target.params {
                local(&mut code, LOCAL_GET, param);
            }
            call(&mut code, target.function);
        }
    }
    code.byte(END);
    debug_assert!(uleb_len(code.len()) + code.len() <= MAX_BODY as u32);
    out.uleb(code.len());
    out.extend(code.as_slice());
    Ok(())
}

/// Refuses unless the amount is a small, non-negative `i128` or `u128`.
fn refuse_unreadable_amount(code: &mut Code, amount_arg: u32) {
    // A `u128` with its top bit set reads as negative here, and is refused too.
    local(code, LOCAL_GET, amount_arg);
    constant(code, TAG_128_MASK);
    code.byte(I64_AND);
    constant(code, TAG_U128_SMALL);
    code.byte(I64_NE);
    local(code, LOCAL_GET, amount_arg);
    constant(code, 0);
    code.byte(I64_LT_S);
    code.byte(I32_OR);
    refuse_if(code, ERR_AMOUNT);
}

/// `new_total = amount + (counter exists ? counter : 0)`, left on the stack.
///
/// Both terms are below 2^55, so the sum cannot overflow.
fn add_to_counter(code: &mut Code, amount_arg: u32, key: i64, new_total: u32, has: u32, get: u32) {
    local(code, LOCAL_GET, amount_arg);
    constant(code, VALUE_SHIFT);
    code.byte(I64_SHR_S);
    constant(code, key);
    constant(code, INSTANCE_STORAGE);
    call(code, has);
    constant(code, VALUE_TRUE);
    code.byte(I64_EQ);
    code.extend(&[IF, RESULT_I64]);
    constant(code, key);
    constant(code, INSTANCE_STORAGE);
    call(code, get);
    constant(code, VALUE_SHIFT);
    code.byte(I64_SHR_S);
    code.byte(ELSE);
    constant(code, 0);
    code.byte(END);
    code.byte(I64_ADD);
    local(code, LOCAL_TEE, new_total);
}

/// Refuses if the value on the stack is above `cap`.
fn refuse_above(code: &mut Code, cap: i64) {
    constant(code, cap);
    code.byte(I64_GT_S);
    refuse_if(code, ERR_CAP_REACHED);
}

/// Saves the new total as an `i128`. If the original function then fails, the
/// host rolls this write back with everything else.
fn store_counter(code: &mut Code, key: i64, new_total: u32, put: u32) {
    constant(code, key);
    local(code, LOCAL_GET, new_total);
    constant(code, VALUE_SHIFT);
    code.byte(I64_SHL);
    constant(code, TAG_I128_SMALL);
    code.byte(I64_OR);
    constant(code, INSTANCE_STORAGE);
    call(code, put);
    code.byte(DROP);
}

/// Returns a contract error if the condition on the stack holds.
fn refuse_if(code: &mut Code, error: u32) {
    code.extend(&[IF, NO_RESULT]);
    constant(code, contract_error(error));
    code.extend(&[RETURN, END]);
}

fn constant(code: &mut Code, v: i64) {
    code.byte(I64_CONST);
    code.sleb(v);
}

fn local(code: &mut Code, op: u8, index: u32) {
    code.byte(op);
    code.uleb(index);
}

fn call(code: &mut Code, function: u32) {
    code.byte(CALL);
    code.uleb(function);
}

/// The Soroban value for contract error number `code`.
const fn contract_error(code: u32) -> i64 {
    ((code as i64) << 32) | TAG_ERROR
}

/// The storage key `_clqNNNNN`, as a Soroban small symbol: up to nine
/// characters of six bits each.
fn counter_key(counter: u32) -> i64 {
    let mut key = 0;
    for c in *b"_clq" {
        key = (key << 6) | symbol_char(c);
    }
    let mut unit = crate::COUNTER_LIMIT / 10;
    while unit > 0 {
        key = (key << 6) | symbol_char(b'0' + (counter / unit % 10) as u8);
        unit /= 10;
    }
    (key << 8) | TAG_SYMBOL_SMALL
}

/// Soroban's six-bit alphabet: `_`, digits, upper case, lower case.
const fn symbol_char(c: u8) -> i64 {
    (match c {
        b'_' => 1,
        b'0'..=b'9' => c - b'0' + 2,
        b'A'..=b'Z' => c - b'A' + 12,
        _ => c - b'a' + 38,
    }) as i64
}
