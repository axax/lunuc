// Only used by the cms editor. Not part of json.mjs: that module is in the main bundle

export const findSegmentByKeyOrPath = ({json, key, path}) => {

    let firstOfPath
    if (path) {
        if (path.indexOf('.') < 0) {
            firstOfPath = path
        } else {
            firstOfPath = path.substring(0, path.indexOf('.'))

        }
    }
    let segment, index = -1
    for (let i = 0; i < json.length; i++) {
        const subJson = json[i]
        if(!subJson){
            continue
        }
        if (key) {
            if (subJson.key === key) {
                index = i
                segment = subJson
                break
            }
        } else if (subJson[firstOfPath]) {
            index = i
            segment = subJson
            break
        }
    }
    return {segment, index}
}

/*
0.1.0.1
0.0.0.10
0.0.0.9
0.0.0.8
--> 0.1.0.1, 0.0.0.10, 0.0.0.9, 0.0.0.8
 */
const parsePart = (part) => {
    const num = Number(part)
    return isNaN(num) ? 0 : num
}
export const sortJsonKeysDesc = (keys) => {
    return keys.sort((a, b) => {
        const aParts = a.split('.').map(parsePart)
        const bParts = b.split('.').map(parsePart)

        const len = Math.max(aParts.length, bParts.length)
        for (let i = 0; i < len; i++) {
            const diff = (bParts[i] || 0) - (aParts[i] || 0) // descending
            if (diff !== 0) return diff
        }
        return 0
    })
}
