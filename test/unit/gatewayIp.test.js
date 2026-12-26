import network from 'network'
import {getGatewayIp, getKnownGatewayIp} from '../../util/gatewayIp.mjs'

// the tests build on each other: the module keeps the last known ip
describe('public ip of the server', () => {

    const HOUR = 3600000
    let now, answers, timers, originalLookup

    // answer of the external service for the oldest open lookup
    const answer = async (error, ip) => {
        answers.shift()(error, ip)
        await new Promise(resolve => setImmediate(resolve))
    }

    beforeAll(() => {
        now = 1000000
        answers = []
        originalLookup = network.get_public_ip
    })

    beforeEach(() => {
        network.get_public_ip = jest.fn(cb => answers.push(cb))
        jest.spyOn(Date, 'now').mockImplementation(() => now)
        jest.spyOn(console, 'warn').mockImplementation(() => {})
        timers = jest.spyOn(global, 'setTimeout').mockImplementation(() => 0)
    })

    afterEach(() => {
        jest.restoreAllMocks()
    })

    afterAll(() => {
        network.get_public_ip = originalLookup
    })

    it('a page does not wait for the lookup, others do', async () => {
        expect(getKnownGatewayIp()).toBe('127.0.0.1')
        expect(getKnownGatewayIp()).toBe('127.0.0.1')
        const waiting = getGatewayIp()
        // one lookup for all
        expect(network.get_public_ip).toHaveBeenCalledTimes(1)

        await answer(null, '203.0.113.5')
        expect(await waiting).toBe('203.0.113.5')
        expect(getKnownGatewayIp()).toBe('203.0.113.5')
        expect(await getGatewayIp()).toBe('203.0.113.5')
        expect(network.get_public_ip).toHaveBeenCalledTimes(1)
    })

    it('an old ip is renewed in the background', async () => {
        now += HOUR
        expect(getKnownGatewayIp()).toBe('203.0.113.5')
        expect(network.get_public_ip).toHaveBeenCalledTimes(1)
        await answer(null, '203.0.113.6')
        expect(getKnownGatewayIp()).toBe('203.0.113.6')
    })

    it('a failed lookup keeps the last ip and is repeated after 30 seconds', async () => {
        now += HOUR
        getKnownGatewayIp()
        await answer(new Error('Unable to fetch IP address.'))
        expect(getKnownGatewayIp()).toBe('203.0.113.6')
        expect(await getGatewayIp()).toBe('203.0.113.6')
        expect(network.get_public_ip).toHaveBeenCalledTimes(1)

        now += 30000
        expect(getKnownGatewayIp()).toBe('203.0.113.6')
        expect(network.get_public_ip).toHaveBeenCalledTimes(2)
        await answer(null, '203.0.113.6')
    })

    it('a service that never answers does not block the next lookup', async () => {
        now += HOUR
        const waiting = getGatewayIp()
        const [timeout, ms] = timers.mock.calls[0]
        expect(ms).toBe(60000)
        timeout()
        expect(await waiting).toBe('203.0.113.6')
        answers = []

        now += 30000
        getKnownGatewayIp()
        expect(network.get_public_ip).toHaveBeenCalledTimes(2)
        await answer(null, '203.0.113.7')
        expect(getKnownGatewayIp()).toBe('203.0.113.7')
    })

    it('forced: always looked up', async () => {
        const waiting = getGatewayIp(true)
        expect(network.get_public_ip).toHaveBeenCalledTimes(1)
        await answer(null, '203.0.113.8')
        expect(await waiting).toBe('203.0.113.8')
    })
})
