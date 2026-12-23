/*
 One question to the AI of the website: chat endpoint of the page system/llm (ollama compatible, not part of the
 core - without it the request fails). No tools, no streaming. For a chat with streaming see tinymce/llmClient.js
 */
import Util from './index.mjs'

const LLM_CHAT_URL = '/a/system/llm/ollama/api/chat'

/** @returns the answer as text (without the reasoning), '' if there is none */
export const askLlm = async (content, {signal} = {}) => {
    const headers = {'Content-Type': 'application/json'}
    const token = Util.getAuthToken()
    if (token) headers.Authorization = token
    const response = await fetch(LLM_CHAT_URL, {
        method: 'POST',
        credentials: 'include',
        headers,
        signal,
        body: JSON.stringify({stream: false, think: false, lunuc_tools: false, messages: [{role: 'user', content}]})
    })
    if (!response.ok) throw new Error('system/llm: HTTP ' + response.status)
    const json = await response.json()
    const answer = json && json.message && json.message.content
    return answer ? answer.replace(/<think>[\s\S]*?<\/think>/g, '') : ''
}
