// Plaatst en onderhoudt automatisch alle vaste embeds in hun kanalen (geen /regels, /commands, /ticketpanel, /status nodig).
// - Bij het opstarten: ontbreekt een paneel, dan wordt het geplaatst; is de tekst veranderd (bijv. na een update), dan wordt het bewerkt.
// - Elke 10 minuten: controle of de berichten er nog zijn. Is er een verwijderd, dan komt het vanzelf terug.
// - Porto, ledenlijst, status, afwezig, warns en blacklist werken zichzelf al realtime bij (zie events/core.js en panels.js).
const crypto = require('crypto');
const { Events } = require('discord.js');
const config = require('./config');
const db = require('./db');
const panels = require('./panels');
const { panelPayload } = require('./commands/tickets');

// Hash zonder tijdstempels, zodat het bericht alleen bewerkt wordt als de inhoud echt verandert (geen "(bewerkt)" bij elke start)
const hashOf = (payload) => crypto.createHash('sha1')
  .update(JSON.stringify(payload, (k, v) => (k === 'timestamp' ? undefined : v))).digest('hex').slice(0, 12);

async function ensure(client, key, channelId, adopt, payload) {
  if (!channelId) return; // geen kanaal ingesteld: overslaan
  const want = await panels.getChannel(client, channelId);
  if (!want) { console.warn(`⚠️ Autopaneel "${key}": kanaal ${channelId} niet gevonden of geen toegang.`); return; }
  const hash = hashOf(payload);
  db.data.panelHashes = db.data.panelHashes || {};
  const ref = db.data.panels[key];
  if (ref && ref.channelId === want.id && db.data.panelHashes[key] === hash) {
    const still = await want.messages.fetch({ message: ref.messageId, force: true }).catch(() => null);
    if (still) return; // staat er nog en is up-to-date
  }
  const res = await panels.upsertPanel(client, key, { want, adopt }, payload);
  if (res) {
    db.data.panelHashes[key] = hash; db.save();
    console.log(`✅ Paneel "${key}" ${res.created ? 'geplaatst' : 'bijgewerkt'} in <#${want.id}>.`);
  }
}

async function run(client) {
  const guild = client.guilds.cache.get(config.guildId);
  await panels.removeOldGangregels(client).catch(() => {});
  // Waarschuwing teveel leden (deze ronde draait elke 10 min, de waarschuwing zelf max. 1x per 24 uur)
  if (guild) await panels.updateMaxPanel(client, guild).catch((e) => console.error('❌ Ledenwaarschuwing mislukt:', e.message));
  const jobs = [
    ['regels', config.channels.regels, (m) => m.embeds.some((e) => /Nera Regels|Onderwereld Regels/i.test(e.title || '')), () => ({ embeds: panels.buildRegels() })],
    ['commands', config.channels.commands, (m) => m.embeds.some((e) => /Bot Commands Overzicht/i.test(e.title || '')), () => ({ embeds: [panels.buildOverzicht(client)] })],
    ['tickets', config.channels.tickets, (m) => m.embeds.some((e) => /Tickets/i.test(e.title || '')) && m.components?.length > 0, () => panelPayload()],
  ];
  for (const [key, ch, adopt, build] of jobs) {
    try { await ensure(client, key, ch, adopt, build()); } catch (e) { console.error(`❌ Autopaneel "${key}" mislukt:`, e.message); }
  }
  // Sollicitatie-status: meteen plaatsen (daarna houdt scheduleLedenlijst hem realtime bij bij elke rol-wijziging)
  if (guild && config.channels.status && !db.data.panels.status) {
    await panels.updateStatusPanel(client, guild).catch((e) => console.error('❌ Autopaneel "status" mislukt:', e.message));
  }
}

function init(client) {
  client.once(Events.ClientReady, () => {
    setTimeout(() => run(client).catch(() => {}), 8000);
    setInterval(() => run(client).catch(() => {}), 10 * 60 * 1000);
  });
}
module.exports = { init, run };
