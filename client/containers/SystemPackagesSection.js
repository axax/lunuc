import React from 'react'
import {Typography, Chip, Select, MenuItem, FormControl, InputLabel} from 'ui/admin'
import {_t} from 'util/i18n.mjs'
import {StyledSystemTable} from './systemStyles'

/**
 * npm packages of /admin/system -> Update (api/util/systemPackages.mjs, shell/start.sh -m npm):
 * overview row values, details and dialog contents. SystemUpdatePanel puts them together.
 */

export const PACKAGES_QUERY = `query systemPackagesInfo($fetch:Boolean){systemPackagesInfo(fetch:$fetch){
    total checkedAt fetchError updates{name from to breaking}}}`

const breakingOf = packages => packages.updates.filter(u => u.breaking)

export const packagesState = (packages, cannotUpdateReason) => {
    const count = packages.updates.length
    let chip
    if (packages.fetchError) chip = {color: 'default', label: '?'}
    else if (count) chip = {color: 'info', label: _t('SystemPackages.updatesAvailable')}
    else chip = {color: 'success', label: _t('SystemUpdate.upToDate')}
    return {
        installed: packages.total === null ? '–' : _t('SystemPackages.count', {count: packages.total}),
        available: count ? _t('SystemPackages.updateCount', {count, breaking: breakingOf(packages).length}) : '–',
        chip,
        action: {
            label: _t('SystemUpdate.updateDots'), dialog: 'npm',
            reason: cannotUpdateReason || packages.fetchError || (count ? null : _t('SystemUpdate.upToDate'))
        }
    }
}

export const PackagesDetails = ({packages}) => <>
    {packages.fetchError && <Typography color="error" variant="body2" gutterBottom>{packages.fetchError}</Typography>}
    {packages.updates.length > 0 && <StyledSystemTable>
        <thead>
            <tr><th>{_t('SystemRuntime.package')}</th><th>package.json</th><th>{_t('SystemUpdate.available')}</th><th/></tr>
        </thead>
        <tbody>{packages.updates.map(u => <tr key={u.name}>
            <td className="mono">{u.name}</td>
            <td className="mono nowrap">{u.from}</td>
            <td className="mono nowrap">{u.to}</td>
            <td>{u.breaking && <Chip size="small" color="warning" label="Major"/>}</td>
        </tr>)}</tbody>
    </StyledSystemTable>}
    <Typography variant="body2" sx={{color: 'text.secondary'}}>{_t('SystemPackages.info')}</Typography>
</>

export const packagesDialog = (packages, {target, onTarget, restart, restartSelect, mutation}) => {
    const breaking = breakingOf(packages)
    return {
        title: _t('SystemPackages.confirmTitle'),
        label: _t('SystemUpdate.updateNow'),
        mutation,
        variables: {mode: 'npm', target, restart, force: false},
        content: <>
            <FormControl size="small" fullWidth sx={{mt: 1, mb: 2}}>
                <InputLabel id="system-packages-target">{_t('SystemPackages.target')}</InputLabel>
                <Select labelId="system-packages-target" label={_t('SystemPackages.target')} value={target}
                        onChange={e => onTarget(e.target.value)}>
                    <MenuItem value="latest">{_t('SystemPackages.targetLatest')}</MenuItem>
                    <MenuItem value="semver">{_t('SystemPackages.targetSemver')}</MenuItem>
                </Select>
            </FormControl>
            {restartSelect}
            <Typography>{_t('SystemPackages.confirmText', {restart})}</Typography>
            {target === 'latest' && breaking.length > 0 && <Typography color="warning.main" sx={{mt: 1}}>
                {_t('SystemPackages.breaking', {packages: breaking.map(u => u.name).join(', ')})}</Typography>}
            <Typography variant="body2" sx={{color: 'text.secondary', mt: 1}}>{_t('SystemPackages.commitHint')}</Typography>
        </>
    }
}
