// /refresh: werkt ALLE vaste embeds van de bot tegelijk bij, zo snel mogelijk (alles parallel).
// Daarnaast: een verwijderd paneel-bericht wordt direct teruggezet (realtime, zonder wachten op een timer).
const { Events } = require('discord.js');
const config = require('./config');
const db = require('./db');
const panels = require('./panels');

// Elk paneel: key (data.json), naam, kanaal uit config (leeg = overslaan, tenzij het paneel al bestaat), updater
function jobs(client, guild, fallback) {
  const has = (key, channelKey) => !!(config.channels[channelKey] || db.data.panels[key]);
  const modactions = require('./modactions');
  const gangactions = require('./gangactions');
  return [
    ['ledenlijst', '📋 Ledenlijst', true, () => panels.refreshLedenlijst(client, guild, fallback)],
    ['status', '📝 Sollicitatie-status', has('status', 'status'), () => panels.updateStatusPanel(client, guild)],
    ['maxleden', '👥 Maximum aantal leden', !!config.channels.leadChat, () => panels.updateMaxPanel(client, guild)],
    ['porto', '📻 Porto', has('porto', 'porto'), () => panels.updatePortoPanel(client)],
    ['warns', '⚠️ Warns', has('warns', 'warns'), async () => {
      // 1) ontslagen leden eruit (warns + Warn-rollen), 2) verlopen warns weg, 3) ontbrekende Warn-rollen terug, 4) overzicht bijwerken
      await gangactions.purgeDismissedWarns(client, guild);
      await modactions.expireWarns(client);
      await Promise.all(db.getWarnedUsers().map((u) => modactions.syncWarnRoles(guild, u.userId, { onlyAdd: true, reason: 'Warn-rollen gesynchroniseerd (/refresh)' }).catch(() => {})));
      return panels.updateWarnPanel(client);
    }],
    ['blacklist', '🚫 Blacklist', has('blacklist', 'blacklist'), () => panels.updateBlacklistPanel(client)],
    ['afwezig', '🥀 Afwezigheid', has('afwezig', 'afwezigOverzicht'), () => panels.updateAfwezigPanel(client)],
    ['regels', '📜 Regels', has('regels', 'regels'), () => panels.postRegels(client)],
    ['gangregels', '📋 Gang-regels', has('gangregels', 'gangregels'), () => panels.postGangregels(client)],
    ['commands', '📚 Commands-overzicht', has('commands', 'commands'), () => panels.postOverzicht(client)],
    ['tickets', '🎫 Ticketpaneel + regels-accepteren', true, async () => { await require('./autopanels').run(client); const v = require('./verify'); if (v.CFG.channelId) await v.ensurePanel(client); }],
    ['polls', '🗳️ Kader-polls + overzicht', !!config.channels.leadPolls, () => require('./leadpoll').refreshAllPolls(client, guild)],
  ];
}

// Geeft [{ naam, status: 'ok'|'skip'|'fout', ms, note }] terug
async function refreshAll(client, guild, fallback = null) {
  panels.invalidatePanelCache(); // alles echt opnieuw naar Discord sturen, ook als de inhoud gelijk lijkt
  await panels.ensureMembers(guild).catch(() => {}); // 1x alle leden ophalen, daarna werkt alles vanuit de cache
  const list = jobs(client, guild, fallback);
  return Promise.all(list.map(async ([, naam, enabled, run]) => {
    if (!enabled) return { naam, status: 'skip', ms: 0, note: 'geen kanaal ingesteld' };
    const t0 = Date.now();
    try {
      const r = await run();
      return { naam, status: 'ok', ms: Date.now() - t0, note: r?.created ? 'opnieuw geplaatst' : '' };
    } catch (e) {
      return { naam, status: 'fout', ms: Date.now() - t0, note: e.message };
    }
  }));
}

// Realtime herstel: iemand verwijdert een paneel-bericht -> het komt meteen terug
let listeners = [];
function init(client) {
  const heal = (id) => {
    const key = Object.keys(db.data.panels).find((k) => db.data.panels[k]?.messageId === id);
    if (!key) return;
    panels.invalidatePanelCache(key);
    const guild = client.guilds.cache.get(config.guildId);
    if (!guild) return;
    const j = jobs(client, guild).find(([k]) => k === key || (key === 'verify' && k === 'tickets'));
    if (j) setTimeout(() => j[3]().catch((e) => console.error(`Paneel "${key}" terugzetten mislukt:`, e.message)), 300);
  };
  const del = (m) => heal(m.id);
  const bulk = (msgs) => { for (const id of msgs.keys()) heal(id); };
  client.on(Events.MessageDelete, del); client.on(Events.MessageBulkDelete, bulk);
  listeners = [[Events.MessageDelete, del], [Events.MessageBulkDelete, bulk]];
}
function destroy(client) { for (const [e, f] of listeners) client.removeListener(e, f); listeners = []; }
module.exports = { refreshAll, init, destroy };
