const { test } = require('node:test');
const assert = require('node:assert');
const { badgeLabel, badgeColor } = require('../../extension/lib/profile-badge');

test('the alias wins over the email', () => {
  assert.equal(badgeLabel({ alias: 'Casa', email: 'mario@acme.test' }), 'CASA');
});

test('company addresses use the domain, public mail the user name', () => {
  assert.equal(badgeLabel({ email: 'mario@acme.test' }), 'ACME');
  assert.equal(badgeLabel({ email: 'mario.rossi@gmail.com' }), 'MARI');
});

test('labels fit the badge and drop punctuation', () => {
  assert.equal(badgeLabel({ alias: 'my-studio' }), 'MYST');
  assert.equal(badgeLabel({ alias: 'è già' }), 'ÈGIÀ');
});

test('a profile with no Google account has no label', () => {
  assert.equal(badgeLabel({ alias: null, email: '' }), '');
  assert.equal(badgeLabel(), '');
});

test('the colour is stable for a profile', () => {
  assert.equal(badgeColor({ email: 'a@b.test' }), badgeColor({ email: 'a@b.test' }));
  assert.match(badgeColor({}), /^#[0-9A-F]{6}$/);
});
