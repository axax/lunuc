import {cmsPageFolders, cmsPagesToFiles} from '../../extensions/cms/util/cmsPageFiles.mjs'

describe('export of pages as files', () => {
    // sorted by slug like the export; "a b", "a?b" and "a_b" would get the same folder
    const pages = ['', 'a b', 'a?b', 'a_b', 'a_b_2', 'über/uns'].map((slug, i) => ({_id: 'id' + i, slug, style: 'style of ' + slug}))
    const inFolder = (files, folder) => files.filter(f => f.path.substring(0, f.path.lastIndexOf('/')) === folder)

    it('every page has its own folder', () => {
        expect(cmsPageFolders(pages)).toEqual(['_root', 'a_b', 'a_b_2', 'a_b_3', 'a_b_2_2', 'über/uns'])
    })

    it('a part of the pages has the same files as in the export of all pages', () => {
        const all = cmsPagesToFiles(pages)
        // the folders are known from a list without the content
        const folders = cmsPageFolders(pages.map(({_id, slug}) => ({_id, slug})))
        pages.forEach((page, i) => {
            const files = cmsPagesToFiles([page], {readme: false, folders: [folders[i]]})
            expect(files).toEqual(inFolder(all, folders[i]))
            expect(files.length).toBeGreaterThan(0)
        })
    })
})
