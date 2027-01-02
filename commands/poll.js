// /poll – plaatst 1 kader-stemming met keuzemenu in lead-polls (logica staat in leadpoll.js)
const { SlashCommandBuilder } = require('discord.js');
const { E } = require('../utils');
const leadpoll = require('../leadpoll');

const commands = [];
const components = [];

commands.push({
  level: 'lead', // alleen het kader (en de beheerders)
  data: new SlashCommandBuilder().setName('poll').setDescription('Plaats de kader-stemming (1 bericht met keuzemenu) in lead-polls'),
  async execute(i, client) {
    await i.deferReply({ flags: E });
    try {
      const r = await leadpoll.sync(client, i.guild);
      return i.editReply({ content: `✅ Stemming geplaatst in <#${r.channelId}> (${r.count} leden).` });
    } catch (err) {
      return i.editReply({ content: `⛔ ${err.message}` });
    }
  },
});

components.push({
  match: (id) => id.startsWith(`${leadpoll.PREFIX}:`),
  execute: (i, client) => leadpoll.onInteraction(i, client),
});

module.exports = { commands, components };
