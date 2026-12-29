use soroban_sdk::{contractevent, BytesN, String};

use crate::{Config, Guard};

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
