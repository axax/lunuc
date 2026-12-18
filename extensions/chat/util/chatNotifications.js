import React from 'react'
import {_t} from '../../../util/i18n.mjs'
import {CHAT_BASE_URL} from '../constants'
import {getUnreadTotal, useChatStore} from './chatStore'
import {Icon} from '../components/common'

/* source of the notification bell (hook NotificationSources): unread messages. The bell is mounted on
   every admin page - with it the subscription runs and notifications arrive everywhere */
export const useChatNotifications = () => {
    const total = getUnreadTotal(useChatStore())
    if (!total) return []
    return [{
        key: 'chat',
        title: _t('chat.unread', {count: total > 99 ? '99+' : total}),
        text: _t('chat.title'),
        count: total,
        icon: <Icon name="chat"/>,
        to: CHAT_BASE_URL
    }]
}
