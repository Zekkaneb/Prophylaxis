/* Resolve the saved theme before first paint so the page never flashes the
   wrong ground. Mirrors readAppearance() in ThemeProvider. */
(function () {
  var root = document.documentElement;
  try {
    var raw = localStorage.getItem('chess-trainer.appearance.v1');
    var saved = raw ? JSON.parse(raw) : {};
    var mode = saved.mode === 'light' || saved.mode === 'system' ? saved.mode : 'dark';
    if (mode === 'system') {
      mode = window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    }
    root.dataset.theme = mode;
    if (['gold', 'sage', 'azure', 'rose'].indexOf(saved.accent) >= 0) {
      root.dataset.accent = saved.accent;
    }
    root.style.colorScheme = mode;
  } catch (error) {
    root.dataset.theme = 'dark';
  }
})();
