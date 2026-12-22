// /poll – plaatst in lead-polls voor elk ganglid een kader-stem-embed (logica staat in leadpoll.js)
const { SlashCommandBuilder } = require('discord.js');
const { E } = require('../utils');
const leadpoll = require('../leadpoll');

const commands = [];
const components = [];

commands.push({
  level: 'lead', // alleen het kader (en de beheerders)
  data: new SlashCommandBuilder().setName('poll').setDescription('Plaats in lead-polls een klein stem-embedje voor elk ganglid (kader stemt met reacties)')
    .addUserOption((o) => o.setName('lid').setDescription('Alleen voor dit lid (leeg = alle gangleden)')),
  async execute(i, client) {
    await i.deferReply({ flags: E });
    const user = i.options.getUser('lid');
    if (user) {
      const m = await i.guild.members.fetch(user.id).catch(() => null);
      if (!m || !leadpoll.eligible(m)) return i.editReply({ content: `⛔ ${user} krijgt geen poll-embed (geen ganglid, OWC, of Consigliere en hoger).` });
    }
    try {
      const r = await leadpoll.sync(client, i.guild, {
        onlyId: user?.id || null,
        progress: (n, total) => i.editReply({ content: `⏳ Bezig… ${n}/${total} gangleden` }),
      });
      return i.editReply({ content: `✅ Klaar. ${user ? '' : `Gevonden met de La Rosa Nera-rol: **${r.gang}**, waarvan **${r.uitgesloten}** uitgesloten (Consigliere+ of OWC).\n`}**${r.created}** nieuwe embeds geplaatst, **${r.refreshed}** bijgewerkt${r.removed ? `, **${r.removed}** opgeruimd (geen ganglid meer)` : ''}${r.failed ? `, ⚠️ **${r.failed}** mislukt (zie console)` : ''}.` });
    } catch (err) {
      return i.editReply({ content: `⛔ ${err.message}` });
    }
  },
});

commands.push({
  level: 'lead',
  data: new SlashCommandBuilder().setName('overzicht').setDescription('Plaats een compact overzicht van alle kader-stemmen per lid (voor de promo-ronde)'),
  async execute(i, client) {
    await i.deferReply({ flags: E });
    try {
      const r = await leadpoll.postOverview(client, i.guild, i.channel);
      return i.editReply({ content: `✅ Overzicht geplaatst in <#${r.channelId}> (${r.count} leden).` });
    } catch (err) {
      return i.editReply({ content: `⛔ ${err.message}` });
    }
  },
});

components.push({
  match: (id) => id.startsWith(`${leadpoll.PREFIX}:`),
  execute: (i, client) => leadpoll.onButton(i, client),
});

module.exports = { commands, components };
