//! Finds, in a Wasm module, the few places the patch needs.
//!
//! The module is the code of a live contract, so the Soroban host has already
//! validated it, and it validates the patched module again before installing
//! it. This scan is not a validator: it refuses what it does not understand.

use crate::{read::Reader, Door, PatchError, Source, MAX_NAME, MAX_PARAMS};

pub const TYPE: u8 = 1;
pub const IMPORT: u8 = 2;
pub const FUNCTION: u8 = 3;
pub const EXPORT: u8 = 7;
pub const CODE: u8 = 10;
pub const DATA: u8 = 11;

const MAGIC_AND_VERSION: [u8; 8] = *b"\0asm\x01\0\0\0";
const KIND_FUNCTION: u8 = 0;
const FUNCTION_TYPE: u8 = 0x60;
const I64: u8 = 0x7e;
const I32_CONST: u8 = 0x41;
const END: u8 = 0x0b;

/// A section: its id byte is at `start`, its content is `body..end`.
#[derive(Clone, Copy, Default)]
pub struct Section {
    pub start: u32,
    pub body: u32,
    pub end: u32,
}

/// Function indices of the host calls guards can use, if the module imports
/// them. A guard cannot bring its own: one more import would shift the index of
/// every function of the contract.
#[derive(Clone, Copy, Default)]
pub struct HostCalls {
    pub has: Option<u32>,
    pub get: Option<u32>,
    pub put: Option<u32>,
    pub timestamp: Option<u32>,
    pub sequence: Option<u32>,
    pub compare: Option<u32>,
    pub vec_len: Option<u32>,
    pub vec_get: Option<u32>,
    pub map_get: Option<u32>,
    /// Makes a symbol out of the contract's memory.
    pub symbol: Option<u32>,
}

impl HostCalls {
    /// Host functions have short names, listed in `env.json` of the Soroban
    /// environment. The first letter is the module: `l` for the ledger, `x` for
    /// the context, `v` for vectors, `m` for maps, `b` for buffers.
    fn note(&mut self, module: u8, field: u8, index: u32) {
        let slot = match (module, field) {
            (b'l', b'0') => &mut self.has,
            (b'l', b'1') => &mut self.get,
            (b'l', b'_') => &mut self.put,
            (b'x', b'4') => &mut self.timestamp,
            (b'x', b'3') => &mut self.sequence,
            (b'x', b'0') => &mut self.compare,
            (b'v', b'3') => &mut self.vec_len,
            (b'v', b'1') => &mut self.vec_get,
            (b'm', b'1') => &mut self.map_get,
            (b'b', b'j') => &mut self.symbol,
            _ => return,
        };
        *slot = Some(index);
    }
}

pub struct Module {
    pub types: Section,
    pub functions: Section,
    pub exports: Section,
    pub code: Section,
    pub data: Option<Section>,
    pub import_count: u32,
    pub function_count: u32,
    /// Where the entries start, just after the count.
    pub function_entries: u32,
    pub code_entries: u32,
    pub host: HostCalls,
}

/// What the patch needs to know about one door.
#[derive(Clone, Copy, Default)]
pub struct Target {
    /// The original function.
    pub function: u32,
    pub type_index: u32,
    pub params: u32,
    /// Where the export section stores the function index.
    pub index_at: u32,
    pub index_end: u32,
}

impl Module {
    pub fn scan<S: Source>(src: &S) -> Result<Module, PatchError> {
        let sections = sections(src)?;
        let section = |id: u8| sections[id as usize].ok_or(PatchError::Malformed);
        let (functions, code) = (section(FUNCTION)?, section(CODE)?);

        let mut r = Reader::new(src, functions.body, functions.end);
        let function_count = r.uleb()?;
        let function_entries = r.pos();
        let mut r = Reader::new(src, code.body, code.end);
        if r.uleb()? != function_count {
            return Err(PatchError::Malformed);
        }
        let code_entries = r.pos();

        let (import_count, host) = match sections[IMPORT as usize] {
            Some(s) => imports(src, s)?,
            None => Default::default(),
        };
        Ok(Module {
            types: section(TYPE)?,
            functions,
            exports: section(EXPORT)?,
            code,
            data: sections[DATA as usize],
            import_count,
            function_count,
            function_entries,
            code_entries,
            host,
        })
    }

    /// Fills `targets`, one per door, in the same order.
    pub fn locate<S: Source>(
        &self,
        src: &S,
        doors: &[Door],
        targets: &mut [Target],
    ) -> Result<(), PatchError> {
        self.find_exports(src, doors, targets)?;
        self.find_types(src, targets)?;
        self.find_params(src, targets)
    }

    /// Where the contract's memory holds `text` when a call starts.
    pub fn address_of<S: Source>(&self, src: &S, text: &[u8]) -> Result<u32, PatchError> {
        if text.is_empty() || text.len() > MAX_NAME {
            return Err(PatchError::UnknownField);
        }
        let data = self.data.ok_or(PatchError::UnknownField)?;
        let mut r = Reader::new(src, data.body, data.end);
        for _ in 0..r.uleb()? {
            // Compilers give each segment a fixed address in the only memory.
            if r.uleb()? != 0 || r.byte()? != I32_CONST {
                return Err(PatchError::Malformed);
            }
            let address = r.address()?;
            if r.byte()? != END {
                return Err(PatchError::Malformed);
            }
            let size = r.uleb()?;
            if let Some(offset) = r.find(size, text)? {
                return address.checked_add(offset).ok_or(PatchError::Malformed);
            }
        }
        Err(PatchError::UnknownField)
    }

    fn find_exports<S: Source>(
        &self,
        src: &S,
        doors: &[Door],
        targets: &mut [Target],
    ) -> Result<(), PatchError> {
        let mut r = Reader::new(src, self.exports.body, self.exports.end);
        let mut found = 0;
        for _ in 0..r.uleb()? {
            let mut name = [0; MAX_NAME];
            let len = r.name(&mut name)?;
            let kind = r.byte()?;
            let index_at = r.pos();
            let function = r.uleb()?;
            if kind != KIND_FUNCTION || len > MAX_NAME {
                continue;
            }
            let Some(i) = doors.iter().position(|d| d.name == &name[..len]) else {
                continue;
            };
            // An export that leads straight to an import has no body to guard.
            if function < self.import_count {
                return Err(PatchError::UnsupportedSignature);
            }
            targets[i].function = function;
            targets[i].index_at = index_at;
            targets[i].index_end = r.pos();
            found += 1;
        }
        if found != doors.len() {
            return Err(PatchError::UnknownFunction);
        }
        Ok(())
    }

    fn find_types<S: Source>(&self, src: &S, targets: &mut [Target]) -> Result<(), PatchError> {
        let mut r = Reader::new(src, self.function_entries, self.functions.end);
        let last = targets.iter().map(|t| t.function).max().unwrap_or(0);
        for function in self.import_count..=last {
            let type_index = r.uleb()?;
            for t in targets.iter_mut().filter(|t| t.function == function) {
                t.type_index = type_index;
            }
        }
        Ok(())
    }

    fn find_params<S: Source>(&self, src: &S, targets: &mut [Target]) -> Result<(), PatchError> {
        let mut r = Reader::new(src, self.types.body, self.types.end);
        let count = r.uleb()?;
        let last = targets.iter().map(|t| t.type_index).max().unwrap_or(0);
        if last >= count {
            return Err(PatchError::Malformed);
        }
        for type_index in 0..=last {
            let signature = signature(&mut r)?;
            for t in targets.iter_mut().filter(|t| t.type_index == type_index) {
                t.params = signature.ok_or(PatchError::UnsupportedSignature)?;
            }
        }
        Ok(())
    }
}

/// Locates every section. Custom sections (id 0) are skipped: the patch copies
/// them along with everything else.
fn sections<S: Source>(src: &S) -> Result<[Option<Section>; 14], PatchError> {
    let mut r = Reader::new(src, 0, src.size());
    for expected in MAGIC_AND_VERSION {
        if r.byte()? != expected {
            return Err(PatchError::Malformed);
        }
    }
    let mut found = [None; 14];
    while !r.at_end() {
        let start = r.pos();
        let id = r.byte()?;
        let size = r.uleb()?;
        let body = r.pos();
        r.skip(size)?;
        let slot = found.get_mut(id as usize).ok_or(PatchError::Malformed)?;
        if id != 0 && slot.is_some() {
            return Err(PatchError::Malformed);
        }
        *slot = Some(Section { start, body, end: r.pos() });
    }
    Ok(found)
}

/// Counts the imports and notes the host calls guards can use. Soroban
/// contracts can only import functions.
fn imports<S: Source>(src: &S, s: Section) -> Result<(u32, HostCalls), PatchError> {
    let mut r = Reader::new(src, s.body, s.end);
    let count = r.uleb()?;
    let mut host = HostCalls::default();
    for index in 0..count {
        let (mut module, mut field) = ([0; 1], [0; 1]);
        let module_len = r.name(&mut module)?;
        let field_len = r.name(&mut field)?;
        if r.byte()? != KIND_FUNCTION {
            return Err(PatchError::Malformed);
        }
        r.uleb()?;
        if module_len == 1 && field_len == 1 {
            host.note(module[0], field[0], index);
        }
    }
    Ok((count, host))
}

/// Reads one function type. Returns its number of parameters if it only
/// handles Soroban values: any number of `i64`, giving one `i64`.
fn signature<S: Source>(r: &mut Reader<S>) -> Result<Option<u32>, PatchError> {
    if r.byte()? != FUNCTION_TYPE {
        return Err(PatchError::Malformed);
    }
    let params = r.uleb()?;
    let mut plain = params <= MAX_PARAMS;
    for _ in 0..params {
        plain &= r.byte()? == I64;
    }
    let results = r.uleb()?;
    plain &= results == 1;
    for _ in 0..results {
        plain &= r.byte()? == I64;
    }
    Ok(plain.then_some(params))
}
