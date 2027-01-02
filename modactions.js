// Gedeelde warn- en blacklist-acties: gebruikt door de slash-commands (commands/moderation.js) én de knoppen onder de overzicht-embeds (commands/modpanels.js).
// Elke actie werkt ook meteen het overzicht-embed bij en (bij warns) de Warn 1 / Warn 2-rollen.
const { stijl, metBanner, veld, citaat, avatar } = require('./stijl');
const config = require('./config');
const db = require('./db');
const { embed, dm, outranks, canManageRole, logAction, sendToChannel, isDismissedMember } = require('./utils');
const { updateWarnPanel, updateBlacklistPanel } = require('./panels');
const { applyWarnConsequence, restoreRank, purgeDismissedWarns } = require('./gangactions');

// ---------- Warn-rollen (config.warnRoleIds: { 1: rolId, 2: rolId }) ----------
// Zet de rollen precies gelijk aan de actieve warns van deze speler: warn 1 -> Warn 1-rol, warn 2 -> Warn 2-rol.
// onlyAdd = rollen alleen toevoegen, nooit weghalen (gebruikt bij het opstarten).
async function syncWarnRoles(guild, userId, { onlyAdd = false, reason = 'Warn-rollen bijgewerkt' } = {}) {
  const map = config.warnRoleIds || {};
  const member = guild.members.cache.get(userId) || await guild.members.fetch(userId).catch(() => null);
  if (!member) return { ok: true, absent: true }; // niet (meer) in de server: niets te doen
  // Ontslagen leden krijgen nooit Warn-rollen (en raken ze kwijt): hun warns horen niet meer in het overzicht
  const dismissed = isDismissedMember(member, Math.max(0, ...db.getWarns(userId).map((w) => Number(w.date) || 0)));
  const have = new Set(dismissed ? [] : db.getWarns(userId).map((w) => w.nummer));
  let ok = true, changed = false;
  for (const [n, roleId] of Object.entries(map)) {
    if (!roleId) continue;
    const role = guild.roles.cache.get(roleId) || await guild.roles.fetch(roleId).catch(() => null);
    if (!role || !canManageRole(guild, role)) { ok = false; continue; }
    const want = have.has(Number(n));
    const has = member.roles.cache.has(roleId);
    try {
      if (want && !has) { await member.roles.add(role, reason); changed = true; }
      else if (!want && has && !onlyAdd) { await member.roles.remove(role, reason); changed = true; }
    } catch { ok = false; }
  }
  return { ok, changed, dismissed };
}
const ROLE_NOTE = '\n⚠️ *De Warn-rol kon niet worden bijgewerkt (zet de bot-rol boven de Warn 1/2-rollen en geef hem *Rollen beheren*).*';
const lowestFreeWarn = (userId) => { const used = new Set(db.getWarns(userId).map((w) => w.nummer)); for (let n = 1; n <= config.maxWarns; n++) if (!used.has(n)) return n; return null; };

// ---------- Warn geven ----------
// Geeft { error } of { embed, w, total, note }. i = interaction van de uitvoerder (command, knop of modal).
async function doWarn(i, client, { user, nummer, reden }) {
  if (user.bot) return { error: 'Je kunt geen bots warnen.' };
  if (!Number.isInteger(nummer) || nummer < 1 || nummer > config.maxWarns) return { error: `Het warn-nummer moet 1 t/m ${config.maxWarns} zijn.` };
  const member = await i.guild.members.fetch(user.id).catch(() => null);
  if (!outranks(i, member)) return { error: 'Je kunt iemand met een gelijke of hogere rol niet warnen.' };
  if (db.getWarn(user.id, nummer)) return { error: `${user} heeft al **warn ${nummer}**. Gebruik /warns om ze te bekijken of trek er een in.` };

  const w = db.addWarn({ userId: user.id, modId: i.user.id, reason: reden, nummer, tag: user.username });
  const total = db.getWarns(user.id).length;
  const roles = await syncWarnRoles(i.guild, user.id, { reason: `Warn ${nummer} door ${i.user.tag}` });
  const dmOk = await dm(user, stijl(embed('⚠️ Je hebt een waarschuwing ontvangen', null, config.color), 'warn', { thumb: avatar(user) })
    .addFields(veld('Warn', `\`${w.nummer}/${config.maxWarns}\``), veld('Totaal', `\`${total}\``), citaat('Reden', reden)));
  // Geen losse embed per warn: het overzicht in het warn-kanaal (1 embed) wordt bijgewerkt
  updateWarnPanel(client, i.channel).catch((e) => console.error('Warn-overzicht bijwerken mislukt:', e.message));
  // Gangwarn-gevolg: warn 2 = automatisch demote (laagste rang = kick), warn 3 = automatisch kick (zie config.autoWarn)
  let auto = null;
  try { auto = await applyWarnConsequence(client, i.guild, member, { nummer: w.nummer, reden, modId: i.user.id, fallbackChannel: i.channelId === config.channels.warns ? null : i.channel }); }
  catch (err) { console.error('Automatisch warn-gevolg mislukt:', err); auto = { ok: false, text: `\n\n⚠️ Automatische actie mislukt: ${err.message}` }; }
  if (auto?.demoted) { w.demoted = auto.demoted; db.save(); } // nodig om bij intrekken terug te promoveren
  const e = stijl(embed('⚠️ Waarschuwing gegeven', `${user} heeft een waarschuwing gekregen.${dmOk ? '' : '\n*(DM kon niet worden verstuurd)*'}${roles.ok ? '' : ROLE_NOTE}${auto?.text || ''}`, config.color), 'warn', { thumb: avatar(user) })
    .addFields(veld('Lid', user), veld('Warn', `\`${w.nummer}/${config.maxWarns}\``), veld('Door', i.user), citaat('Reden', reden));
  logAction(client, i, '⚠️ Waarschuwing', `${user} kreeg **warn ${w.nummer}**.\nReden: ${reden}${auto?.text ? `\n${auto.text.trim().replace(/\*\*/g, '')}` : ''}`);
  return { embed: e, w, total };
}

// ---------- Warn intrekken ----------
async function doRemoveWarn(i, client, { userId, nummer, reden }) {
  const w = db.removeWarn(userId, nummer);
  if (!w) return { error: `<@${userId}> heeft geen **warn ${nummer}**.` };
  const roles = await syncWarnRoles(i.guild, userId, { reason: `Warn ${nummer} ingetrokken door ${i.user.tag}` });
  updateWarnPanel(client, i.channel).catch((e) => console.error('Warn-overzicht bijwerken mislukt:', e.message));
  let auto = null;
  if (w.demoted) {
    try { auto = await restoreRank(client, i.guild, userId, w.demoted, { nummer: w.nummer, reden, modId: i.user.id, fallbackChannel: i.channelId === config.channels.warns ? null : i.channel }); }
    catch (err) { console.error('Terugpromoveren mislukt:', err); auto = { text: `\n\n⚠️ Terugpromoveren mislukt: ${err.message}` }; }
  }
  const e = embed('🗑️ Warn ingetrokken', `**Warn ${w.nummer}** van <@${userId}> is ingetrokken door ${i.user}.\n**Originele reden:** ${w.reason}\n**Reden intrekken:** ${reden}${roles.ok ? '' : ROLE_NOTE}${auto?.text || ''}`);
  logAction(client, i, '🗑️ Waarschuwing ingetrokken', `**Warn ${w.nummer}** van <@${userId}> ingetrokken.\nReden: ${reden}`);
  return { embed: e, w };
}

// ---------- Blacklist ----------
// Geeft { error } of { text }
async function doBlacklist(i, client, { user, reden, dagen }) {
  if (db.isBlacklisted(user.id)) return { error: 'Deze speler staat al op de blacklist.' };
  const until = dagen ? Date.now() + dagen * 86400000 : null;
  db.addBlacklist(user.id, reden, i.user.id, until, user.username);
  const duurTxt = dagen ? `**${dagen} dag(en)** (tot <t:${Math.floor(until / 1000)}:d>)` : '**permanent**';
  let roleNote = '';
  if (config.blacklistRoleId) {
    const m = await i.guild.members.fetch(user.id).catch(() => null);
    const role = i.guild.roles.cache.get(config.blacklistRoleId);
    if (m && role && canManageRole(i.guild, role)) await m.roles.add(role, `Blacklist: ${reden}`).catch(() => { roleNote = '\n*(Blacklist-rol kon niet gegeven worden)*'; });
    else roleNote = '\n*(Blacklist-rol kon niet gegeven worden)*';
  }
  const dmOk = await dm(user, stijl(embed('⛔ Je staat op de blacklist', null, config.color), 'blacklist', { thumb: avatar(user) })
    .addFields(veld('Duur', dagen ? `\`${dagen} dag(en)\`` : '`permanent`'), citaat('Reden', reden)));
  // Geen losse embed per blacklist: de lijst in het blacklist-kanaal (1 embed) wordt bijgewerkt
  let panelNote = '';
  try {
    const res = await updateBlacklistPanel(client, i.channel);
    if (!res) panelNote = '\n⚠️ Geen blacklist-kanaal gevonden (zet `channels.blacklist` in config.js).';
    else if (res.created) panelNote = `\nLijst geplaatst in <#${res.msg.channelId}>.`;
  } catch (err) { panelNote = `\n⚠️ Blacklist-lijst bijwerken mislukt: ${err.message}`; }
  logAction(client, i, '⛔ Blacklist', `${user} op de blacklist gezet (${duurTxt}).\nReden: ${reden}`);
  return { text: `⛔ ${user} staat nu op de blacklist (${duurTxt}).${roleNote}${panelNote}${dmOk ? '' : '\n*(DM kon niet worden verstuurd)*'}` };
}

async function doUnblacklist(i, client, id) {
  if (!db.removeBlacklist(id)) return { error: 'Deze speler staat niet op de blacklist.' };
  const user = await client.users.fetch(id).catch(() => null);
  const wie = user ? `${user}` : `<@${id}>`;
  if (config.blacklistRoleId) {
    const m = await i.guild.members.fetch(id).catch(() => null);
    if (m) await m.roles.remove(config.blacklistRoleId).catch(() => {});
  }
  const dmOk = user ? await dm(user, embed('✅ Je staat niet meer op de blacklist', `**Server:** ${config.serverName}\n\nJe blacklist is opgeheven. Je kunt weer tickets openen en solliciteren.`, config.logColor)) : false;
  const res = await updateBlacklistPanel(client, i.channel).catch(() => null);
  logAction(client, i, '✅ Unblacklist', `${wie} van de blacklist gehaald.`);
  return { text: `✅ ${wie} is van de blacklist gehaald${res ? ' en de lijst is bijgewerkt' : ''}.${dmOk ? '' : '\n*(DM kon niet worden verstuurd)*'}` };
}

// ---------- Opstarten: bestaande warns/blacklists meteen in de overzicht-embeds + rollen ----------
async function fetchMany(ch, max = 1000) {
  const out = []; let before;
  while (out.length < max) {
    const batch = await ch.messages.fetch({ limit: 100, before }).catch(() => null);
    if (!batch || !batch.size) break;
    out.push(...batch.values());
    before = batch.last().id;
  }
  return out;
}

// EENMALIG: de oude losse warn-embeds in het warn-kanaal uitlezen en warns die nog niet in data.json staan alsnog overnemen.
// Warns die later zijn ingetrokken (zichtbaar in het warn-kanaal of de logs) worden niet teruggezet.
async function importWarnsFromChannel(client) {
  if (db.data.warnChannelImported || !config.channels.warns) return 0;
  const warnCh = await client.channels.fetch(config.channels.warns).catch(() => null);
  if (!warnCh?.messages) return 0; // kanaal nu niet bereikbaar: volgende start opnieuw proberen
  const logCh = config.channels.logs ? await client.channels.fetch(config.channels.logs).catch(() => null) : null;
  const warnMsgs = await fetchMany(warnCh);
  const logMsgs = logCh?.messages ? await fetchMany(logCh) : [];

  const removed = [];
  for (const m of [...warnMsgs, ...logMsgs]) for (const e of m.embeds) {
    if (!/ingetrokken/i.test(e.title || '')) continue;
    const r = /\*\*Warn (\d+)\*\* van <@!?(\d+)>/.exec(e.description || '');
    if (r) removed.push({ userId: r[2], nummer: Number(r[1]), at: m.createdTimestamp });
  }
  const found = new Map();
  for (const m of warnMsgs) {
    if (m.author.id !== client.user.id) continue;
    for (const e of m.embeds) {
      if (!/Waarschuwing gegeven/i.test(e.title || '')) continue;
      const d = e.description || '';
      const user = /\*\*Speler:\*\* <@!?(\d+)>/.exec(d)?.[1];
      const nummer = Number(/\*\*Warn:\*\* (\d+)/.exec(d)?.[1]);
      if (!user || !nummer) continue;
      const mod = /\*\*Door:\*\* <@!?(\d+)>/.exec(d)?.[1] || client.user.id;
      const reden = /\*\*Reden:\*\* ([\s\S]*?)\n\*\*Warn:\*\*/.exec(d)?.[1]?.trim() || 'Onbekend';
      const key = `${user}:${nummer}`;
      if (!found.has(key) || found.get(key).at < m.createdTimestamp) found.set(key, { userId: user, nummer, modId: mod, reason: reden, at: m.createdTimestamp });
    }
  }
  let n = 0;
  for (const f of found.values()) {
    if (f.nummer < 1 || f.nummer > config.maxWarns || db.getWarn(f.userId, f.nummer)) continue;
    if (removed.some((r) => r.userId === f.userId && r.nummer === f.nummer && r.at >= f.at)) continue;
    db.data.warns.push({ id: db.data.nextWarnId++, userId: f.userId, modId: f.modId, reason: f.reason, nummer: f.nummer, tag: null, date: f.at });
    n++;
  }
  db.data.warnChannelImported = true;
  db.save();
  if (n) console.log(`✅ ${n} warn(s) uit het warn-kanaal overgenomen.`);
  return n;
}

// Verwijdert alle oude losse bot-berichten in een overzicht-kanaal; alleen het overzicht-embed blijft staan.
async function cleanOverviewChannel(client, channelId, panelKey) {
  const ref = db.data.panels[panelKey];
  if (!channelId || !ref || ref.channelId !== channelId) return;
  const ch = await client.channels.fetch(channelId).catch(() => null);
  if (!ch?.messages) return;
  for (const m of await fetchMany(ch, 300)) {
    if (m.author.id === client.user.id && m.id !== ref.messageId) await m.delete().catch(() => {});
  }
}

let expiringWarns = false;
async function expireWarns(client) {
  if (expiringWarns) return 0;
  expiringWarns = true;
  try {
    const expired = db.takeExpiredWarns(config.warnDurationDays || 10);
    if (!expired.length) return 0;
    const guild = client.guilds.cache.get(config.guildId);
    const affected = [...new Set(expired.map((w) => w.userId))];
    if (guild) {
      for (const userId of affected) {
        await syncWarnRoles(guild, userId, { reason: `Warn automatisch verlopen na ${config.warnDurationDays || 10} dagen` });
      }
    }
    await updateWarnPanel(client).catch((e) => console.error('Warn-overzicht na verlopen warns bijwerken mislukt:', e.message));
    for (const w of expired) {
      sendToChannel(client, 'logs', { embeds: [embed('⌛ Warn verlopen', `**Warn ${w.nummer}** van <@${w.userId}> is automatisch verlopen na **${config.warnDurationDays || 10} dagen**.\n**Oorspronkelijke reden:** ${w.reason}`, config.logColor)] });
    }
    console.log(`⌛ ${expired.length} warn(s) automatisch verlopen.`);
    return expired.length;
  } finally { expiringWarns = false; }
}

async function startup(client) {
  const guild = client.guilds.cache.get(config.guildId);
  try { await importWarnsFromChannel(client); } catch (e) { console.error('Warns uit kanaal overnemen mislukt:', e.message); }
  await expireWarns(client).catch((e) => console.error('Verlopen warns verwerken mislukt:', e.message));
  // Warns van leden die al ontslagen zijn (ook handmatig) uit de opslag en het overzicht halen
  await purgeDismissedWarns(client, guild).catch((e) => console.error('Warns van ontslagen leden opschonen mislukt:', e.message));
  // Iedereen met een actieve warn de Warn 1 / Warn 2-rol geven (alleen toevoegen)
  if (guild) {
    for (const u of db.getWarnedUsers()) {
      await syncWarnRoles(guild, u.userId, { onlyAdd: true, reason: 'Actieve warn (opstart-synchronisatie)' }).catch(() => {});
    }
  }
  try { await updateWarnPanel(client); await cleanOverviewChannel(client, config.channels.warns, 'warns'); } catch (e) { console.error('Warn-overzicht plaatsen mislukt:', e.message); }
  try { await updateBlacklistPanel(client); await cleanOverviewChannel(client, config.channels.blacklist, 'blacklist'); } catch (e) { console.error('Blacklist-overzicht plaatsen mislukt:', e.message); }
}

module.exports = { cleanOverviewChannel, syncWarnRoles, lowestFreeWarn, doWarn, doRemoveWarn, doBlacklist, doUnblacklist, expireWarns, startup };
