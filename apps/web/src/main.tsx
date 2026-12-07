import { StrictMode, useMemo } from "react";
import { createRoot } from "react-dom/client";
import { HashRouter } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import { PhantomWalletAdapter } from "@solana/wallet-adapter-phantom";
import { SolflareWalletAdapter } from "@solana/wallet-adapter-solflare";
import "@solana/wallet-adapter-react-ui/styles.css";
import "./styles.css";
import { queryClient } from "./api";
import { App } from "./App";
import { initTelegram, startRoute } from "./telegram";
import { BackrWalletProvider } from "./wallet";
import { ToastProvider } from "./toast";
import { ThemeProvider } from "./theme";

initTelegram();
// Telegram deep link (startapp=m_<id>_y|n) → route before the router mounts.
const deep = startRoute();
if (deep && !window.location.hash.replace(/^#\/?/, "")) window.location.hash = deep;

const RPC = (import.meta.env.VITE_RPC_URL as string | undefined) ?? "https://api.devnet.solana.com";

function Root() {
  const wallets = useMemo(() => [new PhantomWalletAdapter(), new SolflareWalletAdapter()], []);
  return (
    <QueryClientProvider client={queryClient}>
      <ConnectionProvider endpoint={RPC}>
        <WalletProvider wallets={wallets} autoConnect>
          <WalletModalProvider>
            <ToastProvider>
              <ThemeProvider>
                <BackrWalletProvider>
                  <HashRouter>
                    <App />
                  </HashRouter>
                </BackrWalletProvider>
              </ThemeProvider>
            </ToastProvider>
          </WalletModalProvider>
        </WalletProvider>
      </ConnectionProvider>
    </QueryClientProvider>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
