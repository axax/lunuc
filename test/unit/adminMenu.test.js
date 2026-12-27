import {getSortedMenu, resolveSortedMenu} from '../../client/util/adminMenu.mjs'

const defaults = () => [
    {name: 'Home', key: 'home', to: '/admin/'},
    {name: 'System', to: '/admin/system'},
    {name: 'Types', to: '/admin/types'},
    {name: 'Seiten', key: 'CmsPage', to: '/admin/cms'}
]
const options = {
    createEntry: item => item.divider || item.subheader ? item : ({name: item.label || item.type, to: item.to}),
    createIcon: key => 'icon:' + key
}
const resolve = (menu, items = defaults()) => resolveSortedMenu(Object.assign({sorted: true}, menu), items, options)
const names = entries => entries.map(e => e.divider ? '-' : e.items ? [e.name, names(e.items)] : e.name)

describe('admin menu', () => {

    test('without settings all built-in entries are listed', () => {
        expect(getSortedMenu(undefined, defaults())).toEqual({
            items: [{key: 'home'}, {key: 'System'}, {key: 'Types'}, {key: 'CmsPage'}], genericTypes: []
        })
    })

    test('older settings are converted to the menu they showed', () => {
        const menu = {
            hide: ['Types'],
            items: [
                {label: 'Own', to: '/own'},
                // the label had no effect
                {key: 'CmsPage', label: 'Ignored', open: true, items: [{label: 'Sub', to: '/sub', key: 'home'}]},
                {key: 'home', remove: true},
                // System had no key: this was an own entry
                {key: 'System', label: 'Group', items: []}
            ],
            genericTypes: [{name: 'Blog', label: 'Blog'}]
        }
        const before = JSON.stringify(menu)
        const sorted = getSortedMenu(menu, defaults())
        expect(sorted.items).toEqual([
            {key: 'home', remove: true}, {key: 'System'}, {key: 'Types', remove: true},
            {key: 'CmsPage', open: true, items: [{label: 'Sub', to: '/sub'}]},
            {label: 'Own', to: '/own'}, {label: 'Group', items: []}
        ])
        expect(JSON.stringify(menu)).toBe(before)
        expect(names(resolve(Object.assign({hide: menu.hide}, sorted)))).toEqual(
            ['System', ['Seiten', ['Sub']], 'Own', ['Group', []], '-', 'Blog'])
    })

    test('built-in entries can be renamed, moved, nested and hidden', () => {
        const entries = resolve({
            items: [
                {key: 'CmsPage', label: 'Pages', icon: 'web'},
                {label: 'Admin', items: [{key: 'System'}, {key: 'Types'}]},
                {key: 'home', remove: true}
            ]
        })
        expect(names(entries)).toEqual(['Pages', ['Admin', ['System', 'Types']]])
        expect(entries[0]).toMatchObject({to: '/admin/cms', icon: 'icon:web'})
    })

    test('new built-in entries appear behind their predecessor, also in the editor', () => {
        const items = [{key: 'CmsPage'}, {label: 'Own', to: '/own'}, {key: 'home'}, {key: 'System'}]
        expect(names(resolve({items}))).toEqual(['Seiten', 'Own', 'Home', 'System', 'Types'])
        expect(getSortedMenu({sorted: true, items}, defaults()).items.map(i => i.key)).toEqual(
            ['CmsPage', undefined, 'home', 'System', 'Types'])
        expect(items.length).toBe(4)
    })

    test('entries without the right for it do not appear', () => {
        expect(names(resolve({items: [{key: 'home'}, {key: 'Files', label: 'Dateien', icon: 'folder'}]}, defaults().slice(0, 1)))).toEqual(['Home'])
    })

    test('entries that can not be referenced are kept', () => {
        const items = [...defaults().slice(0, 1), {divider: true}, {name: 'Twice', to: '/1'}, {name: 'Twice', to: '/2'}]
        expect(names(resolve({items: [{key: 'Twice'}, {key: 'home'}]}, items))).toEqual(['Twice', 'Twice', 'Home', '-'])
    })

    test('open state is stored in the item of the settings', () => {
        const item = {key: 'home', items: [{label: 'Sub', to: '/sub'}]}
        expect(resolve({items: [item]})[0].settingsItem).toBe(item)
    })
})
