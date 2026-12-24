import fs from 'fs'
import {isHeadRequest, sendError, sendFileFromDir} from './file.mjs'
import ffmpeg from 'fluent-ffmpeg'
import ffprobeInstaller from '@ffprobe-installer/ffprobe'
import ffmpegInstaller from '@ffmpeg-installer/ffmpeg'
import {getDynamicConfig} from '../../util/config.mjs'
import path from 'path'
import {hasLoginToken} from '../../api/util/sessionContext.mjs'
import {isValidAdminRequest} from './adminRequest.mjs'
import {isPublicTranscode} from './transcodeOptions.mjs'
import {createSlots} from './slots.mjs'

const config = getDynamicConfig()

const ROOT_DIR = path.resolve(),
    SERVER_DIR = path.join(ROOT_DIR, './server'),
    ABS_UPLOAD_DIR = path.join(ROOT_DIR, config.UPLOAD_DIR)

const noCacheHeaders = {
    'Cache-Control': 'no-cache, no-store, must-revalidate',
    Pragma: 'no-cache',
    Expires: 0
}

// At most this many conversions of visitors run at the same time, the others wait. Without the limit
// anyone could occupy the server with ?transcode=... Logged in users don't wait. Every kind has its own
// slots: single frames (posters) are done in a moment and must not wait for a long video, and a stream
// (without keep) lasts as long as somebody watches it.
const TRANSCODE_CONCURRENCY = parseInt(process.env.LUNUC_TRANSCODE_CONCURRENCY) || 3
const fileSlots = createSlots(TRANSCODE_CONCURRENCY),
    streamSlots = createSlots(TRANSCODE_CONCURRENCY),
    frameSlots = createSlots(TRANSCODE_CONCURRENCY)

// files this process is converting (keep: true), also while they wait for a slot
const runningFiles = new Set()

export const transcodeVideoOptions = (parsedUrl, filename) => {

    if (!parsedUrl || !parsedUrl.query.transcode) {
        return false
    }

    //http://localhost:8080/240.1824.mp4?ext=mp4&transcode={"audioQuality":3,"videoBitrate":800,"fps":25,"size":"720x?","crf":28}
    //https://www.lunuc.com/uploads/5f676c358ebac32c662cdb02/-/La%20maison%20du%20bonheur-2006.mp4?ext=mp4&transcode={%22audioQuality%22:3,%22videoBitrate%22:800,%22fps%22:25,%22size%22:%22720x?%22,%22crf%22:28}
    // default options
    let options = {
        noAudio: false,
        /*"audioVolume": 1,*/
        /*"audioQuality": 0,*/
        /*"fps": 24,*/
        /*"size": "720x?",*/
        crf: 22,
        /*"speed": 1,*/
        /*"preset": "slow",*/
        keep: false,
        format: 'mp4',
        hvc1: false, /* for libx265 */
        audioBitrate: '160k',
        /*videoFilters: ['format=yuv420p']*/
    }

    try {
        // spread instead of Object.assign: a key "__proto__" in the url must not add inherited options
        options = {...options, ...JSON.parse(parsedUrl.query.transcode)}
    } catch (e) {
        console.log(e)
        return false
    }

    let modfilename = filename
    const frameExt = parsedUrl.query.ext || 'jpg'

    let filnameObject
    if(options.screenshot){
        modfilename += '-videoframe'
        if(options.screenshot.constructor!==Object){
            options.screenshot = {time: options.screenshot }
        }
        filnameObject = options.screenshot
    }else {
        filnameObject = options
    }

    Object.keys(filnameObject).forEach(k => {
        if (k !== 'keep') {
            const value = String(Array.isArray(filnameObject[k]) ? filnameObject[k].join('') : filnameObject[k])
            modfilename += `-${value.replace(/[^a-zA-Z0-9-_\.]/g, '')}`
        }
    })

    if(options.screenshot){
        modfilename += '.' + frameExt
    }

    // only checked for a new conversion - a file that exists is sent to everybody
    options.adminOnly = !isPublicTranscode(options, frameExt)

    options.filename = modfilename

    options.exists = fs.existsSync(modfilename)

    return options
}

const createCommand = (filename, options) => {
    // make sure ffmpeg is install on your device
    // brew install ffmpeg
    //sudo apt install ffmpeg
    // http://localhost:8080/uploads/5f935f98f5ca78b7cbeaa853/-/test.mpg?ext=mp4&transcode={"audioQuality":2,"fps":24,"size":"720x?","crf":24,"keep":true,"nostream":true}

    ffmpeg.setFfprobePath(ffprobeInstaller.path)
    ffmpeg.setFfmpegPath( ffmpegInstaller.path)

    // niceness: requests of the web server go first
    const video = ffmpeg(filename, {niceness: 10})

    if(options.screenshot){
        return video
    }

    const outputOptions = []

    if (!options.keep) {
        // sent to the visitor while it is converted: mp4 in fragments, the normal mp4 can only be written to a file
        outputOptions.push('-movflags frag_keyframe+empty_moov+default_base_moof')
    } else if (!options.nostream) {
        outputOptions.push('-movflags +faststart')
    }
    if (options.crf) {
        outputOptions.push('-crf ' + options.crf)
    }
    if (options.preset) {
        outputOptions.push('-preset ' + options.preset)
    }

    if (options.pass) {
        outputOptions.push('-pass ' + options.pass)
    }
    if (options.duration) {
        outputOptions.push('-t ' + options.duration)
    }
    if (options.hvc1) {
        outputOptions.push('-tag:v hvc1')
    }
    if (options.custom) {
        outputOptions.push(...options.custom)
    }

    const inputOptions = [
        '-probesize 100M',
        '-analyzeduration 100M'
    ]

    if (options.inputOptions) {
        inputOptions.push(options.inputOptions)
    }

    video.inputOptions(inputOptions)

    if (options.noAudio) {
        console.log('no audio was set')
        video.noAudio()
    } else {
        const aFilter = []

        if (options.audioVolume) {
            aFilter.push('volume=' + options.audioVolume)
        }
        if (options.speed) {
            aFilter.push('atempo=' + options.speed)
        }

        video.audioCodec('aac').audioFilters(aFilter)//.audioBitrate(options.audioBitrate || '160k')

        if (options.audioQuality) {
            video.audioQuality(options.audioQuality)
        }

    }

    const vFilter = []

    if (options.speed) {
        vFilter.push(`setpts=${1 / options.speed}*PTS`)
    }
    //vFilter.push(`scale=iw*min(1,min(640/iw,360/ih)):-1`)
    if(options.videoFilters){
        vFilter.push(...options.videoFilters)
    }

    video.videoCodec(options.codec || 'libx264')
        .videoFilter(vFilter)
        .outputOptions(outputOptions)
        .format(options.format)

    if (options.videoBitrate) {
        video.videoBitrate(options.videoBitrate)
    }
    if (options.fps) {
        video.fps(options.fps)
    }
    if (options.size) {
        video.size(options.size)
    }


    video.on('progress', (progress) => {
        console.log('Processing: ' + progress.timemark + ' done')
    }).on('start', console.log)

    return video
}

// Runs ffmpeg as soon as a slot is free, resolves when it has ended and never rejects
const convert = async ({options, headers, req, res, filename}) => {
    const {screenshot} = options,
        keep = options.keep && !screenshot,
        tempFile = options.filename + '.temp',
        slots = hasLoginToken(req) ? null : screenshot ? frameSlots : keep ? fileSlots : streamSlots

    let isClosed = false
    res.once('close', () => {
        isClosed = true
    })

    if (keep) {
        runningFiles.add(options.filename)
    }
    if (slots) {
        await slots.acquire()
    }

    let hasTempFile = false, video
    try {
        if (keep) {
            if (fs.existsSync(options.filename) || fs.existsSync(tempFile)) {
                // in the meantime done by the previous server process (reload)
                return
            }
            fs.closeSync(fs.openSync(tempFile, 'w'))
            hasTempFile = true
        } else if (isClosed) {
            // the visitor did not wait
            return
        }

        video = createCommand(filename, options)

        await new Promise((resolve, reject) => {
            video.on('end', resolve).on('error', reject)

            if (screenshot) {
                video.on('filenames', (filenames) => {
                    console.log('Will generate ' + filenames.join(', '))
                }).screenshots({
                    // Will take screens at 20%, 40%, 60% and 80% of the video
                    timestamps: [screenshot.time],
                    size: screenshot.size || '320x240',
                    count: 1,
                    folder: ABS_UPLOAD_DIR,
                    filename:options.filename.replace(/^.*[\\\/]/, '')
                }).outputOptions(`-q:v ${screenshot.quality || 10}`)
            } else if (keep) {
                console.log(`save video as ${options.filename}`)
                video.output(tempFile).run()
            } else {
                //headers['Transfer-Encoding'] = 'chunked'
                res.writeHead(200, {...headers, 'Accept-Ranges': 'none'})
                video.pipe(res, {end: true})
            }
        })

        if (keep) {
            await fs.promises.rename(tempFile, options.filename)
            console.log('transcode ended and file saved as ' + options.filename)
        } else if (screenshot) {
            console.log('transcode ended and file saved as ' + options.filename)
            await sendFileFromDir(req, res, {filename: options.filename, headers, send404: true})
        }
        console.log(`transcode ended: ${filename}`)
    } catch (e) {
        console.log(`transcode failed: ${filename} (${e.message})`)
        if (video) {
            // the visitor closed the stream: ffmpeg waits forever for somebody to read on and ignores a normal kill then
            video.kill('SIGKILL')
        }
        if (hasTempFile) {
            await fs.promises.unlink(tempFile).catch(console.log)
        }
        if (!keep && !res.headersSent) {
            sendError(res, 500)
        }
    } finally {
        runningFiles.delete(options.filename)
        if (slots) {
            slots.release()
        }
    }
}

export const transcodeAndStreamVideo = async ({options, headers, req, res, filename}) => {

    if (options.adminOnly && !await isValidAdminRequest(req)) {
        console.log(`transcode refused, these options are only for administrators: ${filename}`)
        sendError(res, 403)
        return true
    }

    delete headers['Content-Length']
    delete headers.ETag
    delete headers['Cache-Control']

    if (options.keep && !options.screenshot) {
        // the loading video is shown until the file is converted
        if (!runningFiles.has(options.filename) && !fs.existsSync(options.filename + '.temp')) {
            convert({options, headers, req, res, filename})
        }
        await sendFileFromDir(req,res,{filename:SERVER_DIR+'/loading.mp4',headers:{...headers,...noCacheHeaders}})
    } else if (!options.screenshot && isHeadRequest(req)) {
        // headers only - piping the stream into a HEAD response never drains
        // (HTTP/2) and would leave the ffmpeg process running forever. The
        // streamed transcode is not persisted, so nothing is lost by not starting it.
        res.writeHead(200, {...headers, 'Accept-Ranges': 'none'})
        res.end()
    } else {
        convert({options, headers, req, res, filename})
    }

    return true
}
