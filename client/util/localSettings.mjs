// Settings of this browser (localStorage 'localSettings'), mirrored in _app_.localSettings.
// index.html fills _app_.localSettings in an inline script, index.min.html does not -
// so it is read lazily from localStorage here when it is missing.

const read = () => {
    if (!_app_.localSettings) {
        let ls = null
        try {
            ls = JSON.parse(localStorage.getItem('localSettings'))
        } catch (e) {
            // no storage (private mode) or invalid json
        }
        _app_.localSettings = ls && ls.constructor === Object ? ls : {}
    }
    return _app_.localSettings
}

export const getLocalSetting = (key) => read()[key]

export const setLocalSetting = (key, value) => {
    const ls = {...read(), [key]: value}
    _app_.localSettings = ls
    try {
        localStorage.setItem('localSettings', JSON.stringify(ls))
    } catch (e) {
        // storage full or not available - the setting only lasts until reload
    }
}
