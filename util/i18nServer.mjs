import apiTranslations from '../api/translations/translations.mjs'
import config from '../gensrc/config.mjs'

const {DEFAULT_LANGUAGE} = config
export const translations = {}

export const _t = function (key, lang=DEFAULT_LANGUAGE, replacements) {
    // missing language or key (e.g. "fr" while only de/en exist): default language, then english,
    // and only then the key itself - users should never see a raw key
    let str = translations[lang]?.[key] || translations[DEFAULT_LANGUAGE]?.[key] || translations.en?.[key]
    if (str) {
        if (replacements) {
            str = str.replace(/%(\w+)%/g, (all, k) => {
                return replacements[k] !== undefined ? replacements[k] : all
            })
        }
    } else {
        str = key
    }

    return str
}

export const registerTrs = (trans) => {
    Object.keys(trans).forEach(lang =>{
        translations[lang] = {...translations[lang],...trans[lang]}
    })
}
registerTrs(apiTranslations)
