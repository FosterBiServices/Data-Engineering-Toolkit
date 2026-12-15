/* The removed Python Snippets page: take away what it saved in this browser (prefix dsn.). */
(function () {
  try { Object.keys(localStorage).filter(k => k.indexOf('dsn.') === 0).forEach(k => localStorage.removeItem(k)); } catch (e) { /* storage blocked */ }
})();
