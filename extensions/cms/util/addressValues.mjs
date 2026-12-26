import {isString} from '../../../client/util/json.mjs'
import {cleanMailContext} from '../../../util/mailContext.mjs'

/*
 Values of the address (?s=..., #...) in templates. Most templates insert them as they are ("value": "${params.s}"), so
 a link could add elements, html or - with "$.loop{...}" - code to a page. Templates get the fullwidth form of these
 characters instead: it looks similar, but has no meaning in json, html and code. Scripts and events have the original
 values. "<" is only replaced where a tag could start, facets have values like "<19".
 */
const MARKUP = /["\\`{}]|<(?=[a-z/!?]|$)/gi
const MARKUP_WITHOUT_QUOTES = /[\\`{}]|<(?=[a-z/!?]|$)/gi
const TAG = /<(?=[a-z/!?"])/gi

const toFullwidth = char => String.fromCharCode(char.charCodeAt(0) + 0xfee0)

// lists like ["a","b"] (facets): templates compare them including the quotes. Valid json can't add keys to a template
const isList = text => {
    if (!/^\[[^\\`{}]*]$/.test(text)) {
        return false
    }
    try {
        JSON.parse(text)
        return true
    } catch (e) {
        return false
    }
}

const toTemplateValue = value => !isString(value) ? value :
    isList(value) ? value.replace(TAG, toFullwidth) : value.replace(MARKUP, toFullwidth)

// the same object if there is nothing to replace
const mapValues = (params, toValue) => {
    let result = params
    Object.keys(params || {}).forEach(key => {
        const name = key.replace(MARKUP, toFullwidth), value = toValue(params[key])
        if (name !== key || value !== params[key]) {
            if (result === params) {
                result = Object.assign({}, params)
            }
            delete result[key]
            result[name] = value
        }
    })
    return result
}

/**
 * values of the address for the data of a resolver, a template inserts this data as well. Quotes stay: the resolver has
 * to escape them anyway, and searches need them ("two words", 19")
 */
export const toDataValues = params => mapValues(params, value => isString(value) ? value.replace(MARKUP_WITHOUT_QUOTES, toFullwidth) : value)

/** a filter needs the quotes of a value that comes from a template (props of a component) */
export const restoreQuotes = filter => filter.replace(/\uff02/g, '"')

// original values while a template is rendered
let address

/** calls render while the scope has the values for templates */
export const withTemplateValues = (scope, render) => {
    const {params, hashParams} = scope
    const templateParams = mapValues(params, toTemplateValue), templateHashParams = mapValues(hashParams, toTemplateValue)
    if (templateParams === params && templateHashParams === hashParams) {
        return render()
    }
    const outerAddress = address
    address = Object.assign({}, hashParams, params)
    scope.params = templateParams
    scope.hashParams = templateHashParams
    try {
        return render()
    } finally {
        address = outerAddress
        scope.params = params
        scope.hashParams = hashParams
    }
}

/** text of an input field: it is neither html nor code, so the visitor sees what was typed */
export const toFieldValue = value => {
    const key = address && isString(value) && Object.keys(address).filter(key => toTemplateValue(address[key]) === value)[0]
    return key ? address[key] : value
}

// simple formatting without attributes can stay, there is nothing in it that could run
const RISKY_TAG = /<(?!\/?(?:p|br|b|strong|i|em|u|small|ul|ol|li|h[1-6])\s*\/?>)(?=[a-z/!?"])/gi

/**
 * ?context={...}: values of a mail template that is opened in the browser. Its script hands them over to the template, so
 * they are cleaned from the start, like the values of the mail itself. ?context=opener: preview of the admin UI. These
 * values can have any html, that's why they come from the window that opened the page and not from the address
 */
export const cleanContextParam = params => {
    const {context} = params, fromOpener = context === 'opener'
    if (context) {
        try {
            params.context = fromOpener ? JSON.stringify(window.opener._app_.mailPreview) :
                JSON.stringify(cleanMailContext(JSON.parse(context))).replace(RISKY_TAG, '‹')
        } catch (e) {
            // the window of the admin UI is closed, or the value is not json
            params.context = fromOpener ? '' : context
        }
    }
    return params
}
