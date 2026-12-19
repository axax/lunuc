import http from 'http'
import https from 'https'
import http2 from 'http2'
import {FORWARDED_FOF_HEADER, HOSTRULE_HEADER} from '../../api/constants/index.mjs'
import config from '../../gensrc/config.mjs'
import {clientAddress} from "../../util/host.mjs";



// compiled exceptions (same semantics as new RegExp(exception) per request before - checked on every
// request of a proxied host). Keys come from the hostrules, the cap is only a safety net
const exceptionRegexCache = new Map()
const EXCEPTION_REGEX_CACHE_MAX = 1000
const exceptionRegex = (exception) => {
    let regex = exceptionRegexCache.get(exception)
    if (!regex) {
        regex = new RegExp(exception)
        if (exceptionRegexCache.size >= EXCEPTION_REGEX_CACHE_MAX) {
            exceptionRegexCache.clear()
        }
        exceptionRegexCache.set(exception, regex)
    }
    return regex
}

// error of the target: 502 if nothing was sent yet, otherwise the response is cut off (a clean end would
// look like a complete response). Before, writeHead after the headers threw outside of any try/catch
const sendProxyError = (res) => {
    if (!res.headersSent) {
        res.writeHead(502)
        res.end('Proxy error')
    } else if (!res.writableEnded) {
        res.destroy()
    }
}

export function isUrlValidForPorxing(urlPathname, hostrule) {
    if(hostrule.reverseProxy){
        if(hostrule.reverseProxy.exceptions){
            for(const exception of hostrule.reverseProxy.exceptions){
                const regex = exceptionRegex(exception)
                if (regex.test(urlPathname)) {
                    // URL matches an exception pattern, skip validation
                    return false
                }
            }
        }
        return true
    }
    return false
}

export async function actAsReverseProxy(req, res, { parsedUrl, hostrule, host }) {
    const isHttps = hostrule.reverseProxy.ssl === false ? false : req.isHttps

    // Remove HTTP/2 pseudo-headers if present
    const filteredHeaders = Object.fromEntries(
        Object.entries(req.headers).filter(
            ([name]) => name && !name.startsWith(':')
        )
    )
    filteredHeaders[HOSTRULE_HEADER] = host
    filteredHeaders[FORWARDED_FOF_HEADER] = clientAddress(req)
    filteredHeaders['x-used-proxy'] = true

    const port = hostrule.reverseProxy.port || parsedUrl.port

    if(isHttps && hostrule.reverseProxy.http2 !== false) {
        // HTTP/2 requires special pseudo-headers
        const http2Headers = {
            ':method': req.method || 'GET',
            ':path': req.url,
            ':authority': hostrule.reverseProxy.ip + (port?':'+port:''),
            ':scheme': 'https',
            ...filteredHeaders
        }

        // Try HTTP/2 first
        try {
            const session = http2.connect(
                `https://${hostrule.reverseProxy.ip}${port?':'+port:''}`,
                {rejectUnauthorized: false}
            );

            session.on('error', err => {
                // asynchronous: the try/catch below can't fall back to HTTP/1.1 anymore - the rethrow
                // ended as uncaught exception and the request hung until its timeout
                console.log('Reverse proxy http2 session error', err)
                sendProxyError(res)
            });
            // the cookies must reach the target (login cookie auth) - only the connection-specific
            // headers are not allowed in HTTP/2 (node throws)
            for (const name of ['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'host']) {
                delete http2Headers[name]
            }
            const proxyReq = session.request(http2Headers);

            proxyReq.on('response', (headers, flags) => {
                // Convert HTTP/2 headers to HTTP/1.1
                const status = headers[':status'] || 502;
                const respHeaders = {
                    'X-Reverse-Proxy': config.APP_NAME
                }
                for (const [key, value] of Object.entries(headers)) {
                    if (!key.startsWith(':')) respHeaders[key] = value;
                }
                res.writeHead(status, respHeaders);
            });

            proxyReq.on('data', chunk => res.write(chunk));
            proxyReq.on('end', () => {
                res.end();
                session.close();
            });

            proxyReq.on('error', err => {
                console.log('Proxy error', err);
                sendProxyError(res)
                session.close();
            });

            req.pipe(proxyReq);
            return;
        } catch (error) {
            console.log('HTTP/2 failed, falling back to HTTP/1.1', error);
            // Fallback to HTTP/1.1/HTTPS below
        }
    }

    // Fallback to HTTP/1.1 or HTTPS
    const options = {
        hostname: hostrule.reverseProxy.ip,
        port: port,
        path: req.url,
        method: req.method,
        headers: filteredHeaders,
        rejectUnauthorized: false
    };

    const removeHeaderKeys = ['transfer-encoding','keep-alive']
    const proxyReq = (isHttps ? https : http).request(options, proxyRes => {
        const filteredProxyHeaders = Object.fromEntries(
            Object.entries(proxyRes.headers).filter(
                ([name]) => name && removeHeaderKeys.indexOf(name)<0
            )
        )
        filteredProxyHeaders['X-Reverse-Proxy'] = config.APP_NAME

        res.writeHead(proxyRes.statusCode || proxyRes[':status'], filteredProxyHeaders)
        if (proxyRes.pipe) {
            proxyRes.pipe(res, {end: true})
        } else {
            proxyRes.on('data', chunk => res.write(chunk))
            proxyRes.on('end', () => res.end())
        }
    })

    req.pipe(proxyReq, { end: true });

    proxyReq.on('error', err => {
        console.log('Proxy error', err);
        sendProxyError(res)
    });
}