/*
 * The admin menu = built-in entries (BaseLayout + hook MenuMenu) + settings.menu (key value BaseLayoutSettings).
 *
 * menu.sorted === true: menu.items and menu.genericTypes are the menu as it is shown. Built-in entries are in there as
 * references {key, label, icon, remove, open, items}, on every level. It is set by the MenuEditor when the menu was changed.
 * Without it (older settings) the built-in entries come first, see BaseLayout. getSortedMenu converts them for the editor.
 */

// built-in entries without a key are referenced by their name
export const getDefaultKey = item => {
    const key = item.key || item.name
    return key && key.constructor === String ? key : undefined
}

const hasOwnTarget = item => !!(item.divider || item.subheader) ||
    item.to !== undefined || item.type !== undefined || item.name !== undefined

// key of the built-in entry the item stands for
export const getReferenceKey = item => item.key && !hasOwnTarget(item) ? item.key : undefined

const isItem = item => !!item && item.constructor === Object

// adds what is missing in the list behind its predecessor in the default order (e.g. the entry of a new extension)
const insertMissing = (list, defaultItems, isSame, create) => {
    let position = 0
    defaultItems.forEach(defaultItem => {
        const index = list.findIndex(entry => isSame(entry, defaultItem))
        if (index >= 0) {
            position = index + 1
            return
        }
        const entry = create(defaultItem)
        if (entry) {
            list.splice(position++, 0, entry)
        }
    })
    return list
}

const collectKeys = (items, keys) => {
    (items || []).filter(isItem).forEach(item => {
        const key = getReferenceKey(item)
        if (key) keys.add(key)
        collectKeys(item.items, keys)
    })
    return keys
}

// the key only had a meaning on the first level of menu.items
const withoutKeys = items => (items || []).filter(isItem).map(({key, ...item}) =>
    item.items ? Object.assign(item, {items: withoutKeys(item.items)}) : item)

const convertMenu = (menu, defaultItems) => {
    const hide = menu.hide || []
    const references = new Map()
    // only entries with a real key could be extended
    const extendable = new Set()
    defaultItems.forEach(defaultItem => {
        const key = getDefaultKey(defaultItem)
        if (!key) return
        if (defaultItem.key) extendable.add(key)
        if (!references.has(key)) {
            references.set(key, hide.indexOf(defaultItem.name) >= 0 ? {key, remove: true} : {key})
        }
    })
    const own = []
    ;(menu.items || []).filter(isItem).forEach(({items, ...item}) => {
        const children = withoutKeys(items)
        if (item.key && extendable.has(item.key)) {
            // label, icon ... had no effect here, they are not taken over so that the menu looks the same
            const reference = references.get(item.key)
            if (item.remove) reference.remove = true
            if (item.open === undefined) delete reference.open
            else reference.open = item.open
            if (children.length > 0) reference.items = (reference.items || []).concat(children)
            return
        }
        if (references.has(item.key)) {
            delete item.key
        }
        own.push(items ? Object.assign(item, {items: children}) : item)
    })
    return {items: [...references.values(), ...own], genericTypes: withoutKeys(menu.genericTypes)}
}

// {items, genericTypes} with a reference for every built-in entry
export const getSortedMenu = (menu, defaultItems) => {
    if (!menu || !menu.sorted) {
        return convertMenu(menu || {}, defaultItems)
    }
    const items = (menu.items || []).filter(isItem), genericTypes = (menu.genericTypes || []).filter(isItem)
    const listed = collectKeys(genericTypes, collectKeys(items, new Set()))
    insertMissing(items, defaultItems,
        (item, defaultItem) => !!item.key && getReferenceKey(item) === getDefaultKey(defaultItem),
        defaultItem => {
            const key = getDefaultKey(defaultItem)
            if (!key || listed.has(key)) return null
            listed.add(key)
            return {key}
        })
    return {items, genericTypes}
}

// entries of the drawer for a sorted menu
// createEntry(item): entry of an own item (without sub entries), createIcon(key): icon element
export const resolveSortedMenu = (menu, defaultItems, {createEntry, createIcon}) => {
    const {items, genericTypes} = getSortedMenu(menu, defaultItems)
    const byKey = new Map(), entries = new Map(), removed = new Set(), origin = new Map()
    defaultItems.forEach(defaultItem => {
        const key = getDefaultKey(defaultItem)
        if (key && !byKey.has(key)) byKey.set(key, defaultItem)
    })

    const resolve = list => (list || []).filter(isItem).reduce((result, item) => {
        const key = getReferenceKey(item)
        const defaultItem = key && byKey.get(key)
        if (key && item.remove) {
            // hidden together with everything below
            collectKeys([item], removed)
            return result
        }
        if (defaultItem) {
            const existing = entries.get(key)
            if (existing) {
                // referenced twice (settings of several roles are concatenated)
                if (item.items) existing.items = (existing.items || []).concat(resolve(item.items))
                return result
            }
            const entry = Object.assign({}, defaultItem, {settingsItem: item, open: item.open})
            entries.set(key, entry)
            origin.set(entry, defaultItem)
            if (item.label) entry.name = item.label
            if (item.icon) entry.icon = createIcon(item.icon)
            if (item.items) entry.items = (defaultItem.items || []).concat(resolve(item.items))
            result.push(entry)
            return result
        }
        if (key && !item.items) {
            // built-in entry that is not available (missing right, inactive extension)
            return result
        }
        const {items: children, ...own} = item
        const entry = Object.assign({}, createEntry(own), {settingsItem: item})
        if (key && !entry.name) entry.name = key
        if (children) entry.items = resolve(children)
        result.push(entry)
        return result
    }, [])

    const hide = menu.hide || []
    const isVisible = entry => origin.has(entry) || hide.indexOf(entry.name) < 0
    const result = resolve(items).filter(isVisible), generic = resolve(genericTypes).filter(isVisible)
    const placed = new Set(origin.values())
    // entries that can't be referenced: without a name or with the same key as another one
    insertMissing(result, defaultItems, (entry, defaultItem) => origin.get(entry) === defaultItem,
        defaultItem => placed.has(defaultItem) || removed.has(getDefaultKey(defaultItem)) ? null : defaultItem)
    return generic.length > 0 ? [...result, {divider: true, auth: true}, ...generic] : result
}
