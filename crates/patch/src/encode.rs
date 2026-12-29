//! Fixed-size output buffer with the two variable-length integer encodings
//! Wasm uses (LEB128).

pub struct Buf<const N: usize> {
    bytes: [u8; N],
    len: usize,
}

impl<const N: usize> Buf<N> {
    pub fn new() -> Self {
        Buf { bytes: [0; N], len: 0 }
    }

    pub fn byte(&mut self, b: u8) {
        self.bytes[self.len] = b;
        self.len += 1;
    }

    pub fn extend(&mut self, bytes: &[u8]) {
        for b in bytes {
            self.byte(*b);
        }
    }

    pub fn uleb(&mut self, mut v: u32) {
        while v > 0x7f {
            self.byte(v as u8 | 0x80);
            v >>= 7;
        }
        self.byte(v as u8);
    }

    pub fn sleb(&mut self, mut v: i64) {
        loop {
            let low = (v & 0x7f) as u8;
            v >>= 7;
            let sign_is_clear = low & 0x40 == 0;
            if (v == 0 && sign_is_clear) || (v == -1 && !sign_is_clear) {
                return self.byte(low);
            }
            self.byte(low | 0x80);
        }
    }

    pub fn len(&self) -> u32 {
        self.len as u32
    }

    pub fn as_slice(&self) -> &[u8] {
        &self.bytes[..self.len]
    }
}

/// Number of bytes [`Buf::uleb`] writes for `v`.
pub fn uleb_len(v: u32) -> u32 {
    let mut rest = v >> 7;
    let mut n = 1;
    while rest > 0 {
        rest >>= 7;
        n += 1;
    }
    n
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unsigned() {
        for (v, bytes) in [
            (0, &[0u8][..]),
            (127, &[0x7f]),
            (128, &[0x80, 1]),
            (624_485, &[0xe5, 0x8e, 0x26]),
            (u32::MAX, &[0xff, 0xff, 0xff, 0xff, 0x0f]),
        ] {
            let mut b = Buf::<5>::new();
            b.uleb(v);
            assert_eq!(b.as_slice(), bytes);
            assert_eq!(uleb_len(v), bytes.len() as u32);
        }
    }

    #[test]
    fn signed() {
        for (v, bytes) in [
            (0i64, &[0u8][..]),
            (63, &[0x3f]),
            (64, &[0xc0, 0]),
            (-1, &[0x7f]),
            (-64, &[0x40]),
            (-65, &[0xbf, 0x7f]),
            (-123_456, &[0xc0, 0xbb, 0x78]),
        ] {
            let mut b = Buf::<10>::new();
            b.sleb(v);
            assert_eq!(b.as_slice(), bytes);
        }
        for v in [i64::MIN, i64::MAX] {
            let mut b = Buf::<10>::new();
            b.sleb(v);
            assert_eq!(b.len(), 10);
        }
    }
}
