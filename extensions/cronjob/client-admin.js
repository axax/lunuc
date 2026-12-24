import React from 'react'
import Hook from 'util/hook.cjs'
import Async from 'client/components/Async'
import Util from 'client/util/index.mjs'
import {client} from 'client/middleware/graphql'
import {CAPABILITY_RUN_SCRIPT} from 'util/capabilities.mjs'
import {_t, registerTrs} from '../../util/i18n.mjs'
import {translations} from './translations/admin'
import GenericForm from '../../client/components/GenericForm'
import {parseMetaParams, parseValue, toFormValue} from './util/metaParams.mjs'

registerTrs(translations, 'CronJobExtension')

const SimpleDialog = (props) => <Async {...props} expose="SimpleDialog"
                                       load={() =>import(/* webpackChunkName: "admin" */ '../../gensrc/ui/admin')}/>


const CronJobResult = (props) => <Async {...props}
                                         load={() => import(/* webpackChunkName: "admin" */ './components/CronJobResult')}/>

const CronExpressionField = (props) => <Async {...props}
                                               load={() => import(/* webpackChunkName: "admin" */ './components/CronExpressionField')}/>

const RunningCronJobs = (props) => <Async {...props}
                                           load={() => import(/* webpackChunkName: "admin" */ './components/RunningCronJobs')}/>

// compact cells for the list view (loaded with the admin chunk)
const CronJobCell = (props) => <Async {...props} asyncKey="CronJobCell"
                                       load={() => import(/* webpackChunkName: "admin" */ './components/CronJobCell')}/>

const CmsViewContainer = (props) => <Async {...props}
                                            load={() => import(/* webpackChunkName: "admin" */ '../cms/containers/CmsViewContainer')}/>

// pseudo field that renders the page system/info in its own tab, it is not part of the type and never saved.
// A tab panel is only rendered when it is active, so the page is loaded when the tab is opened
const SYSTEM_INFO_FIELD = 'systemInfo__'
const SYSTEM_INFO_PROPS = {title: 'Server'}

// the cms page has an input: Enter must not submit the surrounding edit form
const preventSubmit = e => {
    if (e.key === 'Enter' && e.target.tagName === 'INPUT') {
        e.preventDefault()
    }
}

// space between the row with the switches and the label of the next field
const SWITCH_SPACER = <div key="switchSpacer" style={{height: '1rem'}}/>

// shorter column titles for the list
const COLUMN_TITLES = {
    expression: 'CronJob.list.col.expression',
    execfilter: 'CronJob.list.col.execfilter',
    lastRunAt: 'CronJob.list.col.lastRunAt',
    active: 'CronJob.list.col.active'
}

const showRunningCronJobs = (container) => {
    container.setState({
        simpleDialog: {
            title: _t('CronJob.running.title'),
            fullWidth: true,
            maxWidth: 'md',
            actions: [{key: 'close', label: _t('CronJob.running.close'), variant: 'contained'}],
            onClose: () => container.setState({simpleDialog: false}),
            children: <RunningCronJobs/>
        }
    })
}


const runCronJob = ({action, dataToEdit, fields, meta, metaValues}) => {
    const runOnlyScript = action.key === 'run_script'
    const startTime = Date.now()
    const setResponse = (cronjobResponse) => {
        if (meta && meta.TypeContainer) {
            meta.TypeContainer.setState({cronjobResponse: {...cronjobResponse, duration: Date.now() - startTime}})
        }
    }
    return client.query({
        fetchPolicy: 'network-only',
        timeout: 0,
        query: `query runCronJob($cronjobId:String,$script:String,$scriptLanguage:String,$sync:Boolean,$noEntry:Boolean,$workerThread:Boolean,$meta:String){runCronJob(cronjobId:$cronjobId,script:$script,scriptLanguage:$scriptLanguage,sync:$sync,noEntry:$noEntry,workerThread:$workerThread,meta:$meta){status result}}`,
        variables: {
            script: fields.script,
            scriptLanguage: fields.scriptLanguage,
            workerThread: fields.workerThread,
            cronjobId: dataToEdit ? dataToEdit._id : 'none',
            sync: runOnlyScript,
            noEntry: runOnlyScript || (dataToEdit && dataToEdit.noEntry),
            meta: metaValues && Object.keys(metaValues).length > 0 ? JSON.stringify(metaValues) : undefined
        }
    }).then(response => {
        const runCronJob = response && response.data && response.data.runCronJob
        if (runCronJob && runCronJob.status) {
            setResponse({status: runCronJob.status, result: runCronJob.result})
        }
    }).catch(error => {
        console.log(error.message)
        setResponse({error: error.message})
    })
}

// last used values per cronjob, only a convenience for the current browser
const storageKey = id => `CronJobMeta_${id || 'new'}`
const loadLastMeta = id => {
    try {
        return JSON.parse(localStorage.getItem(storageKey(id))) || {}
    } catch (e) {
        return {}
    }
}
const saveLastMeta = (id, values) => {
    try {
        localStorage.setItem(storageKey(id), JSON.stringify(values))
    } catch (e) {
    }
}

const EXTRA_FIELD = '__extraMeta'

const showMetaForm = ({container, cronjobId, params, run}) => {
    const last = loadLastMeta(cronjobId)
    const formFields = {}
    const values = {}
    const known = new Set()

    params.forEach(param => {
        known.add(param.name)
        const field = {label: param.label, fullWidth: true}
        if (param.label !== param.name) {
            field.helperText = `this.meta.${param.name}`
        }
        if (param.type === 'boolean') {
            field.type = 'Boolean'
        } else if (param.type === 'select') {
            field.uitype = 'select'
            field.enum = [{name: '', value: ''}, ...param.options.map(o => ({name: o, value: o}))]
        } else if (param.type === 'json' || param.type === 'text') {
            field.uitype = 'textarea'
        }
        if (param.type === 'json' || param.type === 'auto') {
            field.placeholder = param.type === 'json' ? 'JSON' : 'Text, Zahl, true/false oder JSON'
        }
        formFields[param.name] = field
        values[param.name] = toFormValue(param.name in last ? last[param.name] : param.defaultValue, param.type)
    })

    // values not declared in the script (e.g. from an earlier run) can be passed as JSON
    const extra = Object.keys(last).reduce((acc, key) => {
        if (!known.has(key)) acc[key] = last[key]
        return acc
    }, {})
    formFields[EXTRA_FIELD] = {label: _t('CronJob.meta.extra'), fullWidth: true, uitype: 'textarea', placeholder: '{"key": "value"}'}
    values[EXTRA_FIELD] = Object.keys(extra).length ? JSON.stringify(extra) : ''

    let form
    const close = () => container.setState({simpleDialog: false})

    container.setState({
        simpleDialog: {
            title: _t('CronJob.meta.title'),
            fullWidth: true,
            maxWidth: 'sm',
            actions: [{key: 'cancel', label: _t('CronJob.meta.cancel')},
                {key: 'run_empty', label: _t('CronJob.meta.runWithout')},
                {key: 'run', label: _t('CronJob.meta.run'), variant: 'contained'}],
            onClose: (action) => {
                if (!action || action.key === 'cancel' || action.key === 'Escape' || !action.key) {
                    close()
                } else if (action.key === 'run_empty') {
                    close()
                    run()
                } else if (action.key === 'run') {
                    const metaValues = {}
                    const errors = {}
                    const state = form ? form.state.fields : values

                    if (state[EXTRA_FIELD] && state[EXTRA_FIELD].trim()) {
                        try {
                            Object.assign(metaValues, JSON.parse(state[EXTRA_FIELD]))
                        } catch (e) {
                            errors[EXTRA_FIELD] = e.message
                        }
                    }
                    params.forEach(param => {
                        try {
                            const v = parseValue(state[param.name], param.type)
                            if (v !== undefined) metaValues[param.name] = v
                        } catch (e) {
                            errors[param.name] = e.message
                        }
                    })
                    if (Object.keys(errors).length > 0) {
                        if (form) form.setState({fieldErrors: errors})
                        return
                    }
                    saveLastMeta(cronjobId, metaValues)
                    close()
                    run(metaValues)
                }
            },
            children: <>
                <p style={{marginTop: 0}}>{_t('CronJob.meta.text')}</p>
                <GenericForm onRef={e => form = e} primaryButton={false} fields={formFields} values={values}/>
            </>
        }
    })
}


// manual start: asks for the meta input parameters first if the script has some
const startCronJob = ({action, dataToEdit, fields, meta}) => {
    const params = parseMetaParams(fields.script)
    const run = (metaValues) => runCronJob({action, dataToEdit, fields, meta, metaValues})

    if (params.length === 0 || !meta || !meta.TypeContainer) {
        return run()
    }
    showMetaForm({container: meta.TypeContainer, cronjobId: dataToEdit && dataToEdit._id, params, run})
}

// play button in the list: the script is not loaded in the list, so get it first
const startCronJobFromList = (container, item) =>
    client.query({
        fetchPolicy: 'network-only',
        query: 'query cronJobs($filter:String){cronJobs(filter:$filter,limit:1){results{_id script scriptLanguage workerThread noEntry}}}',
        variables: {filter: `_id==${item._id}`}
    }).then(response => {
        const entry = response && response.data && response.data.cronJobs && response.data.cronJobs.results && response.data.cronJobs.results[0]
        if (!entry) {
            container.setState({cronjobResponse: {error: 'CronJob not found'}})
            return
        }
        const started = startCronJob({action: {key: 'run'}, dataToEdit: entry, fields: entry, meta: {TypeContainer: container}})
        // update "last run" in the list
        return Promise.resolve(started).then(() => started && container.getData(container.pageParams, false))
    }).catch(error => container.setState({cronjobResponse: {error: error.message}}))


export default () => {

    Hook.on('TypeCreateEditAction', function ({type, action, dataToEdit, createEditForm, meta}) {
        if (type === 'CronJob' && action && action.key && action.key.startsWith('run')) {
            startCronJob({action, dataToEdit, fields: createEditForm.state.fields, meta})
        }
    })


    Hook.on('TypeTableColumns', function ({type, columns}) {
        if (type === 'CronJob') {
            columns.forEach(col => {
                if (COLUMN_TITLES[col.id]) {
                    col.title = _t(COLUMN_TITLES[col.id])
                }
            })
        }
    })


    Hook.on('TypeTable', function ({type, dataSource, data, container}) {
        if (type !== 'CronJob' || !data || !data.results) {
            return
        }
        const canRun = Util.hasCapability({userData: _app_.user}, CAPABILITY_RUN_SCRIPT)
        let index = 0
        data.results.forEach(item => {
            if (!item) return // same as in TypesContainer.renderTable
            const row = dataSource[index++]
            if (!row) return

            if (row.name !== undefined && item.key && row.key === undefined) {
                // key column is hidden by default -> show it below the name
                row.name = <>{row.name}<CronJobCell kind="sub" value={item.key}/></>
            }
            if (row.expression !== undefined) {
                row.expression = <>{row.expression}<CronJobCell kind="cron" value={item.expression}/></>
            }
            if (row.execfilter !== undefined) {
                row.execfilter = <CronJobCell kind="execfilter" value={item.execfilter}/>
            }
            if (row.lastRunAt !== undefined) {
                row.lastRunAt = <CronJobCell kind="lastRun" value={item.lastRunAt}
                                             expression={item.expression} active={item.active}/>
            }
            if (canRun && row._action) {
                row._action = <div style={{display: 'flex', alignItems: 'center', justifyContent: 'flex-end'}}>
                    <CronJobCell kind="run" onRun={() => startCronJobFromList(container, item)}/>
                    {row._action}
                </div>
            }
        })
    })


    Hook.on('TypeTableAction', function ({type, actions}) {
        if (type === 'CronJob') {
            if (!Util.hasCapability({userData: _app_.user}, CAPABILITY_RUN_SCRIPT)) {
                return
            }

            const container = this

            actions.unshift({
                name: _t('CronJob.running.show'),
                onClick: () => {
                    showRunningCronJobs(container)
                }
            })
        }
    })


    Hook.on('TypeCreateEdit', ({type, props}) => {
        if (type === 'CronJob') {
            props.actions.unshift({key: 'run', label: 'Run CronJob'})
            props.actions.unshift({key: 'run_script', label: 'Run Script'})
        }
    })

    Hook.on('TypeCreateEditFormFields', ({type, formFields, dataToEdit}) => {
        if (type === 'CronJob') {
            if (formFields.workerThread) {
                formFields.workerThread.extraAfter = SWITCH_SPACER
            }
            formFields[SYSTEM_INFO_FIELD] = {
                name: SYSTEM_INFO_FIELD,
                uitype: 'cronJobSystemInfo',
                tab: 'CronJob.tab.systemInfo',
                label: ''
            }
            if (formFields.expression) {
                formFields.expression.uitype = 'cronExpression'
                formFields.expression.fullWidth = true
            }
        }
    })


    Hook.on('GenericFormField', function ({field, fieldKey, value, result}) {
        if (field.uitype === 'cronExpression') {
            result.component = <CronExpressionField key={fieldKey}
                                                    name={fieldKey}
                                                    label={field.label || field.name}
                                                    value={value}
                                                    error={this.state.fieldErrors && this.state.fieldErrors[fieldKey]}
                                                    readOnly={field.readOnly || field.uiReadOnly}
                                                    onBlur={this.handleBlur}
                                                    onChange={newValue => this.handleInputChange({target: {name: fieldKey, value: newValue}})}/>
        } else if (field.uitype === 'cronJobSystemInfo') {
            result.component = <div key={fieldKey} onKeyDown={preventSubmit}>
                <CmsViewContainer slug="system/info" dynamic={true} user={_app_.user} _props={SYSTEM_INFO_PROPS}/>
            </div>
        }
    })

    Hook.on('TypeCreateEditBeforeSave', function ({type, editedData, optimisticData}) {
        if (type === 'CronJob') {
            if (editedData) delete editedData[SYSTEM_INFO_FIELD]
            if (optimisticData) delete optimisticData[SYSTEM_INFO_FIELD]
        }
    })


    Hook.on('TypeCreateEditChange', function ({field, type}) {
        if (type === 'CronJob' && field.name === 'execfilter') {

            client.query({
                fetchPolicy: 'network-only',
                query: 'query testExecFilter($filter:String!){testExecFilter(filter:$filter){match}}',
                variables: {
                    filter: field.value
                }
            }).then(response => {
                if (!response.data.testExecFilter.match) {
                    field.target.style.backgroundColor = 'red'
                } else {
                    field.target.style.backgroundColor = 'green'
                }
            })
        }
    })


    Hook.on('TypesContainerRender', function ({type, content}) {
        if (type === 'CronJob') {
            const cronjobResponse = this.state.cronjobResponse
            if (cronjobResponse) {
                content.push(<SimpleDialog fullWidth={true} maxWidth="md" key="cronjobDialog" open={true}
                                           onClose={() => {this.setState({cronjobResponse: null})}}
                                           actions={[{key: 'ok', label: 'Ok', variant: 'contained'}]}
                                           title={_t('CronJob.result.title')}>
                    <CronJobResult {...cronjobResponse}/>
                </SimpleDialog>)
            }
        }
    })
}