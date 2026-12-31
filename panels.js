// Vaste berichten van de bot: porto, regels, commands-overzicht, ledenlijst.
// Ze worden gemaakt met een commando en daarna BEWERKT (niet opnieuw geplaatst), zoals de "(bewerkt)" in het porto-kanaal.
const config = require('./config');
const db = require('./db');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder } = require('discord.js');
const { isGangExcluded, embed } = require('./utils');

async function getChannel(client, id) {
  if (!id) return null;
  return client.channels.fetch(id).catch(() => null);
}

// Bewerkt het bestaande bericht van dit paneel, of plaatst het voor het eerst.
// want = kanaal uit config (leeg = maakt niet uit), fallback = kanaal om in te plaatsen als er geen config-kanaal is.
// Onthoudt wat er het laatst naar elk paneel is gestuurd (zonder tijdstempels): ongewijzigde inhoud wordt niet opnieuw bewerkt (sneller, geen
// onnodige "(bewerkt)" en minder rate limits). /refresh en een verwijderd bericht legen deze cache, zodat alles echt opnieuw wordt gezet.
const sentHash = new Map();
const hashPayload = (payload) => require('crypto').createHash('sha1').update(JSON.stringify(payload, (k, v) => (k === 'timestamp' ? undefined : (v && typeof v.toJSON === 'function' ? v.toJSON() : v)))).digest('hex');
const invalidatePanelCache = (key = null) => (key ? sentHash.delete(key) : sentHash.clear());

// Per paneel altijd 1 update tegelijk (anders kunnen twee snelle updates 2 berichten plaatsen)
function upsertPanel(client, key, opts, payload) { return serial(`panel:${key}`, () => upsertPanelNow(client, key, opts, payload)); }
async function upsertPanelNow(client, key, { want = null, fallback = null, adopt = null }, payload) {
  const ref = db.data.panels[key];
  const hash = hashPayload(payload);
  if (ref && (!want || want.id === ref.channelId)) {
    const ch = await getChannel(client, ref.channelId);
    if (ch && sentHash.get(key) === hash && sentHash.get(`${key}:msg`) === ref.messageId) return { msg: { id: ref.messageId, channelId: ref.channelId }, created: false, unchanged: true };
    // Direct bewerken (1 API-call, geen eerst ophalen). Bestaat het bericht niet meer, dan vangt de code hieronder dat op.
    if (ch?.messages) {
      const msg = await ch.messages.edit(ref.messageId, payload).catch(() => null);
      if (msg) { sentHash.set(key, hash); sentHash.set(`${key}:msg`, msg.id); return { msg, created: false }; }
    }
  }
  const target = want || fallback;
  if (!target) return null;
  // adopt: is er in het kanaal al een eerder bericht van deze bot (bijv. na verlies van data.json)? Dan dat bericht bewerken i.p.v. een nieuw te plaatsen.
  if (adopt && target.messages) {
    const recent = await target.messages.fetch({ limit: 50 }).catch(() => null);
    const old = recent?.find((m) => m.author.id === client.user.id && adopt(m));
    if (old) {
      try { await old.edit(payload); db.setPanel(key, { channelId: target.id, messageId: old.id }); sentHash.set(key, hash); sentHash.set(`${key}:msg`, old.id); return { msg: old, created: false }; }
      catch { /* plaats hieronder een nieuw paneel als het oude niet bewerkbaar is */ }
    }
  }
  const msg = await target.send(payload);
  db.setPanel(key, { channelId: target.id, messageId: msg.id });
  sentHash.set(key, hash); sentHash.set(`${key}:msg`, msg.id);
  return { msg, created: true };
}

// ================= PORTO =================
function buildPorto() {
  return embed('📻 La Rosa Nera Gang Porto', `Onze vaste gangporto. Hij verandert **niet**.\n# 📡 ${config.gangPorto}`, config.logColor).addFields(
    { name: '✅ Heb je de LRN-rol ingame?', value: `Dan kun je er direct in. Alleen met de ingame gangrol kom je in de porto. (<@&${config.gangRoleId}>)` },
    { name: `🎟️ Heb je porto perms?`, value: `<@&${config.portoPermsRoleId}> zonder ingame LRN-rol? Doe dit:\n**1.** Vraag een kaderlid **tijdelijk** om de LRN-rol ingame.\n**2.** Ga de porto in op **${config.gangPorto}**.\n**3.** Klaar? Laat het kaderlid de rol **weer weghalen**. Dat is verplicht.` },
    { name: '⚠️ Let op', value: 'Deel de porto **nooit** met iemand buiten de gang.' },
  );
}
const portoPayload = () => ({
  content: `<@&${config.gangRoleId}> <@&${config.portoPermsRoleId}>`,
  embeds: [buildPorto()], components: [], allowedMentions: { parse: [] },
});
async function updatePortoPanel(client) {
  const want = await getChannel(client, config.channels.porto);
  if (config.channels.porto && !want) throw new Error('Porto-kanaal niet gevonden (check channels.porto in config.js)');
  return upsertPanel(client, 'porto', { want, adopt: (m) => m.embeds.some((e) => /La Rosa Nera Gang Porto/i.test(e.title || '')) }, portoPayload());
}

// ================= REGELS =================
const nr = (lines) => lines.map((l, n) => `**${n + 1}:** ${l}`).join('\n');

function buildRegels() {
  const e1 = embed('📜 La Rosa Nera Regels',
    `<@&${config.gangRoleId}>\n\nAls je aangenomen word tot proefperiode dien je akkoord te gaan met alle onderstaande regels! En zal jij je hier aan moeten houden.\nZodra dit niet gebeurd, zal dit negatieve gevolgen hebben.`, config.logColor)
    .addFields(
      {
        name: 'Algemeen',
        value: nr([
          'Als je La Rosa Nera wilt verlaten overleg je dat eerst met de leiding.',
          'Je geeft nooit informatie over La Rosa Nera aan andere spelers/politie, gebeurt dit wel word je per direct uit La Rosa Nera gegooit en opgespoort ingame.',
          'Je gaat niet met andere gangs om (alleen met toestemming van de leiding).',
          'Je brengt nooit iemand zomaar naar ons ganghuis/andere gebieden van La Rosa Nera. Alleen met toestemming van de leiding, gebeurt dit wel word je gekicked en opgespoort ingame.',
        ]),
      },
      {
        name: '🏠 Regels omtrent gangterrein/ganghuis',
        value: nr([
          'Zet je auto op het terrein **ten alle tijden in de garage**.',
          'Laat je auto **nooit** midden op de oprit staan.',
          'Het is **verboden te schieten** op het terrein. Doe je dit toch, dan volgt **ontslag + newlife**.',
          'Trek **nooit een wapen** op het terrein. Doe je dit toch, dan krijg je een **warn + demote**.',
          'Gekloot op het gangterrein wordt **niet getolereerd**.',
        ]),
      },
      {
        name: 'Regels omtrent discord',
        value: nr([
          'Het is verboden om ingame informatie te verkrijgen via de discord. (denk hierbij aan ik heb een revive nodig ben dood of ben net geript door...)',
          'Het is verboden om van een call gebruik te maken terwijl je ingame bent. Je joined Altijd La Rosa Nera Ingame Voice in de gang discord als je ingame bent! (met uitzondering van redzone of een andere server)',
          'Het is verboden om leden te kleineren en of te pesten. Als jij je gepest voelt neem dan contact op met de leiding.',
        ]),
      },
      {
        name: 'Regels omtrent porto/portoprotocollen',
        value: nr([
          'Als er meerdere personen in de gang porto zitten zeg je alleen iets als het belangrijk is. Geen onnodige onzin praat bijv: ik heb zoveel geld en auto’s etc.',
          'Je luistert ten alle tijden naar de leiding als die iets wil zeggen is het stil.',
          'Als de porto geïnfiltreerd is of lijkt door politie of andere spelers zeg je dat. Dan zal de persoon met de hoogste rang het nieuwe porto kanaal aangeven in La Rosa Nera Discord.',
          'Je geeft nooit ons porto nummer door aan andere mensen zonder toestemming van de leiding. (zodra je iemand buiten La Rosa Nera mee wil chillen ga je in een ander porto kanaal).',
        ]),
      },
    );

  const e2 = embed('🕶️ La Rosa Nera Onderwereld Regels', nr([
    'Ga je ingame of ben je ingame? Ben je verplicht om La Rosa Nera ingame voice te joinen in de gang discord van La Rosa Nera.',
    'Ben je dood of word je geript werk je netjes mee en MAG je 7 sec tijd rekken. Na dat je bent geript call je het rustig in porto en hunten wij die flikkers die jou hebben geript.',
    'Verbreek jij een onderwereld regel, bijvoorbeeld niet ingame voice gaan krijg je een per directe warn met een notatie erbij.',
  ]) + '\n\n# ALTIJD IN (https://discord.com/channels/861598722260598784/1582113076151324702) ZITTEN ALS JE INGAME BENT.  Dit is de porto OOC van de amersfoort onderwereld discord (https://discord.gg/zV6kEPQdQ). In dit kanaal zit je als je ingame bent en je zit hier ALTIJD op mute / deafen.', config.logColor).addFields(
    {
      name: 'Contacten/connecties',
      value: nr([
        'Je mag alleen contacten binnen de overheid hebben als die in het voordeel zijn van La Rosa Nera bijvoorbeeld dat ze informatie geven of andere voordelen. Verder niet.',
        'Contacten binnen andere organisaties mogen alleen als je dit aangeeft bij de leiding.',
      ]),
    },
    {
      name: '​',
      value: 'Bij overtreding van een regel zal er een sanctie kunnen worden opgelegd. De straf hangt van de situatie af, dit kan van mondelingen waarschuwing oplopen tot een kick. Bij de meeste gevallen word je opgespoort ingame en vermoord ingame.',
    },
  );
  return [e1, e2];
}
async function postRegels(client) {
  const want = await getChannel(client, config.channels.regels);
  if (!want) throw new Error('Regels-kanaal niet gevonden (check channels.regels in config.js)');
  return upsertPanel(client, 'regels', { want, adopt: (m) => m.embeds.some((e) => /La Rosa Nera Regels|La Rosa Nera Onderwereld Regels/i.test(e.title || '')) }, { embeds: buildRegels() });
}

// ================= GANG REGELS (rijden / rippen / ruzies) =================
function buildGangregels() {
  return embed('📋 La Rosa Nera Gang Regels', null, config.logColor).addFields(
    {
      name: 'Met ze alle rijden',
      value: '> We moeten ten allen tijden met z\'n allen rijden wanneer we activeren. Dit is zo omdat we elkaar dan ten alle tijden kunnen backen en in moeilijke situaties met ze alle bij elkaar zijn waardoor we meer fights winnen.',
    },
    {
      name: 'Rippen',
      value: '> Wanneer iemand een persoon benen heeft dient hij die persoon ook te hands-uppen. De rest moet in z\'n voertuig 360 houden om het scenario heen zodat we niet als floppers allemaal gefeegd kunnen worden.',
    },
    {
      name: 'Rippen met reden',
      value: '> Als iemand zegt we hebben reden moet die persoon clip hebben. Indien we geen clip hebben kunnen we hier niet op handhaven wegens gang-strike.',
    },
    {
      name: 'Ruzies',
      value: '> Als je ruzie hebt met iemand binnen de gang moet je een ticket aanmaken. Dan zal de leiding ernaar kijken en bijbehorende sancties geven (rol maakt niet uit).',
    },
  );
}
async function postGangregels(client) {
  const want = await getChannel(client, config.channels.gangregels);
  if (!want) throw new Error('Gangregels-kanaal niet gevonden (check channels.gangregels in config.js)');
  return upsertPanel(client, 'gangregels', { want, adopt: (m) => m.embeds.some((e) => /La Rosa Nera Gang Regels/i.test(e.title || '')) }, { embeds: [buildGangregels()] });
}

// ================= BLACKLIST-LIJST (1 embed, wordt bijgewerkt) =================
const dtNL = (ms) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('nl-NL', { timeZone: 'Europe/Amsterdam', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p.day}-${p.month}-${p.year}, ${p.hour}:${p.minute}`;
};
function verloopt(until) {
  if (!until) return '**Permanent**';
  const mins = Math.max(0, Math.floor((until - Date.now()) / 60000));
  return `**${Math.floor(mins / 1440)}d ${Math.floor((mins % 1440) / 60)}u ${mins % 60}m (${dtNL(until)})**`;
}
// Past alles niet in 1 embed (4096 tekens)? Dan een tweede embed in hetzelfde bericht. Discord staat max 6000 tekens in totaal toe;
// wat dan nog niet past wordt samengevat als "… en nog X meer".
function pageEmbeds(title, head, blocks) {
  const MAX_TOTAL = 5500, PER = 3900;
  const pages = []; let cur = head; let total = head.length; let shown = 0;
  for (let b of blocks) {
    b = clip(b, 1800); // vangnet: 1 blok mag nooit het hele embed opeisen
    if (total + b.length + 2 > MAX_TOTAL) break;
    if ((cur + '\n\n' + b).length > PER) { pages.push(cur); cur = b; } else cur += '\n\n' + b;
    total += b.length + 2; shown++;
  }
  if (blocks.length > shown) cur += `\n\n… en nog **${blocks.length - shown}** meer (past niet in het overzicht)`;
  pages.push(cur);
  return pages.map((d, n) => embed(n === 0 ? title : null, d, config.logColor));
}
// Zorgt dat updates van 1 paneel na elkaar uitgevoerd worden (anders kan een snelle dubbele update 2 berichten plaatsen)
const queues = new Map();
function serial(key, fn) {
  const run = (queues.get(key) || Promise.resolve()).catch(() => {}).then(fn);
  queues.set(key, run);
  return run;
}
const clip = (t, n) => { t = String(t ?? ''); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

async function buildBlacklist(client) {
  const list = db.getBlacklist();
  const blocks = [];
  for (const b of list) {
    const name = b.tag || (await client.users.fetch(b.userId).then((u) => u.username).catch(() => null)) || b.userId;
    blocks.push(`🚫 **${name}** (<@${b.userId}>)\n➤ Verloopt: ${verloopt(b.until)}\n➤ Reden: ${clip(b.reason, 300)}`);
  }
  const head = `**Totaal:** ${list.length} geblacklist`;
  if (!blocks.length) return [embed('🚫 La Rosa Nera Blacklist', `${head}\n\nMomenteel staat er niemand op de blacklist.`, config.logColor)];
  return pageEmbeds('🚫 La Rosa Nera Blacklist', head, blocks);
}
// Knoppen onder het blacklist-overzicht: alleen Kader / Caporegime Jefe+ (wordt in de handler gecontroleerd)
const blacklistComponents = () => [new ActionRowBuilder().addComponents(
  new ButtonBuilder().setCustomId('bp_add').setLabel('Blacklist toevoegen').setEmoji('🚫').setStyle(ButtonStyle.Danger),
  new ButtonBuilder().setCustomId('bp_rem').setLabel('Blacklist verwijderen').setEmoji('🥀').setStyle(ButtonStyle.Secondary),
)];
function updateBlacklistPanel(client, fallback = null) {
  return serial('blacklist', async () => {
    const want = await getChannel(client, config.channels.blacklist);
    return upsertPanel(client, 'blacklist', { want, fallback, adopt: (m) => m.embeds.some((e) => /La Rosa Nera Blacklist/i.test(e.title || '')) }, { embeds: await buildBlacklist(client), components: blacklistComponents() });
  });
}

// ================= WARN-OVERZICHT (1 embed, wordt bijgewerkt) =================
async function buildWarns(client) {
  let users = db.getWarnedUsers().map((u) => ({ ...u, warns: db.getWarns(u.userId) })).filter((u) => u.warns.length);
  // Ontslagen leden horen nooit in het overzicht: direct verbergen en op de achtergrond definitief opschonen (warns + Warn-rollen)
  const guild = client.guilds.cache.get(config.guildId);
  if (guild) {
    await ensureMembers(guild).catch(() => {});
    const keep = [];
    for (const u of users) {
      const last = Math.max(0, ...u.warns.map((w) => Number(w.date) || 0));
      const m = guild.members.cache.get(u.userId);
      let weg;
      if (m) weg = require('./utils').isDismissedMember(m, last);
      else { const d = db.getDismissal(u.userId); weg = !!d && Number(d.date) >= last; } // vertrokken na ontslag
      if (!weg) keep.push(u);
    }
    if (keep.length !== users.length) setTimeout(() => require('./gangactions').purgeDismissedWarns(client, guild).catch(() => {}), 1200);
    users = keep;
  }
  users.sort((a, b) => a.warns[0].date - b.warns[0].date);
  const names = await Promise.all(users.map((u) => u.tag || client.users.fetch(u.userId).then((x) => x.username).catch(() => null) || u.userId));
  const blocks = [];
  for (const [n, u] of users.entries()) {
    const name = names[n];
    const lines = u.warns.map((w) => `➤ **Warn ${w.nummer}** • <t:${Math.floor(w.date / 1000)}:d> • door <@${w.modId}>\n⠀⠀Reden: ${clip(w.reason, 150)}`);
    blocks.push(`⚠️ **${name}** (<@${u.userId}>) • **${u.warns.length}/${config.maxWarns} warns**\n${lines.join('\n')}`);
  }
  const total = users.reduce((n, u) => n + u.warns.length, 0);
  const head = `**Totaal:** ${users.length} ${users.length === 1 ? 'gewarnd lid' : 'gewarnde leden'} • ${total} actieve warn${total === 1 ? '' : 's'}`;
  if (!blocks.length) return [embed('⚠️ La Rosa Nera Warns', `${head}\n\nMomenteel heeft niemand een actieve warn.`, config.logColor)];
  return pageEmbeds('⚠️ La Rosa Nera Warns', head, blocks);
}
const warnComponents = () => [new ActionRowBuilder().addComponents(
  new ButtonBuilder().setCustomId('wp_add').setLabel('Warn geven').setEmoji('⚠️').setStyle(ButtonStyle.Danger),
  new ButtonBuilder().setCustomId('wp_rem').setLabel('Warn intrekken').setEmoji('🗑️').setStyle(ButtonStyle.Secondary),
)];
function updateWarnPanel(client, fallback = null) {
  return serial('warns', async () => {
    const want = await getChannel(client, config.channels.warns);
    return upsertPanel(client, 'warns', { want, fallback, adopt: (m) => m.embeds.some((e) => /La Rosa Nera Warns/i.test(e.title || '')) }, { embeds: await buildWarns(client), components: warnComponents() });
  });
}

// ================= AFWEZIGHEID-OVERZICHT (1 embed, wordt bijgewerkt) =================
const AFW_LINE = '▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬';
function buildAfwezig() {
  // Goedgekeurde afwezigheden eerst; aanvragen die nog op goedkeuring wachten daarna (oudste eerst)
  const all = db.getAbsent();
  const list = [...all.filter((a) => a.status !== 'pending'), ...all.filter((a) => a.status === 'pending')];
  const actief = all.filter((a) => a.status !== 'pending').length;
  const wacht = all.length - actief;
  const blocks = list.map((a) => {
    const pending = a.status === 'pending';
    let b = `${pending ? '⏳' : '🥀'} **${a.tag || a.userId}** (<@${a.userId}>)${pending ? ' • *wacht op goedkeuring*' : ''}\n> 📅 **Van:** ${a.van}  ➜  **Tot:** ${a.tot}\n> 📝 **Reden:** ${a.reden}`;
    const o = a.origineel;
    // Aangepast? Laat zien wat het eerst was
    if (!pending && o && (o.van !== a.van || o.tot !== a.tot || o.reden !== a.reden)) {
      const was = [o.van !== a.van || o.tot !== a.tot ? `${o.van} t/m ${o.tot}` : null, o.reden !== a.reden ? `reden: ${o.reden}` : null].filter(Boolean).join(' • ');
      b += `\n> ✏️ Aangepast${a.aangepast ? ` <t:${Math.floor(a.aangepast / 1000)}:R>` : ''} • eerst: ~~${was}~~`;
    }
    if (a.voorstel) b += `\n> ⏳ Wijziging wacht op goedkeuring: ${a.voorstel.van} t/m ${a.voorstel.tot} (${a.voorstel.reden})`;
    if (!pending && a.goedgekeurdDoor) b += `\n> ✅ Goedgekeurd door <@${a.goedgekeurdDoor}>`;
    return b;
  });
  const head = `🩸 **Totaal:** ${actief} afwezig${wacht ? ` • ⏳ ${wacht} in afwachting` : ''}\n${AFW_LINE}`;
  const foot = `\n\n${AFW_LINE}\n⚠️ **Langer dan 2 dagen afwezig? Verplicht melden, anders krijg je een sanctie.**\n\n*Gebruik het menu hieronder om je afwezig te melden, aan te passen of te annuleren. Leden onder Kader hebben goedkeuring nodig van Caporegime Jefe of hoger.*`;
  const TITLE = '🥀 La Rosa Nera Afwezigheid';
  if (!blocks.length) return [embed(TITLE, `${head}\n\n🖤 Momenteel is er niemand afwezig.${foot}`, config.darkColor)];
  const pages = []; let cur = head;
  for (const b of blocks) {
    if ((cur + '\n\n' + b).length > 3700) { pages.push(cur); cur = b; } else cur += '\n\n' + b;
  }
  pages.push(cur + foot);
  return pages.slice(0, 10).map((d, n) => embed(n === 0 ? TITLE : null, d, config.logColor));
}
// Dropdown onder het overzicht (voor alle La Rosa Nera-leden; de rechten worden in de handler gecontroleerd)
const afwezigComponents = () => [new ActionRowBuilder().addComponents(
  new StringSelectMenuBuilder().setCustomId('afw_menu').setPlaceholder('Kies een actie…').addOptions(
    { label: 'Afwezig melden', value: 'new', emoji: '🏖️', description: 'Meld je afwezig (Actief-rol weg, Non-actief-rol erbij)' },
    { label: 'Afwezigheid aanpassen', value: 'edit', emoji: '✏️', description: 'Verleng of verkort je huidige afwezigheid' },
    { label: 'Afwezigheid annuleren', value: 'cancel', emoji: '✅', description: 'Meld je weer aanwezig (Actief-rol terug)' },
  ),
)];
async function updateAfwezigPanel(client, fallback = null) {
  const want = await getChannel(client, config.channels.afwezigOverzicht);
  const oldRef = db.data.panels.afwezig;
  const res = await upsertPanel(client, 'afwezig', { want, fallback, adopt: (m) => m.embeds.some((e) => /La Rosa Nera Afwezigheid/i.test(e.title || '')) }, { embeds: buildAfwezig(), components: afwezigComponents() });
  if (res?.msg) {
    // Kanaal veranderd? Dan het oude overzicht-bericht opruimen
    if (oldRef && oldRef.channelId !== res.msg.channelId) {
      const oc = await getChannel(client, oldRef.channelId);
      await oc?.messages?.delete(oldRef.messageId).catch(() => {});
    }
    // Oude losse meldingen van de bot (🏖️ Afwezigheidsmelding / ✅ Weer aanwezig) uit het kanaal halen
    const chan = res.unchanged ? null : await getChannel(client, res.msg.channelId);
    const recent = chan ? await chan.messages.fetch({ limit: 100 }).catch(() => null) : null;
    const stray = recent?.filter((m) => m.id !== res.msg.id && m.author.id === client.user.id && m.embeds.some((e) => /Afwezigheidsmelding|Weer aanwezig/i.test(e.title || '')));
    for (const m of stray?.values() || []) await m.delete().catch(() => {});
  }
  return res;
}

// ================= SOLLICITATIE STATUS =================
const STATUSSEN = {
  open:  { icon: '🔴', naam: 'Open',      uitleg: 'Er is ruimte voor nieuwe sollicitaties.' },
  bijna: { icon: '🟤', naam: 'Bijna vol', uitleg: 'Er is nog beperkt ruimte. Wees snel!' },
  vol:   { icon: '⚫', naam: 'Vol',       uitleg: 'We nemen momenteel geen nieuwe sollicitaties aan.' },
};
// Automatisch: op basis van het aantal gangleden en het maximum (/editmax). Anders de handmatig gekozen status.
function bepaalStatus(count, max) {
  const mode = db.data.statusMode || 'auto';
  if (mode !== 'auto' && STATUSSEN[mode]) return mode;
  if (!(max > 0)) return 'open';
  const vrij = max - count;
  if (vrij <= 0) return 'vol';
  return vrij <= config.bijnaVolPlekken ? 'bijna' : 'open';
}
async function buildStatus(guild) {
  const count = await gangCount(guild);
  const max = db.data.maxMembers;
  const key = bepaalStatus(count, max);
  const s = STATUSSEN[key];
  const lijst = Object.entries(STATUSSEN).map(([k, v]) => (k === key ? `${v.icon} **${v.naam}** — ${v.uitleg}` : `${v.icon} ${v.naam} — ${v.uitleg}`)).join('\n');
  const d = `**Huidige status**\n${s.icon} **${s.naam}**\n\n`
    + `**Gangleden:** ${count}${max > 0 ? ` / ${max}` : ''} leden\n`
    + `**Vrije plekken:** ${max > 0 ? Math.max(0, max - count) : 'onbeperkt'}\n\n`
    + `**Statussen**\n${lijst}`;
  return embed('📝 Sollicitatie Status', d, config.logColor);
}
async function updateStatusPanel(client, guild, fallback = null) {
  const want = await getChannel(client, config.channels.status);
  return upsertPanel(client, 'status', { want, fallback, adopt: (m) => m.embeds.some((e) => /Sollicitatie Status/i.test(e.title || '')) }, { embeds: [await buildStatus(guild)] });
}

// ================= MAXIMUM AANTAL LEDEN (lead-chat) =================
// 1 vast embed in lead-chat dat zichzelf bijwerkt. Aannemen wordt NOOIT geblokkeerd: zitten we boven het maximum (/editmax), dan staat hier de waarschuwing.
function buildMaxPanel(count, max) {
  const TITLE = 'Maximum aantal leden';
  if (!(max > 0)) return embed(`👥 ${TITLE}`, `**Gangleden:** ${count}\n\nEr is geen maximum ingesteld. Stel er een in met \`/editmax\`.`, config.logColor);
  if (count > max) {
    return embed(`🚨 ${TITLE} overschreden`,
      `**Gangleden:** ${count} / ${max}\n**Boven het maximum:** ${count - max}\n\n⚠️ We zitten **boven het maximum aantal leden**. Aannemen via de bot blijft gewoon mogelijk, maar de gang is nu groter dan afgesproken.\n\n**Wat nu?**\n› Laat het aantal weer zakken tot ${max}, of\n› verhoog het maximum bewust met \`/editmax\`.`, config.color);
  }
  if (count === max) return embed(`🟠 ${TITLE} bereikt`, `**Gangleden:** ${count} / ${max}\n**Vrije plekken:** 0\n\nDe gang zit precies op het maximum. Nieuwe aannames zijn nog steeds mogelijk, maar brengen ons boven het maximum en geven dan hier een waarschuwing.`, config.logColor);
  return embed(`✅ ${TITLE}`, `**Gangleden:** ${count} / ${max}\n**Vrije plekken:** ${max - count}\n\nWe zitten binnen het maximum aantal leden.`, config.logColor);
}
async function updateMaxPanel(client, guild) {
  const want = await getChannel(client, config.channels.leadChat);
  if (!want) return null;
  const count = await gangCount(guild);
  return upsertPanel(client, 'maxleden', { want, adopt: (m) => m.embeds.some((e) => /Maximum aantal leden/i.test(e.title || '')) }, { embeds: [buildMaxPanel(count, db.data.maxMembers)] });
}

// ================= WELKOM =================
function buildWelkom(member) {
  const d = new Date().toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Amsterdam' });
  return embed('🌹 WELKOM!', `Welkom ${member} in **La Rosa Nera** Discord server!`, config.logColor)
    .setThumbnail(member.user.displayAvatarURL({ size: 256 }))
    .addFields(
      { name: '📊 Totaal aantal leden', value: String(member.guild.memberCount), inline: true },
      { name: '📅 Datum', value: d, inline: true },
      ...(config.appealInviteUrl ? [{ name: '📩 Blijf bereikbaar', value: `Join ook onze backup-server: ${config.appealInviteUrl}`, inline: false }] : []),
    );
}

// ================= COMMANDS OVERZICHT =================
const OVERZICHT = [
  ['🛠️ Algemeen & Beheer', [
    ['/refresh', 'Werk ALLE embeds direct bij (ledenlijst, warns, blacklist, afwezig, porto, status, regels, polls, ...)'],
    ['/afwezig <reden> <van> <tot>', 'Meld je afwezigheid (of gebruik het menu in het afwezig-kanaal)'],
    ['/aanwezig', 'Meld je weer aanwezig (Actief-rol terug, Non-actief-rol weg)'],
    ['/memberinfo [user]', 'Bekijk gang-profiel of algemene info over een lid'],
    ['/ranglijst', 'Toon alle La Rosa Nera-leden per rang'],
    ['/warns [user]', 'Bekijk de waarschuwingen van een lid'],
    ['/perms [lid]', 'Analyseer de Discord-rechten van een lid en welke commands hij mag gebruiken'],
    ['/serverinfo', 'Bekijk serverinformatie'],
    ['/serverstatus', 'Bekijk de status van de FiveM server'],
    ['/avatar [user]', 'Bekijk een avatar op volledige grootte'],
    ['/roles', 'Toon alle serverrollen zonder ze te taggen'],
    ['/uptime', 'Bekijk hoelang de bot online is'],
  ]],
  ['🛡️ Moderatie', [
    ['/ban <user> <reden>', 'Ban een lid'],
    ['/unban <speler> <reden>', 'Unban een speler (kies uit de lijst)'],
    ['/kick <user> <reden>', 'Kick een lid'],
    ['/timeout <user> <minuten> <reden>', 'Geef een timeout'],
    ['/untimeout <speler> [reden]', 'Haal een timeout weg (kies uit de lijst)'],
    ['/mute <user> <minuten> [reden]', 'Mute een lid'],
    ['/unmute <speler> [reden]', 'Unmute een lid (kies uit de lijst)'],
    ['/clear <aantal>', 'Verwijder recente berichten'],
    ['/clearuser <user> <aantal>', 'Verwijder berichten van één speler'],
    ['/purge <kanaal> <aantal|wipe>', 'Verwijder berichten of wis een kanaalgeschiedenis'],
    ['/slowmode <kanaal> <seconden>', 'Stel slowmode in op een kanaal'],
    ['/lock / /unlock', 'Vergrendel of ontgrendel het kanaal'],
    ['/auditlog', 'Bekijk de laatste 20 auditlog-acties'],
    ['/role add|remove', 'Beheer rollen via een dropdown'],
  ]],
  ['⌨️ Prefix-commando\'s (! of ?)', [
    ['!ban / ?ban', 'Ban met reden'],
    ['!unban / ?unban', 'Unban via gebruikers-ID'],
    ['!kick / ?kick', 'Kick met reden'],
    ['!timeout / ?timeout', 'Timeout, bijv. 30, 30m, 2u of 1d'],
    ['!untimeout / ?untimeout', 'Haal een timeout weg'],
    ['!purge / ?purge', 'Verwijder een aantal berichten of gebruik all'],
    ['!slowmode / ?slowmode', 'Stel slowmode in het huidige kanaal in'],
  ]],
  ['🔐 Beveiliging & Botbeheer', [
    ['/antinuke', 'Beheer anti-nuke beveiliging'],
    ['/antinuke-whitelist', 'Toon alle vrijgestelde gebruikers en rollen'],
    ['/changelog', 'Plaats zelf een changelog'],
    ['/sync', 'Registreer slashcommando’s globaal opnieuw'],
    ['/reload <type> <module>', 'Herlaad een command-, event- of pluginmodule'],
  ]],
  ['👑 Gang Beheer', [
    ['/promo <stappen> <user> <reden>', 'Promoveer een lid'],
    ['/demote <stappen> <user> <reden>', 'Demoveer een lid'],
    ['/aangenomen <user> <rang> <reden>', 'Neem een nieuw lid aan'],
    ['/ontslagen <user> <reden>', 'Ontsla een lid'],
    ['/overzicht', 'Plaats een compact overzicht van alle kader-stemmen per lid (voor de promo-ronde)'],
    ['/poll [lid]', 'Plaats in lead-polls een klein embedje per ganglid; het kader stemt met ✅ promo, ❌ demo of ➖ neutraal'],
    ['/warn <nummer> <user> <reden>', 'Geef een waarschuwing'],
    ['/removewarn <speler> <nummer> <reden>', 'Trek een waarschuwing in (kies uit de lijst)'],
    ['/blacklist <user> <reden> [duur]', 'Blacklist een gebruiker'],
    ['/unblacklist <speler>', 'Haal van de blacklist (kies uit de lijst)'],
    ['/editmax <aantal>', 'Wijzig max gangleden (aannemen blijft altijd mogelijk, boven het max komt een waarschuwing in lead-chat)'],
  ]],
  ['🎫 Ticket Beheer', [
    ['/ticketpanel <kanaal>', 'Plaats het ticket paneel'],
    ['/claim', 'Claim het ticket'],
    ['/add <user>', 'Voeg een user toe aan ticket'],
    ['/remove <user>', 'Verwijder een user uit ticket'],
    ['/close <reden>', 'Sluit het ticket (transcript wordt opgeslagen)'],
    ['/rename <naam>', 'Hernoem het ticket kanaal'],
    ['/sollicitatieformulier', 'Stuur het sollicitatieformulier opnieuw in een ticket'],
  ]],
  ['📜 Panelen', [
    ['/commands', 'Plaats of werk dit commands-overzicht bij'],
    ['/regels', 'Plaats of werk La Rosa Nera regels bij'],
    ['/gangregels', 'Plaats of werk de gang-regels bij (rijden, rippen, ruzies)'],
    ['/regelspaneel', 'Plaats het regels-accepteren paneel opnieuw'],
    ['/status [status]', 'Plaats of werk de sollicitatie-status bij (automatisch of handmatig)'],
    ['/blacklistlijst', 'Plaats of werk de blacklist-lijst bij'],
    ['/embed', 'Maak snel een embed in dit kanaal (titel, tekst, afbeeldingen)'],
    ['/embedbuilder', 'Uitgebreide embed builder met preview, kleur, velden en kanaalkeuze'],
  ]],
];
function buildOverzicht(client) {
  const e = embed('📚 Bot Commands Overzicht', 'Hieronder vind je een overzicht van alle beschikbare commands voor La Rosa Nera bot.', config.logColor);
  for (const [name, list] of OVERZICHT) e.addFields({ name, value: list.map(([c, d]) => `\`${c}\` — ${d}`).join('\n') });
  e.setFooter({ text: config.footerText, iconURL: client.user.displayAvatarURL() });
  return e;
}
async function postOverzicht(client) {
  const want = await getChannel(client, config.channels.commands);
  if (!want) throw new Error('Commands-kanaal niet gevonden (check channels.commands in config.js; ID goed gekopieerd?)');
  return upsertPanel(client, 'commands', { want, adopt: (m) => m.embeds.some((e) => /Bot Commands Overzicht/i.test(e.title || '')) }, { embeds: [buildOverzicht(client)] });
}

// ================= LEDENLIJST =================
async function ensureMembers(guild) {
  if (guild.members.cache.size < guild.memberCount) await guild.members.fetch();
}
async function gangCount(guild) {
  await ensureMembers(guild);
  const role = guild.roles.cache.get(config.gangRoleId);
  return role ? role.members.filter((m) => !isGangExcluded(m)).size : 0;
}
function fitList(items, limit = 1000) {
  let out = '', n = 0;
  for (const it of items) {
    if ((out + ' ' + it).length > limit - 12) break;
    out += (out ? ' ' : '') + it; n++;
  }
  if (!out) return '—';
  return n < items.length ? `${out} …+${items.length - n}` : out;
}
// Kader-rollen (config.kaderRoleIds + leadRoleId). Een lid krijgt alleen het label "Kader" als zijn kader-rol HOGER staat
// (rolpositie in Discord) dan zijn ECHTE gangrang. Wie een gewone rang heeft die gelijk/hoger staat dan de kader-rol is gewoon die rang.
const kaderIds = () => [...new Set([...(config.kaderRoleIds || []), config.leadRoleId].filter(Boolean))];
// Alle rangen (ladder + extraRanks), van laagste naar hoogste op rolpositie in Discord
function allRanks(guild) {
  const list = [...config.ranks, ...(config.extraRanks || [])].map((r, n) => ({ ...r, _n: n, _pos: guild.roles.cache.get(r.id)?.position ?? -1 }));
  return list.sort((x, y) => (x._pos - y._pos) || (x._n - y._n));
}
function realRank(member, guild) { // hoogste echte gangrang
  let found = null;
  for (const r of allRanks(guild)) if (member.roles.cache.has(r.id)) found = r;
  return found;
}
// Geeft de hoogste kader-rol van een lid terug als die HOGER staat dan zijn echte gangrang, anders null
function kaderRoleOf(member, guild) {
  const kaderRoles = kaderIds().filter((id) => member.roles.cache.has(id)).map((id) => guild.roles.cache.get(id)).filter(Boolean);
  if (!kaderRoles.length) return null;
  const top = kaderRoles.reduce((x, y) => (y.position > x.position ? y : x));
  const rank = realRank(member, guild);
  const rankRole = rank ? guild.roles.cache.get(rank.id) : null;
  return !rankRole || top.position > rankRole.position ? top : null; // geen rang-rol = kader staat altijd erboven
}
async function buildLedenlijst(guild) {
  await ensureMembers(guild);
  const tag = (m) => { const k = kaderRoleOf(m, guild); return k ? `${m} \`${k.name}\`` : `${m}`; };
  const sorted = (arr) => arr.sort((x, y) => x.displayName.localeCompare(y.displayName)).map(tag);
  const ranksAll = allRanks(guild);
  const byRank = new Map(ranksAll.map((r) => [r.id, []]));
  const rankless = [];
  for (const m of guild.members.cache.values()) {
    if (m.user.bot || isGangExcluded(m)) continue;
    const rank = realRank(m, guild);
    if (rank) byRank.get(rank.id).push(m);
    else if (kaderIds().some((id) => m.roles.cache.has(id)) || m.roles.cache.has(config.gangRoleId)) rankless.push(m);
  }
  const blocks = [];
  for (const r of [...ranksAll].reverse()) {
    const role = guild.roles.cache.get(r.id);
    const l = sorted(byRank.get(r.id));
    blocks.push(`${r.emoji || ''} **${role?.name || r.name}** (${l.length})\n${l.join('\n') || '—'}`);
  }
  if (rankless.length) blocks.push(`**Zonder rang** (${rankless.length})\n${sorted(rankless).join('\n')}`);
  // Past alles niet in 1 embed (4096 tekens)? Dan een vervolg-embed in hetzelfde bericht.
  const pages = []; let cur = '';
  for (const bl of blocks) {
    if (cur && (cur + '\n\n' + bl).length > 3900) { pages.push(cur); cur = bl; } else cur += (cur ? '\n\n' : '') + bl;
  }
  pages.push(cur);
  return pages.slice(0, 10).map((d, n) => embed(n === 0 ? '📋 La Rosa Nera Ranglijst' : null, d));
}
async function refreshLedenlijst(client, guild, fallback = null) {
  const want = await getChannel(client, config.channels.ledenlijst);
  return upsertPanel(client, 'ledenlijst', { want, fallback, adopt: (m) => m.embeds.some((e) => /La Rosa Nera.*ledenlijst|ledenlijst/i.test(e.title || '')) }, { embeds: await buildLedenlijst(guild) });
}
// Na aannemen/ontslaan/promo/demote: lijst bijwerken (kleine vertraging zodat Discord de rollen heeft doorgevoerd)
let ledenTimer = null;
let ledenFirstAt = 0;
function scheduleLedenlijst(client, guild, delay = 250) {
  // Meerdere wijzigingen vlak na elkaar = 1 update, maar nooit langer dan 1,5s wachten (realtime)
  clearTimeout(ledenTimer);
  if (!ledenFirstAt) ledenFirstAt = Date.now();
  const wait = Math.max(0, Math.min(delay, ledenFirstAt + 1500 - Date.now()));
  ledenTimer = setTimeout(() => {
    ledenFirstAt = 0;
    if (db.data.panels.ledenlijst || config.channels.ledenlijst) refreshLedenlijst(client, guild).catch(() => {});
    if (db.data.panels.status) updateStatusPanel(client, guild).catch(() => {}); // status alleen bijwerken als hij al geplaatst is
    if (config.channels.leadChat) updateMaxPanel(client, guild).catch(() => {}); // max-waarschuwing in lead-chat (plaatst zichzelf ook opnieuw als hij is verwijderd)
  }, wait);
}
// Rollen die de ledenlijst beinvloeden (gangrol + alle rangen)
const isLedenRole = (id) => (config.gangExcludedRoleIds || []).includes(id) || id === config.gangRoleId || id === config.leadRoleId || (config.kaderRoleIds || []).includes(id) || config.ranks.some((r) => r.id === id) || (config.extraRanks || []).some((r) => r.id === id);

module.exports = {
  upsertPanel, getChannel,
  buildPorto, updatePortoPanel, buildRegels, postRegels, buildOverzicht, postOverzicht,
  ensureMembers, invalidatePanelCache, gangCount, buildLedenlijst, refreshLedenlijst, scheduleLedenlijst,
  isLedenRole, buildGangregels, postGangregels, buildStatus, updateStatusPanel, buildMaxPanel, updateMaxPanel, buildBlacklist, updateBlacklistPanel, buildWarns, updateWarnPanel, buildWelkom, buildAfwezig, afwezigComponents, updateAfwezigPanel,
};
