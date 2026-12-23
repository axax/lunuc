import {getAttachments, getMailStatus} from '../../extensions/mailtracking/util/mailStatus.mjs'

describe('status of a tracked mail', () => {

    test('accepted, response as json string or object', () => {
        const response = {accepted: ['a@x.ch'], rejected: [], response: '250 OK'}
        expect(getMailStatus(response).state).toBe('accepted')
        expect(getMailStatus(JSON.stringify(response)).state).toBe('accepted')
        expect(getMailStatus({response: '250 OK'}).state).toBe('accepted')
    })

    test('partly rejected with the reason per recipient', () => {
        const status = getMailStatus({
            accepted: ['a@x.ch'], rejected: ['b@x.ch'],
            rejectedErrors: [{recipient: 'b@x.ch', response: '550 unknown user'}], response: '250 OK'
        })
        expect(status.state).toBe('partial')
        expect(status.rejected).toEqual([{address: 'b@x.ch', reason: '550 unknown user'}])
    })

    test('failed, also in the format of older entries', () => {
        expect(getMailStatus({error: 'connect ECONNREFUSED', code: 'ECONNECTION'})).toMatchObject({state: 'failed', message: 'connect ECONNREFUSED'})
        expect(getMailStatus({code: 'EAUTH', response: '535 auth failed', responseCode: 535})).toMatchObject({state: 'failed', code: 535})
    })

    test('unknown without a usable response', () => {
        [null, undefined, '', 'abc', '{}', {}].forEach(response => expect(getMailStatus(response).state).toBe('unknown'))
    })

    test('attachments without stored content are marked', () => {
        const list = getAttachments('[{"filename":"a.pdf","size":5,"contentOmitted":true},{"filename":"b","content":"@FILE:1"},{"path":"/c.png"},null]')
        expect(list.map(a => [a.filename, a.missing])).toEqual([['a.pdf', true], ['b', true], ['/c.png', false]])
        expect(getAttachments(null)).toEqual([])
    })
})
