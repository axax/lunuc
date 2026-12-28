import Util from '../../client/util/index.mjs'
import {readStoredIn, writeStoredIn} from '../../extensions/cms/util/elements/groupFieldStore.mjs'

const video = {_id: '5e3c129b89449304a74a31e7', name: 'clip.mp4', mimeType: 'video/mp4', info: {width: 1700, height: 680}}
const poster = {_id: '5e3c129b89449304a74a31e8', name: 'still.jpg', mimeType: 'image/jpeg', info: {width: 3400, height: 1360}}
const options = {image: {}, poster: {storeIn: 'image', showIfMedia: {field: 'image', mimeType: 'video/'}}, link: {}}

describe('poster of a video', () => {

    it('uses a frame of the video without poster', () => {
        expect(Util.getImageObject([video]).posterSrc).toContain('clip.mp4?transcode=')
        expect(Util.getImageObject([{...video, poster: []}]).posterSrc).toContain('clip.mp4?transcode=')
    })

    it('uses the chosen poster in the width of the video, also from the json string of a template', () => {
        const data = Util.getImageObject(JSON.stringify([{...video, poster}]))
        expect(data.posterSrc).toContain(poster._id)
        expect(data.posterSrc).toContain('width=1700')
        expect(data.posterSrc).toContain('format=webp')
        expect(data.src).toContain('clip.mp4')
        expect(data.width).toBe(1700)
    })

    it('stores the poster inside of the video and reads it again', () => {
        const image = [video]
        const slide = writeStoredIn({image, poster: [poster], link: '/x'}, options)
        expect(slide).toEqual({image: [{...video, poster}], link: '/x'})
        expect(image[0].poster).toBe(undefined)
        expect(readStoredIn(slide, options.poster, 'poster')).toEqual(poster)
    })

    it('removes the poster when it was cleared or the video was replaced by an image', () => {
        expect(writeStoredIn({image: [{...video, poster}], poster: []}, options)).toEqual({image: [video]})
        expect(writeStoredIn({image: [{...video, poster}], poster: null}, options)).toEqual({image: [video]})
        expect(writeStoredIn({image: [poster], poster: [poster]}, options)).toEqual({image: [poster]})
        expect(writeStoredIn({image: '', poster: [poster]}, options)).toEqual({image: ''})
    })
})
