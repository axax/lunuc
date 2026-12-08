export default `

type MailAccountMessageViewAttachment {
    index: Int
    filename: String
    contentType: String
    size: Int
    related: Boolean
}

type MailAccountMessageView {
    subject: String
    from: String
    to: String
    cc: String
    bcc: String
    replyTo: String
    date: String
    messageId: String
    html: String
    text: String
    headers: String
    rawSize: Int
    attachments: [MailAccountMessageViewAttachment]
    error: String
}

type MailAccountMessageFile {
    filename: String
    contentType: String
    base64: String
}

type Query {
    # a message of the admin ui, read from its stored original (html with inline images as data urls)
    mailAccountMessageView(_id: ID!): MailAccountMessageView
    # one attachment of the original (index as in mailAccountMessageView.attachments)
    mailAccountMessageAttachment(_id: ID!, index: Int!): MailAccountMessageFile
    # the original as delivered over imap (.eml)
    mailAccountMessageRaw(_id: ID!): MailAccountMessageFile
}
`
