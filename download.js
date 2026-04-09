#!/usr/bin/env node
const fs = require('fs');
const http = require('http');
const https = require('https');
const { URL } = require('url');

const DEFAULT_SOURCES = [
  'https://raw.githubusercontent.com/SoliSpirit/mtproto/refs/heads/master/all_proxies.txt'
];

// TODO: Add https://github.com/hookzof/socks5_list


const sources = process.argv.slice(2).length ? process.argv.slice(2) : DEFAULT_SOURCES;
const OUTFILE = 'proxies.txt';

function fetchUrl(u) {
  return new Promise((resolve, reject) => {
    let urlObj;
    try { urlObj = new URL(u); } catch (e) { return reject(e); }
    const lib = urlObj.protocol === 'https:' ? https : http;
    const req = lib.get(urlObj, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        // follow redirect
        return resolve(fetchUrl(new URL(res.headers.location, urlObj).href));
      }
      if (res.statusCode !== 200) return reject(new Error(`${res.statusCode} ${res.statusMessage}`));
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => data += c);
      res.on('end', () => resolve(data));
    });
    req.on('error', reject);
  });
}

async function main() {
  try {
    const results = await Promise.all(sources.map(s => fetchUrl(s).catch(e => { console.error('Fetch failed:', s, e.message); return ''; })));
    const lines = results.flatMap(r => r.split(/\r?\n/));
    const cleaned = lines.map(l => l.trim()).filter(l => l && !l.startsWith('#'));
    const unique = Array.from(new Set(cleaned));
    fs.writeFileSync(OUTFILE, unique.join('\n') + (unique.length ? '\n' : ''), 'utf8');
    console.log(`Saved ${unique.length} unique proxies to ${OUTFILE}`);
  } catch (err) {
    console.error('Error:', err.message || err);
    process.exit(1);
  }
}

// Export OUTFILE and main so other modules can reuse them.
module.exports = { OUTFILE, main };

// If run directly, execute main()
if (require.main === module) {
  main().catch((err) => {
    console.error('Error:', err.message || err);
    process.exit(1);
  });
}
