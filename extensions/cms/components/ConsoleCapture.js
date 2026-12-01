import React, { useEffect, useState, useRef } from 'react'

const MAX_OBJECT_LENGTH = 5000

/*
 * JSON.stringify for anything that gets logged: logged objects can be circular (e.g. Preact vnodes
 * with __k / __, scope objects), contain DOM nodes, functions or errors. A failing stringify used to
 * throw during render and broke the whole console tab (uncaught "Converting circular structure to JSON")
 */
const safeStringify = (value, maxLength = MAX_OBJECT_LENGTH) => {
    if (value instanceof Error) {
        return value.stack || `${value.name}: ${value.message}`
    }
    const seen = new WeakSet()
    let result
    try {
        result = JSON.stringify(value, (key, val) => {
            if (typeof val === 'function') {
                return `[Function ${val.name || 'anonymous'}]`
            }
            if (typeof val === 'bigint') {
                return val.toString()
            }
            if (val && typeof val === 'object') {
                if (typeof Node !== 'undefined' && val instanceof Node) {
                    return `[${val.nodeName}]`
                }
                if (val instanceof Error) {
                    return `${val.name}: ${val.message}`
                }
                // preact / react elements: only the type, not the whole tree with its back references
                if (val.$$typeof || ('__k' in val && 'type' in val && 'props' in val)) {
                    const type = val.type
                    return `[Element ${typeof type === 'string' ? type : (type && (type.displayName || type.name)) || '?'}]`
                }
                if (seen.has(val)) {
                    return '[Circular]'
                }
                seen.add(val)
            }
            return val
        }, 2)
    } catch (e) {
        result = `[not serializable: ${e.message}]`
    }
    if (result === undefined) {
        result = String(value)
    }
    return maxLength && result.length > maxLength ? result.substring(0, maxLength) + ' …' : result
}

// whole log as plain text (objects not truncated) for the copy button
const logsToText = (logs) => logs.map(log => {
    const message = log.message.map(item =>
        item !== null && typeof item === 'object' ? safeStringify(item, 0) : String(item)
    ).join(' ')
    return `[${log.timestamp.toLocaleTimeString()}] ${log.type.toUpperCase()}: ${message}`
}).join('\n')

const copyText = async (text) => {
    try {
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(text)
            return true
        }
    } catch (e) {
        // fall through to the textarea fallback
    }
    // fallback for insecure contexts (http on a non-localhost host) / older browsers
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.top = '-1000px'
    document.body.appendChild(textarea)
    textarea.select()
    let ok = false
    try {
        ok = document.execCommand('copy')
    } catch (e) {
        ok = false
    }
    document.body.removeChild(textarea)
    return ok
}

const toolbarButtonStyle = {
    fontSize: '11px',
    padding: '2px 8px',
    border: '1px solid #ccc',
    borderRadius: '4px',
    background: '#fff',
    color: '#333',
    fontFamily: 'inherit',
    lineHeight: 1.4,
    cursor: 'pointer',
    boxShadow: '0 1px 2px rgba(0,0,0,.15)'
}

// One rendered log line. Entries never change once captured, so memo() renders
// each line once instead of re-rendering (and re-serializing) all previous
// entries on every new log.
const LogEntry = React.memo(({log}) => (
                    <div
                        style={{
                            marginBottom: "4px",
                            color:
                                log.type === "error"
                                    ? "red"
                                    : log.type === "warn"
                                        ? "orange"
                                        : "black",
                        }}
                    >
                        <strong>[{log.timestamp.toLocaleTimeString()}]</strong>{" "}
                        <em>{log.type.toUpperCase()}:</em>{" "}
                        {log.message.map((item, i) =>
                                item !== null && typeof item === "object" ? (
                                    <pre
                                        key={i}
                                        style={{
                                            display: "inline",
                                            background: "#efefef",
                                            padding: "2px 4px",
                                            borderRadius: "4px",
                                        }}
                                    >
                                      {safeStringify(item)}
                                    </pre>
                                ) : (
                                    <span key={i}>{item} </span>
                                )
                        )}
                    </div>
))

let logId = 0
// older entries are dropped: the list (and the logged objects it keeps alive) must not grow forever
const MAX_LOGS = 500

const ConsoleCapture = () => {
    const [logs, setLogs] = useState([]);
    const logContainerRef = useRef(null); // Ref for the log container
    const [copyState, setCopyState] = useState(null) // null | 'ok' | 'error'
    const copyTimeout = useRef(null)

    const handleCopy = async () => {
        const ok = await copyText(logsToText(logs))
        setCopyState(ok ? 'ok' : 'error')
        clearTimeout(copyTimeout.current)
        copyTimeout.current = setTimeout(() => setCopyState(null), 2000)
    }

    useEffect(() => () => clearTimeout(copyTimeout.current), [])

    useEffect(() => {
        // List of console methods to override
        const methods = ["log", "warn", "error", "info", "debug"];

        // Save the original console methods
        const originalMethods = {};
        methods.forEach((method) => {
            originalMethods[method] = console[method];
        });

        // Logs are collected and applied once per frame: a console call can happen while another
        // component renders (setState there is not allowed), and many logs cause only one render
        let queue = [], frame = null
        const flush = () => {
            frame = null
            const entries = queue
            queue = []
            setLogs((prevLogs) => {
                const next = prevLogs.concat(entries)
                return next.length > MAX_LOGS ? next.slice(next.length - MAX_LOGS) : next
            })
        }

        // Override console methods
        methods.forEach((method) => {
            console[method] = (...args) => {
                // Capture the log with method type
                queue.push({ type: method, message: args, timestamp: new Date(), id: ++logId });
                if (queue.length > MAX_LOGS) queue.shift()
                if (frame === null) frame = requestAnimationFrame(flush)

                // Call the original console method
                originalMethods[method].apply(console, args);

            };
        });

        // Cleanup: Restore the original console methods on component unmount
        return () => {
            if (frame !== null) cancelAnimationFrame(frame)
            methods.forEach((method) => {
                console[method] = originalMethods[method];
            });
        };
    }, []);

    useEffect(() => {
        // Auto-scroll to the bottom whenever logs are updated
        if (logContainerRef.current) {
            logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight;
        }
    }, [logs]); // Dependency on logs to trigger scrolling

    return (<div style={{height: '100%', position: 'relative'}}>
            <div style={{position: 'absolute', top: '6px', right: '22px', zIndex: 1, display: 'flex', gap: '6px'}}>
                <button type="button" style={toolbarButtonStyle} onClick={handleCopy} disabled={logs.length === 0}
                        title="Ganzes Log in die Zwischenablage kopieren">
                    {copyState === 'ok' ? 'Kopiert ✓' : copyState === 'error' ? 'Fehler beim Kopieren' : 'Log kopieren'}
                </button>
                <button type="button" style={toolbarButtonStyle} onClick={() => setLogs([])} disabled={logs.length === 0}
                        title="Log leeren">
                    Leeren
                </button>
            </div>
            <div
                ref={logContainerRef} // Attach the ref to the scrollable container
                style={{
                    height: "100%",
                    boxSizing: "border-box",
                    overflowY: "scroll",
                    border: "1px solid #ccc",
                    padding: "10px",
                    backgroundColor: "#f9f9f9",
                    lineHeight:1.2,
                    fontSize:'10px'
                }}
            >
                {logs.map((log) => (
                    <LogEntry key={log.id} log={log}/>
                ))}
            </div>
        </div>
    );
}

export default ConsoleCapture;