// /perms [lid] – analyseert per lid zijn Discord-rechten + bot-rollen en laat zien welke commands hij mag gebruiken (en waarom).
const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const config = require('../config');
const { E, embed, accessFor, permNeeded, hasLevel, isFullAccess, levelName, addZichtPrive, vis } = require('../utils');

const commands = [];

// Discord-rechten die voor moderatie/beheer van belang zijn (weergave)
const KEY_PERMS = [
  ['Administrator', 'Administrator'], ['BanMembers', 'Leden bannen'], ['KickMembers', 'Leden kicken'], ['ModerateMembers', 'Timeout geven'],
  ['ManageMessages', 'Berichten beheren'], ['ManageChannels', 'Kanalen beheren'], ['ManageRoles', 'Rollen beheren'], ['ManageNicknames', 'Bijnamen beheren'],
  ['ManageGuild', 'Server beheren'], ['ViewAuditLog', 'Auditlog bekijken'], ['MentionEveryone', '@everyone taggen'], ['ManageWebhooks', 'Webhooks beheren'],
];
const clip = (t, n = 1000) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
const list = (arr) => (arr.length ? clip(arr.map((c) => `\`${c}\``).join(' ')) : '—');

// Hoogste "bot-niveau" van het lid, in gewone woorden
function botLevel(m) {
  if (m.guild.ownerId === m.id) return '👑 Server-eigenaar (volledige toegang)';
  if (isFullAccess(m)) return '👑 Volledige toegang (admin)';
  if (hasLevel(m, 'management')) return `🛡️ ${levelName('management')}`;
  if (hasLevel(m, 'lead')) return '🎖️ Kader (staff- en gang-commands)';
  if (hasLevel(m, 'staff')) return '🔧 Staff';
  if (hasLevel(m, 'gang')) return '🌹 La Rosa Nera-lid';
  return '👤 Inwoner / geen gangrol';
}

commands.push({
  level: 'staff',
  data: new SlashCommandBuilder().setName('perms').setDescription('Analyseer de Discord-rechten van een lid en welke bot-commands hij daardoor mag gebruiken')
    .addUserOption((o) => o.setName('lid').setDescription('Welk lid? (leeg = jezelf)')).addStringOption(addZichtPrive),
  async execute(i, client) {
    await i.deferReply({ ...vis(i, 'prive') });
    const user = i.options.getUser('lid') || i.user;
    const m = await i.guild.members.fetch(user.id).catch(() => null);
    if (!m) return i.editReply({ content: '⛔ Dit lid zit niet in de server.' });

    const perms = m.permissions; // guild-niveau: alle rollen samen
    const isAdminPerm = perms.has(PermissionFlagsBits.Administrator);
    const has = KEY_PERMS.filter(([p]) => perms.has(p)).map(([p, n]) => `✅ ${n}${p === 'Administrator' ? '' : ''}`);
    const missing = KEY_PERMS.filter(([p]) => !perms.has(p)).map(([, n]) => n);

    const viaRol = [], viaDiscord = [], geen = [];
    for (const c of client.commands.values()) {
      const a = accessFor(m, c.data.name, c.level);
      (a.via === 'rol' ? viaRol : a.via === 'discord' ? viaDiscord : geen).push(c);
    }
    const names = (arr) => arr.map((c) => c.data.name).sort();
    // Commands die hij niet mag, maar die hij met een Discord-recht WEL zou mogen
    const kanKrijgen = geen.filter((c) => permNeeded(c.data.name)).map((c) => `${c.data.name} (${permNeeded(c.data.name).join(' + ')})`).sort();

    const roles = [...m.roles.cache.values()].filter((r) => r.id !== i.guild.id).sort((a, b) => b.position - a.position).map((r) => `<@&${r.id}>`);
    const e = embed(`🔎 Rechten van ${m.displayName}`, `${m}\n**Bot-niveau:** ${botLevel(m)}${isAdminPerm ? '\n⚠️ Heeft het Discord-recht **Administrator**: voldoet aan elk Discord-recht hieronder.' : ''}`, config.logColor)
      .setThumbnail(m.displayAvatarURL({ size: 128 }))
      .addFields(
        { name: `Rollen (${roles.length})`, value: clip(roles.join(' ') || '—', 1000) },
        { name: 'Discord-rechten', value: clip(has.join('\n') || 'Geen van de beheerrechten'), inline: true },
        { name: 'Ontbreekt', value: clip(missing.join('\n') || '—'), inline: true },
        { name: `Commands via rol (${viaRol.length})`, value: list(names(viaRol)) },
        { name: `Commands via Discord-rechten (${viaDiscord.length})`, value: viaDiscord.length ? list(names(viaDiscord)) : '— (alles wat hij mag, mag hij al via zijn rol)' },
        { name: `Geen toegang (${geen.length})`, value: list(names(geen)) },
      );
    if (kanKrijgen.length) e.addFields({ name: 'Zou hij wel mogen met het juiste Discord-recht', value: clip(kanKrijgen.map((x) => `\`${x}\``).join(' ')) });
    e.setFooter({ text: `${config.footerText} • rolhiërarchie-checks van een command blijven gelden` });
    return i.editReply({ embeds: [e] });
  },
});

module.exports = { commands };
