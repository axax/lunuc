import React from 'react'
import Box from '@mui/material/Box'
import PropTypes from 'prop-types'
import compose from 'util/compose'
import {
    Button,
    Typography,
    TextField,
    DeleteIconButton,
    Chip,
    Card,
    Avatar,
    SimpleSelect,
    THEMES,
    getThemeName
} from 'ui/admin'
import {saveUserTheme} from '../util/theme'
import {graphql} from '../middleware/graphql'
import {_t} from 'util/i18n.mjs'
import TypePicker from '../components/TypePicker'
import {getImageSrc} from '../util/media'
import Hook from '../../util/hook.cjs'
import config from 'gen/config-client'

// name of a language in the language of the page, e.g. de -> Deutsch
const languageName = (lang) => {
    try {
        const name = new Intl.DisplayNames([lang], {type: 'language'}).of(lang)
        return name.charAt(0).toUpperCase() + name.slice(1)
    } catch (e) {
        return lang
    }
}

// the theme adds a margin to fields and buttons: without it they are aligned with the title of the section
const sectionContentSx = {
    display: 'flex', flexDirection: 'column', gap: 2.5, mt: 2.5,
    '& .MuiFormControl-root': {m: 0},
    '& .MuiFormControl-fullWidth': {width: '100%'},
    '& > .MuiButton-root': {mx: 0, alignSelf: 'flex-start'}
}

const Section = ({title, hint, children, sx}) => <Card sx={{
    borderRadius: '6px',
    // no hover effect of the theme: a section is not clickable
    '&:hover': {transform: 'none', boxShadow: 'none'},
    ...sx
}}>
    <Typography variant="h5" component="h2" sx={{fontWeight: 600}} gutterBottom={!!hint}>{title}</Typography>
    {hint && <Typography variant="body2" color="text.secondary">{hint}</Typography>}
    <Box sx={sectionContentSx}>
        {children}
    </Box>
</Card>

const Actions = ({children}) => <Box sx={{
    display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 2, flexWrap: 'wrap',
    '& .MuiButton-root': {m: 0}
}}>{children}</Box>

const Column = ({children}) => <Box sx={{display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0}}>{children}</Box>

// technical names, only rendered on request
const Capabilities = ({capabilities}) => {
    const [open, setOpen] = React.useState(false)
    return <>
        <Button size="small" variant="outlined" aria-expanded={open} onClick={() => setOpen(!open)}>
            {_t(open ? 'Profile.hideCapabilities' : 'Profile.showCapabilities', {count: capabilities.length})}
        </Button>
        {open && <Box component="ul" sx={{
            display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', columnGap: 3,
            listStyle: 'none', m: 0, p: 0
        }}>
            {capabilities.slice().sort().map(name => <Typography key={name} component="li" variant="body2" sx={{
                py: 0.75, borderBottom: 1, borderColor: 'divider', overflowWrap: 'anywhere'
            }}>{name}</Typography>)}
        </Box>}
    </>
}

// the values of the form that are stored in the user
const getProfileValues = (me) => ({
    username: me.username || '',
    email: me.email || '',
    language: me.language || '',
    picture: me.picture ? [me.picture] : []
})

const getPictureId = ({picture}) => picture.length > 0 ? picture[0]._id : null

const isSameProfile = (a, b) => a.username === b.username && a.email === b.email &&
    a.language === b.language && getPictureId(a) === getPictureId(b)

class UserProfileContainer extends React.Component {

    saveNoteTimeouts = {}


    constructor(props) {
        super(props)

        this.state = {
            usernameError: '',
            loading: false,
            theme: getThemeName()
        }
    }

    static getDerivedStateFromProps(nextProps, prevState) {
        if (nextProps.me && prevState.me !== nextProps.me) {
            const newState = {me: nextProps.me, note: nextProps.me.note}
            const values = getProfileValues(nextProps.me)
            // me also changes when a note is added or removed: keep what is typed but not saved yet
            if (!prevState.me || !isSameProfile(values, getProfileValues(prevState.me))) {
                Object.assign(newState, values, {saved: values})
            }
            return newState
        }
        // No state update necessary
        return null
    }

    saveNote = (id, value, timeout) => {
        clearTimeout(this.saveNoteTimeouts[id])
        this.saveNoteTimeouts[id] = setTimeout(() => {
            console.log('save note', value)
            this.setState({loading: true})

            this.props.updateNote({value: value, id: id})
                .then(resp => {
                    this.setState({loading: false})
                })
                .catch(error => {
                    this.setState({loading: false})
                    console.error(error)
                })
        }, timeout)
    }


    handleInputChange = (e) => {
        const target = e.target
        const value = target.type === 'checkbox' ? target.checked : target.value
        const name = target.name

        if (name === 'note') {
            let note = this.state.note.map(
                (o) => {
                    if (target.id === o._id) {
                        return Object.assign({}, o, {value: value})
                    }
                    return o
                }
            )
            this.setState({
                [name]: note
            })
            // auto save note after 5s
            this.saveNote(target.id, value, 5000)
        } else {
            this.setState({
                [name]: value,
                profileSaved: false
            })
        }
    }


    handleBlur = (e) => {
        const target = e.target
        const value = target.type === 'checkbox' ? target.checked : target.value

        if (this.saveNoteTimeouts[target.id]) {
            this.saveNote(target.id, value, 0)
        }
    }


    updateProfile = (e) => {
        e.preventDefault()
        const {username, email, language, picture, theme, saved} = this.state
        const values = {username, email, language, picture}
        this.setState({usernameError: '', loading: true})

        const request = isSameProfile(values, saved) ? Promise.resolve() :
            this.props.updateMe({username, email, language, picture: getPictureId(values)})

        request.then(resp => {
            const themeRequest = theme !== getThemeName() ? saveUserTheme(theme) : null
            // the server normalizes the username
            values.username = resp?.data?.updateMe?.username || username
            return Promise.resolve(themeRequest).then(() => {
                if (language !== saved.language) {
                    // translations are registered once at startup -> load the user data again and reload
                    if (!_app_.noStorage) {
                        localStorage.setItem('refreshUserData', 'true')
                    }
                    window.location.reload()
                    return
                }
                this.setState({username: values.username, saved: values, profileSaved: true, loading: false})
            })
        }).catch(res => {
            this.setState({loading: false})
            if (res.error && res.error.key === 'username.taken') {
                this.setState({usernameError: res.error.message})
            }
        })
    }

    updatePassword = (e) => {
        e.preventDefault()

        const {password, passwordConfirm} = this.state

        if (password !== passwordConfirm) {
            this.setState({passwordError: _t('Profile.passwordMismatch'), passwordMessage: ''})
        } else {
            this.setState({passwordError: '', passwordMessage: '', loading: true})
            this.props.updateMe({password, passwordConfirm})
                .then(() => {
                    this.setState({password: '', passwordConfirm: '', passwordMessage: _t('Profile.passwordSaved'), loading: false})
                })
                .catch(res => {
                    this.setState({loading: false})
                    if (res.error) {
                        this.setState({passwordError: res.error.message})
                    }
                })
        }
    }

    createNote = (e) => {
        e.preventDefault()
        this.setState({loading: true})
        this.props.createNote()
            .then(resp => {
                this.setState({loading: false})
            })
            .catch(error => {
                this.setState({loading: false})
            })
    }

    deleteNote = (e, note) => {
        e.preventDefault()
        this.setState({loading: true})

        this.props.deleteNote({id: note._id})
            .then(resp => {
                this.setState({loading: false})
            })
            .catch(error => {
                this.setState({loading: false})
            })
    }

    render() {
        const {me} = this.props
        if (!me) return null
        const {username, email, language, picture, theme, saved, profileSaved, password, passwordConfirm, passwordError, passwordMessage, usernameError, loading, note} = this.state
        const hasChanges = theme !== getThemeName() || !isSameProfile({username, email, language, picture}, saved)
        let noteElements = []
        if (note) {
            note.forEach(
                (o) => noteElements.push(<div key={o._id} style={{display:'flex', alignItems:'flex-start'}}>
                    <TextField multiline name="note" id={o._id} onBlur={this.handleBlur}
                               onChange={this.handleInputChange}
                               fullWidth={true}
                               defaultValue={o.value}/>
                    <DeleteIconButton id={o._id} onClick={(e) => this.deleteNote(e, o)}/>
                </div>)
            )
        }

        // sections of extensions (e.g. two-factor authentication of webauthn)
        const extensionSections = []
        Hook.call('UserProfileSections', {sections: extensionSections, Section, me})

        return <Box sx={{maxWidth: 1100}}>
            <Box sx={{display: 'flex', alignItems: 'center', gap: 3, mb: 4, flexWrap: 'wrap'}}>
                <Avatar src={saved.picture.length > 0 ? getImageSrc(saved.picture[0], 'thumbnail') : undefined} alt={saved.username} sx={{
                    width: 84, height: 84, fontSize: '2rem', fontWeight: 600,
                    bgcolor: 'primary.main', color: 'primary.contrastText',
                    boxShadow: 3
                }}>{(saved.username || '?').charAt(0).toUpperCase()}</Avatar>
                <Box sx={{minWidth: 0}}>
                    <Typography variant="h4" component="h1">{saved.username || _t('Profile.title')}</Typography>
                    <Typography color="text.secondary">{saved.email}</Typography>
                    {me.role && <Chip size="small" color="primary" variant="outlined" label={me.role.name} sx={{m: 0, mt: 1}}/>}
                </Box>
            </Box>

            <Box sx={{display: 'grid', gap: 3, gridTemplateColumns: {xs: 'minmax(0, 1fr)', md: 'repeat(2, minmax(0, 1fr))'}, alignItems: 'start'}}>

                <Column>
                    <Section title={_t('Profile.title')}>
                        <TextField fullWidth={true} type="text" label={_t('Profile.username')} name="username" value={username}
                                   error={!!usernameError} helperText={usernameError || undefined}
                                   onChange={this.handleInputChange}/>
                        <TextField fullWidth={true} type="email" label={_t('Profile.email')} name="email" value={email} onChange={this.handleInputChange}/>
                        {picture.length > 0 ?
                            <Box sx={{display: 'flex', alignItems: 'center', gap: 2}}>
                                <Avatar variant="rounded" src={getImageSrc(picture[0], 'thumbnail')} alt="" sx={{width: 56, height: 56}}/>
                                <Box sx={{flex: 1, minWidth: 0}}>
                                    <Typography variant="body2" color="text.secondary">{_t('Profile.picture')}</Typography>
                                    <Typography variant="body2" noWrap>{picture[0].name}</Typography>
                                </Box>
                                <DeleteIconButton aria-label={_t('Profile.removePicture')} title={_t('Profile.removePicture')}
                                                  onClick={() => this.handleInputChange({target: {name: 'picture', value: []}})}/>
                            </Box> :
                            <TypePicker onChange={this.handleInputChange} filter="mimeType=image" multi={false} value={picture}
                                        name="picture" fullWidth={true} label={_t('Profile.picture')} type="Media"/>}
                        <SimpleSelect label={_t('Profile.language')} name="language" fullWidth={true} value={language}
                                      onChange={this.handleInputChange}
                                      items={[{value: '', name: _t('Profile.languageDefault')}].concat((config.LANGUAGES || []).map(lang => ({value: lang, name: languageName(lang)})))}/>
                        <SimpleSelect label={_t('Profile.theme')} name="theme" fullWidth={true} value={theme}
                                      onChange={this.handleInputChange}
                                      items={THEMES.map(({value, name}) => ({value, name}))}/>
                        <Actions>
                            {profileSaved && !hasChanges && <Typography variant="body2" color="success.main" role="status">{_t('Profile.saved')}</Typography>}
                            <Button onClick={this.updateProfile} disabled={loading || !hasChanges} variant="contained" color="primary">{_t('core.save')}</Button>
                        </Actions>
                    </Section>

                    <Section title={_t('Profile.changePassword')}>
                        <TextField fullWidth={true} type="password" label={_t('Login.newPassword')} name="password" autoComplete="new-password"
                                   value={password || ''} onChange={this.handleInputChange}/>
                        <TextField fullWidth={true} type="password" label={_t('Profile.confirmPassword')} name="passwordConfirm" autoComplete="new-password"
                                   value={passwordConfirm || ''} error={!!passwordError} helperText={passwordError || undefined}
                                   onChange={this.handleInputChange}/>
                        <Actions>
                            {passwordMessage && <Typography variant="body2" color="success.main" role="status">{passwordMessage}</Typography>}
                            <Button onClick={this.updatePassword} disabled={loading || !password || !passwordConfirm} variant="contained" color="primary">{_t('core.save')}</Button>
                        </Actions>
                    </Section>

                    <Section title={_t('Profile.note')} hint={_t('Profile.noteHint')}>
                        {noteElements}
                        <Actions>
                            <Button variant="outlined" color="primary" onClick={this.createNote}>{_t('Profile.addNote')}</Button>
                        </Actions>
                    </Section>
                </Column>

                <Column>
                    {me.role && <Section title={_t('Profile.roleCapabilities')} hint={_t('Profile.roleHint')}>
                        <Typography>{_t('Profile.currentRole', me.role)}</Typography>
                        <Capabilities capabilities={me.role.capabilities || []}/>
                    </Section>}

                    {extensionSections}
                </Column>
            </Box>
        </Box>
    }
}


UserProfileContainer.propTypes = {
    me: PropTypes.object,
    updateMe: PropTypes.func.isRequired,
    createNote: PropTypes.func.isRequired,
    updateNote: PropTypes.func.isRequired,
    deleteNote: PropTypes.func.isRequired,
    loading: PropTypes.bool
}

const gqlQuery = 'query{me{username email language picture{_id name mimeType} _id note{_id value}role{_id name capabilities}}}'

const gqlUpdate = 'mutation updateMe($username:String,$email:String,$password:String,$passwordConfirm:String,$picture:ID,$language:String){updateMe(username:$username,email:$email,password:$password,passwordConfirm:$passwordConfirm,picture:$picture,language:$language){_id username language}}'

const gqlUpdateNote = 'mutation updateNote($id: ID!, $value: String){updateNote(value:$value,_id:$id){_id value}}'

const gqlCreateNote = 'mutation createNote{createNote{_id value}}'

const gqlDeleteNote = 'mutation deleteNote($id: ID!){deleteNote(_id:$id){_id value}}'


const UserProfileContainerWithGql = compose(
    graphql(gqlQuery, {
        options() {
            return {
                fetchPolicy: 'cache-and-network'
            }
        },
        props: ({data: {loading, me}}) => ({
            me,
            loading
        })
    }),
    graphql(gqlUpdate, {
        props: ({ownProps, mutate}) => ({
            updateMe: (variables) => {
                return mutate({
                    variables
                })
            }
        })
    }),
    graphql(gqlUpdateNote, {
        props: ({ownProps, mutate}) => ({
            updateNote: (args) => mutate({variables: args})
        })
    }),
    graphql(gqlCreateNote, {
        props: ({ownProps, mutate}) => ({
            createNote: () => mutate({
                optimisticResponse: {
                    __typename: 'Mutation',
                    createNote: {
                        __typename: 'Note',
                        _id: '#' + new Date().getTime(),
                        status: 'creating',
                        value: ''
                    }
                },
                update: (proxy, {data: {createNote}}) => {
                    // Read the data from our cache for this query.
                    const storeData = proxy.readQuery({query: gqlQuery})
                    const newData = {...storeData.me}

                    // Add our note from the mutation to the end.
                    if (!newData.note) {
                        newData.note = []
                    } else {
                        newData.note = [...newData.note]
                    }
                    newData.note.push(createNote)
                    // Write our data back to the cache.
                    proxy.writeQuery({query: gqlQuery, data: {...storeData, me: newData}})
                },
            })
        })
    }),
    graphql(gqlDeleteNote, {
        props: ({ownProps, mutate}) => ({
            deleteNote: (args) => mutate({
                variables: args,
                optimisticResponse: {
                    __typename: 'Mutation',
                    deleteNote: {
                        __typename: 'Note',
                        _id: args.id,
                        status: 'deleting',
                        value: ''
                    }
                },
                update: (proxy, {data: {deleteNote}}) => {
                    // Read the data from our cache for this query.
                    const storeData = proxy.readQuery({query: gqlQuery})
                    const newData = {...storeData.me}
                    if (!newData.note) {
                        newData.note = []
                    } else {
                        newData.note = [...newData.note]
                    }
                    // Add our note from the mutation to the end.
                    newData.note = newData.note.filter(note => note._id !== deleteNote._id)
                    // Write our data back to the cache.
                    proxy.writeQuery({query: gqlQuery, data: {...storeData, me: newData}})
                },
            })
        })
    })
)
(UserProfileContainer)

export default UserProfileContainerWithGql
