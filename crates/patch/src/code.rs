//! The few Wasm instructions guards are made of, and how to write them.

use crate::encode::Buf;

/// Upper bound on the size of one guard, length prefix included.
pub const MAX_BODY: usize = 384;

const LOOP: u8 = 0x03;
const IF: u8 = 0x04;
const ELSE: u8 = 0x05;
const END: u8 = 0x0b;
const BRANCH: u8 = 0x0c;
const RETURN: u8 = 0x0f;
const CALL: u8 = 0x10;
const LOCAL_GET: u8 = 0x20;
const LOCAL_SET: u8 = 0x21;
const LOCAL_TEE: u8 = 0x22;
const I64_CONST: u8 = 0x42;

pub const DROP: u8 = 0x1a;
pub const I64_EQ: u8 = 0x51;
pub const I64_NE: u8 = 0x52;
pub const I64_LT_S: u8 = 0x53;
pub const I64_LT_U: u8 = 0x54;
pub const I64_GT_S: u8 = 0x55;
pub const I32_OR: u8 = 0x72;
pub const I64_ADD: u8 = 0x7c;
pub const I64_SUB: u8 = 0x7d;
pub const I64_MUL: u8 = 0x7e;
pub const I64_DIV_U: u8 = 0x80;
pub const I64_AND: u8 = 0x83;
pub const I64_OR: u8 = 0x84;
pub const I64_SHL: u8 = 0x86;
pub const I64_SHR_S: u8 = 0x87;
pub const I64_SHR_U: u8 = 0x88;

const NO_RESULT: u8 = 0x40;
const I64: u8 = 0x7e;

// Soroban passes every argument as a 64-bit value whose low byte is a type tag
// and whose upper 56 bits hold small integers directly.
const TAG_ERROR: i64 = 3;
const TAG_U32: i64 = 4;

/// The body of one guard, as it is being written.
pub struct Code(Buf<MAX_BODY>);

impl Code {
    /// Starts a body with this many locals, all `i64`, after the parameters.
    pub fn new(locals: u8) -> Code {
        let mut code = Code(Buf::new());
        match locals {
            0 => code.0.byte(0),
            n => code.0.extend(&[1, n, I64]),
        }
        code
    }

    /// Ends the body.
    pub fn finish(mut self) -> Buf<MAX_BODY> {
        self.end();
        self.0
    }

    /// An instruction that takes its operands from the stack.
    pub fn op(&mut self, op: u8) {
        self.0.byte(op);
    }

    pub fn constant(&mut self, v: i64) {
        self.op(I64_CONST);
        self.0.sleb(v);
    }

    pub fn get(&mut self, local: u32) {
        self.with_index(LOCAL_GET, local);
    }

    pub fn set(&mut self, local: u32) {
        self.with_index(LOCAL_SET, local);
    }

    pub fn tee(&mut self, local: u32) {
        self.with_index(LOCAL_TEE, local);
    }

    pub fn call(&mut self, function: u32) {
        self.with_index(CALL, function);
    }

    /// Opens a block that runs if the condition on the stack holds.
    pub fn when(&mut self) {
        self.0.extend(&[IF, NO_RESULT]);
    }

    /// The same, for a block that leaves a value on the stack.
    pub fn choose(&mut self) {
        self.0.extend(&[IF, I64]);
    }

    pub fn otherwise(&mut self) {
        self.op(ELSE);
    }

    /// Opens a loop. It runs once, unless [`Code::again`] sends it back here.
    pub fn repeat(&mut self) {
        self.0.extend(&[LOOP, NO_RESULT]);
    }

    /// From a block directly inside a loop, goes back to the top of the loop.
    pub fn again(&mut self) {
        self.0.extend(&[BRANCH, 1]);
    }

    pub fn end(&mut self) {
        self.op(END);
    }

    /// The Soroban value for contract error number `error`.
    pub fn error(&mut self, error: u32) {
        self.constant(((error as i64) << 32) | TAG_ERROR);
    }

    /// Returns a contract error if the condition on the stack holds.
    pub fn refuse_if(&mut self, error: u32) {
        self.when();
        self.error(error);
        self.op(RETURN);
        self.end();
    }

    fn with_index(&mut self, op: u8, index: u32) {
        self.op(op);
        self.0.uleb(index);
    }
}

/// A `u32`, as a Soroban value.
pub const fn u32_value(v: u32) -> i64 {
    ((v as i64) << 32) | TAG_U32
}
