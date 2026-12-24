import {execFileSync} from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import vcs from '../../api/util/vcs/git.mjs'

// a pushed commit that was amended locally (api/util/vcs/git.mjs findAmended, repairAmended)
describe('amend of a pushed commit', () => {
    let dir, root
    const git = (...args) => execFileSync('git', args, {cwd: root, encoding: 'utf8', stdio: 'pipe'}).trim()
    const write = (name, text) => fs.writeFileSync(path.join(root, name), text)
    const commit = (text, message, ...args) => {
        write('a.txt', text)
        git('commit', '-qam', message, ...args)
    }

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lunuc-git-'))
        root = path.join(dir, 'work')
        execFileSync('git', ['init', '-q', '--bare', '-b', 'master', path.join(dir, 'remote.git')])
        fs.mkdirSync(root)
        git('init', '-q', '-b', 'master')
        git('config', 'user.name', 'Tester')
        git('config', 'user.email', 'test@example.com')
        git('remote', 'add', 'origin', path.join(dir, 'remote.git'))
        write('a.txt', 'one\n')
        write('b.txt', 'b\n')
        git('add', '.')
        git('commit', '-qm', 'first')
        commit('two\n', 'second')
        git('push', '-qu', 'origin', 'master')
    })
    afterEach(() => fs.rmSync(dir, {recursive: true, force: true}))

    it('refuses to amend a pushed commit, but not a local one', async () => {
        write('a.txt', 'three\n')
        await expect(vcs.commit(root, {files: ['a.txt'], message: 'x', amend: true})).rejects.toThrow('pushed already')
        await vcs.commit(root, {files: ['a.txt'], message: 'local'})
        expect((await vcs.commit(root, {files: [], message: 'renamed', amend: true})).subject).toBe('renamed')
    })

    it('puts the local commits on top of the pushed one', async () => {
        const pushed = git('rev-parse', 'HEAD')
        commit('two\nthree\n', 'amended\n\n- body ü', '--amend')
        commit('two\nthree\nfour\n', 'third')
        const tree = git('rev-parse', 'HEAD^{tree}')
        // uncommitted changes stay
        write('b.txt', 'changed\n')
        await expect(vcs.pull(root)).rejects.toThrow('a pushed commit was amended locally')
        await expect(vcs.push(root)).rejects.toThrow('a pushed commit was amended locally')
        await vcs.repairAmended(root)
        expect(git('rev-parse', 'HEAD~2')).toBe(pushed)
        expect(git('rev-parse', 'HEAD^{tree}')).toBe(tree)
        expect(git('log', '-1', '--format=%an|%B', 'HEAD~1')).toBe('Tester|amended\n\n- body ü')
        expect(git('status', '--porcelain')).toBe('M b.txt')
        await vcs.push(root)
        expect(git('rev-parse', 'origin/master')).toBe(git('rev-parse', 'HEAD'))
    })

    it('leaves real conflicts and commits amended elsewhere alone', async () => {
        const other = path.join(dir, 'other')
        execFileSync('git', ['clone', '-q', path.join(dir, 'remote.git'), other])
        fs.writeFileSync(path.join(other, 'a.txt'), 'other\n')
        const env = {...process.env, GIT_AUTHOR_NAME: 'O', GIT_AUTHOR_EMAIL: 'o@example.com', GIT_COMMITTER_NAME: 'O', GIT_COMMITTER_EMAIL: 'o@example.com'}
        const run = (...args) => execFileSync('git', args, {cwd: other, env, stdio: 'pipe'})
        run('commit', '-qam', 'other')
        run('push', '-q')
        commit('mine\n', 'mine')
        const head = git('rev-parse', 'HEAD')
        await expect(vcs.pull(root)).rejects.toThrow('conflict with the remote changes')
        await expect(vcs.repairAmended(root)).rejects.toThrow('nothing was changed')
        // the remote has the newer version: it must not be reverted
        git('reset', '-q', '--hard', 'HEAD~1')
        run('reset', '-q', '--hard', 'HEAD~1')
        fs.writeFileSync(path.join(other, 'a.txt'), 'newer\n')
        run('commit', '-qa', '--amend', '-m', 'second')
        run('push', '-qf')
        git('fetch', '-q')
        await expect(vcs.repairAmended(root)).rejects.toThrow('nothing was changed')
        expect(git('rev-parse', 'HEAD')).not.toBe(head)
    })
})
