//! Writes the body of a guard function.
//!
//! This file is the whole of what a patch adds to a contract. Each guard ends
//! in one of two ways: it returns an error, or it calls the original function
//! with the arguments it was given and returns the result untouched.
//!
//! `proof/` proves it for each rule below, from the bytes written here.

use crate::{
    code::*,
    encode::{uleb_len, Buf},
    module::{HostCalls, Target},
    Door, PatchError, Period, Rule, ERR_AMOUNT, ERR_CAP_REACHED, ERR_CLOSED, ERR_ITEM, ERR_SAME,
};

const TAG_U64_SMALL_SHIFT: i64 = 8;
const TAG_U32_SHIFT: i64 = 32;
const TAG_U128_SMALL: i64 = 10;
const TAG_I128_SMALL: i64 = 11;
const TAG_SYMBOL_SMALL: i64 = 14;
const VALUE_SHIFT: i64 = 8;
const VALUE_TRUE: i64 = 1;
/// Everything in the tag except the bit that tells `u128` from `i128`.
const TAG_128_MASK: i64 = 0xfe;
/// Set in the tag of every value too large to be packed, such as an address:
/// the host keeps those, and the argument is only a handle.
const TAG_OBJECT_BIT: i64 = 0x40;
const INSTANCE_STORAGE: i64 = 2;

/// Appends to `out` the guard of `door`, prefixed with its size.
///
/// `field_at` is where the contract's memory holds the name of the field, for
/// [`Rule::Without`].
pub fn body<const N: usize>(
    out: &mut Buf<N>,
    door: &Door,
    target: &Target,
    rule: Rule,
    host: &HostCalls,
    field_at: u32,
) -> Result<(), PatchError> {
    if rule != Rule::Close && door.arg >= target.params {
        return Err(PatchError::NoSuchArgument);
    }
    // Locals come right after the parameters.
    let (arg, local) = (door.arg, target.params);
    let mut code = match rule {
        Rule::Close => {
            let mut code = Code::new(0);
            code.error(ERR_CLOSED);
            code
        }
        Rule::Cap { total, counter } => cap(arg, local, total as i64, counter, host)?,
        Rule::CapPer { total, period, counter } => {
            cap_per(arg, local, total as i64, period, counter, host)?
        }
        Rule::Distinct { other } if other == arg || other >= target.params => {
            return Err(PatchError::NoSuchArgument)
        }
        Rule::Distinct { other } => distinct(arg, other, host)?,
        Rule::Without { field, value } => {
            without(arg, local, field_at, field.len() as u32, value, host)?
        }
    };
    if rule != Rule::Close {
        for param in 0..target.params {
            code.get(param);
        }
        code.call(target.function);
    }
    let code = code.finish();
    debug_assert!(uleb_len(code.len()) + code.len() <= MAX_BODY as u32);
    out.uleb(code.len());
    out.extend(code.as_slice());
    Ok(())
}

/// Counts the amounts, and refuses to go over the total.
fn cap(
    amount: u32,
    new_total: u32,
    cap: i64,
    counter: u32,
    host: &HostCalls,
) -> Result<Code, PatchError> {
    let store = Store::new(host)?;
    let key = storage_key(*b"_clq", counter);
    let mut code = Code::new(1);
    refuse_unreadable_amount(&mut code, amount);

    // new_total = amount + (counter exists ? counter : 0)
    // Both terms are below 2^55, so the sum cannot overflow.
    code.get(amount);
    code.constant(VALUE_SHIFT);
    code.op(I64_SHR_S);
    store.exists(&mut code, key);
    code.choose();
    store.read_amount(&mut code, key);
    code.otherwise();
    code.constant(0);
    code.end();
    code.op(I64_ADD);
    code.tee(new_total);

    refuse_above(&mut code, cap);
    store.write_amount(&mut code, key, new_total);
    Ok(code)
}

/// The same, with a counter that empties itself: over a whole period, it goes
/// down by the whole cap, one moment at a time.
fn cap_per(
    amount: u32,
    level: u32,
    cap: i64,
    period: Period,
    counter: u32,
    host: &HostCalls,
) -> Result<Code, PatchError> {
    let store = Store::new(host)?;
    let (clock, shift, period) = match period {
        Period::Seconds(n) => (host.timestamp, TAG_U64_SMALL_SHIFT, n as i64),
        Period::Ledgers(n) => (host.sequence, TAG_U32_SHIFT, n as i64),
    };
    let clock = clock.ok_or(PatchError::NoClock)?;
    let (key, since) = (storage_key(*b"_clq", counter), storage_key(*b"_clt", counter));
    let (now, elapsed) = (level + 1, level + 2);
    let mut code = Code::new(3);
    refuse_unreadable_amount(&mut code, amount);
    code.call(clock);
    code.set(now);

    // Without a counter, or after a whole period, the level stays at zero. The
    // time tells whether there is one: a contract that comes from another fleet
    // may bring the counter of a cap without a period.
    store.exists(&mut code, since);
    code.when();
    code.get(now);
    code.constant(shift);
    code.op(I64_SHR_U);
    store.read(&mut code, since);
    code.constant(shift);
    code.op(I64_SHR_U);
    code.op(I64_SUB);
    code.tee(elapsed);
    code.constant(period);
    code.op(I64_LT_U);
    code.when();

    // level = max(0, counter - floor(elapsed * cap / period))
    // The product could pass 64 bits, so the cap is split in two: its quotient
    // by the period, and the rest. Neither product can overflow, because
    // elapsed < period and the period is below 2^31.
    store.read_amount(&mut code, key);
    code.get(elapsed);
    code.constant(cap / period);
    code.op(I64_MUL);
    code.op(I64_SUB);
    code.get(elapsed);
    code.constant(cap % period);
    code.op(I64_MUL);
    code.constant(period);
    code.op(I64_DIV_U);
    code.op(I64_SUB);
    code.tee(level);
    code.constant(0);
    code.op(I64_LT_S);
    code.when();
    code.constant(0);
    code.set(level);
    code.end();
    code.end();
    code.end();

    code.get(level);
    code.get(amount);
    code.constant(VALUE_SHIFT);
    code.op(I64_SHR_S);
    code.op(I64_ADD);
    code.tee(level);
    refuse_above(&mut code, cap);
    store.write_amount(&mut code, key, level);
    store.write(&mut code, since, |code| code.get(now));
    Ok(code)
}

/// Refuses when two arguments are the same, such as a token swapped for itself.
fn distinct(a: u32, b: u32, host: &HostCalls) -> Result<Code, PatchError> {
    let compare = host.compare.ok_or(PatchError::NoComparison)?;
    let mut code = Code::new(0);
    // Small values are the same when their bits are.
    code.get(a);
    code.get(b);
    code.op(I64_EQ);
    code.refuse_if(ERR_SAME);
    // Two handles can name the same thing, so the host compares what is behind.
    // It only does it if at least one of the two is a handle.
    code.get(a);
    code.get(b);
    code.op(I64_OR);
    code.constant(TAG_OBJECT_BIT);
    code.op(I64_AND);
    code.constant(0);
    code.op(I64_NE);
    code.when();
    code.get(a);
    code.get(b);
    code.call(compare);
    code.constant(0);
    code.op(I64_EQ);
    code.refuse_if(ERR_SAME);
    code.end();
    Ok(code)
}

/// Refuses a list if any item has this value in this field.
fn without(
    list: u32,
    key: u32,
    field_at: u32,
    field_len: u32,
    value: u32,
    host: &HostCalls,
) -> Result<Code, PatchError> {
    let (Some(symbol), Some(length), Some(item), Some(read)) =
        (host.symbol, host.vec_len, host.vec_get, host.map_get)
    else {
        return Err(PatchError::NoLists);
    };
    let left = key + 1;
    let mut code = Code::new(2);
    code.constant(u32_value(field_at));
    code.constant(u32_value(field_len));
    code.call(symbol);
    code.set(key);
    // Looks at every item, from the last to the first.
    code.get(list);
    code.call(length);
    code.set(left);
    code.repeat();
    code.get(left);
    code.constant(u32_value(0));
    code.op(I64_NE);
    code.when();
    code.get(list);
    code.get(left);
    code.constant(1 << TAG_U32_SHIFT);
    code.op(I64_SUB);
    code.tee(left);
    code.call(item);
    code.get(key);
    code.call(read);
    code.constant(u32_value(value));
    code.op(I64_EQ);
    code.refuse_if(ERR_ITEM);
    code.again();
    code.end();
    code.end();
    Ok(code)
}

/// Refuses unless the amount is a small, non-negative `i128` or `u128`.
fn refuse_unreadable_amount(code: &mut Code, amount: u32) {
    // A `u128` with its top bit set reads as negative here, and is refused too.
    code.get(amount);
    code.constant(TAG_128_MASK);
    code.op(I64_AND);
    code.constant(TAG_U128_SMALL);
    code.op(I64_NE);
    code.get(amount);
    code.constant(0);
    code.op(I64_LT_S);
    code.op(I32_OR);
    code.refuse_if(ERR_AMOUNT);
}

/// Refuses if the value on the stack is above `cap`.
fn refuse_above(code: &mut Code, cap: i64) {
    code.constant(cap);
    code.op(I64_GT_S);
    code.refuse_if(ERR_CAP_REACHED);
}

/// The instance storage of the guarded contract. If the original function
/// fails, the host rolls back what a guard wrote with everything else.
struct Store {
    has: u32,
    get: u32,
    put: u32,
}

impl Store {
    fn new(host: &HostCalls) -> Result<Store, PatchError> {
        let (Some(has), Some(get), Some(put)) = (host.has, host.get, host.put) else {
            return Err(PatchError::NoStorage);
        };
        Ok(Store { has, get, put })
    }

    fn exists(&self, code: &mut Code, key: i64) {
        code.constant(key);
        code.constant(INSTANCE_STORAGE);
        code.call(self.has);
        code.constant(VALUE_TRUE);
        code.op(I64_EQ);
    }

    fn read(&self, code: &mut Code, key: i64) {
        code.constant(key);
        code.constant(INSTANCE_STORAGE);
        code.call(self.get);
    }

    fn read_amount(&self, code: &mut Code, key: i64) {
        self.read(code, key);
        code.constant(VALUE_SHIFT);
        code.op(I64_SHR_S);
    }

    fn write(&self, code: &mut Code, key: i64, value: impl FnOnce(&mut Code)) {
        code.constant(key);
        value(code);
        code.constant(INSTANCE_STORAGE);
        code.call(self.put);
        code.op(DROP);
    }

    /// Saves a local as an `i128`.
    fn write_amount(&self, code: &mut Code, key: i64, local: u32) {
        self.write(code, key, |code| {
            code.get(local);
            code.constant(VALUE_SHIFT);
            code.op(I64_SHL);
            code.constant(TAG_I128_SMALL);
            code.op(I64_OR);
        });
    }
}

/// The storage key `_clqNNNNN`, or another prefix, as a Soroban small symbol:
/// up to nine characters of six bits each.
fn storage_key(prefix: [u8; 4], counter: u32) -> i64 {
    let mut key = 0;
    for c in prefix {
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
