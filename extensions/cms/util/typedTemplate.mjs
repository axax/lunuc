// extensions/cms/util/typedTemplate.mjs
//
// Typed template values for templates that are evaluated as a template literal over JSON text
// (JsonDom template.json and $for/$loop, dataResolver segments).
//
// A JSON string that consists of exactly one expression with "=" after the opening brace gets
// the value with its type (object, array, number, boolean, null) instead of text:
//   "items": "${= data.items}"            -> the array, not "[object Object]"
//   "sel": "$.row{= row.sel}"             -> in a JsonDom $for/$loop with s:"row"
// undefined and functions -> null. "${=" is invalid JavaScript, so templates without it are
// not affected. The value is inserted with JSON.stringify: it can't add keys or break the JSON.

// code of the helper _j that must be declared in the compiled template function
export const TYPED_JSON_FN_CODE = 'v=>{const j=JSON.stringify(v);return j===undefined?"null":j}'

const TYPED_VALUE_RE = /"\$\{=((?:[^"\\]|\\.)*)\}"/g

/** "${= expr}" (as a whole JSON string) -> ${_j(expr)} */
export const toTypedValues = str =>
    str.indexOf('${=') < 0 ? str : str.replace(TYPED_VALUE_RE, (m, expr) => '${_j(' + expr + ')}')
