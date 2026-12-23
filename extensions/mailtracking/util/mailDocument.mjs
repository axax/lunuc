/*
 Document for the preview of a mail in an <iframe sandbox="">. The html is not trusted and looking at a
 mail must not count as an opening or a click:
 - the sandbox blocks scripts, forms, popups and access to the admin
 - the Content-Security-Policy blocks every request except images below mediaUrl (own media library)
 - links lose their target, the address is shown as tooltip
 */
const STYLE = ':root{color-scheme:light}body{margin:0;padding:16px 20px;color:#1f2328;background:#fff;' +
    'font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;overflow-wrap:anywhere}' +
    'img{max-width:100%;height:auto}'

// <link> may open connections (preconnect), <base> and <meta> change addresses, policy and colors,
// svg animations could set the removed addresses again
const REMOVED_ELEMENTS = 'script,base,meta,link,iframe,frame,object,embed,animate,set'
const LINK_ATTRIBUTES = ['href', 'xlink:href', 'ping', 'action', 'formaction']

export const buildMailDocument = (html, mediaUrl) => {
    // a document of the DOMParser is inert: nothing is loaded or executed
    const doc = new DOMParser().parseFromString(html, 'text/html')

    doc.querySelectorAll(REMOVED_ELEMENTS).forEach(element => element.remove())
    doc.querySelectorAll('*').forEach(element => {
        LINK_ATTRIBUTES.forEach(name => {
            const value = element.getAttribute(name)
            if (value === null) {
                return
            }
            element.removeAttribute(name)
            if (name === 'href' && !element.getAttribute('title')) {
                element.setAttribute('title', value)
            }
        })
    })

    const style = doc.createElement('style')
    style.textContent = STYLE
    // before the styles of the mail, so they win
    doc.head.prepend(style)

    // as text in front of the parsed document: the policy has to be known before anything else is read
    return '<!DOCTYPE html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; ' +
        `img-src data: ${mediaUrl}; style-src 'unsafe-inline'"><meta name="referrer" content="no-referrer">` +
        doc.documentElement.outerHTML
}
