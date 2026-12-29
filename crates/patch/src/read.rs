//! Sequential reader over a [`Source`], through a small window so that the
//! contract never loads the whole module into its own memory.

use crate::{PatchError, Source};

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
}
