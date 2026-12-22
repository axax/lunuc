import React from 'react'
import 'gen/extensions-client-admin'
import {UIProvider} from 'ui/admin'

/*
 * Preview of a page that uses admin components (AdminSelect, AdminSimpleTabs ...), see _app_.JsonDom.render in client.js.
 * The import registers the components, the provider adds the theme. No layout and no handlers around the page.
 */
const PreviewLayout = ({children}) => <UIProvider>{children}</UIProvider>

export default PreviewLayout
