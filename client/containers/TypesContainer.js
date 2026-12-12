import React from 'react'
import {loadTypeFilesTypes, exportTypeFilesAsZip, importTypeFilesFromZip} from '../util/typeFiles'
import PropTypes from 'prop-types'
import ManageCollectionClones from '../components/types/ManageCollectionClones'
import SyncCollectionDialog from '../components/types/SyncCollectionDialog'
import ExportDialog from '../components/types/ExportDialog'
import ImportDialog from '../components/types/ImportDialog'
import {
    FileCopyIcon,
    DeleteIcon,
    EditIcon,
    Checkbox,
    Chip,
    Typography,
    Switch,
    SimpleSelect,
    TextField,
    SimpleDialog,
    SimpleTable,
    Row,
    Col,
    Stack,
    SimpleSwitch,
    SimpleMenu,
    AppBar,
    Button,
    Toolbar,
    IconButton,
    InputBase,
    FilterListIcon,
    ExpandMoreIcon,
    SaveIcon,
    Divider,
    Paper,
    SyncIcon,
    Tooltip,
    InfoIcon
} from 'ui/admin'
import Util from 'client/util/index.mjs'
import TypeEdit from 'client/components/types/TypeEdit'
import config from 'gen/config-client'
import Hook from 'util/hook.cjs'
import {
    getTypes,
    getTypeQueries, getSubscribeQuery,
} from 'util/types.mjs'
import {
    checkFieldType,
    getFormFieldsByType,
    typeDataToLabel,
    addAlwaysUpdateData, hasFieldsForBulkEdit
} from 'util/typesAdmin.mjs'
import {withKeyValues} from 'client/containers/generic/withKeyValues'
import {getImageTag} from 'client/util/media'
import {deepMerge} from 'util/deepMerge.mjs'
import DomUtil from 'client/util/dom.mjs'
import {_t} from 'util/i18n.mjs'
const {ADMIN_BASE_URL, LANGUAGES} = config
import {COLLECTIONS_QUERY} from '../constants/admin.mjs'
import GenericForm from '../components/GenericForm'
import {client, clearFetchById} from '../middleware/graphql'
import styled from '@emotion/styled'
import {
    CAPABILITY_BULK_EDIT,
    CAPABILITY_BULK_EDIT_SCRIPT,
    CAPABILITY_MANAGE_COLLECTION,
    CAPABILITY_ADMIN_OPTIONS
} from '../../util/capabilities.mjs'
import SelectCollection from '../components/types/SelectCollection'
import {parseOrElse} from '../util/json.mjs'
import {isFieldVisibleForCurrentUser} from '../util/user.mjs'
import BulkEdit from '../components/BulkEdit'
import JsonViewer from "../../extensions/cms/components/JsonViewer";
import SearchHistoryPopper from '../components/SearchHistoryPopper'
import {addToSearchHistory} from '../util/searchHistory.mjs'

const EXPORT_BATCH_SIZE = 200
const toIntOr = (v, def) => {
    const n = parseInt(v)
    return isNaN(n) || n < 1 ? def : n
}


const DEFAULT_RESULT_LIMIT = 10

const StyledTableContentEllipsis = styled('div')({
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    maxWidth: 200
})

const StyledTableContent = styled('div')({
    overflowX: 'hidden',
    overflowY: 'auto',
    maxWidth: 600,
    maxHeight: 250
})

const StyledTableScript = styled('span')({
    fontFamily: '"Courier 10 Pitch", Courier, monospace',
    fontSize: '85%'
})


const StyledDebugLabel = styled('div')({
    fontSize: '0.7rem',
    fontWeight: 600,
    textTransform: 'uppercase',
    letterSpacing: '0.04em',
    opacity: 0.6,
    marginBottom: '0.15rem'
})

const StyledDebugList = styled('div')({
    display: 'flex',
    flexDirection: 'column',
    gap: '0.75rem',
    maxHeight: '60vh',
    overflowY: 'auto'
})

const StyledDebugEntry = styled('div')({
    borderLeft: '2px solid rgba(0,0,0,0.12)',
    paddingLeft: '0.75rem'
})

const StyledDebugMessage = styled('div')({
    fontFamily: '"Courier 10 Pitch", Courier, monospace',
    fontSize: '85%',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word'
})

const StyledDebugJson = styled('div')({
    marginTop: '0.25rem',
    padding: '0.5rem',
    borderRadius: '4px',
    backgroundColor: 'rgba(0,0,0,0.03)',
    overflowX: 'auto'
})

function getFieldTitle(type, field) {
    return _t(`${type}.field.${field.name}`, null, (field.label || field.name) + (field.localized ? ' [' + _app_.lang + ']' : ''));
}

const MAX_RECENT_TYPES = 8
// the list of recent types is saved with a delay, so quick switching between types
// does not cause a mutation per navigation (unmount / beforeunload save anyway)
const RECENT_TYPES_SAVE_DELAY = 5000
// debounce for setSettingsForType(..., {lazy: true})
const LAZY_SETTINGS_SAVE_DELAY = 5000
// search history of the filter field (per type)
const MAX_FILTER_HISTORY = 30
const MAX_FILTER_HISTORY_VISIBLE = 12

class TypesContainer extends React.Component {


    types = null
    pageParams = null
    createEditForm = null
    typesToSelect = []
    settings = {}
    subscriptions = {}

    constructor(props) {
        super(props)

        this.types = getTypes()
        this.parseSettings(props)

        this.pageParams = this.determinePageParams(props)
        this.trackRecentType(this.pageParams.type)

        // initial state
        this.state = {
            opener: this.pageParams.opener,
            type: this.pageParams.type,
            meta: this.pageParams.meta,
            selectAllRows: false,
            selectedRows: {},
            confirmDialog: {open:false},
            viewSettingDialog: undefined,
            viewSyncDialog: undefined,
            viewFilterDialog: undefined,
            manageColDialog: undefined,
            confirmCloneColDialog: undefined,
            dataToBulkEdit: null,
            createEditDialog: undefined,
            createEditDialogOption: null,
            dataToEdit: null,
            data: null,
            collectionName: '',
            collectionEmpty: false,
            simpleDialog: false,
            filter: this.pageParams.filter,
            filterHistoryOpen: false,
            filterHistoryIndex: -1
        }

        // prepare list with types for select box
        Object.keys(this.types).sort().map((k) => {
            if (!this.settings[k] || !this.settings[k].hide) {
                const t = this.types[k]
                this.typesToSelect.push({value: k, name: k, hint: t.usedBy && 'used by ' + t.usedBy.join(',')})
            }
        })
    }

    parseSettings(props) {
        const pendingRecentTypes = this._recentTypesSaveTimeout && this.settings.recentTypes
        this.settings = Object.assign({}, props.keyValueMap.TypesContainerSettings)
        if (this._lazySettings) {
            // lazy changes that are not saved yet: keep them on top of the new value
            Object.keys(this._lazySettings).forEach(key => {
                this.settings[key] = Object.assign({}, this.settings[key], this._lazySettings[key])
            })
        }
        if (pendingRecentTypes) {
            // not saved yet (debounced): keep the local list
            this.settings.recentTypes = pendingRecentTypes
        }
    }

    // options.lazy: only keep the change locally and save it debounced (or with the next normal save,
    // on unmount / unload). For values that change often and need no re-render, e.g. the open folder.
    setSettingsForType(type, settings, options) {
        const key = type + (this.pageParams.meta ? '-' + this.pageParams.meta : '')
        this.settings[key] = Object.assign({}, this.settings[key], settings)

        if (options?.lazy) {
            this._lazySettings = this._lazySettings || {}
            this._lazySettings[key] = Object.assign({}, this._lazySettings[key], settings)
            clearTimeout(this._lazySettingsTimeout)
            this._lazySettingsTimeout = setTimeout(() => this.saveSettings(), LAZY_SETTINGS_SAVE_DELAY)
        } else {
            this.saveSettings()
        }
    }

    getSettingsForType(type, meta) {
        const key = type + (meta ? '-' + meta : '')
        return this.settings[key] || {}
    }

    // remember the most recently opened types (stored per user in TypesContainerSettings)
    trackRecentType(type, save) {
        if (!type || this.props.fixType || !this.types[type]) {
            return
        }
        const before = this.settings.recentTypes || []
        if (before[0] === type) {
            // already the most recent one: nothing changed
            return
        }
        this.settings.recentTypes = [type, ...before.filter(t => t !== type)].slice(0, MAX_RECENT_TYPES)
        if (save) {
            // debounced (and outside of the render cycle); saveSettings only writes when the value differs
            clearTimeout(this._recentTypesSaveTimeout)
            this._recentTypesSaveTimeout = setTimeout(() => {
                this._recentTypesSaveTimeout = null
                this.saveSettings()
            }, RECENT_TYPES_SAVE_DELAY)
        }
    }

    renderRecentTypes(currentType) {
        const recent = (this.settings.recentTypes || []).filter(t =>
            this.types[t] && !(this.settings[t] && this.settings[t].hide))
        if (recent.length < 2) {
            return null
        }
        return <div style={{display: 'flex', flexWrap: 'wrap', gap: '6px', marginRight: '8px'}}>
            {recent.map(t => <Chip key={t}
                                   size="small"
                                   label={t}
                                   sx={{m: 0}}
                                   color={t === currentType ? 'primary' : 'default'}
                                   variant={t === currentType ? 'filled' : 'outlined'}
                                   onClick={t === currentType ? undefined : () => {
                                       this.handleTypeChange({target: {value: t}})
                                   }}/>)}
        </div>
    }

    saveSettings() {
        // a full save contains the lazy changes as well
        clearTimeout(this._lazySettingsTimeout)
        this._lazySettingsTimeout = null
        this._lazySettings = null
        const value = JSON.stringify(this.settings)
        if (value !== JSON.stringify(this.props.keyValueMap.TypesContainerSettings)) {
            console.log(`save TypesContainerSettings`)
            this.props.setKeyValue({key: 'TypesContainerSettings', value})
        }
    }


    componentDidMount() {
        this.getData(this.pageParams, true)
        loadTypeFilesTypes().then(typeFilesTypes => {
            if (!this._typeFilesUnmounted) {
                this.setState({typeFilesTypes})
            }
        })
        if (this.props.onRef)
            this.props.onRef(this)

        this._handleWindowClose = this.handleWindowClose.bind(this)
        this._urlChanged = this.urlChanged.bind(this)
        window.addEventListener('beforeunload', this._handleWindowClose)
        window.addEventListener('popstate', this._urlChanged)
        if(this.pageParams.open){
            const queries = getTypeQueries(this.pageParams.type)
            client.query({
                fetchPolicy: 'network-only',
                query: queries.query,
                // meta (e.g. name of the generic type) like in the list, otherwise references are not resolved
                variables: {filter: `_id==${this.pageParams.open}`, meta: this.pageParams.meta, _version: this.pageParams._version}
            }).then(response => {
                const storeKey = this.getStoreKey(this.pageParams.type)
                this.setState({createEditDialog: true, dataToEdit: response.data[storeKey].results[0]})

            }).catch(error => {
                console.log(error.message)
            })
        }
    }

    componentWillUnmount() {
        this._typeFilesUnmounted = true
        // the pending recent types are part of this.settings, saved below
        clearTimeout(this._recentTypesSaveTimeout)
        setTimeout(() => {
            this.saveSettings()
        }, 1)
        window.removeEventListener('beforeunload', this._handleWindowClose)
        window.removeEventListener('popstate', this._urlChanged)
        clearFetchById('TypesContainer')
        this.removeSubscriptions()
    }

    handleWindowClose() {
        this.saveSettings()
    }

    urlChanged() {
        // back / forward: shouldComponentUpdate reads the params from the url again
        // and syncs the filter input and the data (also when the filter got removed)
        this.setState({})
    }


    shouldComponentUpdate(props, state) {
        const settingsChanged = this.props.keyValueMap.TypesContainerSettings !== props.keyValueMap.TypesContainerSettings
        const pageParams = this.determinePageParams(props),
            typeChanged = this.pageParams.type !== pageParams.type,
            metaChanged = this.pageParams.meta !== pageParams.meta,
            filterChanged = this.pageParams.filter !== pageParams.filter

        if (settingsChanged) {
            this.parseSettings(props)
        }
        if (/*settingsChanged ||*/
            this.props.settings !== props.settings ||
            this.props.baseFilter !== props.baseFilter ||
            this.pageParams.page !== pageParams.page ||
            typeChanged ||
            metaChanged ||
            this.pageParams._version !== pageParams._version ||
            this.pageParams.limit !== pageParams.limit ||
            this.pageParams.sort !== pageParams.sort ||
            this.pageParams.view !== pageParams.view ||
            this.pageParams.baseFilter !== pageParams.baseFilter ||
            this.pageParams.prettyFilter !== pageParams.prettyFilter ||
            filterChanged) {

            this.pageParams = pageParams
            if (typeChanged) {
                this.trackRecentType(pageParams.type, true)
            }
            if ((filterChanged || typeChanged || metaChanged) && state.filter !== pageParams.filter) {
                // keep the filter input in sync with the applied filter (url / type settings), otherwise a filter
                // can be active without being visible in the input. Set directly on the next state (see below).
                state.filter = pageParams.filter
            }
            if ((typeChanged || metaChanged) && (state.selectAllRows || Object.keys(state.selectedRows).length > 0)) {
                // the selection belongs to the previous type: drop it. Set directly on the next state
                // (setState is not allowed here); React keeps it even if no render follows.
                state.selectedRows = {}
                state.selectAllRows = false
            }
            this.getData(pageParams, true, typeChanged || metaChanged)

            // Alternative views (grid / tree of media) load their own data, so nobody would set the state and
            // the list, the filter chips and the view would keep the old params until a page reload.
            // The table re-renders when getData sets the data (no extra render with the old data).
            // (Not on a type change: the old data does not fit the new type.)
            const view = this.getSettingsForType(pageParams.type, pageParams.meta).view
            return !(typeChanged || metaChanged) && (view === 'grid' || view === 'tree')
        }

        return this.state !== state ||
            this.state.data !== state.data ||
            this.state.filter !== state.filter ||
            this.state.selectedRows !== state.selectedRows ||
            this.props.location.href !== props.location.href ||
            this.props.baseFilter !== props.baseFilter ||
            settingsChanged
    }

    renderTable(columns, typeSettings, filterActive) {
        const {data, selectedRows} = this.state
        if (data) {

            const {type, page, limit, sort, _version} = this.pageParams
            const fields = this.types[type].fields, dataSource = []

            const columnsFiltered = [], columnsMap = {}

            // filter: Show only the cols that are marked as active
            columns.forEach((col) => {
                columnsMap[col.id] = this.isColumnActive(type, col.id)
                if (columnsMap[col.id]) {
                    columnsFiltered.push(col)
                }
            })

            if (data.results) {
                data.results.forEach(item => {
                    if (!item) return
                    const dynamic = {}

                    if (columnsMap['check']) {
                        // add a checkbox to the first column
                        dynamic.check = <Checkbox
                            checked={!!selectedRows[item._id]}
                            onChange={this.handleRowSelect.bind(this)}
                            value={item._id}
                        />
                    }

                    fields.forEach(field => {
                        if (columnsMap[field.name]) {
                            let fieldValue = item[field.name]
                            if (field.alwaysLoad === false) {
                                dynamic[field.name] = '...'
                            } else if (field.reference) {
                                if (fieldValue) {
                                    if (fieldValue.constructor === Array) {
                                        if (field.type === 'Media') {
                                            dynamic[field.name] = fieldValue.reduce((s, i) => {
                                                s.push(getImageTag(i, {size:'avatar',key: i._id, height: 40}))
                                                return s
                                            }, [])
                                        } else {
                                            dynamic[field.name] = fieldValue.reduce((s, i) => {
                                                if (i) {
                                                    return s + (s !== '' ? ', ' : '') + typeDataToLabel(i, field.pickerField)
                                                } else {
                                                    return 'Broken reference?'
                                                }
                                            }, '')
                                        }


                                    } else {
                                        if (field.type === 'Media') {
                                            dynamic[field.name] = getImageTag(fieldValue, {size:'avatar',height: 40})
                                        } else {
                                            if (field.fields) {
                                                let str = ''
                                                field.fields.forEach(f => {
                                                    if(!fieldValue[f]){
                                                        return
                                                    }
                                                    if (str) str += ', '
                                                    if (fieldValue[f].constructor === Object) {
                                                        str += fieldValue[f][_app_.lang]
                                                    } else {
                                                        str += fieldValue[f]
                                                    }


                                                })
                                                dynamic[field.name] = str
                                            } else {
                                                dynamic[field.name] = typeDataToLabel(fieldValue, field.pickerField)
                                            }
                                        }
                                    }
                                }
                            } else if (field.type === 'Boolean') {
                                dynamic[field.name] = <Switch name={field.name}
                                                              onChange={e => this.handleDataChange.bind(this)(e, item, field)}
                                                              checked={!!fieldValue}/>
                            } else if (field.uitype === 'image') {
                                dynamic[field.name] =
                                    <img style={{height: '40px'}}
                                         src={fieldValue}/>
                            }else if(field.uitype==='ip'){

                                dynamic[field.name] = <a target="_blank" rel="noreferrer" href={`/system/iplocation?ip=${fieldValue}&preview=true`}>
                                <span
                                    style={{
                                        fontWeight: 'bold',
                                        cursor: 'pointer',
                                        textDecoration: 'underline'
                                    }}>{fieldValue}</span></a>

                            } else if (['json', 'editor', 'jseditor'].indexOf(field.uitype) >= 0) {
                                if (fieldValue && fieldValue.constructor === String) {
                                    if (fieldValue.length > 50) {
                                        dynamic[field.name] = <StyledTableScript>
                                            {fieldValue.substring(0, 20) + '...' + fieldValue.substring(fieldValue.length - 20)}
                                        </StyledTableScript>
                                    } else {
                                        dynamic[field.name] = <StyledTableScript>{fieldValue}</StyledTableScript>
                                    }
                                } else {
                                    dynamic[field.name] = ''
                                }

                            } else if (field.uitype === 'datetime') {
                                dynamic[field.name] = Util.formattedDatetime(fieldValue)
                            } else if (field.uitype === 'password') {
                                dynamic[field.name] = '••••••'
                            } else {
                                if (field.localized) {
                                    if(this.settings.showTranslations) {
                                        const langVar = []

                                        LANGUAGES.map(lang => {
                                            langVar.push(<StyledTableContentEllipsis key={lang}>
                                                <Typography mb={0} variant="body2" component="span"
                                                            color="text.disabled">{lang}:</Typography> <span
                                                onBlur={e => this.handleDataChange.bind(this)(e, item, field, lang)}
                                                suppressContentEditableWarning
                                                dangerouslySetInnerHTML={{
                                                    __html: fieldValue && fieldValue[lang]
                                                }}
                                                contentEditable/>
                                            </StyledTableContentEllipsis>)
                                        })
                                        dynamic[field.name] = langVar
                                    }else{
                                        dynamic[field.name] = fieldValue && fieldValue[_app_.lang]
                                    }
                                } else {
                                    if (fieldValue && fieldValue.constructor === Array) {
                                        if(field.enum && !field._enumMap){

                                            if(field.enum==='$TYPES'){
                                                field.enum = Object.keys(getTypes())
                                            }
                                            field._enumMap = field.enum.reduce( (acc,f)=>{
                                                acc[f.value || f] = f.name || f
                                                return acc
                                            },{})
                                        }
                                        dynamic[field.name] = fieldValue.map(e =>
                                            <Chip key={e} label={field._enumMap?field._enumMap[e] || e:e}/>
                                        )
                                    } else {
                                        if(field.enum){
                                            if(fieldValue) {
                                                const enumEntry = field.enum.find(f => f.value == fieldValue)

                                                dynamic[field.name] = enumEntry && enumEntry.name ? enumEntry.name : _t(`${type}.field.${field.name}.enum.${fieldValue}`,{},fieldValue)
                                            }
                                        }else if (field.access && field.access.ui && field.access.ui.role && !Util.hasCapability(_app_.user, field.access.ui.role)){
                                            dynamic[field.name] = fieldValue
                                        }else {
                                            dynamic[field.name] =
                                                <StyledTableContent
                                                    onBlur={e => this.handleDataChange.bind(this)(e, item, field)}
                                                    suppressContentEditableWarning contentEditable
                                                    dangerouslySetInnerHTML={{
                                                        __html: fieldValue
                                                    }}/>
                                        }
                                    }
                                }
                            }
                        }
                    })

                    if (columnsMap['_user']) {
                        dynamic._user = (item.createdBy ? item.createdBy.username : '???')
                    }
                    if (columnsMap['modifiedAt']) {
                        dynamic.modifiedAt = (item.modifiedAt ? Util.formattedDatetime(item.modifiedAt) : '')
                    }
                    if (columnsMap['_date']) {
                        dynamic._date =
                            <span><span>{Util.formattedDateFromObjectId(item._id)}</span><br/><small>{item._id}</small></span>
                    }
                    if (columnsMap['_action']) {

                        const entryActions = [{
                            name: _t('TypesContainer.editEntry'),
                            disabled: (item.status == 'deleting' || item.status == 'updating'),
                            onClick: this.handleEditDataClick.bind(this, item, {}),
                            icon: <EditIcon/>
                        }]

                        if (this.types[type].entryClonable) {
                            entryActions.push(
                                {
                                    name: _t('TypesContainer.cloneEntry'),
                                    disabled: (item.status == 'deleting' || item.status == 'updating'),
                                    onClick: this.handleCopyClick.bind(this, item, fields),
                                    icon: <FileCopyIcon/>
                                })
                        }

                        entryActions.push({
                            name: _t('TypesContainer.deleteEntry'),
                            disabled: (item.status == 'deleting' || item.status == 'updating'),
                            onClick: this.handleDeleteDataClick.bind(this, [item]),
                            icon: <DeleteIcon/>
                        })


                        entryActions.push(
                            {
                                divider:true,
                                name: _t('TypesContainer.exportEntry'),
                                disabled: (item.status == 'deleting' || item.status == 'updating'),
                                onClick: () => this.setState({exportDialog: {ids: [item._id], single: true}}),
                                icon: 'download'
                            })

                        if (this.types[type].collectionClonable && this.types[type].entryClonable) {
                            entryActions.push(
                                {
                                    divider:true,
                                    name: _t('TypesContainer.syncEntry'),
                                    disabled: (item.status == 'deleting' || item.status == 'updating'),
                                    onClick: this.handleSyncClick.bind(this, item),
                                    icon: <SyncIcon/>
                                })
                        }
                        Hook.call('TypeTableEntryAction', {type, actions: entryActions, item, container: this})

                        dynamic._action = <SimpleMenu mini items={entryActions}/>

                    }
                    dataSource.push(dynamic)
                })
            }
            const asort = sort.split(' ')

            const capaManageCollections = Util.hasCapability({userData: _app_.user}, CAPABILITY_MANAGE_COLLECTION)


            /* HOOK */
            Hook.call('TypeTable', {type, dataSource, data, fields, container: this})

            const selectedLength = Object.keys(this.state.selectedRows).length
            const actions = [
                {
                    icon: 'add',
                    name: _t('TypesContainer.addNew', {type}), onClick: () => {
                        setTimeout(() => {
                            this.setState({createEditDialog: true})
                        }, 0)

                    }
                },
                {
                    divider:true,
                    key: 'export',
                    name: _t('ExportDialog.action'), icon:'download', onClick: () => {
                        this.setState({exportDialog: true})
                    }
                },
                {
                    key: 'import',
                    name: _t('ImportDialog.action'), icon:'upload', onClick: () => {
                        this.setState({importDialog: true})
                    }
                },
                {
                    divider:true,
                    name: _t('TypesContainer.tableSettings'), onClick: () => {
                        this.setState({viewSettingDialog: true})
                    },
                    icon:'displaySetting'
                },
                {
                    name: _t('TypesContainer.refresh'), onClick: () => {
                        this.getData(this.pageParams, false)
                    },
                    icon:'refresh'
                }]

            if (this.types[type].collectionClonable) {
                actions.push({

                    divider:true,
                    name: _t('TypesContainer.createNewVersion'), onClick: () => {
                        this.setState({confirmCloneColDialog: true})
                    }, icon:'addList'
                })
                actions.push({
                    name: _t('TypesContainer.manageVersion'), onClick: () => {
                        this.setState({manageColDialog: true})
                    }, icon:'editList'
                })
            }

            const multiSelectActions = [{name: _t('TypesContainer.delete'), value: 'delete', icon: 'delete'}]

            if(Util.hasCapability({userData: _app_.user}, CAPABILITY_BULK_EDIT) && hasFieldsForBulkEdit(type)){
                multiSelectActions.push( {name: _t('TypesContainer.bulkEdit'), value: 'edit', icon: 'edit'})
            }

            if(Util.hasCapability({userData: _app_.user}, CAPABILITY_BULK_EDIT_SCRIPT)){
                multiSelectActions.push( {name: _t('TypesContainer.bulkEditScript'), value: 'editScript', icon: 'code'})
            }


            // one export dialog for the selected entries (also offers files as zip, see api/util/typeFiles.mjs)
            multiSelectActions.push({name: _t('ExportDialog.exportSelected'), value: 'export', icon: 'download'})

            Hook.call('TypeTableAction', {type, actions, multiSelectActions, pageParams: this.pageParams, data}, this)
            // hooks can set toCsv / keepFields on the export action (e.g. GenericData)
            this.exportAction = actions.find(a => a.key === 'export') || null
            // hooks can set knownFields on the import action (fields that are not fields of the type, e.g. GenericData)
            this.importAction = actions.find(a => a.key === 'import') || null
            const actionColumn = columnsFiltered.find(c => c.id === '_action')
            if (actionColumn) {
                actionColumn.title = <SimpleMenu items={actions}/>
            }
            const table = <SimpleTable key="typeTable"
                                title=""
                                style={{flex:1}}
                                tableRenderer={this.tableRenderer}
                                tableRenderOption={typeSettings.tableRenderOption}
                                onRowClick={this.handleRowClick.bind(this)}
                                dataSource={dataSource}
                                columns={columnsFiltered}
                                count={data.total}
                                rowsPerPage={limit} page={page}
                                orderBy={asort[0]}
                                header={this.types[type].collectionClonable &&
                                    capaManageCollections &&
                                    <SelectCollection type={type}
                                                      onChange={(e) => {
                                                          this.goTo({_version: e.target.value})
                                                          this.setSettingsForType(type, {_version: e.target.value})
                                                      }}
                                                      _version={_version} />
                                }
                                actions={actionColumn?null:actions}
                                stickyFooter={selectedLength > 0}
                                footer={<div style={{display: 'flex', alignItems: 'center', minHeight: '48px'}}>
                                    <p style={{marginRight: '2rem'}}>{_t('TypesContainer.selectedRows', {count: selectedLength})}</p>{selectedLength ?
                                    <SimpleSelect
                                        label={_t('TypesContainer.multiSelectAction')}
                                        value=""
                                        style={{marginBottom: 0, marginTop: 0}}
                                        onChange={this.handleBatchAction.bind(this)}
                                        items={multiSelectActions}
                                    /> : ''}
                                </div>}
                                orderDirection={asort.length > 1 && asort[1] || null}
                                onSort={this.handleSortChange}
                                onChangePage={this.handleChangePage.bind(this)}
                                onChangeRowsPerPage={this.handleChangeRowsPerPage.bind(this)}/>

            if (dataSource.length > 0) {
                return table
            }

            // nothing to show: say why and offer a way out instead of an empty table
            return <React.Fragment key="typeTableEmpty">
                {table}
                <Stack sx={{alignItems: 'center', gap: 1.5, py: 6, color: 'text.secondary'}}>
                    <Typography variant="subtitle1" sx={{fontWeight: 600, color: 'text.primary'}}>
                        {_t(filterActive ? 'TypesContainer.noResults' : 'TypesContainer.noEntries')}
                    </Typography>
                    {filterActive &&
                        <Button variant="outlined" size="small" onClick={() => this.resetFilters()}>
                            {_t('TypesContainer.filter.resetShort')}
                        </Button>}
                </Stack>
            </React.Fragment>

        }

        return null
    }


    render() {
        const startTime = new Date()
        const {
            simpleDialog,
            dataToEdit,
            createEditDialog,
            viewSettingDialog,
            viewFilterDialog,
            viewSyncDialog,
            dataToSync,
            confirmCloneColDialog,
            manageColDialog,
            dataToBulkEdit,
            confirmDialog,
            createEditDialogOption
        } = this.state
        const {title} = this.props
        const {type, fixType,_version} = this.pageParams
        const columns = this.getTableColumns(type)
        if (!this.types[type]) {
            return <>
                <Typography variant="subtitle1" color="error">Type {type} does not
                    exist.
                    Types can be specified in an extension. Please select another type.</Typography>
                <SimpleSelect
                    value={type}
                    onChange={this.handleTypeChange}
                    searchable
                    items={this.typesToSelect}/>
            </>
        }


        let prettyFilter = this.getPrettyFilter()


        let viewSettingDialogProps, editDialogProps, manageColDialogProps, viewFilterDialogProps

        if (viewFilterDialog !== undefined) {

            const formFields = getFormFieldsByType(type), filterFields = {}


            columns.map(c => {
                const id = c.sortid || c.id
                if (formFields[id] && formFields[id].type !== 'Object' && formFields[id].uitype !== 'password' && this.isColumnActive(type, id)) {
                    const filterField = Object.assign({}, formFields[id])
                    filterField.fullWidth = true
                    delete filterField.tab
                    delete filterField.required
                    if (['editor', 'json'].indexOf(filterField.uitype) >= 0) {
                        filterField.uitype = 'text'
                    }

                    filterFields[id] = filterField
                }
            })

            const dateField = {
                label: 'Erstellungszeit von',
                name: '_idFrom',
                type: 'Float',
                uitype: 'datetime'
            }

            filterFields._idFrom = dateField
            filterFields._idTo = Object.assign({}, dateField, {label: 'Erstellungszeit bis', name: '_idTo'})


            Hook.call('TypesContainerBeforeFilterDialog', {type, filterFields}, this)


            let formRef
            viewFilterDialogProps = {
                title: 'Filter',
                maxWidth: 'md',
                fullWidth: true,
                open: this.state.viewFilterDialog,
                onClose: () => {
                    prettyFilter = formRef.state.fields

                    this.setState({viewFilterDialog: false}, () => {
                        const filter = this.prettyFilterToStringFilter(prettyFilter)
                        this.goTo({page: 1, prettyFilter: filter ? JSON.stringify(prettyFilter) : ''})
                    })

                },
                actions: [{
                    key: 'ok',
                    label: 'Ok',
                    type: 'primary'
                }],
                children: <div>
                    <GenericForm primaryButton={false} onRef={(e) => {
                        formRef = e
                    }} fields={filterFields} values={prettyFilter}/>
                </div>
            }
        }

        if (viewSettingDialog !== undefined) {
            viewSettingDialogProps = {
                title: _t('TypeContainer.viewSettings'),
                maxWidth: 'md',
                fullWidth: true,
                open: this.state.viewSettingDialog,
                onClose: this.handleViewSettingClose,
                actions: [{
                    key: 'ok',
                    label: 'Ok',
                    type: 'primary'
                }],
                children: <div>
                    <Typography variant="subtitle1" component="h2" gutterBottom>{_t('TypeContainer.availableColumns')}</Typography>
                    {columns &&
                        columns.map(c => {
                            return <div key={c.id}><SimpleSwitch disabled={!!this.props.settings}
                                                                 label={c.label || c.title} name={c.id}
                                                                 onChange={(e) => {
                                                                     this.handleViewSettingChange.bind(this)(e, type)
                                                                 }}
                                                                 checked={this.isColumnActive(type, c.id)}/></div>
                        })
                    }
                    <Divider sx={{ mt: 2, mb: 2 }}></Divider>
                    <SimpleSwitch label={_t('TypeContainer.showTranslations')}
                                  name="translations"
                                  onChange={() => {
                                      this.settings.showTranslations = !this.settings.showTranslations
                                      this.forceUpdate()
                                  }}
                                  checked={this.settings.showTranslations}/>
                </div>
            }
        }

        if (createEditDialog !== undefined) {

            editDialogProps = {
                client,
                type,
                title: type,
                open: createEditDialog,
                onClose: this.handleCreateEditData.bind(this),
                updateData: this.updateData.bind(this),
                createData: this.createData.bind(this),
                dataToEdit,
                meta: {TypeContainer: this},
                navigation: this.getEditNavigation(dataToEdit, createEditDialogOption),
                onNavigate: this.handleEditNavigate,
                ...(createEditDialogOption && createEditDialogOption.constructor === Object ? createEditDialogOption: {})
            }
        }

        if (manageColDialog !== undefined) {
            manageColDialogProps = {
                title: _t('TypesContainer.manageVersion'),
                fullScreen: true,
                open: this.state.manageColDialog,
                onClose: this.handleViewCollectionClose,
                actions: [{
                    key: 'ok',
                    label: 'Ok',
                    type: 'primary'
                }],
                children: <ManageCollectionClones type={type}/>
            }
        }
        const selectedLength = Object.keys(this.state.selectedRows).length
        const {description, searchOnKeyDown} = this.types[type]

        const typeSettings = this.getSettingsForType(type, this.pageParams.meta)
        let savedQueries = typeSettings.savedQueries
        if (!savedQueries) {
            savedQueries = []
        }

        const filterHistory = this.getVisibleFilterHistory(typeSettings)

        const renderOptions = {stack:[]}

        Hook.call('TypesContainerBeforeRender', {type,renderOptions,typeSettings,_version,pageParams:this.pageParams}, this)

        // one chip per criterion (removable on its own) and a chip to add another one
        const filterChips = prettyFilter ? this.prettyFilterChips(prettyFilter) : []
        const openFilterDialog = () => this.setState({viewFilterDialog: true})
        // the gap spaces the chips: the margins of the theme (chips, buttons) would shift them out of line,
        // so they are reset on the elements themselves (a rule on the parent loses against the theme)
        renderOptions.stack.unshift(<Stack key="activeFilters" direction="row"
                                           sx={{flexWrap: 'wrap', alignItems: 'center', gap: 1}}>
            {filterChips.map(chip => <Chip
                key={chip.key}
                size="small"
                label={chip.label}
                onClick={openFilterDialog}
                onDelete={chip.removable ? () => this.removePrettyFilterKey(chip.key) : undefined}
                variant="outlined"
                color="primary"
                sx={{m: 0}}
            />)}
            <Chip
                size="small"
                icon={<FilterListIcon/>}
                label={_t('TypesContainer.filter.add')}
                onClick={openFilterDialog}
                variant="outlined"
                sx={{m: 0}}
            />
            {(filterChips.length > 1 || this.pageParams.filter) &&
                <Button size="small" sx={{m: 0, height: 30, minWidth: 0, px: 1.5}}
                        onClick={() => this.resetFilters()}>{_t('TypesContainer.filter.reset')}</Button>}
        </Stack>)

        const content = [
            !title && !this.pageParams.title ? null :
                <Typography key="typeTitle" variant="h3"
                            gutterBottom>{title || this.pageParams.title}</Typography>,
            description ?
                <Typography key="typeDescription" variant="subtitle1" gutterBottom>{description}</Typography> : null,
            <div key="typeHeader">
                <Row spacing={2}>
                    {!fixType &&
                        <Col md={6}>
                            <SimpleSelect
                                value={type}
                                sx={{m: 0}}
                                onChange={this.handleTypeChange}
                                searchable
                                items={this.typesToSelect}
                            />
                        </Col>
                    }
                    <Col xs={12} md={(fixType ? 12 : 6)} align="right">

                        <Paper elevation={1}
                               component="form"
                               ref={this.filterAnchorRef}
                               sx={{p: '2px 4px', display: 'flex', alignItems: 'center'}}>
                            <InputBase
                                value={this.state.filter}
                                onChange={(e) => {
                                    this.setState({filter: e.target.value, filterHistoryOpen: true, filterHistoryIndex: -1})
                                    if(searchOnKeyDown!==false) {
                                        this.handleFilter({value: e.target.value, target: e.target}, false)
                                    }
                                }}
                                onFocus={() => {
                                    this.setState({filterHistoryOpen: true, filterHistoryIndex: -1})
                                }}
                                onBlur={() => {
                                    this.setState({filterHistoryOpen: false})
                                    // only remember filters that were actually applied
                                    this.addFilterToHistory(this.pageParams.filter)
                                }}
                                onKeyDown={(e) => {
                                    this.handelFilterKeyDown(e, e.target.value, filterHistory)
                                }}
                                sx={{ml: 1, flex: 1}}
                                placeholder={_t('TypesContainer.filter')}
                            />
                            <Tooltip arrow title={this.renderFilterHelp()}>
                                <IconButton sx={{p: '10px'}}>
                                    <InfoIcon fontSize="small"/>
                                </IconButton>
                            </Tooltip>
                            {(this.state.filter || savedQueries.length > 0) &&
                                <SimpleMenu key="menu" mini icon={<ExpandMoreIcon/>} items={[
                                    (this.state.filter ? {
                                        name: _t('TypesContainer.saveQuery'),
                                        onClick: () => {
                                            this.setSettingsForType(type, {savedQueries: [...savedQueries,{query: this.state.filter}]})
                                        },
                                        icon: <SaveIcon/>
                                    } : null),
                                    ...(savedQueries.map(f => {
                                        return {
                                            name: f.query,
                                            actions: 22,
                                            onClick: () => {
                                                this.setState({filter: f.query})
                                                this.runFilter(f.query)
                                            }
                                        }
                                    }))
                                ]}/>
                            }
                            <IconButton onClick={() => {
                                this.setState({filter: ''})
                                this.handleFilter({value: ''}, true)
                            }} sx={{p: '10px'}}>
                                <DeleteIcon/>
                            </IconButton>
                            <Divider sx={{height: 28, m: 0.5}} orientation="vertical"/>
                            <IconButton color="primary"
                                        onClick={() => {
                                            this.setState({viewFilterDialog: true})
                                        }}
                                        sx={{p: '10px'}}>
                                <FilterListIcon/>
                            </IconButton>
                        </Paper>
                        <SearchHistoryPopper anchorEl={this.filterAnchorRef.current}
                                             open={this.state.filterHistoryOpen}
                                             items={filterHistory}
                                             highlighted={this.state.filterHistoryIndex}
                                             onSelect={this.selectFilterFromHistory}
                                             onRemove={this.removeFilterFromHistory}/>
                    </Col>
                </Row>
                <Typography color="text.disabled" component="div" key="searchHint"
                            variant="caption"
                            sx={{display: 'flex', alignItems: 'center', gap: 1, minHeight: '22px', mb:2, mt:1.5 }}>
                    {!fixType && this.renderRecentTypes(type)}
                    {this.searchHint()}
                </Typography>

                <Stack
                    direction="row"
                    sx={{
                        justifyContent: "space-between",
                        alignItems: "center",
                        flexWrap: "wrap",
                        gap: 2,
                        mb:1,
                        mt:1
                    }}
                >

                    {renderOptions.stack}

                </Stack>
            </div>,
            renderOptions.alternativeView ? renderOptions.alternativeView :
                this.renderTable(columns, typeSettings, !!(this.pageParams.filter || filterChips.length)),
            <SimpleDialog key="deleteDialog" open={confirmDialog.open} onClose={this.handleConfirmDialog}
                          actions={[{key: 'yes', label: _t('core.yes')}, {
                              key: 'no',
                              label: _t('core.no'),
                              type: 'primary'
                          }]}
                          title={confirmDialog.title}>
                {confirmDialog.text}
            </SimpleDialog>,
            dataToBulkEdit && <BulkEdit dataToBulkEdit={dataToBulkEdit} type={type} parentContainer={this} setKeyValue={this.props.setKeyValue}/>,
            confirmCloneColDialog !== undefined &&
            <SimpleDialog key="confirmClonCol" open={confirmCloneColDialog} onClose={this.handleCloneClollection}
                          actions={[{key: 'cancel', label: _t('core.cancel')}, {
                              key: 'create',
                              label: _t('TypesContainer.create'),
                              type: 'primary'
                          }]}
                          title={_t('TypesContainer.createNewVersion')}>
                <TextField fullWidth={true} value={this.state.collectionName} onChange={(e) => {
                    this.setState({collectionName: e.target.value})
                }} placeholder={_t('TypesContainer.enterVersionName')}/>

                <SimpleSwitch label={_t('TypesContainer.createEmptyVersion')}
                              onChange={(e) => {
                                  this.setState({collectionEmpty: e.target.checked})
                              }}
                              checked={this.state.collectionEmpty}/>
            </SimpleDialog>,
            this.state.exportDialog && this.pageParams.type &&
            <ExportDialog key="exportDialog" open={true}
                          type={this.pageParams.type}
                          total={this.state.data ? this.state.data.total : 0}
                          page={toIntOr(this.pageParams.page, 1)}
                          limit={toIntOr(this.pageParams.limit, 10)}
                          filterActive={!!(this.pageParams.filter || this.getPrettyFilter())}
                          filename={this.pageParams.title || this.pageParams.type}
                          toCsv={this.exportAction && this.exportAction.toCsv}
                          selectedIds={this.state.exportDialog.ids || []}
                          single={!!this.state.exportDialog.single}
                          exportZip={this.getZipHandler('export')}
                          loadEntries={this.loadEntriesForExport.bind(this)}
                          onClose={() => this.setState({exportDialog: false})}/>,
            this.state.importDialog && this.pageParams.type &&
            <ImportDialog key="importDialog" open={true}
                          type={this.pageParams.type}
                          meta={this.pageParams.meta}
                          knownFields={this.getImportFields(this.pageParams.type)}
                          importZip={this.getZipHandler('import')}
                          onImported={() => this.getData(this.pageParams, false)}
                          onClose={() => this.setState({importDialog: false})}/>,
            simpleDialog &&
            <SimpleDialog key="simpleDialog" fullWidth={simpleDialog.fullWidth} maxWidth={simpleDialog.maxWidth} open={!!simpleDialog} onClose={simpleDialog.onClose || (() => {
                this.setState({simpleDialog: false})
            })}
                          actions={simpleDialog.actions || [{key: 'ok', label: 'OK'}]}
                          title={simpleDialog.title || 'Message'}>
                {simpleDialog.children}
            </SimpleDialog>,
            createEditDialog !== undefined && <TypeEdit key="editDialog" {...editDialogProps}/>,
            viewSettingDialog !== undefined && <SimpleDialog key="settingDialog" {...viewSettingDialogProps}/>,
            viewFilterDialog !== undefined && <SimpleDialog key="settingDialog" {...viewFilterDialogProps}/>,
            manageColDialog !== undefined && <SimpleDialog key="collectionDialog" {...manageColDialogProps}/>,
            viewSyncDialog !== undefined && <SyncCollectionDialog entries={dataToSync} open={viewSyncDialog} onClose={()=>{
                this.setState({viewSyncDialog:false})
            }} _version={this.pageParams._version} type={type}/>,
            window.opener && this.pageParams.opener && selectedLength > 0 &&
            <div key="appbarSpacer" style={{height: 88}}/>,
            window.opener && this.pageParams.opener && selectedLength > 0 &&
            <AppBar key="appbar" position="fixed" color="primary" style={{
                top: 'auto',
                bottom: 0
            }}>
                <Toolbar>
                    <Button color="secondary" variant="contained"
                            onClick={() => {
                                const items = []


                                this.state.data.results.forEach(item => {
                                    if (this.state.selectedRows[item._id]) {
                                        items.push(item)
                                    }
                                })

                                if (this.pageParams.multi !== 'true') {
                                    items.splice(1)
                                }

                                window.resultValue = items
                                window.close()

                            }}>Auswahl übernehmen</Button>
                </Toolbar>
            </AppBar>
        ]

        Hook.call('TypesContainerRender', {type, content, _version}, this)

        console.info(`render ${this.constructor.name} in ${new Date() - startTime}ms`)

        return content
    }

    searchHint() {
        if (!Util.hasCapability({userData: _app_.user}, CAPABILITY_ADMIN_OPTIONS)) {
            return ' '
        }
        const {data, showDebugInfo} = this.state
        if (!data || !data.meta) {
            return ' '
        }

        const meta = parseOrElse(data.meta, {})
        const debugInfo = meta.debugInfo || []


        return <>
            {_t('TypesContainer.queryTime', meta)}
            {debugInfo.length > 0 &&
                <Chip size="small"
                      variant="outlined"
                      style={{margin:0,height: 18, fontSize: '0.65rem', cursor: 'pointer'}}
                      label={`Debug (${debugInfo.length})`}
                      onClick={() => {
                          this.setState({
                              simpleDialog: {
                                  title: 'Debug Info',
                                  maxWidth: 'md',
                                  fullWidth: true,
                                  children: this.renderDebugInfo(debugInfo)
                              }
                          })
                      }}/>
            }
        </>
    }

    renderDebugInfo(debugInfo) {
        return <StyledDebugList>
            {debugInfo.map((entry, i) => {
                // json can be delivered as a string or as an already parsed object
                const json = entry.json && entry.json.constructor === String
                    ? parseOrElse(entry.json, null)
                    : entry.json
                return <StyledDebugEntry key={i}>
                    {entry.label &&
                        <StyledDebugLabel>{entry.label}</StyledDebugLabel>
                    }
                    {entry.message &&
                        <StyledDebugMessage>{entry.message}</StyledDebugMessage>
                    }
                    {json &&
                        <StyledDebugJson><JsonViewer json={json}/></StyledDebugJson>
                    }
                    {!json && entry.json &&
                        <StyledDebugMessage>{entry.json}</StyledDebugMessage>
                    }
                    {!entry.message && !entry.json &&
                        <StyledDebugJson><JsonViewer json={entry}/></StyledDebugJson>
                    }
                </StyledDebugEntry>
            })}
        </StyledDebugList>
    }

    isColumnActive(type, id) {
        const {settings} = this.props
        let s
        if (settings && settings[type]) {
            // check settings from props if available
            s = settings[type]
        } else {
            s = this.getSettingsForType(type, this.pageParams.meta)
        }

        if (s && s.columns && s.columns[id] !== undefined) {
            return s.columns[id]
        }
        // settings saved before the column was renamed from "date" to "_date"
        if (id === '_date' && s && s.columns && s.columns.date !== undefined) {
            const formFieldsDate = getFormFieldsByType(type)
            if (!formFieldsDate || !formFieldsDate.date) {
                return s.columns.date
            }
        }

        // check if field is hidden by default
        const formFields = getFormFieldsByType(type)
        if (formFields && formFields[id] && formFields[id].hideColumnInTypesByDefault) {
            return false
        }

        return true
    }


    handleRowClick(event, index) {
        const {type} = this.pageParams
        const {data} = this.state

        const item = data.results[index]
        if (event.detail === 2) {
            event.preventDefault()
            event.stopPropagation()
            // it was a double click
            if (window.opener && this.pageParams.opener) {
                window.resultValue = item
                window.close()
            } else {

                this.handleEditDataClick(item, {})
            }
        } else {

            Hook.call('TypeTableEntryClick', {type, event, item, container: this})
        }
    }


    handleBatchAction(e) {
        const action = e.target.value
        const {selectedRows, data} = this.state
        if (action === 'delete') {
            const dataToDelete = []
            Object.keys(selectedRows).forEach(_id => {
                dataToDelete.push({_id})
            })
            this.handleDeleteDataClick(dataToDelete)
        } else if (action === 'edit' || action === 'editScript') {
            const items = []
            Object.keys(selectedRows).forEach(_id => {
                items.push(_id)
            })
            this.setState({dataToBulkEdit:{items,action:action, values:data.results.find(entry=>entry._id===items[0])}})
        } else if (action === 'export') {
            const ids = Object.keys(selectedRows)
            if (ids.length > 0) {
                this.setState({exportDialog: {ids}})
            }
        } else {

            Hook.call('TypeTableMultiSelectAction', {data, action, selectedRows}, this)
        }
    }


    handleRowSelect(e) {
        const target = e.target, checked = target.checked, value = target.value
        const selectedRows = Object.assign({}, this.state.selectedRows)

        const update = (value) => {
            if (checked) {
                selectedRows[value] = checked
            } else {
                delete selectedRows[value]
            }
        }
        let selectAllRows = false
        if (value === '') {
            const {data} = this.state
            selectAllRows = checked
            if (data.results) {
                data.results.forEach(item => {
                    if (item) {
                        update(item._id)
                    }
                })
            }
        } else {
            update(value)
        }
        this.setState({selectedRows, selectAllRows})

    }

    handleViewSettingChange(e, type) {
        const target = e.target, value = target.checked, name = target.name

        const key = type + (this.pageParams.meta ? '-' + this.pageParams.meta : '')

        this.settings = deepMerge(this.settings, {[key]: {columns: {[name]: value}}})
        // force rerendering
        this.forceUpdate()
    }


    getTableColumns(type) {
        const typeDefinition = this.types[type]
        if (!typeDefinition) return

        const {data} = this.state
        const typeColumns = []

        typeColumns.push({
            label: 'Check',
            title: <Checkbox
                value=""
                checked={this.state.selectAllRows}
                onChange={this.handleRowSelect.bind(this)}
            />,
            id: 'check',
            cellStyle:{position:'sticky', zIndex:1, left:0, boxShadow:'inset -1px 0 0 var(--table-sticky-divider, rgb(234,234,234))'}

        })

        typeDefinition.fields.forEach(field => {
            if (!field.hidden &&
                field.name !== 'createdBy' &&
                field.uitype !== 'htmlParser' &&
                !field.hideColumnInTypes &&
                isFieldVisibleForCurrentUser(field)
            ) {
                typeColumns.push({
                    title: getFieldTitle(type, field),
                    id: field.name,
                    sortable: true
                })
            }
        })

        if (!typeDefinition.noUserRelation) {
            typeColumns.push({
                title: _t('TypesContainer.user'),
                id: '_user',
                sortid: 'createdBy',
                sortable: true
            })
        }
        typeColumns.push(
            {
                title: _t('TypesContainer.createdAt'),
                // '_' prefix like _user / _action, so a field named "date" does not collide
                id: '_date',
                sortid: '_id',
                sortable: true

            },
            {
                title: _t('TypesContainer.actions'),
                id: '_action',
                cellStyle:{position:'sticky', right:0, boxShadow:'inset 1px 0 0 var(--table-sticky-divider, rgb(234,234,234))'}
            })

        /* HOOK */
        Hook.call('TypeTableColumns', {type, data, _version: this.pageParams._version, columns: typeColumns})

        return typeColumns
    }

    determinePageParams(props) {
        const {params} = props.match || {}
        const {
            p,
            l,
            s,
            f,
            v,
            fixType,
            title,
            baseFilter,
            prettyFilter,
            includeFields,
            multi,
            meta,
            opener,
            action,
            open,
            view
        } = Util.extractQueryParams(window.location.search.substring(1))
        const pInt = parseInt(p), lInt = parseInt(l)

        const finalFixType = fixType || props.fixType,
            finalBaseFilter = baseFilter || props.baseFilter

        let type
        if (finalFixType) {
            type = finalFixType
        } else if (params.type) {
            type = params.type
        } else if (this.settings.lastType) {
            type = this.settings.lastType
        } else {
            for (const prop in this.types) {
                type = prop
                break
            }
        }
        const typeSettings = this.getSettingsForType(type, meta)
        const result = {
            baseFilter: finalBaseFilter,
            prettyFilter,
            multi,
            title,
            meta,
            opener,
            action,
            fixType: finalFixType,
            open,
            limit: lInt || typeSettings.limit || DEFAULT_RESULT_LIMIT,
            page: pInt || typeSettings.page || 1,
            sort: s || typeSettings.sort || '',
            filter: f || typeSettings.filter || '',
            view: view || typeSettings.view || '',
            _version: v || typeSettings._version || 'default',
            includeFields
        }
        result.type = type
        return result
    }

    getStoreKey(type) {
        return type.charAt(0).toLowerCase() + type.slice(1) + 's'
    }

    enhanceOptimisticData(o) {
        const formFields = getFormFieldsByType(this.pageParams.type)
        for (let k in o) {
            if (o[k] && formFields[k] && formFields[k].localized) {
                o[k] = {...o[k]/*, __typename: 'LocalizedString'*/}
            }
        }
    }

    extendFilter(filter) {
        const {baseFilter} = this.pageParams
        let finalFilter = (filter || '') + (baseFilter ? (filter ? ' && ' : '') + baseFilter : '')

        const prettyFilter = this.getPrettyFilter()
        if (prettyFilter) {
            if (finalFilter) {
                finalFilter += ' && '
            }
            finalFilter += this.prettyFilterToStringFilter(prettyFilter)
        }
        return finalFilter
    }

    extendSort(sort) {
        return (sort || '')
    }

    getFieldsActiveOrInactive(type, active){
        const columns = this.getTableColumns(type),
            columnsFiltered = []
        // filter: Show only the cols that are marked as active
        columns.forEach((col) => {
            if (col.id !== 'check' && col.id !== '_action' && this.isColumnActive(type, col.id) === active) {
                if (col.id === '_date') {
                    columnsFiltered.push('_id')
                } else if (col.id === '_user') {
                    columnsFiltered.push('createdBy')
                } else {
                    columnsFiltered.push(col.id)
                }
            }
        })
        return columnsFiltered
    }

    getTypeQueriesFiltered(type, opts = {}){
        const typeDefinition = this.types[type]
        let columnsFiltered = false

        if(typeDefinition && typeDefinition.onlyRequestedFields) {
            columnsFiltered = this.getFieldsActiveOrInactive(type, true)

            // special case for TypePicker opened in new window
            if(this.pageParams.includeFields){
                this.pageParams.includeFields.split(',').forEach(field=>{
                    if(columnsFiltered.indexOf(field)<0){
                        columnsFiltered.push(field)
                    }
                })
                opts.loadAll = true
            }
            typeDefinition.fields.forEach(field=>{
                if(field.alwaysLoad && columnsFiltered.indexOf(field.name)<0){
                    columnsFiltered.push(field.name)
                }
            })
            if(columnsFiltered.indexOf('_id')<0){
                columnsFiltered.push('_id')
            }
        }
        return getTypeQueries(type, columnsFiltered, opts)
    }

    setUpSubscriptions(type){
        this.removeSubscriptions()
        const subscriptionQuery = getSubscribeQuery(type)
        const qqlSubscribe = `subscription subscribe${type}{subscribe${type}{${subscriptionQuery}}}`
        const _this = this
        this.subscriptions[type] = client.subscribe({
            query: qqlSubscribe,
            variables: {}
        }).subscribe({
            next(supscriptionData) {
                const data = supscriptionData.data && supscriptionData.data[`subscribe${type}`]
                if(data){
                    if(data.action === 'update'){
                        const newStateDate = Object.assign({},_this.state.data)
                        data.data.forEach(dataEntry=>{
                            const index = newStateDate.results.findIndex(f=>f._id===dataEntry._id)
                            if(index>=0){
                                newStateDate.results[index] = Object.assign({},
                                    newStateDate.results[index],
                                    Util.removeNullValues(dataEntry, {emptyArray: true}))
                            }
                        })
                        _this.setState({data:newStateDate})
                    }
                }
            },
            error(err) {
                console.error('err', err)
            },
        })
    }

    removeSubscriptions() {
        // remove all subscriptions
        Object.keys(this.subscriptions).forEach(key => {
            this.subscriptions[key].unsubscribe()
            delete this.subscriptions[key]
        })
    }

    /*
     entries for the export dialog: loaded in batches with the same sort as the list
     from/to are 1-based positions, to = 0 means up to the last entry
     allFields = false exports only the visible columns
     */
    async loadEntriesForExport({allFields, useFilter, from = 1, to = 0, ids, idsOnly, onProgress, isCancelled}) {
        const {type, sort, filter, meta, _version, baseFilter} = this.pageParams
        const queries = idsOnly ? getTypeQueries(type, ['_id']) :
            allFields ? getTypeQueries(type, null, {loadAll: true}) : this.getTypeQueriesFiltered(type, {loadAll: false})
        const storeKey = this.getStoreKey(type)
        let finalFilter = useFilter ? this.extendFilter(filter) : (baseFilter || '')
        if (ids && ids.length > 0) {
            // selected entries
            finalFilter = ids.map(id => `_id==${id}`).join(' || ')
            from = 1
            to = 0
        }
        // without an explicit sort the order of the batches is not stable
        const finalSort = this.extendSort(sort) || '_id desc'

        from = Math.max(1, from)
        let page = Math.floor((from - 1) / EXPORT_BATCH_SIZE) + 1
        const firstOffset = (page - 1) * EXPORT_BATCH_SIZE
        let loaded = [], end = to

        while (true) {
            if (isCancelled && isCancelled()) {
                return []
            }
            const response = await client.query({
                fetchPolicy: 'network-only',
                query: queries.query,
                variables: {limit: EXPORT_BATCH_SIZE, page, sort: finalSort, meta, _version, filter: finalFilter}
            })
            const data = response.data[storeKey]
            const results = (data && data.results) || []
            const total = (data && data.total) || 0
            end = to > 0 ? Math.min(to, total) : total
            loaded = loaded.concat(results)

            if (onProgress && end >= from) {
                onProgress(Math.min(1, (firstOffset + loaded.length - from + 1) / (end - from + 1)))
            }
            if (page * EXPORT_BATCH_SIZE >= end || results.length < EXPORT_BATCH_SIZE) {
                break
            }
            page++
        }

        const entries = loaded.slice(from - 1 - firstOffset, Math.max(0, end - firstOffset))

        let keys = null
        if (idsOnly) {
            keys = ['_id']
        } else if (!allFields) {
            keys = this.getFieldsActiveOrInactive(type, true)
            if (keys.indexOf('_id') < 0) {
                keys.unshift('_id')
            }
            if (this.exportAction && this.exportAction.keepFields) {
                keys = keys.concat(this.exportAction.keepFields)
            }
        }
        keys = keys && new Set(keys)

        // fields without a value are left out: some list resolvers return null for fields they do not load
        // (e.g. the template of a CmsPage), an import would overwrite the real value with null
        return entries.map(entry => {
            const clean = {}
            Object.keys(entry).forEach(key => {
                if (entry[key] !== null && key !== '__typename' && (!keys || keys.has(key))) {
                    clean[key] = entry[key]
                }
            })
            return clean
        })
    }

    /*
     export / import as files (zip): a hook can set exportZip / importZip on the actions (e.g. CmsPage with
     the version of the collection), otherwise the generic handler of the server (api/util/typeFiles.mjs)
     */
    getZipHandler(kind) {
        const {type} = this.pageParams
        const action = kind === 'export' ? this.exportAction : this.importAction
        if (action && action[kind + 'Zip']) {
            return action[kind + 'Zip']
        }
        if (!(this.state.typeFilesTypes && this.state.typeFilesTypes.indexOf(type) >= 0)) {
            return null
        }
        return kind === 'export' ?
            ({ids, aiGuide}) => exportTypeFilesAsZip({type, ids, aiGuide}) :
            (file, {dryRun, createMissing, force}) => importTypeFilesFromZip(file, {type, dryRun, createMissing, force})
    }

    // fields the import of json / csv uses (for the preview of the import dialog)
    getImportFields(type) {
        const typeDefinition = this.types[type]
        const fields = typeDefinition && typeDefinition.fields ? typeDefinition.fields.map(f => f.name) : []
        if (this.importAction && this.importAction.knownFields) {
            return fields.concat(this.importAction.knownFields)
        }
        return fields
    }

    getData({type, page, limit, sort, filter, meta, _version}, cacheFirst, typeChanged) {
        const typeSettings = this.getSettingsForType(type)
        if (type && typeSettings.view!=='tree' && typeSettings.view!=='grid') {
            const queries = this.getTypeQueriesFiltered(type, {loadAll: false})
            if (queries) {
                const storeKey = this.getStoreKey(type),
                    variables = {limit, page, sort: this.extendSort(sort), meta, _version, filter: this.extendFilter(filter)}
                if (cacheFirst) {
                    try {
                        const storeData = client.readQuery({
                            query: queries.query,
                            variables
                        })
                        if (storeData && storeData[storeKey]) {
                            // oh data are available in cache. show them first
                            setTimeout(()=>{
                                this.setState({data: Object.assign({}, storeData[storeKey])})
                            },0)
                        }
                    } catch (e) {
                    }
                }

                client.query({
                    fetchPolicy: 'network-only',
                    query: queries.query,
                    variables,
                    id:'TypesContainer'
                }).then(response => {
                    const o = response.data[storeKey]
                    const newState = {data: o}

                    if (this.pageParams.action === 'new') {
                        newState.createEditDialog = true
                    }
                    this.setState(newState)
                }).catch(({error}) => {
                    if(error.code!==20) {
                        this.setState({data: null})
                    }
                })

                if(typeChanged || Object.keys(this.subscriptions).length===0){
                    this.setUpSubscriptions(type)
                }

            }
        }
    }

    createData(input, optimisticInput) {
        const {page, limit, sort, filter, meta, _version} = this.pageParams
        const user = _app_.user || {}

        let type = this.pageParams.type
        if(this.state.createEditDialogOption?.type){
            type = this.state.createEditDialogOption.type
        }

        if (type) {
            const queries = this.getTypeQueriesFiltered(type,  {loadAll: false})
            return client.mutate({
                mutation: queries.create,
                variables: {
                    _version,
                    ...input
                },
                update: (store, {data, error}) => {

                    if (error || !data) {
                        return
                    }

                    if (!optimisticInput.createdBy) {
                        //
                        delete optimisticInput.createdBy
                    }
                    const freshData = {
                        ...data['create' + type],
                        createdBy: {
                            _id: user._id,
                            username: user.username,
                            __typename: 'UserPublic'
                        }, ...optimisticInput
                    }
                    this.enhanceOptimisticData(freshData)

                    const storeKey = this.getStoreKey(type)
                    const variables = {limit, page, sort: this.extendSort(sort), meta, _version, filter: this.extendFilter(filter)}

                    // Read the data from the cache for this query.
                    const storeData = store.readQuery({
                        query: queries.query,
                        variables
                    })
                    if (storeData && storeData[storeKey]) {
                        const newData = {...storeData[storeKey], results: [...storeData[storeKey].results]}

                        if (freshData) {
                            newData.results.unshift(freshData)
                            newData.total += 1
                        }
                        store.writeQuery({
                            query: queries.query,
                            variables,
                            data: {...storeData, [storeKey]: newData}
                        })
                        this.setState({data: newData})
                    }

                },
            })
        }
    }

    updateData(changedData, optimisticData) {

        let {page, limit, sort, filter, meta, _version} = this.pageParams

        let type = this.pageParams.type
        if(this.state.createEditDialogOption?.type){
            type = this.state.createEditDialogOption.type
        }

        if (type) {
            const queries = this.getTypeQueriesFiltered(type,  {loadAll: false})
            return client.mutate({
                mutation: queries.update,
                /* only send what has changed*/
                variables: {_version, ...changedData},
                update: (store, {data}) => {
                    const storeKey = this.getStoreKey(type),
                        responseItem = data['update' + type]
                    const variables = {limit, page, sort:  this.extendSort(sort), meta, _version, filter: this.extendFilter(filter)}
                    // Read the data from the cache for this query.
                    const storeData = store.readQuery({
                        query: queries.query,
                        variables
                    })

                    if (storeData && storeData[storeKey] && responseItem) {
                        // find entry in result list
                        const newData = {...storeData[storeKey], results: [...storeData[storeKey].results]}
                        const refResults = newData.results
                        const idx = refResults.findIndex(x => x._id === responseItem._id)
                        if (idx > -1) {
                            // update entry with new data
                            refResults[idx] = deepMerge({}, refResults[idx], changedData, optimisticData)
                            this.enhanceOptimisticData(refResults[idx])
                            // wirte it back to the cache
                            store.writeQuery({
                                query: queries.query,
                                variables,
                                data: {...storeData, [storeKey]: newData}
                            })

                            this.setState({data: newData})
                        }
                    }

                }
            })
        }
    }


    deleteData({type, page, limit, sort, filter, meta, _version}, ids, callback) {
        if (type && ids.length > 0) {

            const queries = this.getTypeQueriesFiltered(type, {loadAll: false}),
                storeKey = this.getStoreKey(type)
            client.mutate({
                mutation: (ids.length > 1 ? queries.deleteMany : queries.delete),
                variables: {
                    _version,
                    _id: ids.length > 1 ? ids : ids[0]
                },
                update: (store, {data, errors}) => {
                    const variables = {limit, page, sort: this.extendSort(sort), meta, _version, filter: this.extendFilter(filter)}
                    // Read the data from the cache for this query.
                    const storeData = store.readQuery({
                        query: queries.query,
                        variables
                    })
                    if (storeData && storeData[storeKey]) {
                        const newData = {...storeData[storeKey], results: [...storeData[storeKey].results]}

                        const refResults = newData.results

                        const items = ids.length > 1 ? data['delete' + type + 's'] : [data['delete' + type]]
                        if (items) {
                            items.forEach(result => {
                                if(result) {
                                    const idx = refResults.findIndex(x => x._id === result._id)
                                    if (idx > -1) {
                                        if (result.status === 'deleting') {
                                            refResults[idx] = {...refResults[idx], status: 'deleting'}
                                        } else {
                                            refResults.splice(idx, 1)
                                            newData.total -= 1
                                        }
                                    }
                                }
                            })
                        }

                        store.writeQuery({
                            query: queries.query,
                            variables,
                            data: {...storeData, [storeKey]: newData}
                        })

                        if (newData && newData.results && newData.results.length === 0) {
                            this.getData(this.pageParams, false)
                        }
                        this.setState({data: newData})

                    }

                    if (errors?.length) {
                        // extensions can react to a failed delete (e.g. media: delete a used media anyway)
                        Hook.call('TypeDeleteError', {type, ids, errors, callback}, this)
                    }

                    if(callback){
                        callback({ids,data,errors})
                    }
                },
            })
        }
    }


    cloneData(clonable, optimisticData) {
        const {type, page, limit, sort, filter, meta, _version} = this.pageParams

        const user = _app_.user || {}

        if (type) {

            const queries = this.getTypeQueriesFiltered(type, {loadAll: false}),
                storeKey = this.getStoreKey(type)

            client.mutate({
                mutation: queries.clone,
                variables: {_version, ...clonable},
                update: (store, {data}) => {
                    const clonedData = data['clone' + type]
                    const freshData = {
                        ...optimisticData,
                        ...clonable,
                        _id: clonedData._id,
                        modifiedAt: null,
                        createdBy: {
                            _id: user._id,
                            username: user.username
                        }
                    }

                    const storeKey = this.getStoreKey(type)

                    const variables = {limit, page, sort: this.extendSort(sort), meta, _version, filter: this.extendFilter(filter)}
                    // Read the data from the cache for this query.
                    const storeData = store.readQuery({
                        query: queries.query,
                        variables
                    })
                    if (storeData[storeKey]) {
                        const newData = {...storeData[storeKey], results: [...storeData[storeKey].results]}

                        if (freshData) {
                            newData.results.unshift(freshData)
                            newData.total += 1
                        }
                        store.writeQuery({
                            query: queries.query,
                            variables,
                            data: {...storeData, [storeKey]: newData}
                        })
                        this.setState({data: newData})
                    }

                },
            })
        }
    }

    cloneCollection({type, name, empty}) {
        if (type) {
            client.mutate({
                mutation: `mutation cloneCollection($type:String!,$name:String,$empty:Boolean){cloneCollection(type:$type,name:$name,empty:$empty){collection{name}}}`,
                variables: {name, type, empty},
                update: (store, {data}) => {

                    if (data.cloneCollection && data.cloneCollection.collection) {

                        const variables = {filter: '^' + type + '_.*'}

                        // Read the data from the cache for this query.
                        const storeData = store.readQuery({
                            query: COLLECTIONS_QUERY,
                            variables
                        })
                        if (storeData.collections) {
                            const newData = {...storeData.collections, results: [...storeData.collections.results]}

                            newData.results.push(data.cloneCollection.collection)
                            store.writeQuery({
                                query: COLLECTIONS_QUERY,
                                variables,
                                data: {...storeData, collections: newData}
                            })
                        }
                    }
                }
            })
        }
    }

    goTo(args) {
        const {baseUrl} = this.props
        const {
            type,
            page,
            limit,
            sort,
            filter,
            fixType,
            _version,
            multi,
            baseFilter,
            title,
            meta,
            opener,
            prettyFilter,
            includeFields,
            view
        } = Object.assign({}, this.pageParams, args)

        this.props.history.push(`${baseUrl ? baseUrl : ADMIN_BASE_URL + '/' + (location.pathname.indexOf('/typesblank/') >= 0 ? 'typesblank' : 'types') + (type ? '/' + type : '')}?p=${page}&l=${limit}&s=${sort}&f=${encodeURIComponent(filter)}&v=${_version}${fixType ? '&fixType=' + fixType : ''}${includeFields ? '&includeFields=' + includeFields : ''}${title ? '&title=' + encodeURIComponent(title) : ''}${meta ? '&meta=' + meta : ''}${multi ? '&multi=' + multi : ''}${baseFilter ? '&baseFilter=' + encodeURIComponent(baseFilter) : ''}${prettyFilter ? '&prettyFilter=' + encodeURIComponent(prettyFilter) : ''}${opener?'&opener=true':''}${view?'&view='+view:''}`)
    }

    getPrettyFilter() {
        let prettyFilter = parseOrElse(this.pageParams.prettyFilter,{})
        if(Object.keys(prettyFilter).length===0){
            return false
        }
        return prettyFilter
    }

    prettyFilterToStringFilter(prettyFilter) {
        let newFilter = ''

        Object.keys(prettyFilter).forEach(fieldKey => {
            if (!fieldKey.startsWith('__operator.data.')) {
                const value = prettyFilter[fieldKey]
                if (value) {
                    if (fieldKey === '_idFrom' || fieldKey === '_idTo') {

                        if (newFilter) {
                            newFilter += ' && '
                        }
                        newFilter += `_id${fieldKey === '_idTo' ? '<=' : '>='}${Math.floor(value / 1000).toString(16) + '0000000000000000'}`

                    } else if (Array.isArray(value)) {
                        if (value.length > 0) {

                            let idsOrString = []
                            value.forEach(item => {
                                idsOrString.push(item._id || item)
                            })
                            if (newFilter) {
                                newFilter += ' && '
                            }
                            newFilter += `${fieldKey}==[${idsOrString.join(',')}]`
                        }
                    } else if (value.constructor === Object) {

                        const operator = prettyFilter['__operator.' + fieldKey] || '='
                        Object.keys(value).forEach(key => {

                            if (newFilter) {
                                newFilter += ' && '
                            }
                            newFilter += `${fieldKey}.${key}${operator}${value[key]}`
                        })

                    } else {

                        const operator = prettyFilter['__operator.' + fieldKey] || '='
                        if (newFilter) {
                            newFilter += ' && '
                        }
                        newFilter += `${fieldKey}${operator}${value}`
                    }
                }
            }
        })
        return newFilter
    }

    // [{key, label, removable}], one entry per active criterion of the pretty filter
    prettyFilterChips(prettyFilter) {
        const {type} = this.pageParams
        const chips = []

        const payload = {prettyFilter}

        Hook.call('TypesContainerBeforeFilterLabel', {type, payload}, this)

        const getValues = (data) => {
            let str = ''
            const keys = Object.keys(data).filter(k => k !== '_localized')
            for (let i = 0; i < Math.min(keys.length, 3); i++) {
                if (str) {
                    str += ' '
                }
                str += data[keys[i]]
            }
            return str
        }
        const formatValue = (value) => {
            if (typeof value === 'boolean') return value ? _t('core.yes') : _t('core.no')
            if (value instanceof Date) return Util.formatDate(value)
            return String(value)
        }
        const typeDefinition = this.types[type]
        Object.keys(payload.prettyFilter).forEach(fieldKey => {
            if (fieldKey.startsWith('__operator.')) {
                return
            }
            const value = payload.prettyFilter[fieldKey]
            if (!value || (Array.isArray(value) && value.length === 0)) {
                return
            }
            let label
            if (fieldKey === '_idFrom' || fieldKey === '_idTo') {
                label = `${_t(fieldKey === '_idTo' ? 'TypesContainer.filter.createdTo' : 'TypesContainer.filter.createdFrom')}: ${Util.formatDate(value)}`
            } else {
                const operator = payload.prettyFilter['__operator.' + fieldKey] || '='

                let fieldName = fieldKey
                const field = typeDefinition?.fields?.find(f => f.name === fieldKey)
                if (field) {
                    fieldName = getFieldTitle(type, field)
                }
                let text
                if (Array.isArray(value)) {
                    text = value.map(item => item.data ? item.data.name || getValues(item.data) : item.name ?? item.username ?? item).join(', ')
                } else if (value.constructor === Object) {
                    text = getValues(value)
                } else {
                    text = formatValue(value)
                }
                // "=" (contains) reads best as "Name: value"
                label = operator === '=' ? `${fieldName}: ${text}` : `${fieldName} ${operator} ${text}`
            }
            // a hook may have renamed the criteria, then only the dialog can change them
            chips.push({key: fieldKey, label, removable: Object.prototype.hasOwnProperty.call(prettyFilter, fieldKey)})
        })
        return chips
    }

    removePrettyFilterKey(key) {
        const prettyFilter = Object.assign({}, this.getPrettyFilter())
        delete prettyFilter[key]
        delete prettyFilter['__operator.' + key]
        const filter = this.prettyFilterToStringFilter(prettyFilter)
        this.goTo({page: 1, prettyFilter: filter ? JSON.stringify(prettyFilter) : ''})
    }

    resetFilters() {
        const {type} = this.pageParams
        this.setState({filter: ''})
        this.setSettingsForType(type, {filter: ''})
        this.goTo({page: 1, filter: '', prettyFilter: ''})
    }

    renderFilterHelp() {
        const rows = [
            ['feld=wert', _t('TypesContainer.filterHelp.contains')],
            ['feld==wert', _t('TypesContainer.filterHelp.equals')],
            ['feld!=wert', _t('TypesContainer.filterHelp.notContains')],
            ['feld!==wert', _t('TypesContainer.filterHelp.notEquals')],
            ['feld>wert', _t('TypesContainer.filterHelp.greater')],
            ['feld>=wert', _t('TypesContainer.filterHelp.greaterEquals')],
            ['feld<wert', _t('TypesContainer.filterHelp.less')],
            ['feld<=wert', _t('TypesContainer.filterHelp.lessEquals')],
            ['feld~/muster/i', _t('TypesContainer.filterHelp.regex')],
            ['feld!~wert', _t('TypesContainer.filterHelp.notRegex')],
            ['feld~~wert', _t('TypesContainer.filterHelp.deepSearch')],
            ['feld!~~wert', _t('TypesContainer.filterHelp.notDeepSearch')],
            ['feld==[a,b,c]', _t('TypesContainer.filterHelp.oneOf')],
            ['feld.unterfeld=wert', _t('TypesContainer.filterHelp.subField')],
            ['a=1 && b=2', _t('TypesContainer.filterHelp.and')],
            ['a=1 || b=2', _t('TypesContainer.filterHelp.or')],
            ['(a=1 || a=2) && b==3', _t('TypesContainer.filterHelp.group')]
        ]

        return <table style={{borderCollapse: 'collapse', fontSize: '0.75rem', lineHeight: 1.6}}>
            <tbody>
            {rows.map(([op, desc]) => (
                <tr key={op}>
                    <td style={{
                        padding: '1px 10px 1px 0',
                        verticalAlign: 'top',
                        whiteSpace: 'nowrap',
                        fontFamily: 'monospace'
                    }}>{op}</td>
                    <td style={{padding: '1px 0', verticalAlign: 'top', opacity: 0.85}}>{desc}</td>
                </tr>
            ))}
            </tbody>
        </table>
    }

    runFilter(f) {
        const {type} = this.pageParams
        this.setSettingsForType(type, {filter: f})
        this.goTo({page: 1, filter: f})
    }

    handleFilterTimeout = null
    handleFilter = ({value, target}, immediate) => {

        clearTimeout(this.handleFilterTimeout)
        if (immediate) {
            this.runFilter(value)
        } else {
            this.handleFilterTimeout = setTimeout(() => {
                this.runFilter(value)
                target.focus()
            }, 500)
        }
    }

    handelFilterKeyDown = (e, value, filterHistory) => {
        const {filterHistoryOpen, filterHistoryIndex} = this.state
        const historyLength = filterHistoryOpen && filterHistory ? filterHistory.length : 0

        if (historyLength > 0 && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault()
            const step = e.key === 'ArrowDown' ? 1 : -1
            // -1 = nothing selected (cycle: -1, 0 .. n-1, -1)
            const next = (filterHistoryIndex + 1 + step + historyLength + 1) % (historyLength + 1) - 1
            this.setState({filterHistoryIndex: next})
        } else if (e.key === 'Escape' && filterHistoryOpen) {
            e.preventDefault()
            this.setState({filterHistoryOpen: false, filterHistoryIndex: -1})
        } else if (e.key === 'Enter') {
            e.preventDefault()
            if (historyLength > 0 && filterHistoryIndex >= 0 && filterHistoryIndex < historyLength) {
                this.selectFilterFromHistory(filterHistory[filterHistoryIndex])
            } else {
                this.setState({filterHistoryOpen: false, filterHistoryIndex: -1})
                this.handleFilter({value}, true)
                this.addFilterToHistory(value)
            }
        }
    }

    filterAnchorRef = React.createRef()

    // entries of the search history that match the current input (newest first)
    getVisibleFilterHistory(typeSettings) {
        const history = typeSettings.searchHistory
        if (!this.state.filterHistoryOpen || !history || history.length === 0) {
            return null
        }
        const current = (this.state.filter || '').trim().toLowerCase()
        const result = []
        for (let i = 0; i < history.length && result.length < MAX_FILTER_HISTORY_VISIBLE; i++) {
            const entry = history[i]
            const lower = entry.toLowerCase()
            if (lower !== current && (!current || lower.indexOf(current) >= 0)) {
                result.push(entry)
            }
        }
        return result
    }

    addFilterToHistory(value) {
        const {type, meta} = this.pageParams
        const before = this.getSettingsForType(type, meta).searchHistory
        const searchHistory = addToSearchHistory(before, value, MAX_FILTER_HISTORY)
        if (searchHistory !== before && searchHistory.length > 0) {
            // no extra request per search: saved debounced together with the other settings
            this.setSettingsForType(type, {searchHistory}, {lazy: true})
        }
    }

    selectFilterFromHistory = (value) => {
        clearTimeout(this.handleFilterTimeout)
        this.setState({filter: value, filterHistoryOpen: false, filterHistoryIndex: -1})
        this.runFilter(value)
        this.addFilterToHistory(value)
    }

    removeFilterFromHistory = (value) => {
        const {type, meta} = this.pageParams
        const before = this.getSettingsForType(type, meta).searchHistory || []
        this.setSettingsForType(type, {searchHistory: before.filter(entry => entry !== value)}, {lazy: true})
        this.setState({filterHistoryIndex: -1})
    }

    handleSortChange = (orderBy) => {
        const {type, sort} = this.pageParams
        const aSort = sort.split(' ')
        let orderDirection = 'desc'
        if (aSort.length > 1 && orderBy === aSort[0] && orderDirection === aSort[1]) {
            orderDirection = 'asc'
        }
        const newSort = `${orderBy} ${orderDirection}`
        this.setSettingsForType(type, {sort: newSort})
        this.goTo({page: 1, sort: newSort})
    }


    handleTypeChange = event => {
        const v = event.target.value
        if (v !== this.pageParams.type) {
            this.settings.lastType = v
            this.props.history.push(`${ADMIN_BASE_URL}/${location.pathname.indexOf('/typesblank/') >= 0 ? 'typesblank' : 'types'}/${v}`)
        }
    }

    handleChangePage = (page) => {
        this.goTo({page})
    }


    handleChangeRowsPerPage = (limit) => {
        this.goTo({page: 1, limit})
    }

    handleDataChange = (event, data, field, lang) => {
        let key = field.name + (lang ? '.' + lang : '')
        let value

        if (event.target.type === 'checkbox') {
            value = event.target.checked
        } else {
            value = event.target.innerText.trim()
        }

        value = checkFieldType(value, field)

        const parts = key.split('.')
        if (parts.length === 2) {
            // localized.de
            key = parts[0]
            value = {[parts[1]]: value}
        }
        if (value !== data[key]) {
            const changedData = {_id: data._id, [key]: value}
            addAlwaysUpdateData(data, changedData, this.pageParams.type)
            this.updateData(changedData, null)
        }
    }


    handleDeleteDataClick = (dataToDelete, options = {}) => {
        this.setState({confirmDialog: {
            action:'deleteEntries',
            open:true,
            title:_t('TypesContainer.deleteConfirmTitle'),
            payload: dataToDelete,
            text:dataToDelete.length > 1 ? _t('TypesContainer.deleteConfirmTextMulti') : _t('TypesContainer.deleteConfirmText'),
            ...options}
        })
    }

    handleSyncClick = (data) => {
        this.setState({viewSyncDialog: true, dataToSync: [data]})
    }

    handleEditDataClick = (data, options ={}) => {

        //load missing data if needed
        let {type, _version} = this.pageParams

        if(options.type){
            type = options.type
        }
        const callback = options.callback

        const typeDefinition = this.types[type]
        const typeData = this.types[type]
        let fieldsToLoad = []

        if(typeDefinition && typeDefinition.onlyRequestedFields){
            fieldsToLoad= this.getFieldsActiveOrInactive(type,false)
        }

        typeData.fields.forEach(field => {
            if (field.alwaysLoad === false && fieldsToLoad.indexOf(field.name)<0) {
                fieldsToLoad.push(field.name)
            }
        })


        const variables = {_version, filter: '_id=' + data._id}

        Hook.call('TypeTableBeforeEdit', {type, data, variables, fieldsToLoad})

        if (fieldsToLoad.length > 0) {
            const queries = getTypeQueries(type, fieldsToLoad)
            client.query({
                fetchPolicy: 'network-only',
                query: queries.query,
                variables
            }).then(response => {
                const storeKey = this.getStoreKey(type)

                fieldsToLoad.forEach(field => {
                    data[field] = response.data[storeKey].results[0][field]
                })

                this.setState({createEditDialog: true,createEditDialogOption:{type, title:type, callback}, dataToEdit: data})

            }).catch(error => {
                console.log(error.message)
                this.setState({data: null})
            })

        } else {
            this.setState({createEditDialog: true,createEditDialogOption:{type, title:type, callback}, dataToEdit: data})
        }
    }

    handleCopyClick = (data, fields) => {
        const newData = {}
        fields.forEach(field => {
            if(field.clone !== undefined) {
                if (field.clone.constructor === String ) {
                    if(!field.localized) {
                        const tpl = new Function(DomUtil.toES5('const {' + Object.keys(data).join(',') + '} = this.data;return `' + field.clone + '`;'))
                        newData[field.name] = tpl.call({data})
                    }
                }else{
                    newData[field.name] = field.clone
                }
            }
        })
        this.cloneData({_id: data._id, ...newData}, data)
    }
    handleConfirmDialog = (action) => {
        const {confirmDialog} = this.state
        console.log('handleConfirmDialog', action, confirmDialog)
        if(action) {
            const pageParams = Object.assign({},this.pageParams)
            if(confirmDialog.type){
                pageParams.type = confirmDialog.type
            }
            if (confirmDialog.action === 'deleteEntries' && action.key === 'yes') {
                this.deleteData(pageParams, confirmDialog.payload.reduce((acc, item) => {
                    acc.push(item._id)
                    return acc
                }, []), confirmDialog.callback)
            } else {
                Hook.call('TypeContainerConfirmDialog', {type: pageParams.type, confirmDialog, action}, this)
            }
        }
        this.setState({confirmDialog: {open:false}, selectAllRows: false, selectedRows: {}})
    }

    handleCloneClollection = (action) => {
        if (action && action.key === 'create') {
            const {type} = this.pageParams
            this.cloneCollection({type, name: this.state.collectionName, empty: this.state.collectionEmpty})
        }
        this.setState({confirmCloneColDialog: false, collectionName: ''})
    }


    // position of the edited entry in the loaded list (previous / next buttons in the edit dialog)
    getEditNavigation = (dataToEdit, option) => {
        const results = this.state.data && this.state.data.results
        if (!dataToEdit || !dataToEdit._id || !results || !results.length ||
            (option && option.type && option.type !== this.pageParams.type)) {
            return null
        }
        const idx = results.findIndex(r => r && r._id === dataToEdit._id)
        if (idx < 0) {
            return null
        }
        return {hasPrev: idx > 0, hasNext: idx < results.length - 1}
    }

    handleEditNavigate = (direction) => {
        const {dataToEdit, createEditDialogOption} = this.state
        const results = this.state.data && this.state.data.results
        if (!dataToEdit || !results) {
            return
        }
        const idx = results.findIndex(r => r && r._id === dataToEdit._id)
        const target = idx >= 0 && results[idx + direction]
        if (target) {
            this.handleEditDataClick(target, {callback: createEditDialogOption && createEditDialogOption.callback})
        }
    }

    handleCreateEditData = (action) => {
        this.setState({createEditDialog: false, createEditDialogOption: null, dataToEdit: null})
    }

    handleViewSettingClose = (action) => {
        this.setState({viewSettingDialog: false})
        const {type} = this.pageParams
        const typeDefinition = this.types[type]
        if(typeDefinition && typeDefinition.onlyRequestedFields) {
            this.getData(this.pageParams, true)
        }
    }

    handleViewCollectionClose = (action) => {
        this.setState({manageColDialog: false})
    }
}

TypesContainer.propTypes = {
    history: PropTypes.object.isRequired,
    location: PropTypes.object.isRequired,
    match: PropTypes.object.isRequired,
    fixType: PropTypes.string,
    baseUrl: PropTypes.string,
    baseFilter: PropTypes.string,
    settings: PropTypes.object,
    title: PropTypes.any,
    onRef: PropTypes.func,
    /* To get and set settings */
    setKeyValue: PropTypes.func.isRequired,
    keyValueMap: PropTypes.object
}

export default withKeyValues(TypesContainer, ['TypesContainerSettings'])
