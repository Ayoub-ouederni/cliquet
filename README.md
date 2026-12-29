# Cliquet

**Emergency patches for Stellar contracts that can only say no.**

In August 2026 an attacker took [717,519 USDC from a pool behind Blend](https://github.com/Stellar-Light/stellarlight/pull/2016), in 36 transactions over 53 minutes. The pool had a button that stops trading and leaves withdrawals open, but the only account allowed to press it [was locked for good](https://stellar.expert/explorer/public/account/GABQT4DOTOJDRMQ6UIEH6I3JVYB4E33KZ7DHL4LGTI7PPJ36BZEQQ246). When a contract is under attack, its team usually has two buttons: one that pauses everything, customers' withdrawals included, and one that can change anything, which takes several people to press.

Cliquet is a third button. One guardian closes a single function of a live contract, or caps what it lets out in total, in one transaction. The guardian never supplies code. A contract on the ledger takes the code that is running, adds a small guard in front of the function, and installs the result. The guard can refuse a call or pass it on untouched, so a stolen guardian key cannot take money or lock customers in.

_Cliquet_ is French for the pawl of a ratchet, the little part that lets a wheel turn one way only.

![A bank at night, cut open. A raccoon thief is refused at the loans door with the error CapReached, while the customer's withdrawal counter stays open.](docs/images/refused.png)

**Who it is for:** teams that run lending pools, vaults, bridges and tokens on Stellar, and that have a separate function to let customers out.

## How to run

You need [Node](https://nodejs.org) 20 or later, and nothing else to install.

```sh
npm start
```

Open http://localhost:4103. You get a bank with three vaults of your own on the public test network, and you play everyone in it, in a few minutes:

1. **The thief.** Borrow with no deposit. The money leaves.
2. **The guardian.** Cap lending at 500 XLM in total. One transaction patches the three vaults, and the page tells you the hash of the new code before you send it.
3. **The thief again.** Refused, by name. A customer withdraws everything, in the middle of the attack.
4. **The guardian, gone bad.** Close withdrawals, slip in other code, put the old code back, lift the patch, raise the cap. Nothing gets through.
5. **The auditor.** Download the code before and after from the network and compare every byte.
6. **The signers.** Install the real fix, with two signatures and a delay.

Every move is a real transaction, refusals included, with a link to look it up. No internet, or the test network is down? Choose _Practice, offline_: the engine that runs contracts on Stellar nodes, compiled to WebAssembly, plays the same bank inside your tab.

Below the bank, _Try your contract_ reads any contract of the test network, says whether it can use Cliquet as it is, and builds the patch in front of you.

## On the test network

|                                                 |                                                                                                                                                                         |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cliquet                                         | [`CA4KSMKR7X7KDTJWSUGZIMW6WIVGWO6OM2C3QWSYQTWN6JYEAKL3HR7B`](https://stellar.expert/explorer/testnet/contract/CA4KSMKR7X7KDTJWSUGZIMW6WIVGWO6OM2C3QWSYQTWN6JYEAKL3HR7B) |
| Playground, which opens a bank for each visitor | [`CB57BPXVOKKZN5AFQ65MNPI6BPSU3PURPHQLPAPTVIWWAYCIXS4K2SJP`](https://stellar.expert/explorer/testnet/contract/CB57BPXVOKKZN5AFQ65MNPI6BPSU3PURPHQLPAPTVIWWAYCIXS4K2SJP) |

Neither has an administrator, and neither can be upgraded. Some of the transactions we sent:

| What happened                                              | Result                                                                                                                             |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| A guardian caps two functions on three vaults              | [accepted](https://stellar.expert/explorer/testnet/tx/cd9b0faf61b6b5ee936743ac5ff6cc228c25a884b0738e96c978088d5c7139b4)            |
| The thief borrows again                                    | [`CapReached`](https://stellar.expert/explorer/testnet/tx/69153e0598827944192d7ca17da8ca843c2801f3c47c48589a9e8b802a6113e1)        |
| A customer withdraws everything                            | [accepted](https://stellar.expert/explorer/testnet/tx/1806b05d09893a142ff9ab86ffa6908f2e01ca9c65751efd7fd8deb32d8152a1)            |
| The guardian tries to close withdrawals                    | [`ProtectedFunction`](https://stellar.expert/explorer/testnet/tx/d5d1ec832611b94393eada01c705b0555058f422d7ab46fa82c8a9140b2194b2) |
| The guardian supplies code changed by one bit              | [`WrongCode`](https://stellar.expert/explorer/testnet/tx/120566d05ba57082a0d44638cf0203c84961ddaad01eeb1b6eaaafc9096aaa68)         |
| A bot closes the doors, one ledger after a theft           | [accepted](https://stellar.expert/explorer/testnet/tx/db323a8b293a1b7e07d36773c51dd2ae10e1fa62db39ac665b1b2ff7c7f299a4)            |
| A vault that never heard of Cliquet joins during an attack | [accepted](https://stellar.expert/explorer/testnet/tx/c34a289ca0c3aad2d40a7997687f4d18c72ff6abdcd32f4647b6b1c09e4dbf2a)            |
| Circle's bridge code, on our own copy, gets capped         | [accepted](https://stellar.expert/explorer/testnet/tx/1b328785b10c7f2a00edae879f2f71d9c1c8b4ccfedf32cf622b3727d4106d2c)            |

All 38 transactions, in five stories, are in [`deployments/evidence.json`](deployments/evidence.json) and on the page. `npm install`, then `npm run check-evidence`, asks the network about each one: did it happen, and was it refused for the reason we give? (Nodes forget reasons after a week. The outcome stays.)

## How it works

Since protocol 28, a contract can run "whatever code that other contract points at" ([CAP-85](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0085.md)). Contracts that share such a pointer, held by Cliquet, form a _fleet_.

```mermaid
flowchart LR
  G[Guardian] -- "live code, functions, rule" --> C[Cliquet]
  C -- "1. checks the hash of the code<br>2. adds the guards<br>3. installs the result<br>4. moves the pointer" --> P((pointer))
  V1[Vault 1] --> P
  V2[Vault 2] --> P
  V3[Vault 3] --> P
```

- **The guardian** sends the code the fleet runs now, up to 8 functions, and one of two rules: `Close` or `Cap(total)`. Cliquet checks the hash of that code, so there is no way to send anything else.
- **The guard** is about 130 bytes of Wasm added after the last function. The exported name now leads to the guard, and the guard leads to the original. Existing functions keep every byte. The [engine](crates/patch/src) that writes it has no dependency, and the same code runs on the ledger, in the page and in the command line.
- **The cap is a running total**, kept in the storage of each guarded contract and shared by all the functions of the patch. Asking for less, more often, or through the other door does not get around it. A second patch adds a second guard, and the first one stays.
- **The signers** alone can lift a guard, install a real fix or change the settings: several signatures, then a delay everyone can see.

A contract that is already live can join in one transaction, with its code unchanged to the byte, if it has the usual `upgrade(new_wasm_hash)` function. That works during an attack too. See [docs/ADOPT.md](docs/ADOPT.md).

## A bot can hold the key

The guardian's key can only make a contract refuse, so a program can have it. Ours watches what the vaults hold and patches the doors you chose when money leaves too fast. We attacked it 15 times on the test network. Every time the patch was in the next ledger, 5 seconds after the first theft, and the thief got away with one or two loans of 400 XLM out of 7,500. Try it, with real transactions or offline (this needs Node 22.12 or later):

```sh
npm install
node bin/cliquet.js drill
node bin/cliquet.js drill --network practice
```

`node bin/cliquet.js --help` lists the rest: inspect a contract, preview a patch, open a fleet, patch it, rebuild its live code from the public list of guards.

## What we checked

- **Real contracts.** 531 patches, on every function of 13 contracts published by Blend, Circle, Chainlink, OpenZeppelin, Pyth, RedStone, Reflector, Soroswap and Stellar Private Payments. The Soroban host accepted them all, and nothing but the guards had changed.
- **Random calls.** 6,382 calls on a patched vault and on an identical one without patch. No call went through that the original would have refused, or gave another result. The same test does catch guards we broke on purpose.
- **A second reader.** The page and the command line read patches with [code written apart from the engine](client/wasm.js). Flip any bit of a guard, and it either says so or shows the cap that changed.
- **The worst guardian.** One who closes everything they can. Every depositor still leaves with all their money.
- **The network's limits.** An emergency on a 130,000-byte contract takes under half of the instructions and memory a transaction may use. Writing the new code is what comes close, see the limits below.
- **The compiled files.** At every push, a fresh Linux machine compiles the contracts and the engine again and gets the bytes in `artifacts/`, those of the test network.
- **The page.** The whole visit, in Chromium and WebKit, on a computer and on a phone.

An emergency costs what it costs to install code. On the test network we paid [3.7 XLM](https://stellar.expert/explorer/testnet/tx/37ec90494147e0d88ac438169369112f2a040c938c7d0cd69003f9c4d123cc09) for our 5.9 KB vault and [9.3 XLM](https://stellar.expert/explorer/testnet/tx/dbfc787675b27dbef1f3ca84f27cf8f8e1b3b086aa85a954ac900b7b44c00370) for Circle's 90 KB bridge, and under 0.1 XLM once the same patched code had been installed before. The main network asks for more, because code must be paid for longer there: 87 XLM for a 57 KB contract, in our simulation.

## Limits

- **A guard protects a door, not the room.** If money can leave by another function, the guardian has to name that one too.
- **It needs a separate way out.** Blend's `submit` both lends and pays customers back, so closing it would trap them. Cliquet would not have protected Blend as it is written.
- **A pause for each function does the same job**, where a team planned one. Cliquet is for the functions nobody planned for, on code that is already audited and live.
- **The cap counts raw amounts, for each contract on its own.** Use one cap for one token. Ten contracts capped at 500 can let out 5,000. Amounts of 2^55 units or more are refused.
- **Large contracts have less room.** A transaction can write 132,096 bytes, and an emergency writes the whole code. Up to 105,000 bytes of code, all 32 patches a fleet can hold fit. At 120,000 bytes about 15 do, and at 130,000 one.
- **A stolen guardian key is a nuisance.** It can close every door you did not protect, and stack up to 32 patches. If closing `repay` or `liquidate` would hurt your customers, protect them too.
- **The signers keep full power, after the delay.** So does your contract's own `upgrade` key, until a guardian closes that door as well.

[docs/SECURITY.md](docs/SECURITY.md) goes through who can do what.

## What is simulated, and what is not finished

- The vault is ours, and its hole is left open on purpose. The money is test XLM. The thief, the customer and the signers are keys your browser makes and forgets.
- _Practice, offline_ runs the real contract engine with the limits and prices of the test network. Around it there is one node, no consensus, and only the operations the demo needs.
- We tested Circle's published code on our own copy, with a token we made up. None of the teams named here is involved in this project.
- Nobody has audited Cliquet. It runs on the test network only, and should stay there until someone has.
- The bot has one simple rule, a drop within a time window. A thief patient enough to stay under it is not noticed.

## Neighbours

A patch that can only restrict is an old idea, and a good one. [Talos](https://arxiv.org/abs/1711.00795), [KARMA](https://www.usenix.org/conference/usenixsecurity17/technical-sessions/presentation/chen) and [RapidPatch](https://www.usenix.org/conference/usenixsecurity22/presentation/he-yi) did it for servers, Android kernels and embedded devices. [EVMPatch](https://arxiv.org/abs/2010.00341) rewrites Ethereum bytecode, and the owner of the contract deploys the result. The Sentinel of [Morpho vaults](https://docs.morpho.org/curate/concepts/roles/) is a role that can only reduce risk, through settings written in advance. [Phylax](https://docs.linea.build/network/how-to/write-and-deploy-assertions) has the sequencer reject transactions that break a rule.

On Stellar, [Decoy](https://github.com/capinhoooo/decoy) switches a fleet to a frozen version prepared in advance, [Sluice](https://github.com/n0rv-TvT/sluice) caps how fast tokens leave a protocol that pays through it, [XOXNO](https://github.com/XOXNO/rs-lending-xlm) has halt flags and caps in its own code, and validators can freeze ledger entries by vote ([CAP-77](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0077.md), which [Icewrit](https://github.com/kasbsquall/icewrit) helps prepare). Contracts that install ready-made code exist too, such as [smartdeploy](https://github.com/TENK-DAO/smartdeploy) and [LiquidsFi](https://github.com/LiquidsFi/liquidsfi-bridge-soroban).

What we have not found elsewhere is a contract that rewrites the code of another one on the ledger, from a closed list of rules, so that nobody has to be trusted with the patch.

## In this repository

[AGENTS.md](AGENTS.md) has the structure, the tests and how to build. Everything was written for [Stellar Hacks: Full Orbit](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail), in December 2026.

Apache-2.0, see [LICENSE](LICENSE). The fonts of the page, Zilla Slab and Courier Prime, are under the SIL Open Font License.
