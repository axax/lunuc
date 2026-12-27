import {Change, diff} from '@codemirror/merge'

// CodeMirror compares character by character and gives up on bigger documents: if there are more than
// about 16'000 characters between the first and the last change, everything in between is marked as changed.
// So find the changed lines first (like git does) and only compare the characters within those lines.

// one character per distinct line, below the surrogate range
const MAX_DISTINCT_LINES = 0xD800
const LINE_CONFIG = {scanLimit: 5000, timeout: 500}
const CHAR_CONFIG = {scanLimit: 500}

// ids: line -> id (shared by both documents), returns null if there are too many distinct lines
const encodeLines = (text, ids) => {
    const starts = [0], codes = []
    let from = 0
    while (from < text.length) {
        const to = text.indexOf('\n', from) + 1 || text.length
        const line = text.slice(from, to)
        let id = ids.get(line)
        if (id === undefined) {
            id = ids.size
            if (id >= MAX_DISTINCT_LINES) {
                return null
            }
            ids.set(line, id)
        }
        codes.push(String.fromCharCode(id))
        starts.push(to)
        from = to
    }
    return {code: codes.join(''), starts}
}

const lineDiff = (a, b) => {
    const ids = new Map()
    const linesA = encodeLines(a, ids), linesB = linesA && encodeLines(b, ids)
    if (!linesB) {
        return diff(a, b, CHAR_CONFIG)
    }
    const changes = []
    diff(linesA.code, linesB.code, LINE_CONFIG).forEach(lines => {
        const fromA = linesA.starts[lines.fromA], fromB = linesB.starts[lines.fromB]
        diff(a.slice(fromA, linesA.starts[lines.toA]), b.slice(fromB, linesB.starts[lines.toB]), CHAR_CONFIG)
            .forEach(c => changes.push(new Change(c.fromA + fromA, c.toA + fromA, c.fromB + fromB, c.toB + fromB)))
    })
    return changes
}

// diffConfig of MergeView and unifiedMergeView
export const lineDiffConfig = {override: lineDiff}
