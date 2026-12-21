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
