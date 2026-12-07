//! Backr commitment markets settled through batch auctions.
//!
//! See BACKR_PLAN.md §6 for the specification. Units: collateral = 6-decimal test USDC,
//! quantities = micro-shares (1_000_000 = 1 share paying 1 USDC), prices = integer cent ticks 1..=99.
//!
//! The keeper (backend) co-signs market creation (lazy: bundled with the first order), cranks rounds,
//! closes markets at their deadlines and proposes reviewed results with an evidence hash.
//!
//! NOTE: this program is built/tested/deployed outside the main dev machine (docs/SOLANA_HANDOFF.md).

use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, Token, TokenAccount, Transfer};

pub mod errors;
pub mod matching;
pub mod state;

use errors::BackrError;
use matching::{cost_of, order_fill, ClearResult, SIDE_NO, SIDE_YES, TICKS};
use state::*;

declare_id!("BWT8TLwKVLatJyP4yRWUMXCG9URby5twp5EN36tVhYGW");

#[program]
pub mod backr {
    use super::*;

    // ------------------------------------------------------------------ config

    pub fn init_config(ctx: Context<InitConfig>, args: ConfigArgs) -> Result<()> {
        validate_config(&args)?;
        let c = &mut ctx.accounts.config;
        c.admin = ctx.accounts.admin.key();
        c.usdc_mint = ctx.accounts.usdc_mint.key();
        c.treasury = ctx.accounts.treasury.key();
        c.bump = ctx.bumps.config;
        apply_config(c, &args);
        Ok(())
    }

    pub fn update_config(ctx: Context<UpdateConfig>, args: ConfigArgs) -> Result<()> {
        validate_config(&args)?;
        apply_config(&mut ctx.accounts.config, &args);
        Ok(())
    }

    // ------------------------------------------------------------------ markets

    /// Keeper-only. Normally bundled in the same transaction as the first `place_order`.
    pub fn create_market(
        ctx: Context<CreateMarket>,
        market_nonce: u64,
        template_id: u8,
        params: [u8; 16],
        close_ts: i64,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        require!(close_ts > now, BackrError::CloseInPast);
        let dust = ctx.accounts.config.dust_buffer;
        if dust > 0 {
            token::transfer(
                CpiContext::new(
                    ctx.accounts.token_program.key(),
                    Transfer {
                        from: ctx.accounts.keeper_usdc.to_account_info(),
                        to: ctx.accounts.vault.to_account_info(),
                        authority: ctx.accounts.keeper.to_account_info(),
                    },
                ),
                dust,
            )?;
        }
        let dur = ctx.accounts.config.round_duration_secs as i64;
        let vault_key = ctx.accounts.vault.key();
        let market_key = ctx.accounts.market.key();
        let m = &mut ctx.accounts.market;
        m.bump = ctx.bumps.market;
        m.vault_bump = ctx.bumps.vault;
        m.market_nonce = market_nonce;
        m.template_id = template_id;
        m.params = params;
        m.status = market_status::OPEN;
        m.created_at = now;
        m.close_ts = close_ts;
        m.current_round = 0;
        m.round_start_ts = now;
        m.round_end_ts = (now + dur).min(close_ts);
        m.round_order_count = 0;
        m.last_price = 0;
        m.yes_demand = [0; TICKS];
        m.no_demand = [0; TICKS];
        m.vault = vault_key;
        m.outcome = 0;
        m.proposed_at = 0;
        m.evidence_hash = [0; 32];
        m.total_yes = 0;
        m.total_no = 0;
        m.total_cost_basis = 0;
        m.matched_volume = 0;
        m.open_orders = 0;
        m.void_pool = 0;
        m.void_basis = 0;
        m.close_reason = reason::NONE;
        emit!(MarketCreated { market: market_key, market_nonce, template_id, close_ts });
        Ok(())
    }

    pub fn place_order(
        ctx: Context<PlaceOrder>,
        round: u32,
        nonce: u8,
        side: u8,
        limit_tick: u8,
        qty: u64,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let cfg = &ctx.accounts.config;
        require!(side == SIDE_YES || side == SIDE_NO, BackrError::InvalidSide);
        require!((1..=99).contains(&limit_tick), BackrError::InvalidTick);
        require!(qty > 0 && qty <= cfg.max_qty_per_order, BackrError::QtyTooLarge);
        require!(nonce < cfg.max_orders_per_wallet_per_round, BackrError::WalletCapExceeded);
        let dur = cfg.round_duration_secs as i64;

        {
            let m = &mut ctx.accounts.market;
            require!(m.status == market_status::OPEN && now < m.close_ts, BackrError::MarketNotOpen);
            // An idle round (no orders yet) restarts its clock with the first order, so the keeper
            // never has to crank empty rounds.
            if now >= m.round_end_ts && m.round_order_count == 0 {
                m.round_start_ts = now;
                m.round_end_ts = (now + dur).min(m.close_ts);
            }
            require!(now < m.round_end_ts, BackrError::RoundEnded);
            require!(round == m.current_round, BackrError::StaleRound);
        }

        let escrow = cost_of(qty, limit_tick).ok_or(BackrError::MathOverflow)?;
        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                Transfer {
                    from: ctx.accounts.user_usdc.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.user.to_account_info(),
                },
            ),
            escrow,
        )?;

        let market_key = ctx.accounts.market.key();
        let m = &mut ctx.accounts.market;
        let idx = (limit_tick - 1) as usize;
        if side == SIDE_YES {
            m.yes_demand[idx] = m.yes_demand[idx].checked_add(qty).ok_or(BackrError::MathOverflow)?;
        } else {
            m.no_demand[idx] = m.no_demand[idx].checked_add(qty).ok_or(BackrError::MathOverflow)?;
        }
        m.round_order_count = m.round_order_count.checked_add(1).ok_or(BackrError::MathOverflow)?;
        m.open_orders = m.open_orders.checked_add(1).ok_or(BackrError::MathOverflow)?;

        let o = &mut ctx.accounts.order;
        o.market = market_key;
        o.user = ctx.accounts.user.key();
        o.payer = ctx.accounts.payer.key();
        o.round = round;
        o.nonce = nonce;
        o.side = side;
        o.limit_tick = limit_tick;
        o.qty = qty;
        o.escrowed = escrow;
        o.created_at = now;
        o.bump = ctx.bumps.order;
        emit!(OrderPlaced { market: market_key, user: o.user, round, side, limit_tick, qty });
        Ok(())
    }

    /// Anyone may crank once the round has ended.
    pub fn clear_round(ctx: Context<SettleRound>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let dur = ctx.accounts.config.round_duration_secs as i64;
        let market_key = ctx.accounts.market.key();
        let m = &mut ctx.accounts.market;
        require!(m.status == market_status::OPEN, BackrError::MarketNotOpen);
        require!(now >= m.round_end_ts, BackrError::RoundNotEnded);
        let r = matching::clear(&m.yes_demand, &m.no_demand, m.last_price).ok_or(BackrError::MathOverflow)?;
        if r.volume > 0 {
            m.last_price = r.price;
            m.matched_volume = m.matched_volume.checked_add(r.volume).ok_or(BackrError::MathOverflow)?;
        }
        write_result(&mut ctx.accounts.round_result, market_key, m, round_status::CLEARED, reason::NONE, &r, now, ctx.bumps.round_result);
        emit!(RoundSettled {
            market: market_key,
            round: m.current_round,
            status: round_status::CLEARED,
            reason: reason::NONE,
            price: r.price,
            volume: r.volume
        });
        advance_round(m, now, dur, reason::NONE);
        Ok(())
    }

    /// Keeper: cancel an unsettled round and refund every order in full.
    pub fn void_round(ctx: Context<KeeperSettleRound>, reason_code: u8) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let dur = ctx.accounts.config.round_duration_secs as i64;
        let market_key = ctx.accounts.market.key();
        let m = &mut ctx.accounts.market;
        require!(m.status == market_status::OPEN, BackrError::MarketNotOpen);
        write_result(&mut ctx.accounts.round_result, market_key, m, round_status::VOIDED, reason_code, &ClearResult::EMPTY, now, ctx.bumps.round_result);
        emit!(RoundSettled { market: market_key, round: m.current_round, status: round_status::VOIDED, reason: reason_code, price: 0, volume: 0 });
        advance_round(m, now, dur, reason_code);
        Ok(())
    }

    /// Keeper: stop trading before the deadline and refund the running round.
    pub fn close_market_early(ctx: Context<KeeperSettleRound>, reason_code: u8) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let market_key = ctx.accounts.market.key();
        let m = &mut ctx.accounts.market;
        require!(m.status == market_status::OPEN, BackrError::MarketNotOpen);
        write_result(&mut ctx.accounts.round_result, market_key, m, round_status::VOIDED, reason_code, &ClearResult::EMPTY, now, ctx.bumps.round_result);
        emit!(RoundSettled { market: market_key, round: m.current_round, status: round_status::VOIDED, reason: reason_code, price: 0, volume: 0 });
        m.close_ts = m.close_ts.min(now);
        advance_round(m, now, 0, reason_code);
        m.status = market_status::CLOSED;
        m.close_reason = reason_code;
        emit!(MarketStatusChanged { market: market_key, status: m.status, outcome: 0, reason: reason_code });
        Ok(())
    }

    /// Anyone (the keeper cranks it): settle one order from its round result, credit the position,
    /// refund unused escrow (incl. price improvement), auto-merge YES/NO pairs into USDC.
    pub fn claim_fill(ctx: Context<ClaimFill>) -> Result<()> {
        let rr = &ctx.accounts.round_result;
        let o = &ctx.accounts.order;
        let summary = ClearResult {
            price: rr.price,
            volume: rr.volume,
            excess_side: rr.excess_side,
            marginal_tick: rr.marginal_tick,
            ratio_num: rr.ratio_num,
            ratio_den: rr.ratio_den,
        };
        let (fill, price) = order_fill(&summary, rr.status == round_status::VOIDED, o.side, o.limit_tick, o.qty)
            .ok_or(BackrError::MathOverflow)?;
        let cost = if fill > 0 { cost_of(fill, price).ok_or(BackrError::MathOverflow)? } else { 0 };
        let refund = o.escrowed.checked_sub(cost).ok_or(BackrError::MathOverflow)?;
        let side = o.side;
        let user = o.user;
        let market_key = ctx.accounts.market.key();

        let pos = &mut ctx.accounts.position;
        if pos.owner == Pubkey::default() {
            pos.owner = user;
            pos.market = market_key;
            pos.bump = ctx.bumps.position;
        }
        let basis_before = pos.yes_cost.checked_add(pos.no_cost).ok_or(BackrError::MathOverflow)?;
        if side == SIDE_YES {
            pos.yes_qty = pos.yes_qty.checked_add(fill).ok_or(BackrError::MathOverflow)?;
            pos.yes_cost = pos.yes_cost.checked_add(cost).ok_or(BackrError::MathOverflow)?;
        } else {
            pos.no_qty = pos.no_qty.checked_add(fill).ok_or(BackrError::MathOverflow)?;
            pos.no_cost = pos.no_cost.checked_add(cost).ok_or(BackrError::MathOverflow)?;
        }
        // auto-merge pairs → 1 USDC each, cost basis reduced proportionally
        let pairs = pos.yes_qty.min(pos.no_qty);
        if pairs > 0 {
            let ycut = (pos.yes_cost as u128 * pairs as u128 / pos.yes_qty as u128) as u64;
            let ncut = (pos.no_cost as u128 * pairs as u128 / pos.no_qty as u128) as u64;
            pos.yes_cost -= ycut;
            pos.no_cost -= ncut;
            pos.yes_qty -= pairs;
            pos.no_qty -= pairs;
        }
        let basis_after = pos.yes_cost + pos.no_cost;

        let seeds = MarketSeeds::of(&ctx.accounts.market);
        let m = &mut ctx.accounts.market;
        if side == SIDE_YES {
            m.total_yes = m.total_yes.checked_add(fill).ok_or(BackrError::MathOverflow)?;
        } else {
            m.total_no = m.total_no.checked_add(fill).ok_or(BackrError::MathOverflow)?;
        }
        m.total_yes = m.total_yes.checked_sub(pairs).ok_or(BackrError::MathOverflow)?;
        m.total_no = m.total_no.checked_sub(pairs).ok_or(BackrError::MathOverflow)?;
        m.total_cost_basis = m
            .total_cost_basis
            .checked_sub(basis_before)
            .and_then(|v| v.checked_add(basis_after))
            .ok_or(BackrError::MathOverflow)?;
        m.open_orders = m.open_orders.checked_sub(1).ok_or(BackrError::MathOverflow)?;

        let payout = refund.checked_add(pairs).ok_or(BackrError::MathOverflow)?;
        if payout > 0 {
            pay_from_vault(
                &ctx.accounts.token_program,
                &ctx.accounts.vault,
                ctx.accounts.user_usdc.to_account_info(),
                ctx.accounts.market.to_account_info(),
                &seeds,
                payout,
            )?;
        }
        Ok(())
    }

    // ------------------------------------------------------------------ resolution

    pub fn propose_result(ctx: Context<KeeperMarket>, outcome: u8, evidence_hash: [u8; 32]) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let market_key = ctx.accounts.market.key();
        let m = &mut ctx.accounts.market;
        require!(m.status == market_status::CLOSED && now >= m.close_ts, BackrError::MarketNotClosed);
        require!(outcome == SIDE_YES || outcome == SIDE_NO, BackrError::InvalidOutcome);
        m.outcome = outcome;
        m.evidence_hash = evidence_hash;
        m.proposed_at = now;
        m.status = market_status::RESULT_PROPOSED;
        emit!(MarketStatusChanged { market: market_key, status: m.status, outcome, reason: reason::NONE });
        Ok(())
    }

    /// Admin correction during the dispute window.
    pub fn override_result(ctx: Context<AdminMarket>, outcome: u8, evidence_hash: [u8; 32]) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let window = ctx.accounts.config.dispute_window_secs as i64;
        let m = &mut ctx.accounts.market;
        require!(m.status == market_status::RESULT_PROPOSED, BackrError::MarketNotClosed);
        require!(now < m.proposed_at + window, BackrError::DisputeWindowOver);
        require!(outcome == SIDE_YES || outcome == SIDE_NO, BackrError::InvalidOutcome);
        m.outcome = outcome;
        m.evidence_hash = evidence_hash;
        Ok(())
    }

    pub fn finalize(ctx: Context<AnyoneMarket>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let window = ctx.accounts.config.dispute_window_secs as i64;
        let market_key = ctx.accounts.market.key();
        let m = &mut ctx.accounts.market;
        require!(m.status == market_status::RESULT_PROPOSED, BackrError::MarketNotClosed);
        require!(now >= m.proposed_at + window, BackrError::DisputeWindowActive);
        m.status = market_status::FINALIZED;
        emit!(MarketStatusChanged { market: market_key, status: m.status, outcome: m.outcome, reason: reason::NONE });
        Ok(())
    }

    /// Keeper or admin: proof cannot support a valid outcome. Requires the market closed and
    /// every order claimed; snapshots the vault so refunds are pro-rata and always solvent.
    pub fn void_market(ctx: Context<VoidMarket>, reason_code: u8) -> Result<()> {
        let vault_amount = ctx.accounts.vault.amount;
        let market_key = ctx.accounts.market.key();
        let m = &mut ctx.accounts.market;
        require!(
            m.status == market_status::CLOSED || m.status == market_status::RESULT_PROPOSED,
            BackrError::MarketNotClosed
        );
        require!(m.open_orders == 0, BackrError::UnclaimedOrders);
        m.status = market_status::VOIDED;
        m.outcome = 0;
        m.void_pool = vault_amount;
        m.void_basis = m.total_cost_basis;
        m.close_reason = reason_code;
        emit!(MarketStatusChanged { market: market_key, status: m.status, outcome: 0, reason: reason_code });
        Ok(())
    }

    /// Anyone: pay a finalized position's winning shares (minus fee) to its owner.
    pub fn redeem(ctx: Context<Redeem>) -> Result<()> {
        require!(ctx.accounts.market.status == market_status::FINALIZED, BackrError::NotFinalized);
        let fee_bps = ctx.accounts.config.fee_bps as u128;
        let outcome = ctx.accounts.market.outcome;
        let pos = &mut ctx.accounts.position;
        let gross = if outcome == SIDE_YES { pos.yes_qty } else { pos.no_qty };
        let fee = (gross as u128 * fee_bps / 10_000) as u64;
        let net = gross - fee;
        let basis = pos.yes_cost + pos.no_cost;
        pos.yes_qty = 0;
        pos.no_qty = 0;
        pos.yes_cost = 0;
        pos.no_cost = 0;

        let seeds = MarketSeeds::of(&ctx.accounts.market);
        let m = &mut ctx.accounts.market;
        if outcome == SIDE_YES {
            m.total_yes = m.total_yes.checked_sub(gross).ok_or(BackrError::MathOverflow)?;
        } else {
            m.total_no = m.total_no.checked_sub(gross).ok_or(BackrError::MathOverflow)?;
        }
        m.total_cost_basis = m.total_cost_basis.saturating_sub(basis);

        if net > 0 {
            pay_from_vault(&ctx.accounts.token_program, &ctx.accounts.vault, ctx.accounts.owner_usdc.to_account_info(), ctx.accounts.market.to_account_info(), &seeds, net)?;
        }
        if fee > 0 {
            pay_from_vault(&ctx.accounts.token_program, &ctx.accounts.vault, ctx.accounts.treasury.to_account_info(), ctx.accounts.market.to_account_info(), &seeds, fee)?;
        }
        Ok(())
    }

    /// Anyone: refund a position in a voided market (cost basis, pro-rata to the snapshotted pool).
    pub fn claim_void_refund(ctx: Context<ClaimVoidRefund>) -> Result<()> {
        require!(ctx.accounts.market.status == market_status::VOIDED, BackrError::NotVoided);
        let pool = ctx.accounts.market.void_pool as u128;
        let basis_total = ctx.accounts.market.void_basis as u128;
        let pos = &mut ctx.accounts.position;
        let basis = (pos.yes_cost + pos.no_cost) as u128;
        let amount = if basis_total == 0 || basis == 0 {
            0
        } else if pool >= basis_total {
            basis as u64
        } else {
            (basis * pool / basis_total) as u64
        };
        let (yq, nq) = (pos.yes_qty, pos.no_qty);
        pos.yes_qty = 0;
        pos.no_qty = 0;
        pos.yes_cost = 0;
        pos.no_cost = 0;

        let seeds = MarketSeeds::of(&ctx.accounts.market);
        let m = &mut ctx.accounts.market;
        m.total_yes = m.total_yes.saturating_sub(yq);
        m.total_no = m.total_no.saturating_sub(nq);
        if amount > 0 {
            pay_from_vault(&ctx.accounts.token_program, &ctx.accounts.vault, ctx.accounts.owner_usdc.to_account_info(), ctx.accounts.market.to_account_info(), &seeds, amount)?;
        }
        Ok(())
    }

    // ------------------------------------------------------------------ agents

    pub fn register_agent(ctx: Context<RegisterAgent>, name: String, description: String) -> Result<()> {
        require!(name.len() <= MAX_AGENT_NAME, BackrError::NameTooLong);
        require!(description.len() <= MAX_AGENT_DESCRIPTION, BackrError::DescriptionTooLong);
        let p = &mut ctx.accounts.profile;
        p.wallet = ctx.accounts.agent.key();
        p.name = name;
        p.description = description;
        p.created_at = Clock::get()?.unix_timestamp;
        p.bump = ctx.bumps.profile;
        Ok(())
    }
}

// ====================================================================== helpers

fn validate_config(a: &ConfigArgs) -> Result<()> {
    require!(a.fee_bps <= 1_000, BackrError::InvalidConfig);
    require!(a.round_duration_secs >= 5 && a.round_duration_secs <= 600, BackrError::InvalidConfig);
    require!(a.max_qty_per_order > 0 && a.max_orders_per_wallet_per_round > 0, BackrError::InvalidConfig);
    Ok(())
}

fn apply_config(c: &mut Config, a: &ConfigArgs) {
    c.keeper = a.keeper;
    c.fee_bps = a.fee_bps;
    c.round_duration_secs = a.round_duration_secs;
    c.dispute_window_secs = a.dispute_window_secs;
    c.max_qty_per_order = a.max_qty_per_order;
    c.max_orders_per_wallet_per_round = a.max_orders_per_wallet_per_round;
    c.dust_buffer = a.dust_buffer;
}

#[allow(clippy::too_many_arguments)]
fn write_result(rr: &mut RoundResult, market: Pubkey, m: &Market, status: u8, reason_code: u8, r: &ClearResult, now: i64, bump: u8) {
    rr.market = market;
    rr.round = m.current_round;
    rr.status = status;
    rr.reason = reason_code;
    rr.price = r.price;
    rr.volume = r.volume;
    rr.excess_side = r.excess_side;
    rr.marginal_tick = r.marginal_tick;
    rr.ratio_num = r.ratio_num;
    rr.ratio_den = r.ratio_den;
    rr.order_count = m.round_order_count;
    rr.cleared_at = now;
    rr.bump = bump;
}

/// Reset the book and open the next round (or close the market when past close_ts).
fn advance_round(m: &mut Market, now: i64, dur: i64, reason_code: u8) {
    m.yes_demand = [0; TICKS];
    m.no_demand = [0; TICKS];
    m.round_order_count = 0;
    m.current_round += 1;
    m.round_start_ts = now;
    m.round_end_ts = (now + dur).min(m.close_ts);
    if now >= m.close_ts && m.status == market_status::OPEN {
        m.status = market_status::CLOSED;
        m.close_reason = if reason_code == reason::NONE { reason::DEADLINE } else { reason_code };
    }
}

/// Owned copy of the market PDA seeds, so we can sign while the market account is borrowed.
struct MarketSeeds {
    nonce: [u8; 8],
    template: [u8; 1],
    params: [u8; 16],
    bump: [u8; 1],
}

impl MarketSeeds {
    fn of(m: &Market) -> Self {
        MarketSeeds { nonce: m.market_nonce.to_le_bytes(), template: [m.template_id], params: m.params, bump: [m.bump] }
    }
}

fn pay_from_vault<'info>(
    token_program: &Program<'info, Token>,
    vault: &Account<'info, TokenAccount>,
    to: AccountInfo<'info>,
    market: AccountInfo<'info>,
    s: &MarketSeeds,
    amount: u64,
) -> Result<()> {
    let signer: &[&[u8]] = &[b"market", &s.nonce, &s.template, &s.params, &s.bump];
    token::transfer(
        CpiContext::new_with_signer(
            token_program.key(),
            Transfer { from: vault.to_account_info(), to, authority: market },
            &[signer],
        ),
        amount,
    )
}

// ====================================================================== accounts

#[derive(Accounts)]
pub struct InitConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(init, payer = admin, space = 8 + Config::INIT_SPACE, seeds = [b"config"], bump)]
    pub config: Account<'info, Config>,
    pub usdc_mint: Account<'info, Mint>,
    #[account(token::mint = usdc_mint)]
    pub treasury: Account<'info, TokenAccount>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UpdateConfig<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [b"config"], bump = config.bump, has_one = admin @ BackrError::NotAdmin)]
    pub config: Account<'info, Config>,
}

#[derive(Accounts)]
#[instruction(market_nonce: u64, template_id: u8, params: [u8; 16])]
pub struct CreateMarket<'info> {
    #[account(mut, address = config.keeper @ BackrError::NotKeeper)]
    pub keeper: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(
        init,
        payer = keeper,
        space = 8 + Market::INIT_SPACE,
        seeds = [b"market", market_nonce.to_le_bytes().as_ref(), &[template_id], params.as_ref()],
        bump
    )]
    pub market: Box<Account<'info, Market>>,
    #[account(
        init,
        payer = keeper,
        seeds = [b"vault", market.key().as_ref()],
        bump,
        token::mint = usdc_mint,
        token::authority = market
    )]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(address = config.usdc_mint)]
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(mut, token::mint = usdc_mint, token::authority = keeper)]
    pub keeper_usdc: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(round: u32, nonce: u8)]
pub struct PlaceOrder<'info> {
    /// Rent/fee payer: the keeper for gasless orders, or the user.
    #[account(mut)]
    pub payer: Signer<'info>,
    pub user: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut)]
    pub market: Box<Account<'info, Market>>,
    #[account(mut, address = market.vault)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = config.usdc_mint, token::authority = user)]
    pub user_usdc: Box<Account<'info, TokenAccount>>,
    #[account(
        init,
        payer = payer,
        space = 8 + Order::INIT_SPACE,
        seeds = [b"order", market.key().as_ref(), round.to_le_bytes().as_ref(), user.key().as_ref(), &[nonce]],
        bump
    )]
    pub order: Box<Account<'info, Order>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct SettleRound<'info> {
    #[account(mut)]
    pub cranker: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut)]
    pub market: Box<Account<'info, Market>>,
    #[account(
        init,
        payer = cranker,
        space = 8 + RoundResult::INIT_SPACE,
        seeds = [b"round", market.key().as_ref(), market.current_round.to_le_bytes().as_ref()],
        bump
    )]
    pub round_result: Box<Account<'info, RoundResult>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct KeeperSettleRound<'info> {
    #[account(mut, address = config.keeper @ BackrError::NotKeeper)]
    pub keeper: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut)]
    pub market: Box<Account<'info, Market>>,
    #[account(
        init,
        payer = keeper,
        space = 8 + RoundResult::INIT_SPACE,
        seeds = [b"round", market.key().as_ref(), market.current_round.to_le_bytes().as_ref()],
        bump
    )]
    pub round_result: Box<Account<'info, RoundResult>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ClaimFill<'info> {
    /// Pays rent for a new Position account (keeper when cranking).
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut)]
    pub market: Box<Account<'info, Market>>,
    #[account(
        seeds = [b"round", market.key().as_ref(), order.round.to_le_bytes().as_ref()],
        bump = round_result.bump
    )]
    pub round_result: Box<Account<'info, RoundResult>>,
    #[account(mut, has_one = market, close = rent_receiver)]
    pub order: Box<Account<'info, Order>>,
    /// CHECK: receives the order's rent; constrained to the payer recorded on the order.
    #[account(mut, address = order.payer)]
    pub rent_receiver: UncheckedAccount<'info>,
    #[account(
        init_if_needed,
        payer = payer,
        space = 8 + Position::INIT_SPACE,
        seeds = [b"pos", market.key().as_ref(), order.user.as_ref()],
        bump
    )]
    pub position: Box<Account<'info, Position>>,
    #[account(mut, address = market.vault)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = config.usdc_mint, token::authority = order.user)]
    pub user_usdc: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct KeeperMarket<'info> {
    #[account(address = config.keeper @ BackrError::NotKeeper)]
    pub keeper: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut)]
    pub market: Box<Account<'info, Market>>,
}

#[derive(Accounts)]
pub struct AdminMarket<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump, has_one = admin @ BackrError::NotAdmin)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut)]
    pub market: Box<Account<'info, Market>>,
}

#[derive(Accounts)]
pub struct AnyoneMarket<'info> {
    pub caller: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut)]
    pub market: Box<Account<'info, Market>>,
}

#[derive(Accounts)]
pub struct VoidMarket<'info> {
    #[account(constraint = authority.key() == config.keeper || authority.key() == config.admin @ BackrError::NotKeeper)]
    pub authority: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut)]
    pub market: Box<Account<'info, Market>>,
    #[account(address = market.vault)]
    pub vault: Box<Account<'info, TokenAccount>>,
}

#[derive(Accounts)]
pub struct Redeem<'info> {
    pub caller: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut)]
    pub market: Box<Account<'info, Market>>,
    #[account(
        mut,
        has_one = market,
        seeds = [b"pos", market.key().as_ref(), position.owner.as_ref()],
        bump = position.bump
    )]
    pub position: Box<Account<'info, Position>>,
    #[account(mut, address = market.vault)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = config.usdc_mint, token::authority = position.owner)]
    pub owner_usdc: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = config.treasury)]
    pub treasury: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct ClaimVoidRefund<'info> {
    pub caller: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut)]
    pub market: Box<Account<'info, Market>>,
    #[account(
        mut,
        has_one = market,
        seeds = [b"pos", market.key().as_ref(), position.owner.as_ref()],
        bump = position.bump
    )]
    pub position: Box<Account<'info, Position>>,
    #[account(mut, address = market.vault)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = config.usdc_mint, token::authority = position.owner)]
    pub owner_usdc: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct RegisterAgent<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    pub agent: Signer<'info>,
    #[account(init, payer = payer, space = 8 + AgentProfile::INIT_SPACE, seeds = [b"agent", agent.key().as_ref()], bump)]
    pub profile: Account<'info, AgentProfile>,
    pub system_program: Program<'info, System>,
}
