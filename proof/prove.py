"""Proves what each guard does, from its bytes.

    npm run prove

`guards.rs` writes a guard for every rule and every place it can stand. This
file reads them back, runs each on every input at once, and checks each way it
can end. Then it breaks guards on purpose, to check that it would notice.
"""

import os
import sys
import time
from collections import Counter, defaultdict
from itertools import product
from multiprocessing import Pool

import z3
from breakage import broken
from machine import NEXT, RETURN, Machine, NoAnswer, NotProved, Prover, State, word
from rules import RULES, whole_numbers
from wasm import Contract


def one_guard(samples, numbers):
    """The instructions common to guards that differ only by their numbers.

    Each number that changes with the rule becomes an unknown. One that the
    rule does not explain is an error, and so is one that is missing.
    """
    used = set()

    def merge(codes):
        merged = []
        for ops in zip(*codes, strict=True):
            name, *rest = ops[0]
            if any(op[0] != name for op in ops):
                raise NotProved("the instructions do not depend on the numbers")
            if name in ("if", "loop"):
                merged.append((name, *map(merge, zip(*(op[1:] for op in ops), strict=True))))
            elif name == "i64.const":
                merged.append((name, unknown([op[1] for op in ops])))
            elif any(op != ops[0] for op in ops):
                raise NotProved("only constants depend on the numbers")
            else:
                merged.append((name, *rest))
        return merged

    def unknown(values):
        for number in numbers[0]:
            if values == [known[number] for known in numbers]:
                used.add(number)
                return z3.BitVec(number, 64)
        if any(value != values[0] for value in values):
            raise NotProved(f"no number of the rule gives {values}")
        return word(values[0])

    code = merge(samples)
    if used != set(numbers[0]):
        raise NotProved(f"the guard forgets {set(numbers[0]) - used}")
    return code


def every_end(prover, world, imports, locals_, code, mark=""):
    """Each way a guard can end, with what it returns."""
    start = State(
        locals=world.arguments + [word(0)] * locals_,
        storage=dict(world.storage),
    )
    for way, state in Machine(prover, imports, world, mark).run(code, start):
        if way not in (NEXT, RETURN):
            raise NotProved("a guard ends at its end")
        yield state, state.stack.pop()


def check(world, imports, locals_, code):
    """Proves everything about one guard. Returns how often each fact was."""
    prover = Prover()
    ends = set()
    for state, returned in every_end(prover, world, imports, locals_, code):
        end = world.judge(prover.prove, state, returned)
        # An end that cannot happen would prove anything.
        if prover.possible(world.given + state.path):
            ends.add(end)
    if ends != world.ends:
        raise NotProved(f"it can end in {ends}, and not in {world.ends}")
    return prover.facts


def same(world, imports, locals_, code, other):
    """Proves that two guards do the same on every input."""
    prover = Prover()
    if any(op[0] == "loop" for op in code):
        raise NotProved("two loops are not compared")
    first, second = (
        list(every_end(prover, world, imports, locals_, guard, mark))
        for guard, mark in ((code, ""), (other, "'"))
    )
    for (one, answer), (two, reply) in product(first, second):
        given = world.given + one.path + two.path
        for (name, *numbers, result), (again, *others, outcome) in product(
            one.products, two.products
        ):
            if name == again:
                equal = z3.And(*(a == b for a, b in zip(numbers, others)))
                given.append(z3.Implies(equal, result == outcome))
        if not prover.possible(given):
            continue
        if (one.handed is None) != (two.handed is None):
            raise NotProved("one refuses what the other accepts")
        kept = [
            z3.And(exists == there, z3.Implies(exists, value == entry))
            for (exists, value), (there, entry) in zip(one.storage.values(), two.storage.values())
        ]
        handed = [a == b for a, b in zip(one.handed or [], two.handed or [])]
        prover.prove("the two guards agree", given, z3.And(answer == reply, *handed, *kept))


def read(shape, lines):
    """A shape of guard and the world it lives in, from the lines of `guards.rs`."""
    kind, params, arg, other = shape
    rule = RULES[kind]
    contracts = [Contract(bytes.fromhex(code)) for _, code in lines]
    door = f"f{params}"
    guards = [contract.guard(door) for contract in contracts]
    numbers = [
        {name: z3.BitVecVal(n, 64).as_signed_long() for name, n in rule.numbers(given, c).items()}
        for (given, _), c in zip(lines, contracts)
    ]
    assert set(numbers[0]) == set(rule.names)
    [locals_] = {count for count, _ in guards}
    code = one_guard([code for _, code in guards], numbers)
    first = contracts[0]
    # The guard was added after the functions of the contract, in their order.
    original = len(first.imports) + params
    options = {} if other is None else {"other": other}
    return rule(params, arg, original, **options), first.imports, locals_, code


def prove_shape(task):
    shape, lines = task
    try:
        return shape, check(*read(shape, lines)), None
    except NotProved as reason:
        return shape, Counter(), str(reason)
    except NoAnswer as question:
        return shape, Counter(), f"no answer: {question}"


def try_broken(task):
    """What happens to the broken guards of this share."""
    shape, lines, share, shares = task
    world, imports, locals_, code = read(shape, lines)
    found = Counter()
    for number, (change, wrong) in enumerate(broken(code, imports, len(world.arguments), locals_)):
        if number % shares != share:
            continue
        what = f"{shape[0]}, {change}"
        try:
            check(world, imports, locals_, wrong)
        except NotProved:
            found["noticed"] += 1
            continue
        except NoAnswer as question:
            found[f"{what}: no answer, {question}"] += 1
            continue
        try:
            same(world, imports, locals_, code, wrong)
            found["the same"] += 1
        except (NotProved, NoAnswer) as reason:
            found[f"{what}: not noticed, {reason}"] += 1
    return found


def every_shape():
    """Each rule, on functions of up to ten arguments, wherever it can look."""
    for params in range(11):
        yield "Close", params, 0, None
        for arg in range(params):
            for kind in ("Cap", "CapPerSeconds", "CapPerLedgers", "Without"):
                yield kind, params, arg, None
            for other in range(params):
                if other != arg:
                    yield "Distinct", params, arg, other


def main():
    started = time.time()
    shapes = defaultdict(list)
    for line in sys.stdin:
        kind, params, arg, given, code = line.split()
        rule = {} if given == "-" else dict(pair.split("=") for pair in given.split(","))
        other = int(rule["other"]) if "other" in rule else None
        shapes[kind, int(params), int(arg), other].append((rule, code))

    if set(shapes) != set(every_shape()):
        sys.exit("NOT PROVED: some guards are missing. Pipe the output of `guards.rs` here.")

    arithmetic = Prover()
    whole_numbers(arithmetic.prove)
    facts, proved, failed = arithmetic.facts, Counter(), []
    # One of each rule, where nothing is in a special place.
    models = [(kind, 3, 1, 2 if kind == "Distinct" else None) for kind in RULES if kind != "Close"]
    shares = 8
    tasks = [(m, shapes[m], share, shares) for m in models for share in range(shares)]
    jobs = int(os.environ.get("JOBS", "4"))
    with Pool(jobs) as pool:
        for shape, found, problem in pool.imap_unordered(prove_shape, shapes.items(), 8):
            facts += found
            proved[shape[0]] += problem is None
            if problem:
                failed.append(f"{shape}: {problem}")
        if failed:
            sys.exit("NOT PROVED\n" + "\n".join(sorted(failed)[:20]))
    # Each share in a process of its own: Z3 answers the same way every time.
    with Pool(jobs, maxtasksperchild=1) as pool:
        broken_ones = sum(pool.map(try_broken, tasks, 1), Counter())

    for kind, count in proved.items():
        print(f"{kind:14} {count:4} guards proved")
    print(f"{facts.total()} facts, of {len(facts)} kinds:")
    for fact in facts:
        print(f"  {fact}")
    tried, noticed, alike = broken_ones.total(), broken_ones["noticed"], broken_ones["the same"]
    if tried != noticed + alike:
        others = [f"{n} x {what}" for what, n in broken_ones.items() if "answer" in what or "not" in what]
        sys.exit("NOT NOTICED\n" + "\n".join(sorted(others)))
    print(f"{tried} guards changed on purpose. {noticed} are wrong, and it says so.")
    print(f"The other {alike} are proved to do the same as the guard they come from.")
    print(f"{time.time() - started:.0f} s")


if __name__ == "__main__":
    main()
