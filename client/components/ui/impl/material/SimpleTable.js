import React from 'react'
import PropTypes from 'prop-types'
import Table from '@mui/material/Table'
import TableBody from '@mui/material/TableBody'
import TableCell from '@mui/material/TableCell'
import TableHead from '@mui/material/TableHead'
import TableRow from '@mui/material/TableRow'
import TableFooter from '@mui/material/TableFooter'
import TablePagination from '@mui/material/TablePagination'
import TableSortLabel from '@mui/material/TableSortLabel'
import Tooltip from '@mui/material/Tooltip'
import Toolbar from '@mui/material/Toolbar'
import Paper from '@mui/material/Paper'
import Typography from '@mui/material/Typography'
import IconButton from '@mui/material/IconButton'
import DeleteIcon from '@mui/icons-material/Delete'
import SimpleMenu from './SimpleMenu'
import { useTheme } from '@mui/material/styles'
import {_t} from 'util/i18n.mjs'
import styled from '@emotion/styled'
import Util from '../../../../util/index.mjs'
import {parseStyles} from '../../../../util/style'
import {tableInputStyles} from './TableInputs'

const StyledScrollArea = styled.div`
    width: 100%;
    overflow-y: hidden;
    --table-sticky-divider: ${({theme}) => theme?.palette?.divider || 'rgb(234,234,234)'};
    ::-webkit-scrollbar {
      height:8px;
    }
    ::-webkit-scrollbar-thumb {
      border-radius: 4px;
      background-color: ${({theme}) => theme?.palette?.mode === 'dark' ? 'rgba(255, 255, 255, .3)' : 'rgba(0, 0, 0, .5)'};
      -webkit-box-shadow: 0 0 1px rgba(255, 255, 255, .5);
    }
    ${({theme}) => tableInputStyles(theme)}
`
const StyledSpacer = styled.div`
    flex: 1 1 100%;
`
const StyledTitle = styled.div`
    flex: 0 0 auto;
`

const StyledActions = styled('div')(({ theme }) => ({
    color: theme.palette.text.secondary,
    position:'relative'
}))

const StyledTableRow = styled(TableRow)(({theme}) => ({
    '&.MuiTableRow-hover:hover > .MuiTableCell-root':{
        backgroundColor: (theme?.palette?.background?.subtle || 'rgb(244, 244, 244)') + ' !important'
    }
}))

//cellStyle:{position:'sticky', right:0, backgroundColor:'white'}

// component for a mui element that only passes its class names on
const ClassName = ({className, render}) => render(className)

// Plain tr / td, a mui TableCell for every cell is expensive.
// Memoized: only rendered again if the entry is another object, so never change an entry in place
const BodyRow = React.memo(({entry, index, columns, rowStyle, rowClass, cellClass, onClick}) => {
    let entryStyle
    if (rowStyle) {
        const styleString = Util.replacePlaceholders(rowStyle, {Util, data: entry})
        if (styleString) {
            entryStyle = parseStyles(styleString)
        }
    }
    const background = entry.style && entry.style.background
    return <tr className={rowClass} style={entryStyle || entry.style} onClick={e => onClick(e, index)}>
        {columns ?
            // use columns if available to have the same order
            columns.map(({id, cellStyle}) =>
                <td className={cellClass} key={id}
                    style={cellStyle && background ? Object.assign({}, cellStyle, {background}) : cellStyle}>{entry[id]}</td>)
            :
            // in case there are no columns defined
            Object.keys(entry).map(key => <td className={cellClass} key={key}>{entry[key]}</td>)
        }
    </tr>
})

class SimpleTable extends React.Component {

    createSortHandler = property => {
        const {onSort} = this.props
        if (onSort)
            onSort(property)
    }

    // constant function, otherwise every row would be rendered again
    handleRowClick = (e, i) => {
        const {onRowClick} = this.props
        if (onRowClick) {
            onRowClick(e, i)
        }
    }

    // what the rows need of the columns, the same array as long as nothing changed (e.g. only the title)
    getRowColumns(columns) {
        const last = this._rowColumns
        if (!columns || !last || last.length !== columns.length ||
            last.some(({id, cellStyle}, i) => id !== columns[i].id || cellStyle !== columns[i].cellStyle)) {
            this._rowColumns = columns && columns.map(({id, cellStyle}) => ({id, cellStyle}))
        }
        return this._rowColumns
    }

    render() {
        const {tableRenderer, tableRenderOption, style, title, actions, header, count, rowsPerPage, page, orderDirection, orderBy, onChangePage, onChangeRowsPerPage, columns, dataSource, footer, stickyFooter} = this.props
        const theme = useTheme()
        const rowColumns = this.getRowColumns(columns)

        const numSelected = 0
        return <Paper elevation={1} sx={{ maxWidth:'100%'}} style={style}>

            { (header || title || actions ?
                <Toolbar
                    sx={{
                        paddingRight: 1,
                        ...(numSelected > 0 && {
                            backgroundColor: theme.palette.secondary.light,
                            color: theme.palette.secondary.dark
                        })
                    }}
                >
                    <StyledTitle>
                        {numSelected > 0 ? (
                            <Typography variant="subtitle1">{numSelected} selected</Typography>
                        ) : (
                            <Typography variant="h6">{title}</Typography>
                        )}
                    </StyledTitle>
                    {header}
                    <StyledSpacer/>
                    {actions &&
                    <StyledActions>
                        {numSelected > 0 ? (
                            <Tooltip title="Delete">
                                <IconButton aria-label="Delete">
                                    <DeleteIcon />
                                </IconButton>
                            </Tooltip>
                        ) : (
                            <SimpleMenu items={actions}/>
                        )}
                    </StyledActions>
                    }
                </Toolbar> : null)
            }

            <StyledScrollArea>
                {tableRenderer ? tableRenderer() :
                <Table size="small">
                    <TableHead>
                        <TableRow>
                            {columns && columns.map(column => {
                                return !column.hidden && <TableCell style={column.cellStyle} sx={{fontWeight:'bold', whiteSpace:'nowrap'}} key={column.id}>

                                        {column.sortable ?
                                            <Tooltip
                                                title={'Sort ' + column.id}
                                                placement={column.numeric ? 'bottom-end' : 'bottom-start'}
                                                enterDelay={300}
                                            >
                                                <TableSortLabel
                                                    active={orderBy === (column.sortid || column.id)}
                                                    direction={orderDirection || 'asc'}
                                                    onClick={this.createSortHandler.bind(this, column.sortid || column.id)}
                                                >
                                                    {column.title}
                                                </TableSortLabel>
                                            </Tooltip> : column.title }


                                    </TableCell>
                            })}
                        </TableRow>
                    </TableHead>
                    {dataSource &&
                    <TableBody>
                        {/* mui computes the styles of the theme once for a row and a cell, all rows use the classes */}
                        <StyledTableRow hover component={ClassName} render={rowClass =>
                            <TableCell component={ClassName} render={cellClass =>
                                dataSource.map((entry, i) =>
                                    <BodyRow key={i} index={i} entry={entry} columns={rowColumns}
                                             rowStyle={tableRenderOption && tableRenderOption.rowStyle}
                                             rowClass={rowClass} cellClass={cellClass}
                                             onClick={this.handleRowClick}/>)}/>}/>
                    </TableBody>
                    }

                </Table>}
            </StyledScrollArea>
            <div style={stickyFooter ? {
                position: 'sticky',
                bottom: 0,
                zIndex: 3,
                backgroundColor: theme.palette.background.paper,
                backgroundImage: 'var(--Paper-overlay)',
                boxShadow: theme.palette.mode === 'dark' ? '0 -4px 12px rgba(0,0,0,.45)' : '0 -4px 12px rgba(0,0,0,.12)'
            } : null}>
            <Table>
                <TableFooter>
                    <TableRow>
                        <TableCell>{footer}</TableCell>
                        <TablePagination
                            labelRowsPerPage={_t('TablePagination.rowsPerPage')}
                            rowsPerPageOptions={[5, 10, 25, 50, 100, 1000, 2500, 5000]}
                            count={count}
                            rowsPerPage={rowsPerPage}
                            page={(page - 1)}
                            onPageChange={(e, page) => onChangePage(page + 1)}
                            onRowsPerPageChange={(e) => onChangeRowsPerPage(e.target.value)}
                        />
                    </TableRow>
                </TableFooter>
            </Table>
            </div>
        </Paper>
    }
}

SimpleTable.propTypes = {
    footer: PropTypes.any,
    /* keeps the footer (selection actions, pagination) visible at the bottom of the viewport */
    stickyFooter: PropTypes.bool,
    count: PropTypes.number,
    rowsPerPage: PropTypes.number,
    page: PropTypes.number,
    title: PropTypes.string,
    orderDirection: PropTypes.string,
    orderBy: PropTypes.string, // field name
    onChangePage: PropTypes.func,
    onChangeRowsPerPage: PropTypes.func,
    onRowClick: PropTypes.func,
    onSort: PropTypes.func,
    columns: PropTypes.array,
    dataSource: PropTypes.array,
    actions: PropTypes.array,
    header: PropTypes.any
}


export default SimpleTable
