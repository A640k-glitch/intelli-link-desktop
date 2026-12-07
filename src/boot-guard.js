// Classic script: it still runs when the app modules cannot load, so the
// splash explains the problem instead of spinning forever.
(function () {
  function explain(message) {
    var status = document.getElementById('splash-status');
    if (status) status.textContent = message;
    var splash = document.getElementById('splash');
    if (splash) splash.classList.add('failed');
  }
  window.addEventListener('DOMContentLoaded', function () {
    if (location.protocol === 'file:') {
      explain('Open Intelli-Link through the app or `npm run preview` (http://127.0.0.1:8899). Browsers block the app modules from a file.');
      return;
    }
    setTimeout(function () {
      if (!window.__intelliLinkLoaded) explain('The workspace did not load. Reload the window; if this continues, reinstall Intelli-Link.');
    }, 10000);
  });
})();
