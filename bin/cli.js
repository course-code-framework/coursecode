#!/usr/bin/env node

/**
 * CourseCode CLI
 * 
 * Commands:
 *   coursecode create <name>  - Create a new course project
 *   coursecode init [name]    - Initialize the current directory
 *   coursecode dev            - Build in watch mode (outputs to dist/)
 *   coursecode build          - Build course package
 *   coursecode export html    - Create a portable single-file course
 *   coursecode upgrade        - Upgrade framework in current project
 *   coursecode clean          - Remove example files from project
 *   coursecode new <type>     - Create new slide, assessment, or config
 *   coursecode test-errors    - Test error reporting configuration
 *   coursecode test-data      - Test data reporting configuration
 *   coursecode version         - Show version
 */

import { Command, Option } from 'commander';
import { fileURLToPath } from 'url';
import path from 'path';
import fs from 'fs';

// =============================================================================
// CORPORATE NETWORK: System CA cert injection
//
// On corporate machines with SSL-inspecting proxies (e.g. Zscaler), the proxy
// presents its own CA certificate. Node.js ships its own CA bundle and ignores
// the OS trust store, so TLS verification fails.
//
// Windows: Node's built-in system store reader adds the certs in-process on
//          Node 22.19+/24.5+ (no subprocess, no re-exec); older Node 22 falls
//          back to the PEM re-exec below. Works regardless of PowerShell policy.
// macOS/Linux: exports OS certs to a private PEM file and re-execs with
//              NODE_EXTRA_CA_CERTS. The guard prevents an infinite loop.
// =============================================================================

if (!process.env.NODE_EXTRA_CA_CERTS) {
  const { injectSystemCerts } = await import('../lib/cloud-certs.js');
  const certPath = await injectSystemCerts();
  if (certPath) {
    // Re-exec with NODE_EXTRA_CA_CERTS pointing to the PEM file.
    // Async spawn so termination signals sent to this wrapper process (e.g. by
    // a desktop app or process manager) are forwarded to the real CLI, which
    // otherwise would be orphaned along with its preview server / Vite child.
    const { spawn } = await import('child_process');
    const child = spawn(process.execPath, process.argv.slice(1), {
      env: { ...process.env, NODE_EXTRA_CA_CERTS: certPath },
      stdio: 'inherit',
    });
    const forwardedSignals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
    const forwarders = new Map();
    for (const signal of forwardedSignals) {
      const forward = () => {
        if (child.exitCode === null && child.signalCode === null) child.kill(signal);
      };
      forwarders.set(signal, forward);
      process.on(signal, forward);
    }
    const { code, signal } = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (exitCode, exitSignal) => resolve({ code: exitCode, signal: exitSignal }));
    });
    for (const [sig, forward] of forwarders) process.off(sig, forward);
    if (signal) process.kill(process.pid, signal);
    process.exit(code ?? (signal ? 1 : 0));
  }
  // Certs applied in-process (Windows) or none found — continue normally
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const __filename = fileURLToPath(import.meta.url);
const packageJson = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf-8'));

// Packaged Electron + ELECTRON_RUN_AS_NODE can preserve the CLI script path
// as the first command operand after re-execing with NODE_EXTRA_CA_CERTS.
// Commander expects operands to start at argv[2], so remove the duplicate.
if (process.argv[2] && path.resolve(process.argv[2]) === __filename) {
  process.argv.splice(2, 1);
}

const program = new Command();

program
  .name('coursecode')
  .description('Multi-format course authoring framework CLI')
  .version(packageJson.version);

// Version command (explicit subcommand)
program
  .command('version')
  .description('Show CLI version')
  .action(() => {
    console.log(packageJson.version);
  });

// Create command
program
  .command('create <name>')
  .description('Create a new course project (use "." for the current directory)')
  .option('--blank', 'Create without example slides (clean starter)')
  .option('--no-install', 'Skip npm install')
  .option('--start', 'Start the preview server after creation')
  .option('--plugin', 'Skip .mcp.json and project skills because the CourseCode plugin provides them')
  .action(async (name, options) => {
    const { create } = await import('../lib/create.js');
    await create(name, options);
  });

program
  .command('init [name]')
  .description('Initialize the current directory as a CourseCode project')
  .option('--blank', 'Create without example content (clean starter)')
  .option('--no-install', 'Skip npm install')
  .option('--start', 'Start the preview server after creation')
  .option('--plugin', 'Skip .mcp.json and project skills because the CourseCode plugin provides them')
  .action(async (name, options) => {
    const { create } = await import('../lib/create.js');
    await create(name || '.', { ...options, currentDirectory: true });
  });

// Dev command
program
  .command('dev')
  .description('Rebuild dist/ whenever a course file changes (use "preview" to view the course)')
  // Accepted for old scripts. This command only rebuilds dist/, so it has no port.
  .addOption(new Option('-p, --port <port>').hideHelp())
  .option('-f, --format <format>', 'LMS format: scorm2004, scorm1.2, cmi5, lti, scorm1.2-proxy, scorm2004-proxy, or cmi5-remote')
  .action(async (options) => {
    const { dev } = await import('../lib/dev.js');
    await dev(options);
  });

// Build command
program
  .command('build')
  .description('Build course package for LMS deployment')
  .option('--no-zip', 'Skip ZIP archive creation')
  .option('--no-lint', 'Skip linting')
  .option('-f, --format <format>', 'LMS format: scorm2004, scorm1.2, cmi5, lti, scorm1.2-proxy, scorm2004-proxy, or cmi5-remote')
  .action(async (options) => {
    const { build } = await import('../lib/build.js');
    await build(options);
  });

// Standalone export commands
const exportCommand = program
  .command('export')
  .description('Export a course for use outside an LMS');

exportCommand
  .command('html')
  .description('Create one shareable HTML file that opens without a server')
  .option('-o, --output <file>', 'Output HTML file path (defaults to the course title)')
  .option('--no-lint', 'Skip the course lint step')
  .action(async (options) => {
    const { exportPortableHtml } = await import('../lib/portable-html.js');
    await exportPortableHtml(options);
  });

// Lint command
program
  .command('lint')
  .description('Validate course configuration and structure')
  .option('--course-path <path>', 'Path to course directory (default: ./course)', './course')
  .option('-v, --verbose', 'Show detailed error output')
  .action(async (options) => {
    const { lint } = await import('../lib/build-linter.js');
    await lint(options);
  });

// Upgrade command
program
  .command('upgrade')
  .description('Upgrade framework in current project to latest version')
  .option('-f, --force', 'Force upgrade even if versions match')
  .option('-c, --configs', 'Also update vite.config.js and eslint.config.js (creates backups)')
  .option('--dry-run', 'Show what would be changed without making changes')
  .action(async (options) => {
    const { upgrade } = await import('../lib/upgrade.js');
    await upgrade(options);
  });

// Narration command
program
  .command('narration')
  .description('Generate audio narration from text using ElevenLabs, OpenAI, Azure, Google Cloud, or Deepgram')
  .option('-f, --force', 'Regenerate all narration (ignore cache)')
  .option('-s, --slide <id>', 'Generate narration for a specific slide only')
  .option('--dry-run', 'Preview what would be generated')
  .option('--rebuild-cache', 'Rebuild .narration-cache.json from existing audio (no TTS calls)')
  .action(async (options) => {
    const { narration } = await import('../lib/narration.js');
    await narration(options);
  });

// Export content command
program
  .command('export-content')
  .description('Export course content to Markdown or JSON for review/localization. Extracts: headers, tabs, accordions, callouts, cards, flip-cards, tables, pattern layouts, and all interaction types.')
  .option('-o, --output <file>', 'Output file path (defaults to stdout)')
  .option('--no-answers', 'Exclude correct answers for interactions (included by default)')
  .option('--no-feedback', 'Exclude feedback text (included by default)')
  .option('--no-interactions', 'Exclude interactions and assessment questions from output')
  .option('--include-narration', 'Include narration transcripts')
  .option('--interactions-only', 'Export only interactions and assessment questions (no slide content)')
  .option('--slides <ids>', 'Comma-separated slide IDs to export')
  .option('--format <type>', 'Output format: md or json (default: md)', 'md')
  .option('--course-path <path>', 'Path to course directory (default: ./course)', './course')
  // Anchors are always included; accepted for old scripts
  .addOption(new Option('--include-anchors').hideHelp())
  .action(async (options) => {
    const { exportContent } = await import('../lib/export-content.js');
    // Commander uses --no-X pattern: answers defaults to true, --no-answers sets it to false
    const exportOptions = {
      ...options,
      includeAnswers: options.answers !== false,
      includeFeedback: options.feedback !== false,
      excludeInteractions: options.interactions === false,
      includeAnchors: options.includeAnchors === true ? true : undefined,
    };
    await exportContent(exportOptions);
  });

// Convert command
program
  .command('convert [source]')
  .description('Convert docx, pptx, and pdf files to markdown for course authoring (PDF JSON sidecars optional)')
  .option('-o, --output <dir>', 'Output directory for converted files', './course/references/converted')
  .option('-f, --format <type>', 'Limit to format: docx, pptx, pdf, or all', 'all')
  .option('--dry-run', 'Show what would be converted without writing files')
  .option('--overwrite', 'Overwrite existing markdown files')
  .option('--flatten', 'Output all files to single directory (no subdirs)')
  .option('--pdf-json', 'Also write PDF structure JSON sidecars (.json) next to converted markdown')
  .action(async (source = './course/references', options) => {
    const { convert } = await import('../lib/convert.js');
    await convert(source, options);
  });

// Import command - PowerPoint to presentation course
program
  .command('import <source>')
  .description('Import a PowerPoint file as a presentation course')
  .option('-n, --name <name>', 'Project name (default: derived from filename)')
  .option('--slides-dir <dir>', 'Use pre-exported slide images from this directory (skips PowerPoint)')
  .option('--no-install', 'Skip npm install')
  .option('--plugin', 'Skip .mcp.json and project skills because the CourseCode plugin provides them')
  .action(async (source, options) => {
    const { importPresentation } = await import('../lib/import.js');
    await importPresentation(source, options);
  });

// Preview command - live preview with stub LMS, or export static preview
program
  .command('preview')
  .description('Live preview with stub LMS + auto-rebuild, or export static preview')
  .option('-e, --export', 'Export static preview folder for sharing (instead of live server)')
  .option('-o, --output <dir>', 'Output directory for export (default: ./course-preview)', './course-preview')
  .option('-p, --password <password>', 'Soft password gate for the exported preview (export only; not a security boundary)')
  .option('--force', 'Replace a non-empty export output directory that is not a previous preview export (export only)')
  .option('--title <title>', 'Custom title (default: course title)')
  .option('--port <port>', 'Preview server port (default: 4173)', '4173')
  .option('--host <host>', 'Preview bind address (default: 127.0.0.1). Non-loopback addresses expose the preview to your network.', '127.0.0.1')
  .option('--skip-build', 'Skip build step for export (use existing dist folder)')
  .option('--nojekyll', 'Add .nojekyll file (required for GitHub Pages)')
  .option('--no-content', 'Exclude course content viewer from preview toolbar')
  .option('--learner-preview', 'Enforce slide locks and engagement requirements as a learner would meet them, even with authoring tools, disableGating, or Skip Gating')
  .option('-f, --format <format>', 'LMS format: scorm2004, scorm1.2, cmi5, lti, scorm1.2-proxy, scorm2004-proxy, or cmi5-remote')
  .option('--desktop', 'Signal that preview is launched via the desktop companion app')
  .action(async (options) => {
    if (options.export) {
      const { previewExport } = await import('../lib/preview-export.js');
      await previewExport(options);
    } else {
      const { previewServer } = await import('../lib/preview-server.js');
      await previewServer(options);
    }
  });

// Info command (useful for debugging)
program
  .command('info')
  .description('Show info about current project')
  .action(async () => {
    const { info } = await import('../lib/info.js');
    await info();
  });

// Test error reporting command
program
  .command('test-errors')
  .description('Send a test error to verify error reporting is configured correctly')
  .option('-t, --type <type>', 'Type of test: error or report', 'error')
  .option('-m, --message <message>', 'Custom message to include in the test')
  .action(async (options) => {
    const { testErrorReporting } = await import('../lib/test-error-reporting.js');
    await testErrorReporting(options);
  });

// Test data reporting command
program
  .command('test-data')
  .description('Send a test data record to verify data reporting is configured correctly')
  .option('-t, --type <type>', 'Type of record: assessment, objective, or interaction', 'assessment')
  .option('-m, --message <message>', 'Custom message to include in the test')
  .action(async (options) => {
    const { testDataReporting } = await import('../lib/test-data-reporting.js');
    await testDataReporting(options);
  });

// MCP server command
program
  .command('mcp')
  .description('Start MCP server for AI agent integration (connects to running preview server)')
  .option('--port <port>', 'Preview server port to connect to (default: find this project\'s preview on ports 4173-4188)')
  .action(async (options) => {
    // Editors that start servers outside the workspace pass it explicitly
    if (process.env.COURSECODE_PROJECT_DIR) process.chdir(path.resolve(process.env.COURSECODE_PROJECT_DIR));
    // A global or npx-cached CLI hands off to the project's own coursecode
    // dependency, so the tools match the framework version the course uses.
    const projectCli = path.join(process.cwd(), 'node_modules', 'coursecode', 'bin', 'cli.js');
    if (fs.existsSync(projectCli) && fs.realpathSync(projectCli) !== fs.realpathSync(fileURLToPath(import.meta.url))) {
      const { spawn } = await import('child_process');
      const child = spawn(process.execPath, [projectCli, ...process.argv.slice(2)], { stdio: 'inherit' });
      for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
      child.on('exit', (code, signal) => process.exit(signal ? 1 : (code ?? 0)));
      return;
    }
    const { startMcpServer } = await import('../lib/mcp-server.js');
    await startMcpServer(options);
  });
// AI tool settings for an existing project
program
  .command('agent-setup')
  .description('Add MCP settings, AGENTS.md, and workflow skills for Claude Code, Codex, Cursor, and VS Code to this project')
  .option('--plugin', 'Skip .mcp.json and project skills because the CourseCode plugin provides them')
  .action(async (options) => {
    const { validateProject } = await import('../lib/project-utils.js');
    validateProject();
    const { writeAgentSetup } = await import('../lib/agent-setup.js');
    const written = writeAgentSetup(process.cwd(), { plugin: options.plugin === true });
    console.log(written.length ? `\n✅ Updated:\n${written.map(file => `   ${file}`).join('\n')}\n` : '\nAI tool settings are already in place.\n');
  });
// Token generation command
program
  .command('token')
  .description('Generate access token for multi-tenant CDN deployment')
  .option('--add <clientId>', 'Add a client with a generated token to .coursecode/access-control.json')
  .option('--replace', 'With --add: issue a new token for a client that already has one')
  .action(async (options) => {
    const { token } = await import('../lib/token.js');
    await token(options);
  });

// Clean command - remove example files from project
program
  .command('clean')
  .description('Remove example slides, audio, and reset course-config.js to minimal starter')
  .action(async () => {
    const { clean } = await import('../lib/scaffold.js');
    clean();
  });

// New command - scaffold new files
const newCmd = program
  .command('new')
  .description('Create new course files (slide, assessment, or config)');

newCmd
  .command('slide <id>')
  .description('Create a new slide file in course/slides/')
  .action(async (id) => {
    const { newSlide } = await import('../lib/scaffold.js');
    newSlide(id);
  });

newCmd
  .command('assessment <id>')
  .description('Create a new assessment file in course/slides/')
  .action(async (id) => {
    const { newAssessment } = await import('../lib/scaffold.js');
    newAssessment(id);
  });

newCmd
  .command('config')
  .description('Create a minimal course-config.js (errors if one exists)')
  .action(async () => {
    const { newConfig } = await import('../lib/scaffold.js');
    newConfig();
  });

// Cloud commands — all support --local to target http://localhost:3000
program
  .command('login')
  .description('Log in to CourseCode Cloud')
  .option('--local', 'Use local Cloud instance (http://localhost:3000)')
  .option('--json', 'Emit machine-readable JSON (for GUI/desktop integration)')
  .action(async (options) => {
    const { login, setLocalMode } = await import('../lib/cloud.js');
    if (options.local) setLocalMode();
    await login({ json: options.json });
  });

program
  .command('logout')
  .description('Log out of CourseCode Cloud')
  .option('--local', 'Use local Cloud instance (http://localhost:3000)')
  .option('--json', 'Emit machine-readable JSON')
  .action(async (options) => {
    const { logout, setLocalMode } = await import('../lib/cloud.js');
    if (options.local) setLocalMode();
    await logout({ json: options.json });
  });

program
  .command('whoami')
  .description('Show current Cloud user and organizations')
  .option('--local', 'Use local Cloud instance (http://localhost:3000)')
  .option('--json', 'Output raw JSON')
  .action(async (options) => {
    const { whoami, setLocalMode } = await import('../lib/cloud.js');
    if (options.local) setLocalMode();
    await whoami({ json: options.json });
  });

program
  .command('courses')
  .description('List courses on CourseCode Cloud')
  .option('--local', 'Use local Cloud instance (http://localhost:3000)')
  .option('--json', 'Output raw JSON array')
  .action(async (options) => {
    const { listCourses, setLocalMode } = await import('../lib/cloud.js');
    if (options.local) setLocalMode();
    await listCourses({ json: options.json });
  });

program
  .command('deploy')
  .description('Build and deploy course to CourseCode Cloud')
  .option('--preview', 'Deploy as preview-only (production untouched, preview pointer always moved). Combine with --promote or --stage for a full deploy that also moves the preview pointer.')
  .option('--promote', 'Force-promote: always move production pointer regardless of deploy_mode setting. Mutually exclusive with --stage.')
  .option('--stage', 'Force-stage: never move production pointer regardless of deploy_mode setting. Mutually exclusive with --promote.')
  .option('--repair-binding', 'Clear a stale local Cloud binding if the remote course was deleted, then continue')
  .option('--password [password]', 'Password-protect preview. Prompts if no value is provided.')
  .option('-m, --message <message>', 'Deploy reason (e.g. "Fixed accessibility issues")')
  .option('--local', 'Use local Cloud instance (http://localhost:3000)')
  .option('--json', 'Emit machine-readable JSON result')
  .action(async (options) => {
    const { deploy, setLocalMode } = await import('../lib/cloud.js');
    if (options.local) setLocalMode();
    await deploy(options);
  });

program
  .command('promote')
  .description('Promote a deployment to production or preview pointer')
  .option('--production', 'Promote to the production pointer')
  .option('--preview', 'Promote to the preview pointer')
  .option('--deployment <id>', 'Deployment ID to promote (skip interactive prompt)')
  .option('--repair-binding', 'Clear a stale local Cloud binding if the remote course was deleted')
  .option('-m, --message <message>', 'Reason for promotion')
  .option('--local', 'Use local Cloud instance (http://localhost:3000)')
  .option('--json', 'Emit machine-readable JSON result')
  .action(async (options) => {
    const { promote, setLocalMode } = await import('../lib/cloud.js');
    if (options.local) setLocalMode();
    await promote(options);
  });


program
  .command('status')
  .description('Show deployment status for current course')
  .option('--repair-binding', 'Clear a stale local Cloud binding if the remote course was deleted')
  .option('--local', 'Use local Cloud instance (http://localhost:3000)')
  .option('--json', 'Output raw JSON')
  .action(async (options) => {
    const { status, setLocalMode } = await import('../lib/cloud.js');
    if (options.local) setLocalMode();
    await status({ json: options.json, repairBinding: options.repairBinding });
  });

program
  .command('deployments')
  .description('List recent Cloud deployments for current course')
  .option('--local', 'Use local Cloud instance (http://localhost:3000)')
  .option('--json', 'Output raw JSON')
  .action(async (options) => {
    const { deployments, setLocalMode } = await import('../lib/cloud.js');
    if (options.local) setLocalMode();
    await deployments({ json: options.json });
  });

program
  .command('preview-link')
  .description('Show or update the Cloud preview link for the current course')
  .option('--enable', 'Enable the preview link. Creates one if missing.')
  .option('--disable', 'Disable the preview link')
  .option('--password [password]', 'Set or update the preview password. Prompts if no value is provided.')
  .option('--remove-password', 'Remove the preview password')
  .option('--format <format>', 'Preview format: cmi5, scorm2004, scorm1.2')
  .option('--expires-at <iso>', 'Set preview expiry timestamp (ISO 8601)')
  .option('--expires-in-days <days>', 'Set preview expiry relative to now')
  .option('--repair-binding', 'Clear a stale local Cloud binding if the remote course was deleted')
  .option('--local', 'Use local Cloud instance (http://localhost:3000)')
  .option('--json', 'Output raw JSON')
  .action(async (options) => {
    const { previewLink, setLocalMode } = await import('../lib/cloud.js');
    if (options.local) setLocalMode();
    await previewLink(options);
  });

program
  .command('delete')
  .description('Remove course from CourseCode Cloud (does not delete local files)')
  .option('--force', 'Skip confirmation prompt')
  .option('--repair-binding', 'Clear a stale local Cloud binding if the remote course was already deleted')
  .option('--local', 'Use local Cloud instance (http://localhost:3000)')
  .option('--json', 'Emit machine-readable JSON result')
  .action(async (options) => {
    const { deleteCourse, setLocalMode } = await import('../lib/cloud.js');
    if (options.local) setLocalMode();
    await deleteCourse({ force: options.force, json: options.json, repairBinding: options.repairBinding });
  });

// Centralized failure handler for async command actions. Friendly errors
// (anything thrown with a non-Node-internal `.message`) are printed as-is;
// raw Node/undici errors are reduced to their message + code so users never
// see deep internal stack frames.
function reportFatal(err) {
  if (!err) {
    console.error('coursecode: command failed');
    process.exit(1);
  }
  if (err.isUploadError) {
    console.error('\n✗ ' + err.message + '\n');
    process.exit(1);
  }
  const code = (err.cause && err.cause.code) || err.code;
  const msg = err.message || String(err);
  console.error('\n✗ ' + msg + (code ? `  (${code})` : ''));
  if (process.env.COURSECODE_DEBUG) {
    console.error('\n' + (err.stack || ''));
    if (err.cause) console.error('Caused by:', err.cause);
  } else {
    console.error('  Re-run with COURSECODE_DEBUG=1 for a full stack trace.');
  }
  console.error('');
  process.exit(1);
}

process.on('unhandledRejection', reportFatal);
process.on('uncaughtException', reportFatal);

if (process.argv.length <= 2) {
  program.help();
}

program.parseAsync(process.argv, { from: 'node' }).catch(reportFatal);
