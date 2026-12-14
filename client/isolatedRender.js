import React from 'react'
import config from 'gen/config-client'
import App from './components/App'
import JsonDom from '../extensions/cms/components/JsonDom'
import {renderToString} from './middleware/graphqlSsr'

/*
 Renderer of the isolated headless chrome (extensions/cms/util/isolatedRender.mjs): the same as
 renderReact (extensions/cms/renderReact.mjs) does in node - App + JsonDom, renderToString with the
 graphql requests of the template collected and loaded first (graphqlSsr.js), _app_.ssr set by the page.
 Template and script of the page run here, in the browser, instead of in the server process.
 */
export const init = () => {
    _app_.config = config
    _app_.contextPath = ''
    _app_.user = {}
    if (!_app_.tr) {
        _app_.tr = {}
    }

    window.__lunucRender = ({template, script, style, slug, mailContext, resolvedData, context = {}}) => {
        if (context.lang) {
            _app_.lang = context.lang
        }
        return renderToString(
            <App>
                <JsonDom template={template}
                         script={script}
                         style={style}
                         location={window.location}
                         history={{location: window.location}}
                         slug={slug}
                         user={{isAuthenticated: !!context.id, userData: {}}}
                         _props={mailContext ? {context: mailContext} : undefined}
                         scope={undefined}
                         resolvedData={JSON.stringify(resolvedData)}
                         editMode={false}/>
            </App>, context)
    }
    window.__lunucRenderReady = true
}
