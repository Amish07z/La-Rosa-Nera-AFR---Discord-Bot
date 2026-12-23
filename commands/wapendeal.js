// Wapendeal-ticket: het lid vult in wat hij gaf, de leiding wat hij terugkreeg, en het lid bevestigt dat het klopt.
// Het ticket zelf wordt aangemaakt via het ticketpanel (zie commands/tickets.js en config.ticketTypes).
const {
  SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle,
} = require('discord.js');
const config = require('../config');
const db = require('../db');
const { E, hasLevel, embed, logAction } = require('../utils');

// Wie mag invullen wat er is teruggegeven? Staan er ID's in config.wapendealBeheerderIds, dan alleen die personen. Anders het kader.
const isBeheerder = (member) => {
  const ids = config.wapendealBeheerderIds || [];
  return ids.length ? ids.includes(member.id) : hasLevel(member, 'lead');
};
const ticketVan = (i) => {
  const t = db.data.tickets[i.channel.id];
  return t?.type === 'wapendeal' ? t : null;
};

function dealEmbed(t) {
  const d = t.deal || {};
  const blok = (x) => (x ? `${x.items}${x.extra ? `\n**Extra:** ${x.extra}` : ''}\n*Ingevuld door <@${x.door}>*` : '_Nog niet ingevuld_');
  const status = d.akkoord ? `✅ **Akkoord** door <@${t.userId}>. Deze deal is rond.`
    : d.probleem ? `⚠️ **Niet akkoord:** ${d.probleem}`
      : d.gegeven && d.terug ? `⏳ Wacht op <@${t.userId}>: klik op **Klopt** of **Klopt niet**.`
        : '📝 Beide kanten moeten nog worden ingevuld.';
  return embed('🔫 Wapendeal', `Wapendeal van <@${t.userId}>\n\n**📤 Wat het lid heeft gegeven**\n${blok(d.gegeven)}\n\n**📥 Wat het lid terugkreeg**\n${blok(d.terug)}\n\n**Status:** ${status}`, config.logColor);
}

function dealButtons(t) {
  const d = t.deal || {};
  const knop = (id, label, emoji, style, uit) => new ButtonBuilder().setCustomId(id).setLabel(label).setEmoji(emoji).setStyle(style).setDisabled(!!uit);
  const compleet = d.gegeven && d.terug;
  return [
    new ActionRowBuilder().addComponents(
      knop('wd_gegeven', 'Wat ik gaf', '📤', ButtonStyle.Danger, d.akkoord),
      knop('wd_terug', 'Wat hij terugkreeg (leiding)', '📥', ButtonStyle.Secondary, d.akkoord),
    ),
    new ActionRowBuilder().addComponents(
      knop('wd_klopt', 'Klopt', '✅', ButtonStyle.Success, d.akkoord || !compleet),
      knop('wd_nietklopt', 'Klopt niet', '⚠️', ButtonStyle.Secondary, d.akkoord || !compleet),
      knop('ticket_close', 'Sluiten', '🔒', ButtonStyle.Danger),
    ),
  ];
}
const dealPayload = (t) => ({ embeds: [dealEmbed(t)], components: dealButtons(t), allowedMentions: { parse: [] } });

// Controleert of deze persoon op deze knop mag drukken. Geeft een foutmelding terug, of null als het mag.
function weiger(i, t, actie) {
  if (!t) return 'Dit werkt alleen in een wapendeal-ticket.';
  if (t.deal?.akkoord) return 'Deze deal is al bevestigd en kan niet meer worden aangepast.';
  if (actie === 'terug') return isBeheerder(i.member) ? null : 'Alleen de leiding kan invullen wat er is teruggegeven.';
  if (i.user.id !== t.userId) return 'Alleen het lid van dit ticket kan dit doen.';
  return i.member.roles.cache.has(config.gangRoleId) ? null : 'Je hebt de La Rosa Nera-rol niet.';
}

const veld = (id, label, style, max, ph, verplicht, oud) => {
  const inp = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setMaxLength(max).setRequired(verplicht).setPlaceholder(ph);
  if (oud) inp.setValue(oud);
  return new ActionRowBuilder().addComponents(inp);
};

const components = [];

for (const kant of ['gegeven', 'terug']) {
  components.push({
    match: (id) => id === `wd_${kant}`,
    async execute(i) {
      const t = ticketVan(i);
      const nee = weiger(i, t, kant);
      if (nee) return i.reply({ content: `⛔ ${nee}`, flags: E });
      const oud = t.deal?.[kant];
      return i.showModal(new ModalBuilder().setCustomId(`wd_modal_${kant}`).setTitle(kant === 'gegeven' ? 'Wat heb je gegeven?' : 'Wat heeft het lid teruggekregen?').addComponents(
        veld('items', 'Wapens / ammo / items / geld', TextInputStyle.Paragraph, 1000, 'Bijv. 500.000 cash, 2x pistool, 100x ammo', true, oud?.items),
        veld('extra', 'Extra (wanneer, waar, afspraak)', TextInputStyle.Short, 200, 'Bijv. gisteren op het HQ', false, oud?.extra),
      ));
    },
  });

  components.push({
    match: (id) => id === `wd_modal_${kant}`,
    async execute(i, client) {
      const t = ticketVan(i);
      const nee = weiger(i, t, kant);
      if (nee) return i.reply({ content: `⛔ ${nee}`, flags: E });
      const items = i.fields.getTextInputValue('items').trim();
      const extra = i.fields.getTextInputValue('extra').trim();
      // Na een wijziging moet het lid opnieuw bevestigen
      t.deal = { ...t.deal, [kant]: { items, extra, door: i.user.id }, akkoord: false, probleem: null, versie: (t.deal?.versie || 0) + 1 };
      db.setTicket(i.channel.id, t);
      await i.update(dealPayload(t));
      if (t.deal.gegeven && t.deal.terug) await i.channel.send({ content: `<@${t.userId}> beide kanten zijn ingevuld. Controleer het en klik op **Klopt** of **Klopt niet**.`, allowedMentions: { users: [t.userId] } });
      logAction(client, i, '🔫 Wapendeal ingevuld', `${i.user} vulde **${kant === 'gegeven' ? 'gegeven' : 'teruggekregen'}** in (${i.channel}):\n${items}`);
    },
  });
}

components.push({
  match: (id) => id === 'wd_klopt',
  async execute(i, client) {
    const t = ticketVan(i);
    const nee = weiger(i, t, 'klopt');
    if (nee) return i.reply({ content: `⛔ ${nee}`, flags: E });
    if (!t.deal?.gegeven || !t.deal?.terug) return i.reply({ content: '⛔ Nog niet alles is ingevuld.', flags: E });
    t.deal.akkoord = true; t.deal.probleem = null;
    db.setTicket(i.channel.id, t);
    await i.update(dealPayload(t));
    logAction(client, i, '✅ Wapendeal akkoord', `${i.user} bevestigde de deal (${i.channel}).\n**Gegeven:** ${t.deal.gegeven.items}\n**Teruggekregen:** ${t.deal.terug.items}`);
  },
});

components.push({
  match: (id) => id === 'wd_nietklopt',
  async execute(i) {
    const t = ticketVan(i);
    const nee = weiger(i, t, 'klopt');
    if (nee) return i.reply({ content: `⛔ ${nee}`, flags: E });
    return i.showModal(new ModalBuilder().setCustomId('wd_modal_probleem').setTitle('Wat klopt er niet?').addComponents(
      veld('reden', 'Uitleg', TextInputStyle.Paragraph, 500, 'Bijv. ik kreeg 1 pistool in plaats van 2', true),
    ));
  },
});

components.push({
  match: (id) => id === 'wd_modal_probleem',
  async execute(i, client) {
    const t = ticketVan(i);
    const nee = weiger(i, t, 'klopt');
    if (nee) return i.reply({ content: `⛔ ${nee}`, flags: E });
    t.deal.probleem = i.fields.getTextInputValue('reden').trim();
    db.setTicket(i.channel.id, t);
    await i.update(dealPayload(t));
    const door = t.deal.terug?.door;
    if (door) await i.channel.send({ content: `<@${door}> ⚠️ <@${t.userId}> zegt dat de deal niet klopt. Kijk even mee.`, allowedMentions: { users: [door] } });
    logAction(client, i, '⚠️ Wapendeal niet akkoord', `${i.user} (${i.channel}): ${t.deal.probleem}`);
  },
});

const commands = [{
  level: 'staff',
  data: new SlashCommandBuilder().setName('wapendealformulier').setDescription('Stuur het wapendeal-formulier opnieuw in dit ticket'),
  async execute(i) {
    const t = ticketVan(i);
    if (!t) return i.reply({ content: 'Dit werkt alleen in een wapendeal-ticket.', flags: E });
    await i.channel.send(dealPayload(t));
    return i.reply({ content: '✅ Formulier opnieuw geplaatst.', flags: E });
  },
}];

module.exports = { commands, components, dealPayload };
