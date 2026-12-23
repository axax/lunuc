import React from 'react'
import {renderToString} from 'react-dom/server'
import {removeTemplateErrors} from '../../extensions/cms/util/templateError.mjs'

describe('errors of a mail template', () => {

    // as rendered by JsonDom.js
    const block = (slug, message) => `<div data-jsondom-error="${slug}">Error in <strong>template render</strong>: <!-- -->${message}</div>`

    it('leaves a mail without an error as it is', () => {
        const html = '<style>p{color:red}</style><h1>Hello</h1><p>Error in <strong>template render</strong>: quoted</p>'
        expect(removeTemplateErrors(html)).toEqual({html, errors: [], empty: false})
    })

    it('finds a template that failed completely', () => {
        const {errors, empty} = removeTemplateErrors(block('a/mail', 'Cannot read properties of undefined (reading &#x27;0&#x27;)'))
        expect(errors).toEqual(['a/mail: template render: Cannot read properties of undefined (reading \'0\')'])
        expect(empty).toBe(true)
    })

    it('finds a failed layout: only styles, images and blanks are left', () => {
        const {empty} = removeTemplateErrors(`<style>p{color:red}</style><img alt="Logo" src="a.png"/>&nbsp;<div> ${block('a/layout', 'x')}</div>`)
        expect(empty).toBe(true)
    })

    it('takes out an included element that failed, the rest of the mail stays', () => {
        const {html, errors, empty} = removeTemplateErrors(`<h1>Order 1</h1>${block('a/list', 'x')}<p>Thanks</p>${block('a/list', 'x')}<div>end</div>`)
        expect(html).toBe('<h1>Order 1</h1><p>Thanks</p><div>end</div>')
        expect(errors).toEqual(['a/list: template render: x'])
        expect(empty).toBe(false)
    })

    it('finds the error block that JsonDom really renders', () => {
        global.window = {location: {href: '', origin: '', search: ''}}
        global.document = {documentElement: {}, referrer: ''}
        global._app_ = {lang: 'en', ssr: true, tr: {}, JsonDom: {}, config: {}}
        const JsonDom = require('../../extensions/cms/components/JsonDom').default
        const render = template => renderToString(
            <JsonDom slug="a/mail" template={JSON.stringify(template)} location={{}} history={{}} user={{}}/>)

        expect(render([{t: 'p', c: 'Hello'}])).toBe('<p>Hello</p>')
        expect(removeTemplateErrors(render([{t: 'p', c: '${a.b}'}]))).toEqual({
            html: '', errors: ['a/mail: template render: a is not defined'], empty: true
        })
    })
})
