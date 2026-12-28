/*
 * Fields of a group (groupOptions, e.g. the slides of a slider) with storeIn: 'otherField' are stored inside of the
 * media value of that field instead of next to it, e.g. the poster of a video: {image: [{_id, mimeType, poster: {...}}]}.
 * Existing elements keep a copy of their template in the page. It only passes the media value on, so a new
 * property next to it would never arrive there.
 */
const firstItem = value => Array.isArray(value) ? value[0] : value

const isMedia = value => !!value && value.constructor === Object

export const readStoredIn = (groupValue, option, prop) => {
    const media = firstItem(groupValue && groupValue[option.storeIn])
    return isMedia(media) ? media[prop] : undefined
}

/* moves the values of all fields with storeIn into their media value (new objects, the form values are not changed) */
export const writeStoredIn = (groupData, options) => {
    Object.keys(options).forEach(prop => {
        const target = options[prop] && options[prop].storeIn
        if (!target || !groupData || !Object.prototype.hasOwnProperty.call(groupData, prop)) {
            return
        }
        const value = firstItem(groupData[prop]), media = firstItem(groupData[target])
        delete groupData[prop]
        if (!isMedia(media)) {
            return
        }
        const newMedia = Object.assign({}, media)
        // e.g. a poster only belongs to a video: not kept when the video was replaced by an image
        const mimeType = options[prop].showIfMedia && options[prop].showIfMedia.mimeType
        if (isMedia(value) && (!mimeType || (media.mimeType || '').startsWith(mimeType))) {
            newMedia[prop] = value
        } else {
            delete newMedia[prop]
        }
        groupData[target] = Array.isArray(groupData[target]) ? [newMedia].concat(groupData[target].slice(1)) : newMedia
    })
    return groupData
}
