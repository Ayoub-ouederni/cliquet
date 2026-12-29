# Working on Cliquet

## Run it

```sh
npm start
```

Serves the page at http://localhost:4103 (`PORT=8080 npm start` for another port). It has no dependency: the compiled contracts and the built page are in the repository.

## Test it

```sh
npm install
npx playwright install chromium webkit   # once, for the page tests
npm test                                 # types, client, command line, stories, page: about 40 seconds
npm run fetch-real                       # once, the real contracts some tests use
cargo test --release -- --include-ignored   # contracts and engine
npm run check-evidence                   # asks the test network about our transactions
```

- `npm test` needs Node 22.12 or later, and no internet: it runs on the practice network. Without the browsers, the page tests are skipped.
- `NETWORK=testnet node --test tests/js/page.test.js` plays the visit on the public test network, in two browsers at once. It takes a little over two minutes.
- `npm run fetch-real` downloads the 13 real contracts some tests use, and checks their hashes. They belong to their authors, so they are not in the repository. Without them, use `cargo test --release`, which lists those tests as ignored.

## Structure

| Path                         | What it is                                                                                                                   |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `crates/patch/`              | The engine: reads a Wasm module, writes the guards. No dependency, no allocation, no unsafe code. Start with `src/guard.rs`. |
| `crates/patch-web/`          | The same engine, compiled for browsers and Node.                                                                             |
| `crates/local-network/`      | The practice network: Stellar's contract engine behind the calls of a public node.                                           |
| `contracts/cliquet/`         | Fleets, emergencies, governance, adoption.                                                                                   |
| `contracts/adapter/`         | 575 bytes a live contract runs for an instant while it joins a fleet.                                                        |
| `contracts/demo-vault/`      | The vault of the demo, with a hole left open on purpose. **Never use it.**                                                   |
| `contracts/playground/`      | Opens a bank for each visitor.                                                                                               |
| `tests/tests/`               | Contract tests, on the real host.                                                                                            |
| `client/`                    | The JavaScript client the page, the command line and the bot share.                                                          |
| `client/wasm.js`             | Compares code before and after. Written separately from the engine, to check it.                                             |
| `client/watch.js`            | The bot.                                                                                                                     |
| `bin/`                       | The command line.                                                                                                            |
| `web/`                       | The page. Sources in `web/src` and `web/styles`, result in `web/dist`.                                                       |
| `scripts/stories.mjs`        | Every claim, as a story that runs on the test network (evidence) and on the practice one (tests).                            |
| `artifacts/`, `deployments/` | Compiled files with their checksums, contract addresses, evidence.                                                           |

## Change it

- After a change in `client/` or `web/`: `npm run build:web`. A test fails if `web/dist` is out of date.
- After a change in `contracts/` or `crates/`: `npm run build:contracts` (Rust 1.101.0 and stellar-cli 30.1.0), then `npm run deploy` to put it on the test network, then `npm run evidence` to replay the stories there. A test fails until the README links to the new addresses and transactions.
- The test network forgets contracts nobody uses. `deployments/testnet.json` says until which ledger ours are paid for; `npm run deploy` starts over.
- Format with `npx prettier --write .` and `cargo fmt`.

## Rules worth knowing

- A guard may only return an error or call the next function with the arguments it was given. Anything else in `guard.rs` breaks the promise of the project. `tests/tests/differential.rs` and `client/wasm.js` are there to notice.
- Every refusal has a name: contract errors in `contracts/cliquet/src/error.rs`, guard errors 9001 to 9003 in `client/refusals.js`.
- No key belongs in the repository. Scripts and the page make their own and forget them. The command line reads `CLIQUET_SECRET` from the environment.
