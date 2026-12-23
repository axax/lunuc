/**
 * One line in the terminal that shows what the cli is doing right now ("⠹ Dateien speichern 812/1677 · 6 s").
 * It is rewritten in place and removed at the end. Only in a terminal: with --json, in a pipe or for an AI
 * agent nothing is written.
 */
const FRAMES = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'
const INTERVAL_MS = 100

export const noProgress = {enabled: false, step() {}, detail() {}, end() {}}

export const createProgress = ({stream = process.stderr, enabled = !!stream.isTTY} = {}) => {
    if (!enabled) return noProgress
    let timer = null, text = '', detail = '', start = 0, drawn = 0, frame = 0

    const draw = () => {
        drawn = Date.now()
        const seconds = Math.floor((drawn - start) / 1000)
        const line = `${FRAMES[frame++ % FRAMES.length]} ${text}${detail ? ' ' + detail : ' …'}${seconds ? ` · ${seconds} s` : ''}`
        stream.write('\r\x1b[K' + line.slice(0, (stream.columns || 80) - 1))
    }

    return {
        enabled: true,
        // a new step, the seconds start again
        step(value) {
            text = value
            detail = ''
            start = Date.now()
            draw()
            if (!timer) {
                timer = setInterval(draw, INTERVAL_MS)
                timer.unref()
            }
        },
        // e.g. "812/1677"; draws itself, the timer does not run during synchronous work
        detail(value) {
            detail = value
            if (Date.now() - drawn >= INTERVAL_MS) draw()
        },
        end() {
            if (!timer) return
            clearInterval(timer)
            timer = null
            stream.write('\r\x1b[K')
        }
    }
}
