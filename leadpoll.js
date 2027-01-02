// La Rosa Nera | AFR – kader-stemmingen (/poll)
// /poll plaatst 1 embed in het lead-polls kanaal met een overzicht van alle leden en een dropdown-menu.
// Kader kiest een lid in het menu en krijgt (alleen zelf zichtbaar) de knoppen ✅ Promo, ❌ Demo en ➖ Neutraal.
// Is het hele kader (behalve het lid zelf) het eens over promo of demo, dan verschijnt de knop "Doorvoeren".
// Er wordt NOOIT automatisch een bericht geplaatst: alleen /poll doet dat. Daarna wordt dat ene bericht alleen bijgewerkt.
const { Events, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder } = require('discord.js');
const config = require('./config');
const db = require('./db');
const { isGangExcluded, hasRoleOrHigher, hasLevel, isKaderOrHigher, embed, E, dm, canManageRole, sendToChannel, logAction, stripPrefix } = require('./utils');
const { scheduleLedenlijst } = require('./panels');
const { autoDismiss } = require('./gangactions');

const ranks = config.ranks; // laagste -> hoogste
const leadFrom = ranks.findIndex((r) => r.name === config.leadFromRank);
// Caporegime Jefe staat niet in de ladder: die telt als een halve stap boven Caporegime (promo = Consigliere, demo = Caporegime)
const jefe = (config.extraRanks || [])[0];
const JEFE_IDX = ranks.findIndex((r) => r.name === 'Caporegime') + 0.5;
const ladderIdx = (m) => { let idx = -1; ranks.forEach((r, n) => { if (m.roles.cache.has(r.id)) idx = n; }); return idx; };
const rankIdx = (m) => { const idx = ladderIdx(m); return jefe && m.roles.cache.has(jefe.id) && idx < JEFE_IDX ? JEFE_IDX : idx; };
const rankAt = (n) => (n === JEFE_IDX ? jefe : ranks[n]);
const rankText = (n) => (rankAt(n) ? `${rankAt(n).emoji} **${rankAt(n).name}**` : '*geen rang*');

// De 3 stemmen en hun reactie. promo/demote kunnen worden doorgevoerd, neutral niet (er verandert niets).
const KINDS = {
  promo: { label: 'Promo', long: 'Promotie', emoji: '✅' },
  demote: { label: 'Demo', long: 'Demotie', emoji: '❌' },
  neutral: { label: 'Neutraal', long: 'Neutraal', emoji: '➖' },
};
const KIND_KEYS = Object.keys(KINDS);

const polls = () => (db.data.memberPolls ||= {});
const kaderRoleIds = () => [...new Set([...(config.kaderRoleIds || []), config.leadRoleId].filter(Boolean))];
const isKader = (member) => !!member && !isGangExcluded(member) && isKaderOrHigher(member); // Kader-rol of hoger, zonder OWC
const excludedRoleIds = () => config.leadPoll?.excludedRoleIds || [];
const PREFIX = 'lp';
const cid = (action, targetId, kind) => `${PREFIX}:${action}:${targetId}:${kind}`;

// Wie krijgt een embed? Elk ganglid (rang of gangrol) onder Consigliere, geen bots, geen OWC.
const eligible = (m) => !m.user.bot && (rankIdx(m) !== -1 || m.roles.cache.has(config.gangRoleId)) && !isGangExcluded(m)
  && !excludedRoleIds().some((r) => m.roles.cache.has(r))
  && !(config.leadPoll?.excludedFromRoleId && hasRoleOrHigher(m, [config.leadPoll.excludedFromRoleId]));
const maxPromoIdx = ranks.length - 1;

// ---------- wie mag stemmen? ----------
// Iedereen met een kader-rol (geen bots), behalve het lid waar de stemming over gaat.
let membersFetchedAt = 0;
// Alle leden in pagina's van 1000 ophalen. Mislukt dat, dan een fout (nooit stilletjes doorgaan met een halve lijst).
async function loadMembers(guild, force = false) {
  if (!force && Date.now() - membersFetchedAt <= 5 * 60 * 1000) return;
  let after;
  for (;;) {
    const page = await guild.members.list({ limit: 1000, after });
    if (page.size < 1000) break;
    after = [...page.keys()].reduce((a, b) => (BigInt(a) > BigInt(b) ? a : b));
  }
  membersFetchedAt = Date.now();
}
async function electorate(guild, excludeId) {
  await loadMembers(guild).catch((err) => console.error('Leden ophalen mislukt:', err.message));
  return [...guild.members.cache.values()].filter((m) => !m.user.bot && m.id !== excludeId && isKader(m)).map((m) => m.id);
}
// votes = { userId: 'promo' | 'demote' | 'neutral' }. Alleen stemmen van huidige kaderleden tellen mee.
function tally(votes, voters) {
  const by = { promo: [], demote: [], neutral: [] };
  for (const v of voters) if (by[votes[v]]) by[votes[v]].push(v);
  const open = voters.filter((v) => !by[votes[v]]);
  const unanimousKind = voters.length > 0 ? KIND_KEYS.find((k) => by[k].length === voters.length) || null : null;
  return { by, open, total: voters.length, unanimousKind };
}

// ---------- plan: wat gebeurt er als dit wordt doorgevoerd? ----------
// - promotie zonder rang = start als Recluta; demotie op de laagste rang (of zonder rang) = ontslag (net als bij een automatische warn-demotie)
function plan(member, kind) {
  const cur = rankIdx(member);
  if (kind === 'neutral') return { ok: true, to: cur, text: '' };
  if (kind === 'promo') {
    const up = Math.floor(cur) + 1;
    if (up > maxPromoIdx) return { ok: false, text: '➜ *n.v.t.*' };
    return { ok: true, to: up, text: `➜ ${rankText(up)}` };
  }
  if (cur <= 0) return { ok: true, to: null, dismiss: true, text: '➜ **Uit LRN**' };
  const down = Math.ceil(cur) - 1;
  return { ok: true, to: down, text: `➜ ${rankText(down)}` };
}

// Rang veranderd sinds de stemmen? Dan zijn ze niet meer geldig. Geeft true terug als er gereset is.
function touch(poll, member) {
  if (!member) return false;
  const cur = rankIdx(member);
  const oldFormat = poll.votes && (poll.votes.promo !== undefined || poll.votes.demote !== undefined || poll.votes.ontslag !== undefined);
  if (poll.rankIdx !== cur || oldFormat || !poll.votes) { poll.rankIdx = cur; poll.votes = {}; db.save(); return true; }
  return false;
}

// ---------- het ene poll-bericht ----------
const score = (t) => `✅ ${t.by.promo.length}  ❌ ${t.by.demote.length}  ➖ ${t.by.neutral.length}`;
const ready = (t) => !!t.unanimousKind && t.unanimousKind !== 'neutral';
const naam = (m) => (stripPrefix(m.displayName || m.user.username).trim() || m.user.username).slice(0, 90);

function listMembers(guild) {
  return Object.values(polls()).map((p) => ({ p, m: guild.members.cache.get(p.targetId) }))
    .filter((x) => x.m && eligible(x.m))
    .sort((a, b) => (rankIdx(b.m) - rankIdx(a.m)) || naam(a.m).localeCompare(naam(b.m)));
}

async function buildBoard(guild) {
  const rows = [];
  for (const { p, m } of listMembers(guild)) {
    touch(p, m);
    rows.push({ p, m, t: tally(p.votes, await electorate(guild, p.targetId)) });
  }
  let text = 'Kies hieronder een lid om te stemmen.\n-# ✅ promo · ❌ demo · ➖ neutraal · 🟢 klaar om door te voeren';
  let rank = null, shown = 0;
  for (const { p, m, t } of rows) {
    const r = rankIdx(m);
    let line = r !== rank ? `\n\n### ${rankText(r)}` : '';
    line += `\n${ready(t) ? '🟢 ' : ''}<@${p.targetId}> \u2003 ${score(t)}`;
    if (text.length + line.length > 3900) break;
    text += line; rank = r; shown++;
  }
  if (shown < rows.length) text += `\n\n…en nog ${rows.length - shown} (zie het menu)`;
  const components = [];
  for (let n = 0; n < rows.length && components.length < 5; n += 25) {
    const part = rows.slice(n, n + 25);
    components.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId(`${PREFIX}:pick:${components.length}`)
      .setPlaceholder(rows.length > 25 ? `Kies een lid (${n + 1}-${n + part.length})` : 'Kies een lid om te stemmen…')
      .addOptions(part.map(({ p, m, t }) => ({
        label: naam(m), value: p.targetId, emoji: ready(t) ? '🟢' : '🗳️',
        description: `${rankAt(rankIdx(m))?.name || 'Geen rang'} · ${score(t)}`.slice(0, 100),
      })))));
  }
  return { embeds: [embed('🗳️ Kader-stemming', text, config.logColor)], components };
}

// Het persoonlijke stemscherm (alleen zichtbaar voor wie het opent)
async function voteView(guild, poll, userId, note = '') {
  const m = guild.members.cache.get(poll.targetId);
  touch(poll, m);
  const t = tally(poll.votes, await electorate(guild, poll.targetId));
  const mine = poll.votes[userId];
  const naar = (kind) => { const p = plan(m, kind); return !p.ok ? 'niet mogelijk' : p.dismiss ? '**uit LRN**' : `naar ${rankText(p.to)}`; };
  const text = [
    `## <@${poll.targetId}>`,
    `Huidige rang: ${rankText(rankIdx(m))}`,
    '',
    `✅ Promo ${naar('promo')}`,
    `❌ Demo ${naar('demote')}`,
    '➖ Neutraal: er verandert niets',
    '',
    `**Stand:** ${score(t)}`,
    `**Jouw stem:** ${mine ? `${KINDS[mine].emoji} ${KINDS[mine].label}` : 'nog niet gestemd'}`,
    note,
  ].join('\n');
  const button = (kind) => new ButtonBuilder().setCustomId(cid('vote', poll.targetId, kind)).setLabel(KINDS[kind].label)
    .setEmoji(KINDS[kind].emoji).setStyle(mine === kind ? ButtonStyle.Primary : ButtonStyle.Secondary);
  const row = new ActionRowBuilder().addComponents(KIND_KEYS.map(button));
  if (ready(t) && plan(m, t.unanimousKind).ok) {
    row.addComponents(new ButtonBuilder().setCustomId(cid('go', poll.targetId, t.unanimousKind))
      .setLabel(`${KINDS[t.unanimousKind].long} doorvoeren`).setEmoji('⚖️').setStyle(ButtonStyle.Success));
  }
  return { content: '', embeds: [embed(null, text, config.logColor).setFooter(null).setTimestamp(null)], components: [row] };
}

// ---------- plaatsen (alleen via /poll) en bijwerken (alleen bewerken) ----------
let lock = Promise.resolve();
const queue = (fn) => { const job = lock.then(fn); lock = job.catch(() => {}); return job; };

async function deleteMessage(client, channelId, messageId) {
  const ch = channelId && messageId ? await client.channels.fetch(channelId).catch(() => null) : null;
  await ch?.messages.delete(messageId).catch(() => {});
}
// Ruimt de berichten van het oude systeem op (1 embed per lid + het losse overzicht)
async function removeOldMessages(client) {
  for (const p of Object.values(polls())) {
    if (!p.messageId) continue;
    await deleteMessage(client, p.channelId, p.messageId);
    delete p.messageId; delete p.channelId;
  }
  const old = db.data.pollOverview;
  for (const id of old?.messageIds || []) await deleteMessage(client, old.channelId, id);
  delete db.data.pollOverview; db.save();
}

// /poll: 1 nieuw bericht onderaan het kanaal. Bestaande stemmen blijven staan.
function sync(client, guild) {
  return queue(async () => {
    const ch = config.channels.leadPolls ? await client.channels.fetch(config.channels.leadPolls).catch(() => null) : null;
    if (!ch?.isTextBased?.()) throw new Error('Ik kan het lead-polls kanaal niet vinden (check `channels.leadPolls` in config.js en de bot-rechten).');
    await loadMembers(guild, true);
    const want = [...guild.members.cache.values()].filter(eligible);
    if (!want.length) throw new Error('Er zijn geen leden om over te stemmen.');
    for (const id of Object.keys(polls())) if (!want.some((m) => m.id === id)) delete polls()[id];
    for (const m of want) polls()[m.id] ||= { targetId: m.id, rankIdx: rankIdx(m), votes: {} };
    await removeOldMessages(client);
    const old = db.data.pollBoard;
    const sent = await ch.send(await buildBoard(guild));
    db.data.pollBoard = { channelId: sent.channelId, messageId: sent.id }; db.save();
    if (old) await deleteMessage(client, old.channelId, old.messageId);
    return { count: want.length, channelId: sent.channelId };
  });
}

// Bewerkt het bestaande bericht. Is het verwijderd, dan blijft het weg tot iemand /poll typt.
function refreshBoard(client) {
  return queue(async () => {
    const ref = db.data.pollBoard;
    const guild = client.guilds.cache.get(config.guildId);
    if (!ref || !guild) return null;
    await loadMembers(guild);
    const ch = await client.channels.fetch(ref.channelId).catch(() => null);
    const msg = ch ? await ch.messages.fetch(ref.messageId).catch(() => null) : null;
    if (!msg) return null;
    await msg.edit(await buildBoard(guild));
    return { refreshed: 1 };
  });
}
const refreshAllPolls = (client) => refreshBoard(client);

// ---------- doorvoeren ----------
const post = async (client, keys, payload) => {
  for (const k of keys) { if (config.channels[k]) { const msg = await sendToChannel(client, k, payload); if (msg) return msg; } }
  return sendToChannel(client, 'logs', payload);
};
const roleOf = (guild, rid) => (rid ? guild.roles.cache.get(rid) : null);

async function run(client, guild, poll, kind, i, t) {
  const m = await guild.members.fetch(poll.targetId).catch(() => null);
  if (!m) return { ok: false, text: 'Dit lid zit niet meer in de server.' };
  const cur = rankIdx(m);
  if (cur !== poll.rankIdx) return { ok: false, text: 'De rang van dit lid is veranderd. De stemmen zijn gereset, stem opnieuw.' };
  const p = plan(m, kind);
  if (!p.ok) return { ok: false, text: 'Deze actie is niet (meer) mogelijk.' };
  const n = t.by[kind].length;
  const reden = 'Kader-stemming (unaniem)';
  const stemming = `**Stemming:** unaniem kader (${n}/${t.total})`;
  const door = `Kader-stemming, doorgevoerd door <@${i.user.id}>`;

  if (p.dismiss) { // demotie op de laagste rang = uit de gang
    const res = await autoDismiss(client, guild, m, cur, { reden, door, discordKick: false, fallbackChannel: null });
    if (!res.ok) return { ok: false, text: res.text };
    logAction(client, i, '📤 Ontslagen (kader-stemming)', `${m} ontslagen na unaniem kader-akkoord (${n}/${t.total}): demotie op de laagste rang.`);
    return { ok: true, dismissed: true, text: `ontslag van ${m.user.username}`, short: `📤 ${m} is uit de gang gezet.` };
  }

  const up = kind === 'promo';
  const idx = p.to;
  const newRole = roleOf(guild, ranks[idx].id);
  const oldRole = cur === -1 ? null : roleOf(guild, rankAt(cur).id);
  if (!newRole || (cur !== -1 && !oldRole)) return { ok: false, text: 'Een rang-rol uit config.js bestaat niet in deze server.' };
  const lead = roleOf(guild, config.leadRoleId);
  const wantLead = lead && leadFrom !== -1 ? idx >= leadFrom : null;
  const lc = lead && wantLead !== null && wantLead !== m.roles.cache.has(lead.id) ? { role: lead, add: wantLead } : null;
  for (const r of [newRole, oldRole, lc?.role]) {
    if (r && !canManageRole(guild, r)) return { ok: false, text: `Ik kan de rol **${r.name}** niet beheren. Zet de bot-rol in Serverinstellingen > Rollen **boven** deze rol.` };
  }
  const why = `${up ? 'Promo' : 'Demote'} via kader-stemming (doorgevoerd door ${i.user.tag})`;
  try {
    for (const r of [...ranks, ...(config.extraRanks || [])]) if (r.id !== newRole.id && m.roles.cache.has(r.id)) await m.roles.remove(r.id, why);
    if (!m.roles.cache.has(newRole.id)) await m.roles.add(newRole, why);
    const inwoner = roleOf(guild, config.inwonerRoleId);
    if (inwoner && !m.roles.cache.has(inwoner.id)) await m.roles.add(inwoner, why).catch(() => {});
    if (lc) await (lc.add ? m.roles.add(lc.role, why) : m.roles.remove(lc.role, why));
  } catch (err) { return { ok: false, text: `Rollen aanpassen mislukt: ${err.message}` }; }

  const oldName = rankAt(cur)?.name || 'geen rang';
  const leadText = lc ? `\n**Leiding-rol:** ${lc.add ? '➕' : '➖'} ${lc.role}` : '';
  const e = up
    ? embed('📈 Promotie', `${m} is gepromoveerd!\n\n**${oldName}** ➜ ${newRole}${leadText}\n**Door:** ${door}\n${stemming}\n**Reden:** ${reden}`, config.logColor)
    : embed('📉 Degradatie', `${m} is gedegradeerd.\n\n**${oldName}** ➜ ${newRole}${leadText}\n**Door:** ${door}\n${stemming}\n**Reden:** ${reden}`, config.darkColor);
  await dm(m.user, e);
  await post(client, up || !config.channels.demoties ? ['promoties'] : ['demoties'], { content: `${m}`, embeds: [e] });
  logAction(client, i, up ? '📈 Promotie (kader-stemming)' : '📉 Degradatie (kader-stemming)', `${m} ${up ? 'gepromoveerd' : 'gedegradeerd'} van **${oldName}** naar **${ranks[idx].name}** na unaniem kader-akkoord (${n}/${t.total}).`);
  scheduleLedenlijst(client, guild);
  return { ok: true, text: `${KINDS[kind].long.toLowerCase()}: ${oldName} ➜ ${ranks[idx].name}`, short: `${up ? '📈' : '📉'} ${m}: **${oldName}** ➜ **${ranks[idx].name}**` };
}

// ---------- menu + knoppen ----------
const busy = new Set();
const reply = (i, content) => ((i.deferred || i.replied) ? i.followUp({ content, flags: E }) : i.reply({ content, flags: E }));

async function onInteraction(i, client) {
  const [, action, arg, kind] = i.customId.split(':');
  const targetId = action === 'pick' ? i.values?.[0] : arg;
  const poll = polls()[targetId];
  if (!['pick', 'vote', 'go'].includes(action) || !poll) return reply(i, '⛔ Dit werkt niet meer. Typ `/poll` voor een nieuwe stemming.');
  if (!isKader(i.member)) return reply(i, '⛔ Alleen het **kader** kan stemmen.');
  if (i.user.id === targetId) return reply(i, '⛔ Je kunt niet over jezelf stemmen.');
  const live = i.guild.members.cache.get(targetId);
  if (!live || !eligible(live)) return reply(i, '⛔ Dit lid doet niet meer mee in de stemming.');

  if (action === 'pick') {
    await i.deferReply({ flags: E });
    await i.editReply(await voteView(i.guild, poll, i.user.id));
    return refreshBoard(client); // zet ook het menu weer op "Kies een lid"
  }
  if (action === 'vote') {
    if (!KINDS[kind]) return null;
    await i.deferUpdate();
    touch(poll, live);
    if (poll.votes[i.user.id] === kind) delete poll.votes[i.user.id]; // nog een keer klikken = stem intrekken
    else poll.votes[i.user.id] = kind;
    db.save();
    await i.editReply(await voteView(i.guild, poll, i.user.id));
    return refreshBoard(client);
  }

  if (!hasLevel(i.member, 'lead')) return reply(i, '⛔ Alleen leden van het **kader** kunnen doorvoeren.');
  if (busy.has(targetId)) return reply(i, '⏳ Er wordt al iets doorgevoerd voor dit lid.');
  busy.add(targetId);
  try {
    await i.deferUpdate();
    const changed = touch(poll, live);
    const t = tally(poll.votes, await electorate(i.guild, targetId));
    if (changed || t.unanimousKind !== kind) {
      await i.editReply(await voteView(i.guild, poll, i.user.id, '\n⛔ Het kader is het niet (meer) eens.'));
      return refreshBoard(client);
    }
    const res = await run(client, i.guild, poll, kind, i, t);
    if (!res.ok) return reply(i, `⛔ Doorvoeren mislukt: ${res.text}`);
    if (res.dismissed) delete polls()[targetId];
    else {
      const after = await i.guild.members.fetch(targetId).catch(() => null);
      poll.votes = {}; if (after) poll.rankIdx = rankIdx(after);
    }
    db.save();
    await i.editReply({ content: `✅ Doorgevoerd. ${res.short}`, embeds: [], components: [] });
    return refreshBoard(client);
  } finally { busy.delete(targetId); }
}

// ---------- events: alleen het bestaande bericht bijwerken ----------
let listeners = [];
let timer = null;
function init(client) {
  const later = () => { clearTimeout(timer); timer = setTimeout(() => refreshBoard(client).catch((e) => console.error('Poll bijwerken mislukt:', e.message)), 3000); };
  const changed = (m) => { if (m.guild.id === config.guildId && db.data.pollBoard) later(); };
  const updated = (a, b) => changed(b);
  client.on(Events.GuildMemberUpdate, updated);
  client.on(Events.GuildMemberRemove, changed);
  listeners = [[Events.GuildMemberUpdate, updated], [Events.GuildMemberRemove, changed]];
}
function destroy(client) {
  for (const [ev, fn] of listeners) client.removeListener(ev, fn);
  clearTimeout(timer); listeners = [];
}

module.exports = { init, destroy, sync, refreshAllPolls, refreshBoard, onInteraction, eligible, PREFIX, KINDS, plan, tally };
