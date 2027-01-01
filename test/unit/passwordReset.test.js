/*
 * The link with the reset token must only lead to a host of this installation, also if the host header of the
 * request is forged (password reset poisoning).
 */
import assert from 'node:assert'
import os from 'os'
import {ObjectId} from 'mongodb'
import Cache from '../../util/cache.mjs'
import Hook from '../../util/hook.cjs'
import {isOwnAddress, isOwnHost} from '../../util/networkGuard.mjs'
import {userResolver} from '../../api/resolver/user.mjs'

// hostrules/lunuc.com.json is part of the repository
const OWN_HOST = 'www.lunuc.com'
const FOREIGN_IP = '203.0.113.7'
const ownIp = Object.values(os.networkInterfaces()).flat().find(a => a.family === 'IPv4').address

describe('password reset link', () => {

    let updates, urls, requests = 0
    const user = {_id: new ObjectId(), email: 'victim@example.com', role: new ObjectId()}
    const db = {
        collection: name => ({
            findOne: async () => name === 'User' ? user : null,
            find: () => ({toArray: async () => name === 'KeyValueGlobal' ? [{key: 'MailSettings', value: {}}] : []}),
            updateOne: async (q, update) => { updates.push(update) }
        })
    }
    const previousHooks = Hook.hooks['cmsTemplateRenderer']

    beforeEach(() => {
        Cache.clearAll()
        updates = []
        urls = []
        // takes the link from the values of the template, no mail is sent after the error
        Hook.hooks['cmsTemplateRenderer'] = [{
            callback: async ({body}) => {
                urls.push(JSON.parse(body).url)
                throw new Error('stop')
            }
        }]
    })
    afterAll(() => {
        Hook.hooks['cmsTemplateRenderer'] = previousHooks
    })

    // an other user and address each time because of the rate limit
    const forgotPassword = (host, url) => {
        requests++
        return userResolver(db).Query.forgotPassword({username: 'victim' + requests, url}, {
            context: {lang: 'en'}, isHttps: true, headers: {host}, socket: {remoteAddress: '198.51.100.' + requests}
        })
    }

    it('refuses a foreign ip or domain before a token is created', async () => {
        for (const host of [FOREIGN_IP, 'evil.example.com', 'evil.lunuc.com']) {
            for (const url of [undefined, '/reset', `https://${host}/reset`, `https://${OWN_HOST}/reset`]) {
                await assert.rejects(forgotPassword(host, url), /not possible on this host/, `${host} ${url}`)
            }
        }
        assert.strictEqual(updates.length, 0)
        assert.strictEqual(urls.length, 0)
    })

    it('links to the own host', async () => {
        for (const [host, url, expected] of [
            [OWN_HOST, `https://${OWN_HOST}/reset?a=1`, `https://${OWN_HOST}/reset?a=1&token=`],
            [OWN_HOST, '/reset', `https://${OWN_HOST}/reset?token=`],
            [OWN_HOST, undefined, `https://${OWN_HOST}/admin/login?token=`],
            [ownIp, '/reset', `https://${ownIp}/reset?token=`],
            ['localhost', 'http://localhost:8080/reset', 'http://localhost:8080/reset?token=']
        ]) {
            urls = []
            await forgotPassword(host, url)
            assert.strictEqual(urls.length, 1)
            assert.ok(urls[0].startsWith(expected), urls[0])
        }
    })

    it('ignores a link to a foreign host', async () => {
        for (const url of ['https://evil.example.com/reset', '//evil.example.com', `https://${FOREIGN_IP}/`,
            `https://${OWN_HOST}@evil.example.com/`, 'https://evil.lunuc.com/', 'javascript:alert(1)']) {
            urls = []
            await forgotPassword(OWN_HOST, url)
            assert.ok(urls[0].startsWith(`https://${OWN_HOST}/admin/login?token=`), `${url} -> ${urls[0]}`)
        }
    })

    it('knows the own hosts', () => {
        assert.strictEqual(isOwnHost(OWN_HOST), true)
        assert.strictEqual(isOwnHost('lunuc.com'), true)
        assert.strictEqual(isOwnHost('evil.lunuc.com'), false)
        assert.strictEqual(isOwnHost('general'), false)
        assert.strictEqual(isOwnAddress(ownIp), true)
        assert.strictEqual(isOwnAddress(FOREIGN_IP), false)
        assert.strictEqual(isOwnAddress('localhost'), false)
    })
})
