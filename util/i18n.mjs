export const _t = function (key, replacements, defaultValue) {
    if(key && key.constructor === Object){
        // for {"de":"Title"}
        return key[_app_.lang] || key[_app_.config.DEFAULT_LANGUAGE] || ''
    }
    let str
    if (this && this.tr && this.tr[key]) {
        // local translations
        str = this.tr[key]
    } else {
        // global translations
        str = _app_.tr[key] || defaultValue || key
    }
    if (replacements) {
        str = str.replace(/%(\w+)%/g, (all, key) => {
            return replacements[key] !== undefined ? replacements[key] : all
        })
    }
    return str
}

const getUserLang = () => _app_.user && _app_.user.language ? _app_.user.language : _app_.lang

const addTrs = (trans, lang) => {
    if (trans[lang]) {
        Object.assign(_app_.tr, trans[lang])
    }
}

const hasRegisteredMap = {}
// client only: registered translations and the language they were registered in
const registered = []
export const registerTrs = (trans, registerId) => {
    if(registerId ){
        if(hasRegisteredMap[registerId]) {
            // only register once
            return
        }
        hasRegisteredMap[registerId] = true
    }
    const lang = getUserLang()
    if (!_app_.ssr) {
        registered.push({trans, lang})
    }
    addTrs(trans, lang)
}

// The admin chunk is loaded in parallel to the user data. If it is faster, its translations were
// registered in the language of the page: register them again in the language of the user
export const applyUserLanguage = (lang) => {
    registered.forEach(entry => {
        if (entry.lang !== lang) {
            entry.lang = lang
            addTrs(entry.trans, lang)
        }
    })
}
