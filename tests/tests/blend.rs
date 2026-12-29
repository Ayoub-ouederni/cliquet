//! Blend's `submit` takes a list of requests: deposits, withdrawals, loans and
//! repayments go through the same door. A guard can refuse one kind.
//!
//! The code of the pool is Blend's own. Its price feed and its reserve fund are
//! stand-ins, below.

use cliquet::Rule;
use cliquet_tests::*;
use soroban_sdk::{
    contract, contractimpl, contracttype,
    testutils::{Address as _, Ledger as _},
    token::{StellarAssetClient, TokenClient},
    vec, Address, Env, IntoVal, String, Symbol, Val, Vec,
};

const SUPPLY: u32 = 0;
const WITHDRAW: u32 = 1;
const SUPPLY_COLLATERAL: u32 = 2;
const BORROW: u32 = 4;
const REPAY: u32 = 5;
const DOORS: [(&str, u32); 3] = [("submit", 3), ("submit_with_allowance", 3), ("flash_loan", 2)];

#[contracttype]
pub struct PoolBackstopData {
    blnd: i128,
    q4w_pct: i128,
    shares: i128,
    token_spot_price: i128,
    tokens: i128,
    usdc: i128,
}

#[contract]
pub struct ReserveFund;

#[contractimpl]
impl ReserveFund {
    pub fn pool_data(_env: Env, _pool: Address) -> PoolBackstopData {
        let one = UNIT;
        PoolBackstopData {
            blnd: 1_000_000 * one,
            q4w_pct: 0,
            shares: one,
            token_spot_price: one,
            tokens: one,
            usdc: 100_000 * one,
        }
    }
}

#[contracttype]
pub enum Asset {
    Stellar(Address),
    Other(Symbol),
}

#[contracttype]
pub struct PriceData {
    price: i128,
    timestamp: u64,
}

#[contract]
pub struct Prices;

#[contractimpl]
impl Prices {
    pub fn decimals(_env: Env) -> u32 {
        7
    }

    pub fn set(env: Env, asset: Address, price: i128) {
        env.storage().instance().set(&asset, &price);
    }

    pub fn lastprice(env: Env, asset: Asset) -> Option<PriceData> {
        let Asset::Stellar(asset) = asset else { return None };
        let price = env.storage().instance().get(&asset)?;
        Some(PriceData { price, timestamp: env.ledger().timestamp() })
    }
}

#[contracttype]
pub struct ReserveConfig {
    index: u32,
    decimals: u32,
    c_factor: u32,
    l_factor: u32,
    util: u32,
    max_util: u32,
    r_base: u32,
    r_one: u32,
    r_two: u32,
    r_three: u32,
    reactivity: u32,
    supply_cap: i128,
    enabled: bool,
}

#[contracttype]
#[derive(Clone)]
pub struct Request {
    request_type: u32,
    address: Address,
    amount: i128,
}

struct Pool {
    env: Env,
    fleet: Fleet,
    id: Address,
    prices: PricesClient<'static>,
    usdc: Address,
    junk: Address,
    saver: Address,
    thief: Address,
}

impl Pool {
    /// A saver has put in 10,000 dollars, and a thief 1,000 junk tokens.
    fn new() -> Pool {
        let env = bench_env();
        env.mock_all_auths_allowing_non_root_auth();
        env.cost_estimate().disable_resource_limits();
        env.ledger().set_timestamp(1_770_000_000);
        let token = || env.register_stellar_asset_contract_v2(Address::generate(&env)).address();
        let (usdc, junk, blnd) = (token(), token(), token());
        let prices = PricesClient::new(&env, &env.register(Prices, ()));
        prices.set(&usdc, &UNIT);
        prices.set(&junk, &UNIT);
        let fund = env.register(ReserveFund, ());
        // Blend has no separate way out. The guard does not need one.
        let fleet = Fleet::open(&env, &real("blend_pool"), "claim");
        let id = fleet.deploy(vec![
            &env,
            Address::generate(&env).to_val(),
            String::from_str(&env, "lab").to_val(),
            prices.address.to_val(),
            1_000_000u32.into_val(&env),
            4u32.into_val(&env),
            0i128.into_val(&env),
            fund.to_val(),
            blnd.to_val(),
        ]);
        for (index, asset) in [&usdc, &junk].into_iter().enumerate() {
            let config = ReserveConfig {
                index: index as u32,
                decimals: 7,
                c_factor: 9_000_000,
                l_factor: 9_000_000,
                util: 8_000_000,
                max_util: 9_500_000,
                r_base: 100_000,
                r_one: 500_000,
                r_two: 5_000_000,
                r_three: 15_000_000,
                reactivity: 20,
                supply_cap: i64::MAX as i128,
                enabled: true,
            };
            let queued = vec![&env, asset.to_val(), config.into_val(&env)];
            call(&env, &id, "queue_set_reserve", queued).unwrap();
            call(&env, &id, "set_reserve", vec![&env, asset.to_val()]).unwrap();
        }
        call(&env, &id, "set_status", vec![&env, 0u32.into_val(&env)]).unwrap();
        let (saver, thief) = (Address::generate(&env), Address::generate(&env));
        StellarAssetClient::new(&env, &usdc).mint(&saver, &(10_000 * UNIT));
        StellarAssetClient::new(&env, &junk).mint(&thief, &(1_000 * UNIT));
        let pool = Pool { env, fleet, id, prices, usdc, junk, saver, thief };
        pool.submit(&pool.saver, &[(SUPPLY, &pool.usdc, 10_000)]).unwrap();
        pool.submit(&pool.thief, &[(SUPPLY_COLLATERAL, &pool.junk, 1_000)]).unwrap();
        pool
    }

    fn list(&self, requests: &[(u32, &Address, i128)]) -> Vec<Request> {
        requests.iter().fold(vec![&self.env], |mut list, (request_type, address, amount)| {
            list.push_back(Request {
                request_type: *request_type,
                address: (*address).clone(),
                amount: amount * UNIT,
            });
            list
        })
    }

    fn submit(&self, who: &Address, requests: &[(u32, &Address, i128)]) -> Result<Val, Refusal> {
        self.env.cost_estimate().budget().reset_unlimited();
        let (who, list) = (who.to_val(), self.list(requests).to_val());
        call(&self.env, &self.id, "submit", vec![&self.env, who, who, who, list])
    }

    fn dollars(&self, who: &Address) -> i128 {
        TokenClient::new(&self.env, &self.usdc).balance(who) / UNIT
    }

    /// In February 2026, someone raised the price a pool saw, then borrowed.
    fn pump(&self) {
        self.prices.set(&self.junk, &(100 * UNIT));
    }

    fn refuse_loans(&self) {
        let field = Symbol::new(&self.env, "request_type");
        self.fleet.emergency(&self.id, &DOORS, Rule::Without(field, BORROW)).unwrap();
    }
}

const REFUSED: Refusal = Refusal::Contract(ERR_ITEM);

#[test]
#[ignore = "run `npm run fetch-real` first"]
fn without_a_guard_the_pool_is_emptied() {
    let pool = Pool::new();
    pool.pump();
    pool.submit(&pool.thief, &[(BORROW, &pool.usdc, 9_000)]).unwrap();
    assert_eq!(pool.dollars(&pool.thief), 9_000, "on collateral worth 1,000");
}

#[test]
#[ignore = "run `npm run fetch-real` first"]
fn a_guard_refuses_loans_and_lets_customers_out() {
    let pool = Pool::new();
    let (usdc, junk, thief, saver) = (&pool.usdc, &pool.junk, &pool.thief, &pool.saver);
    pool.pump();
    pool.submit(thief, &[(BORROW, usdc, 1_000)]).unwrap();
    pool.refuse_loans();
    assert_only_guards_added(
        &real("blend_pool"),
        &read_code(&pool.env, &pool.id),
        &DOORS.map(|(name, _)| name),
    );

    let loan = (BORROW, usdc, 1);
    let other = (SUPPLY_COLLATERAL, junk, 0);
    // Alone, or hidden behind other requests, in any place.
    let hidden: [&[(u32, &Address, i128)]; 5] = [
        &[loan],
        &[other, loan],
        &[loan, other],
        &[other, loan, other],
        &[other, other, other, other, loan, other, other],
    ];
    for requests in hidden {
        assert_eq!(pool.submit(thief, requests).unwrap_err(), REFUSED);
    }
    // Through the other doors.
    let env = &pool.env;
    let (who, list) = (thief.to_val(), pool.list(&[loan]).to_val());
    let allowance = call(env, &pool.id, "submit_with_allowance", vec![env, who, who, who, list]);
    assert_eq!(allowance.unwrap_err(), REFUSED);

    // Customers pay back, leave, and an empty list is still an empty list.
    pool.submit(thief, &[(REPAY, usdc, 500)]).unwrap();
    pool.submit(saver, &[(WITHDRAW, usdc, 9_000)]).unwrap();
    pool.submit(saver, &[(SUPPLY, usdc, 1)]).unwrap();
    pool.submit(saver, &[]).unwrap();
    assert_eq!((pool.dollars(saver), pool.dollars(thief)), (8_999, 500));
}

/// The ordinary requests, more often than the bids on auctions.
const KINDS: [u32; 10] = [SUPPLY, SUPPLY, WITHDRAW, SUPPLY_COLLATERAL, 3, 3, BORROW, REPAY, 6, 9];

/// The same requests on a guarded pool and on its twin.
#[test]
#[ignore = "run `npm run fetch-real` first"]
fn guarded_and_original_pools_agree() {
    let (mut same, mut refused, mut both_refused) = (0, 0, 0);
    for seed in 1..=10 {
        let mut dice = Dice(0x9E37_79B9_7F4A_7C15u64.wrapping_mul(seed));
        let pools = [Pool::new(), Pool::new()];
        pools[1].refuse_loans();
        for pool in &pools {
            StellarAssetClient::new(&pool.env, &pool.junk).mint(&pool.thief, &(50_000 * UNIT));
        }
        for _ in 0..60 {
            let requests: std::vec::Vec<_> = (0..dice.roll(4))
                .map(|_| (KINDS[dice.roll(10) as usize], dice.roll(2), 1 + dice.roll(300) as i128))
                .collect();
            let who = dice.roll(2);
            let play = |pool: &Pool| {
                let list: std::vec::Vec<_> = requests
                    .iter()
                    .map(|(kind, token, n)| {
                        (*kind, if *token == 0 { &pool.usdc } else { &pool.junk }, *n)
                    })
                    .collect();
                let result = pool.submit(if who == 0 { &pool.saver } else { &pool.thief }, &list);
                let money = [&pool.saver, &pool.thief, &pool.id].map(|who| pool.dollars(who));
                result.map(|_| money)
            };
            let guarded = play(&pools[1]);
            if requests.iter().any(|(kind, ..)| *kind == BORROW) {
                assert_eq!(guarded, Err(REFUSED));
                refused += 1;
                continue;
            }
            match (guarded, play(&pools[0])) {
                (Err(Refusal::Host(_)), Err(Refusal::Host(_))) => both_refused += 1,
                (a, b) => {
                    assert_eq!(a, b);
                    same += a.is_ok() as u32;
                    both_refused += a.is_err() as u32;
                }
            }
        }
    }
    println!("{same} same result, {refused} refused by the guard, {both_refused} refused by both");
    assert!(same > 100 && refused > 50);
}
