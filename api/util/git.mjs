/**
 * Runs git without a shell: every argument is passed as is (no quoting, no command injection).
 * Used by the system update (api/util/systemUpdate.mjs) and the git panel of the file browser (api/resolver/git.mjs).
 */
import {spawn} from 'child_process'

const MAX_OUTPUT = 20 * 1024 * 1024

/**
 * runs a program without shell: cmd, cwd, args
 * input: written to stdin (e.g. commit message), env: extra environment variables,
 * okCodes: exit codes that count as success (hg uses 1 for "nothing to do", e.g. push without changes)
 * resolves with stdout (not trimmed), rejects with the stderr text as message
 */
export const runTool = (cmd, cwd, args, {input, timeout = 60000, env, okCodes = [0], secrets} = {}) => new Promise((resolve, reject) => {
    // secrets (e.g. a token passed through env): never part of an error message
    const mask = (text) => (secrets || []).reduce((t, secret) => secret ? t.split(secret).join('***') : t, text)
    // GIT_TERMINAL_PROMPT=0: push / pull without credentials fail instead of waiting for input forever
    const child = spawn(cmd, args, {
        cwd,
        env: {...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', ...env}
    })
    const out = [], err = []
    let size = 0, finished = false

    const finish = (error, result) => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        error ? reject(error) : resolve(result)
    }
    const timer = setTimeout(() => {
        child.kill()
        finish(new Error(`${cmd} ${args[0]}: timeout`))
    }, timeout)

    child.stdout.on('data', chunk => {
        size += chunk.length
        if (size > MAX_OUTPUT) {
            child.kill()
            finish(new Error(`${cmd} ${args[0]}: output too large`))
            return
        }
        out.push(chunk)
    })
    child.stderr.on('data', chunk => err.push(chunk))
    child.on('error', e => finish(e.code === 'ENOENT' ? new Error(`${cmd} is not installed`) : e))
    child.on('close', code => {
        const stdout = Buffer.concat(out)
        if (okCodes.indexOf(code) >= 0) {
            finish(null, stdout)
        } else {
            const message = Buffer.concat(err).toString('utf8').trim() || stdout.toString('utf8').trim() || `${cmd} ${args[0]} failed (${code})`
            finish(new Error(mask(message)))
        }
    })
    if (input !== undefined) {
        child.stdin.on('error', () => {})
        child.stdin.end(input)
    } else {
        child.stdin.end()
    }
})

/**
 * git in cwd. options.config: extra "-c" settings (e.g. the credential helper of ./vcs/credentials.mjs).
 * safe.directory: git refuses to work in a repo owned by another user ("dubious ownership"),
 * e.g. api runs as root. core.fsmonitor=false: a hook program configured in the repository never runs
 * (git status runs automatically, e.g. when the window gets the focus)
 */
export const runGit = (cwd, args, {config, ...options} = {}) =>
    runTool('git', cwd, ['-c', `safe.directory=${cwd}`, '-c', 'core.fsmonitor=false',
        ...(config || []).flatMap(c => ['-c', c]), ...args], options)

/** stdout as trimmed text */
export const git = (cwd, args, options) => runGit(cwd, args, options).then(buffer => buffer.toString('utf8').trim())

export const COMMIT_FORMAT = '%H%x1f%h%x1f%cI%x1f%an%x1f%s'
export const parseCommits = out => out ? out.split('\n').map(line => {
    const [hash, shortHash, date, author, subject] = line.split('\x1f')
    return {hash, shortHash, date, author, subject}
}) : []
