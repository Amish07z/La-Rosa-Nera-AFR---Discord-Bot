// Typt een sollicitant in zijn ticket terwijl het formulier nog niet af is? Dan krijgt hij meteen uitleg.
// Stuurt hij een foto en is het formulier af? Dan gaat de sollicitatie automatisch naar de staff.
const { Events, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const config = require('./config');
const db = require('./db');
const { submitApplication, allFilled, isFoto } = require('./commands/tickets');

const last = new Map(); // kanaal -> { at, msg }

function init(client) {
  client.on(Events.MessageCreate, async (message) => {
    try {
      if (message.author.bot || message.guildId !== config.guildId) return;
      const t = db.data.tickets[message.channelId];
      if (!t || t.type !== 'sollicitatie' || t.submitted || message.author.id !== t.userId) return;
      if (message.attachments.some(isFoto)) {
        if (allFilled(t) && await submitApplication({ channel: message.channel, user: message.author, guild: message.guild }, client, t)) {
          await message.reply('✅ Je sollicitatie is naar de staff gestuurd!');
        }
        return;
      }
      const open = [1, 2, 3].filter((n) => !t.answers?.[n]);
      if (!open.length) return;
      const prev = last.get(message.channelId);
      if (prev && Date.now() - prev.at < 20000) return;
      last.set(message.channelId, { at: Date.now() });
      await prev?.msg?.delete().catch(() => {});
      const link = t.formMessageId ? `https://discord.com/channels/${message.guildId}/${message.channelId}/${t.formMessageId}` : null;
      const msg = await message.reply({
        content: `## ⛔ Typen telt niet!\nJe **moet op de knoppen drukken** om te solliciteren. Wat je hier typt wordt **niet** meegenomen.\n👉 Nog in te vullen: **${open.map((n) => `Deel ${n}`).join(', ')}**`,
        components: link ? [new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Ga naar de knoppen').setEmoji('👆').setURL(link))] : [],
      });
      last.set(message.channelId, { at: Date.now(), msg });
    } catch (e) { console.error('Sollicitatie-herinnering mislukt:', e.message); }
  });
}
module.exports = { init };
