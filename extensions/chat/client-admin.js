import React from 'react'
import Hook from 'util/hook.cjs'
import Async from 'client/components/Async'
import {CHAT_BASE_URL}  from './constants'
import {_t, registerTrs} from '../../util/i18n.mjs'
import {getChatState, getUnreadTotal} from './util/chatStore'
import {useChatNotifications} from './util/chatNotifications'
import {translations} from './translations/admin'

const ChatIcon = (props) => <Async {...props} expose="ChatIcon" load={() =>import(/* webpackChunkName: "admin" */ '../../gensrc/ui/admin')} />


registerTrs({
    de:{
        'chat.title': 'Messenger',
        'chat.unread': '%count% ungelesene Nachrichten'
    },
    en:{
        'chat.title': 'Messenger',
        'chat.unread': '%count% unread messages'
    }
}, 'chatbase')
// also needed outside of the messenger page (notifications)
registerTrs(translations, 'ChatContainer')

export default () => {

    // add entry to main menu
    Hook.on('UserMenu', ({menuItems}) => {
        const unread = getUnreadTotal(getChatState())
        menuItems.splice(2, 0, {name: _t('chat.title') + (unread ? ` (${unread})` : ''), onClick: ()=> {
                _app_.history.push(CHAT_BASE_URL)
            }, icon: <ChatIcon />})
    })

    // unread messages in the notification bell of the header (it also keeps the subscription running)
    Hook.on('NotificationSources', ({sources}) => {
        sources.push({key: 'chat', useItems: useChatNotifications})
    })

}
