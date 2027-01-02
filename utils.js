const { EmbedBuilder, MessageFlags } = require('discord.js');
const { stijl, metBanner, veld, citaat, avatar } = require('./stijl');
const config = require('./config');

const E = MessageFlags.Ephemeral;

// level: 'everyone' | 'gang' | 'staff' | 'lead' | 'management' | 'admin'
// Toegang gaat via rollen uit config.js (geen Discord-beheerder nodig):
//  - management = Caporegime Jefe of hoger (config.managementRoleIds: Caporegime Jefe, Consigliere, Subjefe, El Jefe, --, *)
//  - lead       = Kader (LRN Lead / config.kaderRoleIds) of management: de gang-commands (promo, demote, ontslagen, aangenomen, poll, ...)
//  - staff      = Kader of management (+ config.staffRoleIds): warn/mute/clear/tickets beheren/etc.
//  - gang       = iedereen met de gangrol of een rang
//  - admin      = server-eigenaar, ID's in config.antinukeAdminIds of rollen in config.fullAccessRoleIds.
// Daarnaast kan een lid een command gebruiken als zijn DISCORD-rechten daarvoor genoeg zijn (zie canUseCommand / config.permAccess).
const LEVEL_NAMES = { gang: 'La Rosa Nera-lid (gangrol of hoger)', staff: 'Staff (Kader-rol of hoger)', lead: 'Kader of Caporegime Jefe of hoger', management: 'Management (Caporegime Jefe of hoger)', admin: 'Server-eigenaar of de *-rol' };
const levelName = (level) => LEVEL_NAMES[level] || level;

// Volledige toegang: server-eigenaar, antinukeAdminIds of een rol uit config.fullAccessRoleIds (*)
function isFullAccess(member) {
  if (!member) return false;
  if (member.guild.ownerId === member.id) return true;
  if ((config.antinukeAdminIds || []).includes(member.id)) return true;
  return (config.fullAccessRoleIds || []).some((id) => id && member.roles?.cache?.has(id));
}

// Rolhiërarchie: heeft het lid een van deze rollen, of een rol die in Discord daarboven staat? (bot-/boosterrollen tellen niet mee)
function hasRoleOrHigher(member, roleIds) {
  const ids = roleIds.filter(Boolean);
  if (ids.some((id) => member.roles.cache.has(id))) return true;
  const positions = ids.map((id) => member.guild.roles.cache.get(id)?.position).filter((p) => p !== undefined);
  if (!positions.length) return false;
  const min = Math.min(...positions);
  return member.roles.cache.some((r) => !r.managed && r.position > min);
}
const isGangExcluded = (member) => (config.gangExcludedRoleIds || []).some((id) => member.roles.cache.has(id));
const isKaderOrHigher = (member) => hasRoleOrHigher(member, [config.leadRoleId, ...(config.kaderRoleIds || [])]);

function hasLevel(member, level) {
  if (!level || level === 'everyone') return true;
  if (isFullAccess(member)) return true;
  if (level === 'admin') return false; // admin/dev-commando's: alleen volledige toegang (niet het kader)
  const has = (ids) => ids.some((id) => id && member.roles.cache.has(id));
  const isManagement = hasRoleOrHigher(member, config.managementRoleIds || []);
  const isKader = isKaderOrHigher(member);
  if (level === 'management') return isManagement; // Caporegime Jefe of hoger (het Kader zelf telt hier NIET)
  if (level === 'lead') return isManagement || isKader;
  if (level === 'staff') return isManagement || isKader || has(config.staffRoleIds || []);
  // gang = iedereen met de gangrol (of een rang / leiding / staff)
  if (level === 'gang') return isManagement || isKader || has(config.staffRoleIds || []) || has([config.gangRoleId]) || has(config.ranks.map((r) => r.id));
  return false;
}

// ---- Toegang op basis van Discord-rechten ----
// config.permAccess.commands koppelt een command aan de Discord-rechten die daarvoor nodig zijn (bv. ban -> BanMembers).
// Wie die rechten heeft (via welke rol dan ook, of Administrator) mag het command ook gebruiken, met "/" en met "?" / "!".
// Admin/dev-commando's en commands zonder koppeling blijven puur rol-gebonden. De rolhiërarchie-checks in de commands zelf blijven gelden.
const permNeeded = (name) => {
  const pa = config.permAccess;
  if (!pa || pa.enabled === false) return null;
  const list = pa.commands?.[name];
  return Array.isArray(list) && list.length ? list : null;
};
const memberPerms = (member) => member?.permissions || null;
const hasDiscordPerms = (member, perms) => !!perms && !!memberPerms(member) && perms.every((p) => memberPerms(member).has(p));

// Geeft { ok, via } terug: via = 'rol' | 'discord' | null
function accessFor(member, name, level) {
  if (hasLevel(member, level)) return { ok: true, via: 'rol' };
  if (level === 'admin' || level === 'everyone') return { ok: false, via: null };
  if (hasDiscordPerms(member, permNeeded(name))) return { ok: true, via: 'discord' };
  return { ok: false, via: null };
}
const canUseCommand = (member, name, level) => accessFor(member, name, level).ok;
// Tekst voor de "Geen toegang"-melding: rol-eis + eventueel het Discord-recht dat ook voldoet
function requiredText(name, level) {
  const perms = level === 'admin' ? null : permNeeded(name);
  return `**${levelName(level)}**${perms ? ` of het Discord-recht **${perms.join(' + ')}**` : ''}`;
}

// Is dit lid ontslagen? Herkend op:
//  1. de Ontslagen ganglid-rol (op ID, of een rol met "ontslagen" in de naam). Alleen een lid dat daarna aantoonbaar is heraangenomen
//     (rang-rol + aangenomen-registratie nieuwer dan het ontslag) telt niet mee, zodat een restje van de rol niemand blokkeert.
//  2. de ontslaghistorie: er is een ontslag geregistreerd, het lid is daarna niet heraangenomen, heeft geen gang-/rang-/leidingrol meer
//     en het ontslag is niet ouder dan zijn laatste warn (lastWarnAt, optioneel).
function isDismissedMember(member, lastWarnAt = 0) {
  const roles = member?.roles?.cache;
  if (!roles) return false;
  const db = require('./db');
  const d = db.getDismissal(member.id);
  const h = db.getHired(member.id);
  const rehired = !!h && (!d || Number(h.date) > Number(d.date));
  const rankIds = [...config.ranks, ...(config.extraRanks || [])].map((r) => r.id);
  const hasRank = rankIds.some((id) => roles.has(id));
  const hasRole = (config.ontslagenRoleId && roles.has(config.ontslagenRoleId)) || roles.some((r) => /ontslagen/i.test(r?.name || ''));
  if (hasRole) return !(hasRank && rehired);
  if (d && !rehired && !hasRank && !roles.has(config.gangRoleId) && !roles.has(config.leadRoleId)) return Number(d.date) >= Number(lastWarnAt || 0);
  return false;
}

function embed(title, description, color = config.color) {
  const e = new EmbedBuilder().setColor(color).setTimestamp().setFooter({ text: config.footerText });
  if (title) e.setTitle(title);
  if (description) e.setDescription(description);
  return e;
}

// Meldingen van aanname en ontslag taggen altijd El Jefe (config.meldRoleId)
function metMeldTag(key, payload) {
  const rol = config.meldRoleId;
  if (!rol || !['aangenomen', 'ontslagen'].includes(key)) return payload;
  return { ...payload, content: [payload.content, `<@&${rol}>`].filter(Boolean).join(' '), allowedMentions: { parse: ['users'], roles: [rol] } };
}

async function sendToChannel(client, key, payload) {
  // Geen eigen kanaal ingesteld? Dan voor automatische meldingen het logs-kanaal gebruiken (config.logFallbackKeys)
  const id = config.channels[key] || ((config.logFallbackKeys || []).includes(key) ? config.channels.logs : '');
  if (!id) return null;
  const ch = client.channels.cache.get(id) || await client.channels.fetch(id).catch(() => null);
  if (!ch) return null;
  return ch.send(metBanner(metMeldTag(key, payload))).catch(() => null);
}

// ---- Log in de stijl van La Rosa Nera Bot: titel, omschrijving, avatar rechts, velden Gebruiker / Kanaal / Datum ----
const dateNL = (d = new Date()) => d.toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Amsterdam' });

function logEmbed(i, title, description) {
  const u = i.user;
  return new EmbedBuilder()
    .setColor(config.logColor)
    .setTitle(title)
    .setDescription(description)
    .setThumbnail(u.displayAvatarURL())
    .addFields(
      { name: 'Gebruiker', value: `${u} (\`${u.username}\`)`, inline: true },
      { name: 'Kanaal', value: `<#${i.channelId}>`, inline: true },
      { name: 'Datum', value: dateNL(), inline: true },
    )
    .setFooter({ text: config.footerText })
    .setTimestamp();
}
// i = de interaction van degene die de actie uitvoerde
const logAction = (client, i, title, description) => sendToChannel(client, 'logs', { embeds: [logEmbed(i, title, description)] });

// ---- Bijnaam met 𝕲𝕾𝕱 | ervoor ----
const prefixCore = () => config.namePrefix.trim(); // "𝕲𝕾𝕱 |"
const allPrefixes = () => [prefixCore(), ...(config.oldNamePrefixes || []).map((p) => p.trim())].filter(Boolean);
const hasPrefix = (name) => allPrefixes().some((p) => name.startsWith(p));
const stripPrefix = (name) => { const p = allPrefixes().find((x) => name.startsWith(x)); return p ? name.slice(p.length).trimStart() : name; };

// Past de bijnaam aan. Geeft true terug als gelukt (of niets te doen), false als de bot het niet mag.
async function setGangNick(member, on, reason) {
  try {
    if (!member.manageable) return false;
    if (on) {
      const base = stripPrefix(member.displayName);
      let nick = config.namePrefix;
      for (const ch of base) { if ((nick + ch).length > 32) break; nick += ch; } // max 32 tekens
      if (member.nickname === nick) return true;
      await member.setNickname(nick, reason);
    } else {
      if (!member.nickname || !hasPrefix(member.nickname)) return true;
      const rest = stripPrefix(member.nickname);
      const same = !rest || rest === member.user.globalName || rest === member.user.username;
      await member.setNickname(same ? null : rest, reason);
    }
    return true;
  } catch { return false; }
}

// Plaatst de embed als normaal, blijvend kanaalbericht (zichtbaar voor iedereen).
// De slashcommand-uitvoerder krijgt alleen een privébevestiging.
async function announce(i, client, key, emb, content) {
  const payload = { ...(content ? { content } : {}), embeds: [emb] };
  const id = config.channels[key];
  let msg = id ? await sendToChannel(client, key, payload) : null;
  if (!msg && i.channel?.isTextBased()) msg = await i.channel.send(metBanner(metMeldTag(key, payload))).catch(() => null);
  const response = msg
    ? { content: `✅ Embed geplaatst in ${msg.channelId === i.channelId ? 'dit kanaal' : `<#${msg.channelId}>`}.`, flags: E }
    : { content: '⚠️ De embed kon niet in een kanaal worden geplaatst. Controleer of de bot berichten en embeds mag versturen.', flags: E };
  return (i.deferred || i.replied) ? i.editReply(response) : i.reply(response);
}

// Onthoudt wie net een moderatie-DM kreeg, zodat notify.js niet dubbel meldt
const dmTimes = new Map();
const markDm = (id) => { dmTimes.set(id, Date.now()); if (dmTimes.size > 500) for (const [k, t] of dmTimes) if (Date.now() - t > 60000) dmTimes.delete(k); };
const recentlyDmed = (id, ms = 20000) => Date.now() - (dmTimes.get(id) || 0) < ms;

// Regel voor in DM's/welkomst: nodig mensen uit voor de backup-server, zodat de bot ze ook na een ban/kick nog kan DM'en
const appealLine = () => (config.appealInviteUrl ? `\n\n📩 **Blijf bereikbaar:** join onze backup-server, dan kunnen we je ook later nog berichten sturen (bv. bij een unban): ${config.appealInviteUrl}` : '');

async function dm(user, emb) {
  markDm(user.id);
  return user.send(metBanner({ embeds: [emb] })).then(() => true).catch(() => false);
}

// Mag de uitvoerder deze member beïnvloeden (rolhiërarchie)?
function outranks(i, member) {
  if (!member) return true;
  if (i.guild.ownerId === i.user.id) return true;
  if (isFullAccess(i.member)) return member.id !== i.guild.ownerId;
  return i.member.roles.highest.position > member.roles.highest.position;
}

function canManageRole(guild, role) {
  return !role.managed && role.id !== guild.id && role.position < guild.members.me.roles.highest.position;
}

// ---- Optie "zichtbaarheid" voor info-commando's ----
// Leeg laten = iedereen ziet het antwoord. "Alleen ik" = alleen jij ziet het.
// Gebruik: .addStringOption(addZicht) in de command-definitie en ...vis(i) in reply()/deferReply().
// Gevoelige commando's: .addStringOption(addZichtPrive) en ...vis(i, 'prive') -> leeg laten = alleen jij.
const ZICHT_CHOICES = [{ name: 'Iedereen', value: 'iedereen' }, { name: 'Alleen ik', value: 'prive' }];
const addZicht = (o) => o.setName('zichtbaarheid').setDescription('Wie ziet dit? (leeg laten = iedereen)').setRequired(false).addChoices(...ZICHT_CHOICES);
const addZichtPrive = (o) => o.setName('zichtbaarheid').setDescription('Wie ziet dit? (leeg laten = alleen jij)').setRequired(false).addChoices(...ZICHT_CHOICES);
const vis = (i, standaard = 'iedereen') => ((i.options.getString('zichtbaarheid') || standaard) === 'prive' ? { flags: E } : {});

// ---- Dropdown-hulpjes (autocomplete): wie is er nu gebanned / getimeout? ----
// Autocomplete moet binnen 3 seconden antwoorden, daarom worden bans en leden een tijdje onthouden.
const bansCache = new Map(); // guildId -> { at, list }
async function getBans(guild) {
  const c = bansCache.get(guild.id);
  if (c && Date.now() - c.at < 20000) return c.list;
  const col = await guild.bans.fetch({ limit: 1000, cache: false });
  const list = [...col.values()].map((b) => ({ userId: b.user.id, tag: b.user.tag, reason: b.reason || null }));
  bansCache.set(guild.id, { at: Date.now(), list });
  return list;
}
const invalidateBans = (guild) => bansCache.delete(guild.id);

let membersFetchedAt = 0;
async function getTimedOut(guild) {
  // Eén keer (en daarna elke 10 min) alle leden ophalen; daartussen houdt de GuildMembers-intent de cache bij.
  if (Date.now() - membersFetchedAt > 10 * 60 * 1000) {
    membersFetchedAt = Date.now();
    await guild.members.fetch().catch(() => {});
  }
  return [...guild.members.cache.values()]
    .filter((m) => m.communicationDisabledUntilTimestamp && m.communicationDisabledUntilTimestamp > Date.now())
    .sort((a, b) => a.communicationDisabledUntilTimestamp - b.communicationDisabledUntilTimestamp);
}

// Korte tekst voor in een dropdown (max 100 tekens)
const fmtLeft = (ms) => {
  const m = Math.max(1, Math.ceil(ms / 60000));
  if (m < 60) return `${m} min`;
  if (m < 1440) return `${Math.floor(m / 60)} u ${m % 60} min`;
  return `${Math.floor(m / 1440)} d ${Math.floor((m % 1440) / 60)} u`;
};
const idFromInput = (s) => { const id = String(s || '').trim().replace(/[<@!>]/g, ''); return /^\d{15,25}$/.test(id) ? id : null; };

module.exports = { isGangExcluded, hasRoleOrHigher, isKaderOrHigher, accessFor, canUseCommand, requiredText, permNeeded, hasDiscordPerms, isDismissedMember, isFullAccess, getBans, invalidateBans, getTimedOut, fmtLeft, idFromInput, addZicht, addZichtPrive, vis, E, hasLevel, levelName, embed, sendToChannel, logAction, logEmbed, dateNL, setGangNick, stripPrefix, announce, appealLine, dm, markDm, recentlyDmed, outranks, canManageRole };
