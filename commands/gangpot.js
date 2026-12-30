// Gangpot: 1 vast, klein embed met een dropdown. De namenlijsten zijn alleen zichtbaar voor Caporegime en hoger.
// Caporegime en hoger hoeven zelf niet te betalen. Nieuwe week (maandag 00:00): lijst leeg, eindoverzicht gaat naar de logs.
const fs = require('fs');
const path = require('path');
const { Events, ActionRowBuilder, StringSelectMenuBuilder, UserSelectMenuBuilder, AttachmentBuilder } = require('discord.js');
const config = require('../config');
const db = require('../db');
const { E, embed, hasRoleOrHigher, isFullAccess, isGangExcluded, sendToChannel } = require('../utils');

const cfg = () => config.gangpot;
const canReceive = (m) => isFullAccess(m) || hasRoleOrHigher(m, [cfg().kaderVanafRoleId]);
const canCorrect = (m) => isFullAccess(m) || hasRoleOrHigher(m, config.managementRoleIds);

// Vrijgesteld: Caporegime en alle rangen erboven, Caporegime Jefe, leiding en management
function exemptIds() {
  const from = config.ranks.findIndex((r) => r.id === cfg().kaderVanafRoleId);
  return [cfg().kaderVanafRoleId, ...(from === -1 ? [] : config.ranks.slice(from).map((r) => r.id)),
    ...(config.extraRanks || []).map((r) => r.id), ...(config.managementRoleIds || []), config.leadRoleId,
    ...(cfg().vrijgesteldRoleIds || [])].filter(Boolean);
}
const isPayer = (m) => !m.user.bot && !isGangExcluded(m)
  && !exemptIds().some((id) => m.roles.cache.has(id))
  && [config.gangRoleId, ...config.ranks.map((r) => r.id)].some((id) => m.roles.cache.has(id));

// ISO-weeknummer op Nederlandse tijd
function weekKey(date = new Date()) {
  const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Amsterdam' }).format(date).split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7)); // donderdag van deze week
  const week = Math.ceil(((t - Date.UTC(t.getUTCFullYear(), 0, 1)) / 86400000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}
const weekName = (key) => `Week ${Number(key.split('-W')[1])}`;
const pot = () => (db.data.gangpot ||= { week: weekKey(), messageId: null, paid: {} });

const nameOf = (guild, id) => guild.members.cache.get(id)?.displayName || `<@${id}>`;
function status(guild, p) {
  const paid = Object.keys(p.paid);
  const open = guild.members.cache.filter((m) => isPayer(m) && !p.paid[m.id]).map((m) => m.id);
  return { paid, open };
}
function paidText(guild, p) {
  const byKader = {};
  for (const [id, v] of Object.entries(p.paid)) (byKader[v.by] ||= []).push(id);
  return Object.entries(byKader).map(([kader, ids]) => `**Ingeleverd bij ${nameOf(guild, kader)} (${ids.length})**\n${ids.map((id) => `✅ ${nameOf(guild, id)}`).join('\n')}`).join('\n\n') || 'Nog niemand heeft ingeleverd.';
}
const openText = (guild, ids) => ids.map((id) => `❌ ${nameOf(guild, id)}`).join('\n') || 'Iedereen heeft ingeleverd. 🌹';
const cut = (t) => (t.length > 4000 ? `${t.slice(0, 3990)}\n…` : t);

const menu = () => new ActionRowBuilder().addComponents(
  new StringSelectMenuBuilder().setCustomId('pot_menu').setPlaceholder('💰 Gangpot: kies een optie...').addOptions(
    { label: 'Heb ik betaald?', value: 'me', emoji: '🙋', description: 'Alleen jij ziet het antwoord' },
    { label: 'Bijdrage ontvangen', value: 'add', emoji: '💰', description: 'Caporegime+: vink af wie bij jou inleverde' },
    { label: 'Wie heeft betaald?', value: 'paid', emoji: '✅', description: 'Caporegime+: per kaderlid' },
    { label: 'Wie nog niet?', value: 'open', emoji: '❌', description: 'Caporegime+' },
    { label: 'Registratie ongedaan maken', value: 'undo', emoji: '↩️', description: 'Caporegime+: foutje herstellen' },
  ));

function payload(guild, p) {
  const { paid, open } = status(guild, p);
  const e = embed('💰 De Gangpot', `Elke week **250K zwart geld** per lid.\nInleveren vóór het einde van de week bij **Caporegime of hoger**.\n\n**${weekName(p.week)}**  •  ✅ **${paid.length}** betaald  •  ❌ **${open.length}** open`);
  const file = path.join(__dirname, '..', 'assets', 'gangpot.png');
  const local = fs.existsSync(file);
  const img = local ? 'attachment://gangpot.png' : cfg().afbeelding;
  if (img) e.setImage(img);
  return {
    content: '', embeds: [e], components: [menu()], allowedMentions: { parse: [] },
    attachments: [], files: local ? [new AttachmentBuilder(file, { name: 'gangpot.png' })] : [],
  };
}

// Alle updates na elkaar, zodat er nooit twee berichten tegelijk geplaatst worden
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
    const { open } = status(guild, p);
    await sendToChannel(client, 'logs', { embeds: [embed(`💰 Gangpot ${weekName(p.week)} afgesloten`, cut(`${paidText(guild, p)}\n\n**Niet ingeleverd (${open.length})**\n${openText(guild, open)}`), config.logColor)] });
    Object.assign(p, { week: weekKey(), paid: {} });
    db.save();
  }
  const next = payload(guild, p);
  const hash = JSON.stringify([next.embeds[0].data, next.files.length], (k, v) => (k === 'timestamp' ? undefined : v));
  if (msg && hash === lastHash) return;
  if (msg) await msg.edit(next);
  else p.messageId = (await ch.send(next)).id;
  lastHash = hash;
  db.save();
}

const select = (id) => new ActionRowBuilder().addComponents(
  new UserSelectMenuBuilder().setCustomId(id).setPlaceholder('Zoek en kies leden...').setMinValues(1).setMaxValues(25));

const components = [
  {
    match: (id) => id === 'pot_menu',
    async execute(i) {
      const keuze = i.values[0];
      i.message.edit({ components: [menu()] }).catch(() => {}); // dropdown weer leeg zetten
      const p = pot();
      if (keuze === 'me') {
        const entry = p.paid[i.user.id];
        const text = entry ? `✅ Je hebt deze week betaald (bij <@${entry.by}>).`
          : isPayer(i.member) ? '❌ Je hebt deze week nog **niet** betaald. Lever 250K zwart geld in bij Caporegime of hoger.'
            : '🎖️ Jij hoeft niet in te leveren.';
        return i.reply({ content: text, flags: E, allowedMentions: { parse: [] } });
      }
      if (!canReceive(i.member)) return i.reply({ content: '⛔ Alleen Caporegime of hoger kan dit.', flags: E });
      if (keuze === 'add') return i.reply({ content: '💰 Van wie heb je het zwart geld ontvangen? Je kunt er meerdere kiezen.', components: [select('pot_select_add')], flags: E });
      if (keuze === 'undo') return i.reply({ content: '↩️ Van wie wil je de registratie weghalen?', components: [select('pot_select_undo')], flags: E });
      const { paid, open } = status(i.guild, p);
      const e = keuze === 'paid'
        ? embed(`✅ Betaald • ${weekName(p.week)} (${paid.length})`, cut(paidText(i.guild, p)), config.logColor)
        : embed(`❌ Nog niet betaald • ${weekName(p.week)} (${open.length})`, cut(openText(i.guild, open)));
      return i.reply({ embeds: [e], flags: E, allowedMentions: { parse: [] } });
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
          if (!m || !isPayer(m)) skipped.push(`<@${id}> (hoeft niet te betalen)`);
          else if (entry) skipped.push(`<@${id}> (al betaald bij <@${entry.by}>)`);
          else { p.paid[id] = { by: i.user.id, at: Date.now() }; done.push(`<@${id}>`); }
        } else if (!entry) skipped.push(`<@${id}> (stond niet op betaald)`);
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

module.exports = { commands: [], components, init, refresh, weekKey, payload, isPayer };
