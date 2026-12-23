import {_t} from '../../util/i18n.mjs'

/*
 * Comparison operators of the filter dialog (TypesContainer). The chosen operator is kept in the pretty filter
 * next to the value: {username: 'lixs', '__operator.username': '^='}. Without operator it is "=" (contains).
 */
export const OPERATOR_PREFIX = '__operator.'

const TEXT_OPERATORS = ['=', '^=', '$=', '==', '!=', '!==']
const NUMBER_OPERATORS = ['==', '!==', '>', '>=', '<', '<=']
const DATE_OPERATORS = ['>=', '<=']

const OPERATOR_LABELS = {
    '=': 'contains',
    '^=': 'beginsWith',
    '$=': 'endsWith',
    '==': 'equals',
    '!=': 'notContains',
    '!==': 'notEquals',
    '>': 'greater',
    '>=': 'greaterEquals',
    '<': 'less',
    '<=': 'lessEquals'
}

const NUMBER_TYPES = ['Float', 'Int', 'Integer', 'Double']
const TEXT_UITYPES = ['text', 'textarea', 'email', 'url', 'tel', 'ip', 'number']

export const isDateField = field => !!field && (field.uitype === 'date' || field.uitype === 'datetime')

export const getFilterOperatorLabel = (operator, field) => {
    if (isDateField(field) && DATE_OPERATORS.indexOf(operator) >= 0) {
        return _t('TypesContainer.filterOperator.' + (operator === '>=' ? 'from' : 'to'))
    }
    const key = OPERATOR_LABELS[operator]
    return key ? _t('TypesContainer.filterOperator.' + key) : operator
}

// operators for a form field, the first one is the default. null: no choice (references, selects, switches, ...)
export const getFilterOperators = field => {
    if (field.reference || field.enum || field.$enum) {
        return null
    }
    if (NUMBER_TYPES.indexOf(field.type) >= 0) {
        if (isDateField(field)) {
            return DATE_OPERATORS
        }
        return !field.uitype || field.uitype === 'number' || field.uitype === 'text' ? NUMBER_OPERATORS : null
    }
    if ((!field.type || field.type === 'String') && (!field.uitype || TEXT_UITYPES.indexOf(field.uitype) >= 0)) {
        return TEXT_OPERATORS
    }
    return null
}

/**
 * Adds a field to the fields of the filter dialog, with a select for the operator in front of it if there is a choice
 */
export const addFilterField = (filterFields, key, field) => {
    const operators = getFilterOperators(field)
    if (!operators) {
        filterFields[key] = field
        return
    }
    filterFields[OPERATOR_PREFIX + key] = {
        label: _t('TypesContainer.filter.operator'),
        enum: operators.map(value => ({value, name: getFilterOperatorLabel(value, field)})),
        defaultValue: operators[0],
        thirdWidth: true
    }
    // the operator and the value belong on one line
    filterFields[key] = Object.assign({}, field, {fullWidth: false, twoThirdWidth: true, fourthWidth: false, newLine: false})
}

// the form only uses default values if it has no values at all
export const withDefaultOperators = (prettyFilter, filterFields) => {
    if (!prettyFilter) {
        return prettyFilter
    }
    const values = Object.assign({}, prettyFilter)
    Object.keys(filterFields).forEach(key => {
        if (key.startsWith(OPERATOR_PREFIX) && !values[key] && filterFields[key].defaultValue) {
            values[key] = filterFields[key].defaultValue
        }
    })
    return values
}

// 0 is only a value if it is compared (number > 0), everywhere else it means empty
export const hasFilterValue = (prettyFilter, key) => {
    const value = prettyFilter[key]
    return value === 0 ? !!prettyFilter[OPERATOR_PREFIX + key] : !!value
}

/**
 * Values of the filter dialog without empty fields and without the operators of empty fields, so only the active
 * criteria end up in the url
 */
export const cleanPrettyFilter = (values, filterFields) => {
    const result = {}
    Object.keys(values).forEach(key => {
        // a cleared date is 0
        if (key.startsWith(OPERATOR_PREFIX) || !hasFilterValue(values, key) ||
            (values[key] === 0 && isDateField(filterFields[key]))) {
            return
        }
        result[key] = values[key]
        const operator = values[OPERATOR_PREFIX + key]
        if (operator && operator !== '=') {
            result[OPERATOR_PREFIX + key] = operator
        }
    })
    return result
}

/**
 * One condition of a filter expression. Text is put in double quotes if the parser would split it otherwise
 * (Hans Muster) or, for an exact comparison, would take it for a number, a boolean or null.
 */
export const toFilterCondition = (key, operator, value) => {
    if (typeof value === 'string' && !(value.length > 1 && value.startsWith('"') && value.endsWith('"'))) {
        if (operator === '==' || operator === '!==' || /[\s()"]|&&|\|\||^\[/.test(value)) {
            value = '"' + value.replace(/"/g, '\\"') + '"'
        }
    }
    return key + operator + value
}
