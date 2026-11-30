/**
 * Runs git without a shell: every argument is passed as is (no quoting, no command injection).
 * Used by the system update (api/util/systemUpdate.mjs) and the git panel of the file browser (api/resolver/git.mjs).
 */
import {spawn} from 'child_process'

const MAX_OUTPUT = 20 * 1024 * 1024

/**
 * cwd: working directory (repository)
 * args: git arguments
 * input: written to stdin (e.g. commit message with -F -)
 * resolves with stdout (not trimmed), rejects with the stderr text as message
 */
export const runGit = (cwd, args, {input, timeout = 60000} = {}) => new Promise((resolve, reject) => {
    // safe.directory: git refuses to work in a repo owned by another user ("dubious ownership"), e.g. api runs as root
    // GIT_TERMINAL_PROMPT=0: push / pull without credentials fail instead of waiting for input forever
    const child = spawn('git', ['-c', `safe.directory=${cwd}`, ...args], {
        cwd,
        env: {...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C'}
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
        finish(new Error(`git ${args[0]}: timeout`))
    }, timeout)

    child.stdout.on('data', chunk => {
        size += chunk.length
        if (size > MAX_OUTPUT) {
            child.kill()
            finish(new Error(`git ${args[0]}: output too large`))
            return
        }
        out.push(chunk)
    })
    child.stderr.on('data', chunk => err.push(chunk))
    child.on('error', e => finish(e))
    child.on('close', code => {
        const stdout = Buffer.concat(out)
        if (code === 0) {
            finish(null, stdout)
        } else {
            const message = Buffer.concat(err).toString('utf8').trim() || stdout.toString('utf8').trim() || `git ${args[0]} failed (${code})`
            finish(new Error(message))
        }
    })
    if (input !== undefined) {
        child.stdin.on('error', () => {})
        child.stdin.end(input)
    } else {
        child.stdin.end()
    }
})

/** stdout as trimmed text */
export const git = (cwd, args, options) => runGit(cwd, args, options).then(buffer => buffer.toString('utf8').trim())

export const COMMIT_FORMAT = '%H%x1f%h%x1f%cI%x1f%an%x1f%s'
export const parseCommits = out => out ? out.split('\n').map(line => {
    const [hash, shortHash, date, author, subject] = line.split('\x1f')
    return {hash, shortHash, date, author, subject}
}) : []
