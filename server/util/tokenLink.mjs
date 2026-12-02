import {isHeadRequest, sendError, sendFileFromDir} from './file.mjs'
import {SECRET_KEY} from '../../api/constants/index.mjs'
import jwt from 'jsonwebtoken'
import path from 'path'
import {ZipArchive} from 'archiver'
import {ObjectId} from 'mongodb'
import {getServerDb} from '../../api/database.mjs'
import {getDynamicConfig} from '../../util/config.mjs'
import {mediaFilePath} from '../../util/mediaFile.mjs'

const config = getDynamicConfig()

const ROOT_DIR = path.resolve()
const ABS_UPLOAD_DIR = path.join(ROOT_DIR, config.UPLOAD_DIR)

/*
 * files of the file browser can be anything (html of a cache, svg, ...): they must never run as a page on this
 * origin (the admin's login is in the localStorage). Download unless the token allows inline (images),
 * sandbox without scripts, no mime sniffing, not cached.
 */
const fileBrowserHeaders = (decoded) => {
    const name = path.basename(decoded.absPath)
    return {
        'Content-Disposition': `${decoded.inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name)}`,
        'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'",
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, no-store'
    }
}

export const verifyTokenAndResponse = (req, res, token, parsedUrl) => {

    jwt.verify(token, SECRET_KEY, async (err, decoded) => {
        if (!err) {

            if (decoded.mediaIds) {
                zipAndSendMedias(res, decoded, req)
            } else if (typeof decoded.absPath !== 'string' && typeof decoded.filePath !== 'string') {
                // a valid token without a file (other tokens are signed with the same key, e.g. the login) -
                // before, path.join(ROOT_DIR, undefined) threw in this callback and the request was never answered
                sendError(res, 404)
            } else {
                try {
                    if (!await sendFileFromDir(req, res, {
                        // absPath: absolute path checked when the token was signed (fileTokenLink, api/resolver/files.mjs),
                        // filePath: relative to the application root (getTokenLink, e.g. backups)
                        filename: decoded.absPath || path.join(ROOT_DIR, decoded.filePath),
                        neverCompress: true, headers: decoded.absPath ? fileBrowserHeaders(decoded) : {}, parsedUrl
                    })) {
                        sendError(res, 404)
                    }
                } catch (e) {
                    console.error('tokenlink: sending the file failed', e)
                    if (!res.headersSent) {
                        sendError(res, 500)
                    }
                }
            }

        } else {
            console.error(err)
            sendError(res, 404)
        }
    })
}



export const zipAndSendMedias = (res, decoded, req) => {

    getServerDb().then(async ({db, err}) => {

        if (!db) {
            console.error(err)
            res.status(500).send({error: err.message})
        } else {
            // Set the headers to indicate a file attachment of type zip
            res.setHeader('Content-Disposition', 'attachment; filename=files.zip')
            res.setHeader('Content-Type', 'application/zip')

            if (isHeadRequest(req)) {
                // headers only - an archive piped into a HEAD response never
                // drains (HTTP/2) and keeps the zip stream and files open
                res.end()
                return
            }

            // Create a zip archive and pipe it to the response
            const archive = new ZipArchive({
                zlib: { level: 9 }, // Sets the compression level.
            });
            archive.pipe(res)

            const medias = await db.collection('Media').find({ _id: { $in: decoded.mediaIds.map(id=>new ObjectId(id)) } }).toArray()
            // Add files to the archive (can be from disk, buffers, or strings)
            for (const media of medias) {
                // "<id>" or "private<id>" - a missing file would abort the whole zip
                const filePath = await mediaFilePath(ABS_UPLOAD_DIR, media)
                if (filePath) {
                    archive.file(filePath, {name: media.name})
                } else {
                    console.warn(`token link zip: file of media ${media._id} not found`)
                }
            }

            // Handle errors
            archive.on('error', err => {
                res.status(500).send({error: err.message});
            })

            // Finalize the archive (this sends the zip to the client)
            archive.finalize()
        }
    })
}
