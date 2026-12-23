import crypto from 'crypto'

const PASSWORD_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789@#$'
const PASSWORD_LENGTH = 8

export const generatePassword = () => {
    let pass = ''

    for (let i = 0; i < PASSWORD_LENGTH; i++) {
        pass += PASSWORD_CHARS.charAt(crypto.randomInt(PASSWORD_CHARS.length))
    }
    return pass
}
