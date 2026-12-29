//! Test bench: the compiled contracts, exactly as deployed, in the real
//! Soroban host.

use std::path::{Path, PathBuf};

mod wasm;

use cliquet::{Config, Door, Period, Rule};
use soroban_sdk::{
    testutils::{Address as _, BytesN as _, EnvTestConfig},
    token::{StellarAssetClient, TokenClient},
    vec, Address, Bytes, BytesN, ContractExecutable, ContractExecutableRef, Env, Error, IntoVal,
    InvokeError, String as SorobanString, Symbol, TryFromVal, Val, Vec as SorobanVec,
};

pub use cliquet::CliquetClient;
pub use wasm::*;

pub const UNIT: i128 = 10_000_000;
/// Error numbers returned by the guards themselves.
pub use cliquet_patch::{ERR_AMOUNT, ERR_CAP_REACHED, ERR_CLOSED, ERR_ITEM, ERR_SAME};

pub fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().to_path_buf()
}

pub fn artifact(name: &str) -> Vec<u8> {
    let path = root().join("artifacts").join(format!("{name}.wasm"));
    std::fs::read(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

/// Code of contracts live on the public test network, once fetched with
/// `npm run fetch-real`. It belongs to its authors, so it is not in the
/// repository, and the tests that need it are ignored unless asked for.
pub fn real_contracts() -> Vec<(String, Vec<u8>)> {
    let mut all: Vec<_> = std::fs::read_dir(root().join("tests/real"))
        .into_iter()
        .flatten()
        .map(|f| f.unwrap().path())
        .filter(|p| p.extension().is_some_and(|x| x == "wasm"))
        .map(|p| (p.file_stem().unwrap().to_str().unwrap().into(), std::fs::read(&p).unwrap()))
        .collect();
    all.sort();
    assert!(!all.is_empty(), "no contracts in tests/real, run `npm run fetch-real` first");
    all
}

/// How a contract call ended.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Refusal {
    /// The contract returned an error with this number.
    Contract(u32),
    /// The host stopped the call.
    Host(String),
}

pub fn call(
    env: &Env,
    id: &Address,
    function: &str,
    args: SorobanVec<Val>,
) -> Result<Val, Refusal> {
    let result = env.try_invoke_contract::<Val, Error>(id, &Symbol::new(env, function), args);
    match result {
        Ok(Ok(v)) => Ok(v),
        Err(Err(InvokeError::Contract(code))) => Err(Refusal::Contract(code)),
        Err(Ok(e)) if e.is_type(soroban_sdk::xdr::ScErrorType::Contract) => {
            Err(Refusal::Contract(e.get_code()))
        }
        other => Err(Refusal::Host(format!("{other:?}"))),
    }
}

pub fn bench_env() -> Env {
    let env = Env::new_with_config(EnvTestConfig { capture_snapshot_at_drop: false });
    env.mock_all_auths();
    env.cost_estimate().budget().reset_unlimited();
    env
}

/// The live code of a contract, read back from the ledger, the way anyone can
/// through a public node.
pub fn read_code(env: &Env, contract: &Address) -> Vec<u8> {
    use soroban_sdk::{xdr::LedgerEntryData, Executable};
    let Some(Executable::Wasm(hash)) = contract.executable() else { panic!("not a Wasm contract") };
    for (_, (entry, _)) in env.to_ledger_snapshot().ledger_entries {
        if let LedgerEntryData::ContractCode(c) = &entry.data {
            if c.hash.0 == hash.to_array() {
                return c.code.to_vec();
            }
        }
    }
    panic!("code not found")
}

/// The code of one of them.
pub fn real(name: &str) -> Vec<u8> {
    real_contracts().into_iter().find(|(n, _)| n == name).expect(name).1
}

/// A fleet for the code of someone else, with one guardian.
pub struct Fleet {
    pub env: Env,
    pub cliquet: CliquetClient<'static>,
    pub tag: SorobanString,
    pub guardian: Address,
}

impl Fleet {
    pub fn open(env: &Env, code: &[u8], protected: &str) -> Fleet {
        let cliquet = CliquetClient::new(env, &env.register(artifact("cliquet").as_slice(), ()));
        let code = Bytes::from_slice(env, code);
        env.deployer().upload_contract_wasm(code.clone());
        let guardian = Address::generate(env);
        let config = Config {
            guardians: vec![env, guardian.clone()],
            signers: vec![env, guardian.clone()],
            threshold: 1,
            delay: 0,
            protected: vec![env, Symbol::new(env, protected)],
            keep_alive: 100_000,
        };
        let tag = cliquet.open(&guardian, &SorobanString::from_str(env, "real"), &code, &config);
        Fleet { env: env.clone(), cliquet, tag, guardian }
    }

    /// Deploys a contract that runs whatever code the fleet's tag names.
    pub fn deploy(&self, args: SorobanVec<Val>) -> Address {
        let (owner, tag) = (self.cliquet.address.clone(), self.tag.clone());
        self.env
            .deployer()
            .with_address(self.guardian.clone(), BytesN::<32>::random(&self.env))
            .deploy_contract(
                ContractExecutable::ExternalRef(ContractExecutableRef { owner, tag }),
                args,
            )
    }

    /// The guardian patches the code that `member` runs now. What is installed
    /// is what the engine predicts off-chain.
    pub fn emergency(
        &self,
        member: &Address,
        doors: &[(&str, u32)],
        rule: Rule,
    ) -> Result<BytesN<32>, cliquet::Error> {
        let live = read_code(&self.env, member);
        let (code, member) = (Bytes::from_slice(&self.env, &live), Some(member.clone()));
        let named = doors_of(&self.env, doors);
        let number = self.cliquet.fleet(&self.tag).next_guard;
        let hash = self
            .cliquet
            .try_emergency(&self.tag, &self.guardian, &code, &named, &rule, &member)
            .map_err(|e| e.expect("a named refusal"))?
            .unwrap();
        let doors: Vec<_> = doors
            .iter()
            .map(|(name, arg)| cliquet_patch::Door { name: name.as_bytes(), arg: *arg })
            .collect();
        let mut field = String::new();
        let rule = for_the_engine(&rule, number, &mut field);
        let predicted = patch_offline(&live, &doors, rule).unwrap();
        let predicted = Bytes::from_slice(&self.env, &predicted);
        assert_eq!(hash, self.env.crypto().sha256(&predicted).to_bytes());
        Ok(hash)
    }
}

pub fn doors_of(env: &Env, doors: &[(&str, u32)]) -> SorobanVec<Door> {
    doors.iter().fold(vec![env], |mut all, (function, arg)| {
        all.push_back(Door { function: Symbol::new(env, function), arg: *arg });
        all
    })
}

/// The same rule, as the engine takes it. `field` keeps the name it needs.
pub fn for_the_engine<'a>(
    rule: &Rule,
    counter: u32,
    field: &'a mut String,
) -> cliquet_patch::Rule<'a> {
    use cliquet_patch::{Period as P, Rule as R};
    match rule {
        Rule::Close => R::Close,
        Rule::Cap(total) => R::Cap { total: *total, counter },
        Rule::CapPer(total, period) => {
            let period = match period {
                Period::Seconds(n) => P::Seconds(*n),
                Period::Ledgers(n) => P::Ledgers(*n),
            };
            R::CapPer { total: *total, period, counter }
        }
        Rule::Distinct(other) => R::Distinct { other: *other },
        Rule::Without(name, value) => {
            *field = Symbol::to_string(name);
            R::Without { field: field.as_bytes(), value: *value }
        }
    }
}

/// Small deterministic generator, so that a failure can be replayed.
pub struct Dice(pub u64);

impl Dice {
    pub fn roll(&mut self, sides: u64) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0 % sides
    }
}

/// A fleet of demo vaults with money in them.
pub struct Bank {
    pub env: Env,
    pub cliquet: CliquetClient<'static>,
    pub tag: SorobanString,
    pub guardian: Address,
    pub signers: Vec<Address>,
    pub admin: Address,
    pub token: Address,
    pub vaults: Vec<Address>,
    pub alice: Address,
    pub thief: Address,
}

pub const DELAY: u64 = 3600;

impl Bank {
    /// `vaults` vaults, each holding 10 000 deposited by Alice.
    pub fn new(vaults: usize) -> Bank {
        Bank::with_code(vaults, &artifact("demo_vault"))
    }

    /// The same, when the vaults run other code with the same functions.
    pub fn with_code(vaults: usize, code: &[u8]) -> Bank {
        let env = bench_env();
        let cliquet = CliquetClient::new(&env, &env.register(artifact("cliquet").as_slice(), ()));
        let code = Bytes::from_slice(&env, code);
        env.deployer().upload_contract_wasm(code.clone());
        let guardian = Address::generate(&env);
        let signers: Vec<_> = (0..3).map(|_| Address::generate(&env)).collect();
        let admin = Address::generate(&env);
        let config = Config {
            guardians: vec![&env, guardian.clone()],
            signers: SorobanVec::from_slice(&env, &signers),
            threshold: 2,
            delay: DELAY,
            protected: ["withdraw", "repay"].iter().fold(vec![&env], |mut v, f| {
                v.push_back(Symbol::new(&env, f));
                v
            }),
            keep_alive: 100_000,
        };
        let tag = cliquet.open(&admin, &SorobanString::from_str(&env, "vaults"), &code, &config);
        let issuer = Address::generate(&env);
        let token = env.register_stellar_asset_contract_v2(issuer).address();
        let mut bank = Bank {
            alice: Address::generate(&env),
            thief: Address::generate(&env),
            env,
            cliquet,
            tag,
            guardian,
            signers,
            admin,
            token,
            vaults: Vec::new(),
        };
        bank.mint(&bank.alice, vaults as i128 * 10_000 * UNIT);
        for _ in 0..vaults {
            let vault = bank.deploy_vault();
            bank.call(&vault, "deposit", &bank.alice, 10_000 * UNIT).unwrap();
            bank.vaults.push(vault);
        }
        bank
    }

    /// Deploys a vault that runs whatever code the fleet's tag names.
    pub fn deploy_vault(&self) -> Address {
        let reference =
            ContractExecutableRef { owner: self.cliquet.address.clone(), tag: self.tag.clone() };
        self.env
            .deployer()
            .with_address(self.admin.clone(), BytesN::<32>::random(&self.env))
            .deploy_contract(
                ContractExecutable::ExternalRef(reference),
                (self.admin.clone(), self.token.clone()),
            )
    }

    pub fn mint(&self, to: &Address, amount: i128) {
        StellarAssetClient::new(&self.env, &self.token).mint(to, &amount);
    }

    pub fn balance(&self, of: &Address) -> i128 {
        TokenClient::new(&self.env, &self.token).balance(of)
    }

    /// Calls a vault function that takes `(who, amount)`.
    pub fn call(&self, vault: &Address, f: &str, who: &Address, n: i128) -> Result<i128, Refusal> {
        let args = vec![&self.env, who.to_val(), n.into_val(&self.env)];
        call(&self.env, vault, f, args).map(|v| i128::try_from_val(&self.env, &v).unwrap())
    }

    pub fn borrow_to(&self, vault: &Address, who: &Address, n: i128) -> Result<i128, Refusal> {
        let args = vec![&self.env, who.to_val(), who.to_val(), n.into_val(&self.env)];
        call(&self.env, vault, "borrow_to", args)
            .map(|v| i128::try_from_val(&self.env, &v).unwrap())
    }

    /// The code of the fleet, read back from the ledger.
    pub fn live_code(&self) -> Vec<u8> {
        read_code(&self.env, &self.vaults[0])
    }

    /// The guardian patches the live code.
    pub fn emergency(
        &self,
        doors: &[(&str, u32)],
        rule: Rule,
    ) -> Result<BytesN<32>, cliquet::Error> {
        self.emergency_with(&self.live_code(), doors, rule)
    }

    pub fn emergency_with(
        &self,
        code: &[u8],
        doors: &[(&str, u32)],
        rule: Rule,
    ) -> Result<BytesN<32>, cliquet::Error> {
        let code = Bytes::from_slice(&self.env, code);
        let witness = self.vaults.first().cloned();
        let doors = doors_of(&self.env, doors);
        let r =
            self.cliquet.try_emergency(&self.tag, &self.guardian, &code, &doors, &rule, &witness);
        match r {
            Ok(hash) => Ok(hash.unwrap()),
            Err(e) => Err(e.expect("a named refusal")),
        }
    }
}
