//! The guardian's only power.

use soroban_sdk::{Address, Bytes, BytesN, Env, Executable, IntoVal, String, Vec};

use crate::{code, events, fleet, Config, Door, Error, Guard, Rule};

/// Guards make the code a little larger and every call a little dearer, so a
/// hostile guardian must not be able to stack them forever.
const MAX_GUARDS: u32 = 32;

pub fn emergency(
    env: &Env,
    tag: String,
    guardian: Address,
    code: Bytes,
    doors: Vec<Door>,
    rule: Rule,
    witness: Option<Address>,
) -> Result<BytesN<32>, Error> {
    let mut fleet = fleet::load(env, &tag)?;
    if !fleet.config.guardians.contains(&guardian) {
        return Err(Error::NotGuardian);
    }
    let before = BytesN::from(env.crypto().sha256(&code));
    // Signing the hash instead of the code keeps the transaction small enough
    // for the largest contracts.
    guardian.require_auth_for_args(
        (tag.clone(), before.clone(), doors.clone(), rule.clone(), witness.clone()).into_val(env),
    );

    if before != fleet::live_code(env, &tag)? {
        return Err(Error::WrongCode);
    }
    if fleet.guards.len() >= MAX_GUARDS {
        return Err(Error::TooManyGuards);
    }
    check_doors(env, &fleet.config, &doors)?;

    let number = fleet.next_guard;
    let patched = code::patched(env, &code, &doors, &rule, number)?;
    let after = env.deployer().upload_contract_wasm(patched);
    env.executable_refs().set(&tag, &after);
    if let Some(member) = &witness {
        if member.executable() != Some(Executable::Wasm(after.clone())) {
            return Err(Error::NotInFleet);
        }
    }

    let guard = Guard {
        number,
        guardian,
        doors,
        rule,
        before,
        after: after.clone(),
        installed_at: env.ledger().timestamp(),
    };
    fleet.guards.push_back(guard.clone());
    fleet.next_guard += 1;
    fleet::save(env, &tag, &fleet);
    fleet::keep_alive(env, &tag, &fleet, witness.as_ref());
    events::Patched { tag, guard }.publish(env);
    Ok(after)
}

fn check_doors(env: &Env, config: &Config, doors: &Vec<Door>) -> Result<(), Error> {
    for door in doors.iter() {
        let reserved = code::Name::new(env, &door.function).is_reserved();
        if reserved || config.protected.contains(&door.function) {
            return Err(Error::ProtectedFunction);
        }
    }
    Ok(())
}
