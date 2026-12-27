import React from 'react'
import Hook from 'util/hook.cjs'
import config from 'gen/config-client'
const {ADMIN_BASE_URL} = config
import CmsViewContainer from './containers/CmsViewContainer'
import AppLauncher from './components/AppLauncher'
import {Link} from 'client/util/route'
import {_t, registerTrs} from '../../util/i18n.mjs'
import {
    Select,
    SimpleButton,
    SimpleMenu,
    SimpleDialog,
    SimpleMobileStepper,
    SimpleTabs,
    SimpleTab,
    SimpleTabPanel,
    Switch,
    Divider,
    ResponsiveDrawerLayout,
    Typography,
    WebIcon,
    CircularProgress,
    LinearProgress
} from 'ui/admin'
import {translations} from './translations/admin'
import Async from 'client/components/Async'

// loaded on demand - only needed when a page embeds a TypesContainer
const TypesContainer = (props) => <Async {...props}
                                         load={() => import(/* webpackChunkName: "admin" */ 'client/containers/TypesContainer')}/>
import GenericForm from 'client/components/GenericForm'
import {translations as adminTranslations} from 'client/translations/admin'
import Expandable from '../../client/components/Expandable'
import PreviewImage from './components/PreviewImage'
import {client} from '../../client/middleware/graphql'
import ViewToggleButton from '../../client/components/types/ViewToggleButton'
import {
    CMS_VIEWS,
    getCmsView,
    isTreeView,
    isTileFolderView,
    getCmsAddActions,
    toRelativeSlug,
    CmsPageTiles,
    TileGrid
} from './components/CmsFolderView'
import CmsPageTree from './components/CmsPageTree'
import {CmsPageStagingChip, CmsPageStagingPreview} from './components/CmsPageStaging'
import {PREVIEW_WIDTH, PREVIEW_HEIGHT, getImageFromCmsPageItem} from './util/cmsPagePreview'

// url of a page in the editor
const getPageUrl = (pageParams) => slug => cmsPageEditorUrl(toRelativeSlug(slug), pageParams._version)

const renderPagePreview = page => <CmsPageStagingPreview key={page._id} id={page._id} sx={{width: '100%', height: '100%'}}>
    <PreviewImage loading="lazy" alt="" previewWidth={PREVIEW_WIDTH} previewHeight={PREVIEW_HEIGHT}
                  src={getImageFromCmsPageItem(page)}/>
</CmsPageStagingPreview>

// folder of a new page (set by the dialog option slugPrefix, e.g. "new page in this folder" of the tree)
let newPageSlugPrefix = ''
import Util from '../../client/util/index.mjs'
import {CAPABILITY_MANAGE_OTHER_USERS} from '../../util/capabilities.mjs'
import {CAPABILITY_CMS_PAGE_FILES} from './constants/index.mjs'
import {exportCmsPagesAsZip, importCmsPagesFromZip} from './util/cmsPageFilesClient'

registerTrs(translations, 'CmsViewEditorContainer')
registerTrs(adminTranslations, 'AdminTranslations')


const cmsPageEditorUrl = (slug, _version) => {
    return `/${(_version && _version !== 'default' ? '@' + _version + '/' : '')}${slug}`
}


const addAdminComponents = (components) => {
    /* Admin Elements */
    components['AdminExpandable'] = Expandable
    components['AdminSimpleTabs'] = SimpleTabs
    components['AdminSimpleTab'] = SimpleTab
    components['AdminSimpleTabPanel'] = SimpleTabPanel
    components['AdminButton'] = SimpleButton
    components['AdminCircularProgress'] = CircularProgress
    components['AdminLinearProgress'] = LinearProgress
    components['AdminMobileStepper'] = SimpleMobileStepper
    components['AdminDialog'] = SimpleDialog
    components['AdminSelect'] = Select
    components['AdminSwitch'] = Switch
    components['AdminDivider'] = Divider
    components['AdminForm'] = GenericForm
    components['AdminSimpleMenu'] = SimpleMenu
    components['AdminTypography'] = Typography
    components['DrawerLayout'] = ResponsiveDrawerLayout
    components['TypesContainer'] = (props) => <TypesContainer title={false} baseUrl={location.pathname} {...props}/>

}

const setError = (meta, msg) => {
    meta.TypeContainer.setState({
        createEditDialog: false,
        createEditDialogOption: false,
        simpleDialog: {
            title: _t('CmsPageEdit.errorConvertingHtml'),
            actions: [{key: 'close', label: 'Ok'}],
            children: msg
        }
    })
}

const convertHtmlAndSet = ({html, style, script, meta, typeEdit}) => {
    fetch('/lunucapi/url/html', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({html,style,script, mode: 'createTemplate'})
    })
        .then(response => {
            if (!response.ok) {
                throw new Error(`Server error: ${response.status}`);
            }
            return response.json();
        })
        .then(data => {
            console.log("Success:", data)
            if (!data.template || data.error) {
                setError(meta, data.error || '')
            } else {
                let resources
                if(data.resources){
                    resources = JSON.stringify(data.resources.filter(url=>url.startsWith('http')))
                }
                typeEdit.handleSaveData({key: 'save_close'}, {template: data.template, style: data.style, script: data.script, resources})
            }

        })
        .catch(error => {
            console.error("Error:", error)
            setError(meta, error.message)
        })
}

export default () => {

    Hook.on('JsonDom', ({components}) => {
        addAdminComponents(components)
    })

    Hook.on('HomeContainerRender', ({content, match, location, history}) => {

        if(content) {
            if(content.length>0) {
                content.splice(0, content.length)
            }
            content.push(<CmsViewContainer key="widgets" user={_app_.user} match={match} dynamic={true} urlSensitiv={'full'}
                                           location={location} history={history} slug={'system/widget'}/>)
        }
    })

    // app flyout in the admin header: the page system/apps embedded (components/AppLauncher.js)
    Hook.on('HeaderRight', ({headerRight}) => {
        headerRight.push(<AppLauncher key="appLauncher"/>)
    })

    // add entry to main menu
    Hook.on('MenuMenu', ({menuItems}) => {
        menuItems.push({key:'CmsPage',name: _t('CmsMenu.pages'), to: ADMIN_BASE_URL + '/cms', auth: true, icon: <WebIcon/>})
    })

    Hook.on('TypeTableColumns', ({type, columns}) => {
        if (type === 'CmsPage') {
            columns.splice(1, 0, {title: _t('CmsViewEditorContainer.preview'), id: 'preview'})
        }
    })

    //_app_.slugContext = 'proflight'
    // add some extra data to the table
    Hook.on('TypeTable', ({type, dataSource, data, container}) => {
        if (type === 'CmsPage' && window.toolbar.visible) {
            dataSource.forEach((d, i) => {
                if (d.slug) {
                    const item = data.results[i]
                    if( item ) {
                        const slugWithoutSlugContext = toRelativeSlug(item.slug)

                        d.preview =  <Link style={{display:'block', lineHeight: '0'}} to={cmsPageEditorUrl(slugWithoutSlugContext, container.pageParams._version)}>
                            <CmsPageStagingPreview id={item._id} sx={{width: 120, height: 80, maxWidth: '20vw', borderRadius: '0.5rem'}}>
                            <PreviewImage style={{borderRadius:'0.5rem',maxWidth:'20vw',height:'auto'}}
                                 width={120} height={80}
                                 id={'img-'+item._id}
                                 key={'key-'+item._id}
                                 loading="lazy"
                                 previewWidth={item.public ? PREVIEW_WIDTH : 0}
                                 previewHeight={item.public ? PREVIEW_HEIGHT : 0}
                                 src={getImageFromCmsPageItem(item)}/>
                            </CmsPageStagingPreview>
                        </Link>

                        d.slug = <><Link
                            to={cmsPageEditorUrl(slugWithoutSlugContext, container.pageParams._version)}>
                        <span
                            style={{
                                fontWeight: 'bold',
                                cursor: 'pointer',
                                color: 'inherit',
                                textDecoration: 'underline'
                            }}>{slugWithoutSlugContext || <WebIcon/>}</span></Link>
                            <CmsPageStagingChip id={item._id} modifiedAt={item.modifiedAt}/></>
                    }
                }
            })
        }
    })

    // add an entry actions
    Hook.on('TypeTableEntryAction', ({type, actions, item, container}) => {
        if (type === 'CmsPage') {
            actions.push({
                divider:true,
                name: _t('CmsMenu.viewCmsPage'),
                onClick: () => {
                    container.props.history.push(cmsPageEditorUrl(item.slug, container.pageParams._version))
                },
                icon: <WebIcon/>
            })
        }
    })



    // add some extra data to the table
    Hook.on('TypeTableAction', function ({type, actions, multiSelectActions, pageParams, data}) {
        if (type === 'CmsPage') {

            if (Util.hasCapability({userData: _app_.user}, CAPABILITY_CMS_PAGE_FILES)) {
                // pages as files (zip) in the export / import dialog of the list, with the version of the collection
                const exportAction = actions.find(a => a.key === 'export'),
                    importAction = actions.find(a => a.key === 'import')
                if (exportAction) {
                    exportAction.exportZip = ({ids, aiGuide}) => exportCmsPagesAsZip({ids, _version: this.pageParams._version, aiGuide})
                }
                if (importAction) {
                    importAction.importZip = (file, {dryRun, createMissing, force}) =>
                        importCmsPagesFromZip(file, {_version: this.pageParams._version, dryRun, createMissing, force})
                }
            }

            // new page from html / zip (the plain new page is the first action of the list)
            actions.unshift(...getCmsAddActions(this).slice(1))

            // view switch above the list (TypesContainerBeforeRender)
            if (getCmsView(pageParams) === 'image') {
                // found pages (with search / filter, otherwise the tiles of a folder, see TypesContainerBeforeRender)
                this.tableRenderer = () => <TileGrid
                    pages={data.results.filter(item => item).map(item => ({
                        _id: item._id, slug: item.slug, label: toRelativeSlug(item.slug), title: _t(item.name),
                        public: item.public, modifiedAt: item.modifiedAt
                    }))}
                    getPageUrl={getPageUrl(pageParams)}
                    renderPreview={renderPagePreview}/>
            }else{
                delete this.tableRenderer
            }
        }
    })


    //            slug = slug.trim().toLowerCase().replace(/[\W_]+/g,"_")

    // remove cacheKey column
    Hook.on('TypeTableColumns', ({columns}) => {
        for (let i = 0; i < columns.length; i++) {
            const col = columns[i]
            if (col.id === 'cacheKey') {
                columns.splice(i, 1)
                return
            }
        }
    })

    // add default slug
    Hook.on('TypeCreateEditBlur', ({event, type}) => {
        if (type === 'CmsPage' && event.target.name === 'name.'+_app_.lang && event.target.closest) {
            const form = event.target.closest('form')
            const slugInput = form.querySelector('input[name=slug]')

            if (slugInput && (!slugInput.value || slugInput.value === newPageSlugPrefix)) {
                const value = newPageSlugPrefix + event.target.value.trim().toLowerCase().replace(/[\W_]+/g, "_")

                const lastValue = slugInput.value

                setTimeout(() => {
                    const event = new Event('input', {bubbles: true})

                    slugInput.value = value
                    let tracker = slugInput._valueTracker
                    if (tracker) {
                        tracker.setValue(lastValue)
                    }
                    slugInput.dispatchEvent(event)

                    slugInput.focus()
                }, 10)
            }
        }
    })


    Hook.on('TypeCreateEdit', function ({type, props, formFields, dataToEdit, meta, parentRef}) {
        if (type === 'CmsPage') {
            const dialogKey = meta.TypeContainer.state?.createEditDialogOption?.key
            newPageSlugPrefix = (!dataToEdit?._id && meta.TypeContainer.state?.createEditDialogOption?.slugPrefix) || ''

            if (dataToEdit?.slug) {
                dataToEdit.slug = toRelativeSlug(dataToEdit.slug)
            }

            if ( dialogKey === 'convertingHtml'){
                props.title = _t('CmsPageEdit.convertHtml')
                props.actions = []
                props.children = <><CircularProgress color="success" size={40}/>loading....</>
            }else if (dialogKey === 'addFromZip' || dialogKey === 'addFromHtml'){
                const newFields = {slug:formFields.slug,name:formFields.name}

                if(dialogKey === 'addFromZip'){
                    newFields.zip={accept:'zip,application/octet-stream,application/zip,application/x-zip,application/x-zip-compressed',uitype:'upload',required:true,label:'ZIP File',name:'zip',tab:'elements.generalTab'}
                    props.actions = [{key: 'cancel',label: _t('core.cancel')},{key: 'loadZip', label: _t('CmsPageEdit.loadZip'), type: 'primary'}]

                }else{
                    newFields.html={uitype:'htmlEditor',required:true,label:'HTML',name:'html',tab:'elements.generalTab'}
                    props.actions = [{key: 'cancel',label: _t('core.cancel')},{key: 'convertHtml', label: _t('CmsPageEdit.convertHtml'), type: 'primary'}]
                }

                props.children = <>
                    <GenericForm key="CmsPageForm" autoFocus onRef={ref => {
                        if (ref) {
                            parentRef.createEditForm = ref
                        }
                    }} onBlur={event => {
                        Hook.call('TypeCreateEditBlur', {type, event})
                    }} primaryButton={false} fields={newFields}/>
                </>
            }else {
                const newFields = Object.assign({}, formFields)

                delete newFields.template
                delete newFields.script
                delete newFields.serverScript
                delete newFields.manual
                delete newFields.dataResolver
                delete newFields.style


                newFields.selectedTemplate = {
                    enum:[
                        {name:_t('CmsPage.blankPage'),value:'blank'},
                        {name:_t('CmsPage.defaultLayout'),value:'defaultLayout'}
                    ],
                    defaultValue:'blank',
                    required:false,label:'Template',name:'selectedTemplate',tab:'elements.generalTab'}

                // override default
                props.children = [dataToEdit && <Typography key="CmsPageLabel" variant="subtitle1" gutterBottom>
                    <Link
                        style={{color: 'inherit'}}
                        to={cmsPageEditorUrl(dataToEdit.slug, meta.TypeContainer.pageParams._version)}>
                        <span
                            style={{
                                fontWeight: 'bold',
                                cursor: 'pointer',
                                color: 'inherit',
                                textDecoration: 'underline'
                            }}>{_t('CmsPageEdit.goToEditor')}</span></Link>
                </Typography>,
                    <GenericForm key="CmsPageForm" autoFocus onRef={ref => {
                        if (ref) {
                            parentRef.createEditForm = ref
                        }
                    }} onBlur={event => {
                        Hook.call('TypeCreateEditBlur', {type, event})
                    }} primaryButton={false} fields={newFields} values={dataToEdit}/>]
            }
        }
    })


    Hook.on('TypeCreateEditBeforeSave', function ({type,editedData}) {
        if (type === 'CmsPage') {
            const userCanManageOtherUser = Util.hasCapability({userData: _app_.user}, CAPABILITY_MANAGE_OTHER_USERS)
            if (!userCanManageOtherUser && editedData.slug && _app_.slugContext) {
                editedData.slug = Util.removeTrailingSlash(_app_.slugContext+'/' + editedData.slug)
            }
            if(editedData.selectedTemplate){
                editedData.meta = {selectedTemplate:editedData.selectedTemplate}
                delete editedData.selectedTemplate
            }
        }
    })



    Hook.on('TypeCreateEditAction', async ({type, action, typeEdit, meta, createEditForm}) => {
        if (type === 'CmsPage' && action) {
            if (action.key === 'loadZip') {
                const formValidation = createEditForm.validate(createEditForm.state, true, {changeTab: true})
                if (!formValidation.isValid) {
                    console.warn('validation error', formValidation)
                    return
                }
                const files = createEditForm?.state?.fields?.zip?.files || {}
                const fileNames = Object.keys(files)
                if(fileNames.length>0) {
                    const getFileContent = async (fileName) => {
                        const file = fileNames.find(file => file.indexOf(fileName) >= 0)
                        return file ? await files[file].async('string') : ''
                    }
                    const html = await getFileContent('/dist/index.html')
                    if(!createEditForm.state.fields.slug){
                        createEditForm.handleInputChange({
                            target: {
                                name: 'slug',
                                value: fileNames[0].substring(0,fileNames[0].indexOf('/'))
                            }
                        })
                    }

                    if (html) {

                        meta.TypeContainer.setState({
                            createEditDialogOption: {
                                key: 'convertingHtml',
                                disableEscapeKeyDown: true
                            }
                        })

                        convertHtmlAndSet({
                            html,
                            style: await getFileContent('/dist/style.css'),
                            script: await getFileContent('/dist/script.js'),
                            meta, typeEdit
                        })
                    }
                }
            } else if (action.key === 'convertHtml' || action.key === 'loadZip') {
                const formValidation = createEditForm.validate(createEditForm.state, true, {changeTab: true})
                if (!formValidation.isValid) {
                    console.warn('validation error', formValidation)
                    return
                }

                meta.TypeContainer.setState({
                    createEditDialogOption: {
                        key: 'convertingHtml',
                        disableEscapeKeyDown: true
                    }
                })

                convertHtmlAndSet({html:createEditForm.state.fields.html, meta, typeEdit})

            }
        }
    })


    // folder views and view switch above the list
    Hook.on('TypesContainerBeforeRender', function ({type, renderOptions, pageParams}) {
        if (type === 'CmsPage') {
            // folder tree and tiles of a folder load their own data (see TypesContainerOwnDataView)
            if (isTreeView(pageParams)) {
                renderOptions.alternativeView = <CmsPageTree key="cmsPageTree" container={this}
                                                             getPageUrl={getPageUrl(pageParams)}/>
            } else if (isTileFolderView(pageParams)) {
                renderOptions.alternativeView = <CmsPageTiles key="cmsPageTiles" container={this}
                                                              getPageUrl={getPageUrl(pageParams)}
                                                              renderPreview={renderPagePreview}/>
            }
            renderOptions.stack.push(<div key="cmsViewToggle" style={{marginLeft: 'auto'}}>
                <ViewToggleButton value={getCmsView(pageParams)} views={CMS_VIEWS()} onChange={(e, view) => {
                    this.setSettingsForType(type, {view})
                    this.goTo({view, page: 1})
                }}/>
            </div>)
        }
    })

    // the folder tree and the tiles of a folder load their own data (no list query)
    Hook.on('TypesContainerOwnDataView', ({type, pageParams, payload}) => {
        if (type === 'CmsPage' && (isTreeView(pageParams) || isTileFolderView(pageParams))) {
            payload.ownData = true
        }
    })

}
