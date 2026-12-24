import {isPublicTranscode} from '../../server/util/transcodeOptions.mjs'

// what transcodeVideoOptions adds to the options of the url
const withDefaults = options => ({noAudio: false, crf: 22, keep: false, format: 'mp4', hvc1: false, audioBitrate: '160k', ...options})

describe('?transcode= options everybody may use', () => {

    it('allows the options of pages, players and posters', () => {
        for (const options of [
            {},
            {nostream: true, noAudio: true, fps: 25, size: '1600x?', crf: 22, keep: true},
            {audioQuality: 3, videoBitrate: 800, fps: 25, size: '720x?', crf: 28},
            {audioQuality: 9, videoBitrate: 400, fps: 18, size: '320x?', crf: 99},
            {videoBitrate: '2600k', preset: 'slow', codec: 'libx265', hvc1: true, speed: 1.5, audioVolume: '160.0', duration: 10, size: '?x1080'}
        ]) {
            expect(isPublicTranscode(withDefaults(options), 'jpg')).toBe(true)
        }
        for (const screenshot of [{quality: 15, time: 0, size: '1600x?'}, {time: '50%'}, {time: '00:01:30.5', size: '640x480'}, {quality: '20', time: '2.5', size: '3840x?'}]) {
            expect(isPublicTranscode(withDefaults({screenshot}), 'jpg')).toBe(true)
            expect(isPublicTranscode(withDefaults({screenshot}), 'png')).toBe(true)
        }
    })

    it('refuses options that are not listed', () => {
        for (const options of [
            {videoFilters: ['hflip']}, {custom: ['-an']}, {inputOptions: '-t 1'}, {pass: 1}, {filename: 'x'}, {exists: true}, {adminOnly: false},
            {constructor: 1}, {toString: 1}, JSON.parse('{"__proto__": {"custom": ["-an"]}}')
        ]) {
            expect(isPublicTranscode(withDefaults(options), 'jpg')).toBe(false)
        }
    })

    it('refuses values that could add arguments, filters or a lot of work', () => {
        for (const options of [
            {crf: '22 -an'}, {fps: '25\n'}, {fps: [25]}, {fps: null}, {fps: {}}, {fps: -1}, {fps: 1000}, {speed: 0.01}, {speed: '1,volume=2'}, {audioVolume: '1,volume=2'},
            {videoBitrate: '800k -an'}, {audioQuality: '2 -an'}, {size: '720x?,hflip'}, {size: '?x?'}, {size: '0x100'}, {size: '3840x?'}, {preset: 'placebo'},
            {codec: 'copy'}, {format: 'matroska'}, {noAudio: 'x'}, {screenshot: 5}, {screenshot: {time: '1 -an'}}, {screenshot: {time: 1, size: 'undefinedx?'}}, {screenshot: {time: 1, filename: 'x'}}
        ]) {
            expect(isPublicTranscode(withDefaults(options), 'jpg')).toBe(false)
        }
    })

    it('writes a frame only as an image', () => {
        for (const ext of ['m3u8', 'mp4', '/../x.jpg', ['jpg', 'png'], undefined]) {
            expect(isPublicTranscode(withDefaults({screenshot: {time: 1}}), ext)).toBe(false)
        }
        // not used for a video
        expect(isPublicTranscode(withDefaults({}), 'mpg')).toBe(true)
    })
})
