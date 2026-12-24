/*
 Options of the url (?transcode={…}) that everybody may use, with their allowed values. They become arguments
 of ffmpeg (transcodeVideo.mjs), and other arguments (videoFilters, custom, inputOptions, …) can read and write
 files of the server: every option that is not listed here is only for administrators.
 */
// in pixels: a conversion to 4k needs 1.6 to 3.3 GB of memory, to full hd at most 0.9 GB
const MAX_VIDEO_SIDE = 1920, MAX_FRAME_SIDE = 8192

const number = (min, max) => value => /^\d+(\.\d+)?$/.test(value) && value >= min && value <= max
const oneOf = (...values) => value => values.includes(value)
const boolean = value => typeof value === 'boolean'
const bitrate = value => /^\d{1,5}k?$/.test(value)
// 1280x720, 1280x? or ?x720 (? = keeps the aspect ratio)
const size = max => value => {
    const sides = /^(\d+|\?)x(\d+|\?)$/.exec(value)?.slice(1)
    return !!sides && sides.some(side => side !== '?') && sides.every(side => side === '?' || (side > 0 && side <= max))
}
// seconds, 50% or 00:01:30.5
const time = value => /^(\d+(\.\d+)?%?|(\d{1,2}:){1,2}\d{1,2}(\.\d+)?)$/.test(value)

const PUBLIC_OPTIONS = {
    noAudio: boolean,
    hvc1: boolean,
    keep: boolean,
    nostream: boolean,
    crf: number(0, 99),
    fps: number(1, 120),
    size: size(MAX_VIDEO_SIDE),
    speed: number(0.5, 4),
    duration: number(0, 86400),
    videoBitrate: bitrate,
    audioBitrate: bitrate,
    audioQuality: number(0, 10),
    audioVolume: number(0, 1000),
    preset: oneOf('ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow'),
    codec: oneOf('libx264', 'libx265'),
    format: oneOf('mp4'),
    screenshot: {time, size: size(MAX_FRAME_SIDE), quality: number(1, 100)}
}

// the extension decides the format ffmpeg writes a frame in
const FRAME_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp']

const areAllowed = (options, checks) => Object.keys(options).every(key => {
    const check = Object.hasOwn(checks, key) && checks[key],
        value = options[key]
    if (typeof check === 'function') {
        return typeof value !== 'object' && check(value)
    }
    return !!check && value?.constructor === Object && areAllowed(value, check)
})

// frameExt: extension of the image file, only used for a screenshot
export const isPublicTranscode = (options, frameExt) => areAllowed(options, PUBLIC_OPTIONS) &&
    (!options.screenshot || FRAME_EXTENSIONS.includes(frameExt))
