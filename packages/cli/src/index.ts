#!/usr/bin/env node
import { defaultDataDir, defaultTimeZone, defaultTranscriptRoot } from 'tokentally-core/node';
import { type CommandContext, runCommand } from './commands.js';

declare const __TOKENTALLY_VERSION__: string | undefined;
const VERSION = typeof __TOKENTALLY_VERSION__ !== 'undefined' ? __TOKENTALLY_VERSION__ : 'dev';

function printHelp(): void {
  console.log(`tally v${VERSION} — Local-first usage tracker for Claude Code`);
  console.log('Usage: tally <command> [options]');
  console.log('');
  console.log('Commands:');
  console.log('  today                   Today usage & API-equivalent value');
  console.log('  week                    Current ISO week (Mon-Sun) breakdown');
  console.log('  session [<id>]          Single session breakdown (default: latest)');
  console.log('  projects [--top N]      Top N projects by tokens (default: 5)');
  console.log('  statusline [--fixture]  Render one-line bar & save live.json');
  console.log('  doctor                  Paths, versions, limits age, gateway & pricing checks');
  console.log('');
  console.log('Options:');
  console.log('  --json                  Machine-readable JSON output');
  console.log('  --include-gateway       Include gateway sessions in API-equivalent value');
  console.log('  --transcripts <dir>     Override Claude transcript directory');
  console.log('  --data-dir <dir>        Override ~/.tokentally data directory');
  console.log('  --prices <path>         Override prices.json path');
  console.log('  --tz <iana-tz>          Override timezone (default: system local)');
  console.log('  --rescan                Ignore index.json and rescan from byte 0');
  console.log('  --no-color              Disable ANSI colors (also respects NO_COLOR)');
  console.log('  --version, -v           Print version');
  console.log('  --help, -h              Print help');
}

function parseGlobalArgs(argv: string[]) {
  const ctx: {
    transcriptRoot: string;
    dataDir: string;
    pricesPath?: string;
    includeGateway: boolean;
    json: boolean;
    useColor: boolean;
    timeZone: string;
    rescan: boolean;
    version: string;
  } = {
    transcriptRoot: defaultTranscriptRoot(),
    dataDir: defaultDataDir(),
    includeGateway: false,
    json: false,
    useColor: !process.env.NO_COLOR,
    timeZone: defaultTimeZone(),
    rescan: false,
    version: VERSION,
  };

  let command: string | null = null;
  const cmdArgs: string[] = [];
  let showHelp = false;
  let showVersion = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') showHelp = true;
    else if (a === '--version' || a === '-v') showVersion = true;
    else if (a === '--json') ctx.json = true;
    else if (a === '--include-gateway') ctx.includeGateway = true;
    else if (a === '--rescan') ctx.rescan = true;
    else if (a === '--no-color') ctx.useColor = false;
    else if (a === '--transcripts' && i + 1 < argv.length) ctx.transcriptRoot = argv[++i];
    else if (a === '--data-dir' && i + 1 < argv.length) ctx.dataDir = argv[++i];
    else if (a === '--prices' && i + 1 < argv.length) ctx.pricesPath = argv[++i];
    else if (a === '--tz' && i + 1 < argv.length) ctx.timeZone = argv[++i];
    else if (!command && !a.startsWith('-')) command = a;
    else if (!command) {
      return {
        error: `Unknown option: ${a}`,
        command: null,
        cmdArgs: [],
        ctx: ctx as CommandContext,
        showHelp,
        showVersion,
      };
    } else cmdArgs.push(a);
  }

  return { error: null, command, cmdArgs, ctx: ctx as CommandContext, showHelp, showVersion };
}

async function main(): Promise<void> {
  const parsed = parseGlobalArgs(process.argv.slice(2));
  if (parsed.showVersion) {
    console.log(VERSION);
    return;
  }
  if (parsed.error) {
    console.error(parsed.error);
    process.exitCode = 2;
    return;
  }
  if (parsed.showHelp || !parsed.command || parsed.command === 'help') {
    printHelp();
    process.exitCode = parsed.showHelp || parsed.command === 'help' ? 0 : 1;
    return;
  }
  const code = await runCommand(parsed.command, parsed.ctx, parsed.cmdArgs);
  process.exitCode = code;
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
