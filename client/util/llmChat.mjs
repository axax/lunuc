/*
 One question to the AI of the website: chat endpoint of the page system/llm (ollama compatible, not part of the
 core - without it the request fails). No tools. For a chat with tools see tinymce/llmClient.js
 */
import Util from './index.mjs'

const LLM_CHAT_URL = '/a/system/llm/ollama/api/chat'

const withoutThinking = (text) => text.replace(/<think>[\s\S]*?(<\/think>|$)/g, '')

// one json object per line, onContent gets every part of the answer
const readStream = async (response, onContent) => {
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    const readLine = (line) => {
        if (!line.trim()) return
        const json = JSON.parse(line)
        if (json.error) throw new Error('system/llm: ' + (json.error.message || json.error))
        if (json.message && json.message.content) onContent(json.message.content)
    }
    let buffer = ''
    while (true) {
        const {value, done} = await reader.read()
        buffer += done ? decoder.decode() : decoder.decode(value, {stream: true})
        const lines = buffer.split('\n')
        buffer = done ? '' : lines.pop()
        lines.forEach(readLine)
        if (done) return
    }
}

/**
 * @param {string} content the question
 * @param {string} system  instructions. Without them the endpoint puts its whole assistant prompt in front (slow)
 * @param {function} onText streams the answer: called with the text so far
 * @param {AbortSignal} signal
 * @returns the answer as text (without the reasoning), '' if there is none
 */
export const askLlm = async (content, {system, onText, signal} = {}) => {
    const headers = {'Content-Type': 'application/json'}
    const token = Util.getAuthToken()
    if (token) headers.Authorization = token
    const messages = [{role: 'user', content}]
    if (system) messages.unshift({role: 'system', content: system})
    const response = await fetch(LLM_CHAT_URL, {
        method: 'POST',
        credentials: 'include',
        headers,
        signal,
        body: JSON.stringify({stream: !!onText, think: false, lunuc_tools: false, messages})
    })
    if (!response.ok) throw new Error('system/llm: HTTP ' + response.status)
    if (onText) {
        let answer = ''
        await readStream(response, (part) => {
            answer += part
            onText(withoutThinking(answer))
        })
        return withoutThinking(answer)
    }
    const json = await response.json()
    return withoutThinking((json && json.message && json.message.content) || '')
}
