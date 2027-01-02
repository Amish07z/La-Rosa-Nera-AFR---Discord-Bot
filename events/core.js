const { Events, ActivityType, AuditLogEvent } = require('discord.js');
const { stijl, veld, citaat, avatar } = require('../stijl');
const config = require('../config');
const { register } = require('../loader');
const { canUseCommand, requiredText, embed, E, sendToChannel, dm, canManageRole, isDismissedMember } = require('../utils');
const { clearWarnsOnDismissal, purgeDismissedWarns } = require('../gangactions');
const db = require('../db');
const { updateBlacklistPanel, buildWelkom, updateAfwezigPanel, updatePortoPanel, scheduleLedenlijst, isLedenRole } = require('../panels');
const { handleMessage } = require('../prefix');

let listeners = [];
function on(client, event, fn) { (event === Events.ClientReady ? client.once(event, fn) : client.on(event, fn)); listeners.push([event, fn]); }
function init(client) {
on(client, Events.ClientReady, async (c) => {
  console.log(`✅ Ingelogd als ${c.user.tag}`);
  c.user.setActivity(config.serverName, { type: ActivityType.Watching });
  try {
    // Eenmalig automatisch resetten: wist oude rechten-instellingen (Serverinstellingen > Integraties) die commands voor Inwoners verbergen.
    const firstReset = !db.data.commandsVisibleReset;
    const n = await register(client.commands, { reset: !!config.resetCommands || firstReset });
    if (firstReset) { db.data.commandsVisibleReset = true; db.save(); console.log('✅ Commands eenmalig gereset: nu zichtbaar voor iedereen.'); }
    console.log(`✅ ${n} slash commands geregistreerd.`);
  } catch (e) {
    console.error('❌ Registreren van commands mislukt (klopt CLIENT_ID/GUILD_ID? Is de bot in de server?):', e.message);
  }

  // Afwezigheid-overzicht: plaatst/herstelt het bericht in het non-actief-kanaal (zonder commando)
  updateAfwezigPanel(c).catch((e) => console.error('Afwezig-overzicht plaatsen mislukt:', e.message));
  // Warn- en blacklist-overzicht (1 embed per kanaal): bestaande warns/blacklists meteen plaatsen, Warn 1/2-rollen synchroniseren, oude losse embeds opruimen
  require('../modactions').startup(c).catch((e) => console.error('Warn/blacklist-overzicht opstarten mislukt:', e.message));
  // Open drugs-/wapentickets ook zichtbaar maken voor het Drugs Team / Munitie Team
  require('../commands/tickets').syncTeamAccess(c).catch((e) => console.error('Teamtoegang tickets mislukt:', e.message));
  // Porto-bericht ook meteen bijwerken
  updatePortoPanel(c).catch((e) => console.error('Porto-paneel bijwerken mislukt:', e.message));

  // Afwezigheid automatisch laten aflopen: de dag NA de einddatum ("tot") wordt iemand weer aanwezig (Actief erbij, Non-actief eraf)
  const parseNL = (t) => { const m = /^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{4})$/.exec(String(t).trim()); return m ? Date.UTC(+m[3], +m[2] - 1, +m[1]) : null; };
  const todayAms = () => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Amsterdam', day: 'numeric', month: 'numeric', year: 'numeric' }).formatToParts(new Date()).map((x) => [x.type, +x.value])); return Date.UTC(p.year, p.month - 1, p.day); };
  let expiringAbsent = false;
  const expireAbsent = async () => {
    if (expiringAbsent) return; expiringAbsent = true;
    try {
      const today = todayAms();
      const done = db.getAbsent().filter((a) => { const t = parseNL(a.tot); return t !== null && t < today; });
      if (!done.length) return;
      const g = c.guilds.cache.get(config.guildId);
      for (const a of done) {
        db.removeAbsent(a.userId);
        const m = g ? await g.members.fetch(a.userId).catch(() => null) : null;
        if (m) {
          if (config.actiefRoleId) await m.roles.add(config.actiefRoleId, 'Afwezigheid verlopen').catch(() => {});
          if (config.nonActiefRoleId) await m.roles.remove(config.nonActiefRoleId, 'Afwezigheid verlopen').catch(() => {});
          dm(m.user, embed('✅ Je afwezigheid is verlopen', `Je afwezigheid tot **${a.tot}** is afgelopen. Je staat weer als **actief** en bent weer aanwezig.\nBen je nog niet terug? Meld je opnieuw afwezig in het afwezig-kanaal.`, config.logColor));
        }
        sendToChannel(c, 'logs', { embeds: [embed('✅ Afwezigheid verlopen', `<@${a.userId}> was afwezig tot **${a.tot}** en is automatisch weer aanwezig gezet.`, config.logColor)] });
      }
      await updateAfwezigPanel(c).catch((e) => console.error('Afwezig-overzicht bijwerken mislukt:', e.message));
    } finally { expiringAbsent = false; }
  };
  // Goedgekeurde afwezigen horen de Non-actief-rol te hebben (ook als de bot offline was of de rol handmatig is weggehaald)
  const syncAbsentRoles = async () => {
    if (!config.nonActiefRoleId) return;
    const g = c.guilds.cache.get(config.guildId);
    if (!g) return;
    for (const a of db.getAbsent().filter((x) => x.status !== 'pending')) {
      const m = g.members.cache.get(a.userId) || await g.members.fetch(a.userId).catch(() => null);
      if (m && !m.roles.cache.has(config.nonActiefRoleId)) await m.roles.add(config.nonActiefRoleId, 'Goedgekeurde afwezigheid: Non-actief-rol hersteld').catch(() => {});
    }
  };
  expireAbsent().then(syncAbsentRoles).catch((e) => console.error('Afwezig-rollen synchroniseren mislukt:', e.message));
  setInterval(expireAbsent, 30 * 1000);

  // Warns verlopen automatisch na de ingestelde termijn; rollen en het warn-overzicht worden direct gesynchroniseerd.
  // Elke 30 seconden: warns van ontslagen leden (ook handmatig ontslagen) automatisch uit het overzicht halen
  setInterval(() => purgeDismissedWarns(c, c.guilds.cache.get(config.guildId)).catch(() => {}), 30 * 1000);
  const expireWarns = () => require('../modactions').expireWarns(c).catch((e) => console.error('Warns laten verlopen mislukt:', e.message));
  expireWarns();
  setInterval(expireWarns, 10 * 1000);

  // Tijdelijke blacklists (/blacklist met duur) laten verlopen
  const expire = async () => {
    const expired = db.takeExpiredBlacklist();
    // Lijst bijwerken als er iets verliep, of als er tijdelijke blacklists staan (resterende tijd loopt af)
    if (expired.length) updateBlacklistPanel(c).catch(() => {});
    for (const id of expired) {
      if (config.blacklistRoleId) {
        const m = await c.guilds.cache.get(config.guildId)?.members.fetch(id).catch(() => null);
        if (m) await m.roles.remove(config.blacklistRoleId, 'Blacklist verlopen').catch(() => {});
      }
      const u = await c.users.fetch(id).catch(() => null);
      if (u && !u.bot) dm(u, embed('✅ Je blacklist is verlopen', `**Server:** ${config.serverName}\n\nJe staat niet meer op de blacklist. Je kunt weer tickets openen en solliciteren.`, config.logColor));
      sendToChannel(c, 'logs', { embeds: [embed('✅ Blacklist verlopen', `<@${id}> staat niet meer op de blacklist.`, config.logColor)] });
    }
  };
  expire();
  setInterval(expire, 5 * 1000); // elke 5s: verloopt een blacklist, dan direct bijwerken
  setInterval(() => { if (db.getBlacklist().some((b) => b.until)) updateBlacklistPanel(c).catch(() => {}); }, 60 * 1000); // resterende tijd elke minuut verversen

  // Ledenlijst/status meteen bijwerken bij opstarten (rollen kunnen veranderd zijn terwijl de bot uit stond) + vangnet elke 15 min
  const guild = c.guilds.cache.get(config.guildId);
  if (guild) {
    scheduleLedenlijst(c, guild, 5000);
    setInterval(() => scheduleLedenlijst(c, guild, 0), 15 * 60 * 1000);
  }
});

// Nieuwe member: welkom-embed (Inwoner-rol volgt na het accepteren van de regels)
on(client, Events.GuildMemberAdd, async (member) => {
  if (member.guild.id !== config.guildId) return;

  // Inwoner-rol wordt NIET meer automatisch gegeven: dat gebeurt pas na de knop in het regels-kanaal (verify.js)

  // Eerder ontslagen en niet opnieuw aangenomen? Dan krijgt hij na terugkomst automatisch weer de Ontslagen ganglid-rol
  // (Discord wist alle rollen als iemand de server verlaat).
  try {
    const d = db.getDismissal(member.id);
    const h = db.getHired(member.id);
    const rol = config.ontslagenRoleId ? member.guild.roles.cache.get(config.ontslagenRoleId) : null;
    if (d && rol && !member.user.bot && !(h && h.date > d.date) && !member.roles.cache.has(rol.id)) {
      if (!canManageRole(member.guild, rol)) console.error('Ontslagen-rol herstellen mislukt: bot-rol staat niet boven de Ontslagen ganglid-rol.');
      else {
        await member.roles.add(rol, 'Eerder ontslagen: Ontslagen ganglid-rol hersteld na terugkomst');
        sendToChannel(client, 'logs', { embeds: [embed('🥀 Ontslagen lid teruggekeerd', `${member} (\`${member.user.username}\`) is terug in de server en heeft automatisch weer de <@&${rol.id}>-rol gekregen.\n**Ontslagen op:** <t:${Math.floor(d.date / 1000)}:F>\n**Reden destijds:** ${d.reason || 'onbekend'}`, config.darkColor)] });
      }
    }
  } catch (err) { console.error('Ontslagen-rol herstellen mislukt:', err.message); }

  // Nog actief op de blacklist (niet verlopen)? Dan de Blacklist-rol terug.
  try {
    const rol = config.blacklistRoleId ? member.guild.roles.cache.get(config.blacklistRoleId) : null;
    if (rol && !member.user.bot && db.isBlacklisted(member.id)) {
      if (!canManageRole(member.guild, rol)) console.error('Blacklist-rol herstellen mislukt: bot-rol staat niet boven de Blacklist-rol.');
      else {
        await member.roles.add(rol, 'Blacklist: rol hersteld na terugkomst');
        const b = db.data.blacklist[member.id];
        sendToChannel(client, 'logs', { embeds: [embed('⛔ Geblackliste speler teruggekeerd', `${member} (\`${member.user.username}\`) is terug in de server en heeft automatisch weer de <@&${rol.id}>-rol gekregen.\n**Reden:** ${b.reason || 'onbekend'}`, config.darkColor)] });
      }
    }
  } catch (err) { console.error('Blacklist-rol herstellen mislukt:', err.message); }

  // Nog actieve warns? Dan de Warn-rollen terug (ontslagen leden krijgen die niet).
  try {
    if (!member.user.bot && db.getWarns(member.id).length) {
      await require('../modactions').syncWarnRoles(member.guild, member.id, { onlyAdd: true, reason: 'Actieve warn: rol hersteld na terugkomst' });
    }
  } catch (err) { console.error('Warn-rollen herstellen mislukt:', err.message); }

  try {
    if (!config.channels.welkom) return;
    const ch = await client.channels.fetch(config.channels.welkom).catch(() => null);
    if (ch) await ch.send({ embeds: [buildWelkom(member)] });
  } catch (err) { console.error('Welkom-bericht mislukt:', err.message); }
});

// Lid verlaat de server: afwezigheid wissen zodat het overzicht klopt
on(client, Events.GuildMemberRemove, (member) => {
  if (member.guild.id !== config.guildId) return;
  if (db.removeAbsent(member.id)) updateAfwezigPanel(client).catch(() => {});
});

// ===== Realtime panelen: ledenlijst + sollicitatie-status werken zichzelf bij (geen /refresh nodig) =====
// Rol erbij/eraf (ook handmatig in Discord), lid vertrekt, of een rang-rol wordt hernoemd/verwijderd.
on(client, Events.GuildMemberUpdate, (oldM, newM) => {
  if (newM.guild.id !== config.guildId) return;
  if (oldM.partial) return scheduleLedenlijst(client, newM.guild); // oude rollen onbekend: voor de zekerheid bijwerken
  const a = [...oldM.roles.cache.keys()].filter(isLedenRole).sort().join();
  const b = [...newM.roles.cache.keys()].filter(isLedenRole).sort().join();
  if (a !== b || oldM.nickname !== newM.nickname || oldM.user?.username !== newM.user?.username) scheduleLedenlijst(client, newM.guild); // ook bij naamwijziging (sortering/weergave)
});
on(client, Events.GuildMemberRemove, (member) => {
  if (member.guild.id !== config.guildId) return;
  scheduleLedenlijst(client, member.guild);
});

// Ontslagen (via /ontslagen, automatische kick, of handmatig: gangrollen weg / Ontslagen-rol erbij): warns EN Warn-rollen direct weg
// en het warn-overzicht bijwerken. Werkt op de NIEUWE rollen van het lid (niet afhankelijk van de oude), dus ook als de oude gegevens ontbreken.
// Kleine vertraging zodat /ontslagen en de automatische kick eerst hun eigen melding (met aantal gewiste warns) kunnen doen.
const dismissTimers = new Map();
on(client, Events.GuildMemberUpdate, (oldM, newM) => {
  if (newM.guild.id !== config.guildId) return;
  const warnRoleIds = Object.values(config.warnRoleIds || {}).filter(Boolean);
  const last = Math.max(0, ...db.getWarns(newM.id).map((w) => Number(w.date) || 0));
  if (!isDismissedMember(newM, last)) return;
  if (!db.getWarns(newM.id).length && !warnRoleIds.some((id) => newM.roles.cache.has(id))) return; // niets op te schonen
  clearTimeout(dismissTimers.get(newM.id));
  dismissTimers.set(newM.id, setTimeout(() => {
    dismissTimers.delete(newM.id);
    clearWarnsOnDismissal(client, newM.guild, newM.id, 'Ontslagen (rollen): warns en Warn-rollen gewist').catch((e) => console.error('Warns wissen na rolwijziging mislukt:', e.message));
  }, 1200));
});

// Gangmember verlaat de Discord: automatisch een ontslagen-embed (reden: Discord verlaten)
// Na /ontslagen zijn de gang-rollen al weg, dus dan komt hier geen dubbele melding.
on(client, Events.GuildMemberRemove, async (member) => {
  if (member.guild.id !== config.guildId) return;
  const gangIds = [config.gangRoleId, config.leadRoleId, ...config.ranks.map((r) => r.id)].filter(Boolean);
  const roles = [...member.roles.cache.values()].filter((r) => gangIds.includes(r.id));
  // Had hij alleen de Ontslagen-rol en staat hij (bijv. handmatig gegeven) nog niet in de ontslaghistorie? Dan alsnog vastleggen, zodat hij bij terugkomst de rol terugkrijgt.
  if (!roles.length) {
    if (config.ontslagenRoleId && member.roles.cache.has(config.ontslagenRoleId)) {
      if (!db.getDismissal(member.id)) db.setDismissal(member.id, { date: Date.now(), by: client.user.id, reason: 'Onbekend (Ontslagen-rol zonder ontslag-registratie)', previousRank: 'onbekend' });
      // Al ontslagen (rollen eerder handmatig weggehaald): warns alsnog uit het overzicht halen
      await clearWarnsOnDismissal(client, member.guild, member.id, 'Gang verlaten: warns gewist').catch((e) => console.error('Warns wissen na vertrek mislukt:', e.message));
    }
    return;
  }
  const rank = [...config.ranks].reverse().find((r) => member.roles.cache.has(r.id));
  // Discord verlaten = ontslag: vastleggen in de ontslaghistorie en warns uit het warn-overzicht halen
  db.setDismissal(member.id, { date: Date.now(), by: client.user.id, reason: 'Discord verlaten', previousRank: rank ? rank.name : 'geen' });
  await clearWarnsOnDismissal(client, member.guild, member.id, 'Gang verlaten: warns gewist').catch((e) => console.error('Warns wissen na vertrek mislukt:', e.message));
  const e = stijl(embed('❌ Ontslagen', `<@${member.id}> hoort niet meer bij de familie.`, config.color), 'ontslagen', { thumb: avatar(member.user) })
    .addFields(veld('Lid', `<@${member.id}> (\`${member.user?.username || member.id}\`)`), veld('Was', `\`${rank ? rank.name : 'geen'}\``), veld('Ontslagen door', 'Automatisch (bot)'), citaat('Reden', 'Discord verlaten'));
  sendToChannel(client, 'ontslagen', { embeds: [e] });
});
// Lid verlaat de server: melding in het leave-kanaal (config.channels.leave)
// Is het lid door moderatie verwijderd (ban/kick)? Geeft de tekst voor het leave-embed, of null bij zelf vertrekken.
async function removalReason(member) {
  const since = Date.now() - 15000;
  await new Promise((r) => setTimeout(r, 2500)); // het audit log loopt iets achter
  for (const [type, label] of [[AuditLogEvent.MemberBanAdd, '🔨 Gebanned'], [AuditLogEvent.MemberKick, '👢 Gekickt']]) {
    const log = await member.guild.fetchAuditLogs({ type, limit: 10 }).catch(() => null);
    const entry = log?.entries.find((x) => x.targetId === member.id && x.createdTimestamp >= since);
    if (!entry) continue;
    const by = entry.executorId ? ` door <@${entry.executorId}>` : '';
    return `${label}${by}\n**Reden:** ${entry.reason || 'geen reden opgegeven'}`.slice(0, 1024);
  }
  return null;
}
on(client, Events.GuildMemberRemove, async (member) => {
  if (member.guild.id !== config.guildId || !config.channels.leave) return;
  const moderatie = await removalReason(member);
  const u = member.user;
  const rank = [...config.ranks].reverse().find((r) => member.roles?.cache?.has(r.id));
  const e = embed('🥀 Een roos is verwelkt', `${u} (\`${u.username}\`) heeft **La Rosa Nera** verlaten.`, config.darkColor)
    .setThumbnail(u.displayAvatarURL({ size: 256 }))
    .addFields(
      { name: '📊 Totaal aantal leden', value: String(member.guild.memberCount), inline: true },
      { name: '📅 Datum', value: new Date().toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Amsterdam' }), inline: true },
      ...(rank ? [{ name: 'Laatste rang', value: `${rank.emoji} ${rank.name}`, inline: true }] : []),
      ...(moderatie ? [{ name: '🚨 Verwijderd door moderatie', value: moderatie }] : []),
    );
  sendToChannel(client, 'leave', { embeds: [e] });
});
on(client, Events.GuildRoleUpdate, (oldR, newR) => {
  // Naam of positie veranderd (positie bepaalt wie het label "Kader" krijgt): lijst direct bijwerken
  if (newR.guild.id === config.guildId && (isLedenRole(newR.id) || oldR.position !== newR.position) && (oldR.name !== newR.name || oldR.position !== newR.position)) scheduleLedenlijst(client, newR.guild);
});
on(client, Events.GuildRoleDelete, (role) => {
  if (role.guild.id === config.guildId && isLedenRole(role.id)) scheduleLedenlijst(client, role.guild);
});

on(client, Events.MessageCreate, (message) => handleMessage(message, client));

on(client, Events.InteractionCreate, async (i) => {
  try {
    if (!i.inGuild()) return;
    if (i.isAutocomplete()) {
      const c = client.commands.get(i.commandName);
      if (c?.autocomplete) await c.autocomplete(i);
      return;
    }
    if (i.isChatInputCommand()) {
      const cmd = client.commands.get(i.commandName);
      if (!cmd) return;
      if (!canUseCommand(i.member, cmd.data.name, cmd.level)) {
        return i.reply({ embeds: [embed('⛔ Geen toegang', `Je hebt geen permissie om \`/${i.commandName}\` te gebruiken.\nVereist: ${requiredText(cmd.data.name, cmd.level)}.`)], flags: E });
      }
      return await cmd.execute(i, client);
    }
    if (i.isButton() || i.isStringSelectMenu() || i.isUserSelectMenu() || i.isModalSubmit()) {
      const h = client.components.find((c) => c.match(i.customId));
      if (h) return await h.execute(i, client);
    }
  } catch (err) {
    console.error(err);
    const msg = { content: '❌ Er ging iets mis bij het uitvoeren hiervan. Check de console.', flags: E };
    if (i.replied || i.deferred) i.followUp(msg).catch(() => {});
    else i.reply(msg).catch(() => {});
  }
});

}
function destroy(client) { for (const [event, fn] of listeners) client.removeListener(event, fn); listeners = []; }
module.exports = { init, destroy };
