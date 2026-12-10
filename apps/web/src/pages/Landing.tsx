import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useAllMarkets, useConfig } from "../api";
import { MarketCard } from "../components/ui";
import { FAQ_PREVIEW, faqItems } from "../faq";
import "./landing.css";

const PROGRAM_ID = "J6ptbr2NEzWTbGn1iL6H1YMbZyYnZzKq8J47aQngmehh";
const EXPLORER = `https://explorer.solana.com/address/${PROGRAM_ID}?cluster=devnet`;
const CTA = "Create your market";
const TAGLINE = "Your stake sets your market's size. Nobody can win more from your failure than you lose.";

/** Illustrative markets for the hero and for an empty feed. Prices are made up and labeled as examples. */
const SAMPLES = [
  { category: "Building", trust: "independent", q: "Will I place top 6 in the Solana Perps and Prediction Markets hackathon?", yes: 41, check: "Results page", stake: 20, prompt: "I'm going to place top 6 in the Solana perps and prediction markets hackathon" },
  { category: "Gaming", trust: "creator", q: "Will I finish the GTA 6 story by December 20?", yes: 68, check: "Video with challenge code", stake: 10, prompt: "I'll finish the GTA 6 story by December 20" },
  { category: "Fitness", trust: "independent", q: "Will I run 30 km this week?", yes: 57, check: "Strava activities", stake: 15, prompt: "I'll run 30 km this week" },
  { category: "Learning", trust: "creator", q: "Will I finish 20 hours of Spanish practice this month?", yes: 49, check: "Dated practice log", stake: 5, prompt: "I'll finish 20 hours of Spanish practice this month" },
  { category: "Building", trust: "independent", q: "Will I ship the public beta of my app before December 31?", yes: 62, check: "Public release page", stake: 25, prompt: "I'll ship the public beta of my app before the end of the month" },
  { category: "Creative", trust: "creator", q: "Will I finish a 3 minute song by Sunday?", yes: 54, check: "Video with challenge code", stake: 5, prompt: "I'll write and record a 3 minute song by Sunday" },
] as const;
const TRUST = { independent: "Independently verified", creator: "Creator evidence" } as const;
const PROMPTS = ["I'll finish the GTA 6 story by December 20", "I'll run 30 km this week", "I'm going to place top 6 at the hackathon", "I'll ship my app's beta this month", "I'll read 4 books in December", "I'll finish my first 10k under an hour", "I'll hit Diamond rank this season", "I'll post a video every day for 2 weeks"];

const reduced = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Sections rise into place once, the first time they scroll into view. */
function useReveal() {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const targets = Array.from(el.querySelectorAll<HTMLElement>("[data-reveal]"));
    if (reduced() || typeof IntersectionObserver === "undefined") { targets.forEach((t) => t.classList.add("in")); return; }
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); }
    }, { rootMargin: "0px 0px -12% 0px" });
    targets.forEach((t) => io.observe(t));
    return () => io.disconnect();
  }, []);
  return root;
}

/** Words light up in reading order as they cross a line 40% up from the bottom of the screen. */
function TaglineReveal({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const words = Array.from(el.querySelectorAll<HTMLElement>(".word"));
    if (reduced() || typeof IntersectionObserver === "undefined") { words.forEach((w) => w.classList.add("lit")); return; }
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) { e.target.classList.add("lit"); io.unobserve(e.target); }
    }, { rootMargin: "0px 0px -40% 0px", threshold: 1 });
    words.forEach((w) => io.observe(w));
    return () => io.disconnect();
  }, []);
  return (
    <p ref={ref} className="tagline" aria-label={text}>
      {text.split(" ").map((w, i) => <span key={i} className="word" aria-hidden="true">{w} </span>)}
    </p>
  );
}

/** Example prices drift a cent or two every few seconds, like a market clearing its rounds. */
function useDriftingPrices(start: number[]) {
  const [prices, setPrices] = useState(start);
  useEffect(() => {
    if (reduced()) return;
    const t = setInterval(() => setPrices((ps) => ps.map((p) => Math.min(92, Math.max(8, p + Math.round((Math.random() - 0.5) * 6))))), 2600);
    return () => clearInterval(t);
  }, []);
  return prices;
}

function SampleCard({ s, yes, className = "" }: { s: (typeof SAMPLES)[number]; yes: number; className?: string }) {
  return (
    <div className={`lp-card ${className}`}>
      <div className="lp-card-tags">
        <span className={`category-tag category-${s.category.toLowerCase()}`}>{s.category}</span>
        <span className={`trust-badge trust-${s.trust}`}>{TRUST[s.trust]}</span>
      </div>
      <p className="lp-card-q">{s.q}</p>
      <div className="lp-card-bar" aria-label={`YES ${yes} cents, NO ${100 - yes} cents`}>
        <span className="lp-bar-yes" style={{ transform: `scaleX(${yes / 100})` }} />
      </div>
      <div className="lp-card-prices">
        <span className="lp-yes">Yes <b>{yes}¢</b></span>
        <span className="lp-no">No <b>{100 - yes}¢</b></span>
      </div>
      <div className="lp-card-meta"><span>{s.check}</span><span>{s.stake} USDC staked</span></div>
    </div>
  );
}

function HeroStage() {
  const prices = useDriftingPrices([SAMPLES[0].yes, SAMPLES[1].yes, SAMPLES[2].yes]);
  return (
    <div className="lp-stage" aria-label="Example markets">
      <SampleCard s={SAMPLES[1]} yes={prices[1]!} className="lp-card-back" />
      <SampleCard s={SAMPLES[2]} yes={prices[2]!} className="lp-card-mid" />
      <SampleCard s={SAMPLES[0]} yes={prices[0]!} className="lp-card-front" />
    
    </div>
  );
}

function SampleMarkets() {
  const { data: markets } = useAllMarkets();
  const live = (markets ?? []).filter((m) => m.commitment && (m.status === "open" || m.status === "proposed")).sort((a, b) => b.matchedVolume - a.matchedVolume).slice(0, 3);
  if (live.length >= 3) {
    return (
      <>
        <div className="lp-section-head"><h2 id="lp-markets">Open markets right now</h2><Link to="/markets" className="lp-link">See all markets</Link></div>
        <div className="market-grid">{live.map((m) => <MarketCard key={m.id} m={m} />)}</div>
      </>
    );
  }
  return (
    <>
      <div className="lp-section-head"><h2 id="lp-markets">What people back themselves on</h2><Link to="/markets" className="lp-link">See live markets</Link></div>
      <div className="lp-samples">
        {SAMPLES.slice(0, 3).map((s) => (
          <Link key={s.q} to={`/create?prompt=${encodeURIComponent(s.prompt)}`} className="lp-sample-link" aria-label={`Start a market like this: ${s.q}`}>
            <SampleCard s={s} yes={s.yes} />
            <span className="lp-sample-cta">Start one like this</span>
          </Link>
        ))}
      </div>
    </>
  );
}

export function Landing() {
  const { data: cfg } = useConfig();
  const root = useReveal();
  const secs = cfg?.roundSecs ?? 60;
  useEffect(() => {
    const prev = document.title;
    document.title = "Backr: bet on yourself";
    return () => { document.title = prev; };
  }, []);

  const faq = faqItems(cfg).slice(0, FAQ_PREVIEW);

  return (
    <div className="lp" ref={root}>
      <a className="skip-link" href="#lp-main">Skip to content</a>
      <header className="lp-nav-wrap">
        <nav className="lp-nav" aria-label="Main">
          <Link to="/" className="lp-brand" aria-label="Backr home"><span className="brand-mark" aria-hidden="true">B</span><span>Backr</span></Link>
          <div className="lp-nav-links">
            <a className="lp-nav-link" href="#markets">Markets</a>
            <a className="lp-nav-link" href="#faq">Questions</a>
            <Link className="lp-nav-link" to="/agents">Agents</Link>
            <Link className="lp-nav-link" to="/markets">Open the app</Link>
          </div>
          <Link className="lp-btn lp-btn-sm" to="/create">{CTA}</Link>
        </nav>
      </header>

      <main id="lp-main">
        <section className="lp-hero">
          <div className="lp-hero-grid" aria-hidden="true" />
          <div className="lp-hero-inner">
            <div className="lp-hero-copy">
              <h1>Bet on yourself. <span className="lp-h1-soft">See who believes in you.</span></h1>
              <p className="lp-sub">Put money on your own goal. Friends trade YES or NO on whether you'll pull it off, and an AI agent checks the proof when time is up.</p>
              <Link className="lp-btn lp-btn-lg" to="/create">{CTA}</Link>
            </div>
            <HeroStage />
          </div>
          <div className="lp-marquee" aria-hidden="true">
            <div className="lp-marquee-track">
              {[...PROMPTS, ...PROMPTS].map((p, i) => <span key={i}>"{p}"</span>)}
            </div>
          </div>
        </section>

        <section className="lp-tagline" aria-label="The rule behind every market">
          <TaglineReveal text={TAGLINE} />
        </section>

        <section className="lp-section" id="markets" data-reveal aria-labelledby="lp-markets">
          <SampleMarkets />
        </section>

        <section className="lp-section" data-reveal aria-labelledby="lp-benefits">
          <h2 id="lp-benefits">Built so the result holds up</h2>
          <div className="lp-benefits">
            <article><h3>An agent checks the proof</h3><p>It reads public results pages and watches proof videos. The challenge code in a video shows it was recorded after the market opened.</p></article>
            <article><h3>Clear about who holds the proof</h3><p>Every market shows its trust level. Independently verified results come from a results page or Strava. A reviewer confirms creator evidence.</p></article>
            <article><h3>Failing on purpose doesn't pay</h3><p>NO is capped at your stake, so nobody, including you from a second wallet, can win more from your failure than you lose.</p></article>
            <article><h3>One fair price each round</h3><p>Orders clear together every {secs} seconds at a single price. In a small market, being fastest to click gives no edge.</p></article>
          </div>
        </section>

        <section className="lp-section lp-faq-section" id="faq" data-reveal aria-labelledby="lp-faq">
          <h2 id="lp-faq">Questions</h2>
          <div className="lp-faq">
            {faq.map(([q, a]) => <details key={q}><summary>{q}</summary><p>{a}</p></details>)}
          </div>
          <Link to="/faq" className="lp-link">See all questions</Link>
        </section>

        <section className="lp-final" data-reveal>
          <h2>What will you bet on yourself to do?</h2>
          <p>Test USDC only. The app creates a devnet wallet for you, so there's nothing to sign up for.</p>
          <Link className="lp-btn lp-btn-lg" to="/create">{CTA}</Link>
        </section>
      </main>

      <footer className="lp-footer">
        <Link to="/" className="lp-brand" aria-label="Backr home"><span className="brand-mark" aria-hidden="true">B</span><span>Backr</span></Link>
        <nav aria-label="Footer"><Link to="/markets">Markets</Link><Link to="/faq">Questions</Link><Link to="/agents">Agents</Link><Link to="/review">Review</Link></nav>
        <p>Solana devnet</p>
      </footer>
    </div>
  );
}
