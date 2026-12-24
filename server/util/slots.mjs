// At most max jobs at the same time, the others wait in the order they came in (no limit for the
// waiting ones, they need hardly any memory). Every acquire needs exactly one release.
export const createSlots = (max) => {
    let active = 0
    const queue = []
    return {
        acquire: () => {
            if (active < max) {
                active++
                return Promise.resolve()
            }
            return new Promise(resolve => queue.push(resolve))
        },
        release: () => {
            const next = queue.shift()
            if (next) {
                next() // hand the slot over, active stays the same
            } else {
                active--
            }
        }
    }
}
