// Utility helpers for MTProto proxy links and secrets
"use strict";

// Normalize secret: detect hex vs base64, decode, convert to lowercase hex
function normalizeSecret(secret) {
  if (!secret) throw new Error('INVALID_SECRET');

  const hexPattern = /^[0-9a-fA-F]+$/;
  const isHex = hexPattern.test(secret);

  let bytes;
  if (isHex) {
    if (secret.length % 2 !== 0) throw new Error('INVALID_SECRET');
    try {
      bytes = Buffer.from(secret, 'hex');
    } catch (err) {
      throw new Error('INVALID_SECRET');
    }
  } else {
    let normalized = secret.replace(/-/g, '+').replace(/_/g, '/');
    const padding = normalized.length % 4;
    if (padding !== 0) normalized += '='.repeat(4 - padding);
    try {
      bytes = Buffer.from(normalized, 'base64');
    } catch (err) {
      throw new Error('INVALID_SECRET');
    }
  }

  return bytes.toString('hex').toLowerCase();
}

// Build a canonical MTProto proxy link using normalized secret (hex)
function buildMtprotoLink(server, port, secret) {
  if (!server || !port || !secret) throw new Error('Missing parameters for MTProto link');
  const hex = normalizeSecret(secret);
  // Use tg://proxy format as canonical
  return `tg://proxy?server=${encodeURIComponent(server)}&port=${encodeURIComponent(port)}&secret=${hex}`;
}

// Canonical regex to detect MTProto proxy links (tg://proxy or https://t.me/proxy)
const MTPROTO_LINK_REGEX = /^(?:tg:\/\/proxy\?|https?:\/\/(?:www\.)?t\.me\/proxy\?)/i;

// Canonical regex to detect SOCKS proxy links (tg://socks or https://t.me/socks)
const SOCKS_LINK_REGEX = /^(?:tg:\/\/socks\?|https?:\/\/(?:www\.)?t\.me\/socks\?)/i;

// Regexes to FIND MTProto/SOCKS links anywhere inside text/HTML (non-anchored, global)
const MTPROTO_LINK_FIND_REGEX = /(tg:\/\/proxy\?[^"'\s<>]+|https?:\/\/(?:www\.)?t\.me\/proxy\?[^"'\s<>]+)/ig;
const SOCKS_LINK_FIND_REGEX = /(tg:\/\/socks\?[^"'\s<>]+|https?:\/\/(?:www\.)?t\.me\/socks\?[^"'\s<>]+)/ig;

module.exports = {
  normalizeSecret,
  buildMtprotoLink,
  MTPROTO_LINK_REGEX,
  SOCKS_LINK_REGEX,
  MTPROTO_LINK_FIND_REGEX,
  SOCKS_LINK_FIND_REGEX,
};
