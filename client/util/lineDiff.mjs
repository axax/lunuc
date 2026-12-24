/*
 Line diff (Myers, O((N+M)·D)) for the admin, e.g. the conflicts of /admin/staging.
 No dependency: the admin chunk stays small. Equal lines at the start and the end are cut off first, so the
 usual case (a few changed lines in a long template) costs almost nothing.
*/

// max. edit distance that is computed exactly - beyond that the middle part is shown as removed + added
const MAX_D = 1000

/**
 * @returns [{type: 'same' | 'del' | 'add', text}] one entry per line (a: old, b: new)
 */
export const diffLines = (a, b) => {
    const A = a === null || a === undefined ? [] : String(a).split('\n')
    const B = b === null || b === undefined ? [] : String(b).split('\n')
    let start = 0
    while (start < A.length && start < B.length && A[start] === B[start]) start++
    let endA = A.length, endB = B.length
    while (endA > start && endB > start && A[endA - 1] === B[endB - 1]) {
        endA--
        endB--
    }
    const result = []
    for (let i = 0; i < start; i++) result.push({type: 'same', text: A[i]})
    myers(A.slice(start, endA), B.slice(start, endB)).forEach(op => result.push(op))
    for (let i = endA; i < A.length; i++) result.push({type: 'same', text: A[i]})
    return result
}

const myers = (A, B) => {
    const N = A.length, M = B.length
    if (!N) return B.map(text => ({type: 'add', text}))
    if (!M) return A.map(text => ({type: 'del', text}))
    const max = Math.min(N + M, MAX_D)
    const offset = max
    let v = new Int32Array(2 * max + 2)
    const trace = []
    for (let d = 0; d <= max; d++) {
        trace.push(new Int32Array(v))
        for (let k = -d; k <= d; k += 2) {
            let x
            if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
                x = v[offset + k + 1]
            } else {
                x = v[offset + k - 1] + 1
            }
            let y = x - k
            while (x < N && y < M && A[x] === B[y]) {
                x++
                y++
            }
            v[offset + k] = x
            if (x >= N && y >= M) {
                return backtrack(trace, v, A, B, offset, d)
            }
        }
    }
    // too different: everything removed, everything added
    return [...A.map(text => ({type: 'del', text})), ...B.map(text => ({type: 'add', text}))]
}

const backtrack = (trace, last, A, B, offset, D) => {
    const ops = []
    let x = A.length, y = B.length
    for (let d = D; d > 0; d--) {
        const v = trace[d]
        const k = x - y
        const prevK = (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) ? k + 1 : k - 1
        const prevX = v[offset + prevK]
        const prevY = prevX - prevK
        while (x > prevX && y > prevY) {
            ops.push({type: 'same', text: A[x - 1]})
            x--
            y--
        }
        if (x === prevX) {
            ops.push({type: 'add', text: B[y - 1]})
            y--
        } else {
            ops.push({type: 'del', text: A[x - 1]})
            x--
        }
    }
    while (x > 0 && y > 0) {
        ops.push({type: 'same', text: A[x - 1]})
        x--
        y--
    }
    return ops.reverse()
}

/**
 * changed lines with some context, long equal parts collapsed
 * @returns [{type: 'same' | 'del' | 'add' | 'skip', text, count}] skip: count equal lines left out
 */
export const diffHunks = (ops, context = 3) => {
    const keep = []
    for (let i = 0; i < ops.length; i++) keep.push(false)
    ops.forEach((op, i) => {
        if (op.type !== 'same') {
            for (let j = Math.max(0, i - context); j <= Math.min(ops.length - 1, i + context); j++) keep[j] = true
        }
    })
    const result = []
    let skipped = 0
    ops.forEach((op, i) => {
        if (keep[i]) {
            if (skipped) result.push({type: 'skip', count: skipped})
            skipped = 0
            result.push(op)
        } else {
            skipped++
        }
    })
    if (skipped) result.push({type: 'skip', count: skipped})
    return result
}

// changes of a text against the base: [{start, end, lines}] - base lines [start, end) become lines
const hunksOf = (baseLines, ops) => {
    const hunks = []
    let i = 0, current = null
    const close = () => {
        if (current) hunks.push(current)
        current = null
    }
    ops.forEach(op => {
        if (op.type === 'same') {
            close()
            i++
        } else {
            if (!current) current = {start: i, end: i, lines: []}
            if (op.type === 'del') {
                i++
                current.end = i
            } else {
                current.lines.push(op.text)
            }
        }
    })
    close()
    return hunks
}

// base lines [start, end) with the hunks of one side applied
const applyHunks = (baseLines, hunks, start, end) => {
    const out = []
    let pos = start
    hunks.forEach(h => {
        out.push(...baseLines.slice(pos, h.start), ...h.lines)
        pos = h.end
    })
    out.push(...baseLines.slice(pos, end))
    return out
}

/**
 * three way merge of two changed versions (a, b) of a text in parts: what can be merged and what is in conflict
 * (both changed the same or neighbouring lines differently)
 * @param base null: unknown - every difference between a and b is a conflict
 * @returns [{lines} | {conflict: true, start, base, a, b}] lists of lines (base: null if unknown), start: line in the base
 */
export const mergeParts = (base, a, b) => {
    const parts = []
    if (base === null || base === undefined) {
        diffLines(a, b).forEach(op => {
            const last = parts[parts.length - 1], conflict = op.type !== 'same'
            const part = last && !!last.conflict === conflict ? last :
                conflict ? {conflict: true, start: 0, base: null, a: [], b: []} : {lines: []}
            if (part !== last) parts.push(part)
            ;(conflict ? (op.type === 'del' ? part.a : part.b) : part.lines).push(op.text)
        })
        return parts
    }
    const baseLines = String(base).split('\n')
    const all = [...hunksOf(baseLines, diffLines(base, a)).map(h => ({...h, side: 'a'})),
        ...hunksOf(baseLines, diffLines(base, b)).map(h => ({...h, side: 'b'}))].sort((x, y) => x.start - y.start || x.end - y.end)
    let pos = 0
    for (let i = 0; i < all.length;) {
        // overlapping or touching changes belong together
        const group = [all[i]], start = all[i].start
        let end = all[i].end
        for (i++; i < all.length && all[i].start <= end; i++) {
            group.push(all[i])
            end = Math.max(end, all[i].end)
        }
        if (start > pos) parts.push({lines: baseLines.slice(pos, start)})
        const hunksA = group.filter(h => h.side === 'a'), hunksB = group.filter(h => h.side === 'b')
        const linesA = applyHunks(baseLines, hunksA, start, end), linesB = applyHunks(baseLines, hunksB, start, end)
        if (!hunksB.length) parts.push({lines: linesA})
        else if (!hunksA.length || linesA.join('\n') === linesB.join('\n')) parts.push({lines: linesB})
        else parts.push({conflict: true, start, base: baseLines.slice(start, end), a: linesA, b: linesB})
        pos = end
    }
    if (pos < baseLines.length) parts.push({lines: baseLines.slice(pos)})
    return parts
}

const isJson = text => {
    const t = text.trim()
    if (t[0] !== '{' && t[0] !== '[') return false
    try {
        JSON.parse(t)
        return true
    } catch (e) {
        return false
    }
}
const pretty = text => typeof text === 'string' ? JSON.stringify(JSON.parse(text), null, 2) : text

/**
 * both texts in parts (mergeParts). Json (template, dataResolver) is split formatted, joinParts saves
 * it in the style of the version
 */
export const textParts = ({base, live, version}) => {
    const json = isJson(live) && isJson(version) && (typeof base !== 'string' || isJson(base))
    return {json, parts: json ? mergeParts(pretty(base), pretty(live), pretty(version)) : mergeParts(base, live, version)}
}

/** @param lines [[line]] of all parts, @returns the text, null: not valid json any more */
export const joinParts = (lines, json, version) => {
    const text = lines.flat().join('\n')
    if (!json) return text
    if (!isJson(text)) return null
    return version.indexOf('\n') < 0 ? JSON.stringify(JSON.parse(text)) : text
}
