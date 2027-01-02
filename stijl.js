// La Rosa Nera | AFR – eigen embed-stijl met banners uit assets/banners
const fs = require('fs');
const path = require('path');
const { AttachmentBuilder } = require('discord.js');

const DIR = path.join(__dirname, 'assets', 'banners');
const bestaat = (naam) => fs.existsSync(path.join(DIR, naam));

// Zet "La Rosa Nera" + logo bovenaan, de banner onderaan en (optioneel) een profielfoto rechtsboven
function stijl(e, type, { thumb = null, kop = true } = {}) {
  if (kop) e.setAuthor({ name: 'La Rosa Nera', ...(bestaat('lrn-logo.png') ? { iconURL: 'attachment://lrn-logo.png' } : {}) });
  if (bestaat(`lrn-${type}.png`)) e.setImage(`attachment://lrn-${type}.png`);
  if (thumb) e.setThumbnail(thumb);
  return e;
}

// Voegt de gebruikte banner-bestanden toe aan een bericht. bewerk = true bij het bewerken van een bestaand bericht.
function metBanner(payload, bewerk = false) {
  const namen = new Set();
  for (const e of payload?.embeds || []) {
    const d = e.data || e;
    for (const url of [d.image?.url, d.thumbnail?.url, d.author?.icon_url]) {
      const m = /^attachment:\/\/(lrn-[a-z]+\.png)$/.exec(url || '');
      if (m && bestaat(m[1])) namen.add(m[1]);
    }
  }
  if (!namen.size) return payload;
  const al = new Set((payload.files || []).map((f) => f.name));
  const files = [...namen].filter((n) => !al.has(n)).map((n) => new AttachmentBuilder(path.join(DIR, n), { name: n }));
  return { ...payload, files: [...(payload.files || []), ...files], ...(bewerk ? { attachments: [] } : {}) };
}

// ---------- aangenomen / ontslagen / warn ----------
const veld = (name, value) => ({ name, value: String(value).slice(0, 1024), inline: true });
const citaat = (name, tekst) => ({ name, value: `> ${String(tekst).replace(/\n/g, '\n> ')}`.slice(0, 1024) });
const avatar = (u) => u?.displayAvatarURL?.({ size: 256 }) || null;

module.exports = { stijl, metBanner, veld, citaat, avatar };
