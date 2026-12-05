/**
 * Light / Dark theme, stored per browser: localStorage, plus a cookie so
 * the server renders the right theme on first paint (no white flash).
 * No database. Anything other than "dark" means Light, the default.
 */

export type Theme = "light" | "dark";

export const THEME_KEY = "kcg-theme";

export function parseTheme(value: unknown): Theme {
  return value === "dark" ? "dark" : "light";
}

/** Reads the theme cookie from a Cookie header value (or document.cookie). */
export function themeFromCookieString(cookie: string | null | undefined): Theme {
  const match = (cookie ?? "").split(";").map((c) => c.trim()).find((c) => c.startsWith(`${THEME_KEY}=`));
  return parseTheme(match ? decodeURIComponent(match.slice(THEME_KEY.length + 1)) : null);
}

/** Puts the theme on the page and remembers it in this browser. */
export function applyTheme(theme: Theme) {
  const el = document.documentElement;
  el.classList.toggle("dark", theme === "dark");
  el.style.colorScheme = theme;
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // Storage can be unavailable (private mode); the cookie still works.
  }
  document.cookie = `${THEME_KEY}=${theme}; Path=/; Max-Age=31536000; SameSite=Lax`;
}

/** Calls back when the `dark` class on <html> changes. */
export function subscribeTheme(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => observer.disconnect();
}

export function currentTheme(): Theme {
  if (typeof document === "undefined") return "light";
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

/**
 * Runs before first paint (inline in <head>): localStorage wins, else the
 * cookie, else Light. Invalid values fall back to Light.
 */
export const THEME_INIT_SCRIPT = `(function(){try{var k=${JSON.stringify(THEME_KEY)};var v=null;try{v=localStorage.getItem(k)}catch(e){}if(v!=="dark"&&v!=="light"){var m=document.cookie.match(/(?:^|; )kcg-theme=([^;]*)/);v=m?decodeURIComponent(m[1]):null}var d=v==="dark";var r=document.documentElement;r.classList.toggle("dark",d);r.style.colorScheme=d?"dark":"light"}catch(e){}})();`;
