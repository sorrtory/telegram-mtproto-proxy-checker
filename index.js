#!/usr/bin/env node

const { Client } = require('tdl');
const { TDLib } = require('tdl-tdlib-addon');
const { getTdjson } = require('prebuilt-tdlib');
const tdl = require('tdl');
const PING_TIMEOUT = 5; // 5 seconds
const LOG_VERBOSITY = 0;  // TDLib log verbosity level


// ? Is that a gpt moment or why we fallback to system
// Configure tdl to use prebuilt TDLib
try {
  tdl.configure({ tdjson: getTdjson(), verbosityLevel: LOG_VERBOSITY, });
} catch (error) {
  // If prebuilt-tdlib fails, try system library
  // This allows fallback to system-installed TDLib
  console.warn('Warning: prebuilt-tdlib not found or failed to load. Falling back to system TDLib. This may cause issues if TDLib is not properly installed.');
}

// Parse command line arguments
const args = process.argv.slice(2);
const debugMode = args.includes('--debug');
const proxyArg = args.find(arg => arg !== '--debug');

// Parse proxy URL from tg:// or https://t.me/proxy format
function parseProxyUrl(url) {
  // support mtproto: tg://proxy?server=... or https://t.me/proxy?server=...&secret=...
  const mtprotoTg = /^tg:\/\/proxy\?/;
  const mtprotoHttp = /^https?:\/\/(www\.)?t\.me\/proxy\?/;
  // support socks: https://t.me/socks?server=... or tg://socks?server=...
  const socksTg = /^tg:\/\/socks\?/;
  const socksHttp = /^https?:\/\/(www\.)?t\.me\/socks\?/;

  if (mtprotoTg.test(url) || mtprotoHttp.test(url)) {
    const params = new URLSearchParams(url.split('?')[1]);
    const server = params.get('server');
    const port = parseInt(params.get('port'), 10);
    const secret = params.get('secret');

    if (!server || !port || !secret) {
      throw new Error('Missing required parameters for MTProto proxy: server, port, or secret');
    }

    if (isNaN(port) || port < 1 || port > 65535) {
      throw new Error('Invalid port number');
    }

    return { server, port, secret, proxyType: 'mtproto' };
  }

  if (socksTg.test(url) || socksHttp.test(url)) {
    const params = new URLSearchParams(url.split('?')[1]);
    const server = params.get('server');
    const port = parseInt(params.get('port'), 10);
    // username/password may be provided under several names
    const username = params.get('username') || params.get('user') || params.get('login') || params.get('bot') || null;
    const password = params.get('password') || params.get('pass') || null;

    if (!server || !port) {
      throw new Error('Missing required parameters for SOCKS proxy: server or port');
    }
    if (isNaN(port) || port < 1 || port > 65535) {
      throw new Error('Invalid port number');
    }

    return { server, port, username, password, proxyType: 'socks5' };
  }

  throw new Error('Invalid proxy URL format');
}

// Normalize secret: detect hex vs base64, decode, convert to hex
function normalizeSecret(secret) {
  // Check if secret contains only hex characters
  const hexPattern = /^[0-9a-fA-F]+$/;
  const isHex = hexPattern.test(secret);

  let bytes;
  
  if (isHex) {
    // Already hex, convert to bytes then back to lowercase hex for consistency
    if (secret.length % 2 !== 0) {
      throw new Error('INVALID_SECRET');
    }
    try {
      bytes = Buffer.from(secret, 'hex');
    } catch (error) {
      throw new Error('INVALID_SECRET');
    }
  } else {
    // Treat as URL-safe Base64
    // Normalize: - → +, _ → /
    let normalized = secret.replace(/-/g, '+').replace(/_/g, '/');
    
    // Add padding to multiple of 4
    const padding = normalized.length % 4;
    if (padding !== 0) {
      normalized += '='.repeat(4 - padding);
    }

    try {
      bytes = Buffer.from(normalized, 'base64');
    } catch (error) {
      throw new Error('INVALID_SECRET');
    }
  }

  // Convert bytes to lowercase hex string
  return bytes.toString('hex').toLowerCase();
}

// Extract detailed error message from TDLib error
function extractErrorMessage(error) {
  let errorMsg = 'Unknown error';
  const errorStr = JSON.stringify(error);
  
  // Check if it's a TDLib error response
  if (error.response) {
    const response = error.response;
    
    // TDLib error format: { _: 'error', code: 400, message: '...' }
    if (response._ === 'error') {
      const code = response.code;
      const msg = response.message || '';
      errorMsg = `Error ${code}: ${msg}`;
      
      // Provide more specific messages for common error codes
      if (code === 400) {
        const lowerMsg = msg.toLowerCase();
        if (lowerMsg.includes('secret')) {
          errorMsg = 'INVALID_SECRET: Secret format is invalid or incorrect';
        } else if (lowerMsg.includes('port')) {
          errorMsg = 'INVALID_PORT: Port number is invalid or out of range';
        } else if (lowerMsg.includes('server') || lowerMsg.includes('hostname')) {
          errorMsg = 'INVALID_SERVER: Server address is invalid or unreachable';
        } else {
          errorMsg = `INVALID_PROXY: ${msg}`;
        }
      } else if (code === 406 || code === 401) {
        errorMsg = 'CONNECTION_FAILED: Could not establish connection to proxy server';
      } else if (code === 500 || code === 503) {
        errorMsg = 'PROXY_ERROR: Proxy server returned an error or is unavailable';
      } else {
        errorMsg = `Error ${code}: ${msg || 'Unknown TDLib error'}`;
      }
    } 
    // Handle other response formats
    else if (typeof response === 'string') {
      errorMsg = response;
    } else if (response.error) {
      errorMsg = response.error.message || JSON.stringify(response.error);
    } else if (response.message) {
      errorMsg = response.message;
    }
  }
  
  // Check error.message for various error types
  if (error.message) {
    const msg = error.message;
    
    // Timeout errors
    if (msg.includes('Timeout') || msg.includes('timeout')) {
      errorMsg = 'TIMEOUT: Proxy did not respond within 15 seconds';
    }
    // Network connection errors
    else if (msg.includes('ECONNREFUSED') || msg.includes('Connection refused')) {
      errorMsg = 'CONNECTION_REFUSED: Proxy server refused the connection (server might be down or port is closed)';
    } else if (msg.includes('ENOTFOUND') || msg.includes('getaddrinfo') || msg.includes('DNS')) {
      errorMsg = 'DNS_ERROR: Cannot resolve server hostname to IP address';
    } else if (msg.includes('ETIMEDOUT') || msg.includes('timed out')) {
      errorMsg = 'TIMEOUT: Connection to proxy server timed out';
    } else if (msg.includes('EHOSTUNREACH') || msg.includes('No route to host')) {
      errorMsg = 'NETWORK_ERROR: No route to proxy server';
    } else if (msg.includes('ECONNRESET') || msg.includes('Connection reset')) {
      errorMsg = 'CONNECTION_RESET: Connection to proxy server was reset';
    }
    // Use the message if we haven't found a specific error type
    else if (!error.response) {
      errorMsg = msg;
    }
  }
  
  // Fallback: try to extract any useful information
  if (errorMsg === 'Unknown error' && errorStr) {
    // Try to find error message in the stringified error
    const msgMatch = errorStr.match(/"message":\s*"([^"]+)"/);
    if (msgMatch) {
      errorMsg = msgMatch[1];
    } else if (errorStr.length < 200) {
      errorMsg = errorStr;
    }
  }
  
  return errorMsg;
}

// Whether this module is the main script
const isMain = require.main === module;

// Main verification function
async function verifyProxy(server, port, hexSecret, options = {}) {
  // TDLib can add and ping proxies before authorization
  // We use placeholder values - actual auth is not needed for proxy operations
  
  // Get TDLib DLL path from prebuilt-tdlib
  let tdlibPath;
  try {
    tdlibPath = getTdjson();
  } catch (error) {
    // Fallback to default
    tdlibPath = null;
  }
  
  // Create TDLib instance - it should find the DLL via tdl.configure()
  const tdlib = new TDLib();  // ? why not `tdl.createClient`
  const client = new Client(tdlib, {
    apiId: 12345,
    apiHash: '0123456789abcdef0123456789abcdef',
    useTestDc: false,
    databaseDirectory: './tdlib-db',
    filesDirectory: './tdlib-files',
    verbosityLevel: LOG_VERBOSITY,
  });

  try {
    await client.connect();
    
    if (options.debug) {
      console.error(`[DEBUG] Connected to TDLib`);
      console.error(`[DEBUG] Server: ${server}`);
      console.error(`[DEBUG] Port: ${port}`);
      console.error(`[DEBUG] Secret (hex, first 32 chars): ${hexSecret.substring(0, 32)}...`);
      console.error(`[DEBUG] Secret length: ${hexSecret.length / 2} bytes`);
    }

    // Add proxy
    let addProxyResult;
    try {
      // Choose proxy type for TDLib
      let typeObj;
      if (options && options.proxyType === 'socks5') {
        typeObj = {
          _: 'proxyTypeSocks5',
          username: options.username || '',
          password: options.password || ''
        };
      } else {
        typeObj = {
          _: 'proxyTypeMtproto',
          secret: hexSecret
        };
      }

      addProxyResult = await client.invoke({
        _: 'addProxy',
        server: server,
        port: port,
        enable: true,
        type: typeObj
      });
    } catch (error) {
      const errorMsg = extractErrorMessage(error);
      if (errorMsg.includes('INVALID_SECRET')) {
        if (isMain) {
          console.log('INVALID_SECRET');
          process.exit(1);
        }
        throw { exitCode: 1, output: 'INVALID_SECRET' };
      }

      if (isMain) {
        console.log(`NO: ${errorMsg}`);
        if (options.debug) {
          console.error(`[DEBUG] addProxy error:`, error);
          if (error.response) {
            console.error(`[DEBUG] TDLib response:`, JSON.stringify(error.response, null, 2));
          }
        }
        process.exit(2);
      }

      if (options.debug) {
        console.error(`[DEBUG] addProxy error:`, error);
        if (error.response) {
          console.error(`[DEBUG] TDLib response:`, JSON.stringify(error.response, null, 2));
        }
      }

      throw { exitCode: 2, output: `NO: ${errorMsg}`, error };
    }

    if (options.debug) {
      console.error(`[DEBUG] addProxy result:`, JSON.stringify(addProxyResult, null, 2));
    }

    if (addProxyResult._ !== 'proxy') {
      const errorMsg = extractErrorMessage({ response: addProxyResult });
      if (isMain) {
        console.log(`NO: addProxy failed - ${errorMsg}`);
        if (options.debug) {
          console.error(`[DEBUG] addProxy returned:`, JSON.stringify(addProxyResult, null, 2));
        }
        process.exit(2);
      }
      throw { exitCode: 2, output: `NO: addProxy failed - ${errorMsg}`, response: addProxyResult };
    }

    const proxyId = addProxyResult.id;

    // Ping proxy with timeout
    const pingPromise = client.invoke({
      _: 'pingProxy',
      proxy_id: proxyId
    });

    const timeoutPromise = new Promise((_, reject) => {
      setTimeout(() => reject(new Error('Timeout')), PING_TIMEOUT * 1000);
    });

    try {
      const start = Date.now();
      const pingResult = await Promise.race([pingPromise, timeoutPromise]);
      const delayMs = Date.now() - start;
      
      if (options.debug) {
        console.error(`[DEBUG] pingProxy result:`, JSON.stringify(pingResult, null, 2));
      }

      // pingProxy returns empty object on success
      if (isMain) {
        console.log(`OK ${delayMs}ms`);
        process.exit(0);
      }
      return { exitCode: 0, output: 'OK', delay: delayMs };
    } catch (error) {
      const errorMsg = extractErrorMessage(error);
      if (isMain) {
        console.log(`NO: ${errorMsg}`);
        if (options.debug) {
          console.error(`[DEBUG] pingProxy error:`, error);
          if (error.response) {
            console.error(`[DEBUG] TDLib response:`, JSON.stringify(error.response, null, 2));
          }
        }
        process.exit(2);
      }

      if (options.debug) {
        console.error(`[DEBUG] pingProxy error:`, error);
        if (error.response) {
          console.error(`[DEBUG] TDLib response:`, JSON.stringify(error.response, null, 2));
        }
      }

      throw { exitCode: 2, output: `NO: ${errorMsg}`, error };
    }
  } catch (error) {
    // If error is structured with exitCode, rethrow to be handled by caller
    if (error && typeof error.exitCode === 'number') throw error;

    const errorMsg = extractErrorMessage(error);

    // Check if it's a connection error to TDLib itself
    if (isMain) {
      if (error.message && (error.message.includes('tdjson') || error.message.includes('TDLib'))) {
        console.log(`NO: TDLIB_ERROR: ${errorMsg}`);
      } else {
        console.log(`NO: ${errorMsg}`);
      }

      if (options.debug) {
        console.error(`[DEBUG] Error:`, error);
        if (error.response) {
          console.error(`[DEBUG] TDLib response:`, JSON.stringify(error.response, null, 2));
        }
        if (error.stack) {
          console.error(`[DEBUG] Stack trace:`, error.stack);
        }
      }

      process.exit(2);
    }

    if (options.debug) {
      console.error(`[DEBUG] Error:`, error);
      if (error.response) {
        console.error(`[DEBUG] TDLib response:`, JSON.stringify(error.response, null, 2));
      }
      if (error.stack) {
        console.error(`[DEBUG] Stack trace:`, error.stack);
      }
    }

    throw { exitCode: 2, output: `NO: ${errorMsg}`, error };
  } finally {
    try {
      await client.close();
    } catch (error) {
      // Ignore cleanup errors
    }
  }
}

// Main execution
async function main() {
  let proxyUrl;

  if (proxyArg) {
    proxyUrl = proxyArg;
  } else {
    // Read from stdin
    const readline = require('readline');
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: false
    });

    let lineReceived = false;
    proxyUrl = await new Promise((resolve) => {
      rl.on('line', (line) => {
        lineReceived = true;
        resolve(line.trim());
        rl.close();
      });
      rl.on('close', () => {
        if (!lineReceived) resolve(null);
      });
    });
  }

  if (!proxyUrl) {
    const usageMsg = 'Usage: node index.js [--debug] <proxy_url>\n   or: echo "<proxy_url>" | node index.js [--debug]';
    if (isMain) {
      console.error('Usage: node index.js [--debug] <proxy_url>');
      console.error('   or: echo "<proxy_url>" | node index.js [--debug]');
      process.exit(1);
    }
    throw { exitCode: 1, output: usageMsg };
  }

  try {
    const parsed = parseProxyUrl(proxyUrl);
    const { server, port } = parsed;

    if (debugMode) {
      console.error(`[DEBUG] Parsed URL:`);
      console.error(`[DEBUG]   Server: ${server}`);
      console.error(`[DEBUG]   Port: ${port}`);
      if (parsed.proxyType === 'mtproto') {
        console.error(`[DEBUG]   Secret (raw): ${parsed.secret.substring(0, 50)}...`);
        console.error(`[DEBUG]   Secret format: ${/^[0-9a-fA-F]+$/.test(parsed.secret) ? 'hex' : 'base64'}`);
      } else if (parsed.proxyType === 'socks5') {
        console.error(`[DEBUG]   Proxy type: SOCKS5 username=${parsed.username ? '<redacted>' : '<none>'}`);
      }
    }

    let result;
    if (parsed.proxyType === 'mtproto') {
      const hexSecret = normalizeSecret(parsed.secret);
      result = await verifyProxy(parsed.server, parsed.port, hexSecret, { debug: debugMode, proxyType: 'mtproto' });
    } else if (parsed.proxyType === 'socks5') {
      result = await verifyProxy(parsed.server, parsed.port, null, { debug: debugMode, proxyType: 'socks5', username: parsed.username, password: parsed.password });
    } else {
      throw new Error('Unsupported proxy type');
    }

    if (!isMain) {
      // verifyProxy returns structured success object in module mode
      if (result && typeof result.exitCode === 'number') return result.exitCode;
      return 0;
    }
  } catch (error) {
    // If a structured error was thrown, handle it
    if (error && typeof error.exitCode === 'number') {
      if (isMain) {
        if (error.output) console.log(error.output);
        process.exit(error.exitCode);
      }
      return error.exitCode;
    }

    if (error.message === 'INVALID_SECRET' || (error.message && error.message.includes && error.message.includes('INVALID_SECRET'))) {
      if (isMain) {
        console.log('INVALID_SECRET');
        if (debugMode) {
          console.error(`[DEBUG] Error details:`, error.message);
        }
        process.exit(1);
      }
      return 1;
    }

    if (isMain) {
      // Always show the error message in main (CLI) mode (not as a debug-only line)
      console.error('Error:', error.message || error);
      if (debugMode) {
        // In debug mode print full details as well
        console.error(`[DEBUG] Error details:`, error);
      }
      console.log('NO');
      process.exit(2);
    }

    return 2;
  }
}

// Programmatic helper: check a single proxy URL and return result
async function checkProxy(proxyUrl, options = {}) {
  const debug = !!options.debug;
  const parsed = parseProxyUrl(proxyUrl);
  if (parsed.proxyType === 'mtproto') {
    const hexSecret = normalizeSecret(parsed.secret);
    return await verifyProxy(parsed.server, parsed.port, hexSecret, { debug, proxyType: 'mtproto' });
  }
  if (parsed.proxyType === 'socks5') {
    return await verifyProxy(parsed.server, parsed.port, null, { debug, proxyType: 'socks5', username: parsed.username, password: parsed.password });
  }
  throw new Error('Unsupported proxy type');
}

// Export main and helpers so other modules can call them programmatically
module.exports = { main, checkProxy, PING_TIMEOUT };

// If this file is executed directly, run main().
if (require.main === module) {
  main().catch((error) => {
    if (debugMode) {
      console.error(`[DEBUG] Unhandled error:`, error);
    }
    console.log('NO');
    process.exit(2);
  });
}

