import React from 'react'
import {
    TextField,
    FormControl,
    Menu,
    MenuItem,
    Chip,
    Avatar,
    IconButton,
    InputAdornment,
    DeleteIcon,
    SearchIcon,
    LaunchIcon,
    Card,
    CardActions,
    CardContent,
    Tooltip
} from 'ui/admin'
import {getImageTag, isValidImage, getImageSrc} from 'client/util/media'
import {convertRawValuesFromPicker} from 'client/util/picker'
import {queryStatemantForType} from 'util/types.mjs'
import {typeDataToLabel} from 'util/typesAdmin.mjs'
import config from 'gen/config-client'
import {getFormFieldsByFieldList} from '../../util/typesAdmin.mjs'

const {DEFAULT_LANGUAGE} = config
import {SimpleMenu, EditIcon} from 'ui/admin'
import {client} from '../middleware/graphql'
import Util from '../util/index.mjs'
import {csv2json} from 'util/csv.mjs'
import Hook from '../../util/hook.cjs'
import GenericForm from './GenericForm'
import {openWindow, openTab} from '../util/window'
import {projectionToQueryString} from '../../util/project.mjs'
import styled from '@emotion/styled'
import {_t} from '../../util/i18n.mjs'
import FileDrop from './FileDrop'
import {isString, propertyByPath} from '../util/json.mjs'

const StyledForm = styled(FormControl)(({fullWidth,theme})=>({
    display:'inline-flex',
    position: 'relative',
    zIndex: 'auto',
    width: fullWidth ? `calc(100% - ${theme.spacing(2)})` : 'auto',
    '> .MuiTextField-root':{
        margin:0,
        width: '100%'
    }
}))

const StyledChips = styled('div')(({ theme, isMulti }) => ({
    display: 'flex',
    width: '100%',
    flexWrap: 'wrap',
    marginTop: theme.spacing(1),
    marginBottom: isMulti?theme.spacing(1):0,
    marginLeft:isMulti?0:theme.spacing(1),
}))

// a single value lies on the input field: inside the box of the outlined variant (top/left 8px),
// on the line of the standard variant (theme Classic) - below the label if there is one
const isStandardVariant = theme => theme.components?.MuiTextField?.defaultProps?.variant === 'standard'
const StyledChip = styled(Chip)(({isMulti, hasLabel, theme}) => ({
    marginRight:0,
    marginLeft:0,
    ...(isMulti ? {} : {marginTop: 0, marginBottom: 0}),
    top: isMulti ? 0 : isStandardVariant(theme) ? (hasLabel ? theme.spacing(2) : 0) : theme.spacing(1),
    left: isMulti || isStandardVariant(theme) ? 0 : theme.spacing(1),
    position: isMulti?'relative':'absolute',
}))

// image with metaFields (e.g. caption per image of a gallery): one compact row per image
const StyledMetaImageRow = styled('div')(({theme}) => ({
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(1.5),
    width: '100%',
    padding: theme.spacing(0.75, 1),
    borderBottom: '1px solid ' + theme.palette.divider,
    background: theme.palette.background.paper,
    '&:first-of-type': {
        borderTop: '1px solid ' + theme.palette.divider
    },
    '&.drag-over': {
        boxShadow: 'inset 0 3px 0 ' + theme.palette.primary.main
    },
    '&.drag-over-after': {
        boxShadow: 'inset 0 -3px 0 ' + theme.palette.primary.main
    },
    '&.dragging': {
        opacity: 0.4
    }
}))

const StyledMetaImageHandle = styled('div')(({theme}) => ({
    flex: '0 0 auto',
    cursor: 'grab',
    color: theme.palette.text.disabled,
    fontSize: '0.75rem',
    minWidth: '1.4em',
    textAlign: 'right',
    userSelect: 'none'
}))

const StyledMetaImageThumb = styled('img')({
    flex: '0 0 auto',
    width: '64px',
    height: '48px',
    objectFit: 'cover',
    borderRadius: '3px',
    cursor: 'zoom-in',
    display: 'block'
})

const StyledMetaImageBody = styled('div')({
    flex: '1 1 auto',
    minWidth: 0,
    display: 'flex',
    flexDirection: 'column'
})

const StyledMetaImageName = styled('div')(({theme}) => ({
    fontSize: '0.75rem',
    color: theme.palette.text.secondary,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    marginBottom: '2px'
}))

// multi image picker: tiles of equal size, reorder by dragging a tile onto another one
const StyledImageTile = styled('div')(({theme}) => ({
    position: 'relative',
    width: '128px',
    margin: theme.spacing(0, 1.5, 1.5, 0),
    cursor: 'grab',
    '&::before': {
        content: '""',
        position: 'absolute',
        left: '-8px',
        top: 0,
        bottom: '1.4rem',
        width: '3px',
        borderRadius: '2px',
        background: theme.palette.primary.main,
        opacity: 0
    },
    '&.drag-over::before': {
        opacity: 1
    },
    '&.drag-over-after::before': {
        opacity: 1,
        left: 'auto',
        right: '-8px'
    },
    '&.dragging': {
        opacity: 0.4
    },
    '&:hover .tile-actions, &:focus-within .tile-actions': {
        opacity: 1
    }
}))

const StyledImageTileThumb = styled('img')(({theme}) => ({
    display: 'block',
    width: '128px',
    height: '96px',
    objectFit: 'cover',
    borderRadius: '4px',
    background: theme.palette.action.hover,
    pointerEvents: 'none'
}))

const StyledImageTileIndex = styled('span')({
    position: 'absolute',
    left: '4px',
    top: '4px',
    minWidth: '1.4em',
    padding: '0 0.35em',
    borderRadius: '3px',
    background: 'rgba(0,0,0,0.55)',
    color: '#fff',
    fontSize: '0.7rem',
    lineHeight: '1.4em',
    textAlign: 'center',
    pointerEvents: 'none'
})

const StyledImageTileActions = styled('div')({
    position: 'absolute',
    right: '4px',
    top: '4px',
    display: 'flex',
    gap: '2px',
    opacity: 0,
    transition: 'opacity .15s ease',
    '& button': {
        padding: '3px',
        background: 'rgba(0,0,0,0.55)',
        color: '#fff',
        borderRadius: '3px'
    },
    '& button:hover': {
        background: 'rgba(0,0,0,0.8)'
    },
    '& svg': {
        fontSize: '1rem'
    }
})

const StyledImageTileName = styled('div')(({theme}) => ({
    fontSize: '0.75rem',
    lineHeight: '1.4rem',
    color: theme.palette.text.secondary,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis'
}))

const StyledDropArea = styled('div')(({ theme }) => ({
    padding: '0',
    display:'flex',
    justifyContent: 'center',
    alignItems: 'center',
    zIndex:9999,
    writingMode: 'vertical-rl',
    width: `${theme.spacing(2)}`,
    margin: '0 0 -' + theme.spacing(2) + ' 0',
    opacity: 0,
    fontSize: '0.8rem',
    backgroundColor: 'rgba(255,0,0,0.3)'
}))

const StyledImageChip = styled('div')(({ theme, isMulti }) => ({
    margin: theme.spacing(2) + ' 0px 0px ' + theme.spacing(1),
    '&:first-of-type': {
        marginLeft: 0
    },
    position: 'relative',
    ...(isMulti && {
        margin: theme.spacing(1) + ' 0',
        width: '15%',
        position: 'relative'
    }),
}))


const StyledDummyImage = styled('img')(({ isMulti }) => ({
    pointerEvents: 'none',
    maxWidth: '100%',
    maxHeight: '12rem',
    objectFit: 'cover',
    ...(isMulti && {
        maxWidth: 'none',
        width: '100%',
        maxHeight: '6rem'
    }),
}))

const StyledDummyImageText = styled('p')({
    pointerEvents: 'none',
    fontSize: '0.85rem',
    whiteSpace: 'nowrap',
    width: '100%',
    overflow: 'hidden',
    textOverflow: 'ellipsis'
})

const StyledDummyButton = styled(IconButton)({
    position: 'absolute',
    top: '5px',
    zIndex: 2,
    margin: 0,
    padding: '0.2rem',
    background: 'rgba(0,0,0,0.5)',
    color: '#fff'
})


class TypePicker extends React.Component {
    constructor(props) {
        super(props)

        this.state = {
            value: props.value || [],
            data: null,
            hasFocus: true,
            selIdx: 0,
            textValue: '',
            anchorEl:null
        }
    }

    static getDerivedStateFromProps(nextProps, prevState) {

        if (nextProps.value && nextProps.value !== prevState.valueOri) {
            return {...prevState, value: nextProps.value}
        }
        return null
    }

    pickTimeout = 0

    // labels can be completed asynchronously (see typeDataToLabel onUpdate)
    refreshLabels = () => {
        if (!this.unmounted) {
            this.forceUpdate()
        }
    }

    componentWillUnmount() {
        this.unmounted = true
    }

    shouldComponentUpdate(props, state) {
        return state.textValue !== this.state.textValue ||
            state.value !== this.state.value ||
            state.data !== this.state.data ||
            state.showContextMenu !== this.state.showContextMenu ||
            state.anchorEl !== this.state.anchorEl ||
            state.hasFocus !== this.state.hasFocus ||
            props.error !== this.props.error ||
            state.selIdx !== this.state.selIdx
    }

    render() {
        const {slotProps = {}, placeholder, multi, showAlwaysAsImage, fileImport, fileUpload, error, helperText, className, sx, fullWidth, linkTemplate, pickerField, fieldTemplate, metaFields, type, filter, label, genericType, readOnly} = this.props
        const {data, hasFocus, selIdx, value, textValue, showContextMenu} = this.state
        console.log(`render TypePicker | hasFocus=${hasFocus} | pickerField=${pickerField}`, data)

        const openTypeWindow = (value) => {
            let url
            if (linkTemplate) {
                url = Util.replacePlaceholders(linkTemplate, value)
            } else {
                const includeFields = ['info']
                if(pickerField){
                    (Array.isArray(pickerField)?pickerField:[pickerField]).forEach(field=>{
                        const base = field.split('.')[0]
                        if(includeFields.indexOf(base)<0){
                            includeFields.push(base)
                        }
                    })
                }
                url = `${_app_.lang !== DEFAULT_LANGUAGE ? '/' + _app_.lang : ''}/admin/typesblank/?opener=true&includeFields=${includeFields.join(',')}&multi=${!!multi}&fixType=${type}${genericType ? '&meta=' + genericType : ''}${filter ? '&baseFilter=' + encodeURIComponent(filter) : ''}${label ? '&title=' + encodeURIComponent(label) : ''}`
                /*if(value && value._id){
                    url +='&prettyFilter='+JSON.stringify({_id:value._id})
                }*/
            }
            const newwindow = openWindow({url})
            if (!readOnly) {
                setTimeout(() => {
                    newwindow.addEventListener('beforeunload', (e) => {
                        this.selectValue(newwindow.resultValue)

                        delete e['returnValue']
                    })
                }, 500)
            }
        }
        const isEnabled = (!value.length || multi) && !readOnly
        return <StyledForm fullWidth={fullWidth} className={className} sx={sx}>
                <TextField error={error}
                           disabled={!isEnabled}
                           helperText={helperText}
                           value={textValue}
                           onChange={this.handleChange.bind(this)}
                           onKeyDown={this.handleKeyDown.bind(this)}
                           onFocus={(e) => this.setState({hasFocus: true, anchorEl:e.currentTarget})}
                           onBlur={this.handleBlur.bind(this)}
                           // a single value is shown as chip over the field: no placeholder behind it
                           placeholder={value.length && !multi ? '' : placeholder}
                           label={label}
                           slotProps={{
                               inputLabel: {
                                   shrink: true,
                                   ...slotProps.inputLabel
                               },
                               htmlInput: slotProps.htmlInput,
                               input: {
                                   endAdornment: [
                                       <InputAdornment position="end">
                                           <IconButton
                                               disabled={!isEnabled}
                                               edge="end"
                                               onClick={() => {
                                                   openTypeWindow()
                                               }}>
                                               <SearchIcon/>
                                           </IconButton>
                                           {value.length>1 && <Tooltip title={_t('TypePicker.deleteSelection')} key="tooltipDelete">
                                               <IconButton
                                                   disabled={!isEnabled}
                                                   edge="end"
                                                   onClick={() => {
                                                       this.setState({value:[], textValue:''})
                                                       this.props.onChange({target: {value:[], name: this.props.name, dataset:this.props.dataset}})

                                                   }}>
                                                   <DeleteIcon/>
                                               </IconButton>
                                           </Tooltip>}
                                       </InputAdornment>,
                                       (slotProps.input && slotProps.input.endAdornment)
                                   ]
                               }
                           }}
                />

            <Menu anchorEl={this.state.anchorEl}
                    autoFocus={false}
                   disableAutoFocus      // prevents Menu from stealing focus
                   disableEnforceFocus   // allows focus to remain outside the Menu
                   disableRestoreFocus
                   PaperProps={{ style: { maxHeight: 300, margin:0 } }}
                   onClose={()=>{
                       this.setState({hasFocus:false})
                   }}
                   open={hasFocus && data && data.results && data.results.length > 0}>

                {hasFocus && data && data.results && data.results.map((item, idx) =>
                    <MenuItem
                        onClick={()=>{
                            this.handlePick(idx)
                            this.setState({hasFocus:false})
                        }}
                        selected={selIdx === idx}
                        key={idx}
                        component="div"
                        style={{
                            fontWeight: selIdx === idx ? 500 : 400,
                        }}
                    >
                        {isValidImage(item) ? getImageTag(item, {size:'avatar',style:'margin-right:5px',height: 40}) : ''}
                        {typeDataToLabel(item, pickerField, this.refreshLabels)}
                    </MenuItem>
                )}


            </Menu>

            {fileImport && fileImport.key && <FileDrop key="fileDrop"
                      multi={false}
                      style={{marginTop:'1rem'}}
                      accept={fileImport.accept || '*/*'}
                      maxSize={10000}
                      imagePreview={false}
                      onFileContent={(file,content) => {
                          try {
                              const jsonRaw = csv2json(content)

                              this.getData(`${fileImport.key}==[${jsonRaw.map(f=>f.id).join(',')}]`,{callback:({data,error})=>{
                                  if(data){
                                      const newValues = []
                                      jsonRaw.forEach(csvRow=>{
                                          const entry = data.results.find(f=>csvRow.id===propertyByPath(fileImport.key,f))
                                          if(entry) {
                                              delete csvRow.id
                                              newValues.push(Object.assign({}, entry, {metaValues: csvRow}))
                                          }
                                      })
                                      this.selectValue(newValues, true)
                                  }

                              },
                              limit:this.props.limit || 999})
                          }catch (e){
                              console.log(e)
                          }
                          /*const form = parentRef.createEditForm
                          form.setState({fields: {...form.state.fields, content:dataUrl}})*/
                      }}
                      label={fileImport.label || 'Drop file here'} />}
            {fileUpload && type === 'Media' && !readOnly && <FileDrop key="fileUpload"
                      multi={!!multi}
                      style={{marginTop: '0.5rem'}}
                      accept={fileUpload.accept || '*/*'}
                      maxSize={fileUpload.maxSize || 100}
                      imagePreview={false}
                      uploadTo="/graphql/upload"
                      onSuccess={response => {
                          // upload as Media and select the new file(s) right away
                          const files = response && response.files
                          if (files && files.length > 0) {
                              this.selectValue(multi ? files : files[0], !multi)
                          }
                      }}
                      label={_t(fileUpload.label || 'TypePicker.fileUpload')}/>}
            {value && value.length>0 && <StyledChips isMulti={multi}>
                {value.map((singleValue, singleValueIndex) => {

                        const components = []

                        const showAsImage = showAlwaysAsImage || isValidImage(singleValue, type)
                        // images with metaFields (e.g. a caption per image): a compact row per image
                        if (showAsImage && metaFields && multi) {
                            const setMeta = (name, fieldValue) => {
                                if (readOnly) {
                                    return
                                }
                                const newValue = this.state.value.slice(0),
                                    newSingleValue = Object.assign({}, newValue[singleValueIndex])
                                newSingleValue.metaValues = Object.assign({}, newSingleValue.metaValues, {[name]: fieldValue})
                                newValue[singleValueIndex] = newSingleValue
                                this.props.onChange({target: {value: newValue, name: this.props.name, dataset: this.props.dataset}})
                                this.setState({value: newValue})
                            }
                            components.push(<StyledMetaImageRow key={'metaImage' + singleValueIndex}
                                                {...this.dragProps(singleValueIndex, 'y')}>
                                <StyledMetaImageHandle title="Ziehen zum Sortieren">{'\u2630 '}{singleValueIndex + 1}</StyledMetaImageHandle>
                                <StyledMetaImageThumb src={getImageSrc(singleValue, 'thumbnail')} alt=""
                                                      draggable={false}
                                                      onClick={() => {
                                                          openTab(getImageSrc(singleValue, 'full'))
                                                      }}/>
                                <StyledMetaImageBody>
                                    <StyledMetaImageName>{typeDataToLabel(singleValue, pickerField, this.refreshLabels)}</StyledMetaImageName>
                                    {metaFields.map(mf => <TextField key={mf.name}
                                                                     size="small"
                                                                     variant="standard"
                                                                     fullWidth
                                                                     placeholder={mf.label}
                                                                     disabled={readOnly}
                                                                     value={(singleValue.metaValues && singleValue.metaValues[mf.name]) || ''}
                                                                     onChange={(e) => setMeta(mf.name, e.target.value)}/>)}
                                </StyledMetaImageBody>
                                {!readOnly && <IconButton size="small" onClick={this.handleRemovePick.bind(this, singleValueIndex)}>
                                    <DeleteIcon fontSize="small"/>
                                </IconButton>}
                            </StyledMetaImageRow>)
                            return components
                        }
                        if (showAsImage && !metaFields && multi) {
                            components.push(<StyledImageTile key={'tile' + singleValueIndex}
                                                 title={typeDataToLabel(singleValue, pickerField, this.refreshLabels)}
                                                 {...this.dragProps(singleValueIndex)}
                                                 onContextMenu={(e) => {
                                                     e.preventDefault()
                                                     this.setState({showContextMenu: {singleValue, left: e.clientX, top: e.clientY}})
                                                 }}>
                                <StyledImageTileThumb src={getImageSrc(singleValue, 'thumbnail')} alt=""/>
                                {value.length > 1 && <StyledImageTileIndex>{singleValueIndex + 1}</StyledImageTileIndex>}
                                <StyledImageTileActions className="tile-actions">
                                    <IconButton size="small" onClick={() => {
                                        openTab(getImageSrc(singleValue, 'full'))
                                    }}>
                                        <LaunchIcon/>
                                    </IconButton>
                                    {!readOnly && <IconButton size="small" onClick={this.handleRemovePick.bind(this, singleValueIndex)}>
                                        <DeleteIcon/>
                                    </IconButton>}
                                </StyledImageTileActions>
                                <StyledImageTileName>{typeDataToLabel(singleValue, pickerField, this.refreshLabels)}</StyledImageTileName>
                            </StyledImageTile>)
                            return components
                        }
                        if (showAsImage && !metaFields) {
                            components.push(<StyledImageChip
                                                 draggable={true}
                                                 data-index={singleValueIndex}
                                                 onDragStart={(e) => {
                                                     e.dataTransfer.setData('text', e.target.getAttribute('data-index'));
                                                 }}
                                                 onContextMenu={(e) => {
                                                     e.preventDefault()
                                                     this.setState({showContextMenu: {singleValue, left: e.clientX, top: e.clientY}})
                                                 }}
                                                 isMulti={multi}
                                                 key={singleValueIndex}>

                                <StyledDummyImage isMulti={multi}
                                     src={getImageSrc(singleValue,'thumbnail')}/>
                                <StyledDummyImageText>{typeDataToLabel(singleValue, pickerField, this.refreshLabels)}</StyledDummyImageText>

                                {!readOnly && <StyledDummyButton sx={{left:'4px'}} edge="end"
                                                          onClick={this.handleRemovePick.bind(this, singleValueIndex)}>
                                    <DeleteIcon/>
                                </StyledDummyButton>}

                                <StyledDummyButton sx={{left:'40px'}} edge="end"
                                            onClick={() => {
                                                openTab(getImageSrc(singleValue,'full'))
                                            }}>
                                    <LaunchIcon/>
                                </StyledDummyButton>

                            </StyledImageChip>)
                        } else {
                            if (metaFields) {

                                components.push(<Card variant="outlined" key={'metaFields' + singleValueIndex}
                                                      draggable={true}
                                                      sx={{marginBottom: 3}}
                                                      data-index={singleValueIndex}
                                                      onDragStart={(e) => {
                                                          e.dataTransfer.setData('text', e.target.getAttribute('data-index'));
                                                      }}>
                                    <CardContent>
                                        {fieldTemplate ? Util.replacePlaceholders(fieldTemplate, singleValue) : typeDataToLabel(singleValue, pickerField, this.refreshLabels)}
                                        <GenericForm autoFocus
                                                     onBlur={event => {
                                                     }}
                                                     onChange={field => {

                                                         if (readOnly) {
                                                             return
                                                         }


                                                         const newValue = this.state.value.slice(0),
                                                             newSingleValue = Object.assign({}, newValue[singleValueIndex])

                                                         newSingleValue.metaValues = Object.assign({}, newSingleValue.metaValues)

                                                         newSingleValue.metaValues[field.name] = field.value

                                                         newValue[singleValueIndex] = newSingleValue

                                                         this.props.onChange({
                                                             target: {
                                                                 value: newValue,
                                                                 name: this.props.name,
                                                                 dataset:this.props.dataset
                                                             }
                                                         })
                                                         this.setState({
                                                             value: newValue,
                                                             textValue: '',
                                                             hastFocus: false,
                                                             data: null
                                                         })

                                                     }}
                                                     primaryButton={false}
                                                     values={singleValue.metaValues}
                                                     fields={getFormFieldsByFieldList(metaFields)}/>

                                    </CardContent>
                                    <CardActions disableSpacing>
                                        {!readOnly &&
                                        <IconButton onClick={this.handleRemovePick.bind(this, singleValueIndex)}>
                                            <DeleteIcon/>
                                        </IconButton>}
                                    </CardActions>
                                </Card>)

                            } else {
                                components.push(<StyledChip isMulti={multi}
                                                      hasLabel={!!label}
                                                      draggable={true}
                                                      data-index={singleValueIndex}
                                                      onDragStart={(e) => {
                                                          e.dataTransfer.setData('text', e.target.getAttribute('data-index'))
                                                      }}
                                                      key={singleValueIndex}
                                                      label={(multi && value.length > 1?(singleValueIndex+1) + '. ':'') +typeDataToLabel(singleValue, pickerField, this.refreshLabels)}
                                                      onDelete={!readOnly && this.handleRemovePick.bind(this, singleValueIndex)}
                                                      onClick={() => {
                                                          if (singleValue.type === 'Media' || singleValue.__typename === 'Media') {
                                                              openTab(getImageSrc(singleValue,'full'))
                                                          } else {
                                                              openTypeWindow(singleValue)
                                                          }
                                                      }}
                                                      onContextMenu={(e) => {
                                                          e.preventDefault()
                                                          this.setState({showContextMenu: {singleValue, left: e.clientX, top: e.clientY}})
                                                      }}
                                                      avatar={isValidImage(singleValue) ?
                                                          <Avatar src={getImageSrc(singleValue, 'avatar')}/> : null}/>)
                            }
                        }

                        if(multi) {
                            components.push(<StyledDropArea key={'drop' + singleValueIndex}
                                                            data-index={singleValueIndex}
                                                            onDrop={(e) => {
                                                                const targetIndex = parseInt(e.currentTarget.getAttribute('data-index')) + 1,
                                                                    sourceIndex = parseInt(e.dataTransfer.getData("text"))
                                                                e.target.style.opacity = 0

                                                                const newValue = this.state.value.slice(0),
                                                                    element = newValue.splice(sourceIndex, 1) [0]

                                                                newValue.splice(targetIndex > sourceIndex ? targetIndex - 1 : targetIndex, 0, element)

                                                                this.setState({value: newValue})
                                                                this.props.onChange({
                                                                    target: {
                                                                        value: newValue,
                                                                        name: this.props.name,
                                                                        dataset: this.props.dataset
                                                                    }
                                                                })

                                                            }}
                                                            onDragOver={(e) => {
                                                                e.preventDefault()
                                                                e.dataTransfer.dropEffect = 'copy'
                                                                e.target.style.opacity = 1
                                                            }}
                                                            onDragLeave={(e) => {
                                                                e.target.style.opacity = 0
                                                            }}>Drop</StyledDropArea>)
                        }

                        return components

                    }
                )
                }
            </StyledChips>}
            {showContextMenu && <SimpleMenu open={showContextMenu}
                        anchorReference={"anchorPosition"}
                        anchorPosition={showContextMenu}
                        onClose={() => {
                            this.setState({
                                showContextMenu: false
                            })
                        }}
                        key="menu" noButton items={[
                {
                    name: _t('BaseLayout.editEntry'),
                    onClick: ()=>{
                        window.open(`/admin/types/${type}?open=${showContextMenu.singleValue._id}`)
                    },
                    icon: <EditIcon />
                }
            ]}/>}
        </StyledForm>
    }

    handleRemovePick(idx) {
        const value = this.state.value.slice(0)
        value.splice(idx, 1)

        this.setState({value, textValue:''})
        this.props.onChange({target: {value, name: this.props.name, dataset:this.props.dataset}})

    }

    // drag & drop to reorder (multi): the dragged item is placed before or after the item it is dropped on,
    // depending on the mouse position (axis x: left / right half, axis y: upper / lower half)
    dragProps(index, axis = 'x') {
        const isAfter = (e) => {
            const rect = e.currentTarget.getBoundingClientRect()
            return axis === 'y' ? e.clientY > rect.top + rect.height / 2 : e.clientX > rect.left + rect.width / 2
        }
        if (this.props.readOnly) {
            return {}
        }
        return {
            draggable: true,
            onDragStart: (e) => {
                // don't start dragging from inside a text field
                if (e.target.closest && e.target.closest('input, textarea')) {
                    e.preventDefault()
                    return
                }
                e.dataTransfer.effectAllowed = 'move'
                e.dataTransfer.setData('text', String(index))
                e.currentTarget.classList.add('dragging')
            },
            onDragEnd: (e) => {
                e.currentTarget.classList.remove('dragging')
            },
            onDragOver: (e) => {
                e.preventDefault()
                e.dataTransfer.dropEffect = 'move'
                const after = isAfter(e)
                e.currentTarget.classList.toggle('drag-over', !after)
                e.currentTarget.classList.toggle('drag-over-after', after)
            },
            onDragLeave: (e) => {
                if (!e.currentTarget.contains(e.relatedTarget)) {
                    e.currentTarget.classList.remove('drag-over', 'drag-over-after')
                }
            },
            onDrop: (e) => {
                e.preventDefault()
                e.currentTarget.classList.remove('drag-over', 'drag-over-after')
                const sourceIndex = parseInt(e.dataTransfer.getData('text'))
                if (isNaN(sourceIndex) || sourceIndex === index) {
                    return
                }
                const targetIndex = index + (isAfter(e) ? 1 : 0)
                const newValue = this.state.value.slice(0),
                    element = newValue.splice(sourceIndex, 1)[0]
                newValue.splice(sourceIndex < targetIndex ? targetIndex - 1 : targetIndex, 0, element)
                this.setState({value: newValue})
                this.props.onChange({target: {value: newValue, name: this.props.name, dataset: this.props.dataset}})
            }
        }
    }

    handlePick(idx) {
        this.selectValue(this.state.data.results[idx])
    }


    selectValue(rawValue, replaceValue) {
        if (rawValue) {

            const {type, pickerField, name, queryFields, projection, onChange, multi, metaFields} = this.props

            let fieldsToProject

            if (projection) {
                fieldsToProject = projection.slice(0)
            } else {
                if (queryFields) {
                    fieldsToProject = queryFields.slice(0)
                } else if (pickerField) {
                    if (Array.isArray(pickerField)) {
                        fieldsToProject = pickerField.slice(0)
                    } else {
                        fieldsToProject = [pickerField]
                    }
                }

                // keep _id
                if (fieldsToProject && fieldsToProject.indexOf('_id') < 0) {
                    fieldsToProject.push('_id')
                }
            }


            if (!fieldsToProject) {
                fieldsToProject = []
            } else if (!Array.isArray(fieldsToProject)) {
                fieldsToProject = [fieldsToProject]
            }
            if(metaFields) {
                fieldsToProject.push('metaValues')
            }
            let value = convertRawValuesFromPicker({type, fieldsToProject, rawValue, multi})

            if (multi && this.state.value && !replaceValue) {
                value = [...this.state.value,...value]
            }

            onChange({target: {value, name: name,dataset:this.props.dataset}, rawValue})


            this.setState({value, textValue: '', hastFocus: false, data: null})
        }
    }



    handleChange(e) {
        const value = e.target.value
        clearTimeout(this.pickTimeout)

        if (value === this.state.textValue) {
            // ignore nothing changed
        } else if (value === '') {
            this.setState({data: null, textValue: value})
        } else {
            this.setState({textValue: value})


            this.pickTimeout = setTimeout(() => {
                clearTimeout(this.pickTimeout)

                const searchFields = this.props.searchFields ? this.props.searchFields.slice() : []


                Hook.call('TypePickerBeforeHandleChange', {
                    value,
                    searchFields,
                    type: this.props.type
                })


                let filter = ''
                if (searchFields.length > 0) {
                    searchFields.forEach(field => {
                        if(filter){
                            filter += ' || '
                        }
                        filter += field + '="' + value + '"'
                    })
                } else if(isString(value)) {
                    filter = value
                }
                if(filter.indexOf('||')>=0){
                    filter = `(${filter})`
                }
                this.pickTimeout = 0
                this.getData(filter + (this.props.filter ? ' && ' + this.props.filter : ''), {limit:this.props.limit})
            }, 250)
        }
    }

    handleBlur(e) {
        const {name, dataset, onChange, keepTextValue} = this.props
        const {value, textValue} = this.state

        setTimeout(() => {
            if (this.state.hasFocus) {

                if( (!value || !value.length) && keepTextValue){
                    onChange({target: {value: textValue,name,dataset}})
                }

                this.setState({hasFocus: false})
            }
        }, 250)
    }

    handleKeyDown(e) {
        const {data, selIdx} = this.state
        if (data && data.results) {
            const l = data.results.length
            if (e.key === 'ArrowDown') {
                this.setState({selIdx: selIdx >= l - 1 ? 0 : selIdx + 1})
            } else if (e.key === 'ArrowUp') {
                this.setState({selIdx: selIdx <= 0 ? l - 1 : selIdx - 1})
            } else if (e.key === 'Enter') {
                e.preventDefault()
                this.handlePick(selIdx)
            }
        }
    }

    getData(filter, {callback, limit}) {


        const {type, queryFields, pickerField, pickerSort, genericType} = this.props
        if(genericType){
            filter = `&& definition.name==${genericType} && ${filter}`
        }
        if (type) {

            const nameStartLower = type.charAt(0).toLowerCase() + type.slice(1) + 's'
            let queryString

            if (queryFields || pickerField) {

                let finalFields
                if (queryFields) {
                    finalFields = queryFields.slice(0)
                } else if (Array.isArray(pickerField)) {
                    finalFields = pickerField.slice(0)
                } else {
                    finalFields = [pickerField]
                }

                Hook.call('TypePickerBeforeQueryString', {type, finalFields})

                queryString = projectionToQueryString(finalFields, type)

            } else {
                queryString = queryStatemantForType({type})
            }
            const variables = {filter, limit: limit || 10},
                gqlQuery = `query ${nameStartLower}($sort: String,$limit: Int,$page: Int,$filter: String){${nameStartLower}(sort:$sort, limit: $limit, page:$page, filter:$filter){limit offset total results${queryString}}}`

            if(pickerSort){
                variables.sort = pickerSort
            }
            if(!callback) {
                const storeData = client.readQuery({
                    query: gqlQuery,
                    variables
                })
                if (storeData && storeData[nameStartLower]) {
                    // oh data are available in cache. show them first
                    this.setState({selIdx: 0, data: storeData[nameStartLower]})
                }
            }

            client.query({
                fetchPolicy: 'network-only',
                query: gqlQuery,
                variables
            }).then(response => {
                if(callback){
                    callback({data:response.data[nameStartLower]})
                }else {
                    if (this.pickTimeout === 0) {
                        this.setState({hasFocus: true, selIdx: 0, data: response.data[nameStartLower]})
                    }
                }
            }).catch(error => {
                if(callback){
                    callback({error})
                }else {
                    console.log(error.message)
                    this.setState({selIdx: 0, data: null})
                }
            })
        }
    }

}
export default TypePicker
