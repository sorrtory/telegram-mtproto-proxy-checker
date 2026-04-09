#!/usr/bin/env node
// Reads OUTFILE from download.js and runs index.js main for each proxy line.

const fs = require('fs');
const path = require('path');

const dl = require('./download');
const { checkProxy, PING_TIMEOUT } = require('./index');

const OUTFILE = dl.OUTFILE || 'proxies.txt';
const WORKING_OUTFILE = 'working_proxies.txt';

// Use index.js programmatically instead of spawning a child process
async function runProxy(proxy, debug) {
  try {
    const res = await checkProxy(proxy, { debug });
    // checkProxy returns structured result or throws structured error
    if (res && typeof res.exitCode === 'number') {
      const stdout = res.output || '';
      return { proxy, code: res.exitCode === 0 ? 0 : res.exitCode, signal: null, stdout: stdout, stderr: '' , delay: res.delay };
    }
    return { proxy, code: 0, signal: null, stdout: res && res.output ? res.output : 'OK', stderr: '', delay: res && res.delay };
  } catch (err) {
    const out = (err && err.output) || '';
    const code = err && typeof err.exitCode === 'number' ? err.exitCode : 2;
    return { proxy, code: code, signal: null, stdout: out, stderr: (err && err.error) ? String(err.error) : '', delay: (err && err.delay) || null };
  }
}

async function main() {
  const debug = process.argv.includes('--debug');

  const filePath = path.join(__dirname, OUTFILE);
  if (!fs.existsSync(filePath)) {
    console.error(`Proxies file not found: ${filePath}`);
    console.log(`Initialize downloading...`);
    try {
      await dl.main();
      console.log(`Proxies downloaded to ${filePath}. Starting checks...`);
    } catch (err) {
      console.error('Failed to download proxies:', err);
      process.exit(1);
    }
  }

  const data = fs.readFileSync(filePath, 'utf8');
  const lines = data.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));

  const total = lines.length;
  if (total === 0) {
    console.log('No proxies to check.');
    return;
  }

  const workingPath = path.join(__dirname, WORKING_OUTFILE);
  console.log(`Checking ${filePath} with ${total} proxies:`);
  console.log(`Note: This may take a while. Each proxy is pinged with a timeout of ${PING_TIMEOUT} seconds.`);
  console.log(`Note: Scan will take less than ${Math.ceil((PING_TIMEOUT * total) / 60)} minutes`);

  let yesCount = 0;

  function renderProgress(curr) {
    const width = 30;
    const pct = Math.round((curr / total) * 100);
    const filled = Math.round((curr / total) * width);
    const bar = '[' + '#'.repeat(filled) + '.'.repeat(Math.max(0, width - filled)) + `] ${pct}% (${curr}/${total})`;
    process.stdout.write(`\r${bar}`);
  }

  for (let i = 0; i < total; i++) {
    const proxy = lines[i];
    const res = await runProxy(proxy, debug);

    const stdout = (res.stdout || '').trim();
    const stderr = (res.stderr || '').trim();

    const isYes = (res.code === 0 || stdout.includes('OK'));

    let delayMs = res.delay;

    if (isYes) {
      // print YES line starting on a new line
      process.stdout.write('\r');
      if (debug) {
          console.log(`\nYES: ${proxy} (code: ${res.code}, signal: ${res.signal})` + (delayMs ? ` ${delayMs}ms` : ''));
        if (stdout) console.log(`[${proxy}] stdout: ${stdout}`);
        if (stderr) console.error(`[${proxy}] stderr: ${stderr}`);
      } else {
          console.log(`\nYES: ${proxy}` + (delayMs ? ` ${delayMs}ms` : ''));
      }

      yesCount++;
        try { fs.appendFileSync(workingPath, proxy + (delayMs ? ` ${delayMs}ms` : '') + '\n', 'utf8'); } catch (e) { /* ignore */ }
    }

    renderProgress(i + 1);
  }

  console.log(`\nDone. ${yesCount} working proxies saved to ${WORKING_OUTFILE}`);
}

if (require.main === module) {
  main().catch(err => {
    console.error('Fatal:', err);
    process.exit(2);
  });
}
