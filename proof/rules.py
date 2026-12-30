"""What each rule promises, and what the proof takes for granted.

A guard is judged at each of its ends. It either called the original function
once, last, with the arguments it was given, and passed its answer on; or it
returned the error of its rule, for the reason of its rule, and wrote nothing.

Taken for granted, because the Soroban host does it:

* it keeps what the guard wrote only if the whole call succeeds;
* a small number is packed in the argument itself, and a list, an address or a
  large number is a handle;
* the clock never goes back;
* what the guard asks for is there: a call the host cannot answer, such as for
  a field that an item does not have, fails, and nothing of it is kept.

And because the contract does it:

* it leaves the guard's own entries alone, so that they are missing, or as some
  guard wrote them. A contract that comes from another fleet can bring a count
  above the cap, which only makes this guard refuse more;
* its memory holds the name of the field when a call starts, as its data says.
"""

import z3
from machine import NotProved, handle, u32_value, word

CAP_LIMIT = 1 << 55
MAX_PERIOD = 366 * 24 * 60 * 60
CLOSED, UNREADABLE, REACHED, SAME, REFUSED = 9001, 9002, 9003, 9004, 9005
ALPHABET = "_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"


def symbol(name):
    """A short name, packed in a value the way Soroban does."""
    packed = 0
    for letter in name:
        packed = packed << 6 | (ALPHABET.index(letter) + 1)
    return packed << 8 | 14


def number(value):
    """The number packed in an `i128`."""
    return value >> 8


class World:
    """Everything a guard can see, unknown."""

    # The numbers of the rule that its guard contains.
    names = ()
    # The host calls it can make.
    calls = ()
    # The errors it can return.
    errors = ()

    def __init__(self, params, arg, original):
        self.arguments = [z3.BitVec(f"argument{i}", 64) for i in range(params)]
        self.argument = self.arguments[arg] if params else None
        self.original = original
        self.answer = z3.BitVec("answer", 64)
        self.storage = {}
        self.given = []

    @staticmethod
    def numbers(rule, contract):
        """The numbers a guard should contain, from those of its rule."""
        return {}

    def judge(self, prove, state, returned):
        given = self.given + state.path
        if state.handed is not None:
            same = [a == b for a, b in zip(state.handed, self.arguments, strict=True)]
            prove("the original gets the same arguments", given, z3.And(*same))
            prove("its answer comes back untouched", given, returned == self.answer)
            self.accepted(prove, given, state)
            return "accepted"
        if state.written:
            raise NotProved("a refusal writes nothing")
        for error in self.errors:
            if returned.eq(word(error << 32 | 3)):
                self.refused(prove, given, state, error)
                return error
        raise NotProved("a refusal is one of the errors of the rule")

    def accepted(self, prove, given, state):
        raise NotProved("this rule accepts nothing")

    def refused(self, prove, given, state, error):
        pass


class Close(World):
    errors = (CLOSED,)
    ends = {CLOSED}


class Cap(World):
    names = ("cap", "counter")
    calls = ("l.0", "l.1", "l._")
    errors = (UNREADABLE, REACHED)
    ends = {"accepted", UNREADABLE, REACHED}

    def __init__(self, *shape):
        super().__init__(*shape)
        self.cap, self.counter = z3.BitVecs("cap counter", 64)
        self.exists, self.count = z3.Bool("exists"), z3.BitVec("count", 64)
        self.storage = {self.counter: (self.exists, self.count)}
        self.given = [
            0 <= self.cap,
            self.cap < CAP_LIMIT,
            z3.Implies(self.exists, self.is_a_count(self.count, word(CAP_LIMIT))),
        ]
        # The guard can read an amount that is packed, and not negative. As a
        # `u128`, half of those that can be packed look negative to it.
        tag = self.argument & 0xFF
        self.amount = number(self.argument)
        self.readable = z3.And(z3.Or(tag == 10, tag == 11), self.amount >= 0)

    @staticmethod
    def numbers(rule, contract):
        total, counter = int(rule["total"]), int(rule["counter"])
        return {"cap": total, "counter": symbol(f"_clq{counter:05}")}

    def is_a_count(self, value, most):
        """An `i128` between 0 and this."""
        return z3.And(value & 0xFF == 11, 0 <= number(value), number(value) <= most)

    def already(self, prove, given, state):
        """What went out before this call."""
        return z3.If(self.exists, number(self.count), word(0))

    def accepted(self, prove, given, state):
        total = self.already(prove, given, state) + self.amount
        prove("it lets through only an amount it can read", given, self.readable)
        prove("it lets through only what fits under the cap", given, total <= self.cap)
        exists, count = state.storage[self.counter]
        prove(
            "it counts the exact amount",
            given,
            z3.And(exists, count == total << 8 | 11),
        )
        prove("it leaves a count between 0 and the cap", given, self.is_a_count(count, self.cap))

    def refused(self, prove, given, state, error):
        if error == UNREADABLE:
            prove("it calls unreadable only what is", given, z3.Not(self.readable))
            return
        total = self.already(prove, given, state) + self.amount
        prove(
            "it refuses for the cap only what does not fit",
            given,
            z3.And(self.readable, total > self.cap),
        )


class CapPer(Cap):
    """The count goes down by `leak`, which is elapsed * cap / period rounded
    down. The guard computes it in two parts, so that no product overflows:
    see `whole_numbers` below."""

    names = ("cap", "counter", "since", "period", "rate", "rest")

    def __init__(self, *shape):
        super().__init__(*shape)
        self.since, self.period, self.rate, self.rest = z3.BitVecs("since period rate rest", 64)
        self.last = z3.BitVec("last", 64)
        # The time can be missing when the count is there, if the contract comes
        # from another fleet, but not the other way round.
        self.timed = z3.Bool("timed")
        self.storage[self.since] = (self.timed, self.last)
        self.elapsed = self.time(self.now) - self.time(self.last)
        self.given += [
            0 < self.period,
            self.period <= MAX_PERIOD,
            self.is_a_time(self.now),
            z3.Implies(self.timed, self.exists),
            z3.Implies(self.timed, self.is_a_time(self.last)),
            z3.Implies(self.timed, z3.ULE(self.time(self.last), self.time(self.now))),
        ]

    @staticmethod
    def numbers(rule, contract):
        total, period = int(rule["total"]), int(rule["period"])
        return Cap.numbers(rule, contract) | {
            "since": symbol(f"_clt{int(rule['counter']):05}"),
            "period": period,
            "rate": total // period,
            "rest": total % period,
        }

    def already(self, prove, given, state):
        recent = z3.And(self.timed, z3.ULT(self.elapsed, self.period))
        if not state.products:
            prove("it forgets the count only after a whole period", given, z3.Not(recent))
            return word(0)
        prove("it lowers the count only within a period", given, recent)
        left = number(self.count) - self.explain(prove, given, state.products)
        return z3.If(left > 0, left, word(0))

    def explain(self, prove, given, products):
        """The products in the guard are those of `whole_numbers`."""
        if [name for name, *_ in products] != ["i64.mul", "i64.mul", "i64.div_u"]:
            raise NotProved("the count goes down by two products and a division")
        [(_, a, rate, first), (_, b, rest, second), (_, c, period, third)] = products
        prove(
            "the count goes down with the time elapsed",
            given,
            z3.And(
                *(a == self.elapsed, rate == self.rate),
                *(b == self.elapsed, rest == self.rest),
                *(c == second, period == self.period),
            ),
        )
        leak = first + third
        given += [0 <= first, 0 <= third, 0 <= leak, leak <= self.cap, first <= leak]
        return leak

    def accepted(self, prove, given, state):
        super().accepted(prove, given, state)
        exists, last = state.storage[self.since]
        prove("it writes down the time", given, z3.And(exists, last == self.now))


class CapPerSeconds(CapPer):
    calls = (*Cap.calls, "x.4")

    def __init__(self, *shape):
        self.now = self.seconds = z3.BitVec("now", 64)
        super().__init__(*shape)

    def time(self, value):
        return z3.LShR(value, 8)

    def is_a_time(self, value):
        """A `u64` that fits in the value, as the time does for longer than the Earth lasts."""
        return value & 0xFF == 6


class CapPerLedgers(CapPer):
    calls = (*Cap.calls, "x.3")

    def __init__(self, *shape):
        self.now = self.ledgers = z3.BitVec("now", 64)
        super().__init__(*shape)

    def time(self, value):
        return z3.LShR(value, 32)

    def is_a_time(self, value):
        """A `u32`."""
        return value & 0xFFFFFFFF == 4


class Distinct(World):
    calls = ("x.0",)
    errors = (SAME,)
    ends = {"accepted", SAME}

    def __init__(self, *shape, other):
        super().__init__(*shape)
        self.other = self.arguments[other]
        self.equal = z3.Bool("equal")
        a, b = self.argument, self.other
        self.given = [
            # The same bits are the same thing, and so is what two handles share.
            z3.Implies(a == b, self.equal),
            z3.Or(handle(a), handle(b), self.equal == (a == b)),
        ]

    def same(self, left, right):
        a, b = self.argument, self.other
        if not ((left.eq(a) and right.eq(b)) or (left.eq(b) and right.eq(a))):
            raise NotProved("it compares the two arguments of the rule")
        return self.equal

    def accepted(self, prove, given, state):
        prove("it lets through only two different arguments", given, z3.Not(self.equal))

    def refused(self, prove, given, state, error):
        prove("it refuses only two equal arguments", given, self.equal)


class Without(World):
    names = ("field_at", "field_size", "refused_value")
    calls = ("b.j", "v.3", "v.1", "m.1")
    errors = (REFUSED,)
    ends = {"accepted", REFUSED}

    def __init__(self, *shape):
        super().__init__(*shape)
        self.list, self.field = self.argument, z3.BitVec("field", 64)
        self.field_at, self.field_size, self.wrong = z3.BitVecs(
            "field_at field_size refused_value", 64
        )
        # The list can have any length, and `anywhere` is any position in it.
        self.length, self.anywhere = z3.BitVecs("length anywhere", 64)
        self.item = z3.Function("item", z3.BitVecSort(64), z3.BitVecSort(64))
        self.value = z3.Function("value", z3.BitVecSort(64), z3.BitVecSort(64))
        self.given = [z3.ULT(self.length, 1 << 32), z3.ULT(self.anywhere, self.length)]
        self.given += [self.wrong & 0xFFFFFFFF == 4]

    @staticmethod
    def numbers(rule, contract):
        name = rule["field"]
        [at] = [
            address + piece.index(name.encode())
            for address, piece in contract.data
            if name.encode() in piece
        ]
        assert contract.text_at(at, len(name)) == name
        return {
            "field_at": u32_value(at),
            "field_size": u32_value(len(name)),
            "refused_value": u32_value(int(rule["value"])),
        }

    def is_wrong(self, position):
        return self.value(self.item(position)) == self.wrong

    def before_a_round(self, left):
        """`left` items are still to be seen, and those after them are fine."""
        position = z3.LShR(left, 32)
        return z3.And(
            left == u32_value(position),
            z3.ULE(position, self.length),
            z3.Implies(z3.UGE(self.anywhere, position), z3.Not(self.is_wrong(self.anywhere))),
        )

    def accepted(self, prove, given, state):
        fact = "it lets through a list only if every item is fine"
        prove(fact, given, z3.Not(self.is_wrong(self.anywhere)))

    def refused(self, prove, given, state, error):
        if not state.looked_at:
            raise NotProved("it refuses a list only for an item it has seen")
        at = state.looked_at[-1]
        found = z3.And(z3.ULT(at, self.length), self.is_wrong(at))
        prove("it refuses a list only if an item is wrong", given, found)


def whole_numbers(prove):
    """What `CapPer` needs from arithmetic, for every cap, period and moment."""
    cap, period, rate, rest, elapsed, part = z3.Ints("cap period rate rest elapsed part")
    given = [
        *(0 <= cap, cap < CAP_LIMIT, 1 <= period, period <= MAX_PERIOD),
        # rate = cap / period, rounded down, and rest is what is left
        *(rate >= 0, 0 <= rest, rest < period, cap == rate * period + rest),
        *(0 <= elapsed, elapsed < period),
        # part = elapsed * rest / period, rounded down
        *(period * part <= elapsed * rest, elapsed * rest < period * (part + 1)),
    ]
    leak = elapsed * rate + part
    prove(
        "the products fit in 64 bits",
        given,
        z3.And(
            *(0 <= elapsed * rate, elapsed * rate <= cap),
            *(0 <= elapsed * rest, elapsed * rest < 1 << 62),
        ),
    )
    prove("the leak is not more than exact", given, period * leak <= elapsed * cap)
    prove("the leak is exact, rounded down", given, elapsed * cap < period * (leak + 1))
    known = [*given[:4], *given[8:10]]
    lost = z3.Int("lost")
    prove(
        "the leak is not more than the cap", [*known, period * lost <= elapsed * cap], lost <= cap
    )

    # Then, over any stretch of one period, at most twice the cap goes through.
    # The stretch can start with a call that goes through, and what was left of
    # the count then was at most the cap. `sum` went through since that moment,
    # when the count was `first`. Each call keeps the inequality below, so it
    # holds after any number of them.
    total, first, count, after, amount, time = z3.Ints("sum first count after amount time")

    def bound(total, count, time):
        return period * total <= cap * time + period * (count - first)

    call = [
        *(0 <= cap, 1 <= period, 0 <= count, count <= cap, 0 <= elapsed, 0 <= amount),
        # Either a whole period went by, or the count went down by the leak.
        z3.Or(
            z3.And(elapsed >= period, after == amount),
            z3.And(
                *(elapsed < period, period * lost <= elapsed * cap),
                after == z3.If(count > lost, count - lost, 0) + amount,
            ),
        ),
    ]
    prove("no stretch of time starts with a debt", [first == count], bound(0, count, 0))
    prove(
        "each call keeps to the cap",
        [*call, bound(total, count, time)],
        bound(total + amount, after, time + elapsed),
    )
    prove(
        "at most twice the cap goes through in one period",
        [
            *(bound(total, count, time), 0 <= time, time <= period, 1 <= period),
            *(0 <= cap, 0 <= first, count <= cap),
        ],
        total <= 2 * cap,
    )


RULES = {
    rule.__name__: rule for rule in (Close, Cap, CapPerSeconds, CapPerLedgers, Distinct, Without)
}
