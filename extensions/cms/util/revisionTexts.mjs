import {diffLines} from '../../../client/util/lineDiff.mjs'

/*
 * Text changes between two versions of a template (pure functions, see test/unit/revisionTexts.test.js).
 *
 * The texts are aligned in document order (line diff). Comparing them by their path in the template was wrong as
 * soon as an element was inserted: every following sibling moved to the next path and looked renamed
 * ("Close" -> "Create certificate" although only a new button was added before it).
 */

// share of the characters that are equal at the start and the end
const similarity = (a, b) => {
    const min = Math.min(a.length, b.length), max = Math.max(a.length, b.length)
    if (!max) return 1
    let start = 0
    while (start < min && a[start] === b[start]) start++
    let end = 0
    while (end < min - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++
    return (start + end) / max
}

const MIN_SIMILARITY = 0.4

/**
 * a, b: texts in document order (without line breaks)
 * @returns {changes: [{from, to}], moved} from is missing for a new text, to is missing for a removed one.
 *          moved: at least one text is only at another place
 */
export const diffTexts = (a, b) => {
    const ops = a.length || b.length ? diffLines(a.length ? a.join('\n') : null, b.length ? b.join('\n') : null) : []

    // a text that was removed here and added there was moved
    const added = new Map()
    ops.forEach(op => op.type === 'add' && added.set(op.text, (added.get(op.text) || 0) + 1))
    const movedAway = new Map()
    let moved = false
    ops.forEach(op => {
        if (op.type === 'del' && added.get(op.text)) {
            added.set(op.text, added.get(op.text) - 1)
            movedAway.set(op.text, (movedAway.get(op.text) || 0) + 1)
            moved = true
        }
    })
    const movedTo = new Map(movedAway)
    const take = (map, text) => {
        const count = map.get(text)
        if (!count) return false
        map.set(text, count - 1)
        return true
    }

    const changes = []
    let dels = [], adds = []
    const flush = () => {
        if (dels.length && dels.length === adds.length) {
            // the same number of texts at the same place: replaced one by one
            dels.forEach((from, i) => changes.push({from, to: adds[i]}))
        } else {
            let next = 0
            dels.forEach(from => {
                let match = -1
                for (let i = next; i < adds.length && match < 0; i++) {
                    if (similarity(from, adds[i]) >= MIN_SIMILARITY) match = i
                }
                if (match < 0) {
                    changes.push({from})
                    return
                }
                for (; next < match; next++) changes.push({to: adds[next]})
                changes.push({from, to: adds[match]})
                next = match + 1
            })
            for (; next < adds.length; next++) changes.push({to: adds[next]})
        }
        dels = []
        adds = []
    }
    ops.forEach(op => {
        if (op.type === 'same') {
            flush()
        } else if (op.type === 'del') {
            if (!take(movedAway, op.text)) dels.push(op.text)
        } else if (!take(movedTo, op.text)) {
            adds.push(op.text)
        }
    })
    flush()
    return {changes, moved}
}
