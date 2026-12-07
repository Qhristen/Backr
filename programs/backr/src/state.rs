use anchor_lang::prelude::*;

use crate::matching::TICKS;

pub const PARAMS_LEN: usize = 16;
pub const MAX_AGENT_NAME: usize = 32;
pub const MAX_AGENT_DESCRIPTION: usize = 200;

pub mod market_status {
    pub const OPEN: u8 = 0;
    pub const CLOSED: u8 = 1;
    pub const RESULT_PROPOSED: u8 = 2;
    pub const FINALIZED: u8 = 3;
    pub const VOIDED: u8 = 4;
}

pub mod round_status {
    pub const CLEARED: u8 = 1;
    pub const VOIDED: u8 = 2;
}

/// Reasons attached to voided rounds / early closes / voided markets (informational).
pub mod reason {
    pub const NONE: u8 = 0;
    pub const DEADLINE: u8 = 5;
    pub const UNVERIFIABLE: u8 = 7;
    pub const NO_RESULT: u8 = 8;
    pub const OTHER: u8 = 255;
}

/// Singleton config PDA: ["config"].
#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    pub keeper: Pubkey,
    pub usdc_mint: Pubkey,
    /// token account receiving redemption fees
    pub treasury: Pubkey,
    pub fee_bps: u16,
    pub round_duration_secs: u32,
    pub dispute_window_secs: u32,
    pub max_qty_per_order: u64,
    /// orders per wallet per round = nonces 0..max
    pub max_orders_per_wallet_per_round: u8,
    /// USDC base units the keeper seeds into each new vault to absorb rounding dust
    pub dust_buffer: u64,
    pub bump: u8,
}

/// Market PDA: ["market", market_nonce (u64 LE), [template_id], params (16 bytes)].
#[account]
#[derive(InitSpace)]
pub struct Market {
    pub bump: u8,
    pub vault_bump: u8,
    pub market_nonce: u64,
    pub template_id: u8,
    /// template params, layout documented in packages/shared/src/templates.ts (encodeParams)
    pub params: [u8; PARAMS_LEN],
    pub status: u8,
    pub created_at: i64,
    pub close_ts: i64,
    pub current_round: u32,
    pub round_start_ts: i64,
    pub round_end_ts: i64,
    /// orders placed in the current round
    pub round_order_count: u32,
    /// last non-empty clearing price (YES tick), 0 = none
    pub last_price: u8,
    /// micro-shares bid per tick for the current round; index = tick - 1
    pub yes_demand: [u64; TICKS],
    pub no_demand: [u64; TICKS],
    pub vault: Pubkey,
    /// 0 = none, 1 = YES, 2 = NO
    pub outcome: u8,
    pub proposed_at: i64,
    pub evidence_hash: [u8; 32],
    /// outstanding (unmerged, unredeemed) shares
    pub total_yes: u64,
    pub total_no: u64,
    /// Σ cost basis over positions (for pro-rata void refunds)
    pub total_cost_basis: u64,
    pub matched_volume: u64,
    /// orders not yet claimed (void_market requires 0)
    pub open_orders: u32,
    pub void_pool: u64,
    pub void_basis: u64,
    pub close_reason: u8,
}

/// Round result PDA: ["round", market, round (u32 LE)].
#[account]
#[derive(InitSpace)]
pub struct RoundResult {
    pub market: Pubkey,
    pub round: u32,
    pub status: u8,
    pub reason: u8,
    pub price: u8,
    pub volume: u64,
    pub excess_side: u8,
    pub marginal_tick: u8,
    pub ratio_num: u64,
    pub ratio_den: u64,
    pub order_count: u32,
    pub cleared_at: i64,
    pub bump: u8,
}

/// Order PDA: ["order", market, round (u32 LE), user, [nonce]]. Closed on claim (rent → payer).
#[account]
#[derive(InitSpace)]
pub struct Order {
    pub market: Pubkey,
    pub user: Pubkey,
    /// who paid the rent (keeper for gasless orders); receives it back on claim
    pub payer: Pubkey,
    pub round: u32,
    pub nonce: u8,
    pub side: u8,
    pub limit_tick: u8,
    pub qty: u64,
    pub escrowed: u64,
    pub created_at: i64,
    pub bump: u8,
}

/// Position PDA: ["pos", market, owner].
#[account]
#[derive(InitSpace)]
pub struct Position {
    pub market: Pubkey,
    pub owner: Pubkey,
    pub yes_qty: u64,
    pub no_qty: u64,
    pub yes_cost: u64,
    pub no_cost: u64,
    pub bump: u8,
}

/// Agent label PDA: ["agent", wallet]. Its existence marks the wallet as an AI agent.
#[account]
#[derive(InitSpace)]
pub struct AgentProfile {
    pub wallet: Pubkey,
    #[max_len(MAX_AGENT_NAME)]
    pub name: String,
    #[max_len(MAX_AGENT_DESCRIPTION)]
    pub description: String,
    pub created_at: i64,
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug)]
pub struct ConfigArgs {
    pub keeper: Pubkey,
    pub fee_bps: u16,
    pub round_duration_secs: u32,
    pub dispute_window_secs: u32,
    pub max_qty_per_order: u64,
    pub max_orders_per_wallet_per_round: u8,
    pub dust_buffer: u64,
}

#[event]
pub struct MarketCreated {
    pub market: Pubkey,
    pub market_nonce: u64,
    pub template_id: u8,
    pub close_ts: i64,
}

#[event]
pub struct OrderPlaced {
    pub market: Pubkey,
    pub user: Pubkey,
    pub round: u32,
    pub side: u8,
    pub limit_tick: u8,
    pub qty: u64,
}

#[event]
pub struct RoundSettled {
    pub market: Pubkey,
    pub round: u32,
    pub status: u8,
    pub reason: u8,
    pub price: u8,
    pub volume: u64,
}

#[event]
pub struct MarketStatusChanged {
    pub market: Pubkey,
    pub status: u8,
    pub outcome: u8,
    pub reason: u8,
}
