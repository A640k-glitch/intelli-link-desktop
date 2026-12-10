// Runs before the stylesheet paints so the saved theme never flashes.
try {
  var t = localStorage.getItem('il-theme');
  if (t === 'silver' || t === 'white') document.documentElement.setAttribute('data-theme', 'white');
  else if (t === 'pitch-black' || t === 'kryptonite') document.documentElement.setAttribute('data-theme', t);
} catch (_) {}
