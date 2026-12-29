# Cliquet

**Emergency patches for Stellar contracts that can only say no.**

In August 2026 an attacker took about $717,000 from a pool behind Blend. Blend paused its backstop, and roughly $170 million left Stellar between August 22 and 27, [most of it after the pause rather than through the exploit](https://pro.edgex.exchange/en-US/news/article/stellar-tvl-falls-after-blend-exploit). When a contract is under attack, its team usually has two buttons: one that pauses everything, customers' withdrawals included, and one that can change anything, which takes several people to press.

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
| Cliquet                                         | [`CAPPIUOYSFZQSCAH2QYITATEWU7CDHGO5PL57Q3ABIFIPKPPDPBV72FD`](https://stellar.expert/explorer/testnet/contract/CAPPIUOYSFZQSCAH2QYITATEWU7CDHGO5PL57Q3ABIFIPKPPDPBV72FD) |
| Playground, which opens a bank for each visitor | [`CCOXHN76W26N5BDIGIPOJROKTXGJZ2BNCLIVCX3RLLEB7CGSOP4XM3DK`](https://stellar.expert/explorer/testnet/contract/CCOXHN76W26N5BDIGIPOJROKTXGJZ2BNCLIVCX3RLLEB7CGSOP4XM3DK) |

Neither has an administrator, and neither can be upgraded. Some of the transactions we sent:

| What happened                                              | Result                                                                                                                             |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| A guardian caps two functions on three vaults              | [accepted](https://stellar.expert/explorer/testnet/tx/d1ad269266a4bc9f06e32bb57384b5d534c7b25d8a8d88d1647b868daf4e953c)            |
| The thief borrows again                                    | [`CapReached`](https://stellar.expert/explorer/testnet/tx/e01762541f3eec634c667f0a966cad8b421d55028be6c0bfaca12ab90851b8ac)        |
| A customer withdraws everything                            | [accepted](https://stellar.expert/explorer/testnet/tx/0e01e3bb3b6940b38d27e63da0464836658b9255cf582549f58ac96746330b20)            |
| The guardian tries to close withdrawals                    | [`ProtectedFunction`](https://stellar.expert/explorer/testnet/tx/1b3f82ad029ea03bc112a20e60f23aa4684bef1f62bb487eb917c599194b80ab) |
| The guardian supplies code changed by one bit              | [`WrongCode`](https://stellar.expert/explorer/testnet/tx/2ac66c9ca57e9274cd9998ebc6279b072292471ce9791556542820c24d3cfd09)         |
| A bot closes the doors, one ledger after a theft           | [accepted](https://stellar.expert/explorer/testnet/tx/3cb6c06ee9e5eb8dbedf06db886e3414905d1d188da6644280ee36bffa2deace)            |
| A vault that never heard of Cliquet joins during an attack | [accepted](https://stellar.expert/explorer/testnet/tx/7d90f613915984ed98e8a306adf4aaccdf6daf0db84dd77c5d455c729cf1b222)            |
| Circle's bridge code, on our own copy, gets capped         | [accepted](https://stellar.expert/explorer/testnet/tx/ead44a1f2f53fc19935508d04052a04609ec8cd2bbdb41cc58b78f028712ae4f)            |

All 38 transactions, in five stories, are in [`deployments/evidence.json`](deployments/evidence.json) and on the page. `npm run check-evidence` asks the network about each one: did it happen, and was it refused for the reason we give? (Nodes forget reasons after a week. The outcome stays.)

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

The guardian's key can only make a contract refuse, so a program can have it. Ours watches what the vaults hold and patches the doors you chose when money leaves too fast. In 15 attacks out of 15 on the test network, the patch was in the next ledger, 5 seconds after the first theft. Try it, with real transactions or offline (this needs Node 22.12 or later):

```sh
npm install
node bin/cliquet.js drill
node bin/cliquet.js drill --network practice
```

`node bin/cliquet.js --help` lists the rest: inspect a contract, preview a patch, open a fleet, patch it, rebuild its live code from the public list of guards.

## What we checked

- **Real contracts.** 531 patches, on every function of 13 contracts published by Blend, Circle, Chainlink, OpenZeppelin, Pyth, RedStone, Reflector, Soroswap and Stellar Private Payments. The Soroban host accepted them all, and nothing but the guards had changed.
- **Random calls.** 6,382 calls on a patched vault and on an identical one without patch. No call went through that the original would have refused, or gave another result. The same test does catch guards we broke on purpose.
- **The worst guardian.** One who closes everything they can. Every depositor still leaves with all their money.
- **The network's limits.** An emergency on a 130,000-byte contract stays under half of what a transaction may use.
- **The page.** The whole visit, in Chromium and WebKit, on a computer and on a phone.

An emergency costs what it costs to install code. On the test network we paid 3.7 XLM for our 5.9 KB vault and 9.3 XLM for Circle's 90 KB bridge the first time, and 0.05 XLM once the same patched code had been installed before. On the main network code must be paid for longer: installing a 57 KB contract there was simulated at 87 XLM.

## Limits

- **A guard protects a door, not the room.** If money can leave by another function, the guardian has to name that one too.
- **It needs a separate way out.** Blend's `submit` both lends and pays customers back, so closing it would trap them. Cliquet would not have protected Blend as it is written.
- **A pause for each function does the same job**, where a team planned one. Cliquet is for the functions nobody planned for, on code that is already audited and live.
- **The cap counts raw amounts, for each contract on its own.** Use one cap for one token. Ten contracts capped at 500 can let out 5,000. Amounts of 2^55 units or more are refused.
- **A stolen guardian key is a nuisance.** It can close every door you did not protect, and stack up to 32 guards. If closing `repay` or `liquidate` would hurt your customers, protect them too.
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
