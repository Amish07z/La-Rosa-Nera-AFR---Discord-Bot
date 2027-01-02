// Automatische registratie van aannames en ontslagen op basis van ROLLEN.
// - Geen gangrol/rang -> wel: "Aangenomen". Wel -> geen enkele meer: "Ontslagen".
// - Een rang wisselen (promo/demote) telt niet, zolang het lid nog een gangrol of rang heeft.
// - /aangenomen, /ontslagen, sollicitatie-knop en auto-kick melden zichzelf al: die worden niet dubbel geregistreerd.
// - Wijzigingen terwijl de bot uit stond worden bij het opstarten alsnog gemeld.
const { stijl, veld, citaat, avatar } = require('./stijl');
const { Events, AuditLogEvent } = require('discord.js');
const config = require('./config');
const db = require('./db');
const { embed, dm, sendToChannel, setGangNick, canManageRole } = require('./utils');
const { clearWarnsOnDismissal } = require('./gangactions');
const { scheduleLedenlijst, updateAfwezigPanel } = require('./panels');

const WAIT_MS = 10000;      // wachten tot iemand klaar is met rollen aanklikken
const MAX_OFFLINE = 15;     // meer wijzigingen na een herstart = alleen 1 samenvatting (bv. bij een verwijderde rol)
const gangIds = () => [config.gangRoleId, ...config.ranks.map((r) => r.id), ...(config.extraRanks || []).map((r) => r.id)].filter(Boolean);
const gangRolesOf = (m) => gangIds().filter((id) => m.roles.cache.has(id));
const rankName = (ids) => [...config.ranks].reverse().find((r) => ids.includes(r.id))?.name || 'geen';
const roleNames = (guild, ids) => ids.map((id) => guild.roles.cache.get(id)?.name || id).join(', ') || 'onbekend';

let state = null;            // { userId: [gang-rol-ID's] } = laatst verwerkte situatie
const pending = new Map();   // userId -> { since, timer }

function store(userId, ids) {
  if (ids.length) state[userId] = ids; else delete state[userId];
  db.data.gangLeden = state; db.save();
}

// Wie heeft de rollen aangepast? (audit log)
async function changedBy(client, guild, userId, since) {
  const log = await guild.fetchAuditLogs({ type: AuditLogEvent.MemberRoleUpdate, limit: 30 }).catch(() => null);
  const ids = gangIds();
  const entry = log?.entries.find((e) => e.targetId === userId && e.createdTimestamp >= since - 5000
    && e.changes?.some((c) => (c.new || []).some((r) => ids.includes(r.id))));
  if (!entry?.executorId) return 'onbekend';
  // Via een bot-commando (bv. /role)? Dan staat de echte uitvoerder in de reden.
  if (entry.executorId === client.user.id) return entry.reason ? `bot (${entry.reason})` : 'bot';
  return `<@${entry.executorId}>`;
}

async function registerHire(client, guild, userId, member, ids, who, offline) {
  db.setHired(userId, { date: Date.now(), by: client.user.id, rank: rankName(ids) });
  const why = 'Automatische aanname (rollen toegevoegd)';
  if (member) {
    const old = guild.roles.cache.get(config.ontslagenRoleId);
    if (old && member.roles.cache.has(old.id) && canManageRole(guild, old)) await member.roles.remove(old, why).catch(() => {});
    await setGangNick(member, true, why);
  }
  const e = stijl(embed('✅ Aangenomen', `Welkom bij de familie, <@${userId}>! 🌹`, config.logColor), 'aangenomen', { thumb: avatar(member?.user) })
    .addFields(veld('Lid', `<@${userId}>`), veld('Rang', `\`${rankName(ids)}\``), veld('Aangenomen door', who === 'onbekend' ? 'Automatisch (bot)' : who),
      citaat('Reden', `Rollen toegevoegd${offline ? ' terwijl de bot uit stond' : ''}`));
  if (member) await dm(member.user, e);
  await sendToChannel(client, 'aangenomen', { content: `<@${userId}>`, embeds: [e] });
}

async function registerDismissal(client, guild, userId, member, before, who, offline) {
  const reason = member ? `Automated (rollen verwijderd${offline ? ' terwijl de bot uit stond' : ''})` : 'Discord verlaten';
  db.setDismissal(userId, { date: Date.now(), by: client.user.id, reason, previousRank: rankName(before) });
  await clearWarnsOnDismissal(client, guild, userId, reason).catch(() => {});
  if (member) {
    // Overgebleven dienstrollen (Lead, Non-actief, ...) ook weg, en de Ontslagen-rol erbij: hetzelfde als /ontslagen
    const rest = config.dienstRoleIds.map((id) => guild.roles.cache.get(id)).filter((r) => r && member.roles.cache.has(r.id) && canManageRole(guild, r));
    if (rest.length) await member.roles.remove(rest, reason).catch(() => {});
    const rol = guild.roles.cache.get(config.ontslagenRoleId);
    if (rol && !member.roles.cache.has(rol.id) && canManageRole(guild, rol)) await member.roles.add(rol, reason).catch(() => {});
    await setGangNick(member, false, reason);
  }
  if (db.removeAbsent(userId)) updateAfwezigPanel(client).catch(() => {});
  const vertrokken = member?.user || await client.users.fetch(userId).catch(() => null);
  const e = stijl(embed('❌ Ontslagen', `<@${userId}> hoort niet meer bij de familie.`, config.color), 'ontslagen', { thumb: avatar(vertrokken) })
    .addFields(veld('Lid', `<@${userId}>`), veld('Was', `\`${rankName(before)}\``), veld('Ontslagen door', who === 'onbekend' ? 'Automatisch (bot)' : who), citaat('Reden', reason));
  if (member) await dm(member.user, e);
  await sendToChannel(client, 'ontslagen', { embeds: [e] });
}

async function process_(client, guild, userId) {
  const p = pending.get(userId);
  pending.delete(userId);
  if (!p) return;
  const member = await guild.members.fetch({ user: userId, force: true }).catch(() => null);
  if (!member) return; // vertrokken: zie GuildMemberRemove
  const before = state[userId] || [];
  const now = gangRolesOf(member);
  store(userId, now);
  if (!!before.length === !!now.length) return; // geen aanname/ontslag
  const hire = now.length > 0;
  const record = hire ? db.getHired(userId) : db.getDismissal(userId);
  if (record && record.date >= p.since - 30000) return; // al via een commando geregistreerd
  const who = await changedBy(client, guild, userId, p.since);
  if (hire) await registerHire(client, guild, userId, member, now, who);
  else await registerDismissal(client, guild, userId, member, before, who);
  scheduleLedenlijst(client, guild);
}

async function startup(client) {
  const guild = client.guilds.cache.get(config.guildId);
  if (!guild || !guild.roles.cache.has(config.gangRoleId)) return console.warn('⚠️ Autoregistratie uit: server of gangrol niet gevonden.');
  const members = await guild.members.fetch();
  const current = {};
  for (const m of members.values()) if (!m.user.bot && gangRolesOf(m).length) current[m.id] = gangRolesOf(m);
  const old = db.data.gangLeden;
  state = current;
  db.data.gangLeden = state; db.save();
  if (!old) return; // eerste keer: huidige leden stil vastleggen

  const newer = (a, b) => a && (!b || a.date > b.date);
  const hires = Object.keys(current).filter((id) => !old[id] && !newer(db.getHired(id), db.getDismissal(id)));
  const fired = Object.keys(old).filter((id) => !current[id] && !newer(db.getDismissal(id), db.getHired(id)));
  if (hires.length + fired.length > MAX_OFFLINE) {
    const list = (ids) => ids.map((id) => `<@${id}>`).join(' ').slice(0, 1800) || 'geen';
    return sendToChannel(client, 'logs', { embeds: [embed('⚠️ Veel rolwijzigingen terwijl de bot uit stond', `Niet automatisch geregistreerd, controleer dit zelf.\n\n**Erbij:** ${list(hires)}\n\n**Eraf:** ${list(fired)}`, config.darkColor)] });
  }
  for (const id of hires) await registerHire(client, guild, id, members.get(id), current[id], 'onbekend', true);
  for (const id of fired) await registerDismissal(client, guild, id, members.get(id) || null, old[id], 'onbekend', true);
}

function init(client) {
  client.once(Events.ClientReady, () => startup(client).catch((e) => console.error('Autoregistratie opstarten mislukt:', e.message)));

  client.on(Events.GuildMemberUpdate, (oldM, newM) => {
    if (!state || newM.guild.id !== config.guildId || newM.user.bot) return;
    const known = state[newM.id] || [];
    const p = pending.get(newM.id);
    if (!p && known.join() === gangRolesOf(newM).join()) return;
    clearTimeout(p?.timer);
    const timer = setTimeout(() => process_(client, newM.guild, newM.id).catch((e) => console.error('Autoregistratie mislukt:', e.message)), WAIT_MS);
    pending.set(newM.id, { since: p?.since || Date.now(), timer });
  });

  client.on(Events.GuildMemberRemove, async (member) => {
    if (!state || member.guild.id !== config.guildId) return;
    const p = pending.get(member.id);
    const before = state[member.id] || [];
    clearTimeout(p?.timer);
    pending.delete(member.id);
    store(member.id, []);
    // Rollen weggehaald en DIRECT daarna gekickt: de gewone "Discord verlaten"-melding ziet dan geen rollen meer
    if (p && before.length && !gangRolesOf(member).length) {
      const d = db.getDismissal(member.id);
      if (d && d.date >= p.since - 30000) return;
      const who = await changedBy(client, member.guild, member.id, p.since);
      await registerDismissal(client, member.guild, member.id, null, before, who).catch((e) => console.error('Autoregistratie mislukt:', e.message));
    }
  });
}

module.exports = { init };
