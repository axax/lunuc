import React, {memo, useState} from 'react'
import {SimpleMenu, SimpleDialog, TextField} from 'ui/admin'
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown'
import {_t} from 'util/i18n.mjs'
import {client} from '../../middleware/graphql'
import {GIT_BRANCHES_QUERY, GIT_CHECKOUT_MUTATION, tr, notify, showError, errorMessage} from './util'

/*
 * branch of a repository as button: menu with the local branches (switch) and "new branch".
 * Used in the toolbar of the file browser and in the git panel. Styling by the parent (button[data-branch]).
 * status: {branch, detached}; onSwitched(): the files of the working tree changed
 */
const BranchSwitcher = ({space, status, disabled, icon, onSwitched}) => {
    const [menu, setMenu] = useState(null)
    const [newBranch, setNewBranch] = useState(null)
    const [busy, setBusy] = useState(false)

    const open = (e) => {
        const rect = e.currentTarget.getBoundingClientRect()
        const position = {left: rect.left, top: rect.bottom}
        client.query({query: GIT_BRANCHES_QUERY, fetchPolicy: 'no-cache', variables: {space}})
            .then(response => setMenu({position, branches: response.data.gitBranches}))
            .catch(e2 => showError(errorMessage(e2)))
    }

    const checkout = (branch, create) => {
        setBusy(true)
        client.mutate({mutation: GIT_CHECKOUT_MUTATION, silent: true, variables: {space, branch, create: !!create}}).then(() => {
            notify(tr(create ? 'git.branchCreated' : 'git.branchSwitched', {branch}))
            if (onSwitched) onSwitched(branch)
        }).catch(e => showError(tr('git.checkoutError', {message: errorMessage(e)}))).finally(() => setBusy(false))
    }

    const create = () => {
        const name = (newBranch || '').trim()
        setNewBranch(null)
        if (name) checkout(name, true)
    }

    return <>
        <button type="button" data-branch title={tr('git.switchBranch')} disabled={disabled || busy} onClick={open}>
            {icon}
            <span>{status.detached ? tr('git.detached') : status.branch}</span>
            <ArrowDropDownIcon/>
        </button>

        {menu && <SimpleMenu open={menu.position} anchorReference="anchorPosition" anchorPosition={menu.position}
                             onClose={() => setMenu(null)} noButton
                             items={[
                                 ...menu.branches.map(b => ({
                                     name: b.name + (b.current ? ' ✓' : ''),
                                     onClick: () => !b.current && checkout(b.name)
                                 })),
                                 {name: tr('git.newBranch'), icon: 'add', divider: true, onClick: () => setNewBranch('')}
                             ]}/>}

        {newBranch !== null && <SimpleDialog open title={tr('git.newBranch')}
                                             onClose={(e) => e.key === 'create' ? create() : setNewBranch(null)}
                                             actions={[{key: 'cancel', label: _t('core.cancel')}, {key: 'create', label: tr('git.createBranch'), type: 'primary'}]}>
            <TextField autoFocus fullWidth size="small" placeholder="feature/..." value={newBranch}
                       helperText={tr('git.newBranchHelp', {branch: status.branch || 'HEAD'})}
                       onChange={(e) => setNewBranch(e.target.value)}
                       onKeyDown={(e) => {
                           if (e.key === 'Enter') create()
                       }}/>
        </SimpleDialog>}
    </>
}

export default memo(BranchSwitcher)
