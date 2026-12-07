use anchor_lang::prelude::*;

#[error_code]
pub enum BackrError {
    #[msg("Market is not open for trading")]
    MarketNotOpen,
    #[msg("The current round has ended")]
    RoundEnded,
    #[msg("The current round has not ended yet")]
    RoundNotEnded,
    #[msg("Order round does not match the market's current round")]
    StaleRound,
    #[msg("Price tick must be between 1 and 99")]
    InvalidTick,
    #[msg("Side must be 1 (YES) or 2 (NO)")]
    InvalidSide,
    #[msg("Quantity is zero or above the per-order maximum")]
    QtyTooLarge,
    #[msg("Too many orders from this wallet in this round")]
    WalletCapExceeded,
    #[msg("Order already claimed")]
    AlreadyClaimed,
    #[msg("Round has not been cleared")]
    RoundNotCleared,
    #[msg("Only the keeper may do this")]
    NotKeeper,
    #[msg("Only the admin may do this")]
    NotAdmin,
    #[msg("Dispute window is still active")]
    DisputeWindowActive,
    #[msg("Dispute window is over")]
    DisputeWindowOver,
    #[msg("Market is not finalized")]
    NotFinalized,
    #[msg("Outcome must be 1 (YES) or 2 (NO)")]
    InvalidOutcome,
    #[msg("Position is not on the winning side")]
    WrongOutcomeSide,
    #[msg("Market must be closed")]
    MarketNotClosed,
    #[msg("Market is not voided")]
    NotVoided,
    #[msg("All orders must be claimed first")]
    UnclaimedOrders,
    #[msg("Market close time must be in the future")]
    CloseInPast,
    #[msg("Invalid config value")]
    InvalidConfig,
    #[msg("Agent name too long")]
    NameTooLong,
    #[msg("Agent description too long")]
    DescriptionTooLong,
    #[msg("Arithmetic overflow")]
    MathOverflow,
}
