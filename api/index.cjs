'use strict'

process.on('uncaughtException', (error) => {
    console.log(error)
    console.error(error.stack)
    console.log("Node NOT Exiting...")
})

process.on('unhandledRejection', (reason, p) => {
    console.log("Unhandled Rejection at: Promise ", p, " reason: ", reason)
    // application specific logging, throwing an error, or other logic here
})


// Use ES6 module syntax with node.js
console.time('api-boot')
// babel require hook with a persistent cache (replaces @babel/register, see util/babelRegister.cjs)
const babelRegister = require('./util/babelRegister.cjs')
babelRegister.register()
console.timeEnd('api-boot')

// diagnostic only, opt-in via LUNUC_JSON_MONITOR=true
require('../util/jsonMonitor.mjs').startJsonMonitor('api')

require('./util/localStorage')


const config = require('../gensrc/config').default

globalThis.window = {location:{href:'',origin: ''}}

// define some global vars for server side rendering
global.document = {documentElement: {}, referrer:''}
global._app_ = {lang: config.DEFAULT_LANGUAGE || 'en', ssr: true, tr: {}, JsonDom: {}, start: new Date(), config}

// Entry point for our server
const server = require('./server')

server.start()
