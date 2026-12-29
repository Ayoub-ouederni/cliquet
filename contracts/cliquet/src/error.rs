use cliquet_patch::PatchError;
use soroban_sdk::contracterror;

#[contracterror]
#[derive(Copy, Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Error {
    // Opening a fleet
    UnknownFleet = 1,
    FleetExists = 2,
    /// Fleet names are 1 to 32 characters among `a-z`, `0-9` and `-`.
    BadName = 3,
    /// There must be 1 to 8 distinct guardians.
    BadGuardians = 4,
    /// There must be 1 to 16 distinct signers, and a threshold they can reach.
    BadSigners = 5,
    /// The delay is longer than 30 days.
    BadDelay = 6,
    /// At least one function must stay out of reach of the guardians.
    NothingProtected = 7,
    /// A protected function does not exist in the code. Probably a typo.
    ProtectedNotFound = 8,

    // Emergencies
    NotGuardian = 20,
    /// The code supplied is not the code the fleet runs.
    WrongCode = 21,
    /// The function is out of reach of the guardians.
    ProtectedFunction = 22,
    /// The fleet already has the maximum number of guards.
    TooManyGuards = 23,
    /// The contract given does not run the fleet's code.
    NotInFleet = 24,

    // Adopting a live contract
    /// The contract runs other code than the fleet did when it opened.
    DifferentCode = 30,

    // Building the patch
    MalformedCode = 40,
    /// A patch covers 1 to 8 doors.
    BadDoorCount = 41,
    DuplicateDoor = 42,
    UnknownFunction = 43,
    UnsupportedSignature = 44,
    /// The function has no argument at that position, or not two different ones.
    NoSuchArgument = 45,
    /// The cap is negative or 2^55 or more.
    BadCap = 46,
    /// The contract never uses storage, so a cap has nowhere to count.
    NoStorage = 47,
    /// The period is zero, or longer than 366 days of seconds.
    BadPeriod = 48,
    /// The contract never reads that clock. Another one may do, seconds or ledgers.
    NoClock = 49,
    /// The contract never compares two values, so a guard cannot either.
    NoComparison = 50,
    /// The contract never reads a list of structures, so a guard cannot either.
    NoLists = 51,
    /// The contract knows no field of that name.
    UnknownField = 52,

    // Governance
    NotSigner = 60,
    UnknownProposal = 61,
    AlreadyApproved = 62,
    NotEnoughApprovals = 63,
    /// The delay is not over.
    TooEarly = 64,
    /// Approved more than 14 days ago and never executed.
    Expired = 65,
    /// The fleet's code changed after the proposal was made.
    CodeChangedSince = 66,
    UnknownGuard = 67,
    /// A signer cannot stop the vote that removes them.
    CannotBlockOwnRemoval = 68,
}

impl From<PatchError> for Error {
    fn from(e: PatchError) -> Self {
        match e {
            PatchError::Malformed => Error::MalformedCode,
            PatchError::DoorCount => Error::BadDoorCount,
            PatchError::DuplicateDoor => Error::DuplicateDoor,
            PatchError::UnknownFunction => Error::UnknownFunction,
            PatchError::UnsupportedSignature => Error::UnsupportedSignature,
            PatchError::NoSuchArgument => Error::NoSuchArgument,
            PatchError::BadCap => Error::BadCap,
            PatchError::BadCounter => Error::TooManyGuards,
            PatchError::NoStorage => Error::NoStorage,
            PatchError::BadPeriod => Error::BadPeriod,
            PatchError::NoClock => Error::NoClock,
            PatchError::NoComparison => Error::NoComparison,
            PatchError::NoLists => Error::NoLists,
            PatchError::UnknownField => Error::UnknownField,
        }
    }
}
