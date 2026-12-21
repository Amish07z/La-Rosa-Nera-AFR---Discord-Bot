// Automatische gang-acties zonder slash-command: auto-demote en auto-kick (ontslag) na een warn.
// Gebruikt door modactions.js (doWarn). Zelfde regels als /demote en /ontslagen (rollen, Lead-rol, Ontslagen-rol, bijnaam,
// ontslaghistorie, ledenlijst), maar dan namens de bot.
const config = require('./config');
const db = require('./db');
const { embed, dm, canManageRole, setGangNick, sendToChannel, isDismissedMember } = require('./utils');
const { scheduleLedenlijst, updateAfwezigPanel, updateWarnPanel } = require('./panels');

const ranks = config.ranks; // laagste -> hoogste
const rankIdx = (m) => { let idx = -1; ranks.forEach((r, n) => { if (m.roles.cache.has(r.id)) idx = n; }); return idx; };
const leadFrom = ranks.findIndex((r) => r.name === config.leadFromRank);

// Plaatst een embed in het eerste ingestelde kanaal van `keys`; lukt dat niet, dan in het fallback-kanaal en anders in het logs-kanaal.
async function post(client, keys, payload, fallbackChannel) {
  for (const key of keys) {
    if (!config.channels[key]) continue;
    const msg = await sendToChannel(client, key, payload);
    if (msg) return msg;
  }
  if (fallbackChannel?.isTextBased?.()) {
    const msg = await fallbackChannel.send(payload).catch(() => null);
    if (msg) return msg;
  }
  return sendToChannel(client, 'logs', payload);
}

const role = (guild, id) => (id ? guild.roles.cache.get(id) : null);

// ---------- Automatisch 1 rang omlaag ----------
async function autoDemote(client, guild, member, cur, { reden, fallbackChannel }) {
  const newIdx = cur - 1;
  const oldRole = role(guild, ranks[cur].id);
  const newRole = role(guild, ranks[newIdx].id);
  const lead = role(guild, config.leadRoleId);
  const wantLead = lead && leadFrom !== -1 ? newIdx >= leadFrom : null;
  const leadChange = lead && wantLead !== null && wantLead !== member.roles.cache.has(lead.id) ? { role: lead, add: wantLead } : null;
  if (!newRole) return { ok: false, text: '⚠️ Automatische degradatie mislukt: een rang-rol uit config.js bestaat niet in deze server.' };
  for (const r of [newRole, oldRole, leadChange?.role]) {
    if (r && !canManageRole(guild, r)) return { ok: false, text: `⚠️ Automatische degradatie mislukt: ik kan de rol **${r.name}** niet beheren (zet de bot-rol erboven). Demote handmatig met /demote.` };
  }
  const why = `Automatische degradatie: ${reden}`;
  try {
    for (const r of ranks) if (r.id !== newRole.id && member.roles.cache.has(r.id)) await member.roles.remove(r.id, why);
    if (!member.roles.cache.has(newRole.id)) await member.roles.add(newRole, why);
    const inwoner = role(guild, config.inwonerRoleId);
    if (inwoner && !member.roles.cache.has(inwoner.id)) await member.roles.add(inwoner, why).catch(() => {});
    if (leadChange) await (leadChange.add ? member.roles.add(leadChange.role, why) : member.roles.remove(leadChange.role, why));
  } catch (err) {
    return { ok: false, text: `⚠️ Automatische degradatie mislukt: ${err.message}. Demote handmatig met /demote.` };
  }
  const lcText = leadChange ? `\n**Leiding-rol:** ${leadChange.add ? '➕' : '➖'} ${leadChange.role}` : '';
  const e = embed('📉 Degradatie', `${member} is automatisch gedegradeerd.\n\n**${ranks[cur].name}** ➜ ${newRole}${lcText}\n**Door:** Automatisch (bot)\n**Reden:** ${reden}`, config.darkColor);
  await dm(member.user, e);
  await post(client, config.channels.demoties ? ['demoties'] : ['promoties'], { content: `${member}`, embeds: [e] }, fallbackChannel);
  scheduleLedenlijst(client, guild);
  return { ok: true, text: `\n\n📉 **Automatisch gedegradeerd:** ${ranks[cur].name} ➜ ${ranks[newIdx].name}` };
}

// ---------- Warns wissen bij ontslag ----------
// Wie uit de gang is ontslagen (/ontslagen, automatische kick, Discord verlaten) hoort niet meer in het warn-overzicht te staan:
// warns uit data.json, Warn 1/2-rollen en het overzicht-embed worden bijgewerkt. Geeft het aantal gewiste warns terug.
async function clearWarnsOnDismissal(client, guild, userId, reason = 'Ontslagen uit de gang: warns gewist') {
  const removed = db.clearWarns(userId);
  // Warn-rollen ALTIJD afnemen, ook als er geen warns (meer) in de opslag stonden (bv. verlopen warns of handmatig gegeven rol)
  let roleChanged = false;
  try { roleChanged = !!(await require('./modactions').syncWarnRoles(guild, userId, { reason })).changed; } catch (e) { console.error('Warn-rollen na ontslag bijwerken mislukt:', e.message); }
  if (removed.length || roleChanged) await updateWarnPanel(client).catch((e) => console.error('Warn-overzicht na ontslag bijwerken mislukt:', e.message));
  return removed.length;
}

// Opschoning: haalt de warns EN Warn-rollen weg van iedereen die ontslagen is (zie utils.isDismissedMember), ook bij handmatig ontslag:
// - iedereen met warns in de opslag
// - iedereen die nog een Warn 1/2-rol heeft, ook zonder warns in de opslag
// Wordt bij opstarten, na rolwijzigingen, bij /refresh en elke 30s aangeroepen. Geeft het aantal gewiste warns terug.
let purging = false, purgeAgain = false;
async function purgeDismissedWarns(client, guild) {
  if (!guild) return 0;
  if (purging) { purgeAgain = true; return 0; }
  purging = true;
  let total = 0;
  try {
    do {
      purgeAgain = false;
      const ids = new Set(db.getWarnedUsers().map((u) => u.userId));
      const warnRoleIds = Object.values(config.warnRoleIds || {}).filter(Boolean);
      for (const rid of warnRoleIds) for (const m of guild.roles.cache.get(rid)?.members?.values() || []) ids.add(m.id);
      for (const userId of ids) {
        const last = Math.max(0, ...db.getWarns(userId).map((w) => Number(w.date) || 0));
        const m = guild.members.cache.get(userId) || await guild.members.fetch(userId).catch(() => null);
        let dismissed = false;
        if (m) dismissed = isDismissedMember(m, last);
        else { const d = db.getDismissal(userId); dismissed = !!d && Number(d.date) >= last; } // vertrokken na ontslag
        if (!dismissed) continue;
        const n = await clearWarnsOnDismissal(client, guild, userId, 'Ontslagen: warns gewist (opschoning)').catch((e) => { console.error('Warns wissen mislukt:', e.message); return 0; });
        if (n) console.log(`🧹 Warns van ontslagen lid ${userId} gewist: ${n}`);
        total += n;
      }
    } while (purgeAgain);
    return total;
  } finally { purging = false; }
}

// ---------- Automatisch uit de gang zetten (kick = ontslag) ----------
async function autoDismiss(client, guild, member, cur, { reden, fallbackChannel, door = 'Automatisch (bot)', discordKick = config.autoWarn?.discordKick }) {
  const roles = config.dienstRoleIds.map((id) => role(guild, id)).filter((r) => r && member.roles.cache.has(r.id));
  const ontslagenRol = role(guild, config.ontslagenRoleId);
  for (const r of [...roles, ...(ontslagenRol && !member.roles.cache.has(ontslagenRol.id) ? [ontslagenRol] : [])]) {
    if (!canManageRole(guild, r)) return { ok: false, text: `⚠️ Automatische kick mislukt: ik kan de rol **${r.name}** niet beheren (zet de bot-rol erboven). Gebruik /ontslagen handmatig.` };
  }
  const why = `Automatisch ontslag: ${reden}`;
  const vorigeRang = cur !== -1 ? ranks[cur].name : 'geen';
  try {
    if (roles.length) await member.roles.remove(roles, why);
    if (ontslagenRol && !member.roles.cache.has(ontslagenRol.id)) await member.roles.add(ontslagenRol, why);
    const inwoner = role(guild, config.inwonerRoleId);
    if (inwoner && !member.roles.cache.has(inwoner.id)) await member.roles.add(inwoner, why).catch(() => {});
  } catch (err) {
    return { ok: false, text: `⚠️ Automatische kick mislukt: ${err.message}. Gebruik /ontslagen handmatig.` };
  }
  db.setDismissal(member.id, { date: Date.now(), by: client.user.id, reason: reden, previousRank: vorigeRang });
  await clearWarnsOnDismissal(client, guild, member.id, why).catch(() => {});
  await setGangNick(member, false, why);
  if (db.removeAbsent(member.id)) updateAfwezigPanel(client).catch(() => {});

  const e = embed('📤 Ontslagen', `**Speler:** ${member} (\`${member.user.username}\`)\n**Vorige rang:** ${vorigeRang}\n**Door:** ${door}\n**Reden:** ${reden}\n**Verwijderde rollen:** ${roles.map((r) => r.name).join(', ') || 'geen'}`);
  await dm(member.user, e);
  await post(client, ['ontslagen'], { embeds: [e] }, fallbackChannel);

  let kickNote = '';
  if (discordKick) {
    if (member.kickable) await member.kick(why).then(() => { kickNote = '\n👢 Ook uit de Discord-server gezet.'; }).catch(() => { kickNote = '\n⚠️ Uit de gang gezet, maar de Discord-kick mislukte.'; });
    else kickNote = '\n⚠️ Uit de gang gezet, maar ik mag dit lid niet uit de Discord kicken (rolhiërarchie).';
  }
  scheduleLedenlijst(client, guild);
  return { ok: true, text: `\n\n📤 **Automatisch uit de gang gezet (kick).**${kickNote}` };
}

// ---------- Gevolg van een warn bepalen en uitvoeren ----------
// Geeft { text } terug (wordt onder de warn-embed gezet) of null als er niets gebeurt.
// Alleen voor ganglid (rang-rol of gangrol): inwoners en leiding zonder rang worden niet geraakt.
async function applyWarnConsequence(client, guild, member, { nummer, reden, modId, fallbackChannel }) {
  const cfg = config.autoWarn || {};
  if (cfg.enabled === false || !member) return null;
  const cur = rankIdx(member);
  if (cur === -1 && !member.roles.cache.has(config.gangRoleId)) return null;

  const kickAt = cfg.kickAt ?? 3;
  const demoteAt = cfg.demoteAt ?? 2;
  const basis = `Warn ${nummer} van <@${modId}>: ${reden}`;
  if (nummer === kickAt) {
    return autoDismiss(client, guild, member, cur, { reden: `Warn ${nummer} bereikt (${reden})`, fallbackChannel });
  }
  if (nummer === demoteAt) {
    if (cur > 0) return autoDemote(client, guild, member, cur, { reden: basis, fallbackChannel });
    // Allerlaagste rang (of alleen de gangrol): niet te demoten, dus kick
    return autoDismiss(client, guild, member, cur, { reden: `Warn ${nummer} op de laagste rang, niet te degraderen (${reden})`, fallbackChannel });
  }
  return null;
}

module.exports = { applyWarnConsequence, autoDemote, autoDismiss, clearWarnsOnDismissal, purgeDismissedWarns };
