// La Rosa Nera | AFR – kader-stemmingen (/poll)
// /poll plaatst in het lead-polls kanaal (config.channels.leadPolls) voor ELK ganglid een klein embedje (behalve de rangen in
// config.leadPoll.excludedRoleIds: El Jefe, Subjefe, Consigliere, Caporegime Jefe). Het KADER stemt met een reactie onder het embedje:
//   ✅ = promotie   ❌ = demotie   ➖ = neutraal (blijft zoals hij is)
// Je kiest 1 reactie; kies je een andere, dan verhuist je stem. Zijn ALLE kaderleden (behalve het lid zelf) het eens over promotie of
// demotie, dan verschijnt er een knop "Doorvoeren" onder het embedje.
// - Alles staat in data.json (db.data.memberPolls): werkt na een herstart door.
// - De embeds verdwijnen niet: wordt er een verwijderd, dan plaatst de bot hem terug (direct + elke 5 min controle).
// - Verandert de rang van een lid (ook handmatig), dan worden de stemmen van dat lid gereset.
const { Events, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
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
const KIND_BY_EMOJI = Object.fromEntries(KIND_KEYS.map((k) => [KINDS[k].emoji, k]));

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

// ---------- het stem-embedje per lid ----------
// Rang veranderd sinds de stemmen? Dan zijn ze niet meer geldig. Geeft true terug als er gereset is.
function touch(poll, member) {
  if (!member) return false;
  const cur = rankIdx(member);
  const oldFormat = poll.votes && (poll.votes.promo !== undefined || poll.votes.demote !== undefined || poll.votes.ontslag !== undefined);
  if (poll.rankIdx !== cur || oldFormat || !poll.votes) { poll.rankIdx = cur; poll.votes = {}; db.save(); return true; }
  return false;
}

async function buildPayload(poll, guild) {
  const member = guild.members.cache.get(poll.targetId);
  const voters = await electorate(guild, poll.targetId);
  const t = tally(poll.votes || {}, voters);
  const probe = member || { roles: { cache: { has: () => false } } };
  const cur = rankIdx(probe);
  const naar = (kind) => {
    const p = plan(probe, kind);
    if (!p.ok) return 'niet mogelijk';
    if (p.dismiss) return '**uit LRN**';
    return `naar ${rankText(p.to)}`;
  };
  const uk = t.unanimousKind;
  const status = !t.total ? '⚠️ Niemand mag hierover stemmen'
    : uk === 'neutral' ? '➖ Iedereen is neutraal: er verandert niets'
    : uk ? `🟢 **Iedereen is het eens: ${KINDS[uk].long.toLowerCase()}**\nKlik hieronder op *Doorvoeren*`
    : t.open.length ? `⏳ Gestemd: **${t.total - t.open.length} van ${t.total}**`
    : '⚖️ Iedereen heeft gestemd, maar het kader is het niet eens';
  const tekst = [
    `## <@${poll.targetId}>`,
    `Huidige rang: ${rankText(poll.rankIdx)}`,
    '',
    `### ✅  Promotie ${naar('promo')}`,
    `### ❌  Demotie ${naar('demote')}`,
    `### ➖  Niets doen (blijft ${rankAt(cur)?.name || 'zonder rang'})`,
    '',
    status,
    '-# Stem door op ✅, ❌ of ➖ onder dit bericht te klikken',
  ].join('\n');
  const e = embed(null, tekst, uk && uk !== 'neutral' ? config.logColor : config.color)
    .setFooter(null).setTimestamp(null);
  const components = [];
  if (uk && uk !== 'neutral' && plan(probe, uk).ok) {
    components.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(cid('go', poll.targetId, uk)).setLabel(`${KINDS[uk].long} doorvoeren`).setEmoji('⚖️').setStyle(ButtonStyle.Primary)));
  }
  return { embeds: [e], components };
}

// ---------- berichten plaatsen / terugzetten ----------
async function pollChannel(client) {
  const ch = config.channels.leadPolls ? await client.channels.fetch(config.channels.leadPolls).catch(() => null) : null;
  return ch?.isTextBased?.() ? ch : null;
}
// De bot zet zelf de 3 stem-reacties onder het embedje (alleen wat ontbreekt)
async function ensureReactions(msg) {
  for (const k of KIND_KEYS) {
    const r = msg.reactions.cache.get(KINDS[k].emoji);
    if (!r?.me) await msg.react(KINDS[k].emoji).catch(() => {});
  }
}

const busyMsg = new Set();
// Staat het bericht er nog? Zo niet, plaats het opnieuw. Geeft het bericht terug (of null).
async function ensureMessage(client, poll) {
  if (busyMsg.has(poll.targetId)) return null;
  busyMsg.add(poll.targetId);
  try {
    const ch = await client.channels.fetch(poll.channelId).catch(() => null);
    if (ch && poll.messageId) { const msg = await ch.messages.fetch({ message: poll.messageId, force: true }).catch(() => null); if (msg) return msg; }
    const guild = client.guilds.cache.get(config.guildId);
    const target = (await pollChannel(client)) || ch;
    if (!guild || !target) return null;
    poll.votes = {}; // nieuw bericht = nog geen reacties
    const sent = await target.send(await buildPayload(poll, guild)).catch((err) => { console.error('Poll plaatsen mislukt:', err.message); return null; });
    if (!sent) return null;
    poll.channelId = sent.channelId; poll.messageId = sent.id; db.save();
    await ensureReactions(sent);
    scheduleBottom(client); // nieuw embed staat onder het overzicht: overzicht weer naar beneden
    return sent;
  } finally { busyMsg.delete(poll.targetId); }
}
// clear = alle reacties weghalen (stemmen gereset) en de bot-reacties opnieuw zetten
async function refreshMessage(client, poll, { clear = false } = {}) {
  const guild = client.guilds.cache.get(config.guildId);
  if (!guild) return;
  let msg = await ensureMessage(client, poll);
  if (!msg) { // ensureMessage gaf null: bezig, of het bericht was er en is nu net geplaatst
    const ch = await client.channels.fetch(poll.channelId).catch(() => null);
    msg = ch ? await ch.messages.fetch({ message: poll.messageId, force: true }).catch(() => null) : null;
    if (!msg) return;
  }
  if (touch(poll, guild.members.cache.get(poll.targetId))) clear = true;
  if (clear) { await msg.reactions.removeAll().catch(() => {}); poll.votes = {}; db.save(); }
  await msg.edit(await buildPayload(poll, guild)).catch(() => {});
  await ensureReactions(msg);
  scheduleOverview(client); // stem/rang veranderd: overzicht meebewegen
}
async function removePoll(client, poll) {
  delete polls()[poll.targetId]; db.save(); // eerst uit de opslag, zodat het terugplaatsen niet ingrijpt
  const ch = await client.channels.fetch(poll.channelId).catch(() => null);
  const msg = ch ? await ch.messages.fetch({ message: poll.messageId }).catch(() => null) : null;
  await msg?.delete().catch(() => {});
  scheduleOverview(client);
}

// Leest de reacties onder het bericht en zet de stemmen daarnaar (voor als de bot uit stond, of na /poll).
async function reconcile(client, poll) {
  const guild = client.guilds.cache.get(config.guildId);
  const ch = await client.channels.fetch(poll.channelId).catch(() => null);
  const msg = ch ? await ch.messages.fetch({ message: poll.messageId, force: true }).catch(() => null) : null;
  if (!guild || !msg) return;
  const votes = {};
  for (const k of KIND_KEYS) {
    const r = msg.reactions.cache.get(KINDS[k].emoji);
    if (!r) continue;
    const users = await r.users.fetch().catch(() => null);
    for (const u of users?.values() || []) {
      if (u.bot) continue;
      const m = guild.members.cache.get(u.id) || await guild.members.fetch(u.id).catch(() => null);
      if (!isKader(m) || u.id === poll.targetId) { r.users.remove(u.id).catch(() => {}); continue; }
      if (votes[u.id]) { r.users.remove(u.id).catch(() => {}); continue; } // 1 stem per persoon: de eerste optie blijft
      votes[u.id] = k;
    }
  }
  poll.votes = votes; db.save();
}

// ---------- /poll: embeds voor alle gangleden aanmaken of bijwerken ----------
// onlyId = alleen dit lid. Geeft { created, refreshed, removed, failed } terug.
let syncLock = Promise.resolve();
function sync(client, guild, opts) {
  const job = syncLock.then(() => doSync(client, guild, opts));
  syncLock = job.catch(() => {});
  return job;
}
async function doSync(client, guild, { onlyId = null, progress = null } = {}) {
  const ch = await pollChannel(client);
  if (!ch) throw new Error('Ik kan het lead-polls kanaal niet vinden (check `channels.leadPolls` in config.js en de bot-rechten).');
  await loadMembers(guild, true);
  const all = [...guild.members.cache.values()];
  const want = all.filter((m) => (onlyId ? m.id === onlyId : true) && eligible(m)).sort((a, b) => rankIdx(b) - rankIdx(a));
  const metGangrol = all.filter((m) => !m.user.bot && m.roles.cache.has(config.gangRoleId));
  const res = { created: 0, refreshed: 0, removed: 0, failed: 0, gang: metGangrol.length, uitgesloten: metGangrol.filter((m) => !eligible(m)).length };
  let n = 0;
  for (const m of want) {
    let poll = polls()[m.id];
    try {
      if (!poll) {
        poll = polls()[m.id] = { targetId: m.id, tag: m.user.username, channelId: ch.id, messageId: null, rankIdx: rankIdx(m), votes: {}, last: null };
        const sent = await ch.send(await buildPayload(poll, guild));
        poll.messageId = sent.id; db.save();
        await ensureReactions(sent);
        res.created++;
      } else {
        await refreshMessage(client, poll);
        await reconcile(client, poll);
        await refreshMessage(client, poll);
        res.refreshed++;
      }
    } catch (err) {
      console.error(`Poll voor ${m.user.username} mislukt:`, err.message); res.failed++;
      if (poll && !poll.messageId) delete polls()[m.id];
    }
    if (progress && ++n % 5 === 0) progress(n, want.length)?.catch?.(() => {});
  }
  if (!onlyId) {
    for (const poll of Object.values(polls())) {
      const m = guild.members.cache.get(poll.targetId);
      if (!m || !eligible(m)) { await removePoll(client, poll); res.removed++; }
    }
  }
  // Overzicht altijd helemaal onderaan, onder alle stem-embeds
  if (!onlyId || res.created) {
    clearTimeout(overviewTimer); clearTimeout(bottomTimer);
    if (Object.keys(polls()).length) await replaceOverview(client, guild, ch).catch((err) => console.error('Overzicht plaatsen mislukt:', err.message));
  } else scheduleOverview(client);
  return res;
}

// ---------- /refresh: alle bestaande poll-embeds + het overzicht snel bijwerken ----------
// Parallel (5 tegelijk), zonder alle reacties opnieuw te lezen. Ontbrekende embeds voor nieuwe gangleden worden aangemaakt,
// embeds van leden die geen ganglid meer zijn opgeruimd. Doet niets als /poll nog nooit is gebruikt.
async function refreshAllPolls(client, guild) {
  if (!Object.keys(polls()).length) return null;
  const res = { refreshed: 0, removed: 0, created: 0 };
  try { await loadMembers(guild); } catch (err) { console.error('Leden ophalen mislukt:', err.message); return null; } // halve lijst = niets opruimen
  const list = Object.values(polls());
  const work = list.slice();
  const worker = async () => {
    for (let poll; (poll = work.shift());) {
      const m = guild.members.cache.get(poll.targetId);
      if (!m || !eligible(m)) { await removePoll(client, poll); res.removed++; continue; }
      await refreshMessage(client, poll).then(() => { res.refreshed++; }).catch(() => {});
    }
  };
  await Promise.all([worker(), worker(), worker(), worker(), worker()]);
  const missing = [...guild.members.cache.values()].filter((m) => eligible(m) && !polls()[m.id]);
  if (missing.length) { const r = await sync(client, guild).catch(() => null); if (r) res.created = r.created; }
  await refreshOverview(client);
  return res;
}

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

// ---------- knop: Doorvoeren ----------
const busy = new Set();
const reply = (i, content) => ((i.deferred || i.replied) ? i.editReply({ content }) : i.reply({ content, flags: E }));

async function onButton(i, client) {
  const [, action, targetId, kind] = i.customId.split(':');
  const poll = polls()[targetId];
  if (action !== 'go' || !poll || !KINDS[kind]) return reply(i, '⛔ Deze knop werkt niet meer. Gebruik `/poll` om de embeds te vernieuwen (stemmen doe je met de reacties).');
  if (!hasLevel(i.member, 'lead') || isGangExcluded(i.member)) return reply(i, '⛔ Alleen leden van het **kader** kunnen doorvoeren.'); // zelfde rechten als /poll
  if (i.user.id === targetId) return reply(i, '⛔ Je kunt jezelf niet doorvoeren.');
  if (busy.has(targetId)) return reply(i, '⏳ Er wordt al iets doorgevoerd voor dit lid.');
  busy.add(targetId);
  try {
    await i.deferReply({ flags: E });
    const live = i.guild.members.cache.get(targetId);
    if (touch(poll, live)) { await i.editReply({ content: '⛔ De rang van dit lid is veranderd, de stemmen zijn gereset.' }); return refreshMessage(client, poll, { clear: true }); }
    const t = tally(poll.votes || {}, await electorate(i.guild, targetId));
    if (t.unanimousKind !== kind) { await i.editReply({ content: '⛔ Het kader is het niet (meer) unaniem eens.' }); return refreshMessage(client, poll); }
    const res = await run(client, i.guild, poll, kind, i, t);
    if (!res.ok) return i.editReply({ content: `⛔ Doorvoeren mislukt: ${res.text}` });
    poll.votes = {};
    poll.last = { text: res.text, by: i.user.id, at: Date.now() };
    const after = await i.guild.members.fetch(targetId).catch(() => null);
    poll.rankIdx = after ? rankIdx(after) : poll.rankIdx;
    db.save();
    if (res.dismissed) await removePoll(client, poll); // geen ganglid meer: embed opruimen
    else await refreshMessage(client, poll, { clear: true });
    return i.editReply({ content: `✅ Doorgevoerd. ${res.short}` });
  } finally { busy.delete(targetId); }
}

// ---------- /overzicht: compact schema van alle stemmen ----------
const shortName = (guild, uid) => (stripPrefix(guild.members.cache.get(uid)?.displayName || uid).trim().split(/\s+/)[0] || uid).slice(0, 14);
async function buildOverview(client, guild) {
  const list = Object.values(polls()).map((p) => ({ p, m: guild.members.cache.get(p.targetId) })).filter((x) => x.m)
    .sort((a, b) => (rankIdx(b.m) - rankIdx(a.m)) || shortName(guild, a.p.targetId).localeCompare(shortName(guild, b.p.targetId)));
  const missing = new Map(); // kaderlid -> aantal leden waar nog niet over gestemd is
  const klaar = [], blokken = [];
  for (const { p, m } of list) {
    const t = tally(p.votes || {}, await electorate(guild, p.targetId));
    const cur = rankIdx(m);
    for (const u of t.open) missing.set(u, (missing.get(u) || 0) + 1);
    const kop = `### ${rankAt(cur) ? `${rankAt(cur).emoji} ${rankAt(cur).name}` : 'Geen rang'}\n`;
    const stand = KIND_KEYS.map((k) => `${KINDS[k].emoji} **${t.by[k].length}**`).join('\u2003\u2003');
    blokken.push({ kop, tekst: `<@${p.targetId}>\n${stand}\u2003\u2003⏳ **${t.open.length}**\n` });
    if (t.unanimousKind && t.unanimousKind !== 'neutral') klaar.push(`${KINDS[t.unanimousKind].emoji} <@${p.targetId}> ${plan(m, t.unanimousKind).text}`);
  }
  const miss = [...missing.entries()].sort((a, b) => b[1] - a[1]).map(([u, n]) => `<@${u}> — nog **${n}** ${n === 1 ? 'lid' : 'leden'}`);
  const kort = (regels, leeg) => {
    let out = '', n = 0;
    for (const r of regels) { if ((out + r).length > 1600) break; out += `${r}\n`; n++; }
    return out ? `${out}${n < regels.length ? `…en nog ${regels.length - n}` : ''}` : leeg;
  };
  const head = [
    `**${list.length}** leden in de poll`, '',
    '## 🟢 Klaar om door te voeren', kort(klaar, 'Nog niemand'), '',
    '## ⏳ Wie moet nog stemmen?', kort(miss, 'Iedereen heeft gestemd 🎉'),
  ];
  const uitleg = '✅ promotie\u2003❌ demotie\u2003➖ niets doen\u2003⏳ nog niet gestemd\n\n';
  const embeds = [embed('🗳️ Overzicht kader-stemming', head.join('\n'), config.logColor)];
  // Kleine blokken (max 8 leden per bericht): Discord kapt een vol embed met veel emoji's en namen soms af
  const PER = 8;
  const delen = Math.ceil(blokken.length / PER);
  for (let d = 0; d < delen; d++) {
    let vorige = null;
    const tekst = blokken.slice(d * PER, (d + 1) * PER).map((b) => { const kop = b.kop !== vorige ? b.kop : ''; vorige = b.kop; return kop + b.tekst; }).join('\n');
    embeds.push(embed(`📋 Stand per lid (${d + 1}/${delen})`, `${d === 0 ? uitleg : ''}${tekst}`, config.color).setFooter(null).setTimestamp(null));
  }
  return embeds;
}
// Verwijdert het oude overzicht (indien aanwezig) en plaatst een nieuw in `ch`.
let overviewLock = Promise.resolve();
function replaceOverview(client, guild, ch) {
  const job = overviewLock.then(() => doReplaceOverview(client, guild, ch));
  overviewLock = job.catch(() => {});
  return job;
}
async function doReplaceOverview(client, guild, ch) {
  const old = db.data.pollOverview;
  if (old?.channelId) {
    const oc = await client.channels.fetch(old.channelId).catch(() => null);
    for (const mid of old.messageIds || []) await oc?.messages.delete(mid).catch(() => {});
  }
  const embeds = await buildOverview(client, guild);
  const ids = [];
  for (const e of embeds) { const msg = await ch.send({ embeds: [e] }); ids.push(msg.id); }
  db.data.pollOverview = { channelId: ch.id, messageIds: ids }; db.save();
  return ids;
}
// Plaatst het overzicht in lead-polls (of in `fallback`). Het vorige overzicht wordt eerst opgeruimd, zodat het kanaal niet volloopt.
// Daarna houdt de bot dit overzicht zelf up-to-date (zie refreshOverview).
async function postOverview(client, guild, fallback) {
  const ch = (await pollChannel(client)) || (fallback?.isTextBased?.() ? fallback : null);
  if (!ch) throw new Error('Ik kan het lead-polls kanaal niet vinden (check `channels.leadPolls` in config.js).');
  if (!Object.keys(polls()).length) throw new Error('Er zijn nog geen poll-embeds. Typ eerst `/poll`.');
  const ids = await replaceOverview(client, guild, ch);
  return { channelId: ch.id, messageId: ids[0], count: Object.keys(polls()).length };
}

// ---------- overzicht live bijwerken ----------
// Bewerkt de bestaande overzicht-berichten (geen nieuwe berichten, dus geen ping/spam). Verandert het aantal berichten
// (bv. meer leden) of is een bericht verwijderd, dan wordt het overzicht opnieuw geplaatst in hetzelfde kanaal.
let overviewBusy = false, overviewAgain = false, overviewTimer = null;
async function refreshOverview(client) {
  if (!db.data.pollOverview?.channelId) return; // er is nog nooit een /overzicht geplaatst
  if (overviewBusy) { overviewAgain = true; return; }
  overviewBusy = true;
  try {
    do {
      overviewAgain = false;
      const guild = client.guilds.cache.get(config.guildId);
      const cur = db.data.pollOverview;
      if (!guild || !cur?.channelId) return;
      const ch = await client.channels.fetch(cur.channelId).catch(() => null);
      if (!ch?.isTextBased?.()) return;
      if (!Object.keys(polls()).length) continue;
      const embeds = await buildOverview(client, guild);
      const groups = [];
      for (const e of embeds) groups.push([e]);
      let ok = groups.length === (cur.messageIds || []).length;
      for (let n = 0; ok && n < groups.length; n++) {
        const msg = await ch.messages.edit(cur.messageIds[n], { embeds: groups[n] }).catch(() => null);
        if (!msg) ok = false;
      }
      if (!ok) await replaceOverview(client, guild, ch);
    } while (overviewAgain);
  } catch (err) {
    console.error('Overzicht bijwerken mislukt:', err.message);
  } finally { overviewBusy = false; }
}
// Gebundeld: veel stemmen kort na elkaar = 1 update
function scheduleOverview(client, ms = 1500) {
  if (!db.data.pollOverview?.channelId) return;
  clearTimeout(overviewTimer);
  overviewTimer = setTimeout(() => refreshOverview(client), ms);
}

// Zet een bestaand overzicht opnieuw onderaan het kanaal (gebundeld)
let bottomTimer = null;
function scheduleBottom(client, ms = 4000) {
  if (!db.data.pollOverview?.channelId) return;
  clearTimeout(bottomTimer);
  bottomTimer = setTimeout(async () => {
    const guild = client.guilds.cache.get(config.guildId);
    const ch = await pollChannel(client);
    if (guild && ch) await replaceOverview(client, guild, ch).catch((err) => console.error('Overzicht verplaatsen mislukt:', err.message));
  }, ms);
}

// ---------- events ----------
let listeners = [];
let timers = [];
const on = (client, ev, fn) => { client.on(ev, fn); listeners.push([ev, fn]); };

function init(client) {
  const byMessage = (mid) => Object.values(polls()).find((p) => p.messageId === mid);
  const checkAll = async () => { for (const p of Object.values(polls())) await ensureMessage(client, p).catch(() => {}); };
  const later = new Map();
  const debounce = (key, fn, ms) => { clearTimeout(later.get(key)); later.set(key, setTimeout(fn, ms)); };

  // Embed verwijderd (ook via purge) of nieuw ganglid: na een paar seconden rust alles controleren.
  // sync() werkt van hoogste naar laagste rang, plaatst wat ontbreekt en zet het overzicht onderaan.
  const herstel = () => debounce('herstel', async () => {
    const guild = client.guilds.cache.get(config.guildId);
    if (guild && Object.keys(polls()).length) await sync(client, guild).catch((err) => console.error('Polls herstellen mislukt:', err.message));
  }, 5000);
  on(client, Events.MessageDelete, (msg) => { if (byMessage(msg.id)) herstel(); });
  on(client, Events.MessageBulkDelete, (msgs) => { if ([...msgs.keys()].some(byMessage)) herstel(); });

  // Stemmen via reacties
  const onReaction = async (reaction, user, added) => {
    try {
      if (user.bot) return;
      if (reaction.partial) reaction = await reaction.fetch().catch(() => null);
      if (!reaction) return;
      const msg = reaction.message.partial ? await reaction.message.fetch().catch(() => null) : reaction.message;
      const poll = msg && byMessage(msg.id);
      if (!poll) return;
      const kind = KIND_BY_EMOJI[reaction.emoji.name];
      if (!kind) { if (added) reaction.users.remove(user.id).catch(() => {}); return; } // andere emoji: weghalen
      if (added) {
        const guild = client.guilds.cache.get(config.guildId);
        const member = guild && (guild.members.cache.get(user.id) || await guild.members.fetch(user.id).catch(() => null));
        if (!isKader(member) || user.id === poll.targetId) { reaction.users.remove(user.id).catch(() => {}); return; } // alleen kader, en niet over jezelf
        poll.votes ||= {};
        poll.votes[user.id] = kind;
        db.save();
        for (const k of KIND_KEYS) if (k !== kind) msg.reactions.cache.get(KINDS[k].emoji)?.users.remove(user.id).catch(() => {}); // 1 stem: andere reacties weg
      } else {
        if (poll.votes?.[user.id] !== kind) return;
        delete poll.votes[user.id]; db.save();
      }
      debounce(`v${poll.targetId}`, () => refreshMessage(client, poll), 800);
    } catch (err) { console.error('Poll-reactie verwerken mislukt:', err.message); }
  };
  on(client, Events.MessageReactionAdd, (r, u) => onReaction(r, u, true));
  on(client, Events.MessageReactionRemove, (r, u) => onReaction(r, u, false));

  // Rang/rollen van een lid veranderd: embed bijwerken (of opruimen als diegene geen ganglid meer is)
  on(client, Events.GuildMemberUpdate, (a, b) => {
    if (b.guild.id !== config.guildId) return;
    const poll = polls()[b.id];
    if (poll) debounce(`m${b.id}`, () => (eligible(b) ? refreshMessage(client, poll) : removePoll(client, poll)), 2500);
    else if (eligible(b)) herstel(); // nieuw ganglid: embed erbij
    // Kader-rol erbij/eraf: stemgerechtigden veranderen, dus alle embeds opnieuw tonen
    if (!a.partial && isKader(a) !== isKader(b)) {
      debounce('kader', async () => { for (const p of Object.values(polls())) await refreshMessage(client, p); }, 3000);
    }
  });
  on(client, Events.GuildMemberRemove, (m) => {
    if (m.guild.id !== config.guildId) return;
    const poll = polls()[m.id];
    if (poll) removePoll(client, poll);
    else if (isKader(m)) debounce('kader', async () => { for (const p of Object.values(polls())) await refreshMessage(client, p); }, 3000);
  });

  client.once(Events.ClientReady, () => {
    // Na een herstart: stemmen opnieuw uit de reacties lezen (voor reacties terwijl de bot uit stond)
    timers.push(setTimeout(async () => {
      await checkAll();
      for (const p of Object.values(polls())) { await reconcile(client, p).catch(() => {}); await refreshMessage(client, p).catch(() => {}); }
      herstel(); // leden die erbij kwamen terwijl de bot uit stond
    }, 10000));
    timers.push(setInterval(checkAll, 5 * 60 * 1000));
  });
}
function destroy(client) {
  for (const [ev, fn] of listeners) client.removeListener(ev, fn);
  clearTimeout(overviewTimer); clearTimeout(bottomTimer); listeners = []; timers.forEach((t) => { clearTimeout(t); clearInterval(t); }); timers = [];
}

module.exports = { init, destroy, sync, refreshAllPolls, postOverview, refreshOverview, buildOverview, onButton, eligible, PREFIX, KINDS, plan, tally };
