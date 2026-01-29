// Theme switching helper

const THEME_KEY = 'kilo-theme';
const THEMES = ['monochrome', 'tactical', 'scientific', 'civilian'];

function applyTheme(theme) {
  const safe = THEMES.includes(theme) ? theme : 'monochrome';
  document.documentElement.setAttribute('data-theme', safe);
  try { localStorage.setItem(THEME_KEY, safe); } catch (_) {}

  const toggle = document.getElementById('js-color-schemes-toggle');
  if (toggle) {
    toggle.querySelectorAll('[data-theme]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.theme === safe);
    });
  }
}

export function initializeThemeSwitcher() {
  const toggle = document.getElementById('js-color-schemes-toggle');
  if (toggle) {
    toggle.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-theme]');
      if (!btn || !toggle.contains(btn)) return;
      applyTheme(btn.dataset.theme);
    });
  }

  const stored = (() => {
    try { return localStorage.getItem(THEME_KEY); } catch (_) { return null; }
  })();
  applyTheme(stored || 'monochrome');
}

export function setTheme(theme) {
  applyTheme(theme);
}
