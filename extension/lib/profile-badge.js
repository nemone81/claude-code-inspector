// Short label for the toolbar badge, so each Chrome profile is recognisable at
// a glance. Pure logic: loaded by the service worker (importScripts) and by
// the Node tests.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ProfileBadge = factory();
})(typeof self !== 'undefined' ? self : this, () => {
  const MAX_CHARS = 4; // Chrome truncates longer badges
  const PUBLIC_MAIL = ['gmail', 'googlemail', 'outlook', 'hotmail', 'live', 'yahoo', 'icloud', 'me', 'libero'];
  const COLORS = ['#1A73E8', '#188038', '#9334E6', '#B3261E', '#A05A00', '#00796B'];

  // The alias wins. Otherwise a company address is best told apart by its
  // domain, a public-mail one by the name before the @.
  function badgeLabel({ alias, email } = {}) {
    let source = (alias || '').trim();
    if (!source && email) {
      const [user, domain = ''] = email.split('@');
      const company = domain.split('.')[0];
      source = !company || PUBLIC_MAIL.includes(company.toLowerCase()) ? user : company;
    }
    const chars = source.replace(/[^\p{L}\p{N}]/gu, '').toUpperCase();
    return [...chars].slice(0, MAX_CHARS).join('');
  }

  // Same profile, same colour, with nothing to store.
  function badgeColor({ alias, email } = {}) {
    let hash = 0;
    for (const c of email || alias || '') hash = (hash * 31 + c.codePointAt(0)) >>> 0;
    return COLORS[hash % COLORS.length];
  }

  return { badgeLabel, badgeColor };
});
