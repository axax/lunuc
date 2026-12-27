/*
Hook API

Define a hook call
Hook.call('Types', {types})

Add a method that gets called
Hook.on('Types', ({types}) => {
    types.KeyValue = {}
})
 */

const Hook = {
    hooks: {},
    remove: (name ,key)=>{
        const hook = Hook.hooks[name]
        if(hook) {
            for (let i = hook.length - 1; i >= 0; i--) {
                if (hook[i].key === key) {
                    console.log(`remove hook ${name} with key ${key}`)
                    hook.splice(i, 1)
                }
            }
        }
    },
    on: function (names, callback, order) {
        if (names.constructor !== Array) {
            names = [names]
        }
        names.forEach(nameWithKey => {
            const parts = nameWithKey.split('.'),
                name = parts[0],
                key = parts[1]

            const hooks = Hook.hooks[name] || (Hook.hooks[name] = [])

            if (key) {
                Hook.remove(name, key)
            }

            if (!order) {
                order = 1
            }

            let i = 0
            while (i < hooks.length && !(hooks[i].order > order)) {
                i++
            }
            hooks.splice(i, 0, {callback, order, key})
        })

    },
    call: function (name, args, thisRef) {
        if ('undefined' != typeof (Hook.hooks[name])) {
            for (let i = 0; i < Hook.hooks[name].length; ++i) {
                Hook.hooks[name][i].callback.call(thisRef, args, name)
            }
        }
    }
}
//export default Hook
module.exports = Hook
