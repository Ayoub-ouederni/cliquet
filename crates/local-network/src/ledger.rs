//! The state of the network.

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use sha2::{Digest, Sha256};
use soroban_env_host::budget::Budget;
use soroban_env_host::storage::Storage;
use soroban_env_host::storage::{EntryWithLiveUntil, SnapshotSource};
use soroban_env_host::xdr::{
    AccountEntry, AccountEntryExt, AccountId, ConfigSettingContractLedgerCostV0,
    ConfigSettingEntry, ConfigSettingId, Hash, LedgerEntry, LedgerEntryData, LedgerEntryExt,
    LedgerKey, LedgerKeyAccount, LedgerKeyConfigSetting, Limits, ReadXdr, SequenceNumber, String32,
    Thresholds, WriteXdr,
};
use soroban_env_host::{Host, HostError, LedgerInfo, ModuleCache};
use soroban_simulation::NetworkConfig;

use crate::apply::Outcome;
use crate::PASSPHRASE;

const PROTOCOL: u32 = 30;
const BASE_RESERVE: u32 = 5_000_000;

/// Every ledger entry, and until when it lives if it is one that expires.
#[derive(Default)]
pub struct Entries {
    all: RefCell<HashMap<Vec<u8>, EntryWithLiveUntil>>,
    /// What simulations looked for and did not find.
    missing: RefCell<Vec<LedgerKey>>,
}

pub fn xdr(value: &impl WriteXdr) -> Vec<u8> {
    value.to_xdr(Limits::none()).expect("values built here can be written")
}

impl Entries {
    pub fn get(&self, key: &LedgerKey) -> Option<EntryWithLiveUntil> {
        self.all.borrow().get(&xdr(key)).cloned()
    }

    pub fn set(&self, key: &LedgerKey, entry: LedgerEntry, live_until: Option<u32>) {
        self.all.borrow_mut().insert(xdr(key), (Rc::new(entry), live_until));
    }

    pub fn remove(&self, key: &LedgerKey) {
        self.all.borrow_mut().remove(&xdr(key));
    }

    pub fn live_until(&self, key: &LedgerKey, ledger: u32) {
        if let Some((_, Some(live_until))) = self.all.borrow_mut().get_mut(&xdr(key)) {
            *live_until = ledger.max(*live_until);
        }
    }

    /// The entries simulations did not find since the last time this was asked.
    pub fn take_missing(&self) -> Vec<LedgerKey> {
        self.missing.take()
    }
}

impl SnapshotSource for Entries {
    fn get(&self, key: &Rc<LedgerKey>) -> Result<Option<EntryWithLiveUntil>, HostError> {
        let found = Entries::get(self, key);
        if found.is_none() {
            self.missing.borrow_mut().push((**key).clone());
        }
        Ok(found)
    }
}

/// A meter with the prices of the real network.
pub fn budget(config: &NetworkConfig, instructions: u64, memory: u64) -> Budget {
    let (cpu, mem) = (config.cpu_cost_params.clone(), config.memory_cost_params.clone());
    Budget::try_from_configs(instructions, memory, cpu, mem).expect("prices the engine knows")
}

pub struct Ledger {
    pub entries: Rc<Entries>,
    pub config: NetworkConfig,
    /// What one transaction may read and write, among other things.
    pub limits: ConfigSettingContractLedgerCostV0,
    /// Contract code already read and checked. Real nodes keep one too, and
    /// simulations count on it when they estimate what a call will cost.
    modules: ModuleCache,
    /// Compiles code for `modules`, at nobody's expense.
    compiler: Host,
    pub sequence: u32,
    /// Seconds since 1970.
    pub now: u64,
    pub transactions: HashMap<Hash, Outcome>,
}

impl Ledger {
    pub fn new() -> Ledger {
        let entries = Entries::default();
        let settings: Vec<HashMap<String, String>> =
            serde_json::from_str(include_str!("../settings.json")).expect("a list of settings");
        for setting in settings {
            let read = |field: &str| setting[field].as_str();
            let key = LedgerKey::from_xdr_base64(read("key"), Limits::none()).expect("a key");
            let data =
                LedgerEntryData::from_xdr_base64(read("value"), Limits::none()).expect("a value");
            entries.set(&key, entry(data), None);
        }
        let config = NetworkConfig::load_from_snapshot(&entries).expect("every setting needed");
        let key = LedgerKey::ConfigSetting(LedgerKeyConfigSetting {
            config_setting_id: ConfigSettingId::ContractLedgerCostV0,
        });
        let limits = match entries.get(&key).map(|(entry, _)| entry.data.clone()) {
            Some(LedgerEntryData::ConfigSetting(ConfigSettingEntry::ContractLedgerCostV0(l))) => l,
            _ => panic!("no limits among the settings"),
        };
        let compiler =
            Host::with_storage_and_budget(Storage::default(), budget(&config, u64::MAX, u64::MAX));
        let modules = ModuleCache::new(&compiler).expect("an empty cache");
        Ledger {
            entries: Rc::new(entries),
            config,
            limits,
            modules,
            compiler,
            sequence: 1,
            now: 0,
            transactions: HashMap::new(),
        }
    }

    pub fn modules(&self) -> ModuleCache {
        self.modules.clone()
    }

    /// Writes an entry. Fails if it is code the engine does not take.
    pub fn write(&self, mut entry: LedgerEntry, live_until: Option<u32>) -> Result<(), HostError> {
        if let LedgerEntryData::ContractCode(contract) = &entry.data {
            let code = contract.code.as_slice();
            self.modules.parse_and_cache_module_simple(&self.compiler, PROTOCOL, code)?;
        }
        entry.last_modified_ledger_seq = self.sequence;
        self.entries.set(&entry.to_key(), entry, live_until);
        Ok(())
    }

    pub fn network_id() -> [u8; 32] {
        Sha256::digest(PASSPHRASE).into()
    }

    pub fn info(&self) -> LedgerInfo {
        let mut info = LedgerInfo {
            protocol_version: PROTOCOL,
            sequence_number: self.sequence,
            timestamp: self.now,
            network_id: Self::network_id(),
            base_reserve: BASE_RESERVE,
            ..Default::default()
        };
        self.config.fill_config_fields_in_ledger_info(&mut info);
        info
    }

    pub fn account(&self, id: &AccountId) -> Option<AccountEntry> {
        match &self.entries.get(&account_key(id))?.0.data {
            LedgerEntryData::Account(account) => Some(account.clone()),
            _ => None,
        }
    }

    pub fn set_account(&self, account: AccountEntry) {
        let key = account_key(&account.account_id);
        self.entries.set(&key, entry(LedgerEntryData::Account(account)), None);
    }

    /// Creates an account out of thin air. Returns whether it is new.
    pub fn create_account(&self, id: AccountId, balance: i64) -> bool {
        let new = self.account(&id).is_none();
        if new {
            self.set_account(AccountEntry {
                account_id: id,
                balance,
                seq_num: SequenceNumber(i64::from(self.sequence) << 32),
                num_sub_entries: 0,
                inflation_dest: None,
                flags: 0,
                home_domain: String32::default(),
                thresholds: Thresholds([1, 0, 0, 0]),
                signers: Default::default(),
                ext: AccountEntryExt::V0,
            });
        }
        new
    }
}

pub fn account_key(id: &AccountId) -> LedgerKey {
    LedgerKey::Account(LedgerKeyAccount { account_id: id.clone() })
}

pub fn entry(data: LedgerEntryData) -> LedgerEntry {
    LedgerEntry { last_modified_ledger_seq: 1, data, ext: LedgerEntryExt::V0 }
}
