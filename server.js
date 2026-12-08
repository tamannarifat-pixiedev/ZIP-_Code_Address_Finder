// ZIP Code Address Finder - Render-ready server (no dependencies, Node 18+)
// Serves public/index.html and /api/lookup?zip=28081&city=
// Lookup uses public APIs: Zippopotam (city/state) + OpenStreetMap Nominatim (places + phone)
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const UA = { 'User-Agent': 'ZIP-Code-Address-Finder/1.0 (contact: zip-address-finder)' };

const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };

async function fetchJson(url) {
  const res = await fetch(url, { headers: UA });
  if (!res.ok) throw new Error('Upstream ' + res.status + ' for ' + url);
  return res.json();
}

function phoneOf(tags) {
  if (!tags) return '';
  return tags.phone || tags['contact:phone'] || tags['contact:mobile'] || '';
}

async function lookup(zip, city) {
  const debug = { overpass: 'not tried', nominatim: 'not tried', photon: 'not tried' };
  let place = null;
  try {
    const z = await fetchJson(`https://api.zippopotam.us/us/${zip}`);
    const p = (z.places && z.places[0]) || {};
    place = { city: p['place name'] || '', state: p['state abbreviation'] || '', stateName: p.state || '' };
  } catch (e) { debug.zippopotam = String(e.message || e); console.log('zippopotam fail', e.message); }
  const cityName0 = city || place?.city || '';
  const state0 = place?.state || '';

  // ZIP bounding box (south, north, west, east) from Nominatim, for bbox filtering
  let bbox = null;
  try {
    const q = new URLSearchParams({ postalcode: zip, countrycodes: 'us', format: 'jsonv2', limit: '1' });
    const raw = await fetchJson('https://nominatim.openstreetmap.org/search?' + q.toString());
    const bb = raw?.[0]?.boundingbox;
    if (bb) bbox = { south: parseFloat(bb[0]), north: parseFloat(bb[1]), west: parseFloat(bb[2]), east: parseFloat(bb[3]) };
  } catch (e) { debug.bbox = String(e.message || e); console.log('bbox fail', e.message); }
  const inBbox = (lat, lon) => bbox && lat >= bbox.south && lat <= bbox.north && lon >= bbox.west && lon <= bbox.east;

  const places = [];
  const seen = new Set();
  const addPlace = (p) => {
    if (!p || !p.street || !p.lat || !p.lon) return;
    const full = `${p.street}, ${p.city}, ${p.state} ${p.postcode}`.replace(/,\s*,/g, ',').replace(/\s+/g, ' ').trim();
    const key = full.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    places.push({ name: p.name || p.street, street: p.street, city: p.city, state: p.state, postcode: p.postcode, address: full, phone: p.phone || '', lat: p.lat, lon: p.lon, type: p.type || '' });
  };

  // 1) Overpass: every mapped address with this postcode (best when reachable)
  try {
    const query = `[out:json][timeout:20];nwr["addr:postcode"="${zip}"]["addr:housenumber"];out center 60;`;
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 22000);
    const res = await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', headers: { ...UA, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(query), signal: ctl.signal });
    clearTimeout(t);
    if (!res.ok) throw new Error('Overpass HTTP ' + res.status);
    const data = await res.json();
    debug.overpass = 'ok, ' + ((data.elements || []).length) + ' elements';
    for (const el of (data.elements || [])) {
      const tags = el.tags || {};
      const lat = el.lat ?? el.center?.lat, lon = el.lon ?? el.center?.lon;
      addPlace({ name: tags.name || tags.amenity || tags.shop || '', street: [tags['addr:housenumber'], tags['addr:street']].filter(Boolean).join(' '), city: tags['addr:city'] || cityName0, state: tags['addr:state'] || state0, postcode: zip, phone: tags.phone || tags['contact:phone'] || '', lat: parseFloat(lat), lon: parseFloat(lon), type: tags.amenity || tags.shop || '' });
    }
  } catch (e) { debug.overpass = 'fail: ' + String(e.message || e); console.log('overpass fail', e.message); }

  // 2) Nominatim fallback: category searches in the ZIP's city, filtered to exact postcode
  //    (also accept places with no postcode in the result if their point is inside the ZIP bbox)
  if (places.length < 3 && cityName0) {
    const terms = ['restaurant', 'cafe', 'pharmacy', 'school', 'bank', 'hotel', 'supermarket', 'gas station', 'church', 'library', 'hospital', 'store'];
    let nomCount = 0, nomErr = '';
    for (const term of terms) {
      try {
        const q = new URLSearchParams({ q: `${term} in ${cityName0}, ${state0}`, format: 'jsonv2', extratags: '1', addressdetails: '1', limit: '50' });
        const raw = await fetchJson('https://nominatim.openstreetmap.org/search?' + q.toString());
        nomCount += raw.length;
        for (const r of raw) {
          const a = r.address || {};
          const lat = parseFloat(r.lat), lon = parseFloat(r.lon);
          if (!a.house_number) continue;
          if (a.postcode !== zip) continue;
          addPlace({ name: r.name || '', street: [a.house_number, a.road].filter(Boolean).join(' '), city: a.city || a.town || cityName0, state: a.state_code || a.state || state0, postcode: a.postcode || zip, phone: phoneOf(r.extratags), lat, lon, type: r.type || r.category || '' });
        }
      } catch (e) { nomErr = String(e.message || e); console.log('nominatim fail', term, e.message); }
      if (places.length >= 12) break;
    }
    debug.nominatim = `ok, ${nomCount} raw, ${places.length} kept` + (nomErr ? ', err: ' + nomErr : '');
  }

  // 3) Photon (komoot) fallback: bbox searches, same postcode/bbox filter
  if (places.length < 3 && bbox) {
    const terms = ['restaurant', 'cafe', 'pharmacy', 'school', 'bank', 'hotel', 'supermarket', 'church', 'library'];
    const bbParam = `${bbox.west},${bbox.south},${bbox.east},${bbox.north}`;
    let phCount = 0, phErr = '';
    for (const term of terms) {
      try {
        const raw = await fetchJson(`https://photon.komoot.io/api/?q=${encodeURIComponent(term)}&bbox=${bbParam}&limit=20`);
        const feats = raw.features || [];
        phCount += feats.length;
        for (const f of feats) {
          const p = f.properties || {};
          const [lon, lat] = f.geometry?.coordinates || [];
          if (!p.housenumber || !p.street) continue;
          if (p.postcode !== zip) continue;
          addPlace({ name: p.name || '', street: `${p.housenumber} ${p.street}`, city: p.city || cityName0, state: p.state || state0, postcode: p.postcode || zip, phone: '', lat, lon, type: p.osm_value || '' });
        }
      } catch (e) { phErr = String(e.message || e); console.log('photon fail', term, e.message); }
      if (places.length >= 12) break;
    }
    debug.photon = `ok, ${phCount} raw, ${places.length} kept` + (phErr ? ', err: ' + phErr : '');
  }

  // Phone-bearing places first, like the Muse tool
  places.sort((x, y) => (y.phone ? 1 : 0) - (x.phone ? 1 : 0));
  return { zip, city: cityName0, state: state0, stateName: place?.stateName || '', places, count: places.length, withPhone: places.filter(p => p.phone).length, debug };
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://localhost');
    if (u.pathname === '/api/lookup') {
      const zip = (u.searchParams.get('zip') || '').trim();
      const city = (u.searchParams.get('city') || '').trim();
      if (!/^\d{5}$/.test(zip)) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'ZIP code must be 5 digits' }));
      }
      const data = await lookup(zip, city);
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300' });
      return res.end(JSON.stringify(data));
    }
    if (u.pathname === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true }));
    }
    let file = u.pathname === '/' ? 'index.html' : u.pathname.replace(/^\/+/, '');
    file = path.join(PUBLIC, file);
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('Not found');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Network e problem holo, address ana gelo na' }));
  }
});

server.listen(PORT, () => console.log('ZIP Code Address Finder running on port ' + PORT));
