# Security

Cliquet is a hackathon project that nobody has audited. This page says what it promises, why we believe it, and where it stops.

## The promise

> Whatever a guardian does, a call that goes through on a patched contract would have gone through on the original, with the same arguments and the same result.

A guardian can make a contract refuse more. For a given call, at a given moment, they cannot make it pay more, pay someone else, or run code of their own.

That is about each call. A refusal can still change what the next ones find: with the door that updates a price closed, the old price stays, and with `liquidate` closed, bad debts do. A contract that carries on when a call to another one fails is in the same case. Protect the functions others count on.

## Why it should hold

1. **The guardian does not choose the code.** `emergency` takes the bytes of the live code as an argument, because a contract cannot read another one's code, and checks their SHA-256 against the hash the fleet runs. One wrong bit gives `WrongCode`. So does the code from before the last patch.
2. **The list of rules is closed.** `Close`, `Cap`, `CapPer`, `Distinct` and `Without`. The Wasm of the guards comes from [`guard.rs`](../crates/patch/src/guard.rs), about 360 lines, with only numbers, a position and the name of a counter or of a field filled in.
3. **Nothing else moves.** Guards go after the last function, so no index shifts and existing bodies are copied byte for byte. Only the guarded names in the export table lead elsewhere.
4. **A guard has two ways to end.** It returns an error, or it calls the next function with the arguments it was given and returns the answer as it came.
5. **Guards stack.** A new patch goes in front of the previous one. A cap of 9,000 on top of a cap of 500 leaves 500.
6. **A proof, on every push.** [`npm run prove`](../proof/prove.py) reads each shape of guard back from its bytes and asks Z3 for a counterexample. See below.
7. **Some functions are out of reach.** The list you protect, `__constructor`, `__check_auth`, and any name that starts with `__`.

What each guard does, in full. `Close` returns error 9001. The others:

```
if the amount is not a small, non-negative i128 or u128: return error 9002
total = the amount + the counter, or 0 if there is none
if total > the cap: return error 9003
the counter = total
return original(the same arguments)
```

```
CapPer(cap, period), where a full count empties in one period:
left = the count, less cap * (now - the last time) / period, or 0 if there is none
total = the amount + what is left, checked like above
the count = total, the last time = now
```

```
Distinct(other): if the two arguments are equal: return error 9004
Without(field, number): if an item of the list has this number in this field: return error 9005
```

## What is proved, and what is not

A guard depends on its rule, on how many arguments the function takes, 10 at most, and on which one it looks at. That makes 561 shapes. For each one, [`prove.py`](../proof/prove.py) leaves the arguments, the storage, the clock and the numbers of the rule unknown, follows both sides of every branch, and shows for each way out that:

- it called the original once, last, with the arguments it was given, and returned its answer as it came, or it returned the error of its rule, for the reason of its rule;
- it wrote nothing but its own counters, and nothing at all when it refuses;
- a cap counts the exact amount, and lets nothing through that would take the count over the total;
- a cap per period forgets a count no faster than the total over the period, and all of it only after a whole period, which leaves at most twice the total over any stretch that long.

`Without` reads a list in a loop. The proof goes through one turn of the loop from any position, so the length of the list does not matter.

To know that the proof would notice a mistake, it is run on 1,074 guards with one instruction [changed](../proof/breakage.py). It refuses 1,028. For the other 46, Z3 proves that they do the same as the original guard on every input.

What it takes for granted:

- **The host does what it says.** Everything is undone when a call fails, small numbers are packed the documented way, the clock does not go back.
- **The host answers.** When it cannot, the call fails with the host's error instead of ours, and nothing of it is kept. That happens to `Without` when an item of the list lacks the field.
- **The contract leaves the counters alone.** They are missing, or as some guard wrote them. A contract that was in another fleet can bring an old count along, and this guard then refuses sooner.
- **The name of the field is in memory**, where the data of the module puts it. The guard runs first, and each call starts with a fresh memory.
- **The instructions do not depend on the numbers of the rule.** Each shape is written with four sets of numbers, and the proof stops if anything but the numbers differs. Then it leaves them unknown. That [`guard.rs`](../crates/patch/src/guard.rs) takes no decision from them for any other set is something we read, not something Z3 shows.

It says nothing about your contract, nor about the program that copies the rest of the code, which the tests below cover. And a guard is not free: it uses a little of the transaction's budget and of the contract's storage, so a call that was close to a limit can fail once patched.

If the original then fails, the ledger undoes the counter with the rest.

## Who can do what

|                                    | Alone                                                                                 | Cannot                                                                             |
| ---------------------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| **A guardian**                     | Close or cap unprotected functions, 32 patches at most, fewer on very large contracts | Touch protected functions, loosen anything, supply code, vote                      |
| **One signer**                     | Propose, or cancel someone else's proposal                                            | Decide alone, unless you set the threshold to 1. Cancel the vote that removes them |
| **Enough signers**                 | After the delay: lift guards, install any code, change every setting                  | Skip the delay                                                                     |
| **The contract's own upgrade key** | Leave the fleet for any code                                                          | Do so once a guardian has closed `upgrade`                                         |
| **Anyone**                         | Read everything, rebuild the live code, pay the rent                                  |                                                                                    |
| **We**                             | Nothing. The Cliquet contract has no administrator and no upgrade function            |                                                                                    |

## If a key is stolen

- **A guardian's key.** The thief can close every door you did not protect. Customers still leave by the ones you did. The signers replace the guardian and lift the guards, after the delay. Until then the thief can keep adding patches, up to 32, and each one makes calls to the guarded functions a little dearer. A vote to lift lapses when a patch arrives in the meantime, so remove the guardian first, then lift.
- **One signer's key, with a threshold above 1.** They can cancel proposals, which slows everyone down, except the one that removes them.
- **Enough signers' keys.** They own the contract once the delay is over. The delay is what lets customers leave first. This is the case Cliquet does not solve.

## If an AI holds the key

The [connector](../mcp) lets an assistant look into an attack and, if you turn that on, place a guard. An assistant can be wrong, and it reads names, memos and arguments that anyone can write on the ledger. So we assume that it obeys the thief.

- **It has a guardian's key, no more.** [Closing a protected function is refused by the contract](https://stellar.expert/explorer/testnet/tx/3c7359f7f8439d17d4fe441841970c5ab0180ea6421f081d68fc1e463b896ee0), and so is [lifting a guard](https://stellar.expert/explorer/testnet/tx/5e8091e8ecddd2859999d8cd7eda2b8505abfca9bd78e1e3a0005e943e4121c6). The connector checks neither beforehand.
- **The worst it can do** is what a thief with that key can do, described above: [close all that you did not protect](https://stellar.expert/explorer/testnet/tx/91abade014e633c57b70f1c453d6d024badf217025812a15229c4a622b9974f9), up to 32 patches. On the test network, one that did [left withdrawals open](https://stellar.expert/explorer/testnet/tx/fefc67ac45a5a4829e4dc15eec55b3c3cbe63b7d3c2347e5e3e8398e421c82b7).
- **It asks first, but that is only advice.** `place_guard` is marked as destructive, its description asks for a yes, and Claude Code asks for your permission unless you told it not to. It also needs the hash that `preview_patch` gave, so that what is installed is what was shown.
- **The key does not go through the conversation.** The connector reads `CLIQUET_SECRET` from its environment, writes it nowhere, blanks anything that looks like a secret key in its answers, and refuses a call that holds one. But an assistant that can run commands on your computer can read that environment by itself. Give it the key of a guardian you can replace, and no other.
- **Words from the ledger are kept apart.** The name of a token that is not a plain ticker comes up once, in quotes, cut short, and marked as not to be obeyed. That helps an assistant. It is not what the promise rests on.
- **It can miss things.** It sees calls that went through, 200 at most, over 6 hours at most, and trusts the node it asks. It plays them again with the same amounts, although people would have chosen others. It says so when its copy does not behave like the ledger.

## Known limits

- A guard covers the names it is given. If another exported function reaches the same money, or if your contract calls the function internally, it is not covered.
- The cap adds raw amounts. It does not know tokens, prices or decimals, and does not go down when money comes back. Only time brings it down, if you chose a period. Someone can use it up on purpose, by borrowing and paying back. Lending then stops, and withdrawals do not.
- Amounts of 2^55 units or more (3.6 billion with 7 decimals) are refused, whatever the cap.
- Contracts that show the caller's error to someone else will show an error from 9001 to 9005, which are not in their interface.
- The counters use one key of the contract's instance storage each, named `_clq` and five digits. A cap per period uses a second one, `_clt` and the same digits.
- A cap per period lets out twice its total at worst over a stretch as long as the period. It reads the time the contract itself can read, seconds or ledgers.
- A transaction says in advance which code it will load. One prepared just before a patch and included just after names the old code, so the network fails it, and its fee is spent. It has to be prepared again. Our client does so once, by itself.
- `Distinct` compares two whole values. Two arguments that mean the same thing without being equal are not caught.
- An emergency writes the whole code in one transaction, and the network allows 132,096 bytes. A contract of 130,000 bytes has room for one patch, one of 105,000 for all 32. The client says so by name before sending.
- `Configure` does not check that the protected functions exist. Opening a fleet does.
- The patched code is not the code that was audited. It is that code plus what `cliquet compare` prints.
- The bot trusts the node it talks to. It sees the balances of one token, or the worth of a share in a pool with fixed weights. A slow leak under its threshold goes unnoticed, and a theft done in one transaction is over before it looks. Only a cap that was already there limits that one.

## How we tried to break it

| Test                                                    | What it does                                                                                                                                                                                     |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [`differential.rs`](../tests/tests/differential.rs)     | Random calls on a patched vault and on its unpatched twin, 7,217 results compared. Then the same with guards broken on purpose, which it must catch.                                             |
| [`real_contracts.rs`](../tests/tests/real_contracts.rs) | 937 patches on 14 contracts written by others, checked by the Soroban host.                                                                                                                      |
| [`worst_guardian.rs`](../tests/tests/worst_guardian.rs) | A guardian closes all they can. Everyone still leaves with all their money.                                                                                                                      |
| [`emergency.rs`](../tests/tests/emergency.rs)           | Splitting an amount, using the other door, unreadable amounts, forged signatures, wrong code, too many guards.                                                                                   |
| [`governance.rs`](../tests/tests/governance.rs)         | Voting alone, early, late, twice, after being removed, or on a fleet that changed since. A vote that loses its majority waits the whole delay again.                                             |
| [`adopt.rs`](../tests/tests/adopt.rs)                   | Joining without the key, with other code, and what the adapter obeys.                                                                                                                            |
| [`wasm.test.js`](../tests/js/wasm.test.js)              | A second reader, written apart from the engine. Every bit of a guard and every byte of a function are changed in turn, and it must notice, or show the rule that changed.                        |
| [`comet.rs`](../tests/tests/comet.rs)                   | One round of the theft of August 2026 on the robbed code, before and after the guard. Random trades compared with an unpatched twin. No honest call, out of 1,105, lowers what a share is worth. |
| [`blend.rs`](../tests/tests/blend.rs)                   | The code of a Blend pool, with loans refused and everything else open.                                                                                                                           |
| [`mcp.test.js`](../tests/js/mcp.test.js)                | An assistant that obeys a message from the thief, hides a protected function among others, sends another patch than the one it showed, or is handed a secret key.                                |
| [`proof/`](../proof/prove.py)                           | The proof described above.                                                                                                                                                                       |

## Found something?

Please open an issue. Nothing of value runs on this code.
