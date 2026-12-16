#!/usr/bin/env node
// drive.mjs — Claude-driven forward drive: launch system Chrome, log in through
// the real form, navigate to a route, print WEB response/console lines (same
// listeners as observe.mjs), screenshot, and exit. Unlike observe.mjs this owns
// the browser and closes it at the end.
import { launchBrowser, newContext, BASE_URL } from './lib/browser.mjs';
import { formLogin, DEFAULT_USER, DEFAULT_PASS } from './lib/login.mjs';
import { wirePageListeners, screenshot } from './lib/cdp.mjs';

const USAGE = `forge-e2e drive — Claude-driven forward drive (logs in, navigates, screenshots)

Usage: node web/drive.mjs [options]

Options:
  --route <path>   Route to visit after login (default /)
  --shot <label>   Screenshot label (default derived from route)
  --dir <path>     Screenshot dir (default .design-audit)
  --dark           Dark color scheme + 'd' screenshot prefix (else light + 'l')
  --headed         Run with a visible window (default headless)
  --user <name>    Login user (default env FORGE_USER or _seed_admin)
  --pass <pass>    Login password (default env FORGE_PASS or SeedPassword123!)
  -h, --help       Show this help and exit`;

function parseArgs(argv) {
  const opts = {
    route: '/',
    shot: null,
    dir: '.design-audit',
    dark: false,
    headed: false,
    user: DEFAULT_USER,
    pass: DEFAULT_PASS,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case '--route': opts.route = argv[++i]; break;
      case '--shot': opts.shot = argv[++i]; break;
      case '--dir': opts.dir = argv[++i]; break;
      case '--dark': opts.dark = true; break;
      case '--headed': opts.headed = true; break;
      case '--user': opts.user = argv[++i]; break;
      case '--pass': opts.pass = argv[++i]; break;
      case '-h': case '--help': opts.help = true; break;
      default:
        process.stderr.write(`Unknown option: ${a}\n`);
        opts.help = true;
    }
  }
  return opts;
}

function labelFor(opts) {
  if (opts.shot) return opts.shot;
  const slug = opts.route.replace(/^\/+/, '').replace(/\/+/g, '-');
  return slug || 'root';
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(USAGE + '\n');
    process.exit(0);
  }

  const prefix = opts.dark ? 'd' : 'l';
  let browser;
  try {
    browser = await launchBrowser({ headless: !opts.headed, dark: opts.dark });
    const context = await newContext(browser, { dark: opts.dark });
    const page = await context.newPage();
    wirePageListeners(page); // print WEB … lines for every /api /ws response

    await formLogin(page, opts.user, opts.pass);

    const target = new URL(opts.route, BASE_URL).href;
    await page.goto(target, { waitUntil: 'networkidle' });

    await screenshot(page, opts.dir, prefix, labelFor(opts));
    await browser.close();
    process.exit(0);
  } catch (err) {
    // One-line, fail-fast error (e.g. :3000 down => ERR_CONNECTION_REFUSED).
    // Playwright messages can be multi-line (a "Call log"); keep just the first.
    const msg = String(err && err.message ? err.message : err).split('\n')[0];
    process.stderr.write(`drive: ${msg}\n`);
    if (browser) {
      try { await browser.close(); } catch { /* ignore */ }
    }
    process.exit(1);
  }
}

main();
