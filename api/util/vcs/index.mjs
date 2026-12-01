/*
 * Version control layer of the file browser: one adapter per system with the same functions
 * (status, fileAt, commit, discard, graph, ...). Used by api/resolver/git.mjs and api/resolver/files.mjs.
 */
import path from 'path'
import {promises as fs} from 'fs'
import gitVcs from './git.mjs'
import hgVcs from './hg.mjs'

const ADAPTERS = {git: gitVcs, hg: hgVcs}

// type of the repository whose root is the folder (git first), null if none
export const detectVcs = async (root) => {
    for (const [type, marker] of [['git', '.git'], ['hg', '.hg']]) {
        if (await fs.access(path.join(root, marker)).then(() => true, () => false)) return type
    }
    return null
}

export const getVcs = (type) => {
    const adapter = ADAPTERS[type]
    if (!adapter) {
        throw new Error('Not a repository')
    }
    return adapter
}
