use soroban_sdk::{contractevent, Address, BytesN, String};

use crate::{Action, Config, Guard, Proposal};

#[contractevent]
pub struct Opened {
    #[topic]
    pub tag: String,
    pub code: BytesN<32>,
    pub config: Config,
}

/// Everything needed to rebuild the patched code from the previous one and
/// check that nothing else was added.
#[contractevent]
pub struct Patched {
    #[topic]
    pub tag: String,
    pub guard: Guard,
}

#[contractevent]
pub struct Adopted {
    #[topic]
    pub tag: String,
    pub member: Address,
}

#[contractevent]
pub struct Proposed {
    #[topic]
    pub tag: String,
    pub id: u32,
    pub proposal: Proposal,
}

#[contractevent]
pub struct Approved {
    #[topic]
    pub tag: String,
    pub id: u32,
    pub signer: Address,
    pub ready_at: Option<u64>,
}

#[contractevent]
pub struct Executed {
    #[topic]
    pub tag: String,
    pub id: u32,
    pub action: Action,
}

#[contractevent]
pub struct Cancelled {
    #[topic]
    pub tag: String,
    pub id: u32,
    pub signer: Address,
}
