import React from 'react'
import {client} from 'client/middleware/graphql'
import {SimpleButton, CircularProgress} from 'ui/admin'
import {_t} from 'util/i18n.mjs'

/*
 Header of the edit dialog of a MailAccountMessage: subject / sender and buttons to show
 the message (read from its stored original) and to download it as .eml.
 The html is shown in a sandboxed iframe: no scripts, no same origin, external content
 (images, css, fonts) blocked until it is allowed.
 */

const VIEW_QUERY = `query mailAccountMessageView($_id:ID!){mailAccountMessageView(_id:$_id){
    subject from to cc bcc replyTo date messageId html text headers rawSize error
    attachments{index filename contentType size related}}}`
const ATTACHMENT_QUERY = `query mailAccountMessageAttachment($_id:ID!,$index:Int!){
    mailAccountMessageAttachment(_id:$_id,index:$index){filename contentType base64}}`
const RAW_QUERY = `query mailAccountMessageRaw($_id:ID!){mailAccountMessageRaw(_id:$_id){filename contentType base64}}`

const query = async (gql, variables) => {
    const response = await client.query({query: gql, variables, fetchPolicy: 'network-only'})
    if (response?.errors?.length) {
        throw new Error(response.errors[0].message)
    }
    return response?.data
}

const downloadBase64 = ({filename, contentType, base64}) => {
    const binary = atob(base64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i)
    }
    const url = URL.createObjectURL(new Blob([bytes], {type: contentType || 'application/octet-stream'}))
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    document.body.appendChild(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 10000)
}

const escapeHtml = str => String(str || '').replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]))

const formatSize = bytes => {
    if (!bytes) return ''
    const units = ['B', 'KB', 'MB', 'GB']
    let i = 0
    while (bytes >= 1024 && i < units.length - 1) {
        bytes /= 1024
        i++
    }
    return bytes.toFixed(i ? 1 : 0) + ' ' + units[i]
}

const hasRemoteContent = html => /(?:src|background|srcset)\s*=\s*["']?\s*(?:https?:)?\/\//i.test(html) ||
    /url\(\s*['"]?\s*(?:https?:)?\/\//i.test(html) || /@import/i.test(html)

const buildDocument = (view, allowRemote) => {
    const remote = allowRemote ? ' https: http:' : ''
    const head = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:' + remote +
        '; style-src \'unsafe-inline\'' + remote + '; font-src data:' + remote + '; media-src data:' + remote + '">' +
        '<meta charset="utf-8"><meta name="referrer" content="no-referrer"><base target="_blank"><style>' +
        'html,body{margin:0}body{padding:16px 20px;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;' +
        'color:#1f2328;overflow-wrap:anywhere}img{max-width:100%;height:auto}pre{white-space:pre-wrap;font:inherit;margin:0}</style>'
    if (view.html) {
        // a <base> or meta refresh of the mail must not take over the frame
        return head + view.html
            .replace(/<meta\b[^>]*http-equiv\s*=\s*["']?\s*refresh[^>]*>/gi, '')
            .replace(/<base\b[^>]*>/gi, '')
    }
    return head + '<pre>' + escapeHtml(view.text) + '</pre>'
}

const styles = {
    bar: {display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap', padding: '4px 0 12px', borderBottom: '1px solid rgba(0,0,0,0.12)', marginBottom: '12px'},
    summary: {flex: '1 1 300px', minWidth: 0},
    subject: {fontWeight: 600, fontSize: '1rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'},
    meta: {fontSize: '0.8rem', color: 'rgba(0,0,0,0.6)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'},
    buttons: {display: 'flex', gap: '8px', flexWrap: 'wrap'},
    panel: {border: '1px solid rgba(0,0,0,0.12)', borderRadius: '6px', marginBottom: '16px', overflow: 'hidden'},
    headerTable: {fontSize: '0.85rem', padding: '10px 14px', background: 'rgba(0,0,0,0.03)', borderBottom: '1px solid rgba(0,0,0,0.08)'},
    headerRow: {display: 'flex', gap: '8px'},
    headerLabel: {width: '70px', flex: '0 0 70px', color: 'rgba(0,0,0,0.55)'},
    notice: {fontSize: '0.8rem', padding: '6px 14px', background: '#fff8e1', borderBottom: '1px solid rgba(0,0,0,0.08)'},
    iframe: {width: '100%', height: '60vh', border: 0, display: 'block', background: '#fff'},
    attachments: {display: 'flex', flexWrap: 'wrap', gap: '8px', padding: '10px 14px', borderTop: '1px solid rgba(0,0,0,0.08)'},
    attachment: {fontSize: '0.8rem', padding: '4px 10px', border: '1px solid rgba(0,0,0,0.2)', borderRadius: '14px', cursor: 'pointer', background: 'none'},
    source: {margin: 0, padding: '12px 14px', maxHeight: '60vh', overflow: 'auto', fontSize: '0.75rem', fontFamily: 'monospace', whiteSpace: 'pre-wrap', wordBreak: 'break-all'},
    error: {color: '#b3261e', fontSize: '0.85rem', padding: '8px 0'}
}

export default class MailMessagePreview extends React.Component {
    state = {open: false, loading: false, view: null, error: null, allowRemote: false, showHeaders: false, busy: null}

    get messageId() {
        return this.props.message?._id
    }

    get storedData() {
        const data = this.props.message?.data
        if (typeof data === 'string') {
            try {
                return JSON.parse(data)
            } catch (e) {
                return {}
            }
        }
        return data || {}
    }

    toggle = async () => {
        if (this.state.open) {
            this.setState({open: false})
            return
        }
        this.setState({open: true})
        if (this.state.view) {
            return
        }
        this.setState({loading: true, error: null})
        try {
            const data = await query(VIEW_QUERY, {_id: this.messageId})
            this.setState({view: data?.mailAccountMessageView, loading: false})
        } catch (error) {
            this.setState({error: error.message, loading: false})
        }
    }

    download = async (key, gql, variables, field) => {
        this.setState({busy: key, error: null})
        try {
            const data = await query(gql, variables)
            downloadBase64(data[field])
        } catch (error) {
            this.setState({error: error.message})
        } finally {
            this.setState({busy: null})
        }
    }

    renderHeaderRow(label, value) {
        return value ? <div style={styles.headerRow}><span style={styles.headerLabel}>{label}</span><span>{value}</span></div> : null
    }

    renderView() {
        const {view, allowRemote, showHeaders} = this.state
        const attachments = (view.attachments || []).filter(attachment => !attachment.related)
        const remote = view.html && !allowRemote && hasRemoteContent(view.html)
        return <div style={styles.panel}>
            <div style={styles.headerTable}>
                {this.renderHeaderRow(_t('MailAccountMessage.preview.from'), view.from)}
                {this.renderHeaderRow(_t('MailAccountMessage.preview.to'), view.to)}
                {this.renderHeaderRow('Cc', view.cc)}
                {this.renderHeaderRow('Bcc', view.bcc)}
                {this.renderHeaderRow(_t('MailAccountMessage.preview.replyTo'), view.replyTo)}
                {this.renderHeaderRow(_t('MailAccountMessage.preview.date'), view.date && new Date(view.date).toLocaleString())}
                {this.renderHeaderRow(_t('MailAccountMessage.preview.size'), formatSize(view.rawSize))}
            </div>
            {view.error && <div style={styles.notice}>{view.error}</div>}
            {remote && <div style={styles.notice}>
                {_t('MailAccountMessage.preview.remoteBlocked')}{' '}
                <SimpleButton size="small" onClick={() => this.setState({allowRemote: true})}>
                    {_t('MailAccountMessage.preview.loadRemote')}
                </SimpleButton>
            </div>}
            {showHeaders
                ? <pre style={styles.source}>{view.headers}</pre>
                : <iframe title="mail" style={styles.iframe}
                          sandbox="allow-popups allow-popups-to-escape-sandbox"
                          referrerPolicy="no-referrer"
                          srcDoc={buildDocument(view, allowRemote)}/>}
            {attachments.length > 0 && <div style={styles.attachments}>
                {attachments.map(attachment =>
                    <button key={attachment.index} type="button" style={styles.attachment}
                            disabled={this.state.busy === 'att' + attachment.index}
                            onClick={() => this.download('att' + attachment.index, ATTACHMENT_QUERY,
                                {_id: this.messageId, index: attachment.index}, 'mailAccountMessageAttachment')}>
                        📎 {attachment.filename || ('#' + (attachment.index + 1))} {formatSize(attachment.size)}
                    </button>)}
            </div>}
        </div>
    }

    render() {
        if (!this.messageId) {
            return null
        }
        const {open, loading, view, error, busy, showHeaders} = this.state
        const data = this.storedData
        return <div>
            <div style={styles.bar}>
                <div style={styles.summary}>
                    <div style={styles.subject}>{data.subject || _t('MailAccountMessage.preview.noSubject')}</div>
                    <div style={styles.meta}>
                        {[data.from?.text, data.date && new Date(data.date).toLocaleString()].filter(Boolean).join(' · ')}
                    </div>
                </div>
                <div style={styles.buttons}>
                    <SimpleButton variant="contained" color="primary" size="small" onClick={this.toggle}>
                        {open ? _t('MailAccountMessage.preview.hide') : _t('MailAccountMessage.preview.show')}
                    </SimpleButton>
                    {open && view && <SimpleButton variant="outlined" size="small"
                                                   onClick={() => this.setState({showHeaders: !showHeaders})}>
                        {showHeaders ? _t('MailAccountMessage.preview.message') : _t('MailAccountMessage.preview.headers')}
                    </SimpleButton>}
                    <SimpleButton variant="outlined" size="small" disabled={busy === 'raw'}
                                  onClick={() => this.download('raw', RAW_QUERY, {_id: this.messageId}, 'mailAccountMessageRaw')}>
                        {_t('MailAccountMessage.preview.downloadEml')}
                    </SimpleButton>
                </div>
            </div>
            {error && <div style={styles.error}>{error}</div>}
            {open && loading && <div style={{padding: '16px'}}><CircularProgress size={24}/></div>}
            {open && view && this.renderView()}
        </div>
    }
}
