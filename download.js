#!/usr/bin/env node
"use strict";
const fs = require('fs');
const http = require('http');
const https = require('https');
const { URL } = require('url');
const { buildMtprotoLink, MTPROTO_LINK_FIND_REGEX } = require('./mtproto');

const OUTFILE = 'proxies.txt';

function fetchUrl(u) {
  return new Promise((resolve, reject) => {
    let urlObj;
    try { urlObj = new URL(u); } catch (e) { return reject(e); }
    const lib = urlObj.protocol === 'https:' ? https : http;
    const req = lib.get(urlObj, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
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

function unescapeHtml(s) {
  return s.replace(/&amp;/g, '&')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"')
          .replace(/&#39;/g, "'");
}

class Provider {
  constructor(url) { this.url = url; }
  async fetch() { throw new Error('Not implemented'); }
}

class TxtLineProvider extends Provider {
  // Expects plain text file with one proxy per line (tg link or host:port:secret)
  async fetch() {
    const body = await fetchUrl(this.url);
    const lines = body.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
    const out = [];
    for (const line of lines) {
      const cleaned = unescapeHtml(line).replace(/[\),.;:\s]+$/,'').trim();
      // Direct tg:// or https://t.me/proxy links
      const direct = cleaned.match(MTPROTO_LINK_FIND_REGEX);
      if (direct && direct.length) {
        direct.forEach(d => out.push(d.trim()));
        continue;
      }

      // host:port:secret literal
      const m = cleaned.match(/^([A-Za-z0-9.\-]+):(\d{1,5}):(.+)$/);
      if (m) {
        const server = m[1];
        const port = m[2];
        const secret = m[3].trim();
        try {
          out.push(buildMtprotoLink(server, port, secret));
        } catch (err) {
          // fallback to raw line
          out.push(cleaned);
        }
        continue;
      }

      // If nothing matched, ignore
    }
    return out;
  }
}

class JsonMtprotoProvider extends Provider {
  // Expects JSON array of objects with host,port,secret
  async fetch() {
    const body = await fetchUrl(this.url);
    let arr;
    try { arr = JSON.parse(body); } catch (err) { throw new Error('Invalid JSON from ' + this.url); }
    if (!Array.isArray(arr)) throw new Error('Expected JSON array from ' + this.url);
    const out = [];
    for (const item of arr) {
      if (!item) continue;
      const host = item.host || item.server || item.hostname;
      const port = item.port || item.p || 443;
      const secret = item.secret || item.s || item.key;
      if (host && port && secret) {
        try {
          out.push(buildMtprotoLink(host.toString(), port.toString(), secret.toString()));
        } catch (err) {
          // skip invalid entries
        }
      }
    }
    return out;
  }
}

async function main() {
  // Providers to use for now
  const providers = [
    new JsonMtprotoProvider('https://raw.githubusercontent.com/hookzof/socks5_list/refs/heads/master/tg/mtproto.json'),
    new TxtLineProvider('https://raw.githubusercontent.com/SoliSpirit/mtproto/refs/heads/master/all_proxies.txt'),
  ];

  const set = new Set();
  for (const p of providers) {
    try {
      const proxies = await p.fetch();
      for (const link of proxies) {
        if (link && typeof link === 'string') set.add(link.trim());
      }
      console.error(`Fetched ${proxies.length} from ${p.url}`);
    } catch (err) {
      console.error(`Failed to fetch from ${p.url}: ${err.message || err}`);
    }
  }

  const out = Array.from(set);
  fs.writeFileSync(OUTFILE, out.join('\n') + (out.length ? '\n' : ''), 'utf8');
  console.log(`Saved ${out.length} unique proxies to ${OUTFILE}`);
}

module.exports = { OUTFILE, main, Provider, TxtLineProvider, JsonMtprotoProvider };

if (require.main === module) main().catch((err) => { console.error('Error:', err.message || err); process.exit(1); });
