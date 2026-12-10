import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { useConfig, useLiveUpdates } from "./api";
import { WalletMenu } from "./components/WalletMenu";
import { Landing } from "./pages/Landing";
import { FaqPage } from "./pages/Faq";
import { GroupJoiner, LinkRedirect, useGroup } from "./group";
import { GroupPage } from "./pages/Group";
import { Live } from "./pages/Live";
import { MarketPage } from "./pages/Market";
import { CreateCommitment } from "./pages/CreateCommitment";
import { ReviewQueue } from "./pages/Review";
import { CreatorPage } from "./pages/Creator";
import { Agents, HowItWorks, Leaderboard, Portfolio, WalletPage } from "./pages/Other";
import { useTheme } from "./theme";

const isTelegram = () => !!(window as { Telegram?: { WebApp?: { initData?: string } } }).Telegram?.WebApp?.initData;

const NAV: [string, string][] = [
  ["/markets", "Markets"],
  ["/portfolio", "Portfolio"],
  ["/leaderboard", "Leaderboard"],
];
const CATEGORIES = ["All commitments", "Fitness", "Learning", "Building", "Gaming", "Creative", "Other"] as const;

export function App() {
  useLiveUpdates();
  const headerRef = useRef<HTMLElement>(null);
  const { data: cfg } = useConfig();
  const group = useGroup();
  const location = useLocation();
  const navigate = useNavigate();
  const { theme, toggleTheme } = useTheme();
  const [search, setSearch] = useState("");
  useLayoutEffect(() => {
    const header = headerRef.current;
    if (!header) return;
    const updateHeight = () => document.documentElement.style.setProperty("--header-height", `${header.offsetHeight}px`);
    updateHeight();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(updateHeight);
    observer?.observe(header);
    if (!observer) window.addEventListener("resize", updateHeight);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", updateHeight);
      document.documentElement.style.removeProperty("--header-height");
    };
  }, [location.pathname === "/"]);
  useEffect(() => {
    if (location.pathname === "/markets") setSearch(new URLSearchParams(location.search).get("q") ?? "");
  }, [location.pathname, location.search]);
  const activeCategory = location.pathname === "/markets" ? new URLSearchParams(location.search).get("category") : null;
  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const query = search.trim();
    navigate(query ? `/markets?q=${encodeURIComponent(query)}` : "/markets");
  }
  const nav: [string, string][] = group ? [NAV[0]!, ["/group", "Group"], ...NAV.slice(1)] : NAV;
  // The landing page has its own chrome. Inside Telegram the app opens straight on the markets.
  if (location.pathname === "/") {
    return isTelegram() ? <Navigate to="/markets" replace /> : <><GroupJoiner /><Landing /></>;
  }
  return (
    <>
      <GroupJoiner />
      <header className="top" ref={headerRef}>
        <NavLink to="/" className="brand" aria-label="Backr home">
          <span className="brand-mark" aria-hidden="true">B</span><span>Backr</span>
        </NavLink>
        <form className="global-search" role="search" onSubmit={submitSearch}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.3"/><path d="m16 16 4.5 4.5"/></svg>
          <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search commitments" aria-label="Search commitments" />
        </form>
        <nav className="primary-nav" aria-label="Main navigation">
          {nav.map(([to, label]) => (
            <NavLink key={to} to={to} className={({ isActive }) => isActive || (to === "/markets" && (location.pathname.startsWith("/m/") || location.pathname.startsWith("/creator/"))) ? "active" : undefined}>
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="header-actions">
          <Link className="btn primary header-create" to="/create"><span className="create-label-full">Create commitment</span><span className="create-label-short">Create</span></Link>
          <button className="theme-toggle" type="button" onClick={toggleTheme} aria-label={`Switch to ${theme === "light" ? "dark" : "light"} theme`} title={`Switch to ${theme === "light" ? "dark" : "light"} theme`} aria-pressed={theme === "dark"}>
            {theme === "light" ? <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.5 15.2A8.4 8.4 0 0 1 8.8 3.5 8.5 8.5 0 1 0 20.5 15.2Z" /></svg> : <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" /></svg>}
          </button>
          <WalletMenu />
        </div>
      </header>
      <div className="browse-strip" aria-label="Commitment categories">
        <nav className="category-nav">
          {CATEGORIES.map((category) => {
            const all = category === "All commitments";
            const to = all ? "/markets" : `/markets?category=${encodeURIComponent(category)}`;
            const active = location.pathname === "/markets" && (all ? !activeCategory : activeCategory === category);
            return <Link key={category} to={to} className={`category-link${active ? " active" : ""}`} aria-current={active ? "page" : undefined}>{category}</Link>;
          })}
        </nav>
        {cfg && <span className="network-label">{cfg.mode === "sim" ? "Simulation, test USDC" : `Solana ${cfg.cluster}, test USDC`}</span>}
      </div>
      <main id="main">
        <Routes>
          <Route path="/markets" element={<Live />} />
          <Route path="/create" element={<CreateCommitment />} />
          <Route path="/review" element={<ReviewQueue />} />
          <Route path="/creator/:wallet" element={<CreatorPage />} />
          <Route path="/m/:id" element={<MarketPage />} />
          <Route path="/portfolio" element={<Portfolio />} />
          <Route path="/leaderboard" element={<Leaderboard />} />
          <Route path="/agents" element={<Agents />} />
          <Route path="/how" element={<HowItWorks />} />
          <Route path="/faq" element={<FaqPage />} />
          <Route path="/wallet" element={<WalletPage />} />
          <Route path="/l/:code" element={<LinkRedirect />} />
          <Route path="/group" element={<GroupPage />} />
          <Route path="*" element={<Live />} />
        </Routes>
      </main>
      <footer className="muted small">
        <nav className="footer-nav" aria-label="Footer"><NavLink to="/">About Backr</NavLink><NavLink to="/how">How it works</NavLink><NavLink to="/faq">Questions</NavLink><NavLink to="/agents">Agents</NavLink><NavLink to="/review">Review</NavLink><NavLink to="/wallet">Wallet</NavLink></nav>
        <p>Solana devnet.</p>
      </footer>
    </>
  );
}
