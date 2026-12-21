// /wapendeal – bijhouden wie wat inlegt voor een wapendeal en wat diegene terugkrijgt. Opslag: data.json
const { SlashCommandBuilder } = require('discord.js');
const config = require('../config');
const db = require('../db');
const { E, embed, hasLevel } = require('../utils');

const store = () => (db.data.wapendeals ||= { nextId: 1, deals: [] });
const openDeal = () => store().deals.find((d) => d.open);
// Wie mag invullen en alles inzien? Staat er iets in config.wapendealBeheerderIds, dan alleen die personen. Anders het kader.
const isBeheerder = (m) => {
  const ids = config.wapendealBeheerderIds || [];
  return ids.length ? ids.includes(m.id) : hasLevel(m, 'lead');
};
const geld = (n) => `€${n.toLocaleString('nl-NL')}`;
const datum = (t) => `<t:${Math.floor(t / 1000)}:d>`;
const norm = (s) => s.trim().replace(/\s+/g, ' ');

// Telt bestellingen per item op (hoofdletters maken niet uit)
function totaalItems(regels) {
  const m = new Map();
  for (const r of regels.filter((x) => x.item)) {
    const k = r.item.toLowerCase();
    const e = m.get(k) || { item: r.item, aantal: 0 };
    e.aantal += r.aantal; m.set(k, e);
  }
  return [...m.values()];
}
const inleg = (regels) => regels.reduce((s, r) => s + r.bedrag, 0);
const krijgt = (regels) => totaalItems(regels).map((x) => `${x.aantal}x ${x.item}`).join(', ') || 'nog niets ingevuld';

const regelTekst = (r) => `\`#${r.nr}\` ${datum(r.date)} · ${r.bedrag ? geld(r.bedrag) : 'geen inleg'}${r.item ? ` → ${r.aantal}x ${r.item}` : ''}${r.notitie ? ` _(${r.notitie})_` : ''}${r.geleverd ? ' ✅' : ''}`;

const proc = (x) => `${(x * 100).toLocaleString('nl-NL', { maximumFractionDigits: 1 })}%`;
const waardeVan = (deal, item) => (deal.ontvangen || {})[item.toLowerCase()]?.waarde || 0;
// Alle wapens hebben een waarde? Dan kan er op waarde verdeeld worden.
const opWaarde = (deal) => Object.values(deal.ontvangen || {}).every((o) => o.waarde);

// Verdeelt wat OWC gaf naar verhouding van de inleg, in hele stuks. Wie bij het ene wapen te weinig kreeg, krijgt eerder een restant.
function verdeel(deal) {
  const leden = [...new Set(deal.regels.filter((r) => r.bedrag).map((r) => r.userId))].map((id) => ({ id, geld: inleg(deal.regels.filter((r) => r.userId === id)), tegoed: 0 }));
  const totaal = leden.reduce((t, l) => t + l.geld, 0);
  const uit = [];
  if (opWaarde(deal)) {
    const spullen = Object.values(deal.ontvangen).sort((a, b) => b.waarde - a.waarde);
    const zelf = (o) => deal.regels.filter((r) => !r.auto && r.item.toLowerCase() === o.item.toLowerCase());
    const pot = spullen.reduce((t, o) => t + o.aantal * o.waarde, 0);
    for (const l of leden) l.nodig = (pot * l.geld) / totaal - spullen.reduce((t, o) => t + zelf(o).filter((r) => r.userId === l.id).reduce((a, r) => a + r.aantal, 0) * o.waarde, 0);
    // Duurste eerst: elk stuk gaat naar wie op dat moment het meeste tegoed heeft
    for (const o of spullen) {
      const n = new Map();
      for (let x = o.aantal - zelf(o).reduce((t, r) => t + r.aantal, 0); x > 0 && leden.length; x--) {
        const l = leden.reduce((a, b) => (b.nodig > a.nodig ? b : a));
        l.nodig -= o.waarde; n.set(l.id, (n.get(l.id) || 0) + 1);
      }
      for (const [userId, aantal] of n) uit.push({ userId, item: o.item, aantal });
    }
    return { leden, totaal, uit, pot };
  }
  for (const o of Object.values(deal.ontvangen || {})) {
    const zelf = deal.regels.filter((r) => !r.auto && r.item.toLowerCase() === o.item.toLowerCase()).reduce((t, r) => t + r.aantal, 0);
    const over = Math.max(0, o.aantal - zelf);
    const delen = leden.map((l) => { const precies = (over * l.geld) / totaal; return { l, precies, n: Math.floor(precies) }; });
    let rest = over - delen.reduce((t, d) => t + d.n, 0);
    const voorrang = (d) => d.l.tegoed + d.precies - d.n;
    for (const d of [...delen].sort((a, b) => voorrang(b) - voorrang(a) || b.l.geld - a.l.geld)) { if (!rest) break; d.n++; rest--; }
    for (const d of delen) { d.l.tegoed += d.precies - d.n; if (d.n) uit.push({ userId: d.l.id, item: o.item, aantal: d.n }); }
  }
  return { leden, totaal, uit };
}

// ---- Vaste berichten in het wapendeal-kanaal ----
const KANAAL = config.channels?.wapendeals || '1584573725918109746';
const kanaal = (client) => client.channels.fetch(KANAAL).catch(() => null);

function bordEmbed(deal) {
  const leden = [...new Set(deal.regels.map((r) => r.userId))].map((id) => ({ id, regels: deal.regels.filter((r) => r.userId === id) })).sort((a, b) => inleg(b.regels) - inleg(a.regels));
  const totaal = inleg(deal.regels);
  const gaf = leden.filter((l) => inleg(l.regels)).map((l) => `<@${l.id}> · **${geld(inleg(l.regels))}** (${proc(inleg(l.regels) / totaal)})`);
  const krijgen = leden.filter((l) => l.regels.some((r) => r.item)).map((l) => `<@${l.id}> → ${krijgt(l.regels)}${l.regels.every((r) => r.geleverd) ? ' ✅' : ''}`);
  let tekst = ['**💰 Gegeven**', ...(gaf.length ? gaf : ['Nog niets']), '', '**🔫 Krijgt**', ...(krijgen.length ? krijgen : ['Nog niet verdeeld'])].join('\n');
  if (tekst.length > 3900) tekst = `${tekst.slice(0, 3900)}\n… zie /wapendeal overzicht`;
  return embed(`📋 Overzicht · ${deal.naam}${deal.open ? '' : ' (gesloten)'}`, `${tekst}\n\n**Totaal: ${geld(totaal)}**`);
}

// Zet het overzicht opnieuw onderaan het kanaal (oude weg). Na elkaar, zodat er nooit twee komen.
let wachtrij = Promise.resolve();
function werkBordBij(client, deal) {
  wachtrij = wachtrij.then(async () => {
    const ch = await kanaal(client);
    if (!ch) return console.error('Wapendeal-kanaal niet gevonden:', KANAAL);
    const nieuw = await ch.send({ embeds: [bordEmbed(deal)], allowedMentions: { parse: [] } });
    if (deal.bordId) await ch.messages.delete(deal.bordId).catch(() => {});
    deal.bordId = nieuw.id; db.save();
  }).catch((e) => console.error('Wapendeal-overzicht plaatsen mislukt:', e.message));
  return wachtrij;
}

// Lange lijsten over meerdere berichten verdelen (Discord-limiet per embed)
async function stuur(i, titel, blokken) {
  const paginas = [''];
  for (const b of blokken) {
    if (paginas.at(-1).length + b.length > 3900) paginas.push('');
    paginas[paginas.length - 1] += `${b}\n`;
  }
  await i.reply({ embeds: [embed(titel, paginas[0])], flags: E });
  for (const p of paginas.slice(1)) await i.followUp({ embeds: [embed(null, p)], flags: E });
}
const fout = (i, t) => i.reply({ content: `⛔ ${t}`, flags: E });
const dealOptie = (o) => o.setName('deal').setDescription('Nummer van een oude deal (leeg = de open deal)').setMinValue(1);

const data = new SlashCommandBuilder().setName('wapendeal').setDescription('Wapendeal: inleg en bestellingen bijhouden')
  .addSubcommand((s) => s.setName('start').setDescription('Start een nieuwe deal')
    .addStringOption((o) => o.setName('naam').setDescription('Bijv. "OWC december"').setRequired(true).setMaxLength(60)))
  .addSubcommand((s) => s.setName('toevoegen').setDescription('Noteer wat een lid geeft en/of moet krijgen')
    .addUserOption((o) => o.setName('lid').setDescription('Wie').setRequired(true))
    .addIntegerOption((o) => o.setName('bedrag').setDescription('Wat hij jou gaf (€)').setMinValue(1))
    .addStringOption((o) => o.setName('item').setDescription('Alleen als je hem zelf iets toewijst').setAutocomplete(true).setMaxLength(50))
    .addIntegerOption((o) => o.setName('aantal').setDescription('Hoeveel stuks (leeg = 1)').setMinValue(1).setMaxValue(10000))
    .addStringOption((o) => o.setName('notitie').setDescription('Bijv. "zwart geld" of "rest volgt"').setMaxLength(100)))
  .addSubcommand((s) => s.setName('ontvangen').setDescription('Wat OWC geeft (of wat je verwacht)')
    .addStringOption((o) => o.setName('item').setDescription('Bijv. Pistol .50').setRequired(true).setAutocomplete(true).setMaxLength(50))
    .addIntegerOption((o) => o.setName('aantal').setDescription('Totaal aantal stuks (0 = weghalen)').setRequired(true).setMinValue(0).setMaxValue(10000))
    .addIntegerOption((o) => o.setName('waarde').setDescription('Waarde per stuk in € (voor eerlijk verdelen)').setMinValue(1)))
  .addSubcommand((s) => s.setName('aandelen').setDescription('Ieders inleg en percentage van het totaal').addIntegerOption(dealOptie))
  .addSubcommand((s) => s.setName('verdeling').setDescription('Verdeel wat OWC gaf naar verhouding van de inleg')
    .addBooleanOption((o) => o.setName('vastleggen').setDescription('Leeg = alleen een voorstel bekijken')))
  .addSubcommand((s) => s.setName('lid').setDescription('Wat heeft een lid ingelegd en wat krijgt hij?')
    .addUserOption((o) => o.setName('lid').setDescription('Leeg = jijzelf'))
    .addIntegerOption(dealOptie))
  .addSubcommand((s) => s.setName('overzicht').setDescription('Alles van een deal + totale bestellijst').addIntegerOption(dealOptie))
  .addSubcommand((s) => s.setName('verwijderen').setDescription('Verwijder een foute regel uit de open deal')
    .addIntegerOption((o) => o.setName('regel').setDescription('Regelnummer (#)').setRequired(true).setMinValue(1)))
  .addSubcommand((s) => s.setName('geleverd').setDescription('Vink af dat een lid zijn spullen heeft')
    .addUserOption((o) => o.setName('lid').setDescription('Wie').setRequired(true))
    .addIntegerOption(dealOptie))
  .addSubcommand((s) => s.setName('sluiten').setDescription('Sluit de open deal (blijft terug te zoeken)'))
  .addSubcommand((s) => s.setName('bord').setDescription('Plaats het overzicht opnieuw in het wapendeal-kanaal'))
  .addSubcommand((s) => s.setName('lijst').setDescription('Alle deals met hun nummer'));

async function execute(i, client) {
  const sub = i.options.getSubcommand();
  const baas = isBeheerder(i.member);
  const user = i.options.getUser('lid');
  if (!baas && !(sub === 'lid' && (!user || user.id === i.user.id))) return fout(i, 'Je kunt alleen je eigen inleg bekijken met `/wapendeal lid`.');
  const s = store();
  const open = openDeal();

  if (sub === 'start') {
    if (open) return fout(i, `Deal #${open.id} **${open.naam}** staat nog open. Sluit die eerst.`);
    const d = { id: s.nextId++, naam: norm(i.options.getString('naam')), open: true, date: Date.now(), nextNr: 1, regels: [] };
    s.deals.push(d); db.save();
    await i.reply({ content: `✅ Deal #${d.id} **${d.naam}** gestart.`, flags: E });
    return werkBordBij(client, d);
  }
  if (sub === 'lijst') {
    if (!s.deals.length) return fout(i, 'Er zijn nog geen deals.');
    return stuur(i, '🔫 Alle wapendeals', s.deals.map((d) => `**#${d.id} ${d.naam}** · ${datum(d.date)} · ${geld(inleg(d.regels))} · ${d.open ? 'open' : 'gesloten'}`).reverse());
  }

  const nr = i.options.getInteger('deal');
  const deal = nr ? s.deals.find((d) => d.id === nr) : open || (['lid', 'overzicht', 'geleverd', 'aandelen', 'bord'].includes(sub) ? s.deals.at(-1) : null);
  if (!deal) return fout(i, nr ? `Deal #${nr} bestaat niet.` : 'Er is geen open deal. Start er een met `/wapendeal start`.');
  const titel = `🔫 Deal #${deal.id} · ${deal.naam}${deal.open ? '' : ' (gesloten)'}`;

  if (sub === 'toevoegen') {
    const bedrag = i.options.getInteger('bedrag') || 0;
    const item = norm(i.options.getString('item') || '');
    const aantal = i.options.getInteger('aantal');
    if (!bedrag && !item) return fout(i, 'Vul een bedrag, een item of allebei in.');
    if (aantal && !item) return fout(i, 'Je vulde een aantal in zonder item.');
    const r = { nr: deal.nextNr++, userId: user.id, bedrag, item, aantal: item ? aantal || 1 : 0, notitie: norm(i.options.getString('notitie') || ''), date: Date.now(), door: i.user.id, geleverd: false };
    deal.regels.push(r); db.save();
    const eigen = deal.regels.filter((x) => x.userId === user.id);
    const bericht = embed(titel, `Genoteerd voor ${user}:\n${regelTekst(r)}\n\n**Totaal ingelegd:** ${geld(inleg(eigen))}\n**Krijgt:** ${krijgt(eigen)}`);
    await i.deferReply({ flags: E });
    const ch = await kanaal(client);
    const msg = ch ? await ch.send({ embeds: [bericht], allowedMentions: { parse: [] } }).catch(() => null) : null;
    if (!msg) return i.editReply({ content: '⚠️ Wel opgeslagen, maar ik kan niet in het wapendeal-kanaal posten. Geef de bot daar Berichten versturen en Links insluiten.' });
    r.msgId = msg.id; db.save();
    await i.editReply({ content: `✅ Genoteerd in <#${KANAAL}>.` });
    return werkBordBij(client, deal);
  }
  if (sub === 'bord') {
    await i.reply({ content: `✅ Overzicht geplaatst in <#${KANAAL}>.`, flags: E });
    return werkBordBij(client, deal);
  }
  if (sub === 'ontvangen') {
    const item = norm(i.options.getString('item'));
    const n = i.options.getInteger('aantal');
    deal.ontvangen ||= {};
    if (n) deal.ontvangen[item.toLowerCase()] = { item, aantal: n, waarde: i.options.getInteger('waarde') || waardeVan(deal, item) }; else delete deal.ontvangen[item.toLowerCase()];
    db.save();
    return i.reply({ embeds: [embed(titel, `**Van OWC:**\n${Object.values(deal.ontvangen).map((o) => `• ${o.aantal}x ${o.item}${o.waarde ? ` (${geld(o.waarde)} per stuk)` : ''}`).join('\n') || 'niets'}\n\nBekijk de verdeling met \`/wapendeal verdeling\`.`)], flags: E });
  }
  if (sub === 'verdeling') {
    if (!Object.keys(deal.ontvangen || {}).length) return fout(i, 'Vul eerst met `/wapendeal ontvangen` in wat OWC geeft.');
    const { leden, totaal, uit, pot } = verdeel(deal);
    if (!totaal) return fout(i, 'Er is nog geen inleg genoteerd.');
    const vast = i.options.getBoolean('vastleggen');
    if (vast) {
      if (deal.regels.some((r) => r.auto && r.geleverd)) return fout(i, 'Er is al geleverd op deze verdeling, opnieuw verdelen kan niet meer.');
      deal.regels = deal.regels.filter((r) => !r.auto);
      for (const u of uit) deal.regels.push({ ...u, nr: deal.nextNr++, bedrag: 0, notitie: 'verdeling', date: Date.now(), door: i.user.id, geleverd: false, auto: true });
      db.save();
      werkBordBij(client, deal);
    }
    const regels = leden.map((l) => {
      const eigen = uit.filter((u) => u.userId === l.id);
      let t = `<@${l.id}> · ${geld(l.geld)} (${proc(l.geld / totaal)}) → ${eigen.map((u) => `${u.aantal}x ${u.item}`).join(', ') || 'geen heel stuk'}`;
      if (pot) {
        const recht = Math.round((pot * l.geld) / totaal);
        const krijg = recht - Math.round(l.nodig);
        const verschil = krijg - recht;
        t += `\n└ recht op ${geld(recht)}, krijgt ${geld(krijg)}${verschil ? ` (${geld(Math.abs(verschil))} te ${verschil > 0 ? 'veel' : 'weinig'})` : ''}`;
      }
      return t;
    });
    regels.push(pot ? `\n**Totale waarde van OWC:** ${geld(pot)} · **totale inleg:** ${geld(totaal)}` : '\n_Verdeeld op aantallen. Vul bij elk wapen een `waarde` in om op waarde te verdelen._');
    return stuur(i, `${titel} · ${vast ? 'verdeling vastgelegd' : 'voorstel'}`, regels);
  }
  if (sub === 'aandelen') {
    const totaal = inleg(deal.regels);
    if (!totaal) return fout(i, 'Er is nog geen inleg genoteerd.');
    const lijst = [...new Set(deal.regels.filter((r) => r.bedrag).map((r) => r.userId))].map((id) => [id, inleg(deal.regels.filter((r) => r.userId === id))]).sort((a, b) => b[1] - a[1]);
    return stuur(i, `${titel} · aandelen`, [...lijst.map(([id, g]) => `<@${id}> · ${geld(g)} · **${proc(g / totaal)}**`), `\n**Totaal ingelegd:** ${geld(totaal)}`]);
  }
  if (sub === 'lid') {
    const doel = user || i.user;
    const eigen = deal.regels.filter((r) => r.userId === doel.id);
    if (!eigen.length) return fout(i, `Niets genoteerd voor ${doel} in deal #${deal.id}.`);
    return stuur(i, titel, [`${doel}\n**Ingelegd:** ${geld(inleg(eigen))}\n**Krijgt:** ${krijgt(eigen)}\n`, ...eigen.map(regelTekst)]);
  }
  if (sub === 'overzicht') {
    if (!deal.regels.length) return fout(i, `Deal #${deal.id} is nog leeg.`);
    const leden = [...new Set(deal.regels.map((r) => r.userId))];
    return stuur(i, titel, [
      ...leden.map((id) => {
        const eigen = deal.regels.filter((r) => r.userId === id);
        return `<@${id}> · **${geld(inleg(eigen))}** → ${krijgt(eigen)}${eigen.every((r) => r.geleverd) ? ' ✅' : ''}`;
      }),
      `\n**Totaal ontvangen:** ${geld(inleg(deal.regels))}`,
      '**Toegewezen aan leden:**',
      ...totaalItems(deal.regels).map((x) => `• ${x.aantal}x ${x.item}`),
    ]);
  }
  if (sub === 'verwijderen') {
    const n = i.options.getInteger('regel');
    const idx = deal.regels.findIndex((r) => r.nr === n);
    if (idx === -1) return fout(i, `Regel #${n} staat niet in de open deal.`);
    const [r] = deal.regels.splice(idx, 1); db.save();
    if (r.msgId) kanaal(client).then((ch) => ch?.messages.delete(r.msgId)).catch(() => {});
    werkBordBij(client, deal);
    return i.reply({ content: `✅ Verwijderd van <@${r.userId}>: ${regelTekst(r)}`, flags: E });
  }
  if (sub === 'geleverd') {
    const eigen = deal.regels.filter((r) => r.userId === user.id);
    if (!eigen.length) return fout(i, `Niets genoteerd voor ${user} in deal #${deal.id}.`);
    eigen.forEach((r) => { r.geleverd = true; }); db.save();
    werkBordBij(client, deal);
    return i.reply({ content: `✅ ${user} heeft ontvangen: ${krijgt(eigen)}.`, flags: E });
  }
  if (sub === 'sluiten') {
    deal.open = false; db.save();
    werkBordBij(client, deal);
    return i.reply({ content: `✅ Deal #${deal.id} **${deal.naam}** gesloten. Terugzoeken: \`/wapendeal overzicht deal:${deal.id}\`.`, flags: E });
  }
}

// Suggesties uit eerder gebruikte itemnamen, zodat je ze steeds hetzelfde spelt
async function autocomplete(i) {
  if (!isBeheerder(i.member)) return i.respond([]);
  const q = String(i.options.getFocused()).toLowerCase();
  const namen = totaalItems(store().deals.flatMap((d) => d.regels)).map((x) => x.item);
  return i.respond(namen.filter((n) => n.toLowerCase().includes(q)).slice(0, 25).map((n) => ({ name: n, value: n })));
}

module.exports = { commands: [{ level: 'gang', data, execute, autocomplete }], components: [] };
