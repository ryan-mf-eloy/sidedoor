// Runs before the first paint, so that a chosen theme does not flash.
try {
  // Choices saved when the program was called Sidedoor.
  for (const key of ['theme', 'language']) {
    const old = localStorage.getItem(`sidedoor.${key}`);
    if (old !== null && localStorage.getItem(`sidegate.${key}`) === null) localStorage.setItem(`sidegate.${key}`, old);
    localStorage.removeItem(`sidedoor.${key}`);
  }
} catch { /* storage is blocked */ }
try { const theme = localStorage.getItem('sidegate.theme'); if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme; } catch { /* storage is blocked */ }
