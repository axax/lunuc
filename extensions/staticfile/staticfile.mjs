import path from 'path'
import Util from '../../api/util/index.mjs'
import fs from 'fs'
import {processById} from '../preprocessor/preprocessor.mjs'
import config from '../../gensrc/config.mjs'
import {isString} from '../../client/util/json.mjs'

const {STATIC_DIR, STATIC_PRIVATE_DIR, STATIC_TEMPLATE_DIR} = config
const ROOT_DIR = path.resolve()
const staticDir = path.join(ROOT_DIR, STATIC_DIR)
const staticPrivateDir = path.join(ROOT_DIR, STATIC_PRIVATE_DIR)
const staticTemplateDir = path.join(ROOT_DIR, STATIC_TEMPLATE_DIR)

const baseDirOf = (staticFile) => {
    const dir = staticFile.private ? staticPrivateDir : staticFile.template ? staticTemplateDir : staticDir
    return dir.endsWith('/') ? dir : dir + '/'
}

// errors are ignored on purpose: the files may not exist
const unlinkCompressed = (filePath) => {
    fs.unlink(filePath + '.br', () => {
    })
    fs.unlink(filePath + '.gz', () => {
    })
}

// removes the file of an entry (deactivated or deleted) from the disk
export const deleteStaticFile = (staticFile) => {
    const filePath = baseDirOf(staticFile) + staticFile.name

    console.log(`delete file ${filePath}`)
    fs.unlink(filePath, () => {
    })
    unlinkCompressed(filePath)
}

export const createOrDeleteStaticFile = async (staticFile, {db, force}) => {
    const pathParts = staticFile.name.split('/')
    pathParts.pop()

    const currentDir = baseDirOf(staticFile)

    if (Util.ensureDirectoryExistence(currentDir + pathParts.join('/'), true)) {

        const filePath = currentDir + staticFile.name

        if (staticFile.active) {

            //console.log(`create file ${filePath}`)

            let statDest
            try {
                statDest = fs.lstatSync(filePath)
            } catch (e) {
            }
            if (force || !statDest || statDest.mtime < staticFile.modifiedAt) {

                console.log(`create file ${staticFile.name} after ${new Date() - _app_.start}ms`)

                let content
                if (staticFile.preprocessor && staticFile.preprocessor.length > 0) {

                    for (let i = 0; i < staticFile.preprocessor.length; i++) {
                        const result = await processById(staticFile.preprocessor[i], staticFile.content, {db})
                        content = result.data
                    }

                } else {
                    content = staticFile.content
                }

                if(isString(content)) {
                    const regex = /^data:.+\/(.+);base64,(.*)$/

                    const matches = content.match(regex)
                    if (matches && matches.length === 3) {
                        content = Buffer.from(matches[2], 'base64')
                    }

                    fs.writeFile(filePath, content, function (err) {
                        if (err) {
                            console.log('error writing file in createOrDeleteStaticFile', err)
                        }
                    })

                    unlinkCompressed(filePath)
                }else{
                    console.warn(`Error creating staticfile ${staticFile.name}`)
                }
            }
        } else {
            deleteStaticFile(staticFile)
        }

    }
}

export const createStaticFiles = async (db) => {

    if (Util.ensureDirectoryExistence(staticDir, true) &&
        Util.ensureDirectoryExistence(staticPrivateDir, true) &&
        Util.ensureDirectoryExistence(staticTemplateDir, true)) {


        const staticFiles = (await db.collection('StaticFile').find().toArray())
        staticFiles.forEach(async staticFile => {
            await createOrDeleteStaticFile(staticFile, {db})
        })
    } else {
        console.log('cannot create folder for static files')
    }
}
