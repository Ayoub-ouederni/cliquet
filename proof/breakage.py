"""Breaks guards on purpose, one instruction at a time.

Some of these mistakes are not: a shift only looks at the last six bits of its
size, and adding is the same as `or` where there are only zeros. `prove.py`
then has to prove that the two guards do the same on every input.
"""

from machine import COMPARE, COMPUTE, PRODUCTS

ARITY = {
    "l.0": 2, "l.1": 2, "l._": 3, "x.4": 0, "x.3": 0,
    "x.0": 2, "v.3": 1, "v.1": 2, "m.1": 2, "b.j": 2,
}  # fmt: skip


def broken(code, imports, params, locals_):
    """Every guard one mistake away from this one, still a valid function."""
    for i, op in enumerate(code):
        for change, wrong in mistakes(op, imports, params, locals_):
            yield change, code[:i] + wrong + code[i + 1 :]


def mistakes(op, imports, params, locals_):
    name = op[0]
    if name in ("if", "loop"):
        for at in range(1, len(op)):
            for change, inner in broken(op[at], imports, params, locals_):
                yield change, [(*op[:at], inner, *op[at + 1 :])]
    if name == "if":
        yield "if -> if not", [(name, op[2], op[1])]
    elif name == "i64.const":
        for by in (1, -1, 1 << 8, 1 << 32):
            yield f"{op[1]} -> {by:+}", [(name, op[1] + by)]
    elif name in ("local.get", "local.set", "local.tee"):
        for other in range(params + locals_):
            if other != op[1]:
                yield f"{name} {op[1]} -> {other}", [(name, other)]
    elif name == "return":
        yield "return -> drop", [("drop",)]
    elif name == "br":
        yield "br 1 -> br 0", [(name, 0)]
    elif name == "call" and op[1] < len(imports):
        for other, call in enumerate(imports):
            if other != op[1] and ARITY[call] == ARITY[imports[op[1]]]:
                yield f"{imports[op[1]]} -> {call}", [(name, other)]
    else:
        for family in (tuple(COMPARE), (*COMPUTE, *PRODUCTS)):
            if name in family:
                for other in family:
                    if other != name:
                        yield f"{name} -> {other}", [(other,)]
