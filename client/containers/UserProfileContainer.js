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
    useThemeName
} from 'ui/admin'
import {saveUserTheme} from '../util/theme'
import {graphql} from '../middleware/graphql'
import {_t} from 'util/i18n.mjs'
import TypePicker from '../components/TypePicker'
import {getImageSrc} from '../util/media'
import Hook from '../../util/hook.cjs'
import config from 'gen/config-client'

const ThemeSelect = () => {
    const themeName = useThemeName()
    return <SimpleSelect
        label={_t('Profile.theme')}
        fullWidth={true}
        value={themeName}
        onChange={(e) => {
            saveUserTheme(e.target.value)
        }}
        items={THEMES.map(({value, name}) => ({value, name}))}
    />
}

// name of a language in the language of the page, e.g. de -> Deutsch
const languageName = (lang) => {
    try {
        const name = new Intl.DisplayNames([lang], {type: 'language'}).of(lang)
        return name.charAt(0).toUpperCase() + name.slice(1)
    } catch (e) {
        return lang
    }
}

// preferred language of the user (user.language), the admin texts are loaded in this language
const LanguageSelect = ({me, updateMe}) => {
    const [value, setValue] = React.useState(me.language || '')
    return <SimpleSelect
        label={_t('Profile.language')}
        fullWidth={true}
        value={value}
        onChange={(e) => {
            const language = e.target.value
            setValue(language)
            // username and email are needed for the "already taken" check of updateMe
            updateMe({username: me.username, email: me.email, language}).then(() => {
                // translations are registered once at startup -> load the user data again and reload
                if (!_app_.noStorage) {
                    localStorage.setItem('refreshUserData', 'true')
                }
                window.location.reload()
            })
        }}
        items={[{value: '', name: _t('Profile.languageDefault')}].concat((config.LANGUAGES || []).map(lang => ({value: lang, name: languageName(lang)})))}
    />
}

const Section = ({title, hint, children, sx}) => <Card sx={{height: '100%', borderRadius: '6px', '&:hover': {transform: 'none'}, ...sx}}>
    <Typography variant="h5" component="h2" sx={{fontWeight: 600}} gutterBottom={!hint}>{title}</Typography>
    {hint && <Typography variant="body2" color="text.secondary" gutterBottom>{hint}</Typography>}
    <Box sx={{display: 'flex', flexDirection: 'column', gap: 2, mt: 2}}>
        {children}
    </Box>
</Card>

const Actions = ({children}) => <Box sx={{display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 2, flexWrap: 'wrap'}}>{children}</Box>

class UserProfileContainer extends React.Component {

    saveNoteTimeouts = {}


    constructor(props) {
        super(props)

        this.state = {
            usernameError: '',
            message: '',
            loading: false,
        }
    }

    static getDerivedStateFromProps(nextProps, prevState) {
        if (nextProps.me && prevState.me !== nextProps.me) {
            return Object.assign({}, prevState, {
                me: nextProps.me,
                username: nextProps.me.username,
                email: nextProps.me.email,
                picture: nextProps.me.picture?[nextProps.me.picture]:[],
                note: nextProps.me.note
            })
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
                [name]: value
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
        this.setState({usernameError: '', loading: true})

        this.props.updateMe({username: this.state.username,
            email: this.state.email,
            picture: this.state.picture.length>0?this.state.picture[0]._id:null
        }).then(resp => {
                this.setState({loading: false})
            })
            .catch(res => {
                this.setState({loading: false})
                if (res.error) {
                    if (res.error.key === 'username.taken') {
                        this.setState({username: this.props.me.username, usernameError: res.error.message})
                    }
                }
            })
    }

    updatePassword = (e) => {
        e.preventDefault()

        const {password, passwordConfirm} = this.state

        if(password !== passwordConfirm){

            this.setState({passwordError: 'Passwörter stimmen nicht überrein'})
        }else{
            this.setState({passwordError: '', loading: true})
            this.props.updateMe({email: this.state.email, password, passwordConfirm})
                .then(resp => {
                    this.setState({password:'',passwordConfirm:'', passwordMessage: 'Passwort wurde gespeichert',loading: false})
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
        console.log('render UserProfileContainer')
        const {username, email, picture, password, passwordConfirm, passwordError, passwordMessage, usernameError, loading, note} = this.state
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

        const pictureSrc = picture && picture.length > 0 ? getImageSrc(picture[0], 'thumbnail') : undefined

        // sections of extensions (e.g. two-factor authentication of webauthn)
        const extensionSections = []
        Hook.call('UserProfileSections', {sections: extensionSections, Section, me})

        return <Box sx={{maxWidth: 1100}}>
            <Box sx={{display: 'flex', alignItems: 'center', gap: 3, mb: 4, flexWrap: 'wrap'}}>
                <Avatar src={pictureSrc} alt={username} sx={{
                    width: 84, height: 84, fontSize: '2rem', fontWeight: 600,
                    bgcolor: 'primary.main', color: 'primary.contrastText',
                    boxShadow: 3
                }}>{(username || '?').charAt(0).toUpperCase()}</Avatar>
                <Box sx={{minWidth: 0}}>
                    <Typography variant="h4" component="h1">{username || _t('Profile.title')}</Typography>
                    <Typography color="text.secondary">{email}</Typography>
                    {me.role && <Chip size="small" color="primary" variant="outlined" label={me.role.name} sx={{mt: 1}}/>}
                </Box>
            </Box>

            <Box sx={{display: 'grid', gap: 3, gridTemplateColumns: {xs: '1fr', md: '1fr 1fr'}, alignItems: 'start'}}>

                <Section title={_t('Profile.title')}>
                    <TextField fullWidth={true} type="text" label="Benutzername" name="username" value={username}
                               error={!!usernameError} helperText={usernameError || undefined}
                               onChange={this.handleInputChange}/>
                    <TextField fullWidth={true} type="email" label="Email" name="email" value={email} onChange={this.handleInputChange}/>
                    <TypePicker onChange={this.handleInputChange} filter="mimeType=image" multi={false} value={picture}
                                name="picture" fullWidth={true} placeholder={_t('Profile.picture')} type="Media"/>
                    <Actions>
                        <Button onClick={this.updateProfile.bind(this)} disabled={loading} variant="contained" color="primary">{_t('core.save')}</Button>
                    </Actions>
                </Section>

                <Box sx={{display: 'flex', flexDirection: 'column', gap: 3}}>
                    <Section title={_t('Profile.appearance')}>
                        <ThemeSelect/>
                        <LanguageSelect me={me} updateMe={this.props.updateMe}/>
                    </Section>

                    <Section title={_t('Profile.roleCapabilities')} hint={_t('Profile.roleHint')}>
                        <Typography variant="subtitle1" component="p">{_t('Profile.currentRole', me.role)}</Typography>
                        <Box sx={{display: 'flex', flexWrap: 'wrap', gap: 1}}>
                            {me.role.capabilities.map((v, i) => <Chip key={i} size="small" label={v}/>)}
                        </Box>
                    </Section>
                </Box>

                <Section title={_t('Profile.changePassword')}>
                    <TextField fullWidth={true} type="password" label="Password" name="password" autoComplete="new-password"
                               value={password || ''} onChange={this.handleInputChange}/>
                    <TextField fullWidth={true} type="password" label="Passwort bestätigen" name="passwordConfirm" autoComplete="new-password"
                               value={passwordConfirm || ''} error={!!passwordError} helperText={passwordError || undefined}
                               onChange={this.handleInputChange}/>
                    <Actions>
                        {passwordMessage && <Typography variant="body2" color="success.main">{passwordMessage}</Typography>}
                        <Button onClick={this.updatePassword.bind(this)} disabled={loading} variant="contained" color="primary">{_t('core.save')}</Button>
                    </Actions>
                </Section>

                <Section title={_t('Profile.note')}>
                    {noteElements}
                    <Actions>
                        <Button variant="outlined" color="primary" onClick={this.createNote}>{_t('Profile.addNote')}</Button>
                    </Actions>
                </Section>

                {extensionSections}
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
