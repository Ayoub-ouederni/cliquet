# Security

Cliquet is a hackathon project that nobody has audited. This page says what it promises, why we believe it, and where it stops.

## The promise

> Whatever a guardian does, a call that goes through on a patched contract would have gone through on the original, with the same arguments and the same result.

A guardian can make a contract refuse more. They cannot make it pay more, pay someone else, or run code of their own.

## Why it should hold

1. **The guardian does not choose the code.** `emergency` takes the bytes of the live code as an argument, because a contract cannot read another one's code, and checks their SHA-256 against the hash the fleet runs. One wrong bit gives `WrongCode`. So does the code from before the last patch.
2. **The list of rules is closed.** `Close` and `Cap(total)`. The Wasm of the guards comes from [`guard.rs`](../crates/patch/src/guard.rs), about 200 lines, with only a number, a position and a counter's name filled in.
3. **Nothing else moves.** Guards go after the last function, so no index shifts and existing bodies are copied byte for byte. Only the guarded names in the export table lead elsewhere.
4. **A guard has two ways to end.** It returns an error, or it calls the next function with the arguments it was given and returns the answer as it came.
5. **Guards stack.** A new patch goes in front of the previous one. A cap of 9,000 on top of a cap of 500 leaves 500.
6. **Some functions are out of reach.** The list you protect, `__constructor`, `__check_auth`, and any name that starts with `__`.

What a capping guard does, in full:

```
if the amount is not a small, non-negative i128 or u128: return error 9002
total = the amount + the counter, or 0 if there is none
if total > the cap: return error 9003
the counter = total
return original(the same arguments)
```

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

## Known limits

- A guard covers the names it is given. If another exported function reaches the same money, or if your contract calls the function internally, it is not covered.
- The cap adds raw amounts. It does not know tokens, prices or decimals, and does not go down when money comes back. Someone can use it up on purpose, by borrowing and paying back. Lending then stops, and withdrawals do not.
- Amounts of 2^55 units or more (3.6 billion with 7 decimals) are refused, whatever the cap.
- Contracts that show the caller's error to someone else will show 9001, 9002 or 9003, which are not in their interface.
- The counters use one key of the contract's instance storage each, named `_clq` and five digits.
- An emergency writes the whole code in one transaction, and the network allows 132,096 bytes. A contract of 130,000 bytes has room for one patch, one of 105,000 for all 32. The client says so by name before sending.
- `Configure` does not check that the protected functions exist. Opening a fleet does.
- The patched code is not the code that was audited. It is that code plus what `cliquet compare` prints.
- The bot trusts the node it talks to. It sees balances of one token, and a slow leak under its threshold goes unnoticed.

## How we tried to break it

| Test                                                    | What it does                                                                                                                                                             |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [`differential.rs`](../tests/tests/differential.rs)     | Random calls on a patched vault and on its unpatched twin, 6,382 results compared. Then the same with guards broken on purpose, which it must catch.                     |
| [`real_contracts.rs`](../tests/tests/real_contracts.rs) | 531 patches on 13 contracts written by others, checked by the Soroban host.                                                                                              |
| [`worst_guardian.rs`](../tests/tests/worst_guardian.rs) | A guardian closes all they can. Everyone still leaves with all their money.                                                                                              |
| [`emergency.rs`](../tests/tests/emergency.rs)           | Splitting an amount, using the other door, unreadable amounts, forged signatures, wrong code, too many guards.                                                           |
| [`governance.rs`](../tests/tests/governance.rs)         | Voting alone, early, late, twice, after being removed, or on a fleet that changed since. A vote that loses its majority waits the whole delay again.                     |
| [`adopt.rs`](../tests/tests/adopt.rs)                   | Joining without the key, with other code, and what the adapter obeys.                                                                                                    |
| [`wasm.test.js`](../tests/js/wasm.test.js)              | A second reader, written apart from the engine. Every bit of a guard and every byte of a function are changed in turn, and it must notice, or show the cap that changed. |

## Found something?

Please open an issue. Nothing of value runs on this code.
