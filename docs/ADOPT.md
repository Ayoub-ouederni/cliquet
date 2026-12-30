# Using Cliquet with your contract

This is for the test network. Cliquet has not been audited.

The commands below need Node 22.12 or later, `npm install`, and the secret key of whoever signs in the `CLIQUET_SECRET` environment variable. The key is never printed, and never part of a command.

## 1. Does your contract fit?

```sh
node bin/cliquet.js inspect <address or .wasm>
```

It says whether the contract can join as it is, and which rules fit each of its functions. Three things to check yourself:

- **Is there a separate way out for customers?** If one function both lends and pays back, closing it traps people. Split it first.
- **Which functions let money out?** List them all. `borrow` and `borrow_to` lead to the same room, and a guard only covers the doors it is given.
- **Is there room?** A guard adds 12 to 240 bytes, and one transaction can write 132,096 bytes, new code included. Up to 105,000 bytes of code, 32 patches of two functions fit. At 120,000 there is room for about 15, at 130,000 for one.

## 2. Write the rules

`fleet.json`:

```json
{
  "guardians": ["G...one", "G...the bot"],
  "signers": ["G...a", "G...b", "G...c"],
  "threshold": 2,
  "delay": 172800,
  "protected": ["withdraw", "repay"],
  "keep_alive": 518400
}
```

- **guardians** each act alone. Give the key to whoever is awake, or to a bot.
- **signers** decide together. `delay` is in seconds, 30 days at most, and starts at the last signature needed. If a signature stops counting before the end, because its author was removed, the delay starts again with the one that replaces it. It is the time customers have to leave if they disagree.
- **protected** is what no guardian can touch. Put the whole way out in it: `withdraw`, and `repay` if withdrawing needs it. Think of what hurts when it is closed, such as `liquidate`. Names are checked when the fleet opens. When the signers change the settings later, a typo is not caught.
- **keep_alive** is for how many ledgers each emergency pays the rent of the new code, one ledger being about 5 seconds. Make it at least as long as what your contract asks for itself with `extend_ttl`. Otherwise the first customer after the patch pays the difference: [25 XLM](https://stellar.expert/explorer/testnet/tx/5cf2c3800384a4e63313ac25b8932f7b7c0a0c64312778df7895f27d8a0affcd), when we tried it with Circle's code.

## 3. Open the fleet

```sh
node bin/cliquet.js open lending <address or .wasm> --config fleet.json
```

The code must already be installed on the network. The answer is the name of the fleet, `<your address>/lending`.

## 4. Bring the contracts in

**A contract that is already live**, with an upgrade function whose first argument is the hash of the new code:

```sh
node bin/cliquet.js adopt <fleet> <contract>
```

Sign with the account your upgrade function obeys. If it obeys another contract, such as a multisig, this command cannot sign for it, and we have not tried another way. Cliquet has the contract upgrade to a 575-byte adapter, which hands it to the fleet, all in one transaction. The contract keeps its address, its storage and its code, to the byte. It must run exactly the code the fleet was opened with. If the fleet is already patched, the contract is protected at once.

**A new contract** can be deployed straight into the fleet. From JavaScript:

```js
const operation = cliquet.deployMember(deployer, fleet, constructorArgs);
```

Or from a factory contract, as in [`contracts/playground`](../contracts/playground/src/lib.rs):

```rust
let reference = ContractExecutableRef { owner: cliquet, tag };
env.deployer()
    .with_current_contract(salt)
    .deploy_contract(ContractExecutable::ExternalRef(reference), args);
```

## 5. Take the upgrade key out of the game

After joining, your contract still has its `upgrade` function, and its key can still take the contract anywhere. A guardian can close that door like any other:

```sh
node bin/cliquet.js close <fleet> upgrade
```

From then on code only changes through the signers, with their delay. That guard sits at the bottom of the stack, so they can later lift the ones above without touching it.

## 6. Rehearse

```sh
node bin/cliquet.js preview <fleet> borrow borrow_to --cap 5000000000 --out patched.wasm
```

It prints the guards, instruction by instruction, and the hash the network will install if this is the fleet's next patch. Before you have a fleet, give an address or a `.wasm` file: that is the hash of a first patch. Try the patched file in your own tests. Do it before the night you need it: in particular, check that the argument it counts is the amount.

## 7. During an attack

```sh
node bin/cliquet.js close <fleet> borrow borrow_to --vault <contract>
node bin/cliquet.js cap <fleet> 5000000000 borrow borrow_to --vault <contract>
node bin/cliquet.js cap <fleet> 5000000000 borrow borrow_to --per 1d --vault <contract>
node bin/cliquet.js distinct <fleet> swap:token_in:token_out --vault <contract>
node bin/cliquet.js without <fleet> request_type=4 submit --vault <contract>
```

| Rule       | When                                                                                           | What it needs from your contract                      |
| ---------- | ---------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `close`    | You do not know what is going on.                                                              | Nothing                                               |
| `cap`      | Honest customers need the function, and you can bear to lose the total.                        | An amount among the arguments, and storage            |
| `--per 1d` | The same, for days or for good. See below.                                                     | The same, and it reads the time or the ledger number  |
| `distinct` | The hole opens when two arguments are the same, such as a token swapped for itself.            | It compares two values somewhere, as most code does   |
| `without`  | One function does everything, from a list of requests, and only one kind of request is unsafe. | A list of structs, with a field that holds the number |

A guard can only call what the contract already calls, which is where the last column comes from. `inspect` tells you which rules fit.

Amounts are in the smallest unit of the token: 5000000000 is 500 XLM. The count starts from zero with each patch, on each contract, unless the contract brings an old one from another fleet. It does not go down when customers pay back. With `--per`, it goes down as time passes, by the whole total over the period. At most the total gets out at once, and at most twice the total over any stretch as long as the period.

`--vault` is optional, and worth it: the call then fails unless that contract really ends up on the patched code, and its rent is paid.

Or let the bot do it:

```sh
node bin/cliquet.js watch <fleet> borrow borrow_to --vault <contract> --vault <contract> \
  --drop 10 --window 300 --webhook https://...
```

It patches when a vault, or all of them together, loses more than 10% within 300 seconds, then posts a message to the webhook. Before going on guard it simulates the whole emergency, so that a wrong key, a protected function or an empty account shows up now. It looks at one token, and forgets the past when it restarts.

**For a pool people trade with**, money comes and goes all day, and that signal would ring for nothing. Give the weights of its tokens instead, and the function that says how many shares there are:

```sh
node bin/cliquet.js watch <fleet> swap_exact_amount_in:token_in:token_out \
  swap_exact_amount_out:token_in:token_out --distinct --vault <pool> \
  --weight <token>=80 --weight <other token>=20 --supply get_total_supply
```

The bot then follows what one share is worth: the balances the tokens themselves report, each to the power of its weight, over the number of shares. Honest trades, deposits and withdrawals never lower it, whatever their size. It patches when a share loses 0.5% (`--drop`). This formula is for pools with fixed weights, two equal weights included.

## 8. The morning after

```sh
node bin/cliquet.js propose <fleet> replace <hash of the fixed code>
node bin/cliquet.js approve <fleet> <proposal>
node bin/cliquet.js execute <fleet> <proposal> --vault <contract>
```

`replace` drops every guard, the one on `upgrade` included. `propose <fleet> lift <guard>` removes one guard and all those added after it. A proposal lapses if the fleet is patched in the meantime, so that a vote never removes a guard the voters did not know about.

## Anyone can check

```sh
node bin/cliquet.js status <fleet>
node bin/cliquet.js verify <fleet>
node bin/cliquet.js compare before.wasm <contract>
```

`verify` starts from the code the fleet had before its first guard, applies the public list of guards on your computer, and checks that every hash is the one on the network.
