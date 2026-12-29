// The page follows the system until the person picks a theme. Colours are light-dark() pairs in CSS.
const KEY = "workstreams-theme";
const root = document.documentElement;

export function startTheme(): void {
  const asked = new URLSearchParams(location.search).get("theme");
  let saved: string | null = null;
  try { saved = localStorage.getItem(KEY); } catch {}
  const theme = asked ?? saved;
  if (theme === "light" || theme === "dark") root.dataset.theme = theme;
}
export function toggleTheme(): void {
  const dark = root.dataset.theme ? root.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  root.dataset.theme = dark ? "light" : "dark";
  try { localStorage.setItem(KEY, root.dataset.theme); } catch {}
}
