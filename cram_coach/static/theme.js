// Apply the existing palette before the first paint (default: obsidian flagship).
try {
  const saved = localStorage.getItem('cc_theme') || localStorage.getItem('theme');
  const candidate = saved === 'dark' ? 'obsidian' : saved === 'light' ? 'alabaster' : saved === 'parchment' ? 'warm' : saved;
  document.documentElement.dataset.density = localStorage.getItem('naiwa.density') === 'compact' ? 'compact' : 'comfortable';
  const theme = ['alabaster', 'obsidian', 'crystal', 'warm'].includes(candidate) ? candidate : 'obsidian';
  const dark = theme === 'obsidian' || theme === 'warm';
  document.documentElement.dataset.theme = theme;
  document.documentElement.classList.toggle('dark', dark);
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
} catch {
  document.documentElement.dataset.theme = 'obsidian';
  document.documentElement.classList.add('dark');
  document.documentElement.style.colorScheme = 'dark';
}
