import {generatePassword} from '../../util/password.mjs'

describe('generatePassword', () => {
    const passwords = Array.from({length: 5000}, () => generatePassword())

    test('always has 8 valid characters', () => {
        expect(passwords.filter(password => !/^[A-Za-z0-9@#$]{8}$/.test(password))).toEqual([])
    })

    test('uses every character, also the first and the last one', () => {
        expect(new Set(passwords.join('')).size).toBe(65)
    })
})
