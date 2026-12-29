"""Reads a guard back from the bytes of a patched contract."""

# Instructions that take what they need from the stack.
PLAIN = {
    0x1A: "drop",
    0x51: "i64.eq",
    0x52: "i64.ne",
    0x53: "i64.lt_s",
    0x54: "i64.lt_u",
    0x55: "i64.gt_s",
    0x72: "i32.or",
    0x7C: "i64.add",
    0x7D: "i64.sub",
    0x7E: "i64.mul",
    0x80: "i64.div_u",
    0x83: "i64.and",
    0x84: "i64.or",
    0x86: "i64.shl",
    0x87: "i64.shr_s",
    0x88: "i64.shr_u",
}
WITH_INDEX = {0x0C: "br", 0x10: "call", 0x20: "local.get", 0x21: "local.set", 0x22: "local.tee"}
I64, NO_RESULT = 0x7E, 0x40


class Reader:
    def __init__(self, data, at=0):
        self.data, self.at = data, at

    def byte(self):
        self.at += 1
        return self.data[self.at - 1]

    def take(self, size):
        self.at += size
        return self.data[self.at - size : self.at]

    def number(self, signed=False):
        value = shift = 0
        while True:
            byte = self.byte()
            value |= (byte & 0x7F) << shift
            shift += 7
            if byte < 0x80:
                return value - (1 << shift) if signed and byte & 0x40 else value

    def text(self):
        return self.take(self.number()).decode()


class Contract:
    """What the proof needs from a module."""

    def __init__(self, code):
        assert code[:8] == b"\0asm\1\0\0\0"
        self.imports, self.exports, self.bodies, self.data = [], {}, [], []
        r = Reader(code, 8)
        while r.at < len(code):
            section, size = r.byte(), r.number()
            self._read(section, Reader(r.take(size)))

    def _read(self, section, r):
        if section == 2:
            for _ in range(r.number()):
                name = f"{r.text()}.{r.text()}"
                assert r.byte() == 0, "only functions are imported"
                r.number()
                self.imports.append(name)
        elif section == 7:
            for _ in range(r.number()):
                name, kind, index = r.text(), r.byte(), r.number()
                if kind == 0:
                    self.exports[name] = index
        elif section == 10:
            self.bodies = [r.take(r.number()) for _ in range(r.number())]
        elif section == 11:
            for _ in range(r.number()):
                assert (r.byte(), r.byte()) == (0, 0x41), "data has a fixed address"
                address = r.number(signed=True)
                assert r.byte() == 0x0B
                self.data.append((address, r.take(r.number())))

    def text_at(self, address, size):
        for start, piece in self.data:
            if start <= address and address + size <= start + len(piece):
                return piece[address - start : address - start + size].decode()
        return None

    def guard(self, door):
        """The locals and the instructions of the function behind an export."""
        r = Reader(self.bodies[self.exports[door] - len(self.imports)])
        count = 0
        for _ in range(r.number()):
            count += r.number()
            assert r.byte() == I64, "every local is an i64"
        code, end = _block(r)
        assert end == "end" and r.at == len(r.data)
        return count, code


def _block(r):
    """Instructions up to the end of the block, with inner blocks inside."""
    code = []
    while True:
        op = r.byte()
        if op == 0x0B:
            return code, "end"
        if op == 0x05:
            return code, "else"
        if op == 0x0F:
            code.append(("return",))
        elif op == 0x42:
            code.append(("i64.const", r.number(signed=True)))
        elif op == 0x03:
            assert r.byte() == NO_RESULT
            code.append(("loop", _block(r)[0]))
        elif op == 0x04:
            assert r.byte() in (NO_RESULT, I64)
            yes, end = _block(r)
            code.append(("if", yes, _block(r)[0] if end == "else" else []))
        elif op in WITH_INDEX:
            code.append((WITH_INDEX[op], r.number()))
        elif op in PLAIN:
            code.append((PLAIN[op],))
        else:
            raise ValueError(f"{op:#x} is not an instruction guards are made of")
