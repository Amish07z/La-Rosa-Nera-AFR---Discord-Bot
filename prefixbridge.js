// Prefix-brug: laat ALLE slash-commando's ook werken met ! en ? (bv. ?blacklist, !warn, ?aangenomen, !promo ...).
// De commando's zelf blijven ongewijzigd: dit bestand maakt van een chatbericht een "nep-interaction"
// (zelfde opties, zelfde reply/deferReply/editReply/followUp) en roept gewoon cmd.execute() aan.
// ban/unban/kick/timeout/untimeout/purge/slowmode/mute/unmute worden nog steeds door prefix.js zelf afgehandeld.
const config = require('./config');
const { canUseCommand, requiredText, embed } = require('./utils');

// Alleen deze commando's werken met ! en ? (gang-beheer). Aanpassen kan hier, of via config.prefixBridgeCommands in config.js.
// ban/unban/kick/timeout/untimeout/mute/unmute/purge/slowmode worden los door prefix.js afgehandeld.
const ALLOWED = [
  'warn', 'warns', 'removewarn',
  'blacklist', 'unblacklist', 'blacklistlijst',
  'aangenomen', 'ontslagen', 'promo', 'demote', 'ranglijst',
  'afwezig', 'aanwezig', 'editmax',
  'close', 'rename', 'add', 'remove', 'claim', 'sollicitatieformulier', 'wapendealformulier',
  'memberinfo', 'serverstatus', 'refresh',
  'clear', 'clearuser', 'perms',
];
const EPHEMERAL = 64;
const MAX_WORDS_AUTOCOMPLETE = 4; // hoeveel woorden een dropdown-waarde mag bevatten (bv. rang "El Jefe Sicario")
const T = { SUB: 1, GROUP: 2, STRING: 3, INTEGER: 4, BOOLEAN: 5, USER: 6, CHANNEL: 7, ROLE: 8, MENTIONABLE: 9, NUMBER: 10, ATTACHMENT: 11 };
const isNum = (t) => t === T.INTEGER || t === T.NUMBER;
const ID_RE = /^\d{15,22}$/;

class Unsupported extends Error {}
class ParseError extends Error {}

// ---------- tokenizer: woorden, met "aanhalingstekens" voor waarden met spaties ----------
function tokenize(text) {
  const out = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m;
  while ((m = re.exec(text))) out.push({ text: m[1] !== undefined ? m[1] : m[2], quoted: m[1] !== undefined, start: m.index, end: m.index + m[0].length });
  return out;
}

// ---------- hulpjes ----------
// Alle losse tekst van de bot wordt een embed in de La Rosa Nera-stijl (kleur, footer en tijd komen uit utils.embed / config.js)
const TITLES = { '❌': '❌ Fout', '✅': '✅ Gelukt', '⚠️': '⚠️ Let op', 'ℹ️': 'ℹ️ Info' };
function textEmbed(text) {
  let body = String(text).trim();
  let title = null; let color;
  for (const [em, t] of Object.entries(TITLES)) {
    if (body.startsWith(em)) { title = t; body = body.slice(em.length).trim(); if (em === '✅') color = config.logColor; break; }
  }
  return embed(title, body.slice(0, 4000) || null, color);
}
const cleanPayload = (p) => {
  const o = typeof p === 'string' ? { content: p } : { ...p };
  let converted = false;
  if (typeof o.content === 'string' && o.content.trim() && !(o.embeds && o.embeds.length)) {
    o.embeds = [textEmbed(o.content)]; delete o.content; converted = true;
  }
  const ephemeral = !!o.ephemeral || (Number(o.flags) & EPHEMERAL) === EPHEMERAL;
  delete o.ephemeral; delete o.fetchReply; delete o.withResponse;
  if (o.flags !== undefined) { const f = Number(o.flags) & ~EPHEMERAL; if (f) o.flags = f; else delete o.flags; }
  o.allowedMentions = o.allowedMentions || { parse: ['users', 'roles'], repliedUser: false };
  return { payload: o, ephemeral, converted };
};

// ---------- nep-interaction ----------
class PrefixOptions {
  constructor(values, sub, group) { this.values = values; this.sub = sub; this.group = group; this.data = Object.values(values); }
  get(name) { return this.values[name] || null; }
  _v(name) { const e = this.values[name]; return e ? e.value : null; }
  getString(name) { return this._v(name); }
  getInteger(name) { return this._v(name); }
  getNumber(name) { return this._v(name); }
  getBoolean(name) { return this._v(name); }
  getUser(name) { return this.values[name]?.user ?? null; }
  getMember(name) { return this.values[name]?.member ?? null; }
  getChannel(name) { return this.values[name]?.channel ?? null; }
  getRole(name) { return this.values[name]?.role ?? null; }
  getMentionable(name) { const e = this.values[name]; return e ? (e.user || e.role || null) : null; }
  getAttachment(name) { return this.values[name]?.attachment ?? null; }
  getSubcommand(required = true) { if (!this.sub && required) throw new Error('Geen subcommand'); return this.sub || null; }
  getSubcommandGroup(required = false) { if (!this.group && required) throw new Error('Geen subcommand-groep'); return this.group || null; }
}

class PrefixInteraction {
  constructor(message, client, cmdName, options) {
    this.message = undefined; // bij echte slash-commando's is dit ook leeg
    this._msg = message;
    this.client = client;
    this.guild = message.guild;
    this.guildId = message.guild.id;
    this.channel = message.channel;
    this.channelId = message.channelId;
    this.user = message.author;
    this.member = message.member;
    this.memberPermissions = message.member?.permissions;
    this.appPermissions = message.guild.members.me?.permissionsIn?.(message.channel);
    this.commandName = cmdName;
    this.id = message.id;
    this.createdTimestamp = message.createdTimestamp;
    this.locale = 'nl';
    this.options = options;
    this.replied = false;
    this.deferred = false;
    this.ephemeral = false;
    this._sent = null;
    this._deferHidden = false;
  }
  inGuild() { return true; }
  isChatInputCommand() { return true; }
  isRepliable() { return true; }
  isButton() { return false; }
  isAutocomplete() { return false; }
  isModalSubmit() { return false; }

  _autoDelete(msg, ephemeral, payload) {
    if (!ephemeral || !msg) return;
    // "Alleen voor jou zichtbaar" bestaat niet in chat: bericht na een tijdje opruimen
    setTimeout(() => msg.delete().catch(() => {}), payload.components?.length ? 90000 : 30000);
  }
  async reply(p) {
    if (this.replied || this.deferred) return this.followUp(p);
    const { payload, ephemeral } = cleanPayload(p);
    this.replied = true;
    this._sent = await this._msg.reply(payload);
    this._autoDelete(this._sent, ephemeral, payload);
    return this._sent;
  }
  async deferReply(p = {}) {
    this.deferred = true;
    this._deferHidden = !!p.ephemeral || (Number(p.flags) & EPHEMERAL) === EPHEMERAL;
    this.channel.sendTyping?.().catch(() => {});
  }
  async editReply(p) {
    const { payload, converted } = cleanPayload(p);
    if (converted) payload.content = null;
    if (this._sent) { this._sent = await this._sent.edit(payload); return this._sent; }
    this.replied = true;
    this._sent = await this._msg.reply(payload);
    this._autoDelete(this._sent, this._deferHidden, payload);
    return this._sent;
  }
  async deleteReply() { const m = this._sent; this._sent = null; if (m) await m.delete().catch(() => {}); }
  async fetchReply() { return this._sent; }
  async followUp(p) {
    const { payload, ephemeral } = cleanPayload(p);
    this.replied = true;
    const m = await this._msg.reply(payload);
    this._autoDelete(m, ephemeral, payload);
    return m;
  }
  async showModal() { throw new Unsupported('modal'); }
  async deferUpdate() {}
  async update() { throw new Unsupported('update'); }
}

// Nep-autocomplete: laat de dropdown-code van het commando zelf bepalen welke waarden bestaan
async function runAutocomplete(cmd, base, option, text, values) {
  if (!cmd.autocomplete) return [];
  let choices = [];
  const focused = { name: option.name, value: text, type: option.type, focused: true };
  const opts = {
    ...new PrefixOptions(values),
    get: (n) => (n === option.name ? focused : values[n] || null),
    getString: (n) => (n === option.name ? text : values[n]?.value ?? null),
    getInteger: (n) => (n === option.name ? Number(text) : values[n]?.value ?? null),
    getUser: (n) => values[n]?.user ?? null,
    getFocused: (full) => (full ? focused : text),
  };
  const fake = {
    client: base.client, guild: base.guild, guildId: base.guildId, channel: base.channel, channelId: base.channelId,
    user: base.user, member: base.member, options: opts,
    inGuild: () => true, isAutocomplete: () => true,
    respond: async (list) => { choices = list || []; },
  };
  try { await cmd.autocomplete(fake); } catch { /* geen suggesties */ }
  return choices;
}

// ---------- optie-parser ----------
async function resolveEntry(opt, id, message, client) {
  const guild = message.guild;
  if (opt.type === T.USER || opt.type === T.MENTIONABLE) {
    const user = await client.users.fetch(id).catch(() => null);
    if (!user) throw new ParseError(`Gebruiker \`${id}\` niet gevonden.`);
    const member = guild.members.cache.get(id) || await guild.members.fetch(id).catch(() => null);
    return { name: opt.name, type: opt.type, value: id, user, member };
  }
  if (opt.type === T.CHANNEL) {
    const channel = guild.channels.cache.get(id) || await guild.channels.fetch(id).catch(() => null);
    if (!channel) throw new ParseError(`Kanaal \`${id}\` niet gevonden.`);
    return { name: opt.name, type: opt.type, value: id, channel };
  }
  const role = guild.roles.cache.get(id) || await guild.roles.fetch(id).catch(() => null);
  if (!role) throw new ParseError(`Rol \`${id}\` niet gevonden.`);
  return { name: opt.name, type: opt.type, value: id, role };
}

async function parseOptions(cmd, schema, tokens, content, message, client, base) {
  const values = {};
  const used = new Set();

  // 1) Gebruikers / kanalen / rollen / bijlagen: herkennen op @mention, #kanaal, @rol of ID (op elke plek in het bericht)
  const slots = (types) => schema.filter((o) => types.includes(o.type) && !values[o.name]);
  for (let n = 0; n < tokens.length; n++) {
    const tk = tokens[n];
    if (tk.quoted) continue;
    let m; let id = null; let kind = null;
    if ((m = /^<@!?(\d{15,22})>$/.exec(tk.text))) { id = m[1]; kind = 'user'; }
    else if ((m = /^<#(\d{15,22})>$/.exec(tk.text))) { id = m[1]; kind = 'channel'; }
    else if ((m = /^<@&(\d{15,22})>$/.exec(tk.text))) { id = m[1]; kind = 'role'; }
    else if (ID_RE.test(tk.text)) { id = tk.text; kind = 'id'; }
    if (!id) continue;
    const pool = kind === 'user' ? slots([T.USER, T.MENTIONABLE])
      : kind === 'channel' ? slots([T.CHANNEL])
        : kind === 'role' ? slots([T.ROLE, T.MENTIONABLE])
          : [...slots([T.USER, T.MENTIONABLE]), ...slots([T.CHANNEL]), ...slots([T.ROLE])];
    const opt = pool[0];
    if (!opt) continue;
    values[opt.name] = await resolveEntry(opt, id, message, client);
    used.add(n);
  }
  const att = message.attachments?.first?.();
  for (const o of schema.filter((x) => x.type === T.ATTACHMENT)) if (att) values[o.name] = { name: o.name, type: o.type, value: att.id, attachment: att };

  // 2) De rest (tekst, getallen, keuzes, dropdowns) op volgorde
  const rest = tokens.filter((_, n) => !used.has(n));
  const rem = schema.filter((o) => ![T.USER, T.CHANNEL, T.ROLE, T.MENTIONABLE, T.ATTACHMENT].includes(o.type));
  let p = 0;
  const left = () => rest.length - p;
  const raw = (a, b) => (a === b && rest[a].quoted ? rest[a].text : content.slice(rest[a].start, rest[b].end));

  for (let k = 0; k < rem.length; k++) {
    const opt = rem[k];
    const later = rem.slice(k + 1);
    const laterRequired = later.filter((o) => o.required).length;
    const need = () => { if (opt.required) throw new ParseError(`Ontbrekende waarde: \`${opt.name}\`.`); };

    if (isNum(opt.type) && !opt.autocomplete) {
      const tk = rest[p];
      const ok = tk && (opt.type === T.INTEGER ? /^-?\d+$/ : /^-?\d+([.,]\d+)?$/).test(tk.text);
      if (!ok) { need(); continue; }
      const v = Number(tk.text.replace(',', '.'));
      if (opt.min_value !== undefined && v < opt.min_value) throw new ParseError(`\`${opt.name}\` moet minimaal ${opt.min_value} zijn.`);
      if (opt.max_value !== undefined && v > opt.max_value) throw new ParseError(`\`${opt.name}\` mag maximaal ${opt.max_value} zijn.`);
      values[opt.name] = { name: opt.name, type: opt.type, value: v };
      p++; continue;
    }

    if (opt.type === T.BOOLEAN) {
      const tk = rest[p];
      const t = tk?.text.toLowerCase();
      if (t && /^(true|ja|yes|aan|on|1)$/.test(t)) values[opt.name] = { name: opt.name, type: opt.type, value: true };
      else if (t && /^(false|nee|no|uit|off|0)$/.test(t)) values[opt.name] = { name: opt.name, type: opt.type, value: false };
      else { need(); continue; }
      p++; continue;
    }

    // type STRING
    if (opt.choices?.length) {
      const t = rest[p]?.text.toLowerCase();
      const c = t && opt.choices.find((x) => String(x.value).toLowerCase() === t || String(x.name).toLowerCase() === t);
      if (!c) { if (opt.required) throw new ParseError(`\`${opt.name}\`: kies uit ${opt.choices.map((x) => x.name).join(' / ')}.`); continue; }
      values[opt.name] = { name: opt.name, type: opt.type, value: c.value };
      p++; continue;
    }

    if (opt.autocomplete) {
      // Probeer de langste combinatie woorden die precies een dropdown-keuze is (bv. "El Jefe Sicario")
      const maxN = Math.min(MAX_WORDS_AUTOCOMPLETE, left() - laterRequired);
      let found = null; let usedN = 0;
      for (let n = maxN; n >= 1 && !found; n--) {
        const text = rest.slice(p, p + n).map((x) => x.text).join(' ');
        const q = (/^<@!?(\d+)>$/.exec(text) || [])[1] || text;
        const list = await runAutocomplete(cmd, base, opt, q, values);
        const hit = list.find((c) => String(c.value).toLowerCase() === q.toLowerCase() || String(c.name).toLowerCase() === q.toLowerCase());
        if (hit) { found = hit; usedN = n; }
      }
      if (!found && maxN >= 1) { // geen exacte match: eerste woord als begin van een keuze
        const q = rest[p].text;
        const list = await runAutocomplete(cmd, base, opt, q, values);
        const hit = list.find((c) => String(c.name).toLowerCase().startsWith(q.toLowerCase()));
        if (hit) { found = hit; usedN = 1; }
        else if (opt.type === T.STRING) { found = { value: (/^<@!?(\d+)>$/.exec(q) || [])[1] || q }; usedN = 1; } // vrije tekst/ID is ook ok
        else {
          const hint = list.slice(0, 8).map((c) => c.name).join(', ');
          throw new ParseError(`Onbekende waarde voor \`${opt.name}\`.${hint ? ` Opties: ${hint}` : ''}`);
        }
      }
      if (!found) { need(); continue; }
      values[opt.name] = { name: opt.name, type: opt.type, value: found.value };
      p += usedN; continue;
    }

    // gewone tekst
    if (!left()) { need(); continue; }
    const optionalTextLater = later.some((o) => !o.required && !isNum(o.type) && o.type !== T.BOOLEAN);
    let takeN;
    if (rest[p].quoted || !later.length) takeN = rest[p].quoted ? 1 : left();
    else if (optionalTextLater) takeN = 1;
    else {
      // Gulzig: pak zoveel woorden als kan, maar laat genoeg over voor de verplichte opties erna
      // (en voor een optioneel getal aan het eind, bv. "?blacklist @user reden hier 7")
      let reserve = laterRequired;
      const optNums = later.filter((o) => !o.required && isNum(o.type)).length;
      let trailing = 0;
      for (let n = rest.length - 1; n >= p && trailing < optNums && /^\d+$/.test(rest[n].text); n--) trailing++;
      reserve += trailing;
      takeN = Math.max(1, left() - reserve);
    }
    takeN = Math.min(takeN, left());
    const value = takeN === 1 ? raw(p, p) : raw(p, p + takeN - 1);
    if (opt.max_length && value.length > opt.max_length) throw new ParseError(`\`${opt.name}\` is te lang (max ${opt.max_length} tekens).`);
    if (opt.min_length && value.length < opt.min_length) throw new ParseError(`\`${opt.name}\` is te kort (min ${opt.min_length} tekens).`);
    values[opt.name] = { name: opt.name, type: opt.type, value };
    p += takeN;
  }

  for (const o of schema) if (o.required && !values[o.name]) throw new ParseError(`Ontbrekende waarde: \`${o.name}\`.`);
  return values;
}

const usageLine = (prefix, name, schema) => {
  const subs = schema.filter((o) => o.type === T.SUB || o.type === T.GROUP);
  if (subs.length) return subs.map((s) => `\`${prefix}${name} ${s.name}${(s.options || []).filter((o) => o.type !== T.SUB).map((o) => (o.required ? ` <${o.name}>` : ` [${o.name}]`)).join('')}\``).join('\n');
  return `\`${prefix}${name}${schema.map((o) => (o.required ? ` <${o.name}>` : ` [${o.name}]`)).join('')}\``;
};

// ---------- hoofdfunctie ----------
async function handle(message, client, prefix) {
  const m = /^[!?$]\s*(\S+)\s*([\s\S]*)$/.exec(message.content);
  if (!m) return false;
  const name = m[1].toLowerCase();
  if (!(config.prefixBridgeCommands || ALLOWED).includes(name)) return false; // niet in de lijst: negeren
  const cmd = client.commands?.get(name);
  if (!cmd) return false; // geen bot-commando: negeren (gewone chat met een ! of ?)

  const argText = m[2];
  const member = message.member || await message.guild.members.fetch(message.author.id).catch(() => null);
  if (!member) return true;
  message.member = member;
  const reply = (p) => message.reply({ ...(typeof p === 'string' ? { embeds: [textEmbed(p)] } : p), allowedMentions: { repliedUser: false } }).catch(() => {});

  if (!canUseCommand(member, name, cmd.level)) {
    reply({ embeds: [embed('⛔ Geen toegang', `Je hebt geen permissie om \`${prefix}${name}\` te gebruiken.\nVereist: ${requiredText(name, cmd.level)}.`)] });
    return true;
  }

  let schema = cmd.data.toJSON().options || [];
  let tokens = tokenize(argText);
  let sub = null; let group = null;
  const base = { client, guild: message.guild, guildId: message.guild.id, channel: message.channel, channelId: message.channelId, user: message.author, member };

  try {
    const full = schema;
    if (full.some((o) => o.type === T.GROUP || o.type === T.SUB)) {
      let t0 = tokens[0]?.text.toLowerCase();
      const g = full.find((o) => o.type === T.GROUP && o.name === t0);
      if (g) { group = g.name; tokens = tokens.slice(1); t0 = tokens[0]?.text.toLowerCase(); }
      const s = (g ? g.options : full).find((o) => o.type === T.SUB && o.name === t0);
      if (!s) throw new ParseError(`Kies een subcommando.\n${usageLine(prefix, name, full)}`);
      sub = s.name; tokens = tokens.slice(1); schema = s.options || [];
      // positie in de oorspronkelijke tekst blijft kloppen omdat tokens hun eigen start/end bewaren
    }
    const values = await parseOptions(cmd, schema, tokens, argText, message, client, base);
    const inter = new PrefixInteraction(message, client, name, new PrefixOptions(values, sub, group));
    await cmd.execute(inter, client);
  } catch (e) {
    if (e instanceof ParseError) reply(`❌ ${e.message}${e.message.includes('Gebruik') || e.message.includes('subcommando') ? '' : `\nGebruik: ${usageLine(prefix, name, schema)}`}`);
    else if (e instanceof Unsupported) reply(`ℹ️ \`${prefix}${name}\` werkt alleen als slash-commando: gebruik \`/${name}\`.`);
    else { console.error(`Prefix-brug fout (${name}):`, e); reply(`❌ Er ging iets mis bij het uitvoeren van \`${prefix}${name}\`: ${e.message}`); }
  }
  return true;
}

module.exports = { textEmbed, handle, tokenize, parseOptions, PrefixInteraction, PrefixOptions };
