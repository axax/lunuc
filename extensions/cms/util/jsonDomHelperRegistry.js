/*
 * The mounted JsonDomHelper instances (they register themselves).
 * Lets other parts of the editor (e.g. the structure tree) open the edit dialog of an element in the page
 * without importing JsonDomHelper, which is loaded as its own chunk.
 * Adding/removing is O(1), the lookup only runs on demand (double click in the tree).
 */
const instances = new Set()

export const registerJsonDomHelper = (instance) => {
    instances.add(instance)
}

export const unregisterJsonDomHelper = (instance) => {
    instances.delete(instance)
}

/*
 * The helper of an element of the page: the one whose dom node is the given node, otherwise the one with the key
 * (top level page, not inside an included component). For some elements (e.g. Cms components) the dom node of the
 * helper is not the node with the _key attribute
 */
const instanceOfNode = (node, key) => {
    let byKey = null
    for (const instance of instances) {
        const props = instance.props || {}
        // same node, and (if known) the same key: a node can also belong to the helper of a parent
        if (node && (!key || props._key === key) && instance.getDomNode() === node) {
            return instance
        }
        if (key && !byKey && props._key === key && !props._rootKey) {
            const domNode = instance.getDomNode()
            if (domNode && domNode.isConnected) {
                byKey = instance
            }
        }
    }
    return byKey
}

// opens the same dialog as a double click on the element; returns false if the element can't be edited
export const editElementOfNode = (node, key) => {
    const instance = instanceOfNode(node, key)
    return instance ? instance.editFromOutside() : false
}

// the settings of an element that is not rendered, the dialog is hosted by the helper of a rendered node of the same page
export const editKeyViaNode = (node, key, hostKey) => {
    const instance = instanceOfNode(node, hostKey)
    return instance ? instance.editKeyFromOutside(key) : false
}

// the items of the context menu of the element (same as in the page); null if there is none
export const contextMenuOfNode = (node, key) => {
    const instance = instanceOfNode(node, key)
    return instance ? instance.getContextMenuItems() : null
}
