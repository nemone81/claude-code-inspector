// Chrome Companion store: tracks connected Chrome profiles (email, windows,
// tabs) from snapshots the extension pushes over the WebSocket, plus
// human-readable aliases and pending focus commands.
//
// Aliases live in ~/.chrome-companion/aliases.json ({ profileId: "name" })
// and are hot-reloaded on change.
//
// Links live next to them in links.json ({ deviceId: { profileId, email } }):
// they tie the opaque deviceId Claude in Chrome uses to the profile behind it.
// Extensions cannot read each other's storage, so the match goes through a tab:
// the caller opens a unique URL in one browser, and we see who has it.

const fs = require('fs');
const os = require('os');
const path = require('path');

const ALIAS_DIR = path.join(os.homedir(), '.chrome-companion');
const ALIAS_FILE = path.join(ALIAS_DIR, 'aliases.json');
const LINK_FILE = path.join(ALIAS_DIR, 'links.json');
const MIN_MARKER_LENGTH = 8;
const LINK_WAIT_MS = 5000; // snapshots are debounced by 500ms in the extension
const STALE_TIMEOUT_MS = 120_000;
const FOCUS_TIMEOUT_MS = 45_000;

class CompanionStore {
  constructor({ aliasFile = ALIAS_FILE, linkFile = path.join(path.dirname(aliasFile), 'links.json'), staleTimeoutMs = STALE_TIMEOUT_MS } = {}) {
    this.aliasFile = aliasFile;
    this.linkFile = linkFile;
    this.staleTimeoutMs = staleTimeoutMs;
    this.browsers = new Map();       // profileId → { snapshot, lastSeen }
    this.pendingFocus = new Map();   // profileId → { resolve, timer }
    this.aliases = {};
    this._initAliases();
  }

  _initAliases() {
    try {
      fs.mkdirSync(path.dirname(this.aliasFile), { recursive: true });
      if (!fs.existsSync(this.aliasFile)) fs.writeFileSync(this.aliasFile, '{}', 'utf8');
    } catch { /* non-fatal */ }
    this._loadAliases();
    try {
      fs.watch(this.aliasFile, { persistent: false }, () => this._loadAliases());
    } catch { /* non-fatal */ }
  }

  _loadAliases() {
    try {
      this.aliases = JSON.parse(fs.readFileSync(this.aliasFile, 'utf8'));
    } catch {
      this.aliases = {};
    }
  }

  alias(profileId) {
    return this.aliases[profileId] || null;
  }

  upsert(profileId, snapshot) {
    this.browsers.set(profileId, { snapshot, lastSeen: Date.now() });
  }

  // Lightweight keepalive: refresh lastSeen without a new snapshot.
  touch(profileId) {
    const entry = this.browsers.get(profileId);
    if (entry) entry.lastSeen = Date.now();
  }

  remove(profileId) {
    this.browsers.delete(profileId);
  }

  prune() {
    const now = Date.now();
    for (const [id, entry] of this.browsers) {
      if (now - entry.lastSeen > this.staleTimeoutMs) this.browsers.delete(id);
    }
  }

  list() {
    this.prune();
    return [...this.browsers.entries()].map(([id, entry]) => ({
      id,
      alias: this.alias(id),
      email: entry.snapshot.email || '',
      claudeDeviceIds: this.deviceIdsOf(id),
      windowCount: entry.snapshot.windows?.length || 0,
      tabCount: entry.snapshot.tabs?.length || 0,
      sampleTabs: sampleTabs(entry.snapshot.tabs, 5),
      lastSeen: new Date(entry.lastSeen).toISOString(),
    }));
  }

  find(q) {
    this.prune();
    const ql = String(q).toLowerCase();
    const matches = [];
    for (const [id, entry] of this.browsers) {
      const matched = (entry.snapshot.tabs || []).filter((t) =>
        (t.url && t.url.toLowerCase().includes(ql)) ||
        (t.title && t.title.toLowerCase().includes(ql))
      );
      if (matched.length) {
        matches.push({
          id,
          alias: this.alias(id),
          email: entry.snapshot.email || '',
          matchedTabs: matched.map((t) => ({ title: t.title, url: t.url, windowId: t.windowId })),
        });
      }
    }
    return matches;
  }

  // ── Claude in Chrome deviceId → profile ──
  _readLinks() {
    try {
      const links = JSON.parse(fs.readFileSync(this.linkFile, 'utf8'));
      return links && typeof links === 'object' && !Array.isArray(links) ? links : {};
    } catch {
      return {};
    }
  }

  deviceIdsOf(profileId) {
    return Object.entries(this._readLinks())
      .filter(([, link]) => link?.profileId === profileId)
      .map(([deviceId]) => deviceId);
  }

  // Every known link, connected or not: a browser stays recognisable even
  // while its extension is asleep.
  links() {
    this.prune();
    return Object.entries(this._readLinks()).map(([deviceId, link]) => ({
      deviceId,
      profileId: link.profileId,
      alias: this.alias(link.profileId),
      email: link.email || '',
      connected: this.browsers.has(link.profileId),
    }));
  }

  // Links deviceId to the only profile showing a tab whose URL has the marker.
  async link(deviceId, marker, { waitMs = LINK_WAIT_MS, pollMs = 250 } = {}) {
    if (!deviceId || typeof deviceId !== 'string') return { success: false, error: 'missing deviceId' };
    if (typeof marker !== 'string' || marker.length < MIN_MARKER_LENGTH) {
      return { success: false, error: `the marker must be at least ${MIN_MARKER_LENGTH} characters` };
    }
    const needle = marker.toLowerCase();
    const deadline = Date.now() + waitMs;
    for (;;) {
      this.prune();
      const owners = [...this.browsers].filter(([, entry]) =>
        (entry.snapshot.tabs || []).some((t) => t.url && t.url.toLowerCase().includes(needle)));
      if (owners.length > 1) {
        return { success: false, error: 'more than one profile has a tab with this marker: use a new one' };
      }
      if (owners.length === 1) {
        const [profileId, { snapshot }] = owners[0];
        const links = this._readLinks();
        links[deviceId] = { profileId, email: snapshot.email || '' };
        fs.mkdirSync(path.dirname(this.linkFile), { recursive: true });
        fs.writeFileSync(this.linkFile, JSON.stringify(links, null, 2), { mode: 0o600 });
        return { success: true, deviceId, profileId, alias: this.alias(profileId), email: snapshot.email || '' };
      }
      if (Date.now() >= deadline) {
        return {
          success: false,
          error: 'no connected profile has a tab with this marker: the Inspector extension is probably ' +
            'not installed, or has no token, in that browser',
        };
      }
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
  }

  has(profileId) {
    this.prune();
    return this.browsers.has(profileId);
  }

  // Focus round-trip: awaitFocus() resolves when resolveFocus() is called
  // with the extension's ack, or with a timeout error.
  awaitFocus(profileId, timeoutMs = FOCUS_TIMEOUT_MS) {
    // A newer request supersedes a pending one for the same profile.
    this.resolveFocus(profileId, { success: false, error: 'superseded by a newer focus request' });
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendingFocus.delete(profileId);
        resolve({ success: false, error: `Timeout: the extension did not respond within ${timeoutMs / 1000}s` });
      }, timeoutMs);
      this.pendingFocus.set(profileId, { resolve, timer });
    });
  }

  resolveFocus(profileId, result) {
    const entry = this.pendingFocus.get(profileId);
    if (!entry) return false;
    clearTimeout(entry.timer);
    this.pendingFocus.delete(profileId);
    entry.resolve(result);
    return true;
  }
}

function sampleTabs(tabs, max) {
  if (!tabs || !tabs.length) return [];
  const active = tabs.filter((t) => t.active);
  const rest = tabs.filter((t) => !t.active);
  return [...active, ...rest].slice(0, max).map((t) => ({ title: t.title, url: t.url }));
}

module.exports = { CompanionStore, sampleTabs, ALIAS_FILE, LINK_FILE, STALE_TIMEOUT_MS };
