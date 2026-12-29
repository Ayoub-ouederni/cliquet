//! Contracts deployed without Cliquet in mind join a fleet without a byte of
//! their code changing.

use cliquet::{Error, Rule};
use cliquet_tests::*;
use soroban_sdk::testutils::{MockAuth, MockAuthInvoke};
use soroban_sdk::{
    contracttype, symbol_short,
    token::{StellarAssetClient, TokenClient},
    vec, Address, Bytes, BytesN, Env, IntoVal, String, Symbol, Val, Vec as SorobanVec,
};

const BORROW: (&str, u32) = ("borrow", 1);

/// A vault deployed the ordinary way, holding 10 000 from Alice.
fn ordinary_vault(bank: &Bank) -> Address {
    let code = artifact("demo_vault");
    let vault = bank.env.register(code.as_slice(), (bank.admin.clone(), bank.token.clone()));
    bank.mint(&bank.alice, 10_000 * UNIT);
    bank.call(&vault, "deposit", &bank.alice, 10_000 * UNIT).unwrap();
    vault
}

fn adopt(bank: &Bank, member: &Address, operator: &Address) -> Result<(), Why> {
    let upgrade = symbol_short!("upgrade");
    let r = bank.cliquet.try_adopt(&bank.tag, member, operator, &upgrade, &vec![&bank.env]);
    match r {
        Ok(_) => Ok(()),
        Err(Ok(named)) => Err(Why::Named(named)),
        Err(Err(_)) => Err(Why::Host),
    }
}

#[derive(Debug, PartialEq)]
enum Why {
    Named(Error),
    Host,
}

#[test]
fn a_live_vault_joins_with_its_code_and_money_intact() {
    let bank = Bank::new(1);
    let vault = ordinary_vault(&bank);
    let before = read_code(&bank.env, &vault);
    adopt(&bank, &vault, &bank.admin).unwrap();
    assert_eq!(read_code(&bank.env, &vault), before);

    // From now on it follows the fleet.
    bank.emergency(&[BORROW], Rule::Close).unwrap();
    let refused = Err(Refusal::Contract(ERR_CLOSED));
    assert_eq!(bank.call(&vault, "borrow", &bank.thief, UNIT), refused);
    bank.call(&vault, "withdraw", &bank.alice, 10_000 * UNIT).unwrap();
}

/// No preparation at all: the attack is under way, and the team only has its
/// upgrade key. The vault goes from open to guarded in the one call that
/// adopts it.
#[test]
fn adopting_during_an_attack() {
    let bank = Bank::new(1);
    let vault = ordinary_vault(&bank);
    bank.call(&vault, "borrow", &bank.thief, 4_000 * UNIT).unwrap();
    bank.emergency(&[BORROW, ("borrow_to", 2)], Rule::Close).unwrap();
    adopt(&bank, &vault, &bank.admin).unwrap();
    let refused = Err(Refusal::Contract(ERR_CLOSED));
    assert_eq!(bank.call(&vault, "borrow", &bank.thief, UNIT), refused);
    bank.call(&vault, "withdraw", &bank.alice, 6_000 * UNIT).unwrap();
}

#[test]
fn closing_upgrade_disarms_a_stolen_key() {
    let bank = Bank::new(1);
    let vault = ordinary_vault(&bank);
    adopt(&bank, &vault, &bank.admin).unwrap();
    bank.emergency(&[("upgrade", 0)], Rule::Close).unwrap();
    let evil = bank
        .env
        .deployer()
        .upload_contract_wasm(Bytes::from_slice(&bank.env, &artifact("cliquet")));
    let r = call(&bank.env, &vault, "upgrade", vec![&bank.env, evil.to_val()]);
    assert_eq!(r.unwrap_err(), Refusal::Contract(ERR_CLOSED));
}

#[test]
fn a_contract_running_other_code_is_refused() {
    let bank = Bank::new(1);
    let env = &bank.env;
    let door = [cliquet_patch::Door { name: b"borrow", arg: 0 }];
    let other = patch_offline(&artifact("demo_vault"), &door, cliquet_patch::Rule::Close).unwrap();
    let stranger = env.register(other.as_slice(), (bank.admin.clone(), bank.token.clone()));
    let refused = Err(Why::Named(Error::DifferentCode));
    assert_eq!(adopt(&bank, &stranger, &bank.admin), refused);
    assert_eq!(adopt(&bank, &bank.token, &bank.admin), refused);
    assert_eq!(adopt(&bank, &bank.alice, &bank.admin), refused);
}

#[test]
fn only_the_upgrade_key_can_bring_a_contract_in() {
    let bank = Bank::new(1);
    let env = &bank.env;
    let vault = ordinary_vault(&bank);
    let before = read_code(env, &vault);

    // The thief signs for themselves: the vault does not obey them.
    env.mock_auths(&[MockAuth {
        address: &bank.thief,
        invoke: &MockAuthInvoke {
            contract: &bank.cliquet.address,
            fn_name: "adopt",
            args: (
                bank.tag.clone(),
                vault.clone(),
                bank.thief.clone(),
                symbol_short!("upgrade"),
                SorobanVec::<Val>::new(env),
            )
                .into_val(env),
            sub_invokes: &[],
        },
    }]);
    assert_eq!(adopt(&bank, &vault, &bank.thief), Err(Why::Host));
    env.set_auths(&[]);
    assert_eq!(adopt(&bank, &vault, &bank.admin), Err(Why::Host));
    assert_eq!(read_code(env, &vault), before);
}

/// The adapter holds a contract for an instant only, but even if someone left
/// a contract on it, nobody but Cliquet could take it anywhere.
#[test]
fn the_adapter_obeys_cliquet_alone() {
    let bank = Bank::new(1);
    let env = &bank.env;
    let vault = ordinary_vault(&bank);
    let template = artifact("cliquet_adapter");
    let mark = b"THE-ADDRESS-OF-THE-CLIQUET-CONTRACT-IS-WRITTEN-OVER-THIS";
    let at = template.windows(mark.len()).position(|w| w == mark).unwrap();
    let mut adapter = template.clone();
    let owner = bank.cliquet.address.to_string().to_bytes();
    for (i, b) in owner.iter().enumerate() {
        adapter[at + i] = b;
    }
    let hash = env.deployer().upload_contract_wasm(Bytes::from_slice(env, &adapter));
    call(env, &vault, "upgrade", vec![env, hash.to_val()]).unwrap();
    env.set_auths(&[]);
    let r = call(env, &vault, "join_fleet", vec![env, bank.tag.to_val()]);
    assert!(matches!(r, Err(Refusal::Host(_))), "{r:?}");
}

// ---------------------------------------------------------------------------
// Circle's own code, from the public test network, on instances of ours.

#[contracttype]
struct TokenMessengerMinterV2ContractInitParams {
    admin: Address,
    denylister: Address,
    fee_recipient: Address,
    message_body_version: u32,
    message_transmitter: Address,
    min_fee_controller: Address,
    owner: Address,
    pauser: Address,
    remote_domains: SorobanVec<u32>,
    remote_token_messengers: SorobanVec<BytesN<32>>,
    rescuer: Address,
    token_controller: Address,
}

#[contracttype]
struct MessageTransmitterV2ContractInitParams {
    admin: Address,
    attester_manager: Address,
    attesters: SorobanVec<BytesN<20>>,
    local_domain: u32,
    max_message_body_size: u32,
    owner: Address,
    pauser: Address,
    rescuer: Address,
    signature_threshold: u32,
    version: u32,
}

fn circle_bridge(env: &Env, team: &Address, minter: &[u8], transmitter: &[u8]) -> Address {
    let transmitter = env.register(
        transmitter,
        (MessageTransmitterV2ContractInitParams {
            admin: team.clone(),
            attester_manager: team.clone(),
            attesters: vec![env, BytesN::from_array(env, &[7; 20])],
            local_domain: 27,
            max_message_body_size: 8192,
            owner: team.clone(),
            pauser: team.clone(),
            rescuer: team.clone(),
            signature_threshold: 1,
            version: 1,
        },),
    );
    env.register(
        minter,
        (TokenMessengerMinterV2ContractInitParams {
            admin: team.clone(),
            denylister: team.clone(),
            fee_recipient: team.clone(),
            message_body_version: 1,
            message_transmitter: transmitter,
            min_fee_controller: team.clone(),
            owner: team.clone(),
            pauser: team.clone(),
            remote_domains: vec![env, 0u32],
            remote_token_messengers: vec![env, BytesN::from_array(env, &[9; 32])],
            rescuer: team.clone(),
            token_controller: team.clone(),
        },),
    )
}

#[test]
#[ignore = "run `npm run fetch-real` first"]
fn circles_bridge_adopts_and_gets_capped() {
    let real = real_contracts();
    let code = |name: &str| real.iter().find(|(n, _)| n == name).unwrap().1.clone();
    let (minter, transmitter) = (code("cctp_minter"), code("cctp_transmitter"));
    let bank = Bank::new(1); // for its Cliquet contract and accounts
    let env = &bank.env;
    let (team, user) = (&bank.admin, &bank.alice);
    let bridge = circle_bridge(env, team, &minter, &transmitter);
    let usd = env.register_stellar_asset_contract_v2(team.clone()).address();
    StellarAssetClient::new(env, &usd).mint(user, &(10_000 * UNIT));
    TokenClient::new(env, &usd).approve(user, &bridge, &(10_000 * UNIT), &1000);
    let decimals = vec![env, usd.to_val(), 7u32.into(), 6u32.into()];
    call(env, &bridge, "set_token_decimal_config", decimals).unwrap();
    let limit = vec![env, usd.to_val(), (5_000 * UNIT).into_val(env)];
    call(env, &bridge, "set_max_burn_amount_per_message", limit).unwrap();
    let burn = |amount: i128| {
        let nobody = BytesN::from_array(env, &[0; 32]);
        let recipient = BytesN::from_array(env, &[1; 32]);
        let args: SorobanVec<Val> =
            (user, amount, 0u32, recipient, &usd, nobody, 0i128, 2000u32).into_val(env);
        call(env, &bridge, "deposit_for_burn", args).map(|_| ())
    };
    assert_eq!(burn(100 * UNIT), Ok(()), "the bridge works as deployed");

    // Circle's upgrade function takes the hash and the operator.
    let code = Bytes::from_slice(env, &minter);
    let mut config = bank.cliquet.fleet(&bank.tag).config;
    config.protected = vec![env, Symbol::new(env, "handle_recv_finalized_message")];
    let tag = bank.cliquet.open(team, &String::from_str(env, "bridge"), &code, &config);
    let more = vec![env, team.to_val()];
    bank.cliquet.adopt(&tag, &bridge, team, &symbol_short!("upgrade"), &more);
    assert_eq!(read_code(env, &bridge), minter);
    assert_eq!(burn(100 * UNIT), Ok(()), "nothing changed for users");

    let doors = doors_of(&bank.env, &[("deposit_for_burn", 1), ("deposit_for_burn_with_hook", 1)]);
    let cap = Rule::Cap(1_000 * UNIT);
    bank.cliquet.emergency(&tag, &bank.guardian, &code, &doors, &cap, &Some(bridge.clone()));
    assert_eq!(burn(600 * UNIT), Ok(()));
    assert_eq!(burn(600 * UNIT), Err(Refusal::Contract(ERR_CAP_REACHED)));
    assert_eq!(burn(400 * UNIT), Ok(()));
    assert_eq!(burn(1), Err(Refusal::Contract(ERR_CAP_REACHED)));
    // 100 before adopting, 100 after, then 1 000 under the cap: really burned.
    assert_eq!(TokenClient::new(env, &usd).balance(user), 8_800 * UNIT);
}
