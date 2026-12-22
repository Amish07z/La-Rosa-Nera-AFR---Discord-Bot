const { SlashCommandBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const config = require('../config');
const db = require('../db');
const { E, embed, announce, dm, canManageRole, logAction, setGangNick, addZicht, addZichtPrive, vis, hasLevel, isFullAccess, sendToChannel } = require('../utils');
const { clearWarnsOnDismissal } = require('../gangactions');
const { updatePortoPanel, buildLedenlijst, refreshLedenlijst, scheduleLedenlijst, gangCount, updateAfwezigPanel, afwezigComponents } = require('../panels');

const commands = [];
const components = [];
const ranks = config.ranks; // laagste -> hoogste

// ---------- helpers ----------
const isAdmin = (i) => i.guild.ownerId === i.user.id || (config.antinukeAdminIds || []).includes(i.user.id);
const rankIdx = (m) => { let idx = -1; ranks.forEach((r, n) => { if (m.roles.cache.has(r.id)) idx = n; }); return idx; };
// Eigenaar/admins, en leiding zonder rang-rol (bijv. de rollen *, -- of LRN Lead zonder rang) tellen als "boven alle rangen"
// Caporegime Jefe staat niet in de ladder: die telt als net boven Caporegime (en niet als "boven alle rangen")
const jefeIdx = (m) => ((config.extraRanks || []).some((r) => m.roles.cache.has(r.id)) ? ranks.findIndex((r) => r.name === 'Caporegime') + 1 : -1);
const myIdx = (i) => {
  if (isAdmin(i)) return 999;
  const idx = Math.max(rankIdx(i.member), jefeIdx(i.member));
  return idx === -1 && hasLevel(i.member, 'management') ? 999 : idx;
};
const rankRole = (i, n) => i.guild.roles.cache.get(ranks[n].id);

async function getMember(i, user) {
  const m = await i.guild.members.fetch(user.id).catch(() => null);
  if (!m) { const msg = { content: 'Speler niet gevonden in de server.', flags: E }; if (i.deferred || i.replied) await i.followUp(msg).catch(() => {}); else await i.reply(msg); }
  return m;
}
async function checkRoles(i, roles) {
  for (const r of roles.filter(Boolean)) {
    if (!canManageRole(i.guild, r)) {
      const msg = { content: `Ik kan de rol **${r.name}** niet beheren. Zet de bot-rol in Serverinstellingen > Rollen **boven** deze rol.`, flags: E }; if (i.deferred || i.replied) await i.editReply(msg); else await i.reply(msg);
      return false;
    }
  }
  return true;
}
// ----- Lead (leiding-rol): automatisch vanaf een bepaalde rang -----
const leadFrom = ranks.findIndex((r) => r.name === config.leadFromRank);
const leadRole = (i) => (config.leadRoleId ? i.guild.roles.cache.get(config.leadRoleId) : null);
// Welke wijziging van de leiding-rol hoort bij deze (nieuwe) rang? null = niets te doen
function leadChange(i, m, newIdx) {
  const role = leadRole(i);
  if (!role || leadFrom === -1) return null;
  const want = newIdx >= leadFrom;
  const has = m.roles.cache.has(role.id);
  return want === has ? null : { role, add: want };
}
const leadText = (lc) => (lc ? `\n**Leiding-rol:** ${lc.add ? '➕' : '➖'} ${lc.role}` : '');

// Inwoner-rol: iedereen in de server hoort deze te hebben (ook na promo/demote/ontslag)
async function ensureInwoner(i, m, reason) {
  const role = config.inwonerRoleId ? i.guild.roles.cache.get(config.inwonerRoleId) : null;
  if (role && !m.roles.cache.has(role.id)) await m.roles.add(role, reason).catch(() => {});
}

async function setRank(i, m, newIdx, reason) {
  const newRole = rankRole(i, newIdx);
  for (const r of ranks) if (r.id !== newRole.id && m.roles.cache.has(r.id)) await m.roles.remove(r.id, reason);
  if (!m.roles.cache.has(newRole.id)) await m.roles.add(newRole, reason);
  await ensureInwoner(i, m, reason);
  const lc = leadChange(i, m, newIdx);
  if (lc) await (lc.add ? m.roles.add(lc.role, reason) : m.roles.remove(lc.role, reason));
}

// Dropdown (autocomplete): toont alleen rangen die JIJ mag geven (lager dan je eigen rang)
// mode: 'hire' = alles onder jouw rang | 'promo' = boven de rang van de gekozen speler | 'demote' = onder de rang van de gekozen speler
function rankAutocomplete(mode) {
  return async (i) => {
    const q = String(i.options.getFocused()).toLowerCase();
    let lo = -1;
    let hi = myIdx(i);
    if (mode !== 'hire') {
      const uid = i.options.get('user')?.value;
      const m = uid ? await i.guild.members.fetch(uid).catch(() => null) : null;
      if (m) {
        const cur = rankIdx(m);
        if (mode === 'promo') lo = cur; else hi = Math.min(hi, cur);
      }
    }
    const list = ranks
      .map((r, n) => ({ name: r.name, value: n }))
      .filter((r) => r.value > lo && r.value < hi && r.name.toLowerCase().includes(q))
      .reverse(); // hoogste rang bovenaan
    return i.respond(list.slice(0, 25));
  };
}
const deny = (i, msg) => (i.deferred || i.replied ? i.editReply({ content: `⛔ ${msg}`, flags: E }) : i.reply({ content: `⛔ ${msg}`, flags: E }));

// ---------- /aangenomen ----------
commands.push({
  level: 'lead',
  autocomplete: rankAutocomplete('hire'),
  data: new SlashCommandBuilder().setName('aangenomen').setDescription('Neem een sollicitant aan in La Rosa Nera')
    .addUserOption((o) => o.setName('user').setDescription('Aangenomen speler').setRequired(true))
    .addIntegerOption((o) => o.setName('rang').setDescription('Kies de rang waarmee de speler start').setRequired(true).setAutocomplete(true))
    .addStringOption((o) => o.setName('reden').setDescription('Reden / opmerking').setRequired(true)),
  async execute(i, client) {
    await i.deferReply({ flags: E });
    const user = i.options.getUser('user');
    const idx = i.options.getInteger('rang');
    if (!ranks[idx]) return deny(i, 'Kies een rang uit de dropdown.');
    const opm = i.options.getString('reden');
    const m = await getMember(i, user); if (!m) return;
    if (user.bot) return deny(i, 'Je kunt geen bots aannemen.');
    const eerdereOntslag = db.getDismissal(user.id);
    if (rankIdx(m) !== -1) return deny(i, `${user} heeft al een rang (**${ranks[rankIdx(m)].name}**). Gebruik /promo of /demote.`);
    if (!(myIdx(i) > idx)) return deny(i, 'Je kunt alleen rangen geven die lager zijn dan je eigen rang.');

    const rank = rankRole(i, idx);
    const gang = i.guild.roles.cache.get(config.gangRoleId);
    if (!rank || !gang) return deny(i, 'Een rol uit config.js bestaat niet in deze server. Check de ID\'s.');
    const lc = leadChange(i, m, idx);
    const toAdd = [gang, rank, ...(lc?.add ? [lc.role] : [])];
    if (!(await checkRoles(i, toAdd))) return;
    const ontslagenRol = config.ontslagenRoleId ? i.guild.roles.cache.get(config.ontslagenRoleId) : null;
    if (ontslagenRol && m.roles.cache.has(ontslagenRol.id) && !(await checkRoles(i, [ontslagenRol]))) return;

    // Max gangleden (/editmax): blokkeert NOOIT. Zit de gang daarna boven het maximum, dan komt er een waarschuwing in lead-chat (zie updateMaxPanel).
    const max = db.data.maxMembers;
    const bovenMax = max > 0 && (await gangCount(i.guild)) >= max; // met deze aanname zitten we boven het maximum

    await m.roles.add(toAdd, `Aangenomen door ${i.user.tag}`);
    if (ontslagenRol && m.roles.cache.has(ontslagenRol.id)) await m.roles.remove(ontslagenRol, `Opnieuw aangenomen door ${i.user.tag}`);
    db.setHired(user.id, { date: Date.now(), by: i.user.id, rank: rank.name });
    const nickOk = await setGangNick(m, true, `Aangenomen door ${i.user.tag}`);
    const waarschuwingOntslag = eerdereOntslag ? `\n\n⚠️ **LET OP — EERDER ONTSLAGEN**\nDit lid is eerder ontslagen op <t:${Math.floor(eerdereOntslag.date / 1000)}:F> door <@${eerdereOntslag.by}>.\n**Reden destijds:** ${eerdereOntslag.reason}` : '';
    const e = embed('🌹 Welkom bij La Rosa Nera!', `Gefeliciteerd ${user}, je bent aangenomen!\n\n**Rang:** ${rank}${leadText(lc)}\n**Aangenomen door:** ${i.user}\n**Reden:** ${opm}${waarschuwingOntslag}`, config.logColor);
    await dm(user, e);
    await announce(i, client, 'aangenomen', e, `${user}`);
    if (bovenMax) i.followUp({ content: `⚠️ Let op: met deze aanname zit de gang boven het maximum (**${max}**). De aanname is gewoon doorgegaan; de leiding ziet de waarschuwing in lead-chat.`, flags: E }).catch(() => {});
    if (!nickOk) i.followUp({ content: `⚠️ De bijnaam van ${user} kon niet worden aangepast (bot-rol te laag, of de bot mist de permissie *Bijnamen beheren*). Pas hem handmatig aan naar \`${config.namePrefix}naam\`.`, flags: E }).catch(() => {});
    logAction(client, i, '✅ Aangenomen', `${user} aangenomen als **${rank.name}**.\nReden: ${opm}${eerdereOntslag ? `\n⚠️ Eerder ontslagen: ${eerdereOntslag.reason}` : ''}`);
    scheduleLedenlijst(client, i.guild);
  },
});

// ---------- /ontslagen ----------
commands.push({
  level: 'lead',
  data: new SlashCommandBuilder().setName('ontslagen').setDescription('Zet een lid uit La Rosa Nera (verwijdert alle rang-rollen)')
    .addUserOption((o) => o.setName('user').setDescription('Speler').setRequired(true))
    .addStringOption((o) => o.setName('reden').setDescription('Reden').setRequired(true)),
  async execute(i, client) {
    await i.deferReply({ flags: E });
    const user = i.options.getUser('user');
    const reden = i.options.getString('reden');
    const m = await getMember(i, user); if (!m) return;
    const cur = rankIdx(m);
    if (user.id === i.user.id) return deny(i, 'Je kunt jezelf niet ontslaan.');
    if (cur !== -1 && !(myIdx(i) > cur)) return deny(i, 'Je kunt alleen leden met een lagere rang dan jij ontslaan.');

    const roles = config.dienstRoleIds.map((id) => i.guild.roles.cache.get(id)).filter((r) => r && m.roles.cache.has(r.id));
    if (!roles.length) return deny(i, `${user} heeft geen gangrollen.`);
    if (!(await checkRoles(i, roles))) return;
    const ontslagenRol = config.ontslagenRoleId ? i.guild.roles.cache.get(config.ontslagenRoleId) : null;
    if (config.ontslagenRoleId && !ontslagenRol) return deny(i, 'De ingestelde rol Ontslagen ganglid bestaat niet. Controleer ontslagenRoleId in config.js.');
    if (ontslagenRol && !m.roles.cache.has(ontslagenRol.id) && !(await checkRoles(i, [ontslagenRol]))) return;

    await m.roles.remove(roles, `Ontslagen door ${i.user.tag}: ${reden}`);
    if (ontslagenRol && !m.roles.cache.has(ontslagenRol.id)) await m.roles.add(ontslagenRol, `Ontslagen door ${i.user.tag}: ${reden}`);
    db.setDismissal(user.id, { date: Date.now(), by: i.user.id, reason: reden, previousRank: cur !== -1 ? ranks[cur].name : 'geen' });
    const gewisteWarns = await clearWarnsOnDismissal(client, i.guild, user.id, `Ontslagen door ${i.user.tag}: warns gewist`).catch(() => 0);
    await ensureInwoner(i, m, 'Ontslagen: terug naar Inwoner');
    const nickOk = await setGangNick(m, false, `Ontslagen door ${i.user.tag}`);
    const e = embed('📤 Ontslagen', `**Speler:** ${user}\n**Vorige rang:** ${cur !== -1 ? ranks[cur].name : 'geen'}\n**Door:** ${i.user}\n**Reden:** ${reden}\n**Verwijderde rollen:** ${roles.map((r) => r.name).join(', ')}`);
    await dm(user, e);
    await announce(i, client, 'ontslagen', e);
    if (!nickOk) i.followUp({ content: `⚠️ De bijnaam van ${user} kon niet worden aangepast (bot-rol te laag, of de bot mist de permissie *Bijnamen beheren*). Haal \`${config.namePrefix.trim()}\` handmatig weg.`, flags: E }).catch(() => {});
    logAction(client, i, '❌ Ontslagen', `${user} ontslagen.\nReden: ${reden}${gewisteWarns ? `\n🧹 ${gewisteWarns} warn(s) uit het warn-overzicht gehaald.` : ''}`);
    if (db.removeAbsent(user.id)) updateAfwezigPanel(client).catch(() => {});
    scheduleLedenlijst(client, i.guild);
  },
});

// ---------- /promo & /demote (stappen = aantal rangen omhoog/omlaag) ----------
function stepCommand(kind) {
  const up = kind === 'promo';
  return {
    level: 'lead',
    data: new SlashCommandBuilder().setName(kind).setDescription(up ? 'Promoot een lid een aantal rangen omhoog' : 'Degradeer een lid een aantal rangen omlaag')
      .addIntegerOption((o) => o.setName('stappen').setDescription(up ? 'Aantal rangen omhoog' : 'Aantal rangen omlaag').setRequired(true).setMinValue(1).setMaxValue(ranks.length - 1))
      .addUserOption((o) => o.setName('user').setDescription('Speler').setRequired(true))
      .addStringOption((o) => o.setName('reden').setDescription(up ? 'Reden / felicitatie' : 'Reden').setRequired(true)),
    async execute(i, client) {
      await i.deferReply({ flags: E });
      const user = i.options.getUser('user');
      const reden = i.options.getString('reden');
      const stappen = i.options.getInteger('stappen');
      const m = await getMember(i, user); if (!m) return;
      const cur = rankIdx(m);
      if (cur === -1) return deny(i, `${user} heeft nog geen rang.${up ? ' Gebruik eerst /aangenomen.' : ''}`);
      if (!(myIdx(i) > cur)) return deny(i, `Je kunt alleen leden met een lagere rang dan jij ${up ? 'promoten' : 'degraderen'}.`);
      const idx = up ? cur + stappen : cur - stappen;
      if (up) {
        if (idx > ranks.length - 1) return deny(i, `${user} kan maximaal **${ranks.length - 1 - cur}** stap(pen) omhoog (hoogste rang: **${ranks[ranks.length - 1].name}**).`);
        if (!(myIdx(i) > idx)) return deny(i, 'Je kunt niemand promoten naar je eigen rang of hoger.');
      } else if (idx < 0) {
        return deny(i, `${user} kan maximaal **${cur}** stap(pen) omlaag (laagste rang: **${ranks[0].name}**). Gebruik /ontslagen als je diegene eruit wilt zetten.`);
      }

      const newRole = rankRole(i, idx);
      const lc = leadChange(i, m, idx);
      if (!(await checkRoles(i, [newRole, rankRole(i, cur), lc?.role]))) return;
      await setRank(i, m, idx, `${up ? 'Promo' : 'Demote'} door ${i.user.tag}: ${reden}`);

      const e = up
        ? embed('📈 Promotie', `${user} is gepromoveerd!\n\n**${ranks[cur].name}** ➜ ${newRole}${leadText(lc)}\n**Door:** ${i.user}\n**Reden:** ${reden}`, config.logColor)
        : embed('📉 Degradatie', `${user} is gedegradeerd.\n\n**${ranks[cur].name}** ➜ ${newRole}${leadText(lc)}\n**Door:** ${i.user}\n**Reden:** ${reden}`, config.darkColor);
      await dm(user, e);
      await announce(i, client, up || !config.channels.demoties ? 'promoties' : 'demoties', e, `${user}`);
      logAction(client, i, up ? '📈 Promotie' : '📉 Degradatie', `${user} ${up ? 'gepromoveerd' : 'gedegradeerd'} van **${ranks[cur].name}** naar **${ranks[idx].name}**.\nReden: ${reden}`);
      scheduleLedenlijst(client, i.guild);
    },
  };
}
commands.push(stepCommand('promo'), stepCommand('demote'));

// ---------- /ranglijst ----------
commands.push({
  level: 'everyone',
  data: new SlashCommandBuilder().setName('ranglijst').setDescription('Toon alle La Rosa Nera-leden per rang').addStringOption(addZicht),
  async execute(i) {
    await i.deferReply({ ...vis(i) });
    const embeds = await buildLedenlijst(i.guild);
    return i.editReply({ embeds });
  },
});

// Wisselt Actief <-> Non-actief. on = true: Actief erbij, Non-actief eraf (/aanwezig). on = false: andersom (/afwezig).
// member = wie de rollen krijgt (standaard degene die de interactie doet; bij goedkeuring is dat de aanvrager).
// true = gelukt of niets te doen.
async function setActief(i, on, reason, member = i.member) {
  const get = (id) => (id ? i.guild.roles.cache.get(id) : null);
  const actief = get(config.actiefRoleId);
  const nonActief = get(config.nonActiefRoleId);
  const give = on ? actief : nonActief;
  const take = on ? nonActief : actief;
  let ok = true;
  try { if (give && !member.roles.cache.has(give.id)) await member.roles.add(give, reason); } catch { ok = false; }
  try { if (take && member.roles.cache.has(take.id)) await member.roles.remove(take, reason); } catch { ok = false; }
  return ok;
}

// ---------- Afwezigheid-goedkeuring ----------
// Leden onder Kader (geen Kader-/management-/volledige-toegang-rol) moeten hun afwezigheid laten goedkeuren door Caporegime Jefe of hoger.
// Tot die tijd staat de afwezigheid als "wacht op goedkeuring" in het overzicht en blijven de Actief/Non-actief-rollen ongemoeid.
const needsApproval = (m) => config.afwezigApproval !== false && !hasLevel(m, 'lead');
const canApproveAfw = (m) => isFullAccess(m) || [...(config.managementRoleIds || []), ...(config.afwezigApproverRoleIds || [])].some((id) => id && m.roles.cache.has(id));
const afwKanaalKey = () => (config.channels.afwezig ? 'afwezig' : config.channels.afwezigOverzicht ? 'afwezigOverzicht' : 'logs');

// Haalt het aanvraag-bericht weg (note = null) of vervangt het door een melding zonder knoppen
async function clearRequestMsg(client, entry, note = null) {
  const r = entry?.request;
  if (!r) return;
  const ch = client.channels.cache.get(r.channelId) || await client.channels.fetch(r.channelId).catch(() => null);
  const msg = ch?.messages ? await ch.messages.fetch(r.messageId).catch(() => null) : null;
  if (!msg) return;
  if (note) await msg.edit({ content: null, embeds: [embed('🚫 Aanvraag ingetrokken', note, config.darkColor)], components: [], allowedMentions: { parse: [] } }).catch(() => {});
  else await msg.delete().catch(() => {});
}

// Plaatst de aanvraag met knoppen en tagt de goedkeurders (Caporegime Jefe, Consigliere, Subjefe, El Jefe)
async function postAfwezigRequest(client, user) {
  const entry = db.data.absent[user.id];
  if (!entry) return false;
  const isEdit = !!entry.voorstel;
  const v = entry.voorstel || entry;
  await clearRequestMsg(client, entry); // eerdere aanvraag van dit lid vervangen
  const roleIds = (config.afwezigApproverRoleIds || []).filter(Boolean);
  let desc = `${user} (\`${user.username}\`) ${isEdit ? 'wil de afwezigheid **wijzigen**' : 'meldt zich **afwezig**'} en heeft goedkeuring nodig.\n\n📅 **Van:** ${v.van}  ➜  **Tot:** ${v.tot}\n📝 **Reden:** ${v.reden}`;
  if (isEdit) desc += `\n\n*Huidige (goedgekeurde) afwezigheid:* ${entry.van} t/m ${entry.tot} (${entry.reden})`;
  desc += '\n\n*Goedkeuren of afkeuren kan door Caporegime Jefe of hoger.*';
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`afw_ok:${user.id}`).setLabel('Goedkeuren').setEmoji('✅').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`afw_no:${user.id}`).setLabel('Afkeuren').setEmoji('❌').setStyle(ButtonStyle.Danger),
  );
  const msg = await sendToChannel(client, afwKanaalKey(), {
    content: roleIds.map((id) => `<@&${id}>`).join(' ') || undefined,
    embeds: [embed(isEdit ? '✏️ Wijziging afwezigheid' : '🏖️ Afwezigheidsaanvraag', desc, config.darkColor)],
    components: [row],
    allowedMentions: { roles: roleIds },
  });
  if (!msg) return false;
  db.setAbsent(user.id, { ...db.data.absent[user.id], request: { channelId: msg.channelId, messageId: msg.id } });
  return true;
}

// Gedeelde afhandeling van een nieuwe/gewijzigde afwezigheid (slash-command én formulier onder het overzicht).
// i moet al deferred zijn. edit = er is al een afwezigheid (aanpassen).
async function submitAbsence(i, client, { reden, van, tot, edit }) {
  const uid = i.user.id;
  const cur = db.data.absent[uid];
  const pv = parseNL(van), pt = parseNL(tot);
  if (pv && pt && pt < pv) return deny(i, 'De einddatum ligt voor de startdatum.');
  if (edit && !cur) return deny(i, 'Je staat niet meer afwezig gemeld.');
  if (!edit && cur) return deny(i, 'Je staat al afwezig gemeld. Gebruik **Afwezigheid aanpassen**.');
  const unchanged = (o) => o && reden === o.reden && van === o.van && tot === o.tot;

  // ----- Geen goedkeuring nodig (Kader / management): direct actief zoals voorheen -----
  if (!needsApproval(i.member)) {
    if (edit) {
      const origineel = cur.origineel || { reden: cur.reden, van: cur.van, tot: cur.tot };
      if (unchanged(cur) && !cur.voorstel && cur.status !== 'pending') return i.editReply('Er is niets gewijzigd.');
      await clearRequestMsg(client, cur, `${i.user} heeft de afwezigheid direct aangepast.`);
      db.setAbsent(uid, { reden, van, tot, date: cur.date, tag: i.user.username, origineel, aangepast: Date.now() });
    } else {
      db.data.absences.push({ userId: uid, reden, van, tot, date: Date.now() });
      db.setAbsent(uid, { reden, van, tot, date: Date.now(), tag: i.user.username, origineel: { reden, van, tot } });
    }
    const panelOk = await refreshAfwezig(client);
    const roleOk = await setActief(i, false, edit ? 'Afwezigheid aangepast' : 'Afwezig gemeld');
    await i.editReply({ content: `${edit ? '✏️ Je afwezigheid is aangepast' : '🏖️ Je bent afwezig gemeld'} (**${van}** t/m **${tot}**).${panelOk ? '' : ' (Overzicht kon niet worden bijgewerkt.)'}` });
    if (!roleOk) i.followUp({ content: ROLE_WARN, flags: E }).catch(() => {});
    if (edit) logAction(client, i, '✏️ Afwezigheid aangepast', `${i.user} paste de afwezigheid aan.\n**Eerst:** ${cur.van} t/m ${cur.tot} (${cur.reden})\n**Nu:** ${van} t/m ${tot} (${reden})`);
    else logAction(client, i, '🏖️ Afwezig gemeld', `${i.user} meldt zich afwezig van **${van}** tot **${tot}**.\nReden: ${reden}`);
    return;
  }

  // ----- Goedkeuring nodig -----
  let wijziging = false;
  if (!edit) {
    db.data.absences.push({ userId: uid, reden, van, tot, date: Date.now() });
    db.setAbsent(uid, { reden, van, tot, date: Date.now(), tag: i.user.username, origineel: { reden, van, tot }, status: 'pending' });
  } else if (cur.status === 'pending') {
    // Aanvraag is nog niet beoordeeld: gewoon de aanvraag aanpassen
    if (unchanged(cur)) return i.editReply('Er is niets gewijzigd.');
    db.setAbsent(uid, { ...cur, reden, van, tot, tag: i.user.username, origineel: { reden, van, tot } });
  } else {
    // Al goedgekeurd: de huidige afwezigheid blijft gelden tot de wijziging is goedgekeurd
    if (unchanged(cur.voorstel || cur)) return i.editReply('Er is niets gewijzigd.');
    db.setAbsent(uid, { ...cur, tag: i.user.username, voorstel: { reden, van, tot, date: Date.now() } });
    wijziging = true;
  }
  const posted = await postAfwezigRequest(client, i.user);
  const panelOk = await refreshAfwezig(client);
  await i.editReply({ content: `⏳ ${wijziging ? 'Je wijziging' : 'Je afwezigheid'} (**${van}** t/m **${tot}**) is aangevraagd en wacht op goedkeuring van **Caporegime Jefe of hoger**. Je krijgt een DM zodra er een besluit is.${posted ? '' : '\n⚠️ De aanvraag kon niet in het kanaal worden geplaatst. Laat dit door de leiding regelen.'}${panelOk ? '' : ' (Overzicht kon niet worden bijgewerkt.)'}` });
  logAction(client, i, wijziging ? '⏳ Wijziging afwezigheid aangevraagd' : '⏳ Afwezigheid aangevraagd', `${i.user} vraagt afwezigheid aan van **${van}** tot **${tot}**.\nReden: ${reden}`);
}

// ---------- /afwezig ----------
commands.push({
  level: 'gang',
  data: new SlashCommandBuilder().setName('afwezig').setDescription('Meld je afwezig')
    .addStringOption((o) => o.setName('reden').setDescription('Reden van afwezigheid').setRequired(true))
    .addStringOption((o) => o.setName('van').setDescription('Vanaf wanneer? (bijv. 12-11-2026)').setRequired(true))
    .addStringOption((o) => o.setName('tot').setDescription('Tot wanneer? (bijv. 15-11-2026)').setRequired(true)),
  async execute(i, client) {
    const reden = i.options.getString('reden').trim();
    const van = i.options.getString('van').trim();
    const tot = i.options.getString('tot').trim();
    await i.deferReply({ flags: E });
    return submitAbsence(i, client, { reden, van, tot, edit: !!db.data.absent[i.user.id] });
  },
});

// ---------- /aanwezig (weer aanwezig melden) ----------
commands.push({
  level: 'gang',
  data: new SlashCommandBuilder().setName('aanwezig').setDescription('Meld je weer aanwezig (Actief-rol terug, Non-actief weg)'),
  async execute(i, client) {
    const oud = db.data.absent[i.user.id];
    if (!db.removeAbsent(i.user.id)) return deny(i, 'Je staat niet als afwezig gemeld.');
    clearRequestMsg(client, oud, `${i.user} is weer aanwezig.`).catch(() => {});
    // Geen los embed meer in het kanaal: alleen het ene overzicht-embed wordt bijgewerkt
    await i.deferReply({ flags: E });
    const panelOk = await updateAfwezigPanel(client).then(() => true).catch((err) => { console.error('Afwezig-overzicht bijwerken mislukt:', err.message); return false; });
    await i.editReply({ content: `✅ Je bent weer aanwezig.${panelOk && config.channels.afwezigOverzicht ? ` Het overzicht in <#${config.channels.afwezigOverzicht}> is bijgewerkt.` : ''}` });
    const roleOk = await setActief(i, true, 'Weer aanwezig gemeld');
    if (!roleOk) i.followUp({ content: '⚠️ Je Actief/Non-actief-rol kon niet worden gewisseld (bot-rol staat niet boven die rollen, of de bot mist *Rollen beheren*). Laat dit door een beheerder regelen.', flags: E }).catch(() => {});
    logAction(client, i, '✅ Weer aanwezig', `${i.user} is weer aanwezig.`);
  },
});

// ---------- porto aanpassen (gedeeld door /portochange en de knop onder het porto-bericht) ----------
const PORTO_RE = /^[0-9A-Za-z][0-9A-Za-z .,:-]{0,19}$/;
// i = interaction die al deferReply({ flags: E }) heeft gedaan, of nog niet beantwoord is (command)
async function applyPorto(i, client, freq) {
  const huidig = db.data.porto?.frequentie;
  if (huidig === freq && db.data.panels.porto) return i.editReply(`⛔ De porto staat al op **${freq}**.`);
  const old = db.setPorto(freq);
  try {
    const res = await updatePortoPanel(client);
    if (!res) throw new Error('Geen porto-kanaal ingesteld (channels.porto in config.js).');
  } catch (err) {
    return i.editReply(`⚠️ Frequentie opgeslagen (**${freq}**), maar het porto-bericht kon niet worden bijgewerkt: ${err.message}`);
  }
  await i.editReply(`✅ Porto gewijzigd naar **${freq}** en het porto-kanaal is bijgewerkt.`);
  logAction(client, i, '📻 Porto gewijzigd', `Van **${old ?? 'onbekend'}** naar **${freq}**.`);
}

// ---------- /portochange (blijft werken naast de knop) ----------
commands.push({
  level: 'staff',
  data: new SlashCommandBuilder().setName('portochange').setDescription('Wijzig de gang porto (past het porto-kanaal aan)')
    .addStringOption((o) => o.setName('frequentie').setDescription('Nieuwe frequentie, bijv. 642').setRequired(true).setMaxLength(20)),
  async execute(i, client) {
    const freq = i.options.getString('frequentie').trim();
    if (!PORTO_RE.test(freq)) return deny(i, 'Ongeldige frequentie. Gebruik alleen cijfers/letters, bijv. `642`.');
    await i.deferReply({ flags: E });
    return applyPorto(i, client, freq);
  },
});

// Knop "Porto aanpassen": zelfde rechten als /portochange (staff = Kader of Caporegime Jefe en hoger)
components.push({
  match: (id) => id === 'porto_change',
  async execute(i) {
    if (!hasLevel(i.member, 'staff')) return deny(i, 'Alleen het Kader of Caporegime Jefe en hoger kan de porto aanpassen.');
    const input = new TextInputBuilder().setCustomId('freq').setLabel('Nieuwe frequentie').setStyle(TextInputStyle.Short)
      .setRequired(true).setMaxLength(20).setPlaceholder('bijv. 642');
    const cur = db.data.porto?.frequentie;
    if (cur) input.setValue(String(cur).slice(0, 20));
    return i.showModal(new ModalBuilder().setCustomId('porto_modal').setTitle('Porto aanpassen').addComponents(new ActionRowBuilder().addComponents(input)));
  },
});
components.push({
  match: (id) => id === 'porto_modal',
  async execute(i, client) {
    if (!hasLevel(i.member, 'staff')) return deny(i, 'Alleen het Kader of Caporegime Jefe en hoger kan de porto aanpassen.');
    const freq = i.fields.getTextInputValue('freq').trim();
    if (!PORTO_RE.test(freq)) return deny(i, 'Ongeldige frequentie. Gebruik alleen cijfers/letters, bijv. `642`.');
    await i.deferReply({ flags: E });
    return applyPorto(i, client, freq);
  },
});

// ---------- Afwezig-dropdown onder het overzicht (voor alle La Rosa Nera-leden) ----------
const todayNL = () => new Date().toLocaleDateString('nl-NL', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Amsterdam' }).replace(/\//g, '-');
const parseNL = (t) => { const m = /^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{4})$/.exec(String(t).trim()); return m ? Date.UTC(+m[3], +m[2] - 1, +m[1]) : null; };
const afwezigModal = (kind, cur) => {
  const f = (id, label, ph, val, style = TextInputStyle.Short, max = 100) => {
    const t = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setRequired(true).setMaxLength(max).setPlaceholder(ph);
    if (val) t.setValue(String(val).slice(0, max));
    return new ActionRowBuilder().addComponents(t);
  };
  return new ModalBuilder().setCustomId(`afw_modal_${kind}`).setTitle(kind === 'edit' ? 'Afwezigheid aanpassen' : 'Afwezig melden').addComponents(
    f('reden', 'Reden', 'bijv. vakantie / druk met school', cur?.reden, TextInputStyle.Paragraph, 300),
    f('van', 'Van (dd-mm-jjjj)', 'bijv. 12-11-2026', cur?.van || todayNL(), TextInputStyle.Short, 30),
    f('tot', 'Tot (dd-mm-jjjj)', 'bijv. 15-11-2026', cur?.tot, TextInputStyle.Short, 30),
  );
};
const ROLE_WARN = '⚠️ Je Actief/Non-actief-rol kon niet worden gewisseld (bot-rol staat niet boven die rollen, of de bot mist *Rollen beheren*). Laat dit door een beheerder regelen.';
const refreshAfwezig = (client) => updateAfwezigPanel(client).then(() => true).catch((err) => { console.error('Afwezig-overzicht bijwerken mislukt:', err.message); return false; });

components.push({
  match: (id) => id === 'afw_menu',
  async execute(i, client) {
    if (!hasLevel(i.member, 'gang')) return deny(i, 'Alleen La Rosa Nera-leden kunnen dit gebruiken.');
    const choice = i.values[0];
    const cur = db.data.absent[i.user.id];
    // Menu terugzetten naar "Kies een actie…" (anders blijft de gekozen optie staan en kun je hem niet nogmaals kiezen)
    const resetMenu = () => i.message.edit({ components: afwezigComponents() }).catch(() => {});
    if (choice === 'new') {
      if (cur) { resetMenu(); return deny(i, 'Je staat al afwezig gemeld. Kies **Afwezigheid aanpassen** om hem te verlengen/verkorten, of **annuleren**.'); }
      await i.showModal(afwezigModal('new')); return resetMenu();
    }
    if (choice === 'edit') {
      if (!cur) { resetMenu(); return deny(i, 'Je staat niet afwezig gemeld. Kies eerst **Afwezig melden**.'); }
      await i.showModal(afwezigModal('edit', cur.voorstel ? { ...cur, ...cur.voorstel } : cur)); return resetMenu();
    }
    if (choice === 'cancel') {
      if (!db.removeAbsent(i.user.id)) { resetMenu(); return deny(i, 'Je staat niet als afwezig gemeld.'); }
      clearRequestMsg(client, cur, `${i.user} heeft de afwezigheid geannuleerd.`).catch(() => {});
      await i.deferReply({ flags: E });
      const panelOk = await refreshAfwezig(client);
      const roleOk = await setActief(i, true, 'Afwezigheid geannuleerd');
      await i.editReply({ content: `✅ Je afwezigheid is geannuleerd, je bent weer aanwezig.${panelOk ? '' : ' (Overzicht kon niet worden bijgewerkt.)'}` });
      if (!roleOk) i.followUp({ content: ROLE_WARN, flags: E }).catch(() => {});
      return logAction(client, i, '✅ Afwezigheid geannuleerd', `${i.user} heeft de afwezigheid geannuleerd en is weer aanwezig.`);
    }
  },
});

components.push({
  match: (id) => id === 'afw_modal_new' || id === 'afw_modal_edit',
  async execute(i, client) {
    if (!hasLevel(i.member, 'gang')) return deny(i, 'Alleen La Rosa Nera-leden kunnen dit gebruiken.');
    const edit = i.customId === 'afw_modal_edit';
    const reden = i.fields.getTextInputValue('reden').trim();
    const van = i.fields.getTextInputValue('van').trim();
    const tot = i.fields.getTextInputValue('tot').trim();
    const cur = db.data.absent[i.user.id];
    if (edit && !cur) return deny(i, 'Je staat niet meer afwezig gemeld.');
    if (!edit && cur) return deny(i, 'Je staat al afwezig gemeld. Gebruik **Afwezigheid aanpassen**.');
    await i.deferReply({ flags: E });
    return submitAbsence(i, client, { reden, van, tot, edit });
  },
});

// Knoppen onder een afwezigheidsaanvraag: goedkeuren / afkeuren door Caporegime Jefe of hoger
components.push({
  match: (id) => /^afw_(ok|no):\d+$/.test(id),
  async execute(i, client) {
    const [, act, uid] = /^afw_(ok|no):(\d+)$/.exec(i.customId);
    if (!canApproveAfw(i.member)) return deny(i, 'Alleen **Caporegime Jefe of hoger** kan een afwezigheid goedkeuren of afkeuren.');
    if (uid === i.user.id && !isFullAccess(i.member)) return deny(i, 'Je kunt je eigen afwezigheid niet goed- of afkeuren. Laat dit door een ander met een goedkeurder-rol doen.');
    const cur = db.data.absent[uid];
    const pendingNew = cur?.status === 'pending';
    const pendingEdit = !!cur?.voorstel && !pendingNew;
    if (!cur || (!pendingNew && !pendingEdit) || cur.request?.messageId !== i.message.id) {
      await i.update({ components: [] }).catch(() => {});
      return i.followUp({ content: '⛔ Deze aanvraag is niet meer actueel (ingetrokken, aangepast of al beoordeeld).', flags: E }).catch(() => {});
    }
    await i.deferUpdate();
    const goed = act === 'ok';
    const v = pendingEdit ? cur.voorstel : cur;
    const member = await i.guild.members.fetch(uid).catch(() => null);
    let roleOk = true;
    if (goed) {
      if (pendingNew) db.setAbsent(uid, { ...cur, status: 'approved', goedgekeurdDoor: i.user.id, goedgekeurd: Date.now(), request: undefined });
      else {
        const origineel = cur.origineel || { reden: cur.reden, van: cur.van, tot: cur.tot };
        db.setAbsent(uid, { ...cur, reden: v.reden, van: v.van, tot: v.tot, origineel, aangepast: Date.now(), goedgekeurdDoor: i.user.id, goedgekeurd: Date.now(), voorstel: undefined, request: undefined });
      }
      if (member) roleOk = await setActief(i, false, `Afwezigheid goedgekeurd door ${i.user.tag}`, member);
    } else if (pendingNew) db.removeAbsent(uid);
    else db.setAbsent(uid, { ...cur, voorstel: undefined, request: undefined });
    await refreshAfwezig(client);

    const uitslag = goed ? '✅ Afwezigheid goedgekeurd' : '❌ Afwezigheid afgekeurd';
    const body = `<@${uid}>${pendingEdit ? ' (wijziging)' : ''}\n📅 **Van:** ${v.van}  ➜  **Tot:** ${v.tot}\n📝 **Reden:** ${v.reden}\n\n${goed ? '✅ Goedgekeurd' : '❌ Afgekeurd'} door ${i.user}`;
    const uitslagMsg = await i.editReply({ content: '', embeds: [embed(uitslag, body, goed ? config.logColor : config.darkColor)], components: [], allowedMentions: { parse: [] } });
    // Tijdelijke melding: wie het goed/afkeurde staat al in het grote overzicht, dus dit bericht verdwijnt vanzelf weer uit het kanaal
    setTimeout(() => (uitslagMsg?.delete ? uitslagMsg.delete() : i.message?.delete?.())?.catch?.(() => {}), 10 * 1000);
    if (member) dm(member.user, embed(uitslag, goed
      ? `Je afwezigheid (**${v.van}** t/m **${v.tot}**) is goedgekeurd door ${i.user.username}.${roleOk ? '' : '\n⚠️ Je Actief/Non-actief-rol kon niet worden gewisseld; laat dit door de leiding regelen.'}`
      : `Je afwezigheid (**${v.van}** t/m **${v.tot}**) is afgekeurd door ${i.user.username}.${pendingEdit ? ' Je huidige afwezigheid blijft gelden.' : ' Neem contact op met de leiding als je vragen hebt.'}`, goed ? config.logColor : config.darkColor));
    if (goed && !roleOk) i.followUp({ content: ROLE_WARN, flags: E }).catch(() => {});
    logAction(client, i, uitslag, `${i.user} heeft de afwezigheid van <@${uid}> ${goed ? 'goedgekeurd' : 'afgekeurd'} (${v.van} t/m ${v.tot}).`);
  },
});

// ---------- /editmax (max gangleden) ----------
commands.push({
  level: 'management',
  data: new SlashCommandBuilder().setName('editmax').setDescription('Wijzig het maximum aantal gangleden')
    .addIntegerOption((o) => o.setName('aantal').setDescription('Nieuw maximum (0 = onbeperkt)').setRequired(true).setMinValue(0).setMaxValue(999)),
  async execute(i, client) {
    const n = i.options.getInteger('aantal');
    const old = db.setMax(n);
    const fmt = (x) => (x > 0 ? `**${x}**` : '**onbeperkt**');
    await i.reply({ embeds: [embed('👥 Max gangleden', `Van ${fmt(old)} naar ${fmt(n)}.`)] });
    logAction(client, i, '👥 Max gangleden gewijzigd', `Van ${fmt(old)} naar ${fmt(n)}.`);
    scheduleLedenlijst(client, i.guild);
  },
});

module.exports = { commands, components };
