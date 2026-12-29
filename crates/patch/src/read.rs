//! Sequential reader over a [`Source`], through a small window so that the
//! contract never loads the whole module into its own memory.

use crate::{PatchError, Source, MAX_NAME};

const WINDOW: usize = 256;

pub struct Reader<'a, S: Source> {
    src: &'a S,
    window: [u8; WINDOW],
    /// The window holds bytes `from..to` of the source.
    from: u32,
    to: u32,
    /// Next byte to read, and the first one out of bounds.
    pos: u32,
    end: u32,
}

impl<'a, S: Source> Reader<'a, S> {
    /// Reads `at..end`, or up to the end of the source if it comes first.
    pub fn new(src: &'a S, at: u32, end: u32) -> Self {
        let end = end.min(src.size());
        Reader { src, window: [0; WINDOW], from: at, to: at, pos: at, end }
    }

    pub fn pos(&self) -> u32 {
        self.pos
    }

    pub fn at_end(&self) -> bool {
        self.pos >= self.end
    }

    pub fn byte(&mut self) -> Result<u8, PatchError> {
        if self.pos >= self.end {
            return Err(PatchError::Malformed);
        }
        if self.pos >= self.to {
            self.refill();
        }
        let b = self.window[(self.pos - self.from) as usize];
        self.pos += 1;
        Ok(b)
    }

    fn refill(&mut self) {
        let n = (self.end - self.pos).min(WINDOW as u32);
        self.src.read(self.pos, &mut self.window[..n as usize]);
        self.from = self.pos;
        self.to = self.pos + n;
    }

    pub fn skip(&mut self, n: u32) -> Result<(), PatchError> {
        if n > self.end.saturating_sub(self.pos) {
            return Err(PatchError::Malformed);
        }
        self.pos += n;
        Ok(())
    }

    pub fn uleb(&mut self) -> Result<u32, PatchError> {
        let mut value = 0u32;
        for shift in [0, 7, 14, 21, 28] {
            let b = self.byte()?;
            if shift == 28 && b > 0x0f {
                break;
            }
            value |= ((b & 0x7f) as u32) << shift;
            if b < 0x80 {
                return Ok(value);
            }
        }
        Err(PatchError::Malformed)
    }

    /// Reads a length-prefixed name. Keeps at most `out.len()` bytes and
    /// returns the full length.
    pub fn name(&mut self, out: &mut [u8]) -> Result<usize, PatchError> {
        let len = self.uleb()? as usize;
        for slot in out.iter_mut().take(len) {
            *slot = self.byte()?;
        }
        self.skip(len.saturating_sub(out.len()) as u32)?;
        Ok(len)
    }

    /// Reads a memory address, which Wasm writes as a signed number. Four bytes
    /// reach 128 MiB, three times what the network gives a contract.
    pub fn address(&mut self) -> Result<u32, PatchError> {
        let mut value = 0u32;
        for shift in [0, 7, 14, 21] {
            let b = self.byte()?;
            value |= ((b & 0x7f) as u32) << shift;
            if b < 0x80 {
                let negative = b & 0x40 != 0;
                return if negative { Err(PatchError::Malformed) } else { Ok(value) };
            }
        }
        Err(PatchError::Malformed)
    }

    /// Reads up to `size` bytes, until it has seen `text`, and tells where that
    /// was among them. `text` has 1 to [`MAX_NAME`] bytes.
    pub fn find(&mut self, size: u32, text: &[u8]) -> Result<Option<u32>, PatchError> {
        let len = text.len();
        // The last `len` bytes read, going round.
        let mut recent = [0; MAX_NAME];
        for i in 0..size as usize {
            let b = self.byte()?;
            recent[i % len] = b;
            let complete = i + 1 >= len && b == text[len - 1];
            if complete && (0..len).all(|k| recent[(i + 1 + k) % len] == text[k]) {
                return Ok(Some((i + 1 - len) as u32));
            }
        }
        Ok(None)
    }
}
