// /embedbuilder: uitgebreide embed builder (kleur, velden, kanaalkeuze). /embed (onderaan) is de snelle variant. Preview bovenaan, knoppen eronder; "Versturen" plaatst de embed in het gekozen kanaal.
// Flow: /embedbuilder -> [✏️ Tekst] [🖼️ Extra] [➕ Veld] [➖ Veld] [🕒 Tijd] -> kanaal kiezen -> [📨 Versturen]
const {
  SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle,
  ChannelSelectMenuBuilder, ChannelType, PermissionFlagsBits,
} = require('discord.js');
const config = require('../config');
const { E, hasLevel, logAction } = require('../utils');

const commands = [];
const components = [];

const TTL = 30 * 60 * 1000; // een builder blijft 30 minuten staan
const sessions = new Map(); // userId -> { data, content, channelId, at }
const NO_MENTIONS = { parse: [] };

const newData = () => ({ title: '', description: '', color: config.color, author: '', footer: config.footerText || '', thumbnail: '', image: '', timestamp: false, fields: [] });
const sweep = () => { for (const [k, s] of sessions) if (Date.now() - s.at > TTL) sessions.delete(k); };

// ---------- embed bouwen / controleren ----------
const hasBody = (d) => !!(d.title || d.description || d.fields.length || d.image || d.thumbnail || d.author);
const totalLen = (d) => (d.title || '').length + (d.description || '').length + (d.author || '').length + (d.footer || '').length
  + d.fields.reduce((n, f) => n + f.name.length + f.value.length, 0);

function build(d) {
  const e = new EmbedBuilder().setColor(d.color);
  if (d.title) e.setTitle(d.title);
  if (d.description) e.setDescription(d.description);
  if (d.author) e.setAuthor({ name: d.author });
  if (d.footer) e.setFooter({ text: d.footer });
  if (d.thumbnail) e.setThumbnail(d.thumbnail);
  if (d.image) e.setImage(d.image);
  if (d.timestamp) e.setTimestamp();
  if (d.fields.length) e.addFields(d.fields);
  return e;
}

function render(s) {
  const d = s.data;
  const preview = hasBody(d) ? build(d) : new EmbedBuilder().setColor(d.color).setDescription('*Je embed is nog leeg. Klik op **✏️ Tekst** om te beginnen.*');
  const btn = (id, label, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
  const channelMenu = new ChannelSelectMenuBuilder().setCustomId('eb_channel')
    .setPlaceholder('📍 Kies het kanaal (leeg = het kanaal waar je het commando typde)')
    .setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement).setMinValues(1).setMaxValues(1);
  if (s.channelId) channelMenu.setDefaultChannels(s.channelId);
  const lines = [
    '🛠️ **Embed builder** — zo komt je embed eruit te zien:',
    `📍 Wordt verstuurd naar: ${s.channelId ? `<#${s.channelId}>` : `<#${s.originChannelId}> *(huidig kanaal)*`}`,
    ...(s.content ? [`💬 Bericht boven de embed: ${s.content.slice(0, 200)}`] : []),
    ...(totalLen(d) > 5000 ? [`⚠️ Je embed is ${totalLen(d)}/6000 tekens lang.`] : []),
  ];
  return {
    content: lines.join('\n'),
    embeds: [preview],
    allowedMentions: NO_MENTIONS,
    components: [
      new ActionRowBuilder().addComponents(
        btn('eb_text', '✏️ Tekst'), btn('eb_extra', '🖼️ Extra'), btn('eb_fadd', '➕ Veld').setDisabled(d.fields.length >= 25),
        btn('eb_fdel', '➖ Veld').setDisabled(!d.fields.length), btn('eb_time', `🕒 Tijd: ${d.timestamp ? 'aan' : 'uit'}`),
      ),
      new ActionRowBuilder().addComponents(channelMenu),
      new ActionRowBuilder().addComponents(btn('eb_send', '📨 Versturen', ButtonStyle.Success), btn('eb_cancel', 'Annuleren', ButtonStyle.Danger)),
    ],
  };
}

// ---------- modal-hulpjes ----------
const input = (id, label, { style = TextInputStyle.Short, required = false, max = 100, placeholder, value } = {}) => {
  const t = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setRequired(required).setMaxLength(max);
  if (placeholder) t.setPlaceholder(placeholder);
  if (value) t.setValue(String(value).slice(0, max));
  return new ActionRowBuilder().addComponents(t);
};
const modal = (id, title, ...rows) => new ModalBuilder().setCustomId(id).setTitle(title).addComponents(...rows);
const URL_RE = /^https?:\/\/\S+$/i;
const HEX_RE = /^#?([0-9a-f]{6})$/i;

const reply = (i, content) => i.reply({ content, flags: E });
// Modal-submit vanuit het builder-bericht: werk dat bericht bij (i.update). Foutmelding = los privé bericht, builder blijft staan.
const refresh = (i, s) => { s.at = Date.now(); return i.update(render(s)); };

async function expired(i) {
  const msg = { content: '⌛ Deze builder is verlopen. Gebruik `/embedbuilder` opnieuw.', embeds: [], components: [] };
  if (i.isMessageComponent() || (i.isModalSubmit() && i.isFromMessage())) return i.update(msg);
  return reply(i, msg.content);
}

// ---------- /embedbuilder ----------
commands.push({
  level: 'staff',
  data: new SlashCommandBuilder().setName('embedbuilder').setDescription('Uitgebreide embed builder: kleur, velden, kanaalkeuze en preview'),
  async execute(i) {
    sweep();
    const s = { data: newData(), content: '', channelId: null, originChannelId: i.channelId, at: Date.now() };
    sessions.set(i.user.id, s);
    return i.reply({ ...render(s), flags: E });
  },
});

// ---------- knoppen, menu en formulieren (alles met eb_ ervoor) ----------
components.push({
  match: (id) => id.startsWith('eb_'),
  async execute(i, client) {
    if (!hasLevel(i.member, 'staff')) return reply(i, '⛔ Alleen staff mag de embed builder gebruiken.');
    const s = sessions.get(i.user.id);
    if (!s || Date.now() - s.at > TTL) { sessions.delete(i.user.id); return expired(i); }
    const d = s.data;
    const id = i.customId;

    // ----- formulieren openen -----
    if (id === 'eb_text') {
      return i.showModal(modal('eb_text_m', 'Titel, tekst en kleur',
        input('title', 'Titel', { max: 256, value: d.title }),
        input('description', 'Beschrijving', { style: TextInputStyle.Paragraph, max: 4000, placeholder: '**vet**, [link](url), <@id>, <#kanaal> werken', value: d.description }),
        input('color', 'Kleur (hex-code)', { max: 7, placeholder: '#a3111b', value: `#${d.color.toString(16).padStart(6, '0')}` })));
    }
    if (id === 'eb_extra') {
      return i.showModal(modal('eb_extra_m', 'Auteur, footer, afbeeldingen',
        input('author', 'Auteur (kleine tekst bovenaan)', { max: 256, value: d.author }),
        input('footer', 'Footer (leeg = geen footer)', { max: 2048, value: d.footer }),
        input('thumbnail', 'Thumbnail-URL (rechtsboven)', { max: 2000, placeholder: 'https://…', value: d.thumbnail }),
        input('image', 'Grote afbeelding-URL', { max: 2000, placeholder: 'https://…', value: d.image }),
        input('content', 'Bericht boven de embed', { max: 500, placeholder: 'bijv. een @rol ping', value: s.content })));
    }
    if (id === 'eb_fadd') {
      if (d.fields.length >= 25) return reply(i, '⚠️ Een embed kan maximaal 25 velden hebben.');
      return i.showModal(modal('eb_fadd_m', `Veld ${d.fields.length + 1} toevoegen`,
        input('name', 'Naam van het veld', { required: true, max: 256 }),
        input('value', 'Tekst van het veld', { style: TextInputStyle.Paragraph, required: true, max: 1024 }),
        input('inline', 'Naast elkaar tonen? (ja / nee)', { max: 3, placeholder: 'nee', value: 'nee' })));
    }
    if (id === 'eb_fdel') {
      const lijst = d.fields.map((f, n) => `${n + 1}. ${f.name}`).join(' | ').slice(0, 90);
      return i.showModal(modal('eb_fdel_m', 'Veld verwijderen',
        input('nummer', `Welk veld? (1 t/m ${d.fields.length})`, { required: true, max: 2, placeholder: lijst || '1' })));
    }

    // ----- formulieren verwerken -----
    if (id === 'eb_text_m') {
      const color = i.fields.getTextInputValue('color').trim();
      const hex = HEX_RE.exec(color);
      if (color && !hex) return reply(i, '⚠️ Ongeldige kleur. Gebruik een hex-code zoals `#a3111b`. Er is niets gewijzigd.');
      const next = { ...d, title: i.fields.getTextInputValue('title').trim(), description: i.fields.getTextInputValue('description').trim(), color: hex ? parseInt(hex[1], 16) : config.color };
      if (totalLen(next) > 6000) return reply(i, '⚠️ Een embed mag samen maximaal 6000 tekens hebben. Er is niets gewijzigd.');
      s.data = next;
      return refresh(i, s);
    }
    if (id === 'eb_extra_m') {
      const get = (k) => i.fields.getTextInputValue(k).trim();
      for (const [k, naam] of [['thumbnail', 'Thumbnail'], ['image', 'Afbeelding']]) {
        if (get(k) && !URL_RE.test(get(k))) return reply(i, `⚠️ ${naam}-URL moet met http:// of https:// beginnen. Er is niets gewijzigd.`);
      }
      const next = { ...d, author: get('author'), footer: get('footer'), thumbnail: get('thumbnail'), image: get('image') };
      if (totalLen(next) > 6000) return reply(i, '⚠️ Een embed mag samen maximaal 6000 tekens hebben. Er is niets gewijzigd.');
      s.data = next;
      s.content = get('content');
      return refresh(i, s);
    }
    if (id === 'eb_fadd_m') {
      if (d.fields.length >= 25) return reply(i, '⚠️ Een embed kan maximaal 25 velden hebben.');
      const inline = /^(j|ja|y|yes|true|1)$/i.test(i.fields.getTextInputValue('inline').trim());
      const next = { ...d, fields: [...d.fields, { name: i.fields.getTextInputValue('name').trim(), value: i.fields.getTextInputValue('value').trim(), inline }] };
      if (totalLen(next) > 6000) return reply(i, '⚠️ Een embed mag samen maximaal 6000 tekens hebben. Het veld is niet toegevoegd.');
      s.data = next;
      return refresh(i, s);
    }
    if (id === 'eb_fdel_m') {
      const n = Number(i.fields.getTextInputValue('nummer').trim());
      if (!Number.isInteger(n) || n < 1 || n > d.fields.length) return reply(i, `⚠️ Kies een nummer van 1 t/m ${d.fields.length}.`);
      d.fields.splice(n - 1, 1);
      return refresh(i, s);
    }

    // ----- overige knoppen -----
    if (id === 'eb_time') { d.timestamp = !d.timestamp; return refresh(i, s); }
    if (id === 'eb_channel') { s.channelId = i.values[0]; return refresh(i, s); }
    if (id === 'eb_cancel') {
      sessions.delete(i.user.id);
      return i.update({ content: '🗑️ Embed builder geannuleerd.', embeds: [], components: [] });
    }
    if (id === 'eb_send') {
      if (!hasBody(d)) return reply(i, '⚠️ Je embed is nog leeg. Vul eerst een titel, tekst, veld of afbeelding in.');
      if (totalLen(d) > 6000) return reply(i, '⚠️ Je embed is langer dan 6000 tekens. Kort hem in.');
      const ch = await i.guild.channels.fetch(s.channelId || s.originChannelId).catch(() => null);
      if (!ch?.isTextBased()) return reply(i, '⚠️ Dat kanaal bestaat niet meer of is geen tekstkanaal. Kies een ander kanaal.');
      const need = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages];
      if (!ch.permissionsFor(i.member)?.has(need)) return reply(i, `⛔ Je mag zelf niet in ${ch} berichten sturen.`);
      if (!ch.permissionsFor(i.guild.members.me)?.has([...need, PermissionFlagsBits.EmbedLinks])) return reply(i, `⚠️ Ik mag in ${ch} geen embeds sturen. Geef de bot *Berichten versturen* en *Insluiten van links* in dat kanaal.`);
      await i.deferUpdate();
      try {
        await ch.send({ ...(s.content ? { content: s.content } : {}), embeds: [build(d)], allowedMentions: { parse: ['users', 'roles'] } });
      } catch (err) {
        return i.followUp({ content: `⚠️ Versturen mislukt: ${err.message}`, flags: E }).catch(() => {});
      }
      sessions.delete(i.user.id);
      await i.editReply({ content: `✅ Embed verstuurd in ${ch}.`, embeds: [], components: [] });
      logAction(client, i, '📨 Embed verstuurd', `${i.user} verstuurde een embed in ${ch}${d.title ? `: **${d.title}**` : '.'}`);
    }
  },
});

// ---------- /embed (snel): titel + tekst + optionele afbeeldingen, direct in dit kanaal ----------
// Port van het Python-voorbeeldscript: formulier met Titel, Inhoud, Thumbnail (leeg = servericoon) en grote afbeelding.
const guildIcon = (guild) => guild.iconURL({ size: 256 }) || undefined;
commands.push({
  level: 'staff',
  data: new SlashCommandBuilder().setName('embed').setDescription('Maak een nette embed in dit kanaal (titel, tekst en afbeeldingen)'),
  async execute(i) {
    return i.showModal(modal('eq_modal', 'Embed maken',
      input('titel', 'Titel', { required: true, max: 256, placeholder: 'Bijv. Onze diensten' }),
      input('inhoud', 'Inhoud', { style: TextInputStyle.Paragraph, required: true, max: 4000, placeholder: 'Typ hier je tekst. Meerdere regels mogen.' }),
      input('thumbnail', 'Thumbnail-afbeelding (URL, optioneel)', { max: 300, placeholder: 'https://... (leeg = servericoon)' }),
      input('image', 'Grote afbeelding onderaan (URL, optioneel)', { max: 300, placeholder: 'https://...' })));
  },
});

components.push({
  match: (id) => id === 'eq_modal',
  async execute(i, client) {
    if (!hasLevel(i.member, 'staff')) return reply(i, '⛔ Alleen staff mag /embed gebruiken.');
    const get = (k) => i.fields.getTextInputValue(k).trim();
    const notes = [];
    const e = new EmbedBuilder().setColor(config.color).setTitle(get('titel')).setDescription(get('inhoud'))
      .setFooter({ text: config.footerText || i.guild.name, iconURL: guildIcon(i.guild) });
    const thumb = get('thumbnail');
    if (thumb && URL_RE.test(thumb)) e.setThumbnail(thumb);
    else {
      if (thumb) notes.push('De thumbnail-link was ongeldig, ik gebruik de servericoon.');
      if (guildIcon(i.guild)) e.setThumbnail(guildIcon(i.guild));
    }
    const img = get('image');
    if (img && URL_RE.test(img)) e.setImage(img);
    else if (img) notes.push('De link van de grote afbeelding was ongeldig en is genegeerd.');

    const ch = i.channel;
    const need = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks];
    const FOUT = 'Ik kon de embed niet plaatsen. Controleer of de afbeelding-links kloppen en of ik berichten mag sturen in dit kanaal.';
    if (!ch?.isTextBased() || !ch.permissionsFor(i.guild.members.me)?.has(need)) return reply(i, `⚠️ ${FOUT}`);
    try { await ch.send({ embeds: [e], allowedMentions: { parse: ['users', 'roles'] } }); }
    catch { return reply(i, `⚠️ ${FOUT}`); }
    await i.reply({ content: `✅ Embed geplaatst in dit kanaal.${notes.length ? `\n⚠️ ${notes.join('\n⚠️ ')}` : ''}`, flags: E });
    logAction(client, i, '📨 Embed geplaatst', `${i.user} plaatste een embed in ${ch}: **${get('titel')}**`);
  },
});

module.exports = { commands, components };
