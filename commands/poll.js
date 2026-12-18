// /poll – kader-stemming over een promotie, demotie of ontslag (logica staat in leadpoll.js)
const { SlashCommandBuilder } = require('discord.js');
const config = require('../config');
const { E } = require('../utils');
const leadpoll = require('../leadpoll');

const commands = [];
const components = [];

commands.push({
  level: 'lead', // alleen het kader (en de beheerders)
  data: new SlashCommandBuilder().setName('poll').setDescription('Start een kader-stemming over een promotie, demotie of ontslag')
    .addUserOption((o) => o.setName('lid').setDescription('Over welk lid gaat de stemming?').setRequired(true))
    .addStringOption((o) => o.setName('type').setDescription('Waarover stemt het kader?').setRequired(true).addChoices(
      { name: '📈 Promotie', value: 'promo' },
      { name: '📉 Demotie', value: 'demote' },
      { name: '📤 Ontslag', value: 'ontslag' },
    ))
    .addStringOption((o) => o.setName('reden').setDescription('Reden van het voorstel').setRequired(true).setMaxLength(1000))
    .addIntegerOption((o) => o.setName('stappen').setDescription('Promotie/demotie: hoeveel rangen? (standaard 1)').setMinValue(1).setMaxValue(config.ranks.length - 1)),
  async execute(i, client) {
    await i.deferReply({ flags: E });
    return i.editReply({ content: await leadpoll.create(i, client) });
  },
});

components.push({
  match: (id) => id.startsWith(`${leadpoll.PREFIX}:`),
  execute: (i, client) => leadpoll.onButton(i, client),
});

module.exports = { commands, components };
