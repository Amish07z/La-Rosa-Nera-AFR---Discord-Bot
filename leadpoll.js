// La Rosa Nera | AFR – kader-stemming (/poll)
// Het hele KADER stemt met knoppen (Ja / Nee) over een promotie, demotie of ontslag van een lid.
// Pas als ALLE kaderleden (behalve het lid zelf) Ja hebben gestemd, wordt de knop "Doorvoeren" actief.
// - De embed staat in het lead-polls kanaal (config.channels.leadPolls) en wordt bij elke stem bijgewerkt.
// - Alles staat in data.json (db.data.polls): knoppen blijven werken na een herstart.
// - Een open poll kan niet "verdwijnen": wordt het bericht verwijderd, dan plaatst de bot hem direct terug (en controleert dit ook periodiek).
const crypto = require('crypto');
const { Events, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const config = require('./config');
const db = require('./db');
const { embed, E, dm, canManageRole, sendToChannel, logAction, isFullAccess } = require('./utils');
const { scheduleLedenlijst } = require('./panels');
const { autoDismiss } = require('./gangactions');

const ranks = config.ranks; // laagste -> hoogste
const leadFrom = ranks.findIndex((r) => r.name === config.leadFromRank);
const rankIdx = (m) => { let idx = -1; ranks.forEach((r, n) => { if (m.roles.cache.has(r.id)) idx = n; }); return idx; };
const rankText = (n) => (ranks[n] ? `${ranks[n].emoji} **${ranks[n].name}**` : '*geen rang*');

// Welke soorten stemming er zijn. Een nieuw type toevoegen = hier een regel + in plan() en run() afhandelen.
const TYPES = {
  promo: { label: 'Promotie', icon: '📈' },
  demote: { label: 'Demotie', icon: '📉' },
  ontslag: { label: 'Ontslag', icon: '📤' },
};

const polls = () => (db.data.polls ||= {});
const kaderRoleIds = () => [...new Set([...(config.kaderRoleIds || []), config.leadRoleId].filter(Boolean))];
const isKader = (member) => kaderRoleIds().some((id) => member.roles.cache.has(id));
const PREFIX = 'lp';
const id = (action, pollId) => `${PREFIX}:${action}:${pollId}`;

// ---------- wie mag stemmen? ----------
// Iedereen met een kader-rol (geen bots), behalve het lid waar de stemming over gaat.
let membersFetchedAt = 0;
async function electorate(guild, excludeId) {
  if (Date.now() - membersFetchedAt > 5 * 60 * 1000) { membersFetchedAt = Date.now(); await guild.members.fetch().catch(() => {}); }
  return [...guild.members.cache.values()].filter((m) => !m.user.bot && m.id !== excludeId && isKader(m)).map((m) => m.id);
}
// Telt de stemmen van de huidige kaderleden (wie zijn kader-rol kwijt is telt niet meer mee)
function tally(poll, voters) {
  const ja = voters.filter((v) => poll.votes[v] === 'ja');
  const nee = voters.filter((v) => poll.votes[v] === 'nee');
  const open = voters.filter((v) => !poll.votes[v]);
  return { ja, nee, open, total: voters.length, unanimous: voters.length > 0 && ja.length === voters.length };
}

// ---------- plan: wat gebeurt er als dit wordt doorgevoerd? ----------
// Geeft { ok, from, to, change } of { ok:false, msg }
function plan(member, type, steps) {
  const cur = rankIdx(member);
  if (type === 'ontslag') {
    const has = config.dienstRoleIds.some((rid) => member.roles.cache.has(rid));
    if (!has) return { ok: false, msg: `${member} heeft geen gangrollen en kan dus niet worden ontslagen.` };
    return { ok: true, from: cur, to: null, change: `${cur !== -1 ? rankText(cur) : '*geen rang*'} ➜ 📤 **Ontslagen uit La Rosa Nera**` };
  }
  if (cur === -1) return { ok: false, msg: `${member} heeft nog geen rang.` };
  const to = type === 'promo' ? cur + steps : cur - steps;
  if (to > ranks.length - 1) return { ok: false, msg: `${member} kan maximaal **${ranks.length - 1 - cur}** stap(pen) omhoog (hoogste rang: ${ranks[ranks.length - 1].name}).` };
  if (to < 0) return { ok: false, msg: `${member} kan maximaal **${cur}** stap(pen) omlaag (laagste rang: ${ranks[0].name}). Maak een ontslag-stemming als diegene eruit moet.` };
  return { ok: true, from: cur, to, change: `${rankText(cur)} ➜ ${rankText(to)}  *(${steps} ${steps === 1 ? 'stap' : 'stappen'} ${type === 'promo' ? 'omhoog' : 'omlaag'})*` };
}

// ---------- de (grote) embed ----------
const mentions = (ids) => {
  if (!ids.length) return '—';
  let out = '';
  let n = 0;
  for (const uid of ids) {
    const line = `▸ <@${uid}>\n`;
    if ((out + line).length > 960) break;
    out += line; n++;
  }
  return out.trim() + (n < ids.length ? `\n… +${ids.length - n} meer` : '');
};
function bar(t) {
  const max = 20;
  const scale = t.total > max ? max / t.total : 1;
  const ja = Math.round(t.ja.length * scale), nee = Math.round(t.nee.length * scale);
  const open = Math.max(0, Math.min(max, Math.round(t.total * scale)) - ja - nee);
  return '🟩'.repeat(ja) + '🟥'.repeat(nee) + '⬛'.repeat(open) || '⬛';
}

const when = (ms) => `<t:${Math.floor(ms / 1000)}:F>`;
function statusText(poll, t) {
  if (poll.status === 'executed') return `# ✅ DOORGEVOERD\nDoorgevoerd door <@${poll.closedBy}> op ${when(poll.closedAt)}.\n${poll.result || ''}`.trim();
  if (poll.status === 'cancelled') return `# 🗑️ INGETROKKEN\nIngetrokken door <@${poll.closedBy}> op ${when(poll.closedAt)}. Er is niets doorgevoerd.`;
  if (!t.total) return '# ⚠️ GEEN STEMGERECHTIGDEN\nEr zijn geen kaderleden gevonden om over deze stemming te laten stemmen.';
  if (t.unanimous) return '# ✅ UNANIEM AKKOORD\nIedereen van het kader heeft **JA** gestemd. Klik op **Doorvoeren** om het uit te voeren.';
  if (t.nee.length) return `# 🚫 GEBLOKKEERD\n**${t.nee.length}** kaderlid${t.nee.length === 1 ? '' : 'en'} stemde **NEE**. Doorvoeren kan pas als **iedereen** JA stemt (je mag je stem nog wijzigen).`;
  return `# ⏳ WACHTEN OP STEMMEN\nNog **${t.open.length}** van de **${t.total}** kaderleden moet${t.open.length === 1 ? '' : 'en'} stemmen. Doorvoeren kan pas als **iedereen** JA stemt.`;
}

async function buildPayload(poll, guild) {
  const type = TYPES[poll.type];
  const closed = poll.status !== 'open';
  // Afgeronde polls tonen de stand van het moment van afronden; open polls altijd de live stand
  const voters = closed ? poll.finalVoters || [] : await electorate(guild, poll.targetId);
  const t = tally(poll, voters);
  const color = poll.status === 'cancelled' ? config.darkColor : (poll.status === 'executed' || t.unanimous) ? config.logColor : t.nee.length ? config.darkColor : config.color;

  const e = embed(`${type.icon}  KADER-STEMMING  •  ${type.label.toUpperCase()}`, null, color)
    .setDescription(`# ${type.icon} ${type.label} van <@${poll.targetId}>\n### Het **hele kader** stemt hierover.\n> Alleen als **iedereen JA** stemt kan het worden doorgevoerd.\n​`)
    .addFields(
      { name: '👤 Lid', value: `<@${poll.targetId}>\n\`${poll.targetTag}\``, inline: true },
      { name: '🗳️ Voorgesteld door', value: `<@${poll.by}>\n${when(poll.createdAt)}`, inline: true },
      { name: '🆔 Poll', value: `\`${poll.id}\``, inline: true },
      { name: '📊 Wat verandert er?', value: poll.change },
      { name: '📝 Reden', value: poll.reden.slice(0, 1000) },
      { name: '▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬', value: `## 🗳️ Stand: ${t.ja.length} ja  •  ${t.nee.length} nee  •  ${t.open.length} nog niet\n${bar(t)}` },
      { name: `✅ JA (${t.ja.length}/${t.total})`, value: mentions(t.ja), inline: true },
      { name: `❌ NEE (${t.nee.length})`, value: mentions(t.nee), inline: true },
      { name: `⏳ NOG NIET GESTEMD (${t.open.length})`, value: mentions(t.open), inline: true },
      { name: '▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬', value: statusText(poll, t) },
    );
  if (poll.targetAvatar) e.setThumbnail(poll.targetAvatar);

  if (closed) return { embeds: [e], components: [] };
  const rows = [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(id('ja', poll.id)).setLabel('Ja').setEmoji('✅').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(id('nee', poll.id)).setLabel('Nee').setEmoji('❌').setStyle(ButtonStyle.Danger),
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(id('go', poll.id)).setLabel('Doorvoeren').setEmoji('⚖️').setStyle(ButtonStyle.Primary).setDisabled(!t.unanimous),
      new ButtonBuilder().setCustomId(id('cancel', poll.id)).setLabel('Intrekken').setEmoji('🗑️').setStyle(ButtonStyle.Secondary),
    ),
  ];
  return { embeds: [e], components: rows };
}

// ---------- bericht plaatsen / terugzetten ----------
async function pollChannel(client, fallback) {
  const cid = config.channels.leadPolls;
  const ch = cid ? await client.channels.fetch(cid).catch(() => null) : null;
  return ch?.isTextBased?.() ? ch : fallback?.isTextBased?.() ? fallback : null;
}

const reposting = new Set();
// Controleert of het bericht van een open poll er nog is. Zo niet: opnieuw plaatsen (zonder nieuwe ping).
async function ensureMessage(client, poll) {
  if (reposting.has(poll.id)) return;
  reposting.add(poll.id);
  try {
    const ch = await client.channels.fetch(poll.channelId).catch(() => null);
    if (ch) {
      const msg = await ch.messages.fetch({ message: poll.messageId, force: true }).catch(() => null);
      if (msg) return;
    }
    const guild = client.guilds.cache.get(config.guildId);
    const target = (await pollChannel(client, null)) || ch;
    if (!guild || !target) return;
    const sent = await target.send(await buildPayload(poll, guild)).catch((err) => { console.error('Poll terugplaatsen mislukt:', err.message); return null; });
    if (sent) { poll.channelId = sent.channelId; poll.messageId = sent.id; db.save(); console.log(`🗳️ Poll ${poll.id} was verwijderd en is teruggezet.`); }
  } finally { reposting.delete(poll.id); }
}

async function refreshMessage(client, poll) {
  const guild = client.guilds.cache.get(config.guildId);
  const ch = await client.channels.fetch(poll.channelId).catch(() => null);
  const msg = ch ? await ch.messages.fetch({ message: poll.messageId, force: true }).catch(() => null) : null;
  if (!msg || !guild) return poll.status === 'open' ? ensureMessage(client, poll) : null;
  return msg.edit(await buildPayload(poll, guild)).catch(() => {});
}

const openPolls = () => Object.values(polls()).filter((p) => p.status === 'open');

// ---------- poll aanmaken (/poll) ----------
async function create(i, client) {
  const user = i.options.getUser('lid');
  const type = i.options.getString('type');
  const reden = i.options.getString('reden');
  const steps = type === 'ontslag' ? 0 : i.options.getInteger('stappen') || 1;
  if (!TYPES[type]) return '⛔ Onbekend type stemming.';
  if (user.bot) return '⛔ Je kunt geen stemming over een bot starten.';
  if (user.id === i.user.id) return '⛔ Je kunt geen stemming over jezelf starten.';
  const m = await i.guild.members.fetch(user.id).catch(() => null);
  if (!m) return '⛔ Dit lid zit niet (meer) in de server.';
  const existing = openPolls().find((p) => p.targetId === user.id);
  if (existing) return `⛔ Er loopt al een kader-stemming over ${user}: https://discord.com/channels/${i.guildId}/${existing.channelId}/${existing.messageId}`;
  const p = plan(m, type, steps);
  if (!p.ok) return `⛔ ${p.msg}`;
  const ch = await pollChannel(client, i.channel);
  if (!ch) return '⛔ Ik kan het lead-polls kanaal niet vinden (check `channels.leadPolls` in config.js en de bot-rechten).';

  const poll = {
    id: crypto.randomBytes(3).toString('hex'),
    type, steps, reden,
    targetId: user.id, targetTag: user.username, targetAvatar: user.displayAvatarURL({ size: 256 }),
    by: i.user.id, createdAt: Date.now(),
    fromIdx: p.from, change: p.change,
    votes: isKader(i.member) ? { [i.user.id]: 'ja' } : {}, // wie de stemming start stemt automatisch JA (aanpasbaar)
    status: 'open', channelId: ch.id, messageId: null,
  };
  const ping = config.leadPoll?.pingKader !== false && kaderRoleIds()[0] ? `<@&${kaderRoleIds()[0]}> 🗳️ **Nieuwe kader-stemming:** ${TYPES[type].label.toLowerCase()} van ${user}. Stem hieronder!` : undefined;
  const sent = await ch.send({ ...(ping ? { content: ping, allowedMentions: { roles: [kaderRoleIds()[0]] } } : {}), ...(await buildPayload(poll, i.guild)) }).catch((err) => { console.error('Poll plaatsen mislukt:', err.message); return null; });
  if (!sent) return '⛔ De poll kon niet geplaatst worden. Heeft de bot rechten om in het lead-polls kanaal te schrijven en embeds te sturen?';
  poll.messageId = sent.id;
  polls()[poll.id] = poll;
  prune();
  db.save();
  logAction(client, i, `🗳️ Kader-stemming gestart`, `**${TYPES[type].label}** voor ${user}.\nReden: ${reden}`);
  return `✅ Stemming gestart in <#${ch.id}>: https://discord.com/channels/${i.guildId}/${ch.id}/${sent.id}`;
}

function prune() {
  const cutoff = Date.now() - 30 * 86400000;
  for (const [k, p] of Object.entries(polls())) if (p.status !== 'open' && (p.closedAt || 0) < cutoff) delete polls()[k];
}

// ---------- doorvoeren ----------
const post = async (client, keys, payload) => {
  for (const k of keys) { if (config.channels[k]) { const msg = await sendToChannel(client, k, payload); if (msg) return msg; } }
  return sendToChannel(client, 'logs', payload);
};
const roleOf = (guild, rid) => (rid ? guild.roles.cache.get(rid) : null);

async function run(client, guild, poll, i, t) {
  const m = await guild.members.fetch(poll.targetId).catch(() => null);
  if (!m) return { ok: false, text: 'Dit lid zit niet meer in de server.' };
  const cur = rankIdx(m);
  if (cur !== poll.fromIdx) return { ok: false, text: `De rang van ${m} is veranderd sinds de stemming begon (nu: ${cur !== -1 ? ranks[cur].name : 'geen rang'}). Trek deze poll in en start een nieuwe.` };
  const stemming = `**Stemming:** unaniem kader (${t.ja.length}/${t.total})`;

  if (poll.type === 'ontslag') {
    const res = await autoDismiss(client, guild, m, cur, { reden: `${poll.reden} (kader-stemming)`, door: 'Kader-stemming (unaniem)', discordKick: false, fallbackChannel: null });
    if (!res.ok) return { ok: false, text: res.text };
    logAction(client, i, '📤 Ontslagen (kader-stemming)', `${m} ontslagen na unaniem kader-akkoord.\nReden: ${poll.reden}`);
    return { ok: true, text: `📤 ${m} is uit de gang gezet.` };
  }

  const up = poll.type === 'promo';
  const idx = up ? cur + poll.steps : cur - poll.steps;
  if (!ranks[idx]) return { ok: false, text: 'Deze rang bestaat niet (meer). Start een nieuwe poll.' };
  const newRole = roleOf(guild, ranks[idx].id);
  const oldRole = roleOf(guild, ranks[cur].id);
  if (!newRole || !oldRole) return { ok: false, text: 'Een rang-rol uit config.js bestaat niet in deze server.' };
  const lead = roleOf(guild, config.leadRoleId);
  const wantLead = lead && leadFrom !== -1 ? idx >= leadFrom : null;
  const lc = lead && wantLead !== null && wantLead !== m.roles.cache.has(lead.id) ? { role: lead, add: wantLead } : null;
  for (const r of [newRole, oldRole, lc?.role]) {
    if (r && !canManageRole(guild, r)) return { ok: false, text: `Ik kan de rol **${r.name}** niet beheren. Zet de bot-rol in Serverinstellingen > Rollen **boven** deze rol.` };
  }
  const why = `${up ? 'Promo' : 'Demote'} via kader-stemming (voorgesteld door ${poll.by}): ${poll.reden}`;
  try {
    for (const r of ranks) if (r.id !== newRole.id && m.roles.cache.has(r.id)) await m.roles.remove(r.id, why);
    if (!m.roles.cache.has(newRole.id)) await m.roles.add(newRole, why);
    const inwoner = roleOf(guild, config.inwonerRoleId);
    if (inwoner && !m.roles.cache.has(inwoner.id)) await m.roles.add(inwoner, why).catch(() => {});
    if (lc) await (lc.add ? m.roles.add(lc.role, why) : m.roles.remove(lc.role, why));
  } catch (err) { return { ok: false, text: `Rollen aanpassen mislukt: ${err.message}` }; }

  const leadText = lc ? `\n**Leiding-rol:** ${lc.add ? '➕' : '➖'} ${lc.role}` : '';
  const e = up
    ? embed('📈 Promotie', `${m} is gepromoveerd!\n\n**${ranks[cur].name}** ➜ ${newRole}${leadText}\n**Door:** Kader-stemming (voorgesteld door <@${poll.by}>)\n${stemming}\n**Reden:** ${poll.reden}`, config.logColor)
    : embed('📉 Degradatie', `${m} is gedegradeerd.\n\n**${ranks[cur].name}** ➜ ${newRole}${leadText}\n**Door:** Kader-stemming (voorgesteld door <@${poll.by}>)\n${stemming}\n**Reden:** ${poll.reden}`, config.darkColor);
  await dm(m.user, e);
  await post(client, up || !config.channels.demoties ? ['promoties'] : ['demoties'], { content: `${m}`, embeds: [e] });
  logAction(client, i, up ? '📈 Promotie (kader-stemming)' : '📉 Degradatie (kader-stemming)', `${m} ${up ? 'gepromoveerd' : 'gedegradeerd'} van **${ranks[cur].name}** naar **${ranks[idx].name}** na unaniem kader-akkoord.\nReden: ${poll.reden}`);
  scheduleLedenlijst(client, guild);
  return { ok: true, text: `${up ? '📈' : '📉'} ${m}: **${ranks[cur].name}** ➜ **${ranks[idx].name}**` };
}

// ---------- knoppen ----------
const busy = new Set();
const reply = (i, content) => ((i.deferred || i.replied) ? i.editReply({ content }) : i.reply({ content, flags: E }));

async function onButton(i, client) {
  const [, action, pollId] = i.customId.split(':');
  const poll = polls()[pollId];
  if (!poll) return reply(i, '⛔ Deze stemming bestaat niet meer.');
  if (poll.status !== 'open') return reply(i, 'ℹ️ Deze stemming is al afgerond.');
  const kader = isKader(i.member);

  if (action === 'ja' || action === 'nee') {
    if (!kader) return reply(i, '⛔ Alleen leden van het **kader** mogen stemmen.');
    if (i.user.id === poll.targetId) return reply(i, '⛔ Je kunt niet stemmen over jezelf.');
    if (poll.votes[i.user.id] === action) delete poll.votes[i.user.id]; // nog een keer dezelfde knop = stem intrekken
    else poll.votes[i.user.id] = action;
    db.save();
    await i.deferUpdate();
    return i.editReply(await buildPayload(poll, i.guild));
  }

  if (action === 'cancel') {
    if (i.user.id !== poll.by && !isFullAccess(i.member)) return reply(i, '⛔ Alleen degene die de stemming startte (of de beheerders) kan hem intrekken.');
    if (busy.has(poll.id)) return reply(i, '⏳ Deze stemming wordt op dit moment doorgevoerd.');
    poll.finalVoters = await electorate(i.guild, poll.targetId);
    Object.assign(poll, { status: 'cancelled', closedBy: i.user.id, closedAt: Date.now() });
    db.save();
    await i.deferUpdate();
    logAction(client, i, '🗑️ Kader-stemming ingetrokken', `${TYPES[poll.type].label} voor <@${poll.targetId}> ingetrokken.`);
    return i.editReply(await buildPayload(poll, i.guild));
  }

  if (action === 'go') {
    if (!kader) return reply(i, '⛔ Alleen leden van het **kader** mogen doorvoeren.');
    if (busy.has(poll.id)) return reply(i, '⏳ Deze stemming wordt al doorgevoerd.');
    busy.add(poll.id);
    try {
      await i.deferReply({ flags: E });
      const voters = await electorate(i.guild, poll.targetId);
      const t = tally(poll, voters);
      if (!t.unanimous) { await i.editReply({ content: '⛔ Nog niet iedereen van het kader heeft **JA** gestemd.' }); return refreshMessage(client, poll); }
      const res = await run(client, i.guild, poll, i, t);
      if (!res.ok) return i.editReply({ content: `⛔ Doorvoeren mislukt: ${res.text}` });
      Object.assign(poll, { status: 'executed', closedBy: i.user.id, closedAt: Date.now(), finalVoters: voters, result: res.text });
      db.save();
      await refreshMessage(client, poll);
      return i.editReply({ content: `✅ Doorgevoerd. ${res.text}` });
    } finally { busy.delete(poll.id); }
  }
}

// ---------- events: terugplaatsen bij verwijderen + live bijwerken ----------
let listeners = [];
let timers = [];
const on = (client, ev, fn) => { client.on(ev, fn); listeners.push([ev, fn]); };

function init(client) {
  const byMessage = (mid) => openPolls().find((p) => p.messageId === mid);
  const checkAll = () => Promise.all(openPolls().map((p) => ensureMessage(client, p))).catch(() => {});

  // Bericht verwijderd (ook via /purge of bulk delete)? Direct terugzetten.
  on(client, Events.MessageDelete, (msg) => { const p = byMessage(msg.id); if (p) setTimeout(() => ensureMessage(client, p), 1500); });
  on(client, Events.MessageBulkDelete, (msgs) => { for (const mid of msgs.keys()) { const p = byMessage(mid); if (p) setTimeout(() => ensureMessage(client, p), 1500); } });

  // Kader-rol erbij/eraf: stand van open polls opnieuw tonen (wie mag stemmen verandert)
  let refreshTimer = null;
  const scheduleRefresh = () => { clearTimeout(refreshTimer); refreshTimer = setTimeout(() => openPolls().forEach((p) => refreshMessage(client, p)), 3000); };
  on(client, Events.GuildMemberUpdate, (a, b) => {
    if (b.guild.id !== config.guildId || !openPolls().length) return;
    if (a.partial || kaderRoleIds().some((r) => a.roles.cache.has(r) !== b.roles.cache.has(r))) scheduleRefresh();
  });
  on(client, Events.GuildMemberRemove, (m) => { if (m.guild.id === config.guildId && openPolls().length && isKader(m)) scheduleRefresh(); });

  client.once(Events.ClientReady, () => {
    timers.push(setTimeout(() => { checkAll(); openPolls().forEach((p) => refreshMessage(client, p)); }, 10000));
    timers.push(setInterval(checkAll, 5 * 60 * 1000));
  });
}
function destroy(client) {
  for (const [ev, fn] of listeners) client.removeListener(ev, fn);
  listeners = []; timers.forEach((t) => { clearTimeout(t); clearInterval(t); }); timers = [];
}

module.exports = { init, destroy, create, onButton, PREFIX, TYPES, plan, tally };
