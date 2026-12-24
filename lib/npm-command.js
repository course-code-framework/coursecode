/**
 * Run npm or npx without `shell: true`.
 *
 * On Windows, npm and npx are .cmd shims that Node only starts through a shell,
 * and Node 24 deprecates passing an args array with `shell: true` (DEP0190).
 * Instead, run npm's JavaScript entry with the current Node binary, as
 * resolveViteCommand() in preview-server.js does for Vite. If that entry can't
 * be found (for example, when the CLI runs inside Electron), start cmd.exe
 * directly with the command line quoted for it. Neither route passes arguments
 * through an unquoted shell, and both work when the project path has spaces.
 *
 * COURSECODE_NPM_CLI and COURSECODE_NPX_CLI point at a specific npm-cli.js or
 * npx-cli.js and are used on every platform.
 */
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';

const ENTRY = { npm: 'npm-cli.js', npx: 'npx-cli.js' };
const OVERRIDE = { npm: 'COURSECODE_NPM_CLI', npx: 'COURSECODE_NPX_CLI' };

/**
 * Quote one argument for a cmd.exe command line.
 */
export function quoteForCmd(arg) {
    return /^[\w@./:=-]+$/.test(arg) ? arg : `"${String(arg).replace(/"/g, '""')}"`;
}

function npmBinDirs(env, execPath) {
    const dirs = [];
    // Set when CourseCode itself runs through npm or npx (npm_execpath is
    // npm-cli.js or npx-cli.js; both live in npm's bin folder)
    if (env.npm_execpath && /^np[mx]-cli\.js$/.test(path.basename(env.npm_execpath))) {
        dirs.push(path.dirname(env.npm_execpath));
    }
    const nodeDir = path.dirname(execPath);
    dirs.push(path.join(nodeDir, 'node_modules', 'npm', 'bin'));
    dirs.push(path.join(nodeDir, '..', 'lib', 'node_modules', 'npm', 'bin'));
    return dirs;
}

/**
 * Resolve how to start npm or npx without a shell.
 *
 * @param {'npm'|'npx'} tool
 * @param {string[]} args
 * @returns {{ command: string, args: string[], options: object }}
 */
export function resolveNpmCommand(tool, args, {
    env = process.env,
    platform = process.platform,
    execPath = process.execPath,
    electron = Boolean(process.versions.electron)
} = {}) {
    if (!ENTRY[tool]) throw new Error(`Unsupported npm tool: ${tool}`);

    const override = env[OVERRIDE[tool]];
    if (override) return { command: execPath, args: [override, ...args], options: {} };

    if (platform !== 'win32') return { command: tool, args, options: {} };

    // Inside Electron, process.execPath is the app, not Node
    if (!electron) {
        for (const dir of npmBinDirs(env, execPath)) {
            const entry = path.join(dir, ENTRY[tool]);
            if (fs.existsSync(entry)) return { command: execPath, args: [entry, ...args], options: {} };
        }
    }

    // What Node does for `shell: true`, but with each argument quoted
    const commandLine = [tool, ...args].map(quoteForCmd).join(' ');
    return {
        command: env.ComSpec || env.COMSPEC || 'cmd.exe',
        args: ['/d', '/s', '/c', `"${commandLine}"`],
        options: { windowsVerbatimArguments: true }
    };
}

/**
 * spawn() for npm or npx. Takes the same options as spawn(), except `shell`.
 */
export function spawnNpm(tool, args, options = {}) {
    const resolved = resolveNpmCommand(tool, args, { env: options.env || process.env });
    return spawn(resolved.command, resolved.args, { ...options, ...resolved.options, shell: false });
}
