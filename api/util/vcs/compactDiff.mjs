/*
 * Shortens a diff for the AI (commit message): the time to the first token grows with the length of the prompt.
 * sections: diff of one file each (see splitDiff). Deleted files are only named, the rest shares maxLength:
 * small diffs stay complete, what they don't use is left for the big ones, so every file is represented.
 */
const MAX_SECTIONS = 100

// lines of a file start with " ", "+" or "-": "diff " at the start of a line is always a new file
export const splitDiff = (text) => text ? text.split(/^(?=diff )/m) : []

const cut = (section, length) => {
    if (section.length <= length) return section
    // at least the line with the name, always whole lines
    const end = Math.max(section.lastIndexOf('\n', length), section.indexOf('\n'))
    return end < 0 ? section : section.substring(0, end) + '\n... (shortened)'
}

const withoutNoise = (section) => {
    const hunk = section.search(/^@@ /m)
    const head = (hunk < 0 ? section : section.substring(0, hunk)).replace(/^index .*\n?/m, '')
    if (/^deleted file mode/m.test(head)) {
        return head.split('\n', 1)[0] + '\n(file deleted)'
    }
    return (hunk < 0 ? head : head + section.substring(hunk)).trimEnd()
}

export const compactDiff = (sections, maxLength) => {
    const result = sections.slice(0, MAX_SECTIONS).map(withoutNoise)
    let left = maxLength
    result.map((s, i) => i).sort((a, b) => result[a].length - result[b].length).forEach((index, i, order) => {
        result[index] = cut(result[index], Math.floor(Math.max(left, 0) / (order.length - i)))
        left -= result[index].length
    })
    if (sections.length > MAX_SECTIONS) {
        result.push(`... and ${sections.length - MAX_SECTIONS} more files`)
    }
    return result.join('\n')
}
