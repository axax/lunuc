/**
 * Is Claude installed on this computer? Claude Code runs in the terminal (command claude) and in the
 * desktop app (tab "Code") - "lunuc init" shows the way that works here.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'

const isFile = file => {
    try {
        return fs.statSync(file).isFile()
    } catch (e) {
        return false
    }
}

const inPath = (command, env, platform) => {
    const names = platform === 'win32' ? ['.exe', '.cmd', '.ps1'].map(ext => command + ext) : [command]
    return (env.PATH || env.Path || '').split(platform === 'win32' ? ';' : ':').filter(Boolean)
        .some(dir => names.some(name => isFile(path.join(dir, name))))
}

/**
 * @returns {cli: Boolean, app: Boolean}
 */
export const findClaude = ({env = process.env, platform = process.platform, home = os.homedir()} = {}) => {
    const appPaths = platform === 'darwin' ? ['/Applications/Claude.app', path.join(home, 'Applications/Claude.app')] :
        platform === 'win32' && env.LOCALAPPDATA ? [path.join(env.LOCALAPPDATA, 'AnthropicClaude')] : []
    return {cli: inPath('claude', env, platform), app: appPaths.some(p => fs.existsSync(p))}
}
