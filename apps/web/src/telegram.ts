/** Telegram Mini App integration (no-op on the standalone web app). */

interface TgWebApp {
  initData: string;
  initDataUnsafe: { start_param?: string; user?: { id: number; username?: string; first_name?: string } };
  colorScheme: "light" | "dark";
  themeParams: Record<string, string>;
  ready(): void;
  expand(): void;
  BackButton: { show(): void; hide(): void; onClick(cb: () => void): void; offClick(cb: () => void): void };
  HapticFeedback?: { impactOccurred(s: "light" | "medium" | "heavy"): void; notificationOccurred(s: "success" | "error" | "warning"): void };
  CloudStorage?: {
    getItem(key: string, cb: (err: unknown, value?: string) => void): void;
    setItem(key: string, value: string, cb?: (err: unknown, ok?: boolean) => void): void;
  };
  openLink?(url: string): void;
}

export const tg: TgWebApp | null = (() => {
  const w = (window as any).Telegram?.WebApp as TgWebApp | undefined;
  return w && w.initData ? w : null;
})();

export const inTelegram = !!tg;

export function initTelegram() {
  if (!tg) return;
  tg.ready();
  tg.expand();
  const p = tg.themeParams;
  const root = document.documentElement.style;
  if (p.bg_color) root.setProperty("--tg-bg", p.bg_color);
  if (p.secondary_bg_color) root.setProperty("--tg-bg-2", p.secondary_bg_color);
  if (p.text_color) root.setProperty("--tg-text", p.text_color);
  if (p.hint_color) root.setProperty("--tg-hint", p.hint_color);
  if (p.button_color) root.setProperty("--tg-accent", p.button_color);
  if (p.button_text_color) root.setProperty("--tg-accent-text", p.button_text_color);
}

/**
 * start_param → deep link route. `l_<code>[_y|_n]` is a short group link (market + group, resolved by
 * the API); `m_<marketId>[_y|_n]` is the older direct form.
 */
export function startRoute(): string | null {
  const sp = tg?.initDataUnsafe.start_param;
  if (!sp) return null;
  const l = /^l_([A-Za-z0-9]+)(?:_(y|n))?$/.exec(sp);
  if (l) return `/l/${l[1]}${l[2] ? `?side=${l[2] === "y" ? "YES" : "NO"}` : ""}`;
  const m = /^m_(.+?)(?:_(y|n))?$/.exec(sp);
  if (!m) return null;
  const side = m[2] === "y" ? "YES" : m[2] === "n" ? "NO" : null;
  return `/m/${encodeURIComponent(m[1]!)}${side ? `?side=${side}&oneTap=1` : ""}`;
}

export function haptic(kind: "tap" | "success" | "error") {
  const h = tg?.HapticFeedback;
  if (!h) return;
  if (kind === "tap") h.impactOccurred("light");
  else h.notificationOccurred(kind);
}

export function cloudGet(key: string): Promise<string | null> {
  return new Promise((resolve) => {
    if (!tg?.CloudStorage) return resolve(null);
    tg.CloudStorage.getItem(key, (err, v) => resolve(err ? null : v || null));
  });
}

export function cloudSet(key: string, value: string): void {
  tg?.CloudStorage?.setItem(key, value);
}
