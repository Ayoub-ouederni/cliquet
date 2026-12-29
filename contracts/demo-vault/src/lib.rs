//! A small lending vault for the Cliquet demo.
//!
//! **Do not use this contract: it has a hole, left open on purpose.** See
//! [`Vault::lend`]. It knows nothing about Cliquet, and has no pause.

#![no_std]

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, token::TokenClient, Address, BytesN,
    ContractExecutable, Env,
};

#[contracterror]
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum Error {
    BadAmount = 1,
    NotEnoughDeposit = 2,
    NotEnoughLiquidity = 3,
    /// A debt must stay covered twice by the borrower's deposit.
    DepositBacksDebt = 4,
    MoreThanOwed = 5,
}

#[contracttype]
enum Key {
    Admin,
    Token,
    Deposit(Address),
    Debt(Address),
    /// When a debt began, in seconds.
    Since(Address),
}

#[contract]
pub struct Vault;

#[contractimpl]
impl Vault {
    pub fn __constructor(env: Env, admin: Address, token: Address) {
        env.storage().instance().set(&Key::Admin, &admin);
        env.storage().instance().set(&Key::Token, &token);
    }

    pub fn deposit(env: Env, from: Address, amount: i128) -> Result<i128, Error> {
        from.require_auth();
        positive(amount)?;
        Self::token(&env).transfer(&from, env.current_contract_address(), &amount);
        Ok(Self::add(&env, &Key::Deposit(from), amount))
    }

    pub fn withdraw(env: Env, to: Address, amount: i128) -> Result<i128, Error> {
        to.require_auth();
        positive(amount)?;
        let left = Self::deposit_of(env.clone(), to.clone()) - amount;
        if left < 0 {
            return Err(Error::NotEnoughDeposit);
        }
        if left < 2 * Self::debt_of(env.clone(), to.clone()) {
            return Err(Error::DepositBacksDebt);
        }
        Self::pay(&env, &to, amount)?;
        Ok(Self::add(&env, &Key::Deposit(to), -amount))
    }

    /// Borrows to the borrower's own account.
    pub fn borrow(env: Env, borrower: Address, amount: i128) -> Result<i128, Error> {
        borrower.require_auth();
        Self::lend(&env, &borrower, &borrower, amount)
    }

    /// Borrows and sends the money to someone else: a second door to the same
    /// room as `borrow`.
    pub fn borrow_to(
        env: Env,
        borrower: Address,
        to: Address,
        amount: i128,
    ) -> Result<i128, Error> {
        borrower.require_auth();
        Self::lend(&env, &borrower, &to, amount)
    }

    pub fn repay(env: Env, from: Address, amount: i128) -> Result<i128, Error> {
        from.require_auth();
        positive(amount)?;
        if amount > Self::debt_of(env.clone(), from.clone()) {
            return Err(Error::MoreThanOwed);
        }
        Self::token(&env).transfer(&from, env.current_contract_address(), &amount);
        let left = Self::add(&env, &Key::Debt(from.clone()), -amount);
        if left == 0 {
            env.storage().persistent().remove(&Key::Since(from));
        }
        Ok(left)
    }

    pub fn deposit_of(env: Env, who: Address) -> i128 {
        env.storage().persistent().get(&Key::Deposit(who)).unwrap_or(0)
    }

    pub fn debt_of(env: Env, who: Address) -> i128 {
        env.storage().persistent().get(&Key::Debt(who)).unwrap_or(0)
    }

    /// When the debt began, or 0 if there is none.
    pub fn debt_since(env: Env, who: Address) -> u64 {
        env.storage().persistent().get(&Key::Since(who)).unwrap_or(0)
    }

    /// The usual upgrade function: one key, no delay.
    pub fn upgrade(env: Env, new_wasm_hash: BytesN<32>) {
        let admin: Address = env.storage().instance().get(&Key::Admin).unwrap();
        admin.require_auth();
        env.deployer().update_current_contract(ContractExecutable::Wasm(new_wasm_hash));
    }
}

impl Vault {
    /// THE HOLE. This should check that the borrower's deposit covers twice
    /// the debt, as `withdraw` does. Without the `fixed` feature it only checks
    /// that the vault has the money, so anyone can empty it with no deposit at
    /// all.
    fn lend(env: &Env, borrower: &Address, to: &Address, amount: i128) -> Result<i128, Error> {
        positive(amount)?;
        #[cfg(feature = "fixed")]
        {
            let deposit = Self::deposit_of(env.clone(), borrower.clone());
            let debt = Self::debt_of(env.clone(), borrower.clone());
            if amount > deposit / 2 - debt {
                return Err(Error::DepositBacksDebt);
            }
        }
        Self::pay(env, to, amount)?;
        let owed = Self::add(env, &Key::Debt(borrower.clone()), amount);
        if owed == amount {
            let now = env.ledger().timestamp();
            env.storage().persistent().set(&Key::Since(borrower.clone()), &now);
        }
        Ok(owed)
    }

    fn pay(env: &Env, to: &Address, amount: i128) -> Result<(), Error> {
        let (token, vault) = (Self::token(env), env.current_contract_address());
        if token.balance(&vault) < amount {
            return Err(Error::NotEnoughLiquidity);
        }
        token.transfer(&vault, to, &amount);
        Ok(())
    }

    fn token(env: &Env) -> TokenClient<'_> {
        TokenClient::new(env, &env.storage().instance().get(&Key::Token).unwrap())
    }

    fn add(env: &Env, key: &Key, amount: i128) -> i128 {
        let total = env.storage().persistent().get(key).unwrap_or(0) + amount;
        env.storage().persistent().set(key, &total);
        total
    }
}

fn positive(amount: i128) -> Result<(), Error> {
    if amount > 0 {
        Ok(())
    } else {
        Err(Error::BadAmount)
    }
}
