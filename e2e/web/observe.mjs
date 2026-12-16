#!/usr/bin/env node
// observe.mjs — READ-ONLY observer. The human tester drives their own Chrome;
// we attach over CDP and stream console/pageerror/requestfailed/response/nav
// lines to stdout for Claude's Monitor, plus optional periodic + on-demand
// screenshots. We NEVER navigate, click, or evaluate in the page.
import { attach, screenshot } from './lib/cdp.mjs';

const USAGE = `forge-e2e observe — read-only CDP observer (tester drives their own Chrome)

Usage: node web/observe.mjs [options]

Options:
  --endpoint <url>       Chrome DevTools endpoint (default http://localhost:9222)
  --session <name>       Session label used in screenshot names (default observe)
  --shot-interval <sec>  Periodic screenshot interval; 0 = off (default 0)
  --dir <path>           Screenshot output dir (default .design-audit)
  --dark                 Use the 'd' screenshot prefix (else 'l')
  --trace                Start context tracing; save <dir>/trace-<session>.zip on exit
  -h, --help             Show this help and exit

The tester launches their Chrome like this (separate profile is required for
remote debugging by recent Chrome):

  google-chrome --remote-debugging-port=9222 \\
    --user-data-dir=/tmp/forge-observe-profile http://localhost:3000

Press Enter in this terminal to grab an on-demand screenshot (<session>-manual).
Ctrl-C stops tracing and disconnects WITHOUT closing the tester's browser.`;

function parseArgs(argv) {
  const opts = {
    endpoint: 'http://localhost:9222',
    session: 'observe',
    shotInterval: 0,
    dir: '.design-audit',
    dark: false,
    trace: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case '--endpoint': opts.endpoint = argv[++i]; break;
      case '--session': opts.session = argv[++i]; break;
      case '--shot-interval': opts.shotInterval = Number(argv[++i]); break;
      case '--dir': opts.dir = argv[++i]; break;
      case '--dark': opts.dark = true; break;
      case '--trace': opts.trace = true; break;
      case '-h': case '--help': opts.help = true; break;
      default:
        process.stderr.write(`Unknown option: ${a}\n`);
        opts.help = true;
    }
  }
  return opts;
}

// Best-effort "active page": the last non-closed http(s) page across contexts.
function pickActivePage(browser) {
  let chosen = null;
  for (const ctx of browser.contexts()) {
    for (const page of ctx.pages()) {
      if (page.isClosed()) continue;
      const url = page.url();
      if (url && url.startsWith('http')) chosen = page;
    }
  }
  if (chosen) return chosen;
  // Fallback: any non-closed page (may be about:blank).
  for (const ctx of browser.contexts()) {
    for (const page of ctx.pages()) {
      if (!page.isClosed()) return page;
    }
  }
  return null;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(USAGE + '\n');
    process.exit(0);
  }

  const prefix = opts.dark ? 'd' : 'l';
  process.stdout.write(
    [
      '── forge-e2e observe ─────────────────────────────────────────────',
      `endpoint=${opts.endpoint} session=${opts.session} dir=${opts.dir} prefix=${prefix}` +
        ` shot-interval=${opts.shotInterval}s trace=${opts.trace}`,
      '',
      'Tester: launch Chrome with remote debugging, then drive the app:',
      '  google-chrome --remote-debugging-port=9222 \\',
      '    --user-data-dir=/tmp/forge-observe-profile http://localhost:3000',
      '',
      'Press Enter here for an on-demand screenshot. Ctrl-C to stop (browser stays open).',
      '──────────────────────────────────────────────────────────────────',
    ].join('\n') + '\n',
  );

  let browser;
  try {
    browser = await attach(opts.endpoint);
  } catch (err) {
    process.stderr.write(`observe: failed to attach to ${opts.endpoint}: ${err.message}\n`);
    process.stderr.write('Is the tester\'s Chrome running with --remote-debugging-port=9222 ?\n');
    process.exit(1);
  }
  process.stdout.write(`WEB attached ${opts.endpoint}\n`);

  // Optional tracing on the first existing context.
  let tracedContext = null;
  if (opts.trace) {
    const ctx = browser.contexts()[0];
    if (ctx) {
      try {
        await ctx.tracing.start({ screenshots: true, snapshots: true });
        tracedContext = ctx;
        process.stdout.write('WEB trace started\n');
      } catch (err) {
        process.stderr.write(`observe: tracing.start failed: ${err.message}\n`);
      }
    }
  }

  const takeShot = async (label) => {
    const page = pickActivePage(browser);
    if (!page) {
      process.stderr.write('observe: no active page to screenshot\n');
      return;
    }
    try {
      await screenshot(page, opts.dir, prefix, `${opts.session}-${label}`);
    } catch (err) {
      process.stderr.write(`observe: screenshot failed: ${err.message}\n`);
    }
  };

  // Periodic screenshots.
  let timer = null;
  if (opts.shotInterval > 0) {
    timer = setInterval(() => { void takeShot('auto'); }, opts.shotInterval * 1000);
  }

  // Enter on stdin → manual screenshot.
  process.stdin.setEncoding('utf8');
  process.stdin.resume();
  process.stdin.on('data', () => { void takeShot('manual'); });

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    process.stdout.write('\nobserve: shutting down…\n');
    if (timer) clearInterval(timer);
    if (tracedContext) {
      const out = `${opts.dir}/trace-${opts.session}.zip`;
      try {
        await tracedContext.tracing.stop({ path: out });
        process.stdout.write(`WEB trace saved ${out}\n`);
      } catch (err) {
        process.stderr.write(`observe: tracing.stop failed: ${err.message}\n`);
      }
    }
    try {
      // For a CDP-connected browser, close() disconnects Playwright WITHOUT
      // closing the tester's actual Chrome.
      await browser.close();
    } catch { /* already gone */ }
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  browser.on('disconnected', () => {
    process.stdout.write('WEB browser disconnected\n');
    if (!shuttingDown) process.exit(0);
  });
}

main().catch((err) => {
  process.stderr.write(`observe: fatal ${err.stack || err.message}\n`);
  process.exit(1);
});
