// Gangpot: 1 overzicht per week in het gang-pot kanaal. Caporegime of hoger vinkt af wie bij hem heeft ingeleverd.
// Nieuwe week (maandag 00:00) = het oude overzicht blijft staan als geschiedenis en er komt een nieuw bericht.
const fs = require('fs');
const path = require('path');
const { Events, ActionRowBuilder, ButtonBuilder, ButtonStyle, UserSelectMenuBuilder, AttachmentBuilder } = require('discord.js');
const config = require('../config');
const db = require('../db');
const { E, embed, hasRoleOrHigher, isFullAccess, isGangExcluded, sendToChannel } = require('../utils');

const cfg = () => config.gangpot;
const canReceive = (m) => isFullAccess(m) || hasRoleOrHigher(m, [cfg().kaderVanafRoleId]);
const canCorrect = (m) => isFullAccess(m) || hasRoleOrHigher(m, config.managementRoleIds);
const isMember = (m) => !m.user.bot && !isGangExcluded(m)
  && !(cfg().vrijgesteldRoleIds || []).some((id) => m.roles.cache.has(id))
  && [config.gangRoleId, ...config.ranks.map((r) => r.id)].some((id) => m.roles.cache.has(id));

// ISO-weeknummer op Nederlandse tijd
function weekKey(date = new Date()) {
  const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Amsterdam' }).format(date).split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7)); // donderdag van deze week
  const week = Math.ceil(((t - Date.UTC(t.getUTCFullYear(), 0, 1)) / 86400000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}
const pot = () => (db.data.gangpot ||= { week: weekKey(), messageId: null, paid: {} });

// Verdeelt mentions over velden van max 1024 tekens (max `max` velden)
function fields(name, ids, max) {
  const chunks = [''];
  let shown = 0;
  for (const id of ids) {
    const part = `<@${id}> `;
    if ((chunks.at(-1) + part).length > 1000) { if (chunks.length === max) break; chunks.push(''); }
    chunks[chunks.length - 1] += part; shown++;
  }
  if (shown < ids.length) chunks[chunks.length - 1] += `+${ids.length - shown} meer`;
  return chunks.map((value, n) => ({ name: n ? '\u200b' : name, value: value || '—' }));
}

function payload(guild, p, closed = false) {
  const paid = Object.keys(p.paid);
  const open = guild.members.cache.filter((m) => isMember(m) && !p.paid[m.id]).map((m) => m.id);
  const [year, week] = p.week.split('-W');
  const byKader = {};
  for (const [id, v] of Object.entries(p.paid)) (byKader[v.by] ||= []).push(id);

  const e = embed('💰 GANGPOT', `Wekelijkse bijdrage t.w.v. **250K $**, in te leveren aan het einde v/d week aan **Caporegime +**\n\n**Week ${Number(week)} (${year})**${closed ? ' • afgesloten' : ''}\n✅ Ingeleverd: **${paid.length}**  •  ❌ ${closed ? 'Niet ingeleverd' : 'Nog niet'}: **${open.length}**`);
  const list = [];
  for (const [kader, ids] of Object.entries(byKader).slice(0, 8)) {
    const name = guild.members.cache.get(kader)?.displayName || 'onbekend';
    list.push(...fields(`✅ Bij ${name} (${ids.length})`.slice(0, 256), ids, 1));
  }
  list.push(...fields(closed ? '❌ Niet ingeleverd' : '❌ Nog niet ingeleverd', open, 2));
  e.addFields(list.slice(0, 25));

  // Liever een eigen bestand (assets/gangpot.png): een Discord-link werkt niet meer als het originele bericht wordt verwijderd
  const file = path.join(__dirname, '..', 'assets', 'gangpot.png');
  const local = fs.existsSync(file);
  const img = local ? 'attachment://gangpot.png' : cfg().afbeelding;
  if (img) e.setImage(img);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('pot_add').setLabel('Bij mij ingeleverd').setEmoji('💰').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('pot_undo').setLabel('Ongedaan maken').setEmoji('↩️').setStyle(ButtonStyle.Secondary),
  );
  return {
    embeds: [e], components: closed ? [] : [row], allowedMentions: { parse: [] },
    attachments: [], files: local ? [new AttachmentBuilder(file, { name: 'gangpot.png' })] : [],
  };
}

// Alle updates na elkaar, zodat er nooit twee overzichten tegelijk geplaatst worden
let queue = Promise.resolve(), lastHash = '';
function refresh(client) {
  queue = queue.then(() => doRefresh(client)).catch((e) => console.error('Gangpot bijwerken mislukt:', e.message));
  return queue;
}
async function doRefresh(client) {
  const guild = client.guilds.cache.get(config.guildId);
  const ch = guild && await client.channels.fetch(cfg().channelId).catch(() => null);
  if (!ch) return;
  const p = pot();
  let msg = null;
  if (p.messageId) {
    try { msg = await ch.messages.fetch({ message: p.messageId, force: true }); }
    catch (e) { if (e.code !== 10008) throw e; } // 10008 = bericht bestaat niet meer
  }
  if (p.week !== weekKey()) {
    if (msg) await msg.edit(payload(guild, p, true));
    Object.assign(p, { week: weekKey(), messageId: null, paid: {} });
    msg = null;
  }
  const next = payload(guild, p);
  const hash = JSON.stringify([next.embeds[0].data, next.files.length], (k, v) => (k === 'timestamp' ? undefined : v));
  if (msg && hash === lastHash) return;
  if (msg) await msg.edit(next);
  else p.messageId = (await ch.send(next)).id;
  lastHash = hash;
  db.save();
}

const select = (id, placeholder) => new ActionRowBuilder().addComponents(
  new UserSelectMenuBuilder().setCustomId(id).setPlaceholder(placeholder).setMinValues(1).setMaxValues(25));

const components = [
  {
    match: (id) => id === 'pot_add' || id === 'pot_undo',
    async execute(i) {
      if (!canReceive(i.member)) return i.reply({ content: '⛔ Alleen Caporegime of hoger kan de gangpot bijhouden.', flags: E });
      const add = i.customId === 'pot_add';
      return i.reply({
        content: add ? '💰 Van wie heb je de bijdrage ontvangen? Je kunt er meerdere kiezen.' : '↩️ Van wie wil je de registratie weghalen?',
        components: [select(add ? 'pot_select_add' : 'pot_select_undo', 'Zoek en kies leden...')], flags: E,
      });
    },
  },
  {
    match: (id) => id.startsWith('pot_select_'),
    async execute(i, client) {
      if (!canReceive(i.member)) return i.reply({ content: '⛔ Geen toegang.', flags: E });
      await i.deferUpdate();
      await refresh(client); // eerst eventueel de nieuwe week starten
      const p = pot();
      const add = i.customId === 'pot_select_add';
      const done = [], skipped = [];
      for (const id of i.values) {
        const entry = p.paid[id];
        if (add) {
          const m = await i.guild.members.fetch(id).catch(() => null);
          if (!m || !isMember(m)) skipped.push(`<@${id}> (geen ganglid)`);
          else if (entry) skipped.push(`<@${id}> (al ingeleverd bij <@${entry.by}>)`);
          else { p.paid[id] = { by: i.user.id, at: Date.now() }; done.push(`<@${id}>`); }
        } else if (!entry) skipped.push(`<@${id}> (stond niet op ingeleverd)`);
        else if (entry.by !== i.user.id && !canCorrect(i.member)) skipped.push(`<@${id}> (alleen <@${entry.by}> of Caporegime Jefe+ kan dit)`);
        else { delete p.paid[id]; done.push(`<@${id}>`); }
      }
      db.save();
      await refresh(client);
      if (done.length) sendToChannel(client, 'logs', { embeds: [embed(add ? '💰 Gangpot ontvangen' : '↩️ Gangpot ongedaan gemaakt', `**Door:** ${i.user}\n**${add ? 'Van' : 'Leden'}:** ${done.join(', ')}\n**Week:** ${p.week}`, config.logColor)] });
      return i.editReply({
        content: `${done.length ? `✅ ${add ? 'Geregistreerd' : 'Weggehaald'}: ${done.join(', ')}` : 'Niets aangepast.'}${skipped.length ? `\n⚠️ Overgeslagen: ${skipped.join(', ')}` : ''}`,
        components: [], allowedMentions: { parse: [] },
      });
    },
  },
];

function init(client) {
  client.once(Events.ClientReady, () => {
    setTimeout(() => refresh(client), 9000);
    setInterval(() => refresh(client), 60 * 1000); // nieuwe week, ledenwijzigingen, verwijderd bericht
  });
}

module.exports = { commands: [], components, init, refresh, weekKey, payload };
