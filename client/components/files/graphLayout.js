/*
 * Lanes of the history graph (like SourceTree / git log --graph). commits: newest first, topological
 * order, each with hash and parents. Per row: the lane of the commit (col) and the lines to draw:
 *  - before / after: hash expected in each lane above / below the node (null = free lane)
 *  - parentLanes: lanes of the parents below the node (first parent first)
 * A lane keeps its color while it follows the first parents (one branch = one color).
 */

export const LANE_COLORS = ['#3a8fd1', '#e0883c', '#c0504d', '#3f9f5f', '#8b62d9', '#d1a12e', '#2aa3a3', '#c7508f', '#7d8c3a', '#5b6fd6']

const freeLane = (lanes) => {
    const index = lanes.indexOf(null)
    if (index >= 0) return index
    lanes.push(null)
    return lanes.length - 1
}

export const layoutGraph = (commits) => {
    const lanes = [], colors = []
    let nextColor = 0, maxLanes = 1
    const rows = commits.map(commit => {
        let col = lanes.indexOf(commit.hash)
        if (col < 0) {
            // head of a branch (no child in the list yet): new lane
            col = freeLane(lanes)
            colors[col] = nextColor++
        }
        const before = lanes.slice(), beforeColors = colors.slice()
        const color = colors[col]

        // every lane waiting for this commit ends in its node (lines of merged children)
        for (let i = 0; i < lanes.length; i++) {
            if (lanes[i] === commit.hash) lanes[i] = null
        }

        const parentLanes = []
        commit.parents.forEach((parent, index) => {
            const existing = lanes.indexOf(parent)
            if (existing >= 0) {
                // parent already expected by another line: join it
                parentLanes.push(existing)
            } else if (index === 0) {
                // first parent continues the line of the commit (same color)
                lanes[col] = parent
                colors[col] = color
                parentLanes.push(col)
            } else {
                // further parents (merge): a new line
                const lane = freeLane(lanes)
                lanes[lane] = parent
                colors[lane] = nextColor++
                parentLanes.push(lane)
            }
        })
        while (lanes.length && lanes[lanes.length - 1] === null) {
            lanes.pop()
        }
        const after = lanes.slice(), afterColors = colors.slice(0, lanes.length)
        maxLanes = Math.max(maxLanes, before.length, after.length, col + 1)
        return {hash: commit.hash, col, color, before, beforeColors, after, afterColors, parentLanes}
    })
    return {rows, maxLanes}
}

export const laneColor = (index) => LANE_COLORS[(index || 0) % LANE_COLORS.length]
