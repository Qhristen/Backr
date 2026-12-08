import { Link } from "react-router-dom";
import { useConfig } from "../api";
import { faqItems } from "../faq";
import "./landing.css";

export function FaqPage() {
  const { data: cfg } = useConfig();
  return (
    <div className="page faq-page">
      <div className="page-title">
        <h1>Questions</h1>
        <p>How markets, proof and payouts work on Backr.</p>
      </div>
      <div className="lp-faq">
        {faqItems(cfg).map(([q, a]) => <details key={q}><summary>{q}</summary><p>{a}</p></details>)}
      </div>
      <p className="faq-more">Something else? <Link to="/how">Read how Backr works</Link> or <Link to="/create">create a market</Link>.</p>
    </div>
  );
}
