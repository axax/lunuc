import Util from '../../../api/util/index.mjs'
import {CAPABILITY_MANAGE_OTHER_USERS} from '../../../util/capabilities.mjs'
import {ObjectId} from 'mongodb'
import {sendMail} from '../../../api/util/mail.mjs'

export default db => ({
    Query: {
        resendMail: async ({ids}, {context}) => {
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_MANAGE_OTHER_USERS)
            let response = ''
            for(const id of ids){

                const mail = (await db.collection('MailTracking').findOne({_id: new ObjectId(id)}))

                if(mail) {
                    // content of big attachments is not stored (track.mjs), old entries may still
                    // reference the removed @FILE offloading -> don't send them as broken files
                    const missingContent = a => a && (a.contentOmitted || (typeof a.content === 'string' && a.content.startsWith('@FILE:')))
                    const attachments = Array.isArray(mail.attachments) ? mail.attachments.filter(a => !missingContent(a)) : mail.attachments
                    const missing = Array.isArray(mail.attachments) ? mail.attachments.filter(missingContent) : []
                    if (missing.length) {
                        response += `Attachments not available anymore: ${missing.map(a => a.filename).join(', ')}\n`
                    }
                    const mailResponse = await sendMail(db, context,
                        {
                            recipient: mail.to,
                            from: mail.from,
                            subject: mail.subject,
                            html: mail.html,
                            text: mail.text,
                            attachments,
                            // stored after sendMail -> already checked when it was sent first
                            trustedAttachments: true})

                    response += mailResponse.response
                }

            }

            return {response}
        }
    }
})
