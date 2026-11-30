import React, { useMemo } from 'react'
import markdown from 'util/markdown'

//expose
_app_.markdownParser = markdown

// options: see util/markdown (e.g. {strict: true} for files of unknown origin)
function MarkDown({children, className, id, options}) {


    const html = useMemo(() => {
        if (!children) return null
        const startTime = new Date()
        const result = markdown(children, options)
        console.info(`render markdown in ${new Date() - startTime}ms`)
        return result
     }, [children, options])

    if (!html)
        return null

    return (<div id={id} className={className}
            dangerouslySetInnerHTML={{__html: html}}/>
      )
}

export default MarkDown
