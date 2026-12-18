// La Rosa Nera | AFR – kader-stemmingen (/poll)
// /poll plaatst in het lead-polls kanaal (config.channels.leadPolls) voor ELK ganglid een eigen embed (behalve de rangen in
// config.leadPoll.excludedRoleIds: El Jefe, Subjefe, Consigliere, Caporegime Jefe). In elke embed kan het KADER stemmen over
// 3 opties: 📈 Promotie, 📉 Demotie, 📤 Ontslag. Elke optie heeft Ja / Nee en een eigen Doorvoeren-knop, die pas actief wordt als
// ALLE kaderleden (behalve het lid zelf) Ja hebben gestemd.
// - Alles staat in data.json (db.data.memberPolls): knoppen werken na een herstart.
// - De embeds verdwijnen niet: wordt er een verwijderd, dan plaatst de bot hem terug (direct + elke 5 min controle).
// - Verandert de rang van een lid (ook handmatig), dan worden de stemmen van dat lid gereset en wordt de embed bijgewerkt.
const { Events, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const config = require('./config');
const db = require('./db');
const { embed, E, dm, canManageRole, sendToChannel, logAction } = require('./utils');
const { scheduleLedenlijst } = require('./panels');
const { autoDismiss } = require('./gangactions');

const ranks = config.ranks; // laagste -> hoogste
const leadFrom = ranks.findIndex((r) => r.name === config.leadFromRank);
const rankIdx = (m) => { let idx = -1; ranks.forEach((r, n) => { if (m.roles.cache.has(r.id)) idx = n; }); return idx; };
const rankText = (n) => (ranks[n] ? `${ranks[n].emoji} **${ranks[n].name}**` : '*geen rang*');

// De opties per lid. Een nieuwe optie toevoegen = hier een regel + in plan() en run() afhandelen.
const KINDS = {
  promo: { label: 'Promotie', icon: '📈' },
  demote: { label: 'Demotie', icon: '📉' },
  ontslag: { label: 'Ontslag', icon: '📤' },
};
const KIND_KEYS = Object.keys(KINDS);

const polls = () => (db.data.memberPolls ||= {});
const kaderRoleIds = () => [...new Set([...(config.kaderRoleIds || []), config.leadRoleId].filter(Boolean))];
const isKader = (member) => kaderRoleIds().some((id) => member.roles.cache.has(id));
const excludedRoleIds = () => config.leadPoll?.excludedRoleIds || [];
const PREFIX = 'lp';
const cid = (action, targetId, kind) => `${PREFIX}:${action}:${targetId}:${kind}`;

// Wie krijgt een embed? Elk ganglid (rang of gangrol), geen bots, niet de uitgesloten rangen.
const eligible = (m) => !m.user.bot && (rankIdx(m) !== -1 || m.roles.cache.has(config.gangRoleId)) && !excludedRoleIds().some((r) => m.roles.cache.has(r));
// Promotie mag naar elke rang erboven (dus ook Caporegime ➜ Consigliere): wie de uitgesloten rangen heeft krijgt zelf geen embed
const maxPromoIdx = ranks.length - 1;

// ---------- wie mag stemmen? ----------
// Iedereen met een kader-rol (geen bots), behalve het lid waar de stemming over gaat.
let membersFetchedAt = 0;
async function loadMembers(guild, force = false) {
  if (force || Date.now() - membersFetchedAt > 5 * 60 * 1000) { membersFetchedAt = Date.now(); await guild.members.fetch().catch(() => {}); }
}
async function electorate(guild, excludeId) {
  await loadMembers(guild);
  return [...guild.members.cache.values()].filter((m) => !m.user.bot && m.id !== excludeId && isKader(m)).map((m) => m.id);
}
function tally(votes, voters) {
  const ja = voters.filter((v) => votes[v] === 'ja');
  const nee = voters.filter((v) => votes[v] === 'nee');
  const open = voters.filter((v) => !votes[v]);
  return { ja, nee, open, total: voters.length, unanimous: voters.length > 0 && ja.length === voters.length };
}

// ---------- plan: wat gebeurt er als dit wordt doorgevoerd? ----------
// Elke knop is altijd bruikbaar voor wie een embed heeft:
// - promotie zonder rang = start als Recluta; demotie op de laagste rang (of zonder rang) = ontslag (net als bij een automatische warn-demotie)
function plan(member, kind) {
  const cur = rankIdx(member);
  if (kind === 'ontslag') return { ok: true, to: null, text: '➜ **Uit La Rosa Nera**' };
  if (kind === 'promo') {
    if (cur + 1 > maxPromoIdx) return { ok: false, text: '*n.v.t. (hoogste rang)*' };
    return { ok: true, to: cur + 1, text: `➜ ${rankText(cur + 1)}` };
  }
  if (cur <= 0) return { ok: true, to: null, dismiss: true, text: '➜ **Uit La Rosa Nera** *(laagste rang)*' };
  return { ok: true, to: cur - 1, text: `➜ ${rankText(cur - 1)}` };
}

// ---------- de (grote) embed ----------
const mentions = (ids, limit = 300) => {
  if (!ids.length) return '—';
  let out = '', n = 0;
  for (const uid of ids) { const t = `<@${uid}> `; if ((out + t).length > limit) break; out += t; n++; }
  return out.trim() + (n < ids.length ? ` …+${ids.length - n}` : '');
};
function bar(t) {
  const max = 12, scale = t.total > max ? max / t.total : 1;
  const ja = Math.round(t.ja.length * scale), nee = Math.round(t.nee.length * scale);
  const open = Math.max(0, Math.min(max, Math.round(t.total * scale)) - ja - nee);
  return '🟩'.repeat(ja) + '🟥'.repeat(nee) + '⬛'.repeat(open) || '⬛';
}
const when = (ms) => `<t:${Math.floor(ms / 1000)}:R>`;

// Rang veranderd sinds de stemmen? Dan zijn ze niet meer geldig.
function touch(poll, member) {
  if (!member) return;
  const cur = rankIdx(member);
  if (poll.rankIdx !== cur) { poll.rankIdx = cur; poll.votes = { promo: {}, demote: {}, ontslag: {} }; db.save(); }
}

async function buildPayload(poll, guild) {
  const member = guild.members.cache.get(poll.targetId);
  touch(poll, member);
  const voters = await electorate(guild, poll.targetId);
  const cur = poll.rankIdx;
  const e = embed(`🥀  KADER-STEMMING  •  ${member?.displayName || poll.tag}`, null, config.color)
    .setDescription(`# <@${poll.targetId}>\n### Huidige rang: ${rankText(cur)}\n> Elke optie heeft een **eigen stemming**. Doorvoeren kan pas als **het hele kader JA** stemt.\n​`);
  const av = member?.displayAvatarURL?.({ size: 256 }) || poll.avatar;
  if (av) e.setThumbnail(av);
  const rows = [];
  let anyReady = false;
  for (const kind of KIND_KEYS) {
    const k = KINDS[kind];
    const p = plan(member || { roles: { cache: { has: () => false } } }, kind);
    const t = tally(poll.votes[kind] || {}, voters);
    const ready = p.ok && t.unanimous;
    anyReady ||= ready;
    const status = !p.ok ? '⛔ Niet mogelijk' : !t.total ? '⚠️ Geen stemgerechtigden' : t.unanimous ? '✅ **UNANIEM**: klaar om door te voeren' : t.nee.length ? '🚫 **Geblokkeerd** (er is nee gestemd)' : `⏳ Nog **${t.open.length}** stem${t.open.length === 1 ? '' : 'men'} nodig`;
    e.addFields({
      name: `${k.icon}  ${k.label.toUpperCase()}`,
      value: p.ok
        ? `${p.text}\n## ${t.ja.length} ja • ${t.nee.length} nee • ${t.open.length} open\n${bar(t)}\n✅ ${mentions(t.ja)}\n❌ ${mentions(t.nee)}\n⏳ ${mentions(t.open)}\n${status}`
        : `${p.text}\n${status}`,
      inline: true,
    });
    rows.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(cid('ja', poll.targetId, kind)).setLabel(`${k.label}: Ja`).setEmoji('✅').setStyle(ButtonStyle.Success).setDisabled(!p.ok),
      new ButtonBuilder().setCustomId(cid('nee', poll.targetId, kind)).setLabel(`${k.label}: Nee`).setEmoji('❌').setStyle(ButtonStyle.Danger).setDisabled(!p.ok),
      new ButtonBuilder().setCustomId(cid('go', poll.targetId, kind)).setLabel(`${k.label} doorvoeren`).setEmoji('⚖️').setStyle(ButtonStyle.Primary).setDisabled(!ready),
    ));
  }
  e.addFields({ name: '▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬', value: `${poll.last ? `📜 **Laatste actie:** ${poll.last.text} (${when(poll.last.at)}, door <@${poll.last.by}>)\n` : ''}🗳️ **Stemgerechtigd:** ${voters.length} kaderleden (het lid zelf stemt niet mee)  •  Zelfde knop nog een keer = stem intrekken` });
  return { embeds: [e], components: rows };
}

// ---------- berichten plaatsen / terugzetten ----------
async function pollChannel(client) {
  const ch = config.channels.leadPolls ? await client.channels.fetch(config.channels.leadPolls).catch(() => null) : null;
  return ch?.isTextBased?.() ? ch : null;
}

const busyMsg = new Set();
// Staat het bericht er nog? Zo niet, plaats het opnieuw. Geeft true als er nu een bericht is.
async function ensureMessage(client, poll) {
  if (busyMsg.has(poll.targetId)) return true;
  busyMsg.add(poll.targetId);
  try {
    const ch = await client.channels.fetch(poll.channelId).catch(() => null);
    if (ch && poll.messageId) { const msg = await ch.messages.fetch({ message: poll.messageId, force: true }).catch(() => null); if (msg) return true; }
    const guild = client.guilds.cache.get(config.guildId);
    const target = (await pollChannel(client)) || ch;
    if (!guild || !target) return false;
    const sent = await target.send(await buildPayload(poll, guild)).catch((err) => { console.error('Poll plaatsen mislukt:', err.message); return null; });
    if (!sent) return false;
    poll.channelId = sent.channelId; poll.messageId = sent.id; db.save();
    return true;
  } finally { busyMsg.delete(poll.targetId); }
}
async function refreshMessage(client, poll) {
  if (!(await ensureMessage(client, poll))) return;
  const guild = client.guilds.cache.get(config.guildId);
  const ch = await client.channels.fetch(poll.channelId).catch(() => null);
  const msg = ch ? await ch.messages.fetch({ message: poll.messageId, force: true }).catch(() => null) : null;
  if (msg && guild) await msg.edit(await buildPayload(poll, guild)).catch(() => {});
}
async function removePoll(client, poll) {
  delete polls()[poll.targetId]; db.save(); // eerst uit de opslag, zodat het terugplaatsen niet ingrijpt
  const ch = await client.channels.fetch(poll.channelId).catch(() => null);
  const msg = ch ? await ch.messages.fetch({ message: poll.messageId }).catch(() => null) : null;
  await msg?.delete().catch(() => {});
}

// ---------- /poll: embeds voor alle gangleden aanmaken of bijwerken ----------
// onlyId = alleen dit lid. Geeft { created, refreshed, removed, skipped } terug.
async function sync(client, guild, { onlyId = null, progress = null } = {}) {
  const ch = await pollChannel(client);
  if (!ch) throw new Error('Ik kan het lead-polls kanaal niet vinden (check `channels.leadPolls` in config.js en de bot-rechten).');
  await loadMembers(guild, true);
  const all = [...guild.members.cache.values()];
  const want = all.filter((m) => (onlyId ? m.id === onlyId : true) && eligible(m)).sort((a, b) => rankIdx(b) - rankIdx(a));
  const res = { created: 0, refreshed: 0, removed: 0, failed: 0 };
  let n = 0;
  for (const m of want) {
    let poll = polls()[m.id];
    try {
      if (!poll) {
        poll = polls()[m.id] = { targetId: m.id, tag: m.user.username, avatar: m.user.displayAvatarURL({ size: 256 }), channelId: ch.id, messageId: null, rankIdx: rankIdx(m), votes: { promo: {}, demote: {}, ontslag: {} }, last: null };
        const sent = await ch.send(await buildPayload(poll, guild));
        poll.messageId = sent.id; db.save(); res.created++;
      } else { await refreshMessage(client, poll); res.refreshed++; }
    } catch (err) {
      console.error(`Poll voor ${m.user.username} mislukt:`, err.message); res.failed++;
      if (poll && !poll.messageId) delete polls()[m.id];
    }
    if (progress && ++n % 5 === 0) progress(n, want.length).catch?.(() => {});
  }
  if (!onlyId) {
    for (const poll of Object.values(polls())) {
      const m = guild.members.cache.get(poll.targetId);
      if (!m || !eligible(m)) { await removePoll(client, poll); res.removed++; }
    }
  }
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
  const reden = 'Kader-stemming (unaniem)';
  const stemming = `**Stemming:** unaniem kader (${t.ja.length}/${t.total})`;
  const door = `Kader-stemming, doorgevoerd door <@${i.user.id}>`;

  if (kind === 'ontslag' || p.dismiss) {
    const res = await autoDismiss(client, guild, m, cur, { reden, door, discordKick: false, fallbackChannel: null });
    if (!res.ok) return { ok: false, text: res.text };
    logAction(client, i, '📤 Ontslagen (kader-stemming)', `${m} ontslagen na unaniem kader-akkoord (${t.ja.length}/${t.total}).`);
    return { ok: true, dismissed: true, text: `ontslag van ${m.user.username}`, short: `📤 ${m} is uit de gang gezet.` };
  }

  const up = kind === 'promo';
  const idx = p.to;
  const newRole = roleOf(guild, ranks[idx].id);
  const oldRole = cur === -1 ? null : roleOf(guild, ranks[cur].id);
  if (!newRole || (cur !== -1 && !oldRole)) return { ok: false, text: 'Een rang-rol uit config.js bestaat niet in deze server.' };
  const lead = roleOf(guild, config.leadRoleId);
  const wantLead = lead && leadFrom !== -1 ? idx >= leadFrom : null;
  const lc = lead && wantLead !== null && wantLead !== m.roles.cache.has(lead.id) ? { role: lead, add: wantLead } : null;
  for (const r of [newRole, oldRole, lc?.role]) {
    if (r && !canManageRole(guild, r)) return { ok: false, text: `Ik kan de rol **${r.name}** niet beheren. Zet de bot-rol in Serverinstellingen > Rollen **boven** deze rol.` };
  }
  const why = `${up ? 'Promo' : 'Demote'} via kader-stemming (doorgevoerd door ${i.user.tag})`;
  try {
    for (const r of ranks) if (r.id !== newRole.id && m.roles.cache.has(r.id)) await m.roles.remove(r.id, why);
    if (!m.roles.cache.has(newRole.id)) await m.roles.add(newRole, why);
    const inwoner = roleOf(guild, config.inwonerRoleId);
    if (inwoner && !m.roles.cache.has(inwoner.id)) await m.roles.add(inwoner, why).catch(() => {});
    if (lc) await (lc.add ? m.roles.add(lc.role, why) : m.roles.remove(lc.role, why));
  } catch (err) { return { ok: false, text: `Rollen aanpassen mislukt: ${err.message}` }; }

  const leadText = lc ? `\n**Leiding-rol:** ${lc.add ? '➕' : '➖'} ${lc.role}` : '';
  const e = up
    ? embed('📈 Promotie', `${m} is gepromoveerd!\n\n**${ranks[cur]?.name || 'geen rang'}** ➜ ${newRole}${leadText}\n**Door:** ${door}\n${stemming}\n**Reden:** ${reden}`, config.logColor)
    : embed('📉 Degradatie', `${m} is gedegradeerd.\n\n**${ranks[cur]?.name || 'geen rang'}** ➜ ${newRole}${leadText}\n**Door:** ${door}\n${stemming}\n**Reden:** ${reden}`, config.darkColor);
  await dm(m.user, e);
  await post(client, up || !config.channels.demoties ? ['promoties'] : ['demoties'], { content: `${m}`, embeds: [e] });
  logAction(client, i, up ? '📈 Promotie (kader-stemming)' : '📉 Degradatie (kader-stemming)', `${m} ${up ? 'gepromoveerd' : 'gedegradeerd'} van **${ranks[cur]?.name || 'geen rang'}** naar **${ranks[idx].name}** na unaniem kader-akkoord (${t.ja.length}/${t.total}).`);
  scheduleLedenlijst(client, guild);
  return { ok: true, text: `${KINDS[kind].label.toLowerCase()}: ${ranks[cur]?.name || 'geen rang'} ➜ ${ranks[idx].name}`, short: `${up ? '📈' : '📉'} ${m}: **${ranks[cur]?.name || 'geen rang'}** ➜ **${ranks[idx].name}**` };
}

// ---------- knoppen ----------
const busy = new Set();
const reply = (i, content) => ((i.deferred || i.replied) ? i.editReply({ content }) : i.reply({ content, flags: E }));

async function onButton(i, client) {
  const [, action, targetId, kind] = i.customId.split(':');
  const poll = polls()[targetId];
  if (!poll || !KINDS[kind]) return reply(i, '⛔ Deze stemming bestaat niet meer. Gebruik `/poll` om de embeds te vernieuwen.');
  if (!isKader(i.member)) return reply(i, '⛔ Alleen leden van het **kader** kunnen hier stemmen en doorvoeren.');
  const live = i.guild.members.cache.get(targetId);
  touch(poll, live);

  if (action === 'ja' || action === 'nee') {
    if (i.user.id === targetId) return reply(i, '⛔ Je kunt niet stemmen over jezelf.');
    const v = (poll.votes[kind] ||= {});
    if (v[i.user.id] === action) delete v[i.user.id]; else v[i.user.id] = action; // zelfde knop nog een keer = stem intrekken
    db.save();
    await i.deferUpdate();
    return i.editReply(await buildPayload(poll, i.guild));
  }

  if (action === 'go') {
    if (i.user.id === targetId) return reply(i, '⛔ Je kunt jezelf niet doorvoeren.');
    if (busy.has(targetId)) return reply(i, '⏳ Er wordt al iets doorgevoerd voor dit lid.');
    busy.add(targetId);
    try {
      await i.deferReply({ flags: E });
      const t = tally(poll.votes[kind] || {}, await electorate(i.guild, targetId));
      if (!t.unanimous) { await i.editReply({ content: '⛔ Nog niet iedereen van het kader heeft **JA** gestemd.' }); return refreshMessage(client, poll); }
      const res = await run(client, i.guild, poll, kind, i, t);
      if (!res.ok) return i.editReply({ content: `⛔ Doorvoeren mislukt: ${res.text}` });
      poll.votes = { promo: {}, demote: {}, ontslag: {} };
      poll.last = { text: res.text, by: i.user.id, at: Date.now() };
      const after = await i.guild.members.fetch(targetId).catch(() => null);
      poll.rankIdx = after ? rankIdx(after) : poll.rankIdx;
      db.save();
      if (res.dismissed) await removePoll(client, poll); // geen ganglid meer: embed opruimen
      else await refreshMessage(client, poll);
      return i.editReply({ content: `✅ Doorgevoerd. ${res.short}` });
    } finally { busy.delete(targetId); }
  }
}

// ---------- events ----------
let listeners = [];
let timers = [];
const on = (client, ev, fn) => { client.on(ev, fn); listeners.push([ev, fn]); };

function init(client) {
  const byMessage = (mid) => Object.values(polls()).find((p) => p.messageId === mid);
  const checkAll = async () => { for (const p of Object.values(polls())) await ensureMessage(client, p).catch(() => {}); };

  // Embed verwijderd (ook via /purge of bulk delete)? Terugzetten.
  on(client, Events.MessageDelete, (msg) => { const p = byMessage(msg.id); if (p) setTimeout(() => ensureMessage(client, p), 1500); });
  on(client, Events.MessageBulkDelete, (msgs) => { for (const mid of msgs.keys()) { const p = byMessage(mid); if (p) setTimeout(() => ensureMessage(client, p), 1500); } });

  // Rang/rollen van een lid veranderd: embed bijwerken (of opruimen als diegene geen ganglid meer is)
  const timersByMember = new Map();
  const later = (id, fn, ms = 2500) => { clearTimeout(timersByMember.get(id)); timersByMember.set(id, setTimeout(fn, ms)); };
  on(client, Events.GuildMemberUpdate, (a, b) => {
    if (b.guild.id !== config.guildId) return;
    const poll = polls()[b.id];
    if (poll) later(b.id, () => (eligible(b) ? refreshMessage(client, poll) : removePoll(client, poll)));
  });
  on(client, Events.GuildMemberRemove, (m) => {
    if (m.guild.id !== config.guildId) return;
    const poll = polls()[m.id];
    if (poll) removePoll(client, poll);
    else if (isKader(m)) later('kader', () => Object.values(polls()).forEach((p) => refreshMessage(client, p)), 3000);
  });
  // Kader-rol erbij/eraf: stemgerechtigden veranderen, dus alle embeds opnieuw tonen
  on(client, Events.GuildMemberUpdate, (a, b) => {
    if (b.guild.id !== config.guildId || a.partial) return;
    if (kaderRoleIds().some((r) => a.roles.cache.has(r) !== b.roles.cache.has(r))) later('kader', () => Object.values(polls()).forEach((p) => refreshMessage(client, p)), 3000);
  });

  client.once(Events.ClientReady, () => {
    timers.push(setTimeout(checkAll, 10000));
    timers.push(setInterval(checkAll, 5 * 60 * 1000));
  });
}
function destroy(client) {
  for (const [ev, fn] of listeners) client.removeListener(ev, fn);
  listeners = []; timers.forEach((t) => { clearTimeout(t); clearInterval(t); }); timers = [];
}

module.exports = { init, destroy, sync, onButton, eligible, PREFIX, KINDS, plan, tally };
