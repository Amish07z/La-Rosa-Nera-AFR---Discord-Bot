const { SlashCommandBuilder } = require('discord.js');
const config = require('../config');
const db = require('../db');
const { sendToChannel, E, embed, logAction, dm, outranks, canManageRole, addZicht, addZichtPrive, vis, getTimedOut, fmtLeft, idFromInput } = require('../utils');
const { updateBlacklistPanel } = require('../panels');
const { doWarn, doRemoveWarn, doBlacklist, doUnblacklist } = require('../modactions');

const commands = [];
const ts = (d) => `<t:${Math.floor(d / 1000)}:d>`;
const overviewChannel = (i) => [config.channels.warns, config.channels.blacklist].includes(i.channelId);
// Warn/intrekken duurt even: defer direct om de Discord-timeout te voorkomen.
// Succes-embeds worden als gewone kanaalberichten geplaatst en verdwijnen niet.
// Alleen de uitvoerder krijgt een privébevestiging; fouten blijven privé.
async function replyResult(i, client, key, work) {
  await i.deferReply({ flags: E });
  const res = await work();
  if (res.error) return i.editReply({ content: res.error });
  const payload = { embeds: [res.embed] };
  const msg = await (config.channels[key]
    ? sendToChannel(client, key, payload)
    : Promise.resolve(null));
  const posted = msg || (i.channel?.isTextBased() ? await i.channel.send(payload).catch(() => null) : null);
  return i.editReply({ content: posted
    ? `✅ Embed geplaatst in ${posted.channelId === i.channelId ? 'dit kanaal' : `<#${posted.channelId}>`}.`
    : '⚠️ De embed kon niet in een kanaal worden geplaatst. Controleer de botpermissies.' });
}

// ---------- /warn <nummer> <user> <reden> ----------
commands.push({
  level: 'staff',
  data: new SlashCommandBuilder().setName('warn').setDescription('Geef een speler een waarschuwing')
    .addIntegerOption((o) => o.setName('nummer').setDescription(`Welke waarschuwing is dit? (1 t/m ${config.maxWarns})`).setRequired(true).setMinValue(1).setMaxValue(config.maxWarns))
    .addUserOption((o) => o.setName('user').setDescription('Wie krijgt de warn?').setRequired(true))
    .addStringOption((o) => o.setName('reden').setDescription('Reden van de warn').setRequired(true)),
  async execute(i, client) {
    return replyResult(i, client, 'warns', () => doWarn(i, client, { user: i.options.getUser('user'), nummer: i.options.getInteger('nummer'), reden: i.options.getString('reden') }));
  },
});

// ---------- /warns ----------
commands.push({
  level: 'everyone',
  data: new SlashCommandBuilder().setName('warns').setDescription('Bekijk de warns van een speler')
    .addUserOption((o) => o.setName('user').setDescription('Speler (leeg = jezelf)'))
    .addStringOption(addZicht),
  async execute(i) {
    const user = i.options.getUser('user') || i.user;
    const list = db.getWarns(user.id);
    const text = list.length
      ? list.map((w) => `**Warn ${w.nummer}** • ${ts(w.date)} • <@${w.modId}>\n${w.reason}`).join('\n\n')
      : 'Deze speler heeft geen warns. 🎉';
    return i.reply({ embeds: [embed(`Warns van ${user.tag} (${list.length})`, text)], ...vis(i) });
  },
});

// ---------- /removewarn <speler> <nummer> <reden> (dropdowns: spelers met warns, daarna hun warns) ----------
commands.push({
  level: 'staff',
  data: new SlashCommandBuilder().setName('removewarn').setDescription('Trek een waarschuwing in (kies uit de lijst)')
    .addStringOption((o) => o.setName('speler').setDescription('Kies een speler met warns').setRequired(true).setAutocomplete(true))
    .addIntegerOption((o) => o.setName('nummer').setDescription('Welke warn? (verschijnt na het kiezen van een speler)').setRequired(true).setAutocomplete(true))
    .addStringOption((o) => o.setName('reden').setDescription('Reden van intrekken').setRequired(true)),
  async autocomplete(i) {
    const focused = i.options.getFocused(true);
    const q = String(focused.value).toLowerCase();
    if (focused.name === 'speler') {
      const list = db.getWarnedUsers()
        .map((w) => {
          const tag = i.client.users.cache.get(w.userId)?.tag || w.tag || w.userId;
          return { name: `${tag} • ${w.count} warn${w.count === 1 ? '' : 's'}`.slice(0, 100), value: w.userId, search: `${tag} ${w.userId}`.toLowerCase() };
        })
        .filter((c) => c.search.includes(q))
        .slice(0, 25)
        .map(({ name, value }) => ({ name, value }));
      return i.respond(list).catch(() => {});
    }
    // nummer: alleen de warns van de gekozen speler
    const id = idFromInput(i.options.getString('speler'));
    const list = id
      ? db.getWarns(id)
        .filter((w) => String(w.nummer).includes(q))
        .slice(0, 25)
        .map((w) => ({ name: `Warn ${w.nummer} • ${w.reason}`.slice(0, 100), value: w.nummer }))
      : [];
    return i.respond(list).catch(() => {});
  },
  async execute(i, client) {
    const id = idFromInput(i.options.getString('speler'));
    const nummer = i.options.getInteger('nummer');
    const reden = i.options.getString('reden');
    if (!id) return i.reply({ content: 'Kies een speler uit de lijst.', flags: E });
    return replyResult(i, client, 'warns', () => doRemoveWarn(i, client, { userId: id, nummer, reden }));
  },
});

// ---------- /mute <user> <minuten> [reden] ----------
commands.push({
  level: 'staff',
  data: new SlashCommandBuilder().setName('mute').setDescription('Mute (timeout) een speler')
    .addUserOption((o) => o.setName('user').setDescription('Speler').setRequired(true))
    .addIntegerOption((o) => o.setName('minuten').setDescription('Hoeveel minuten? (max 40320 = 28 dagen)').setRequired(true).setMinValue(1).setMaxValue(40320))
    .addStringOption((o) => o.setName('reden').setDescription('Reden')),
  async execute(i, client) {
    const user = i.options.getUser('user');
    const minutes = i.options.getInteger('minuten');
    const reden = i.options.getString('reden') || 'Geen reden opgegeven';
    const member = await i.guild.members.fetch(user.id).catch(() => null);
    if (!member) return i.reply({ content: 'Speler niet gevonden in de server.', flags: E });
    if (!outranks(i, member) || !member.moderatable) return i.reply({ content: 'Ik of jij kan deze speler niet muten (rolhiërarchie).', flags: E });
    await member.timeout(minutes * 60 * 1000, `${i.user.tag}: ${reden}`);
    await dm(user, embed('🔇 Je bent gemuted', `**Server:** ${config.serverName}\n**Duur:** ${minutes} min\n**Reden:** ${reden}`));
    const e = embed('🔇 Speler gemuted', `**Speler:** ${user}\n**Door:** ${i.user}\n**Duur:** ${minutes} minuten\n**Reden:** ${reden}`);
    await i.reply({ embeds: [e] });
    logAction(client, i, '🔇 Mute', `${user} gemuted voor **${minutes} min**.\nReden: ${reden}`);
  },
});

// ---------- /untimeout & /unmute <speler> [reden] (dropdown met wie er nu getimeout/gemuted is) ----------
const timeoutAutocomplete = async (i) => {
  const q = String(i.options.getFocused()).toLowerCase();
  let list = [];
  try {
    list = (await getTimedOut(i.guild))
      .filter((m) => `${m.user.tag} ${m.displayName} ${m.id}`.toLowerCase().includes(q))
      .slice(0, 25)
      .map((m) => ({ name: `${m.user.tag} • nog ${fmtLeft(m.communicationDisabledUntilTimestamp - Date.now())}`.slice(0, 100), value: m.id }));
  } catch { /* lege lijst */ }
  return i.respond(list).catch(() => {});
};

function untimeoutCommand(name, description, titel) {
  return {
    level: 'staff',
    data: new SlashCommandBuilder().setName(name).setDescription(description)
      .addStringOption((o) => o.setName('speler').setDescription('Kies een speler die nu getimeout is').setRequired(true).setAutocomplete(true))
      .addStringOption((o) => o.setName('reden').setDescription('Reden')),
    autocomplete: timeoutAutocomplete,
    async execute(i, client) {
      const id = idFromInput(i.options.getString('speler'));
      const reden = i.options.getString('reden') || 'Geen reden opgegeven';
      if (!id) return i.reply({ content: 'Kies een speler uit de lijst.', flags: E });
      const member = await i.guild.members.fetch({ user: id, force: true }).catch(() => null);
      if (!member) return i.reply({ content: 'Speler niet gevonden in de server.', flags: E });
      if (!member.isCommunicationDisabled()) return i.reply({ content: 'Deze speler heeft geen timeout.', flags: E });
      if (!member.moderatable) return i.reply({ content: 'Ik kan de timeout van deze speler niet weghalen (rolhiërarchie).', flags: E });
      await member.timeout(null, `${titel} door ${i.user.tag}: ${reden}`);
      const e = embed('🔊 Timeout opgeheven', `**Speler:** ${member.user}\n**Door:** ${i.user}\n**Reden:** ${reden}`, config.logColor);
      await i.reply({ embeds: [e] });
      logAction(client, i, '🔊 Timeout opgeheven', `${member.user}: timeout opgeheven.\nReden: ${reden}`);
    },
  };
}
commands.push(untimeoutCommand('untimeout', 'Haal een timeout weg (kies uit de lijst)', 'Untimeout'));
commands.push(untimeoutCommand('unmute', 'Haal een mute weg (kies uit de lijst)', 'Unmute'));

// ---------- /clear ----------
commands.push({
  level: 'staff',
  data: new SlashCommandBuilder().setName('clear').setDescription('Verwijder berichten in dit kanaal')
    .addIntegerOption((o) => o.setName('aantal').setDescription('Aantal berichten (1-100)').setRequired(true).setMinValue(1).setMaxValue(100)),
  async execute(i, client) {
    const n = i.options.getInteger('aantal');
    const user = i.options.getUser('user');
    await i.deferReply({ flags: E });
    let deleted;
    if (user) {
      const fetched = await i.channel.messages.fetch({ limit: 100 });
      const filtered = [...fetched.filter((m) => m.author.id === user.id).values()].slice(0, n);
      deleted = await i.channel.bulkDelete(filtered, true);
    } else {
      deleted = await i.channel.bulkDelete(n, true);
    }
    await i.editReply(`🧹 ${deleted.size} bericht(en) verwijderd. (Berichten ouder dan 14 dagen kunnen niet bulk-verwijderd worden.)`);
    logAction(client, i, '🧹 Clear', `**${deleted.size}** berichten verwijderd in ${i.channel}${user ? ` van ${user}` : ''}.`);
  },
});

// ---------- /clearuser (zelfde als /clear, maar alleen berichten van één speler) ----------
commands.push({
  level: 'staff',
  data: new SlashCommandBuilder().setName('clearuser').setDescription('Verwijder berichten van één speler in dit kanaal')
    .addUserOption((o) => o.setName('user').setDescription('Van wie?').setRequired(true))
    .addIntegerOption((o) => o.setName('aantal').setDescription('Aantal berichten (1-100)').setRequired(true).setMinValue(1).setMaxValue(100)),
  execute: commands.find((c) => c.data.name === 'clear').execute,
});

// ---------- /blacklist <user> <reden> [duur] ----------
commands.push({
  level: 'management',
  data: new SlashCommandBuilder().setName('blacklist').setDescription('Zet een speler op de blacklist (geen tickets/sollicitaties)')
    .addUserOption((o) => o.setName('user').setDescription('Speler').setRequired(true))
    .addStringOption((o) => o.setName('reden').setDescription('Reden').setRequired(true))
    .addIntegerOption((o) => o.setName('duur').setDescription('Aantal dagen (leeg = permanent)').setMinValue(1).setMaxValue(365)),
  async execute(i, client) {
    await i.deferReply({ flags: E });
    const res = await doBlacklist(i, client, { user: i.options.getUser('user'), reden: i.options.getString('reden'), dagen: i.options.getInteger('duur') });
    return i.editReply(res.error || res.text);
  },
});

// ---------- /unblacklist <speler> (dropdown met wie er nu op de blacklist staat) ----------
commands.push({
  level: 'management',
  data: new SlashCommandBuilder().setName('unblacklist').setDescription('Haal een speler van de blacklist (kies uit de lijst)')
    .addStringOption((o) => o.setName('speler').setDescription('Kies een geblackliste speler').setRequired(true).setAutocomplete(true)),
  // Dropdown: alle spelers die op dit moment op de blacklist staan (max 25, filtert op wat je typt)
  async autocomplete(i) {
    const q = String(i.options.getFocused()).toLowerCase();
    const list = db.getBlacklist()
      .map((b) => {
        const wie = b.tag || b.userId;
        const wanneer = b.until ? `tot ${new Date(b.until).toLocaleDateString('nl-NL', { day: '2-digit', month: '2-digit', timeZone: 'Europe/Amsterdam' })}` : 'permanent';
        return { name: `${wie} • ${wanneer} • ${b.reason || 'geen reden'}`.slice(0, 100), value: b.userId, search: `${wie} ${b.userId} ${b.reason || ''}`.toLowerCase() };
      })
      .filter((c) => c.search.includes(q))
      .slice(0, 25)
      .map(({ name, value }) => ({ name, value }));
    return i.respond(list);
  },
  async execute(i, client) {
    const id = i.options.getString('speler').trim().replace(/[<@!>]/g, ''); // werkt ook met een geplakt ID of @mention
    await i.deferReply({ flags: E });
    const res = await doUnblacklist(i, client, id);
    return i.editReply(res.error || res.text);
  },
});

// ---------- /blacklistlijst (lijst plaatsen of bijwerken) ----------
commands.push({
  level: 'management',
  data: new SlashCommandBuilder().setName('blacklistlijst').setDescription('Plaats of werk de blacklist-lijst bij'),
  async execute(i, client) {
    await i.deferReply({ flags: E });
    try {
      const res = await updateBlacklistPanel(client, i.channel);
      if (!res) return i.editReply('⚠️ Geen blacklist-kanaal gevonden (zet `channels.blacklist` in config.js).');
      return i.editReply(res.created ? `✅ Blacklist-lijst geplaatst in <#${res.msg.channelId}>.` : '✅ Blacklist-lijst bijgewerkt.');
    } catch (err) { return i.editReply(`⚠️ Mislukt: ${err.message}`); }
  },
});

module.exports = { commands };
