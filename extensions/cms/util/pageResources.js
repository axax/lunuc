import DomUtil from '../../../client/util/dom.mjs'
import Util from '../../../client/util/index.mjs'

/**
 * adds the static resources of a page (css / js files) to the head
 * opts.document: another document, e.g. the iframe of a preview
 */
export const addPageResources = (resources, opts) => {
    try {
        const resourceList = JSON.parse(Util.replacePlaceholders(resources,{_app_}))

        // All tags are inserted right away, so the browser downloads them in parallel.
        // Order: a script with async:false is added as ordered script (script.async = false).
        // The browser executes ordered scripts in insertion order, no matter which one is
        // downloaded first. Every script after the first ordered one is ordered as well -
        // that keeps the old rule "everything after an async:false script runs after it"
        // (before, the following resources were only added in its onload).
        let ordered = false
        for (let index = 0; index < resourceList.length; index++) {
            let resource = resourceList[index], fileType, params, attrs

            if (resource.constructor === Object) {
                attrs = {...resource}
                resource = resource.src
                delete attrs.src
            } else if (resource.startsWith('[')) {
                params = resource.substring(1, resource.indexOf(']'))
                resource = resource.substring(resource.indexOf(']') + 1)
                fileType = params
            }
            if (!resource) {
                // same as before: an entry without src ends the list
                break
            }
            if (!fileType) {
                const temp = resource.split('?')[0]
                fileType = temp.substring(temp.lastIndexOf('.') + 1)
            }

            const finalAttrs = {
                data: {cmsView: true},
                id: resource.replace(/[^A-Za-z0-9]/g, '-'),
                ...attrs
            }

            if (fileType.startsWith('css')) {
                DomUtil.addStyle(resource, finalAttrs, opts)
            } else if (fileType.startsWith('js') || fileType.startsWith('mjs')) {
                if (finalAttrs.async === false) {
                    ordered = true
                }
                if (ordered) {
                    finalAttrs.async = false
                }
                DomUtil.addScript(resource, finalAttrs, opts)
            }
        }
    } catch (e) {
        console.error('Error in resources', e)
    }
}
