"""Runs a guard on every input at once.

Arguments, storage, clock and rule are unknowns. The machine follows both sides
of every branch and hands each way the guard can end to `rules.py`, which says
what must be true there. Z3 then looks for a counterexample, and a fact counts
as proved only when there is none.
"""

from collections import Counter
from dataclasses import dataclass, field

import z3

WORD = 64
NEXT, RETURN = "next", "return"
INSTANCE_STORAGE = 2


# How hard Z3 may try on one question. It is counted in steps and not in
# seconds, so that the answer is the same on every computer.
EFFORT = 200_000_000


class NotProved(Exception):
    """The guard does something else than what its rule says."""


class NoAnswer(Exception):
    """Z3 gave up, which says nothing about the guard."""


def word(value):
    return z3.BitVecVal(value, WORD)


def u32_value(number):
    """A `u32` as a Soroban value."""
    return (number << 32) | 4


class Prover:
    def __init__(self):
        self.facts = Counter()

    def prove(self, fact, given, goal):
        example = self.example(fact, [*given, z3.Not(goal)])
        if example is not None:
            raise NotProved(f"{fact}: {example}")
        self.facts[fact] += 1

    def possible(self, given):
        return self.example("whether this can happen", given) is not None

    def example(self, question, claims):
        """Unknowns that make all of this true, or None if there are none."""
        solver = z3.Solver()
        solver.set("rlimit", EFFORT)
        solver.add(*claims)
        found = solver.check()
        if found == z3.unknown:
            raise NoAnswer(question)
        return solver.model() if found == z3.sat else None


@dataclass
class State:
    """Where one way through the guard has got to."""

    locals: list
    # The guard's own storage: for each entry, whether it exists and its value.
    storage: dict
    stack: list = field(default_factory=list)
    path: list = field(default_factory=list)
    written: bool = False
    # Arguments the original function was called with.
    handed: list | None = None
    # Multiplications and divisions, each as (operation, left, right, result).
    products: list = field(default_factory=list)
    # Items of the list looked at, by position.
    looked_at: list = field(default_factory=list)

    def copy(self):
        parts = {
            name: value.copy() if isinstance(value, (list, dict)) else value
            for name, value in vars(self).items()
        }
        return State(**parts)


COMPARE = {
    "i64.eq": lambda a, b: a == b,
    "i64.ne": lambda a, b: a != b,
    "i64.lt_s": lambda a, b: a < b,
    "i64.lt_u": z3.ULT,
    "i64.gt_s": lambda a, b: a > b,
}
COMPUTE = {
    "i64.add": lambda a, b: a + b,
    "i64.sub": lambda a, b: a - b,
    "i64.and": lambda a, b: a & b,
    "i64.or": lambda a, b: a | b,
    "i64.shl": lambda a, b: a << (b & 63),
    "i64.shr_s": lambda a, b: a >> (b & 63),
    "i64.shr_u": lambda a, b: z3.LShR(a, b & 63),
}
# Their results are left unknown here. `rules.py` says what they are.
PRODUCTS = ("i64.mul", "i64.div_u")


class Machine:
    def __init__(self, prover, imports, world, mark=""):
        self.prover, self.imports, self.world = prover, imports, world
        self.fresh, self.mark = 0, mark

    def unknown(self, name):
        self.fresh += 1
        return z3.BitVec(f"{name}{self.fresh}{self.mark}", WORD)

    def run(self, code, start):
        """Yields every way out of a block: how, and in what state."""
        states = [start]
        for op in code:
            following = []
            for state in states:
                for way, after in self.step(op, state):
                    if way == NEXT:
                        following.append(after)
                    else:
                        yield way, after
            states = following
        for state in states:
            yield NEXT, state

    def step(self, op, s):
        name, stack = op[0], s.stack
        if name == "i64.const":
            stack.append(op[1])
        elif name == "local.get":
            stack.append(s.locals[op[1]])
        elif name == "local.set":
            s.locals[op[1]] = stack.pop()
        elif name == "local.tee":
            s.locals[op[1]] = stack[-1]
        elif name == "drop":
            stack.pop()
        elif name == "return":
            return [(RETURN, s)]
        elif name == "br":
            return [(op[1], s)]
        elif name == "call":
            self.call(op[1], s)
        elif name == "if":
            return self.branch(op, s)
        elif name == "loop":
            return self.loop(op[1], s)
        else:
            right, left = stack.pop(), stack.pop()
            if name == "i32.or":
                stack.append(z3.Or(left, right))
            elif name in COMPARE:
                stack.append(COMPARE[name](left, right))
            elif name in COMPUTE:
                stack.append(COMPUTE[name](left, right))
            else:
                assert name in PRODUCTS
                result = self.unknown("product")
                s.products.append((name, left, right, result))
                stack.append(result)
        return [(NEXT, s)]

    def branch(self, op, s):
        condition = s.stack.pop()
        other = s.copy()
        s.path.append(condition)
        other.path.append(z3.Not(condition))
        for code, state in ((op[1], s), (op[2], other)):
            for way, after in self.run(code, state):
                yield leave(way), after

    def loop(self, code, s):
        """By induction: what holds before each round is chosen by the rule.

        It must be true the first time. Then, from any state where it is true,
        one more round must make it true again and get closer to the end.
        """
        counters = changed_in(code)
        if len(counters) != 1:
            raise NotProved("a loop counts with one local")
        [counter] = counters
        world, prove = self.world, self.prover.prove
        prove(
            "the loop starts right",
            world.given + s.path,
            world.before_a_round(s.locals[counter]),
        )
        before = self.unknown("round")
        s.locals[counter] = before
        s.path.append(world.before_a_round(before))
        for way, after in self.run(code, s):
            if way != 0:
                yield leave(way), after
                continue
            if after.written or after.handed:
                raise NotProved("a loop only looks")
            given, now = world.given + after.path, after.locals[counter]
            prove("each round leaves nothing behind", given, world.before_a_round(now))
            prove("the loop ends", given, z3.ULT(now, before))

    def call(self, index, s):
        world = self.world
        if s.handed is not None:
            raise NotProved("nothing happens after the original function")
        if index >= len(self.imports):
            if index != world.original:
                raise NotProved("the guard calls the function it stands for")
            arguments = len(world.arguments)
            s.handed = s.stack[len(s.stack) - arguments :]
            del s.stack[len(s.stack) - arguments :]
            s.stack.append(world.answer)
            return
        name, given = self.imports[index], world.given + s.path
        if name not in world.calls:
            raise NotProved("the guard asks the host only what its rule needs")
        prove = self.prover.prove

        def take(count):
            taken = s.stack[len(s.stack) - count :]
            del s.stack[len(s.stack) - count :]
            return taken

        def entry(key, where):
            """Which of its own entries the guard is talking about."""
            for own in s.storage:
                if key.eq(own) and where.eq(word(INSTANCE_STORAGE)):
                    return own
            raise NotProved("the guard touches no entry but its own")

        if name == "l.0":  # does this entry exist?
            exists, _ = s.storage[entry(*take(2))]
            s.stack.append(z3.If(exists, word(1), word(0)))
        elif name == "l.1":  # read it
            exists, value = s.storage[entry(*take(2))]
            prove("an entry is read only if it exists", given, exists)
            s.stack.append(value)
        elif name == "l._":  # write it
            key, value, where = take(3)
            s.storage[entry(key, where)] = (z3.BoolVal(True), value)
            s.written = True
            s.stack.append(word(2))
        elif name == "x.4":  # what time is it?
            s.stack.append(world.seconds)
        elif name == "x.3":  # which ledger is this?
            s.stack.append(world.ledgers)
        elif name == "x.0":  # compare two values, of which one must be a handle
            left, right = take(2)
            result = self.unknown("order")
            prove("only what the host can compare", given, z3.Or(handle(left), handle(right)))
            s.path.append((result == 0) == world.same(left, right))
            s.stack.append(result)
        elif name == "b.j":  # a name in the contract's memory
            at, size = take(2)
            if not (at.eq(world.field_at) and size.eq(world.field_size)):
                raise NotProved("the name of the field is the one in memory")
            s.stack.append(world.field)
        elif name == "v.3":  # how many items in the list?
            [items] = take(1)
            prove("the list is the argument", given, items == world.list)
            s.stack.append(u32_value(world.length))
        elif name == "v.1":  # one item
            items, at = take(2)
            position = z3.LShR(at, 32)
            prove(
                "the item is in the list",
                given,
                z3.And(
                    items == world.list,
                    at == u32_value(position),
                    z3.ULT(position, world.length),
                ),
            )
            s.looked_at.append(position)
            s.stack.append(world.item(position))
        elif name == "m.1":  # one field of an item
            item, key = take(2)
            prove("the field is the one in the rule", given, key == world.field)
            s.stack.append(world.value(item))


def leave(way):
    """Leaving a block, seen from outside it."""
    if way == 0:
        return NEXT
    return way - 1 if isinstance(way, int) else way


def changed_in(code):
    """The locals a piece of code writes to."""
    found = set()
    for op in code:
        if op[0] in ("local.set", "local.tee"):
            found.add(op[1])
        elif op[0] in ("if", "loop"):
            for inner in op[1:]:
                found |= changed_in(inner)
    return found


def handle(value):
    """Whether a value is only a handle on something the host keeps."""
    return value & 0x40 != 0
