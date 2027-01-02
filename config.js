require('dotenv').config();
// Vangnet voor hosts die verborgen bestanden (.env) niet uploaden: een gewoon bestand 'env.txt' met dezelfde regels werkt ook.
require('dotenv').config({ path: require('path').join(__dirname, 'env.txt') });

module.exports = {
  token: process.env.TOKEN,
  clientId: process.env.CLIENT_ID,
  guildId: process.env.GUILD_ID,
  // Anti-nuke-admins: mogen /antinuke beheren en hebben overal toegang (ook zonder rol).
  // Vul hier de Discord-ID's van jullie eigenaars/beheerders in (de server-eigenaar heeft sowieso altijd toegang).
  antinukeAdminIds: [
    '1368042261064974457',
  ],
  // Rollen met ABSOLUUT VOLLEDIGE toegang tot de bot (alle commando's, ook de admin/dev-commando's zoals /antinuke, /sync, /reload).
  // Zij omzeilen ook de rolhiërarchie-check van de bot (behalve tegen de server-eigenaar).
  fullAccessRoleIds: [
    '1318654897654333550', // *
  ],
  // KADER = gangleiding: alle gang-/moderatie-/staff-commando's (level lead/management/staff), maar NIET de admin/dev-commando's
  // (/antinuke, /antinuke-whitelist, /sync, /reload, /changelog). Wil je een extra kader-rol? Zet hem hieronder erbij.
  kaderRoleIds: [
    '1582137122201276478', // KADER (= LRN Lead)
  ],
  // ALLEEN leden met een van deze rollen krijgen anti-nuke-DM's (niemand anders, ook rollen erboven niet)
  antinukeDmRoleIds: [
    '1582128984093884466', // El Jefe
    '1582129114096074793', // Subjefe
    '1582129158769872998', // Consigliere
    '1582151632521658409', // Caporegime Jefe
  ],
  antinukeWhitelistRoleIds: [ // rollen die altijd vrijgesteld zijn van anti-nuke
    '1318654897654333550', // *
    '1462446053629628550', // +++
  ],
  // Wie mag in een wapendeal-ticket invullen wat er is teruggegeven? Zet hier je Discord-ID ('123...'). Leeg = het hele kader.
  wapendealBeheerderIds: [],
  serverName: '𝓛𝓪 𝓡𝓸𝓼𝓪 𝓝𝓮𝓻𝓪 | 𝓐𝓕𝓡',
  // Backup-/bezwaarserver (optioneel). De bot moet in die server zitten. Discord laat bots alleen DM'en naar mensen met wie ze minstens één
  // server delen; wie hier lid van blijft, krijgt ook na een ban/kick/unban nog DM's. Plak hier een permanente uitnodigingslink.
  appealInviteUrl: '',
  footerText: '𝓛𝓪 𝓡𝓸𝓼𝓪 𝓝𝓮𝓻𝓪 • 𝓐𝓕𝓡', // footer onder alle embeds
  // ===== THEMA: zwart / bloedrood (La Rosa Nera) =====
  color: 0xa3111b,     // bloedrood: standaard embed-balk
  logColor: 0x8b0f18,  // diep rood: balk van logs, panelen en "gelukt"-meldingen
  darkColor: 0x2a0a0e, // bijna zwart: balk voor negatieve/neutrale meldingen (afwijzing, degradatie, afwezig, offline)

  // Verse start: bij het opstarten worden EENMALIG de oude bericht-cache en changelog-onthoud-bestanden gewist (data.json blijft). Nog een keer? Verhoog dit getal.
  freshStart: '1',

  // Changelogs: nieuwe entries uit changelog.json worden bij het opstarten automatisch in channels.changelog geplaatst.
  changelog: {
    pingDev: false, // true = voorhoede7 krijgt ook echt een melding bij automatisch geplaatste entries
  },

  // Bijnaam-prefix: wordt voor de naam gezet bij /aangenomen en weggehaald bij /ontslagen
  namePrefix: '𝓛.𝓡.𝓝 | ',
  oldNamePrefixes: ['𝓛𝓡𝓝 |', '𝕲𝕾𝕱 |'], // oude prefix(en): worden ook weggehaald/vervangen bij /aangenomen en /ontslagen
  maxWarns: 3,      // /warn <nummer> accepteert 1 t/m maxWarns
  // Rollen bij een actieve warn: wie warn 1 heeft krijgt de Warn 1-rol, wie warn 2 heeft de Warn 2-rol (weg bij intrekken). Warn 3 heeft geen rol.
  warnRoleIds: { 1: '1582936751901769820', 2: '1582936844700749957' }, // Warn 1- en Warn 2-rollen
  warnDurationDays: 10, // warns verlopen automatisch na 10 dagen
  // Automatische gevolgen van een warn voor ganglid (gangwarn). Het warn-NUMMER bepaalt de actie:
  //  - demoteAt: warn 2 = automatisch 1 rang omlaag. Heeft het lid al de allerlaagste rang, dan is dat meteen een kick (ontslag).
  //  - kickAt:   warn 3 = automatisch kick uit de gang (rollen weg, Ontslagen-rol, bijnaam weg, embed in het ontslagen-kanaal).
  //  - discordKick: true = bij een kick wordt het lid ook uit de Discord-server gezet (standaard false = alleen uit de gang).
  // enabled: false zet het hele mechanisme uit.
  autoWarn: { enabled: true, demoteAt: 2, kickAt: 3, discordKick: false },
  bijnaVolPlekken: 3, // sollicitatie-status wordt "Bijna vol" bij maximaal zoveel vrije plekken
  maxMembers: 0,    // start-waarde max gangleden (0 = geen limiet). Aanpassen kan met /editmax

  // Zet EENMALIG op true en herstart de bot als commando's voor sommige rollen onzichtbaar zijn. Daarna weer op false zetten en opnieuw pushen.
  resetCommands: false,

  // Regels accepteren: nieuwe leden zien alleen dit kanaal en krijgen pas de Inwoner-rol na het klikken op de knop (verify.js)
  verify: {
    channelId: '1582138641872846869', // Regels-Accepteren: Discord-regels + knop (Inwoner-rol)
    categoryId: '', // optioneel: categorie waar dat kanaal in hoort
  },

  // Inwoner-rol: wordt gegeven zodra iemand in het regels-kanaal op de knop drukt (NIET meer automatisch bij het joinen).
  // Leeg laten = de bot zoekt een rol met de naam "Inwoner" (en anders is regels-accepteren uit).
  inwonerRoleId: '1582139275057823964', // Inwoner: krijgt iemand pas na het klikken op de knop in het regels-accepteren kanaal

  // Afwezigheid-goedkeuring: leden ONDER Kader (dus zonder Kader-/management-rol) moeten hun afwezigheid laten goedkeuren.
  // Wie een van deze rollen heeft (of management / de *-rol) kan elke afwezigheid goed- of afkeuren.
  // Bij elke nieuwe aanvraag worden deze rollen getagd. Zet afwezigApproval op false om de goedkeuring uit te zetten.
  afwezigApproval: true,
  afwezigApproverRoleIds: [
    '1582151632521658409', // Caporegime Jefe
    '1582129158769872998', // Consigliere
    '1582129114096074793', // Subjefe
    '1582128984093884466', // El Jefe
  ],

  // Actief-rol: gaat weg bij /afwezig en komt terug bij /aanwezig
  actiefRoleId: '',  // Actief-rol (leeg = geen)
  // Non-actief-rol: komt automatisch bij /afwezig en gaat weg bij /aanwezig
  nonActiefRoleId: '1584540164754247680',  // Non-actief-rol: erbij zodra een afwezigheid is goedgekeurd, eraf zodra hij eindigt (verlopen, geannuleerd, ontslag)

  // ===== GANG RANGEN (laagste -> hoogste) =====
  gangRoleId: '1582126144566730904', // La Rosa Nera (algemene gangrol voor alle leden)
  gangPorto: '333', // vaste gangporto
  portoPermsRoleId: '1583274356086415532', // porto perms
  ontslagenRoleId: '1582938678748123286', // Automatisch bij ontslag; verwijderd bij heraannemen

  // LRN Lead = leiding-rol met volledige rechten. Leiding = deze rol + managementRoleIds (zie hieronder).
  leadRoleId: '1582137122201276478', // LRN Lead (volledige rechten; wordt automatisch gegeven vanaf leadFromRank)
  leadFromRank: 'Subjefe',
  ranks: [
    { name: 'Recluta',       id: '1582129772660527155', emoji: '🥀' },
    { name: 'La Sangre',     id: '1582129712157822976', emoji: '🩸' },
    { name: 'El Sicario',    id: '1582129554171105420', emoji: '🔪' },
    { name: 'El Jefe Sicario', id: '1582129612476125235', emoji: '🖤' }, // LET OP: dit was 'La Mano Negra' (zelfde rol-ID, hernoemd?). Controleer of dit ID klopt voor El Jefe Sicario
    { name: 'Teniente',      id: '1582129403121631272', emoji: '⚔️' },
    { name: 'Caporegime',    id: '1582129181041361049', emoji: '🎖️' },
    { name: 'Consigliere',   id: '1582129158769872998', emoji: '🕯️' },
    { name: 'Subjefe',       id: '1582129114096074793', emoji: '🛡️' },
    { name: 'El Jefe',       id: '1582128984093884466', emoji: '👑' },
  ],

  // Extra rang-rollen die NIET in de promo/demote-ladder zitten, maar wel als rang in de ranglijst staan.
  // Ze worden in de ranglijst gesorteerd op hun rolpositie in Discord (staat hij tussen Caporegime en Consigliere, dan komt hij daar ook).
  extraRanks: [
    { name: 'Caporegime Jefe', id: '1582151632521658409', emoji: '🎖️' },
  ],

  // ===== BEHEERRECHTEN =====
  // Management = Caporegime Jefe of hoger: blacklist/ban/ticketpanel/refresh/regels/etc. (level 'management').
  // Het KADER (LRN Lead, hierboven) houdt de staff- en gang-commands (warn/mute/clear/promo/demote/ontslagen/aangenomen/poll/...), maar niet deze management-commands.
  managementRoleIds: [
    '1582151632521658409', // Caporegime Jefe
    '1582128984093884466', // El Jefe
    '1582129114096074793', // Subjefe
    '1582129158769872998', // Consigliere
    '1318654897654333550', // * (hoogste rechten)
    '1582117626899988480', // -- (volledige rechten, net als LRN Lead)
  ],
  // Staff: warn/mute/clear/tickets beheren/etc. Kader en management hebben dit automatisch. Extra rollen die staff mogen zijn kun je hier toevoegen
  // (bijv. Caporegime: zet zijn rol-ID hieronder erbij).
  staffRoleIds: [
    '1582129181041361049', // Caporegime
  ],
  // ===== TOEGANG OP BASIS VAN DISCORD-RECHTEN =====
  // Heeft een lid in Discord het recht om iets te doen (bv. leden bannen), dan mag hij het bijbehorende bot-command ook gebruiken:
  // /ban, ?ban, !ban enz. De bot kijkt daarvoor naar ALLE rollen van het lid samen (en Administrator). Met /perms zie je per lid wat hij mag.
  // Rolhiërarchie-checks blijven gelden. Gang-commands (promo, demote, ontslagen, blacklist, ...) en admin/dev-commands blijven alleen voor rollen.
  // Zet enabled op false om dit uit te zetten, of pas de lijst aan: command: [Discord-rechten die ALLEMAAL nodig zijn].
  permAccess: {
    enabled: true,
    commands: {
      ban: ['BanMembers'], unban: ['BanMembers'],
      kick: ['KickMembers'],
      timeout: ['ModerateMembers'], untimeout: ['ModerateMembers'], mute: ['ModerateMembers'], unmute: ['ModerateMembers'],
      purge: ['ManageMessages'], clear: ['ManageMessages'], clearuser: ['ManageMessages'],
      slowmode: ['ManageChannels'], lock: ['ManageChannels'], unlock: ['ManageChannels'],
      role: ['ManageRoles'],
      auditlog: ['ViewAuditLog'],
    },
  },
  // Rol die iemand krijgt bij /blacklist (optioneel, laat leeg = geen rol)
  blacklistRoleId: '1584883048485486603',

  // ===== KANALEN (kanaal-ID's, leeg = fallback naar het kanaal waar het commando is gebruikt) =====
  channels: {
    logs: '1582125820309147788',       // logs: alle bot-logs (aangenomen, ontslagen, porto, tickets, ...)
    messageLogs: '1582125820309147788', // message-logs: verwijderde/bewerkte berichten, voice, leden, bans, server (alles in het logs-kanaal)
    ghostPing: '1582125820309147788',  // ghostping-meldingen (logs-kanaal)
    commands: '1584883560622596097',   // /commands plaatst hier het commands-overzicht
    porto: '1582122191212777605',      // porto: het "Gang Porto" paneel (vaste porto, zie gangPorto)
    regels: '1582122249039904769',     // regels voor gangleden (LRN-categorie): Regels + Onderwereld Regels
    ledenlijst: '1582121357364437243', // ledenlijst (live bijgewerkt)
    aangenomen: '1582121529779691530', // aangenomen: ELKE aanname (/aangenomen, "Aannemen" in een sollicitatie-ticket) komt hier, zodat iedereen kan zien wie is aangenomen
    ontslagen: '1582121573366890596',  // ontslagen: ELK ontslag (/ontslagen, automatische kick na warn, Discord verlaten) komt hier
    promoties: '1582122527025528973',  // movements: alle promoties (/promo, kader-stemming, warn ingetrokken)
    demoties: '1582122527025528973',   // movements: alle degradaties (/demote, kader-stemming, warn 2)
    warns: '1582937361929736362',      // 1 vast overzicht-embed met alle actieve warns
    afwezig: '1582123864412917880',    // afwezig-kanaal
    afwezigOverzicht: '1582123864412917880', // 1 vast overzicht-embed van wie afwezig is (met keuzemenu)
    ticketLogs: '1582125770766024784', // ticket-transcript (transcripts van gesloten tickets)
    tickets: '1582121284697850047',    // tickets: hier komt het ticketpanel (/ticketpanel zonder kanaal plaatst het hier)
    blacklist: '1582121615964250352',  // blacklist (1 embed die wordt bijgewerkt)
    gangregels: '1582122249039904769', // regels voor gangleden: rijden, rippen, ruzies
    status: '1582120862046228670',     // status: sollicitatie-status paneel
    welkom: '1582120194241986703',     // welkom: welkom-embed bij elke nieuwe member
    leave: '1582120241042030672',      // leave: melding als iemand de server verlaat
    leadChat: '1582124357319262299',   // lead-chat: 1 vast paneel dat waarschuwt als we boven het maximum aantal gangleden (/editmax) zitten
    leadPolls: '1582124606070984724',  // lead-polls: /poll plaatst hier per ganglid een klein stem-embedje voor het kader
    changelog: '',                     // bot-updates: hier komen de changelogs (leeg = changelogs staan uit)
  },

  // Kanalen zonder eigen ID gebruiken het logs-kanaal als vangnet (alleen voor automatische meldingen)
  meldRoleId: '1582128984093884466', // deze rol (El Jefe) wordt getagd bij elke aanname en elk ontslag
  logFallbackKeys: ['aangenomen', 'ontslagen'],

  // ===== GANGPOT =====
  gangpot: {
    channelId: '1585365996158320783',
    kaderVanafRoleId: '1582129181041361049', // Caporegime en hoger mag afvinken
    vrijgesteldRoleIds: [], // rollen die niet hoeven in te leveren (bv. El Jefe)
    afbeelding: 'https://cdn.discordapp.com/attachments/1585365996158320783/1587009839354351686/IMG_2848.png?ex=6b34b316&is=6b336196&hm=1d81bd1cabfd503e647e99544ab5d8df38039313e52ccef245afbe4a74210cd8&',
  },

  // ===== GHOSTPING =====
  // Stuurt een klein embedje in het kanaal zodra iemand tagt en het bericht verwijdert (of de tag wegedit).
  ghostping: {
    enabled: true,
    detectEdits: true,     // ook melden als iemand een tag uit een bericht weghaalt via bewerken
    maxAgeMinutes: 30,     // alleen berichten die binnen X minuten na versturen zijn verwijderd/bewerkt
    ignoreBots: true,
    logToChannel: false,    // ook een melding in het logs-kanaal
  },

  // ===== MESSAGE LOGS (messagelog.js) =====
  messageLog: {
    enabled: true,
    contentIntent: true,     // zet op false als "Message Content Intent" NIET aan staat in het Developer Portal (dan zijn berichtteksten onzichtbaar)
    ignoreBots: false,       // andere bots negeren (de bot zelf wordt altijd genegeerd)
    ignoredChannels: [],     // kanaal-ID's die je niet gelogd wilt hebben
    ignoredCategories: [],   // categorie-ID's (bijv. staff-categorie)
    ignoredUsers: [],        // user-ID's
    saveAttachments: true,   // bijlagen van verwijderde berichten opnieuw uploaden in de log
    cacheSize: 5000,         // aantal berichten dat de bot onthoudt (nodig om verwijderde berichten terug te kunnen zien)
    events: {
      create: false,         // elk nieuw bericht loggen (erg druk) - standaard uit
      delete: true, bulkDelete: true, edit: true, pin: true,
      reactions: false, voice: true, members: true, bans: true,
      server: true,          // serverinstellingen: naam, icoon, banner, rollen, kanalen, emoji's & stickers + wie het deed
    },
  },

  // Kader-stemming (/poll): voor elk ganglid een klein embedje in lead-polls waaronder het kader stemt met reacties (✅ promo, ❌ demo, ➖ neutraal)
  // excludedRoleIds = leden met deze rangen krijgen GEEN poll-embed (El Jefe, Subjefe, Consigliere)
  // Leden met deze rol tellen niet als gang-lid: niet in de polls, niet stemmen, niet in de ledenlijst/ledentelling. Hun commando-rechten blijven.
  gangExcludedRoleIds: [
    '1151897281348522032', // OWC
  ],

  leadPoll: {
    excludedFromRoleId: '1582129158769872998', // Consigliere: deze rol en alles daarboven krijgt geen stem-embed
    excludedRoleIds: [
      '1582128984093884466', // El Jefe
      '1582129114096074793', // Subjefe
      '1582129158769872998', // Consigliere
    ],
  },

  // Fallback-categorie voor tickets zonder eigen categorie (category-ID, optioneel)
  ticketCategoryId: '1582353982704189480',

  // Ticket-categorieën in het dropdown-menu. categoryId = categorie waarin de tickets van dit type komen.
  ticketTypes: [
    { key: 'sollicitatie', label: 'Sollicitatie', description: 'Solliciteer bij La Rosa Nera', emoji: '📝', categoryId: '', form: true }, // categoryId = ID van de categorie waarin sollicitatie-tickets komen (leeg = geen categorie)
    { key: 'partner', label: 'Partner', description: 'Vraag een partnership aan', emoji: '🤝', categoryId: '' }, // categorie voor partner-tickets
    { key: 'drugs', label: 'Drugs in/verkoop', description: 'Drugs kopen of verkopen aan La Rosa Nera', emoji: '💊', categoryId: '', teamRoleIds: ['1586394477159911536'], /* 🌱︱Drugs Team */ intro: 'Wil je drugs **kopen** of **verkopen**? Laat hieronder weten:\n> • In- of verkoop\n> • Welke drugs en hoeveel\n> • Jouw prijs / budget\n> • Wanneer en waar jullie kunnen afspreken\n\nEen lid van de leiding pakt dit zo snel mogelijk op.' },
    { key: 'wapens', label: 'Wapens/ammo in/verkoop', description: 'Wapens of ammo kopen of verkopen', emoji: '🔫', categoryId: '', teamRoleIds: ['1586394572370747583'], /* 🔫︱Munitie Team */ intro: 'Wil je wapens of ammo **kopen** of **verkopen**? Laat hieronder weten:\n> • In- of verkoop\n> • Welk wapen / welke ammo en hoeveel\n> • Jouw prijs / budget\n> • Wanneer en waar jullie kunnen afspreken\n\nEen lid van de leiding pakt dit zo snel mogelijk op.' },
    { key: 'overig', label: 'Overige tickets', description: 'Alle vragen die niet in de andere categorieën vallen', emoji: '❓', categoryId: '' },
    { key: 'wapendeal', label: 'OWC-wapendeal', description: 'Alleen voor La Rosa Nera-leden', emoji: '📦', categoryId: '1585367263890898964', roleId: '1582126144566730904', deal: true, intro: 'Vul hieronder in **wat je hebt gegeven**. De leiding vult in wat je **terugkreeg**, daarna bevestig jij of het klopt.\nHeb je screenshots? Upload ze in dit ticket.' },
  ],

  // FiveM server (optioneel, voor /serverstatus). Bijv: 'http://123.45.67.89:30120'
  fivemUrl: '',
};

// Bij /ontslagen worden alle rang-rollen + de La Rosa Nera-rol verwijderd
module.exports.dienstRoleIds = [...module.exports.ranks.map((r) => r.id), ...module.exports.extraRanks.map((r) => r.id), module.exports.gangRoleId, module.exports.leadRoleId, module.exports.actiefRoleId, module.exports.nonActiefRoleId].filter(Boolean);
