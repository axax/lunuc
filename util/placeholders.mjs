import DomUtil from '../client/util/dom.mjs'
import {_t} from './i18n.mjs'

// the names of the values become code: a name like "a=fn()" (e.g. a field of a form) would be executed
const PLAIN_NAME = /^[\w$\u0080-\uffff]+$/

/*
 Replace placeholder within a string. The template is executed as code: never use text of a visitor as template
 */

export const replacePlaceholders = (template, context, name) => {

    // fast path: no '$' means no interpolation possible -> skip new Function/toES5
    // a text as context (e.g. the html of a mail) has no values
    if (!context || typeof context !== 'object' || !template || template.constructor !== String || !template.includes('$')) {
        return template
    }

    if (name !== undefined) {
        const re = new RegExp('\\$\\.' + name + '{', 'g')
        template = template.replace(re, '${')
    }
    try {
        const names = Object.keys(context).map(key => key.replace(/-|@/g, '_')).filter(key => PLAIN_NAME.test(key))
        return new Function(DomUtil.toES5('const {' + names.join(',') + '} = this.context,_t=this._t;return `' + template + '`')).call({context,_t})
    } catch (e) {
        console.warn(e, template, context)
        return e.message
    }
}
