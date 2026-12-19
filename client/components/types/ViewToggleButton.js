import React from 'react'
import ToggleButton from '@mui/material/ToggleButton'
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup'
import {getIconByKey} from '../ui/impl/material/icon'

/*
 * Switch between the views of a list (e.g. large icons / tree / table), used above the list of a type
 * (Media, CmsPage). views: [{value, icon (key of the icon map), title}]
 */
export default function ViewToggleButton({onChange, value, views}) {
    // own state: the button shows the new view right away (the settings are saved asynchronously)
    const [view, setView] = React.useState(value || views[views.length - 1].value)

    React.useEffect(() => {
        if (value && value !== view) {
            setView(value)
        }
    }, [value])

    const handleChange = (event, newView) => {
        // clicking the active button would deselect it
        if (!newView) return
        setView(newView)
        onChange(event, newView)
    }

    return <ToggleButtonGroup
        color="primary"
        value={view}
        exclusive
        size="small"
        onChange={handleChange}>
        {views.map(({value, icon, title}) => {
            const Icon = getIconByKey(icon)
            return <ToggleButton key={value} value={value} title={title} aria-label={title}><Icon/></ToggleButton>
        })}
    </ToggleButtonGroup>
}
