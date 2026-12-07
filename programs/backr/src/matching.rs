//! Frequent-batch-auction matching (BACKR_PLAN §6.4) as pure functions.
//!
//! Mirror of `packages/shared/src/matching.ts` — keep tie-breaks and rounding identical.
//! Written without large stack arrays: SBF programs have a 4 KiB stack frame.

pub const TICKS: usize = 99;
pub const SIDE_YES: u8 = 1;
pub const SIDE_NO: u8 = 2;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ClearResult {
    /// YES clearing tick P (1..=99); 0 when volume is 0
    pub price: u8,
    /// matched micro-shares V
    pub volume: u64,
    /// rationed side (SIDE_YES / SIDE_NO), 0 when balanced or V = 0
    pub excess_side: u8,
    /// marginal tick on the excess side, in that side's own price terms
    pub marginal_tick: u8,
    pub ratio_num: u64,
    pub ratio_den: u64,
}

impl ClearResult {
    pub const EMPTY: ClearResult = ClearResult {
        price: 0,
        volume: 0,
        excess_side: 0,
        marginal_tick: 0,
        ratio_num: 1,
        ratio_den: 1,
    };
}

/// ceil(qty * tick / 100) in base units. None on overflow.
pub fn cost_of(qty: u64, tick: u8) -> Option<u64> {
    let v = (qty as u128).checked_mul(tick as u128)?.checked_add(99)? / 100;
    u64::try_from(v).ok()
}

fn better(v: u128, imb: u128, dist: i32, p: usize, best: Option<(usize, u128, u128, i32, u128, u128)>) -> bool {
    match best {
        None => true,
        Some((bp, bv, bi, bd, _, _)) => {
            v > bv || (v == bv && (imb < bi || (imb == bi && (dist < bd || (dist == bd && p < bp)))))
        }
    }
}

/// Uniform-price clearing. Returns None only on arithmetic overflow.
pub fn clear(yes: &[u64; TICKS], no: &[u64; TICKS], prev_price: u8) -> Option<ClearResult> {
    let reference: i32 = if (1..=99).contains(&prev_price) { prev_price as i32 } else { 50 };

    // Dn(P) = Σ_{n >= 100-P} no[n-1]. Start from P = 99 (n >= 1, everything) and walk P down.
    let mut dn: u128 = 0;
    for d in no.iter() {
        dn = dn.checked_add(*d as u128)?;
    }
    let mut dy: u128 = 0;
    // (p, v, imbalance, distance, dy, dn)
    let mut best: Option<(usize, u128, u128, i32, u128, u128)> = None;
    let mut p = TICKS;
    while p >= 1 {
        dy = dy.checked_add(yes[p - 1] as u128)?;
        if p < TICKS {
            // moving from P+1 to P removes NO tick n = 100-(P+1) = 99-P
            let n = 99 - p;
            dn = dn.checked_sub(no[n - 1] as u128)?;
        }
        let v = dy.min(dn);
        let imb = if dy > dn { dy - dn } else { dn - dy };
        let dist = (p as i32 - reference).abs();
        if better(v, imb, dist, p, best) {
            best = Some((p, v, imb, dist, dy, dn));
        }
        p -= 1;
    }

    let (p, v, _, _, y, n) = best?;
    if v == 0 {
        return Some(ClearResult::EMPTY);
    }
    let volume = u64::try_from(v).ok()?;
    if y == n {
        return Some(ClearResult { price: p as u8, volume, ..ClearResult::EMPTY });
    }
    let (excess_side, book, min_tick) = if y > n { (SIDE_YES, yes, p) } else { (SIDE_NO, no, 100 - p) };
    let mut cum: u128 = 0;
    let mut t = TICKS;
    while t >= min_tick {
        let d = book[t - 1] as u128;
        if d > 0 && cum.checked_add(d)? >= v {
            return Some(ClearResult {
                price: p as u8,
                volume,
                excess_side,
                marginal_tick: t as u8,
                ratio_num: u64::try_from(v - cum).ok()?,
                ratio_den: book[t - 1],
            });
        }
        cum = cum.checked_add(d)?;
        t -= 1;
    }
    None
}

/// Fill (micro-shares) and price paid (cents) for one order. `voided` → (0, 0).
pub fn order_fill(r: &ClearResult, voided: bool, side: u8, limit_tick: u8, qty: u64) -> Option<(u64, u8)> {
    if voided || r.volume == 0 || r.price == 0 {
        return Some((0, 0));
    }
    let price = if side == SIDE_YES { r.price } else { 100 - r.price };
    if limit_tick < price {
        return Some((0, 0));
    }
    let fill = if r.excess_side != side || limit_tick > r.marginal_tick {
        qty
    } else if limit_tick == r.marginal_tick {
        let f = (qty as u128).checked_mul(r.ratio_num as u128)? / (r.ratio_den as u128);
        u64::try_from(f).ok()?
    } else {
        0
    };
    Some((fill, if fill > 0 { price } else { 0 }))
}

#[cfg(test)]
mod tests {
    use super::*;

    const S: u64 = 1_000_000;

    fn book(entries: &[(usize, u64)]) -> [u64; TICKS] {
        let mut b = [0u64; TICKS];
        for (t, shares) in entries {
            b[t - 1] += shares * S;
        }
        b
    }

    #[test]
    fn empty_book_has_no_volume() {
        let r = clear(&[0; TICKS], &[0; TICKS], 0).unwrap();
        assert_eq!(r, ClearResult::EMPTY);
    }

    #[test]
    fn non_crossing_bids_do_not_match() {
        let r = clear(&book(&[(30, 10)]), &book(&[(60, 10)]), 0).unwrap();
        assert_eq!(r.volume, 0);
    }

    #[test]
    fn simple_cross_prefers_price_closest_to_reference() {
        let r = clear(&book(&[(40, 10)]), &book(&[(70, 10)]), 0).unwrap();
        assert_eq!(r.volume, 10 * S);
        assert_eq!(r.price, 40);
        assert_eq!(r.excess_side, 0);
        let r = clear(&book(&[(40, 10)]), &book(&[(70, 10)]), 32).unwrap();
        assert_eq!(r.price, 32);
    }

    #[test]
    fn rations_excess_yes_side_pro_rata() {
        let r = clear(&book(&[(60, 10), (50, 10)]), &book(&[(55, 15)]), 0).unwrap();
        assert_eq!(r.volume, 15 * S);
        assert!(r.price >= 45 && r.price <= 50);
        assert_eq!(r.excess_side, SIDE_YES);
        assert_eq!(r.marginal_tick, 50);
        assert_eq!(r.ratio_num, 5 * S);
        assert_eq!(r.ratio_den, 10 * S);
        assert_eq!(order_fill(&r, false, SIDE_YES, 60, 10 * S), Some((10 * S, r.price)));
        assert_eq!(order_fill(&r, false, SIDE_YES, 50, 10 * S), Some((5 * S, r.price)));
        assert_eq!(order_fill(&r, false, SIDE_NO, 55, 15 * S), Some((15 * S, 100 - r.price)));
        assert_eq!(order_fill(&r, false, SIDE_YES, 20, 10 * S), Some((0, 0)));
        assert_eq!(order_fill(&r, true, SIDE_YES, 60, 10 * S), Some((0, 0)));
    }

    #[test]
    fn rations_excess_no_side() {
        let r = clear(&book(&[(50, 4)]), &book(&[(60, 10), (55, 10)]), 0).unwrap();
        assert_eq!(r.volume, 4 * S);
        assert_eq!(r.excess_side, SIDE_NO);
        assert_eq!(r.marginal_tick, 60);
    }

    #[test]
    fn cost_rounds_up() {
        assert_eq!(cost_of(1, 1), Some(1));
        assert_eq!(cost_of(S, 34), Some(340_000));
        assert_eq!(cost_of(101, 50), Some(51));
    }

    /// Brute-force cross-check of the streaming implementation against the definition.
    #[test]
    fn matches_reference_definition() {
        let mut seed: u64 = 42;
        let mut next = || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed
        };
        for _ in 0..500 {
            let mut yes = [0u64; TICKS];
            let mut no = [0u64; TICKS];
            for _ in 0..(next() % 12) {
                yes[(next() % 99) as usize] += 1 + next() % 1_000;
            }
            for _ in 0..(next() % 12) {
                no[(next() % 99) as usize] += 1 + next() % 1_000;
            }
            let prev = (next() % 100) as u8;
            let r = clear(&yes, &no, prev).unwrap();
            // reference: max volume over all P
            let mut best_v = 0u64;
            for p in 1..=99usize {
                let dy: u64 = (p..=99).map(|t| yes[t - 1]).sum();
                let dn: u64 = ((100 - p)..=99).map(|n| no[n - 1]).sum();
                best_v = best_v.max(dy.min(dn));
            }
            assert_eq!(r.volume, best_v);
            if r.volume > 0 {
                let mut yes_fill = 0u64;
                let mut no_fill = 0u64;
                for t in 1..=99u8 {
                    yes_fill += order_fill(&r, false, SIDE_YES, t, yes[t as usize - 1]).unwrap().0;
                    no_fill += order_fill(&r, false, SIDE_NO, t, no[t as usize - 1]).unwrap().0;
                }
                assert!(yes_fill <= r.volume && no_fill <= r.volume);
                assert!(yes_fill == r.volume || no_fill == r.volume);
            }
        }
    }
}
