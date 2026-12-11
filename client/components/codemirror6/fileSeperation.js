import styled from '@emotion/styled'

export const SPLIT_SIGN = '//!#'
// tabs of the file splits above the code editor: small and plain, the active one underlined
export const StyledFiles = styled('div')(({theme}) => ({
    display: 'flex',
    flexWrap: 'wrap',
    borderBottom: '1px solid ' + (theme?.palette?.divider || '#e0e0e0')
}))

export const StyledFile = styled('a')(({active, theme}) => {
    const primary = theme?.palette?.primary?.main || '#1976d2'
    return {
        display: 'inline-block',
        padding: '3px 10px 2px',
        fontSize: '12px',
        lineHeight: '18px',
        cursor: 'pointer',
        userSelect: 'none',
        color: active ? (theme?.palette?.text?.primary || 'inherit') : (theme?.palette?.text?.secondary || 'inherit'),
        borderBottom: '2px solid ' + (active ? primary : 'transparent'),
        marginBottom: '-1px',
        '&:hover': {
            color: theme?.palette?.text?.primary || 'inherit'
        }
    }
})

export function seperateFiles(value){
    const fileContents = value.split(`\n${SPLIT_SIGN}`)
    const files = []
    if (fileContents.length > 1) {
        fileContents.forEach((file, i) => {
            let filename = 'main'
            if (i === 0) {
                if (value.indexOf(SPLIT_SIGN) === 0) {
                    fileContents[i] = fileContents[i].substring(fileContents[i].indexOf('\n') + 1)
                    filename = getFirstLine(value).substring(4)
                }
            } else {
                fileContents[i] = fileContents[i].substring(fileContents[i].indexOf('\n') + 1)
                filename = getFirstLine(file)
            }
            files.push({filename,content:fileContents[i]})
        })
    }
    return files
}


export function putFilesTogether(files, finalFileIndex, codeAsString) {
    let fullCodeAsString
    if (files && files.length > 0) {
        fullCodeAsString = ''
        files.forEach((file, i) => {
            fullCodeAsString += SPLIT_SIGN + file.filename + '\n'
            if (i !== finalFileIndex) {
                fullCodeAsString += file.content.trim() + '\n'
            } else {
                fullCodeAsString += codeAsString + '\n'
            }
        })
    } else {
        fullCodeAsString = codeAsString
    }
    return fullCodeAsString
}


function getFirstLine(text) {
    let index = text.indexOf('\n')
    if (index === -1) index = undefined
    return text.substring(0, index)
}