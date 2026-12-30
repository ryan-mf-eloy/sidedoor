// Runs before the first paint, so that a chosen theme does not flash.
try {
  // The choice saved when the program was called Sidedoor.
  const old = localStorage.getItem('sidedoor.theme');
  if (old !== null && localStorage.getItem('sidegate.theme') === null) localStorage.setItem('sidegate.theme', old);
  localStorage.removeItem('sidedoor.theme');
} catch { /* storage is blocked */ }
try { const theme = localStorage.getItem('sidegate.theme'); if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme; } catch { /* storage is blocked */ }
