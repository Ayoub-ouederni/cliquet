//! Opening, loading and saving fleets.

use soroban_sdk::{contracttype, Address, Bytes, BytesN, Env, Executable, IntoVal, String, Vec};

use crate::{code, events, Config, Error, Fleet};

const MAX_NAME: u32 = 32;
const MAX_GUARDIANS: u32 = 8;
const MAX_SIGNERS: u32 = 16;
const MAX_DELAY: u64 = 30 * 24 * 60 * 60;

const DAY: u32 = 24 * 60 * 60 / 5;
/// This contract's own life is topped up to 120 days when it falls under 30.
const OWN_LIFE: u32 = 120 * DAY;
const OWN_LIFE_LOW: u32 = 30 * DAY;

#[contracttype]
enum Key {
    Fleet(String),
}

pub fn open(
    env: &Env,
    creator: Address,
    name: String,
    code: Bytes,
    config: Config,
) -> Result<String, Error> {
    let hash = BytesN::from(env.crypto().sha256(&code));
    // Signing the hash instead of the code keeps the transaction small.
    creator.require_auth_for_args((name.clone(), hash.clone(), config.clone()).into_val(env));

    let tag = tag(&creator, &name)?;
    if env.storage().persistent().has(&Key::Fleet(tag.clone())) {
        return Err(Error::FleetExists);
    }
    check_config(&config)?;
    for function in config.protected.iter() {
        if !code::exports(env, &code, &function)? {
            return Err(Error::ProtectedNotFound);
        }
    }

    env.executable_refs().set(&tag, &hash);
    let fleet = Fleet { config, guards: Vec::new(env), next_guard: 0, next_proposal: 0 };
    save(env, &tag, &fleet);
    keep_alive(env, &tag, &fleet, None);
    events::Opened { tag: tag.clone(), code: hash, config: fleet.config }.publish(env);
    Ok(tag)
}

/// Including the creator in the tag means nobody can squat a name.
fn tag(creator: &Address, name: &String) -> Result<String, Error> {
    let bytes = name.to_bytes();
    let valid = |c: u8| matches!(c, b'a'..=b'z' | b'0'..=b'9' | b'-');
    if bytes.is_empty() || bytes.len() > MAX_NAME || !bytes.iter().all(valid) {
        return Err(Error::BadName);
    }
    let mut tag = creator.to_string().to_bytes();
    tag.push_back(b'/');
    tag.append(&bytes);
    Ok(tag.to_string())
}

pub fn check_config(config: &Config) -> Result<(), Error> {
    let guardians = config.guardians.len();
    if guardians == 0 || guardians > MAX_GUARDIANS || has_duplicates(&config.guardians) {
        return Err(Error::BadGuardians);
    }
    let signers = config.signers.len();
    if signers > MAX_SIGNERS
        || has_duplicates(&config.signers)
        || config.threshold == 0
        || config.threshold > signers
    {
        return Err(Error::BadSigners);
    }
    if config.delay > MAX_DELAY {
        return Err(Error::BadDelay);
    }
    if config.protected.is_empty() {
        return Err(Error::NothingProtected);
    }
    Ok(())
}

fn has_duplicates(addresses: &Vec<Address>) -> bool {
    addresses.iter().any(|a| addresses.first_index_of(&a) != addresses.last_index_of(&a))
}

pub fn load(env: &Env, tag: &String) -> Result<Fleet, Error> {
    let fleet = env.storage().persistent().get(&Key::Fleet(tag.clone()));
    fleet.ok_or(Error::UnknownFleet)
}

pub fn save(env: &Env, tag: &String, fleet: &Fleet) {
    env.storage().persistent().set(&Key::Fleet(tag.clone()), fleet);
}

pub fn live_code(env: &Env, tag: &String) -> Result<BytesN<32>, Error> {
    env.executable_refs().get(tag).ok_or(Error::UnknownFleet)
}

/// Checks that `witness`, if given, really runs the fleet's code.
pub fn check_witness(env: &Env, tag: &String, witness: Option<&Address>) -> Result<(), Error> {
    let live = Executable::Wasm(live_code(env, tag)?);
    match witness {
        Some(member) if member.executable() != Some(live) => Err(Error::NotInFleet),
        _ => Ok(()),
    }
}

/// Extends the fleet's record and reference, this contract, and, through
/// `member`, the code the fleet runs.
pub fn keep_alive(env: &Env, tag: &String, fleet: &Fleet, member: Option<&Address>) {
    let ledgers = fleet.config.keep_alive;
    let key = Key::Fleet(tag.clone());
    env.storage().persistent().extend_ttl(&key, ledgers, ledgers);
    env.executable_refs().extend_ttl(tag, ledgers, ledgers);
    env.storage().instance().extend_ttl(OWN_LIFE_LOW, OWN_LIFE);
    if let Some(member) = member {
        env.deployer().extend_ttl(member.clone(), ledgers, ledgers);
    }
}
