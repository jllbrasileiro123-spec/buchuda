// Roda antes da primeira pintura, para a página não piscar no tema errado.
(() => {
  let chosen = null;
  try { chosen = localStorage.getItem('tema'); } catch { /* aba anônima: segue o sistema */ }
  const system = matchMedia('(prefers-color-scheme: dark)');
  const apply = () => {
    const theme = chosen ?? (system.matches ? 'dark' : 'light');
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]').content = theme === 'dark' ? '#35121f' : '#f59db8';
  };
  system.addEventListener('change', apply);
  window.toggleTheme = () => {
    chosen = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem('tema', chosen); } catch { /* vale só nesta visita */ }
    apply();
  };
  apply();
})();
