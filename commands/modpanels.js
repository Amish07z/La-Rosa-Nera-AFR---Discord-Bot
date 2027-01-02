// Knoppen onder het warn-overzicht (wp_*) en het blacklist-overzicht (bp_*). Zelfde rechten als de bijbehorende commands.
// Flow warn geven:      knop -> speler kiezen -> formulier (nummer + reden)
// Flow warn intrekken:  knop -> gewarnde speler kiezen -> (welke warn) -> formulier (reden)
// Flow blacklist:       knop -> speler kiezen -> formulier (reden + dagen)  |  knop -> speler kiezen = direct van de lijst
const { stijl, metBanner, veld, citaat, avatar } = require('../stijl');
const {
  ActionRowBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, UserSelectMenuBuilder, StringSelectMenuBuilder,
} = require('discord.js');
const config = require('../config');
const db = require('../db');
const { E, hasLevel, levelName } = require('../utils');
const { doWarn, doRemoveWarn, doBlacklist, doUnblacklist, lowestFreeWarn } = require('../modactions');

const components = [];
// Knoppen hebben dezelfde rechten als het bijbehorende command: warn = staff (/warn, /removewarn), blacklist = management (/blacklist, /unblacklist)
const makeGuard = (level) => (i) => (hasLevel(i.member, level) ? false : (i.reply({ content: `⛔ Alleen **${levelName(level)}** mag dit gebruiken.`, flags: E }).catch(() => {}), true));
const guardWarn = makeGuard('staff');
const guardBlacklist = makeGuard('management');
const field = (id, label, { style = TextInputStyle.Short, required = true, max = 100, placeholder, value } = {}) => {
  const t = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setRequired(required).setMaxLength(max);
  if (placeholder) t.setPlaceholder(placeholder);
  if (value) t.setValue(String(value));
  return new ActionRowBuilder().addComponents(t);
};
const row = (c) => new ActionRowBuilder().addComponents(c);
const pickUser = (id, placeholder) => row(new UserSelectMenuBuilder().setCustomId(id).setPlaceholder(placeholder).setMinValues(1).setMaxValues(1));
const naam = (userId, tag) => tag || `<@${userId}>`;

// ===================== WARN GEVEN =====================
components.push({
  match: (id) => id === 'wp_add',
  async execute(i) {
    if (guardWarn(i)) return;
    return i.reply({ content: '**Wie krijgt een warn?** Kies een speler:', components: [pickUser('wp_add_user', 'Kies een speler…')], flags: E });
  },
});
components.push({
  match: (id) => id === 'wp_add_user',
  async execute(i) {
    if (guardWarn(i)) return;
    const user = i.users.first();
    if (!user || user.bot) return i.update({ content: 'Je kunt geen bots warnen. Kies een speler:', components: [pickUser('wp_add_user', 'Kies een speler…')] });
    const free = lowestFreeWarn(user.id);
    if (!free) return i.update({ content: `${user} heeft al alle ${config.maxWarns} warns. Trek er eerst een in.`, components: [] });
    return i.showModal(new ModalBuilder().setCustomId(`wp_add_modal:${user.id}`).setTitle(`Warn voor ${user.username}`.slice(0, 45)).addComponents(
      field('nummer', `Welke warn? (1 t/m ${config.maxWarns})`, { max: 2, value: free }),
      field('reden', 'Reden', { style: TextInputStyle.Paragraph, max: 500, placeholder: 'Waarom krijgt deze speler een warn?' }),
    ));
  },
});
components.push({
  match: (id) => id.startsWith('wp_add_modal:'),
  async execute(i, client) {
    if (guardWarn(i)) return;
    const user = await client.users.fetch(i.customId.split(':')[1]).catch(() => null);
    if (!user) return i.reply({ content: 'Speler niet gevonden.', flags: E });
    const nummer = Number(i.fields.getTextInputValue('nummer').trim());
    const reden = i.fields.getTextInputValue('reden').trim();
    await i.deferReply({ flags: E });
    const res = await doWarn(i, client, { user, nummer, reden });
    return i.editReply(metBanner(res.error ? { content: res.error } : { content: `✅ **Warn ${res.w.nummer}** gegeven aan ${user}. Het overzicht is bijgewerkt.`, embeds: [res.embed] }));
  },
});

// ===================== WARN INTREKKEN =====================
components.push({
  match: (id) => id === 'wp_rem',
  async execute(i) {
    if (guardWarn(i)) return;
    const users = db.getWarnedUsers();
    if (!users.length) return i.reply({ content: 'Niemand heeft op dit moment een actieve warn. 🎉', flags: E });
    const options = users.slice(0, 25).map((u) => ({
      label: String(i.client.users.cache.get(u.userId)?.username || u.tag || u.userId).slice(0, 100),
      description: `${u.count} actieve warn${u.count === 1 ? '' : 's'}`,
      value: u.userId,
    }));
    const extra = users.length > 25 ? `\n*(${users.length - 25} andere gewarnde spelers staan niet in de lijst: gebruik \`/removewarn\`.)*` : '';
    return i.reply({ content: `**Van wie wil je een warn intrekken?**${extra}`, components: [row(new StringSelectMenuBuilder().setCustomId('wp_rem_user').setPlaceholder('Kies een gewarnde speler…').addOptions(options))], flags: E });
  },
});
const remModal = (userId, nummer) => new ModalBuilder().setCustomId(`wp_rem_modal:${userId}:${nummer}`).setTitle(`Warn ${nummer} intrekken`).addComponents(
  field('reden', 'Reden van intrekken', { style: TextInputStyle.Paragraph, max: 500, placeholder: 'Waarom wordt deze warn ingetrokken?' }),
);
components.push({
  match: (id) => id === 'wp_rem_user',
  async execute(i) {
    if (guardWarn(i)) return;
    const userId = i.values[0];
    const warns = db.getWarns(userId);
    if (!warns.length) return i.update({ content: `<@${userId}> heeft geen actieve warns meer.`, components: [] });
    if (warns.length === 1) return i.showModal(remModal(userId, warns[0].nummer)); // maar 1 warn: meteen naar het formulier
    const options = warns.map((w) => ({ label: `Warn ${w.nummer}`, description: String(w.reason).slice(0, 100), value: String(w.nummer) }));
    return i.update({ content: `**Welke warn van <@${userId}> trek je in?**`, components: [row(new StringSelectMenuBuilder().setCustomId(`wp_rem_num:${userId}`).setPlaceholder('Kies een warn…').addOptions(options))] });
  },
});
components.push({
  match: (id) => id.startsWith('wp_rem_num:'),
  async execute(i) {
    if (guardWarn(i)) return;
    return i.showModal(remModal(i.customId.split(':')[1], i.values[0]));
  },
});
components.push({
  match: (id) => id.startsWith('wp_rem_modal:'),
  async execute(i, client) {
    if (guardWarn(i)) return;
    const [, userId, nummer] = i.customId.split(':');
    const reden = i.fields.getTextInputValue('reden').trim();
    await i.deferReply({ flags: E });
    const res = await doRemoveWarn(i, client, { userId, nummer: Number(nummer), reden });
    return i.editReply(metBanner(res.error ? { content: res.error } : { content: `✅ **Warn ${nummer}** van <@${userId}> ingetrokken. Het overzicht is bijgewerkt.`, embeds: [res.embed] }));
  },
});

// ===================== BLACKLIST =====================
components.push({
  match: (id) => id === 'bp_add',
  async execute(i) {
    if (guardBlacklist(i)) return;
    return i.reply({ content: '**Wie zet je op de blacklist?** Kies een speler:', components: [pickUser('bp_add_user', 'Kies een speler…')], flags: E });
  },
});
components.push({
  match: (id) => id === 'bp_add_user',
  async execute(i) {
    if (guardBlacklist(i)) return;
    const user = i.users.first();
    if (!user || user.bot) return i.update({ content: 'Je kunt geen bots blacklisten. Kies een speler:', components: [pickUser('bp_add_user', 'Kies een speler…')] });
    if (db.isBlacklisted(user.id)) return i.update({ content: `${user} staat al op de blacklist.`, components: [] });
    return i.showModal(new ModalBuilder().setCustomId(`bp_add_modal:${user.id}`).setTitle(`Blacklist ${user.username}`.slice(0, 45)).addComponents(
      field('reden', 'Reden', { style: TextInputStyle.Paragraph, max: 500, placeholder: 'Waarom komt deze speler op de blacklist?' }),
      field('duur', 'Aantal dagen (leeg = permanent)', { required: false, max: 3, placeholder: 'bijv. 30' }),
    ));
  },
});
components.push({
  match: (id) => id.startsWith('bp_add_modal:'),
  async execute(i, client) {
    if (guardBlacklist(i)) return;
    const user = await client.users.fetch(i.customId.split(':')[1]).catch(() => null);
    if (!user) return i.reply({ content: 'Speler niet gevonden.', flags: E });
    const reden = i.fields.getTextInputValue('reden').trim();
    const duurRaw = i.fields.getTextInputValue('duur').trim();
    let dagen = null;
    if (duurRaw) {
      dagen = Number(duurRaw);
      if (!Number.isInteger(dagen) || dagen < 1 || dagen > 365) return i.reply({ content: 'Het aantal dagen moet een getal van 1 t/m 365 zijn (of leeg voor permanent).', flags: E });
    }
    await i.deferReply({ flags: E });
    const res = await doBlacklist(i, client, { user, reden, dagen });
    return i.editReply(res.error || res.text);
  },
});
components.push({
  match: (id) => id === 'bp_rem',
  async execute(i) {
    if (guardBlacklist(i)) return;
    const list = db.getBlacklist();
    if (!list.length) return i.reply({ content: 'Er staat op dit moment niemand op de blacklist.', flags: E });
    const options = list.slice(0, 25).map((b) => ({
      label: String(b.tag || i.client.users.cache.get(b.userId)?.username || b.userId).slice(0, 100),
      description: `${b.until ? `tot ${new Date(b.until).toLocaleDateString('nl-NL', { day: '2-digit', month: '2-digit', timeZone: 'Europe/Amsterdam' })}` : 'permanent'} • ${b.reason || 'geen reden'}`.slice(0, 100),
      value: b.userId,
    }));
    const extra = list.length > 25 ? `\n*(${list.length - 25} andere spelers staan niet in de lijst: gebruik \`/unblacklist\`.)*` : '';
    return i.reply({ content: `**Wie haal je van de blacklist?**${extra}`, components: [row(new StringSelectMenuBuilder().setCustomId('bp_rem_user').setPlaceholder('Kies een speler…').addOptions(options))], flags: E });
  },
});
components.push({
  match: (id) => id === 'bp_rem_user',
  async execute(i, client) {
    if (guardBlacklist(i)) return;
    await i.deferUpdate();
    const res = await doUnblacklist(i, client, i.values[0]);
    return i.editReply({ content: res.error || res.text, components: [] });
  },
});

module.exports = { commands: [], components };
