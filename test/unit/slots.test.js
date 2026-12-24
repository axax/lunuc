import {createSlots} from '../../server/util/slots.mjs'

describe('slots', () => {

    it('runs at most max jobs at the same time, the others in the order they came in', async () => {
        const slots = createSlots(2), started = []
        let active = 0, maxActive = 0
        const job = async (i) => {
            await slots.acquire()
            started.push(i)
            maxActive = Math.max(maxActive, ++active)
            await new Promise(resolve => setTimeout(resolve, 5))
            active--
            slots.release()
        }
        await Promise.all([0, 1, 2, 3, 4, 5].map(job))

        expect(maxActive).toBe(2)
        expect(started).toEqual([0, 1, 2, 3, 4, 5])
    })

    it('all slots are free again afterwards', async () => {
        const slots = createSlots(1)
        for (let i = 0; i < 3; i++) {
            await slots.acquire()
            slots.release()
        }
        await slots.acquire()

        let second = false
        slots.acquire().then(() => {
            second = true
        })
        await Promise.resolve()
        expect(second).toBe(false)

        slots.release()
        await Promise.resolve()
        expect(second).toBe(true)
    })
})
