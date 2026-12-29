use soroban_sdk::{contracttype, Address, BytesN, Symbol, Vec};

/// Who can do what in a fleet.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Config {
    /// Each guardian can patch alone. A guardian can only make the fleet
    /// refuse more, so the key can be given to a bot.
    pub guardians: Vec<Address>,
    /// Signers decide together on everything that loosens or changes the code.
    pub signers: Vec<Address>,
    /// How many signers it takes.
    pub threshold: u32,
    /// Seconds between the last approval a proposal needs and its execution.
    pub delay: u64,
    /// Functions no guardian can touch. List the whole way out for users:
    /// `withdraw`, but also `repay` if withdrawing requires it.
    pub protected: Vec<Symbol>,
    /// How many ledgers to keep the fleet's entries and code alive for.
    pub keep_alive: u32,
}

/// An exported function of the fleet's code.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Door {
    pub function: Symbol,
    /// Position, from 0, of the argument the rule looks at: the amount for a
    /// cap, the list for `Without`. `Close` does not look at any.
    pub arg: u32,
}

/// The closed list of things a guardian can do.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Rule {
    /// Refuse every call.
    Close,
    /// On each contract of the fleet, let through this much in total, counted
    /// together over all the doors of the patch.
    Cap(i128),
    /// The same cap, but the count goes down with time, by the whole cap over
    /// each period. At most one cap goes through at once, and at most two over
    /// any stretch of one period.
    CapPer(i128, Period),
    /// Refuse when the argument equals the one at this position.
    Distinct(u32),
    /// Refuse a list if any of its items has this number in this field.
    Without(Symbol, u32),
}

/// A length of time, on a clock the fleet's code already reads.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Period {
    Seconds(u32),
    Ledgers(u32),
}

/// A patch in force.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Guard {
    pub number: u32,
    pub guardian: Address,
    pub doors: Vec<Door>,
    pub rule: Rule,
    /// Code of the fleet before and after this patch.
    pub before: BytesN<32>,
    pub after: BytesN<32>,
    pub installed_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Fleet {
    pub config: Config,
    pub guards: Vec<Guard>,
    /// Number of the next guard. Never reused, so that every cap starts from a
    /// fresh counter.
    pub next_guard: u32,
    pub next_proposal: u32,
}

/// What only the signers can do, together and after the delay.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Action {
    /// Remove the guard with this number, and every guard added after it.
    Lift(u32),
    /// Move the fleet to other code, such as a real fix. Drops every guard.
    Replace(BytesN<32>),
    /// Change guardians, signers, delay or protected functions.
    Configure(Config),
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Proposal {
    pub action: Action,
    /// The fleet's code when this was proposed.
    pub code: BytesN<32>,
    pub approvals: Vec<Address>,
    /// When it can be executed. Unknown until enough signers approve.
    pub ready_at: Option<u64>,
}
