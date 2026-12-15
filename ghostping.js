// Ghostping-detector: stuurt direct een klein embedje in het kanaal als iemand iemand tagt
// en het bericht daarna verwijdert (of de tag weghaalt via bewerken).
const { Events, EmbedBuilder } = require('discord.js');
const config = require('./config');
const { sendToChannel } = require('./utils');

const DEFAULTS = {
  enabled: true,
  detectEdits: true,
  maxAgeMinutes: 30,
  ignoreBots: true,
  logToChannel: true,
};

const opts = () => ({ ...DEFAULTS, ...(config.ghostping || {}) });
const cut = (s, n) => { s = String(s ?? ''); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };

const recent = new Map(); // messageId -> snapshot
const MAX_CACHE = 5000;
let listeners = [];

function on(client, event, fn) {
  client.on(event, fn);
  listeners.push([client, event, fn]);
}

function shouldIgnoreChannel(channelId) {
  if (!channelId) return true;
  if (channelId === config.channels?.logs || channelId === config.channels?.messageLogs) return true;
  if (config.honeypot?.enabled && channelId === config.honeypot?.channelId) return true;
  return false;
}

function extractMentions(m) {
  const authorId = m.author?.id;
  const users = m.mentions?.users ? [...m.mentions.users.keys()].filter((id) => id !== authorId) : [];
  const roles = m.mentions?.roles ? [...m.mentions.roles.keys()] : [];
  const everyone = !!m.mentions?.everyone;
  return { users, roles, everyone };
}

function remember(m) {
  const { users, roles, everyone } = extractMentions(m);
  if (!users.length && !roles.length && !everyone) return;
  recent.delete(m.id);
  recent.set(m.id, {
    id: m.id,
    channelId: m.channelId,
    authorId: m.author.id,
    authorTag: m.author.tag || m.author.username || m.author.id,
    authorAvatar: m.author.displayAvatarURL?.({ size: 128 }) || null,
    content: m.content || '',
    users,
    roles,
    everyone,
    t: m.createdTimestamp || Date.now(),
  });
  while (recent.size > MAX_CACHE) recent.delete(recent.keys().next().value);
}

function formatTargets({ users, roles, everyone }) {
  const out = [];
  if (everyone) out.push('**@everyone / @here**');
  for (const id of users) out.push(`<@${id}>`);
  for (const id of roles) out.push(`<@&${id}>`);
  return out.join(', ');
}

function buildEmbed(s, targets, { edited = false } = {}) {
  const snippet = s.content ? `\n**Bericht:** ${cut(s.content, 400)}` : '';
  return new EmbedBuilder()
    .setColor(config.color)
    .setTitle(`👻 ${edited ? 'Ghost Ping (bewerkt)!' : 'Ghost Ping!'}`)
    .setDescription(`**Door:** <@${s.authorId}> (\`${s.authorTag}\`)\n**Gepingd:** ${cut(targets, 900)}${snippet}`)
    .setThumbnail(s.authorAvatar || null)
    .setFooter({ text: `${config.footerText} • Anti-Ghostping` })
    .setTimestamp();
}

async function reportGhostPing(client, channel, s, targets, { edited = false } = {}) {
  const emb = buildEmbed(s, targets, { edited });
  if (channel?.isTextBased?.()) {
    await channel.send({ embeds: [emb], allowedMentions: { parse: [] } }).catch(() => {});
  }
  if (opts().logToChannel) {
    const logKey = config.channels?.ghostPing ? 'ghostPing' : 'logs';
    const logEmb = EmbedBuilder.from(emb)
      .addFields({ name: 'Kanaal', value: `<#${s.channelId}>`, inline: true });
    await sendToChannel(client, logKey, { embeds: [logEmb], allowedMentions: { parse: [] } });
  }
}

function init(client) {
  destroy(client);
  if (!opts().enabled) return;

  const guildOk = (g) => (g?.id ?? g) === config.guildId;

  on(client, Events.MessageCreate, (m) => {
    try {
      if (!m.guildId || !guildOk(m.guildId) || m.system) return;
      if (!m.author || m.author.id === client.user.id) return;
      if (opts().ignoreBots && m.author.bot) return;
      if (shouldIgnoreChannel(m.channelId)) return;
      remember(m);
    } catch (e) { console.error('Ghostping create fout:', e.message); }
  });

  on(client, Events.MessageDelete, async (m) => {
    try {
      if (!m.guildId || !guildOk(m.guildId)) return;
      if (shouldIgnoreChannel(m.channelId)) return;

      let s = recent.get(m.id);
      recent.delete(m.id);

      if (!s && !m.partial && m.author) {
        if (m.author.id === client.user.id) return;
        if (opts().ignoreBots && m.author.bot) return;
        const mn = extractMentions(m);
        if (mn.users.length || mn.roles.length || mn.everyone) {
          s = {
            id: m.id,
            channelId: m.channelId,
            authorId: m.author.id,
            authorTag: m.author.tag || m.author.username || m.author.id,
            authorAvatar: m.author.displayAvatarURL?.({ size: 128 }) || null,
            content: m.content || '',
            ...mn,
            t: m.createdTimestamp || Date.now(),
          };
        }
      }
      if (!s) return;
      const maxAgeMs = Math.max(1, Number(opts().maxAgeMinutes) || 30) * 60 * 1000;
      if (Date.now() - s.t > maxAgeMs) return;

      const targets = formatTargets(s);
      if (!targets) return;
      const ch = m.channel || await client.channels.fetch(m.channelId).catch(() => null);
      await reportGhostPing(client, ch, s, targets, { edited: false });
    } catch (e) { console.error('Ghostping delete fout:', e.message); }
  });

  on(client, Events.MessageUpdate, async (oldMsg, newMsg) => {
    try {
      if (!opts().detectEdits) return;
      if (!newMsg.guildId || !guildOk(newMsg.guildId)) return;
      if (shouldIgnoreChannel(newMsg.channelId)) return;

      const prev = recent.get(newMsg.id);
      if (!prev) return;

      const maxAgeMs = Math.max(1, Number(opts().maxAgeMinutes) || 30) * 60 * 1000;
      if (Date.now() - prev.t > maxAgeMs) {
        recent.delete(newMsg.id);
        return;
      }

      const m = newMsg.partial ? await newMsg.fetch().catch(() => null) : newMsg;
      if (!m || !m.author || m.author.id === client.user.id) return;
      if (opts().ignoreBots && m.author.bot) return;

      const cur = extractMentions(m);
      const curUsers = new Set(cur.users);
      const curRoles = new Set(cur.roles);

      const removed = {
        users: prev.users.filter((id) => !curUsers.has(id)),
        roles: prev.roles.filter((id) => !curRoles.has(id)),
        everyone: prev.everyone && !cur.everyone,
      };

      // Cache bijwerken naar de nieuwe mentions
      if (cur.users.length || cur.roles.length || cur.everyone) {
        recent.set(m.id, { ...prev, content: m.content || '', ...cur });
      } else {
        recent.delete(m.id);
      }

      const targets = formatTargets(removed);
      if (!targets) return;
      await reportGhostPing(client, m.channel, { ...prev, content: prev.content || m.content || '' }, targets, { edited: true });
    } catch (e) { console.error('Ghostping update fout:', e.message); }
  });
}

function destroy(client) {
  for (const [c, event, fn] of listeners) if (!client || c === client) c.removeListener(event, fn);
  listeners = listeners.filter(([c]) => client && c !== client);
}

module.exports = { init, destroy };
