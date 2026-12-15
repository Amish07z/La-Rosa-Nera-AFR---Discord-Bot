const { SlashCommandBuilder } = require('discord.js');
const config = require('../config');
const { E, embed } = require('../utils');
const verify = require('../verify');

const commands = [];

// /regelspaneel: (her)plaatst het regels-accepteren paneel en controleert of nieuwe leden niet te veel zien
commands.push({
  level: 'management',
  data: new SlashCommandBuilder().setName('regelspaneel').setDescription('Plaats of werk het regels-accepteren paneel bij en controleer de zichtbaarheid')
    .addBooleanOption((o) => o.setName('rechten').setDescription('Zet het regels-kanaal goed: alleen lezen voor @everyone, verborgen voor Inwoners')),
  async execute(i, client) {
    await i.deferReply({ flags: E });
    const lines = [];
    try {
      if (i.options.getBoolean('rechten')) { await verify.applyPermissions(i.guild); lines.push('🔒 Rechten van het regels-kanaal ingesteld (alleen lezen, verborgen voor Inwoners).'); }
      const r = await verify.ensurePanel(client, { force: true });
      lines.push(r.created ? `✅ Paneel geplaatst in <#${r.msg.channelId}>.` : '✅ Paneel bijgewerkt.');
      const { problems, visible } = await verify.audit(i.guild);
      problems.forEach((p) => lines.push(`⚠️ ${p}`));
      if (visible.length) {
        lines.push(`⚠️ **${visible.length} kanaal/kanalen** zijn ook zichtbaar voor @everyone, dus voor leden die de regels nog niet hebben geaccepteerd:`);
        lines.push(visible.slice(0, 15).map((c) => `• ${c}`).join('\n') + (visible.length > 15 ? `\n… en ${visible.length - 15} meer` : ''));
        lines.push('Zet bij die kanalen/categorieën **Kanaal bekijken** uit voor @everyone en aan voor de juiste rollen.');
      } else if (!problems.length) lines.push('✅ Alle andere kanalen zijn verborgen voor @everyone: alleen met de Inwoner-rol (of een andere rol) zie je ze.');
    } catch (err) { lines.push(`⚠️ Mislukt: ${err.message}`); }
    return i.editReply({ embeds: [embed('📜 Regels-accepteren', lines.join('\n'))] });
  },
});

// /inwonerall: geeft in één keer ALLE leden (zonder bots) de Inwoner-rol. Handig voor leden die er al waren voordat regels-accepteren bestond.
commands.push({
  level: 'management',
  data: new SlashCommandBuilder().setName('inwonerall').setDescription('Geef iedereen in de server (behalve bots) de Inwoner-rol'),
  async execute(i) {
    await i.deferReply({ flags: E });
    const role = config.inwonerRoleId ? i.guild.roles.cache.get(config.inwonerRoleId) : null;
    if (!role) return i.editReply({ embeds: [embed('⚠️ Inwoner-rol niet gevonden', 'Zet `inwonerRoleId` goed in config.js.')] });
    if (role.position >= i.guild.members.me.roles.highest.position) return i.editReply({ embeds: [embed('⚠️ Rol te hoog', `Zet de bot-rol in Serverinstellingen > Rollen **boven** ${role}.`)] });
    const members = await i.guild.members.fetch();
    const todo = members.filter((m) => !m.user.bot && !m.roles.cache.has(role.id));
    if (!todo.size) return i.editReply({ embeds: [embed('✅ Niets te doen', `Iedereen heeft de ${role}-rol al.`)] });
    let ok = 0, fail = 0, n = 0;
    for (const m of todo.values()) {
      await m.roles.add(role, `/inwonerall door ${i.user.tag}`).then(() => ok++).catch(() => fail++);
      if (++n % 25 === 0) i.editReply({ embeds: [embed('⏳ Bezig...', `${n}/${todo.size} leden verwerkt.`)] }).catch(() => {});
    }
    return i.editReply({ embeds: [embed('✅ Inwoner-rol gegeven', `${role} gegeven aan **${ok}** leden.${fail ? `\n⚠️ Mislukt bij **${fail}** leden (bijv. hoger dan de bot).` : ''}`)] });
  },
});

module.exports = { commands };
