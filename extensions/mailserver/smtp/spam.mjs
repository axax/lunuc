import Util from '../../../api/util/index.mjs'
import ClientUtil from '../../../client/util/index.mjs'

/*



    {
      "key": "x-recommended-action",
      "line": "X-Recommended-Action: accept"
    },


 */
// Weights can be overridden/disabled via MailSpamFilter.structural in the global store
export const DEFAULT_STRUCTURAL = {
    enabled: true,
    riskyAttachment: 4,          // .html/.svg/.js/... attachment
    riskyAttachmentInvoice: 7,   // same, but mail talks about invoice/payment
    scriptInAttachment: 5,       // external <script src>, eval, atob, location redirect in attachment
    linkMismatch: 2,             // visible mail/domain differs from href target
    senderNotInBody: 2,          // sender domain unrelated to all mail addresses in the body
    fillerParagraphs: 1,         // many empty &nbsp; paragraphs
    redirectCloak: 3,            // link on unknown host wraps another url (e.g. evil.com/?https://zefix.ch)
    authoritySender: 4,          // display name / local part claims to be an authority, domain is not official
    authorityBody: 1,            // body talks like an authority, sender domain is not official
    pressurePhrases: 2,          // per category hit (deadline, threat, action, pretext) if >= 2 categories
    brandSender: 4,              // display name uses a known brand, sender domain doesn't belong to it
    genericBrandSender: 3,       // "<Name> Client Services/Support/Team" but domain doesn't contain <Name>
    nameInForeignHost: 3,        // display name is only a subdomain of a foreign link host ("Airbnb" <x@other.com> -> airbnb.unrelated.es)
    borrowedLogo: 3,             // logo of the claimed sender is loaded from wikipedia or a logo collection, no company does that
    borrowedLogoHosts: ['wikimedia.org', 'wikipedia.org', 'logo.clearbit.com', 'seeklogo.com', 'logos-world.net', '1000logos.net',
        'worldvectorlogo.com', 'freepnglogos.com', 'pngimg.com', 'brandfetch.io', 'logolynx.com', 'logodownload.org', 'vectorlogo.zone'],
    unnamedServer: 2,            // sent by a local script of a server without a real host name (x.82-223-100-148.plesk.page), unrelated to the sender
    foreignLinks: 2,             // sender claims a brand and all links go to an unrelated domain
    claimedDomain: 4,            // title or copyright name a domain ("© example.ch"), but neither the sender nor any link belongs to it
    claimedDomainSender: 2,      // ... and the display name claims it too ("Example AG <x@other.nl>")
    suspiciousTld: 2,
    bigMoney: 2,                 // "$2.7 Million US Dollars", "5,5 Mio. EUR"
    scamPhrases: 3,              // >= 2 advance fee fraud phrases (relief funds, inheritance, next of kin, ...)
    personalDataRequest: 3,      // asks for >= 3 kinds of personal data (name, birth date, phone, bank account, ...)
    foreignContacts: 2,
    senderLookalike: 3,          // sender domain differs by 1-2 letters from a domain in the mail (enerpathindustrials.com / enerpatindustrial.com)
    freemailContact: 3,          // advance fee mail with a big amount of money that names a freemail address as contact, sender is a (often hacked) mailbox elsewhere
    noRecipientNoSubject: 2,     // neither To/Cc nor a subject (webmail of a hacked mailbox, all recipients in bcc)
    foreignReplyTo: 3,           // advance fee mail with a big amount of money that wants the answer at another (own) domain of the scammer
    freemailReplyTo: 3,          // advance fee mail that wants the answer at a freemail address other than the sender (hacked mailbox)
    replyToStranger: 3,          // from one freemail address, answers go to another one with a completely different name
    replyToStrangerList: 2,      // ... and it was distributed by a mailing list (own google group as relay). Real lists answer to the list or the author
    freemailTitle: 3,            // freemail sender claims a high position (minister, prince, barrister, bank director, ...)
    invalidMessageId: 2,
    missingAttachment: 3,        // invoice text announces an attachment, but there is none (lure to a link/fake)
    pdfForeignLink: 2,           // invoice pdf links to a domain unrelated to the sender
    pdfActiveContent: 4,         // pdf with /JavaScript or /Launch action
    fakeReply: 3,                // subject "Re:/AW:" but no In-Reply-To/References header
    fakeThread: 3,               // quoted "From:/Sent:" header in the body, but no In-Reply-To/References and no forward subject
    quotedSenderMismatch: 2,     // quoted "previous mail" is from a person unrelated to the sender (name and address)
    coldOutreach: 3,             // >= 2 typical cold sales phrases ("came across your website", "quick call", ...)
    coldOutreachStrong: 2,       // additional score for >= 4 of them (pure sales pitch), twice for >= 6, not in a running conversation
    tradeBait: 3,                // >= 2 phrases of invented buyers ("send the catalogue to my email", "prompt response", ...)
    tradeBaitStrong: 2,          // additional score for >= 4 of them, not in a running conversation
    missingMessageId: 2,         // no Message-ID header, every regular mail program sets one
    missingDate: 1,              // no Date header (mandatory)
    fakePhone: 2,                // placeholder phone number (+442012345678)
    htmlInPlainText: 1,
    selfDomainSender: 3,         // unauthenticated mail claims to come from the same domain it is delivered to (spoofed own domain)
    selfAddressed: 1,            // sender wrote to himself, the real recipient is only in Bcc (bulk scam). Clubs do it too, hence only 1
    selfDomainLinks: 2,          // ... and all links of that mail lead to another domain, with another phishing sign ("support@your-domain" -> foreign login page)
    recipientInLink: 3,          // link to a foreign domain carries the recipient address (…/?email=info@example.ch), prefilled phishing form
    mailboxLure: 4,              // >= 2 mailbox/webmail lure terms (quota, validate, cpanel, ...) and all links point away from the sender
    freeHostLink: 2,             // link to a free hosting / preview domain (mypreview.site, pages.dev, ...)
    freeHostDomains: ['mypreview.site', 'pages.dev', 'workers.dev', 'netlify.app', 'web.app', 'firebaseapp.com', 'weebly.com',
        'wixsite.com', 'godaddysites.com', 'webflow.io', 'vercel.app', 'glitch.me', 'herokuapp.com', 'github.io', 'blogspot.com',
        'framer.website', 'carrd.co', 'my.canva.site', 'sites.google.com', 'r2.dev', 'ipfs.io',
        'wasmer.app', 'onrender.com', 'fly.dev', 'surge.sh', 'replit.app', 'deno.dev', 'railway.app', 'lovable.app', 'notion.site',
        'gitbook.io', 'trycloudflare.com', 'ngrok-free.app'],
    hiddenLink: 2,               // invisible link (left:-9999px, opacity:0, font-size:0, display:none)
    potencySpam: 2,              // potency / "male confidence" advertising, doubled for >= 2 kinds
    domainScam: 3,               // >= 2 phrases of the "someone wants to register your name in china" scam
    domainScamStrong: 4,         // additional score for >= 4 of them, not for forwarded mails or replies (customers ask if it is real)
    adultDating: 3,              // >= 2 kinds of dating / affair advertising ("seitensprung", "diskret und anonym", "casual dating", ...)
    adultDatingStrong: 4,        // additional score for >= 4 kinds (news and counselling mention one to three of them)
    hypePhrases: 3,              // >= 2 marketing hype / fomo phrases ("gab es noch nie", "fast umsonst", ...)
    cloudStorageLink: 4,         // link to a page in a cloud storage bucket (storage.googleapis.com/…html, s3, blob.core.windows.net, ...)
    cloudStorageUnsubscribe: 3,  // unsubscribe link to a cloud storage bucket: static files can't unsubscribe anybody, the link is a fake
    dietSpam: 3,                 // weight loss advertising (topic + "morning ritual" / "watch the video" / gummies), links unrelated to sender
    affiliateAd: 2,              // affiliate disclosure ("commission if you buy through the link"), links unrelated to sender
    hashBuster: 2,               // number that only makes each mail unique: style block with nothing but a comment + same number hidden elsewhere
    doubleEncoded: 1,            // >= 3 broken umlauts ("schÃ¶n"), usually home-made mailing scripts. Broken web forms do it too, hence only 1
    cloudStorageDomains: ['storage.googleapis.com', 'storage.cloud.google.com', 'firebasestorage.googleapis.com', 'amazonaws.com',
        'blob.core.windows.net', 'web.core.windows.net', 'digitaloceanspaces.com', 'backblazeb2.com', 'wasabisys.com',
        'linodeobjects.com', 'cloud-object-storage.appdomain.cloud', 'storage.yandexcloud.net', 'myqcloud.com',
        'aliyuncs.com', 'dweb.link', 'w3s.link', 'nftstorage.link'],
    randomDomain: 2,             // link or image host looks machine generated (ni03hfph.com, hnzfqc.com)
    randomSenderDomain: 2,       // sender domain looks machine generated (yxdnsy.com)
    randomMessageId: 2,          // message-id domain looks machine generated and is unrelated to the sender (xtgxi.mysxz)
    invisibleChars: 4,           // zero width / bidi / BOM characters inside words ("P\u2060ay\u200BPal") to dodge keyword filters
    brandBody: 3,
    freemailBrand: 2,            // brand claimed (name, copyright, signature) by a freemail sender
    openRedirect: 3,             // link through a known open redirect (google.xx/url?q=, google.xx/share.google?q=, ...)
    mixedScript: 4,              // >= 3 words that mix latin with lookalike cyrillic letters ("іhrе sеnsіblеn") to dodge keyword filters
    recipientAsSender: 3,        // display name is the address of the recipient, the real sender is somebody else ("info@example.ch" <x@other.com>)
    sextortion: 3,               // >= 3 kinds of blackmail phrases ("filmed you", "trojan installed", "bitcoin wallet", ...)
    sextortionStrong: 7,         // additional score for >= 5 of them, not for forwarded mails or replies (customers ask if it is real)
    invisibleDomain: 2,          // domain name split by zero width characters ("www.\u200Bexample\u200B.ch") to dodge filters
    recipientGreeting: 2,        // "Hello Info," / "Hello www.example.ch," – greeting built from a generic recipient local part or the recipient domain
    nameAddressMismatch: 2,      // "Lisa Sauer <ben.benn@gmx.at>": display name and firstname.lastname address of a different person
    investScam: 2,               // ai trading tool / crypto platform scam phrases                // "© PayPal" or "<title>… - PayPal</title>", sender and links don't belong to that brand
    brandLinksForeign: 3,        // display name names a brand, but no link goes to that brand (e.g. "Microsoft 365" -> s3 bucket)
    freeImageHost: 2,            // images from anonymous image hosters (zupimages.net, imgur, ibb.co, ...)
    freeImageHosts: ['zupimages.net', 'imgur.com', 'postimg.cc', 'postimages.org', 'ibb.co', 'imgbb.com', 'imageshack.com',
        'servimg.com', 'hostingpics.net', 'noelshack.com', 'prnt.sc', 'gyazo.com', 'imgbox.com', 'pixhost.to', 'freeimage.host',
        'iili.io', 'casimages.com', 'imagebam.com', 'pasteboard.co', 'lensdump.com', 'imgur.io', 'catbox.moe', 'tinypic.com', 'radikal.ru'],
    shortenerOnly: 2,            // every link of the mail goes through a url shortener (hides the real target)
    randomLocalPart: 2,          // sender local part like "LXDQIEj" (irregular upper/lower case gibberish)
    phpMail: 2,                  // sent by a php script (X-PHP-Originating-Script) on a host unrelated to the sender domain
    receivedSuspiciousTld: 2,    // a relay in the Received chain is on a suspicious tld (mail.covofbon.beauty), sender itself is not
    nestedHtml: 1,               // html part contains several <html> documents (bulk tool wraps a template into another)
    phpRandomScript: 2,          // ... and the script name is gibberish ("PkIjhYo9j.php", typical for uploaded mailer shells)
    brandLookalike: 3,           // link (or redirect target) host contains a brand name but isn't the brand ("go-chatgpt.one")
    virtualOffice: 2,            // footer with a known mass registered agent / mailbox address (8 The Green, Dover DE, ...)
    malformedUrl: 3,             // obfuscated links like https://///host////path (legit mailers never produce them)
    futureDate: 2,               // Date header more than a day in the future
    pastDate: 1,                 // Date header more than 30 days in the past (only fresh deliveries are scored)
    paymentLure: 3,              // "payment method could not be confirmed" + "update payment method", sender domain unrelated to the links
    domainExpiryLure: 4,         // "your domain example.ch expires" (domain of the recipient), all links lead away from the sender
    tokenHost: 3,                // same long hex id in link host and path (checkout-<id>.evil.net/o/<id>), generated per victim
    energyOffer: 2,              // solar / heat pump offer combined with subsidy / free / tax promises          // text/plain part contains html markup (broken bulk mail template)         // Message-ID without valid domain, e.g. <5$7c$-650$9nf-l@qeq6.i3t>
    freemailDomains: ['gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.uk', 'ymail.com', 'hotmail.com', 'outlook.com',
        'live.com', 'msn.com', 'aol.com', 'gmx.com', 'gmx.net', 'gmx.de', 'gmx.ch', 'web.de', 'mail.com', 'mail.ru',
        'yandex.com', 'yandex.ru', 'proton.me', 'protonmail.com', 'icloud.com', 'zoho.com', 'bluewin.ch', 'hispeed.ch',
        'gmx.at', 'gmx.li', 'hotmail.de', 'hotmail.ch', 'outlook.de', 'yahoo.de', 'yahoo.fr', 't-online.de', 'freenet.de', 'sunrise.ch'],          // >= 2 different contact mail domains in body, none related to sender            // links to cheap tlds often used for phishing
    suspiciousTlds: ['live', 'xyz', 'top', 'click', 'icu', 'buzz', 'rest', 'cfd', 'sbs', 'cyou', 'monster', 'quest',
        'lol', 'mom', 'bond', 'zip', 'mov', 'country', 'gq', 'tk', 'ml', 'cf', 'ga', 'pw', 'work', 'support',
        'beauty', 'hair', 'makeup', 'skin', 'autos', 'boats', 'homes', 'yachts', 'motorcycles', 'christmas', 'cam', 'vu', 'store', 'baby'],
    suspiciousSenderTld: 3,      // sender domain itself on such a tld (women-flowers.beauty)
    punycodeLink: 2,             // link host with punycode (xn--...), often lookalike domains
    idnTlds: ['ch', 'li', 'de', 'at', 'fr', 'it'],
    blankLines: 2,               // >= 60 blank lines in a row in the text part (same purpose)
    markdownSubject: 1,          // subject in markdown bold ("**A Closer Look ...**"), generated bulk mail
    brFiller: 1,                 // >= 20 consecutive <br> (pushes opt-out/footer out of sight)
    brokenMime: 3,               // multipart is closed (--boundary--) before its first part or closed twice (bulk tool sends its buffer end again)
    charsetMismatch: 1,          // html declares cyrillic/asian charset but text contains none of it
    charsetUmlauts: 2,           // ... and the text has german umlauts instead (mail tool on a foreign system, text is translated)
    numericMessageId: 2,         // message-id local part is one endless number (>= 30 digits)
    foreignSalesLink: 2,         // "buy now" mail without any unsubscribe option, all links lead to a domain unrelated to the sender
    brandImages: 2,              // images hotlinked from a brand domain, sender doesn't belong to that brand
    urlShortener: 3,             // link via url shortener (bit.ly, shorten.as, ...)
    deadLinks: 1,                // >= 3 href="#" (typical for copied phishing templates)
    shortenerDomains: ['bit.ly', 'bitly.com', 'tinyurl.com', 'shorten.as', 'goo.gl', 'ow.ly', 'is.gd', 'v.gd', 'cutt.ly',
        'rebrand.ly', 'shorturl.at', 'rb.gy', 'tiny.cc', 's.id', 't.ly', 'soo.gd', 'short.io', 'shorte.st', 'urlz.fr',
        'qrco.de', 'tiny.one', 'clck.ru', 'u.to', 'x.gd', 'lnk.to', 'surl.li', 'bit.do', 'linktr.ee'],
    // known click-tracking services: their embedded target url is used for the mismatch check
    trackingDomains: ['awstrack.me', 'sendgrid.net', 'list-manage.com', 'mailchimp.com', 'mcsv.net', 'mandrillapp.com',
        'hubspotlinks.com', 'hs-sites.com', 'mailjet.com', 'sparkpostmail.com', 'rs6.net', 'exacttarget.com',
        'brevo.com', 'sendibt3.com', 'sendinblue.com', 'mailgun.org', 'cmail19.com', 'cmail20.com', 'mjt.lu', 'safelinks.protection.outlook.com'],
    // domains allowed to use authority terms
    officialDomains: ['admin.ch', 'zefix.ch', 'ch.ch', 'post.ch', 'postfinance.ch', 'sif.admin.ch'],
    authorityTerms: ['ehra', 'handelsregister', 'zefix', 'eidgenössisch', 'eidgenoessisch', 'bundesamt', 'steuerverwaltung',
        'estv', 'seco', 'kantonspolizei', 'bundespolizei', 'fedpol', 'betreibungsamt', 'zollverwaltung', 'bazg', 'serafe', 'admin.ch',
        'mautservice', 'maut', 'vignette', 'strassenverkehrsamt'],
    // brand -> domain fragments the brand legitimately sends from (empty = the brand name itself)
    brands: {
        asfinag: [], dhl: [], ups: [], fedex: [], dpd: [], gls: [], 'die post': ['post'], 'swiss post': ['post'],
        postfinance: [], swisscom: [], sunrise: [], salt: [], ubs: [], raiffeisen: [], twint: [],
        sbb: ['sbb', 'swisspass.ch', 'cff.ch', 'ffs.ch'], swisspass: ['swisspass', 'sbb', 'cff.ch', 'ffs.ch'],
        paypal: [], microsoft: ['microsoft', 'office', 'outlook', 'live.com'], 'office 365': ['microsoft', 'office'],
        outlook: ['microsoft', 'outlook'], apple: [], icloud: ['apple', 'icloud'], netflix: [], amazon: [], google: [],
        ricardo: [], tutti: [], galaxus: [], digitec: [], visa: ['visa', 'viseca'], mastercard: [], viseca: [],
        cembra: [], migros: [], 'credit suisse': ['credit-suisse', 'ubs'], swica: [], helsana: [], sanitas: [],
        spotify: [], booking: [], 'interactive brokers': ['interactivebrokers', 'ibkr'], ibkr: ['interactivebrokers', 'ibkr'],
        swissquote: [], revolut: [], wise: [], n26: [], binance: [], coinbase: [], kraken: [], degiro: [], postbank: [],
        sparkasse: [], stripe: [], 'zürcher kantonalbank': ['zkb'], zkb: [], 'valiant': [], 'bancastato': [], yuh: [], neon: [], openai: ['openai', 'chatgpt.com'], chatgpt: ['openai', 'chatgpt.com'],
        quickbooks: ['intuit', 'quickbooks'], intuit: [],
        airbnb: [], expedia: [], tripadvisor: [], vinted: [], docusign: [], ebay: ['ebay', 'kleinanzeigen'],
        // hosting providers ("your php version / mailbox / domain expires")
        metanet: [], hostpoint: [], infomaniak: [], hosttech: [], cyon: [], hoststar: [], ionos: ['ionos', '1und1'], strato: []
    },
    // private hosts and sellers name the platform ("Airbnb Haus Sonne"): only counted if a link leads somewhere else
    platformBrands: ['airbnb', 'expedia', 'tripadvisor', 'vinted', 'ebay'],
    // entries with a dot are domains (root domain must match), others are fragments of the sender domain
    maxAttachmentScan: 200000,   // bytes of attachment content to inspect
    maxBodyScan: 500000,         // chars of text/html to inspect
}

const RISKY_EXT = /\.(html?|shtml|xhtml|svg|js|vbs|hta|lnk|scr|exe|iso|img|vhdx?|zip|rar|7z|cab|ace|arj|gz|tgz|xz|bat|cmd|ps1|jar|msi|docm|xlsm|pptm|one)$/i
// attachment announced in the text ("Im Anhang finden Sie ...")
const ANNOUNCED_ATTACHMENT = /(im anhang|anbei|beiliegend|in der beilage|in der anlage|angehaengt|attached (is|you will find|please find)|please find attached|see attached|en piece jointe|in bijlage|in allegato)/i
const RISKY_TYPE = /^(text\/html|application\/xhtml\+xml|image\/svg\+xml)/i
// (?<!be): "Berechnung" is no invoice
const INVOICE = /((?<!be)rechnung|invoice|factuur|facture|fattura|zahlung|mahnung|payment)/i
// file names in link text ("cv.pdf") are not domains
const FILE_EXT = /\.(pdf|docx?|xlsx?|pptx?|odt|ods|rtf|txt|csv|jpe?g|png|gif|webp)$/i
const SCRIPT_IN_ATTACHMENT = /<script[^>]+src\s*=\s*["']?https?:|\beval\s*\(|\batob\s*\(|window\.location|document\.write\s*\(|location\.(href|replace)\s*=/i

const rootDomainsRelated = (a, b) => {
    if (a === b || a.endsWith('.' + b) || b.endsWith('.' + a)) return true
    const root = (d) => d.split('.').slice(-2).join('.')
    return root(a) === root(b)
}

// Tracking/redirect services (awstrack.me, sendgrid, mailchimp, ...) wrap the real target
// URL-encoded in path or query. Returns the innermost target host, or null.
const EMBEDDED_URL = /https?(?::|%3A)(?:\/\/|%2F%2F)(?:www\.)?([a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63}){0,8}\.[a-z]{2,24})/gi
const unwrapTrackingHost = (href, trackingDomains) => {
    if (trackingDomains) {
        const host = (href.match(/^https?:\/\/+([^/"'?#:]+)/i) || [])[1]?.toLowerCase()
        if (!host || !trackingDomains.some(d => host === d || host.endsWith('.' + d))) return null
    }
    href = href.slice(0, 2048)
    const rest = href.replace(/^https?:\/\/+[^/"'?#]+/i, '')
    let target = null
    for (const m of rest.matchAll(EMBEDDED_URL)) target = m[1].toLowerCase()
    // tracker tokens (jwt / base64url json) carrying the target, e.g. monday.com ?token=eyJ…{"originalUrl":"https://…"}
    if (!target && rest.includes('eyJ')) {
        for (const t of rest.matchAll(/eyJ[A-Za-z0-9_-]{10,1500}/g)) {
            const decoded = Buffer.from(t[0], 'base64url').toString('latin1')
            for (const m of decoded.matchAll(EMBEDDED_URL)) target = m[1].toLowerCase()
        }
    }
    return target
}

const embeddedHost = (href) => unwrapTrackingHost(href)

// pressure language typical for phishing (de/en/fr); applied to text with umlauts folded (ä->ae, ß->ss)
const PRESSURE = {
    deadline: /(\bfrist\b|ueberfaellig|overdue|bis (zum |spaetestens )?\d{1,2}\.\s?(\d{1,2}\.|januar|februar|maerz|april|mai|juni|juli|august|september|oktober|november|dezember)|by (the )?\d{1,2}(st|nd|rd|th)? (of )?(january|february|march|april|may|june|july|august|september|october|november|december)|before (your )?(files|account|subscription).{0,20}(deleted|locked|suspended)|frist bis|zahlungsfrist|innerhalb (von )?\d+ (arbeits)?tag|innert \d+|spaetestens|sofort|umgehend|zeitnah|zwingend erforderlich|ab sofort|within \d+ (business )?days|immediately|promptly|as soon as possible|without delay|dans les \d+ jours)/i,
    threat: /(services? (may|will|could) be (limited|suspended|interrupted|disabled)|dateien werden (geloescht|gesperrt)|(daten|fotos|dateien) (gehen )?verloren|service interruption|(files|photos|data) will be (deleted|lost|removed)|lose (access|your (files|photos|data))|sanktion|loeschung|sperrung|einschraenkung|eingeschraenkt|gesperrt|deaktiviert|konsequenzen|strafe|busse|betreibung|inkasso|mahngebuehr|behoerdenweiterleitung|weiterleitung an (die )?behoerde|zusaetzliche (kosten|gebuehren|bearbeitung)|suspend|terminated|closed|(affect|restrict|limit|lock)(ed|s)? (your )?account|account (will be )?(restricted|limited|locked|suspended)|loss of (access|your)|deletion of (all )?your|cancell?ation of your (subscription|account|service)|poursuite|suppression)/i,
    action: /((daten|angaben|kontodaten|informationen|identitaet)\b.{0,60}\b(ueberpruefen|bestaetigen|aktualisieren|verifizieren)|konto (bestaetigen|verifizieren|aktualisieren)|jetzt (bestaetigen|verifizieren|aktualisieren|bezahlen|begleichen)|jetzt (den |ihren )?(vorgang|zahlung|sendung|details).{0,30}(pruefen|einsehen|bestaetigen|freigeben)|begleichen sie|(betrag|gebuehr|rechnung) (jetzt |online )?(begleichen|bezahlen)|verify your|update your (account|details|information)|pay (the |your )?invoice( now)?|check your (card|payment) details|confirm your|pay now|settle the (outstanding )?(payment|balance|amount|invoice)|update (your )?(payment|billing) (method|details|information)|review your billing|enable (passkey|2fa|two-factor)|complete the .{0,30}(verification|configuration|setup)|mettre a jour|mettre à jour)/i
}
PRESSURE.pretext = /(unbekannte[sn]? geraet|neue[sn]? geraet .{0,20}(erkannt|angemeldet)|unknown device|new device (detected|sign)|sicherheitsstandard|zwei-faktor|\b2fa\b|schutz ihres (online-banking|kontos)|systemaktualisierung|systemumstellung|sicherheitsupdate|sicherheitsueberpruefung|aus sicherheitsgruenden|ungewoehnliche (aktivitaet|anmeldung)|verdaechtige (aktivitaet|anmeldung)|unbefugte|unusual (activity|sign-in)|suspicious activity|security reasons|security (notice|policy|department|alert)|phishing threats|account (protection|security)|verifizierung erforderlich|activite inhabituelle)/i
// common in mails of real services too, hence only counted if all links lead away from the sender
const PRESSURE_FOREIGN = {
    deadline: /within (the next )?(<[^<>]{0,300}>)?\d+ ?(hours|hrs|h)\b|before the deadline|(innerhalb( von)?|innert|binnen) (<[^<>]{0,300}>)?\d+ ?(stunden|std|h)\b|dans les \d+ heures|entro \d+ ore/,
    threat: /(account|service|profile|access) (suspension|restriction|termination|closure|deactivation)|suspension (of|de) |restrict(ing)? your (ability|access|account)|(konto|zugang|zugriff)\w{0,10} .{0,30}(sperren|gesperrt|einschraenk|deaktivier)|will be (blocked|disabled|deactivated)/,
    action: /(verify|confirm|validate|review|re-?activate) (and confirm )?(my|your) (account|identity|information|details|profile|payment)|identitaet .{0,30}(bestaetigen|verifizieren|pruefen)|verifiez votre|confirmez votre|verifica il tuo/,
    pretext: /identity verification|verification standards|compliance notification|identitaetspruefung|verification d'identite|verifica dell'identita/
}
// words of a display name that say nothing about the company
const GENERIC_NAME = /^(team|support|service|services|info|news|newsletter|shop|store|mail|email|webmail|online|kundendienst|kundenservice|login|account|accounts|konto|security|secure|noreply|reply|office|blog|portal|admin|help|hilfe|contact|kontakt|billing|customer|client|from|your|ihre?|gmbh|group|gruppe|schweiz|suisse|switzerland|swiss|deutschland|europe|international|jobs|career|events?|media|docs|cloud|static|images?|links?|click|track|tracking|marketing|campaign|test|demo|http|https)$/

const domainBelongsToBrand = (domain, brand, frags) =>
    (frags && frags.length ? frags : [brand]).map(f => f.replace(/\s+/g, ''))
        .some(f => f.includes('.') ? rootDomainsRelated(domain, f) : domain.includes(f))

// advance fee fraud (419) – applied to umlaut folded lower case text
const BIG_MONEY = /((\$|usd|us\$|eur|€|£|gbp|chf)\s?\(?\s?\d[\d.,]{0,12}\s?(million|billion|mio|mrd|m\b)|\d[\d.,]{0,12}\s?(million|billion|millionen|milliarden|mio\.?|mrd\.?)\s?(us |u\.s\. )?(dollars?|usd|euros?|eur|pounds?|gbp|chf|franken)|(?:[$€£]|\b(?:eur|euro|chf|usd|gbp))\s?[1-9]\d{0,2}(?:[.,'’]\d{3}){2,3}(?!\d)|(?<![\d.,'’])[1-9]\d{0,2}(?:[.,'’]\d{3}){2,3}(?:[.,]\d{2})?\s?(?:[$€£]|(?:eur|euros?|chf|usd|gbp|franken|dollars?)\b))/i
const SCAM_PHRASES = [
    /relief funds?/, /compensat(e|ion) (fund|payment|every|all)/, /unclaimed (funds?|inheritance|deposit)/, /next of kin/,
    /inheritance/, /beneficiar(y|ies)/, /lottery|lotto win|you have won/, /consignment box/, /atm (master )?card/,
    /diplomat(ic)? (agent|courier)/, /funds? (transfer|release|administrator)/, /foreign funds?/, /western union|moneygram/,
    /barrister|attorney at law/, /\b(un|imf|world bank|federal government|fbi)\b.{0,40}(compensat|fund|payment)|compensat[^\n]{0,80}\b(united nations?|monetary fund|imf)\b/,
    // donations, also by rich "donors" (one hit together, news about them contain both)
    /donation of|charity (donation|fund)|(grosszuegige|wohltaetige)n? spenden?|spende in hoehe von|(geld|bar)spende|(spende|donat|stiftung|foundation|charity|grant)[^\n]{0,80}(warren buffett?|bill gates|mackenzie scott|jeff bezos|elon musk)|(warren buffett?|bill gates|mackenzie scott|jeff bezos|elon musk)[^\n]{0,80}(spende|donat|stiftung|foundation|charity|grant)/,
    // "you were chosen"
    /sie wurden .{0,30}(ausgewaehlt|ausgelost)|(you|your e-?mail( address)?) (have|has|were|was) (been )?(randomly )?(selected|chosen)/,
    /business proposal|mutually beneficial/, /erbschaft|nachlass/, /lotteriegewinn|gewinnbenachrichtigung/,
    /beguenstigte[rn]?/, /entschaedigung(szahlung)?/,
    // "are you still interested in receiving this donation"
    /(diese|die) (geld)?spende zu erhalten|(receive|receiving|claim|accept) (this|the|my|our) (donation|grant)|e-?mail (bezueglich|wegen|betreffend) (der|meiner|unserer) (geld)?spende/,
    // "you are entitled to a grant of ...". Without "entschaedigung": insurances write that, and it would count twice
    /anspruch auf (eine |die )?zuwendung|(receive|claim) your (compensation|grant|payout)|compensation grant/,
    // investment / "minister" scams
    /(former )?(minister|secretary) of (finance|petroleum|oil|energy)/, /invest .{0,40}in your (country|company)/,
    /move (the|this|my) funds?|transfer (the|this|my) funds?|(contract|investment|dormant) funds?/,
    /avoid .{0,30}(query|queries|authorit|tax|scrutiny)/, /kindly (get back|reply|respond|contact)/, /for further (discussion|details) and documentation/,
    /strictly confidential|utmost confidentiality/, /percentage (of|for) (your|the)|commission of \d+ ?%/
]
// positions typically claimed in advance fee / investment scams
// unsolicited sales / cold outreach (applied to umlaut folded lower case text)
const COLD_OUTREACH = [
    /(came|stumbled) across your (website|site|company|profile)|i (visited|checked|reviewed|had a (quick )?look at|(was|am|have been) (checking|visiting|reviewing|browsing|looking at|going through)) your (website|site)/,
    /bin auf ihre (website|webseite|homepage) gestossen|habe mir ihre (website|webseite) angesehen/,
    // digits bounded: \d+ made long digit runs cubic (27 s for 500 kB)
    /quick (\d{1,3}.{0,3}\d{0,3}.?minute )?(call|chat)|\d{1,3}.{0,3}\d{0,3}.?minute (call|chat)|open to a (quick )?(call|chat)|hop on a call|schedule a (call|meeting)/,
    /(\d{1,3}\+? years of experience)|we are a (leading|team of)|our team (of experts|specializes)|we speciali[sz]e in|we (offer|provide|develop|build|design|create) (professional |custom |affordable |high[- ]quality )?(web|mobile|app|software)/,
    /(mobile )?app development|web(site)? (design|development|redesign)|site re-?design|seo (services?|packages?|ranking|audit|proposal|expert)|lead generation|outsourc|web ?sites? (and|&|or) (mobile )?app|(android|ios) (app )?(and|&|or) (android|ios)|(android|ios) apps?\b/,
    // ranking / traffic promises
    /(1st|first) page (of|on|in) google|google('s)? (1st|first) page|rank(ing)? (higher|on google)|top of google/,
    /(more|targeted|increase( your)?) (targeted |organic |website )?(visitors|traffic)/,
    /(may|can|could|shall|should) i (send|share|email) (you )?(a |an |our |the |some |more )?(quote|proposal|pric(e|es|ing)|packages?|audit|samples?|details)/,
    /i can share (a few|some) (simple )?ideas|free (audit|consultation|quote|proposal)|if you(['’]re| are) interested in our (\w{1,40} ){0,3}services?|let me know if you(['’]re| are) interested|would you be (open|interested)/,
    /unverbindliche(s|n)? (angebot|beratung)|kurzes (telefonat|gespraech)|unverbindlich [^.\n]{0,40}(pruefen|ansehen|analysieren|beraten)|kostenlosen? (website-?(check|analyse)|erstgespraech|analyse)/,
    // german: follow-up, "no answer needed", what we do, what your site needs, opt-out by answering "no"
    /(darf|wollte|moechte) ich (noch ?mals?|noch einmal|kurz|hoeflich)(?:[^.\n]|\.(?=\S)){0,60}\bnach(fragen|haken|fassen)/,
    /(genuegt|reicht) (mir |uns )?eine kurze (rueckmeldung|antwort|info)|falls (das|dies) (aktuell |derzeit |momentan )?(kein|nicht) (thema|relevant)/,
    /(unterstuetzen|helfen|begleiten) (unternehmen|firmen|betrieben?|kmus?) (bei|dabei)/,
    /wir arbeiten (\w{1,20} )?mit (unternehmen|kunden|firmen) aus/,
    /(modernisierung|optimierung|ueberarbeitung) (\w{1,20} ){0,3}((\w{1,20}-)?(website|webseite|homepage|webauftritt)s?|von design)|website-(upgrade|relaunch|redesign|optimierung)/,
    /ihre (website|webseite|homepage) (ist oft|wirkt|koennte|laedt|verliert|hat (viel )?potenzial)|wie ihre (website|webseite|homepage)[^.\n]{0,60}(wahrgenommen|abschneidet|gefunden) wird/,
    /antworten\s+sie (mir |uns )?(einfach |bitte |kurz ){0,2}mit [^.\n]{0,8}\b(nein|stop|abmelden|kein interesse)\b/,
    // follow-up bait on an earlier (often invented) mail
    /did you (receive|get|see|have a chance to (read|review|look at)) my (previous |last |earlier )?(e-?mail|message|mail)|my (e-?mail|message) below|following up on my (previous |last |earlier )?(e-?mail|message)|haben sie meine (letzte |vorherige )?(e-?mail|nachricht) erhalten/,
    /(send|share|let us know) (us |me )?(your|the) requirements?|send you (our|a|the) price ?list|reference (site|website)|(discuss|understand|based on) your (ideas?|requirements?|project)|share (a few|some|your) (more )?(project )?details/,
    /estimated (budget|pric(e|ing)|costs?)|budget (and|&|or) (timeline|deadline)/,
    // who we are / what your site needs / how to reach you
    /\b[a-z]{3,15}-based [^.\n]{0,40}(company|agency|firm|team)\b|offshore (team|development|company)|team of \d{1,4}\+? (\w{1,40} )?(professionals|developers|experts|designers|engineers|specialists)/,
    /(redesign|revamp|upgrade|modernize|rebuild)(\/\w{1,15}| or \w{1,15})? your (existing |current |old |outdated )?(web ?site|site|online presence)|(planning|need|want) (a |to create a )(new )?(company )?website( upgrade| redesign|\?)|your (current )?(web ?site|site) (looks|is|seems) (outdated|old)/,
    /(reply|respond|get back|share|send)[^.\n]{0,25}\byour (whatsapp|phone|contact|mobile)( number)?\b/,
    /share (some |a few |our |my )?(relevant |recent |previous )?(examples|portfolio|work samples|case studies|pricing)/
]

// dating / affair portals (umlaut folded), one entry per kind of phrase
const ADULT_DATING = [
    /\bfremdgehen|seitenspr(ung|uenge)|\baffaeren?\b|cheating (wife|wives|housewives)|extramarital|secret affair/,
    /\bflirt(en|e|s|ing|chat|portal|partner)?\b/,
    /\bdating\b|singles? (in|aus) (deiner|ihrer) (naehe|region|stadt|umgebung)|(local|lonely|hot) singles|singles (near|around) you/,
    /(diskret|anonym)\w{0,2} (und|&|u\.) (diskret|anonym)|discreet(ly)? (and|&) (anonymous|private)|anonymous(ly)? (and|&) discreet/,
    /\bheisse[nrs]? (tage|naechte?|stunden|dates?|flirts?|frauen|maenner|kontakte|treffen|abenteuer|girls)|\bhot (girls|women|wives|dates?|nights?|babes)|prickelnde \w+/,
    /sex-?(kontakte?|treffen|dates?|partner|abenteuer|chat)|erotik-?(kontakte?|treffen|chat|portal)|erotische (treffen|kontakte|abenteuer)|casual (sex|dating)|one-?night-?stand|\bhook-?ups?\b|milfs?\b/
]

// "a company wants to register your name as .cn domain and internet keyword" (sells overpriced domains)
const DOMAIN_SCAM = [
    /(are not|aren['’]?t) (the )?(ceo|person in charge|right person)|forward (this|it)( \w{1,10})? to your (ceo|boss|manager|company)|dear (ceo|president|manager)\b/,
    /domain (name )?(registration|registry|registrar)[^.\n]{0,40}\b(cent(er|re)|organi[sz]ation|authority|department|service)|(network|internet) (service|solution) (company|provider|center) (in|which)/,
    /(internet|network|chinese) (keywords?|brand( name)?)\b/,
    /(?:\b[a-z0-9-]{1,63}\.(?:cn|asia|hk|tw|com\.cn|net\.cn|org\.cn|com\.hk|com\.tw)\b[^a-z0-9]{1,10}(?:and )?){2}/,
    /conflicts? with your (business|company|brand|trade ?mark|name)|(similar to|same as|identical to|involves?) your (business|company|brand|trade ?mark)/,
    /(distributor|partner|subsidiary|branch|reseller|agent|supplier)s?[^.\n]{0,20} in (china|asia)\b/
]

// "i hacked your device and filmed you, pay in bitcoin" (umlaut folded), one entry per kind of phrase
const SEXTORTION = [
    /unbefugten zugriff|zugriff auf (alle )?(ihre?|deine?) (geraete?|e-?mail|computer|webcam|kamera|betriebssystem)|kontrolle ueber (ihre?|deine?) (geraete?|computer|system)|access to (all )?your (devices?|computer|e-?mail|webcam|camera|operating system)|(hacked|infected|compromised) your (devices?|computer|account|system)|control (of|over) your (devices?|computer|system)/,
    /(trojaner|virus|malware|spyware|keylogger)\b[^\n]{0,80}(installier|unsichtbar|treiberbasiert|installed|undetect|invisible|driver)|install(iert|ed)[^\n]{0,40}(trojan|virus|malware|spyware|keylogger)/,
    /erwachsenen-?(web)?seiten|\bporno|adult (content )?(web ?)?sites?|masturb|selbstbefriedig/,
    /sie (dabei |heimlich )?(gefilmt|aufgezeichnet)|(filmed|recorded) you\b|video (of|with) you\b|(webcam|kamera|camera)[^\n]{0,60}(aufgezeichnet|gefilmt|recorded)/,
    /(videos?|aufnahmen?|footage|recordings?)[^\n]{0,60}\b(freunde|familie|kollegen|kontakte|friends|family|contacts|colleagues|relatives)/,
    /(euro?|€|\$|usd|dollars?|chf|franken)\s(in|worth of|per|via) (bitcoins?|btc)\b|(bitcoin|btc)[- ]?(wallet|adresse|address)/,
    /kontaktieren sie (keine|nicht)[^\n]{0,40}(behoerden|polizei)|(do not|don['’]t) (contact|call|go to|inform) the (police|authorities)|(sie haben|you have) (genau |exactly |only )?\d{1,3} (stunden|hours)/
]

// potency products (umlaut folded), one entry per kind of phrase
const POTENCY = [
    /\bmale (confidence|wellness|enhancement|vitality|virility|potency)|\bmen'?s (vitality|virility)|manneskraft|maennliche (potenz|vitalitaet|staerke)/,
    /erectile|erektion|\bimpoten[zct]/,
    /viagra|\bcialis\b|sildenafil|tadalafil|levitra|kamagra|potenz(mittel|pille)/
]

// invented buyers asking for a catalogue / price list (start of order fraud or malware mails)
const TRADE_BAIT = [
    /(request|copy of|receive|need) .{0,25}(catalog(ue)?|price ?list|product list)\b/,
    /(send|share|forward) (?:(?:me|us|the|your|a|latest|product|full|complete) ){1,4}(catalog(ue)?|price ?list|product list)\b/,
    /interested in (exploring |purchasing |buying |importing |ordering )?(some of )?your (products?|offerings?|goods|items)/,
    /(prompt|urgent|swift) (response|reply)/,
    /greetings? (dear|of the day)|dear (sir ?\/ ?madam|sir or madam|sales (team|manager)|supplier)|good day (sir|dear)/,
    /company (profile|preview)|(new|long[- ]term|lasting) business relationship/
]
// "Contact: +442012345678": digits in order without separators, nobody has that number
const FAKE_PHONE = /(?:tel|phone|contact|mobile|whatsapp|telefon|fon|mobil)\b[^\d\n]{0,12}\d{0,5}1234567\d{0,3}\b/

// weight loss products (umlaut folded). The topic alone is fine (gyms, health insurances)
const DIET_TOPIC = /gewichts(management|verlust|reduktion|abnahme)|gewicht (verlieren|reduzieren)|\babnehm(en|kur|trick|spritze|pille)|fett(verbrennung|verbrenner|weg)|bauchfett|(kilos?|pfunde) (verlieren|verloren|purzeln|abnehmen)|weight[- ](loss|management)|\blos(e|ing) (weight|\d+ (pounds|lbs|kg))|(burn|melt)(s|ing)? (away )?(belly )?fat|fat[- ](burn|loss|melt)|belly fat|stoffwechsel (ankurbeln|anregen|booster)|metabolism/
const DIET_LURE = [
    /(morgen|abend|nacht)[- ]?(routine|ritual|trick)|(morning|bedtime|evening|night(ly)?|\d{1,3}[- ]second) (routine|ritual|trick|hack)/,
    /(salz|gelatine|eis|kaffee|zitronen|essig|salt|gelatin|ice|coffee|lemon|vinegar|water)[- ]?(trick|hack|ritual)|hausmittel/,
    /video (jetzt )?(ansehen|anschauen|starten)|videovorstellung|videopraesentation|watch (the|this) (free |short )?(video|presentation)/,
    /gumm(y|ies)\b|\bketo\b|nahrungsergaenzung|dietary supplement|ozempic|\bglp-?1\b/
]
const AFFILIATE = /(vermittler|affiliate|partner)\b.{0,40}(verguetung|provision|commission|compensation)|(verguetung|provision|commission|compensation).{0,60}(ueber|through|via|using) (den|diesen|unseren|einen|the|this|our|these) links?|kauf(en|s|t)? (sie )?ueber (den|diesen|unseren|einen) link/

// marketing hype / fomo (umlaut folded)
const HYPE = [
    /gab es (so )?noch nie|einmalige (chance|gelegenheit)|nur (noch )?fuer kurze zeit|solange (der )?vorrat/,
    /fast (umsonst|geschenkt|gratis)|(komplett|voellig|nahezu) kostenlos|zum nulltarif|doppelt kassieren/,
    /verschenkt bares geld|laesst geld liegen|wer (jetzt nicht|spaeter kommt|wartet)|bares geld/,
    /(foerdertoepfe|foerderung|angebot)\w{0,30} .{0,30}(auslaufen|enden|begrenzt)|niemand weiss, was/,
    /kostenlos\s*[·|•-]\s*unverbindlich|unverbindlich\s*[·|•-]\s*kostenlos|in nur \d+ minuten|dauert (nur )?(drei|zwei|\d+) minuten/,
    /das ist kein tippfehler|wir sagen es direkt|klartext fuer/
]
// call to action of sales mails and the opt-out every serious newsletter has (umlaut folded)
const SALES_CTA = /\bjetzt\s.{0,40}?\b(holen|sichern|bestellen|kaufen|zugreifen|testen|shoppen|anfordern)\b|\b(buy|order|shop|claim|get yours|grab yours) (now|today)\b/
const UNSUBSCRIBE = /unsubscribe|opt-?out|abmelden|abbestellen|austragen|desinscri|se desabonner|disiscri/
const ENERGY_TOPIC = /(solaranlage|photovoltaik|pv-anlage|solarstrom|waermepumpe|heizungstausch|neue heizung|stromspeicher)/
const ENERGY_PROMISE = /(foerderung|zuschuss|steuerfrei|ohne mehrwertsteuer|kostenlos|nulltarif|geschenkt|umsonst|stromkosten (gegen )?null)/

const SCAM_TITLE = /\b(former )?(minister|prince|princess|sheikh|ambassador|diplomat|barrister|colonel|bank (manager|director)|director of (the )?(bank|finance|operations)|chief executive|ceo of|widow of)\b/i
const PERSONAL_DATA = [
    /full name|vollstaendiger name|vor- und nachname/, /date of birth|geburtsdatum/, /(mobile|phone|cell|telephone) (number|no)|whatsapp|telefonnummer|handynummer/,
    /occupation|beruf\b/, /bank (account|details|name)|bankverbindung|iban|kontonummer/, /passport|id card|identity card|ausweis|reisepass/,
    /home address|residential address|wohnadresse|postadresse/, /\bage\b|marital status|zivilstand/, /country.{0,10}city|nationality|nationalitaet/
]

// registered agent / virtual mailbox addresses used as footer by bulk spammers (umlaut folded lower case)
const VIRTUAL_OFFICE = /(8 the green\b|dover,? de,? 19901|1309 coffeen ave|sheridan,? wy,? 82801|30 n\.? gould st|2093 philadelphia pike|1621 central ave,? cheyenne|5900 balcones dr|3 germay dr|251 little falls dr|16192 coastal hwy|lewes,? de,? 19958|1007 n\.? orange st|99 wall st(reet)?,? (suite|#)\s?\d)/

// trading / investment scams (umlaut folded)
// \d{3} instead of \d{3,}: matches the same mails, but stays linear for long runs of digits
const INVEST_SCAM = /(ki-?handels(tool|plattform|software|bot)|ki-?trading|ai[- ]trading|trading[- ]?(bot|tool|software)|krypto-?(handels?plattform|investment|gewinn)|passive[sn]? einkommen|bitcoin (code|era|profit|revolution|evolution|prime)|quantum ai|immediate (edge|connect|fortune|momentum)|(\d{3}|tausende?) (euro|franken|chf) (am|pro) tag)/
const GENERIC_LOCAL_PARTS = ['info', 'office', 'kontakt', 'contact', 'admin', 'mail', 'support', 'sales', 'hello', 'team', 'verwaltung', 'buchhaltung', 'empfang', 'post', 'service', 'webmaster']

// subscription / payment phishing (umlaut folded)
const PAYMENT_PROBLEM = /(zahlung(smethode)?.{0,40}(nicht (bestaetigt|verarbeitet|durchgefuehrt|akzeptiert|erfolgt|eingegangen)|noch offen|ausstehend|fehlgeschlagen|abgelehnt)|zahlungsmethode konnte nicht|zahlung (ist )?ueberfaellig|(verlaengerung|abonnement).{0,60}problem|payment (method )?(failed|declined|overdue|could not be (processed|confirmed|verified))|(subscription|renewal).{0,40}(failed|problem|declined))/
const PAYMENT_UPDATE = /((zahlungs(methode|informationen|daten|mittel)|kreditkarte).{0,20}(aktualisieren|bestaetigen|hinterlegen)|(aktualisieren|bestaetigen) sie (jetzt )?ihre (zahlungs\w{1,30}|kreditkarte)|update (your )?(payment|billing|card)( method| details| information)?|add a (new )?(payment method|card)|check your (card|payment) details|pay (the |your )?invoice)/

// "Ihre Domain example.ch laeuft ab", "your domain name example.ch will expire" (umlaut folded, tags allowed around the domain)
const DOMAIN_EXPIRY = /\bdomain(?:s|name| name)?\b(?:<[^<>]{0,200}>|[^a-z0-9<]){1,6}((?:[a-z0-9-]{1,63}\.){1,3}[a-z]{2,24})\b[^\n]{0,100}?(?:laeuft\b[^\n]{0,40}\bab\b|ablaufen|abgelaufen|verlaenger|erneuer|expir|renew)/g

// mailbox / webmail credential phishing (applied to umlaut folded lower case text)
const MAILBOX_LURE = [
    /(mail(box)?|storage|disk) (storage )?quota|quota .{0,30}(limit|exceed|full)|mailbox (is )?full|speicherplatz|postfach (ist )?voll/,
    /re-?validate|re-?verify|re-?activate|revalidier|bestaetig\w{0,30} sie ihr(e|en)? (postfach|konto|e-?mail)/,
    /\bcpanel\b|\bwebmail\b|\broundcube\b|\bzimbra\b|\bplesk\b/,
    /ssl\/?tls|certificate (expir|renew)|zertifikat (laeuft|ablauf)/,
    /(resolve|restore|upgrade|increase|unlock|release) (your |the )?(mailbox|account|storage|quota|pending (mail|message)s?)|held (mail|message)s?|pending (mail|message)s?/,
    /(email|mail|account) (will be |has been |is )?(deactivated|suspended|blocked|closed|deleted)|prevent (data|mail) loss|ask your (system )?administrator/,
    /confirm (your )?(account|e-?mail|mailbox|ownership|password)|confirm (below )?to (continue|keep)|(continue|keep) using[^.\n]{0,30}(service|mailbox|account|password)|keep (my |your |the )?(current |same )?password/,
    /mail client (configuration|settings)|(mail|imap|smtp) server (settings|configuration|update)|passwor[dt] (expir|laeuft|ist abgelaufen)|passwor[dt][^.\n]{0,30}(expires|laeuft)[^.\n]{0,20}(today|heute|ab\b)/
]

// second level label that looks machine generated (ni03hfph, x7k2qz9): >= 2 digits mixed with letters
// that are unpronounceable (no vowel at all or >= 4 consonants in a row). Pure words are never flagged
// (german has long consonant runs: "rechtschreibung"), neither are "b2b4you", "mail365app", "ch24news"
const looksRandomLabel = (label) => {
    if (!label || label.length < 5 || label.length > 30 || label.includes('-') || label.startsWith('xn--')) return false
    const digits = (label.match(/\d/g) || []).length
    const letters = label.replace(/[^a-z]/g, '')
    // letters only (hnzfqc, yxdnsy, xtgxi): short, mostly consonant pairs and two rare letters (q, x, z, j; or one plus two y).
    // Not flagged: abbreviations ("srgssr", "npmjs", "cdnjs"), "schwyz", words with enough vowels ("fxstreet")
    if (digits === 0 && label.length <= 8) {
        const bigrams = label.length - 1
        let cc = 0
        for (let i = 0; i < bigrams; i++) if (!/[aeiouy]/.test(label[i]) && !/[aeiouy]/.test(label[i + 1])) cc++
        const rare = (label.match(/[qxzj]/g) || []).length
        return cc / bigrams >= 0.6 && (rare >= 2 || (rare === 1 && (label.match(/y/g) || []).length >= 2))
    }
    if (label.length < 6 || digits < 2 || letters.length < 3 || !/[a-z]\d+[a-z]/.test(label)) return false
    const consonantRun = Math.max(0, ...(label.match(/[bcdfghjklmnpqrstvwxz]+/g) || []).map(x => x.length))
    return !/[aeiouy]/.test(letters) || consonantRun >= 4
}
// "LXDQIEj", "PkIjhYo9j": letters (+ digits), >= 3 upper case, some lower case, but no CamelCase / acronym+word (SBBnews, HansMuster)
const looksRandomMixedCase = (x) => {
    if (!/^[A-Za-z][A-Za-z0-9]{4,19}$/.test(x) || !/[a-z]/.test(x) || (x.match(/[A-Z]/g) || []).length < 3) return false
    const letters = x.replace(/\d+/g, '')
    return !/^([A-Z]{1,4}[a-z]{2,})+$/.test(letters) && !/^[a-z]{2,}([A-Z]{1,4}[a-z]{2,})*[A-Z]{0,4}$/.test(letters)
}

const secondLevelLabel = (host) => {
    const labels = host.split('.')
    // co.uk, com.au, ...
    if (labels.length >= 3 && /^(co|com|net|org|gov|ac)$/.test(labels[labels.length - 2])) return labels[labels.length - 3]
    return labels[labels.length - 2]
}

// names that differ by a single edit (insert, delete, replace), long ones (>= 12 letters) by up to two:
// "swisscom" / "swisslog" are two companies, "enerpathindustrials" / "enerpatindustrial" are not
const isNearlyEqual = (a, b) => {
    const max = Math.min(a.length, b.length) >= 12 ? 2 : 1
    if (a === b || Math.abs(a.length - b.length) > max) return false
    let prev = Array.from({length: b.length + 1}, (_, i) => i)
    for (let i = 1; i <= a.length; i++) {
        const row = [i]
        for (let j = 1; j <= b.length; j++) {
            row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
        }
        if (Math.min(...row) > max) return false
        prev = row
    }
    return prev[b.length] <= max
}

// invisible characters: zero width space/joiners, lrm/rlm, word joiner, invisible operators, BOM, soft hyphen, cgj
export const INVISIBLE_CHARS = /[\u00AD\u034F\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g
const COMMON_TLDS = 'ch|li|de|at|fr|it|com|net|org|eu|info|swiss'
// "www.\u200Bexample" or "example\u200B.ch" (not counted by INVISIBLE_IN_WORD: there is a dot next to the character)
const INVISIBLE_IN_DOMAIN = new RegExp(`\\bwww\\.${INVISIBLE_CHARS.source}|[a-z0-9]${INVISIBLE_CHARS.source}{1,5}\\.(?:${COMMON_TLDS})\\b`, 'i')
const INVISIBLE_IN_WORD = /[\p{L}\p{N}][\u00AD\u034F\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]+(?=[\p{L}\p{N}])/gu

// cyrillic letters that look like latin ones, only replaced in words that contain both scripts (real russian text stays as it is)
const HOMOGLYPHS = Object.fromEntries([...'аеорсухіјѕһԁԛԝӏАВЕКМНОРСТХІЈЅ'].map((c, i) => [c, 'aeopcyxijshdqwlABEKMHOPCTXIJS'[i]]))
const CYRILLIC = /[\u0400-\u052f]/
const CYRILLIC_OR_LATIN_WORD = /[a-z\u00c0-\u024f\u0400-\u052f]+/gi
const foldHomoglyphs = (t, onHit) => t && CYRILLIC.test(t) ? t.replace(CYRILLIC_OR_LATIN_WORD, x => {
    if (!CYRILLIC.test(x) || !/[a-z]/i.test(x)) return x
    onHit?.()
    return x.replace(/[\u0400-\u052f]/g, c => HOMOGLYPHS[c] || c)
}) : t

// embedded images (data:image/jpeg;base64,...) without their content: a big one fills the whole scan limit (maxBodyScan)
// and hides everything behind it. Short keywords can also occur in base64 by chance
const INLINE_DATA = /(data:(?:image|font|audio|video)\/[a-z0-9.+-]{1,60};base64,)[a-z0-9+/=\r\n]{200,}/gi
const removeInlineData = (t) => t && t.includes(';base64,') ? t.replace(INLINE_DATA, '$1') : t

// (also repairs lower case text that was utf-8 encoded twice: "schã¶n")
const foldUmlauts = (t) => t.replace(/ã[¤¶¼\u009fÿ]/g, x => ({'¤': 'ae', '¶': 'oe', '¼': 'ue'})[x[1]] || 'ss')
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')

// mail headers are ascii only. Umlauts are folded ("glueckwunsch") instead of using encoded words
// (=?UTF-8?Q?gl=C3=BCckwunsch?=), so the header stays readable in the source view
export const toHeaderText = (t) => foldUmlauts(String(t ?? '').normalize('NFC').replace(/[ÄÖÜ]/g, x => x.toLowerCase()))
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').replace(/[^\x20-\x7e]+/g, '?')


// domain shown in a link text. Without "@", "://" or "www." in front, a longer ending has to be a known tld,
// otherwise texts like "St.Gallen" count as domain (see isShownDomain). The lookahead skips the local part of
// a mail address ("max.muster@...")
const SHOWN_DOMAIN = /(@|:\/\/|www\.)?([a-z0-9._-]{1,253}\.([a-z]{2,24}))(?![a-z@])/i
const LONG_TLDS = new Set(['com', 'net', 'org', 'info', 'swiss', 'biz', 'name', 'edu', 'gov', 'int', 'mobi', 'pro', 'app', 'dev',
    'shop', 'online', 'site', 'website', 'tech', 'cloud', 'email', 'blog', 'page', 'link', 'digital', 'agency', 'group',
    'world', 'global', 'company', 'services', 'solutions', 'network', 'systems', 'software', 'zone', 'space', 'club', 'news',
    'media', 'one', 'bank', 'finance', 'money', 'health', 'care', 'travel', 'jobs', 'events', 'zuerich', 'berlin'])
const isShownDomain = ([, explicit, , tld], suspiciousTlds) => {
    tld = tld.toLowerCase()
    return !!explicit || tld.length === 2 || LONG_TLDS.has(tld) || suspiciousTlds.includes(tld)
}

// domain of mail addresses in a text. Starts at the "@" (lookbehind for one local part char) instead of
// trying a 64 char local part at every position: much faster on long texts, same domains
const MAIL_DOMAIN = /(?<=[a-z0-9._%+-])@([a-z0-9.-]{1,253}\.[a-z]{2,24})/gi

// domain the mail claims to come from: "© example.ch", <title>Update · example.ch</title> (lower case text).
// Only common tlds, otherwise file names or "st.gallen" would count
const CLAIMED_DOMAIN = new RegExp(`(?:©|&copy;|\\(c\\)|copyright|<title[^>]{0,200}>[^<]{0,200}?)[\\s\\d–—-]{0,20}\\b((?:[a-z0-9-]{1,63}\\.){1,3}(?:${COMMON_TLDS}))\\b(?!\\.[a-z])`, 'g')

// signatures like "Apple Support Team", "Ihr PayPal-Team": only look at the 40 chars before each "team"/"support"
const SIGNATURE_END = /(team|support)\b/g
const SIGNATURE = /([a-z0-9äöü][a-z0-9äöü .-]{1,30}?)[ -](support |service |security |billing |kunden)?(team|support)$/
const signatureClaims = (lowerText) => {
    const claims = []
    let lastEnd = 0
    for (const m of lowerText.matchAll(SIGNATURE_END)) {
        const end = m.index + m[0].length
        const sig = lowerText.slice(Math.max(lastEnd, m.index - 40), end).match(SIGNATURE)
        if (sig) {
            claims.push(sig[1])
            lastEnd = end
        }
    }
    return claims
}

// first match of every pattern of a phrase list that occurs in the text
const phraseHits = (list, text) => list.map(re => (text.match(re) || [])[0]).filter(Boolean)

const escapeRe = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// [brand, domain fragments, word regex] per brands object, compiled once (not per mail and loop)
const brandCache = new WeakMap()
const brandList = (brands) => {
    let list = brandCache.get(brands)
    if (!list) {
        list = Object.entries(brands).map(([brand, frags]) => [brand, frags, new RegExp(`(^|[^a-z0-9äöü])${escapeRe(brand)}($|[^a-z0-9äöü])`)])
        brandCache.set(brands, list)
    }
    return list
}
const termsRegex = (terms) => new RegExp(`(^|[^a-zäöü])(${terms.map(escapeRe).join('|')})($|[^a-zäöü])`, 'i')

// like extractAddress but keeps the case (for local part analysis)
const extractAddressRaw = (sender) => {
    if (!sender) return null
    const m = sender.match(/<([^>]+)>/) || sender.match(/([a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,24})/i)
    return m ? m[1].trim() : sender.trim()
}

const extractAddress = (sender) => {
    if (!sender) return null
    const m = sender.match(/<([^>]+)>/) || sender.match(/([a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,24})/i)
    return m ? m[1].trim().toLowerCase() : sender.trim().toLowerCase()
}

/**
 * Structure based checks (attachments, links, sender vs. content).
 * Complements the keyword list, scores are added to the keyword score.
 */
export const structuralScore = ({text = '', sender, html, attachments, messageId, subject, inReplyTo, references, plainText, recipients, envelopeTo, ownServer, date, rawMime, now = Date.now()}, options = {}) => {
    const w = {...DEFAULT_STRUCTURAL, ...options}
    // hard cap so huge mails can't stall the smtp process
    text = text.slice(0, w.maxBodyScan)
    // invisible characters inside words (newsletter preheaders use them between words only, which is not counted)
    const invisibleHits = (String(subject || '').match(INVISIBLE_IN_WORD) || []).length + (text.match(INVISIBLE_IN_WORD) || []).length
    const invisibleDomain = INVISIBLE_IN_DOMAIN.test(text)
    text = text.replace(INVISIBLE_CHARS, '')
    if (subject) subject = String(subject).replace(INVISIBLE_CHARS, '')
    let mixedWords = 0
    text = foldHomoglyphs(text, () => mixedWords++)
    subject = foldHomoglyphs(subject)
    sender = foldHomoglyphs(sender)
    if (html) html = html.slice(0, w.maxBodyScan)
    let score = 0
    const reasons = []
    const add = (s, r) => {
        score += s
        reasons.push(r)
    }
    if (invisibleHits >= 3) add(w.invisibleChars, `${invisibleHits} invisible characters inside words`)
    if (invisibleDomain) add(w.invisibleDomain, 'invisible characters inside a domain name')
    if (mixedWords >= 3) add(w.mixedScript, `${mixedWords} words mix latin and cyrillic letters`)
    const lowerText = text.toLowerCase()
    const foldedText = foldUmlauts(lowerText)
    const hasThreadRef = !!inReplyTo || !!(references && references.length)
    // header block, folded lines joined
    const head = rawMime ? rawMime.slice(0, rawMime.search(/\r?\n\r?\n/) + 1 || rawMime.length).replace(/\r?\n[ \t]+/g, ' ') : ''
    const headerFrom = (head.match(/^from:\s*([^\r\n]{1,500})/im) || [])[1]
    const isReply = !!subject && /^\s*(re|aw|antw|sv|rif)\s*(\[\d+\])?\s*:/i.test(subject)
    const isForward = !!subject && /^\s*(fwd?|wg|tr|i|rv)\s*:/i.test(subject)

    const senderDomain = ((extractAddress(sender) || '').split('@')[1] || '')
    const isInvoiceMail = INVOICE.test(lowerText)
    const realAttachments = (attachments || []).filter(a => !(a.contentDisposition === 'inline' && /^image\//i.test(a.contentType || '')))
    if (isInvoiceMail && realAttachments.length === 0 && ANNOUNCED_ATTACHMENT.test(foldedText)) {
        add(w.missingAttachment, 'invoice announces an attachment that is missing')
    }

    for (const a of (attachments || [])) {
        const filename = a.filename || ''
        const contentType = a.contentType || ''

        // pdf: active content and links to foreign domains (pdf annotations are usually uncompressed)
        if ((/pdf/i.test(contentType) || /\.pdf$/i.test(filename)) && a.content && a.content.toString) {
            const pdf = a.content.toString('latin1', 0, w.maxAttachmentScan)
            if (/\/(JavaScript|JS|Launch)\b/.test(pdf)) add(w.pdfActiveContent, `active content in pdf "${filename}"`)
            if (isInvoiceMail && senderDomain) {
                const hosts = [...pdf.matchAll(/\/URI\s{0,5}\(\s{0,5}https?:\/\/([^/)\s:]{1,253})/g)].map(m => m[1].toLowerCase().replace(/^www\./, ''))
                const foreign = hosts.find(h => !rootDomainsRelated(h, senderDomain) && !w.trackingDomains.some(d => h === d || h.endsWith('.' + d)))
                if (foreign) add(w.pdfForeignLink, `invoice pdf links to "${foreign}"`)
                const bad = hosts.find(h => w.suspiciousTlds.includes(h.split('.').pop()))
                if (bad) add(w.suspiciousTld, `pdf links to suspicious tld "${bad}"`)
            }
            continue
        }

        if (!(RISKY_EXT.test(filename) || RISKY_TYPE.test(contentType))) continue

        // inline svg logos (cid) in signatures are fine; html is never exempt
        if (/^image\/svg/i.test(contentType) && a.contentDisposition === 'inline' && a.cid) continue

        const isInvoice = INVOICE.test(lowerText) || INVOICE.test(filename)
        add(isInvoice ? w.riskyAttachmentInvoice : w.riskyAttachment, `risky attachment "${filename}"${isInvoice ? ' (invoice)' : ''}`)

        let content = a.content
        if (content && content.toString && !/pdf/i.test(contentType) && !/\.pdf$/i.test(filename)) {
            content = content.toString('utf8', 0, w.maxAttachmentScan)
            if (SCRIPT_IN_ATTACHMENT.test(content)) {
                add(w.scriptInAttachment, `script in attachment "${filename}"`)
            }
        }
    }

    // real target of a cloaked redirect link (checked for suspicious tld below)
    let cloakTarget = null
    // the mail has links, but none to the sender's own domain or a known tracking service
    let allLinksForeign = false
    // own domain as sender, foreign links and a second phishing sign. Links alone are normal for printers, nas and web forms
    let selfDomainPhish = false
    if (html) {
        // visible text looks like mail/domain but href points elsewhere
        for (const m of html.matchAll(/<a\s[^>]{0,1000}?href\s*=\s*["'](https?:\/\/+([^/"'?#:]{1,253})[^"']{0,2048})["'][^>]{0,1000}>([\s\S]{0,2000}?)<\/a>/gi)) {
            const host = m[2].toLowerCase().replace(/^www\./, '')
            // resolve click-tracking redirects to the real destination
            const target = unwrapTrackingHost(m[1], w.trackingDomains) || host
            const shown = m[3].replace(/<[^>]+>/g, '').match(SHOWN_DOMAIN)
            if (shown && !FILE_EXT.test(shown[2]) && isShownDomain(shown, w.suspiciousTlds)) {
                const shownDomain = shown[2].toLowerCase().replace(/^www\./, '')
                if (!rootDomainsRelated(shownDomain, host) && !rootDomainsRelated(shownDomain, target)) {
                    add(w.linkMismatch, `link text "${shownDomain}" points to "${target}"${target !== host ? ` (via ${host})` : ''}`)
                    break
                }
            }
        }

        // redirect cloaking: unknown host carrying another url, e.g. https://evil.com/?https://www.zefix.ch
        for (const m of html.matchAll(/<a\s[^>]{0,1000}?href\s*=\s*["']?(https?:\/\/[^"'\s>]{1,2048})/gi)) {
            const host = (m[1].match(/^https?:\/\/+([^/"'?#:]+)/i) || [])[1]?.toLowerCase().replace(/^www\./, '')
            const inner = embeddedHost(m[1])
            if (host && inner && !rootDomainsRelated(host, inner) &&
                !w.trackingDomains.some(d => host === d || host.endsWith('.' + d))) {
                add(w.redirectCloak, `link "${host}" disguised as "${inner}"`)
                cloakTarget = inner
                break
            }
        }

        if (/(<br\s{0,5}\/?>\s{0,10}){20}/i.test(html)) add(w.brFiller, 'br filler')
        if ((html.match(/<html[\s>]/gi) || []).length >= 2) add(w.nestedHtml, 'nested html documents')

        const declared = (html.match(/charset\s{0,3}=\s{0,3}["']?([a-z0-9_-]{1,30})/i) || [])[1]?.toLowerCase()
        if (declared && /^(windows-1251|koi8-[ru]|iso-8859-5|gb2312|gbk|big5|shift_jis|euc-kr)$/.test(declared)) {
            const nonLatin = /^(windows-1251|koi8-[ru]|iso-8859-5)$/.test(declared) ? /[\u0400-\u04ff]/ : /[\u3000-\u9fff\uac00-\ud7af]/
            if (!nonLatin.test(text)) {
                add(w.charsetMismatch, `declared charset "${declared}" doesn't match content`)
                if (/[äöüß]/i.test(text)) add(w.charsetUmlauts, `german text in charset "${declared}"`)
            }
        }

        const fillers = html.match(/<p[^>]{0,500}>\s{0,50}(<span[^>]{0,500}>)?\s{0,50}(&nbsp;| )\s{0,50}(<\/span>)?\s{0,50}<\/p>/gi)
        if (fillers && fillers.length > 5) add(w.fillerParagraphs, 'filler paragraphs')
    }

    if (sender) {
        const fromDomain = (sender.match(/@([a-z0-9.-]{1,253}\.[a-z]{2,24})/i) || [])[1]
        const bodyDomains = [...(text + ' ' + (html || '')).matchAll(MAIL_DOMAIN)].map(x => x[1].toLowerCase())
        if (fromDomain && bodyDomains.length > 0 && !bodyDomains.some(d => rootDomainsRelated(d, fromDomain.toLowerCase()))) {
            add(w.senderNotInBody, `sender domain "${fromDomain.toLowerCase()}" not in body`)
        }
    }
    const fromAddress = extractAddress(sender) || ''
    const fromDomainLc = fromAddress.split('@').pop()
    const isOfficial = fromDomainLc && w.officialDomains.some(d => fromDomainLc === d || fromDomainLc.endsWith('.' + d))
    // received without authentication (smtp receive branch) but "from" is our own recipient domain;
    // mails relayed by this server itself (direct transport to its own MX) are excluded, and mailing lists
    // (google groups: "Sender" and "To" are the list, "From" is the author at another domain)
    const isList = /^list-id:/im.test(head)
    const isListRelay = isList && !!headerFrom && !rootDomainsRelated((extractAddress(headerFrom) || '').split('@').pop(), fromDomainLc)
    // the real recipients of the smtp session: "To" of a mailing list is the list itself, which is not our domain
    const deliveredTo = envelopeTo?.length ? envelopeTo : (recipients || [])
    const isSelfDomain = !!fromDomainLc && !isOfficial && !ownServer && !isListRelay &&
        deliveredTo.some(r => String(r || '').toLowerCase().endsWith('@' + fromDomainLc))
    if (isSelfDomain) {
        add(w.selfDomainSender, `sender domain "${fromDomainLc}" equals recipient domain (unauthenticated)`)
    } else if (!ownServer && !isList && envelopeTo?.length && recipients?.length && recipients.every(r => String(r || '').toLowerCase() === fromAddress) &&
        !envelopeTo.some(r => String(r || '').toLowerCase() === fromAddress)) {
        add(w.selfAddressed, 'sender wrote to himself, recipient only in bcc')
    }

    if (sender && !ownServer && !isSelfDomain) {
        const shownAddress = (sender.replace(/<[^>]{0,500}>/, ' ').match(/[a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,253}/i) || [])[0]?.toLowerCase()
        if (shownAddress && shownAddress !== fromAddress && deliveredTo.some(r => String(r || '').toLowerCase() === shownAddress)) {
            add(w.recipientAsSender, `sender name is the recipient "${shownAddress}" but address is "${fromAddress}"`)
        }
    }

    if (sender && !isOfficial && w.authorityTerms?.length) {
        const authRe = termsRegex(w.authorityTerms)
        // display name + local part, e.g. "ehra auskunft ch <ehrakontakt@...>"
        const displayName = sender.replace(/<[^>]{0,500}>/, ' ') + ' ' + fromAddress.split('@')[0]
        const nameHit = displayName.match(authRe) || fromAddress.split('@')[0].match(/(ehra|handelsregister|zefix|estv|admin)/i)
        if (nameHit) {
            add(w.authoritySender, `sender claims authority "${(nameHit[2] || nameHit[1]).toLowerCase()}" from "${fromDomainLc}"`)
        } else {
            const bodyHit = lowerText.match(authRe)
            if (bodyHit) add(w.authorityBody, `authority term "${bodyHit[2]}" from non official sender`)
        }
    }

    // brand impersonation: "ASFINAG Mautservice <service@gmconsulting.gr>"
    if (sender && fromDomainLc && w.brands && !isOfficial) {
        const displayOnly = sender.replace(/<[^>]{0,500}>/, ' ').toLowerCase()
        for (const [brand, frags, brandRe] of brandList(w.brands)) {
            if (!brandRe.test(displayOnly)) continue
            // the real domain is compared here, not "airbnb.unrelated.es"
            if (w.platformBrands.includes(brand) && [...(html || '').matchAll(/<a\s[^>]{0,1000}?href\s*=\s*["']?https?:\/\/+([^/"'?#:\s>]{1,253})/gi)]
                .every(m => secondLevelLabel(m[1].toLowerCase()) === brand)) break
            if (!domainBelongsToBrand(fromDomainLc, brand, frags)) {
                add(w.brandSender, `sender name "${brand}" but domain "${fromDomainLc}"`)
                break
            }
        }
    }

    // "Microsoft 365 Billing <x@office365.com>": brand fits the (unverified) sender domain, but none of the links leads to the brand
    if (sender && fromDomainLc && w.brands && html) {
        const displayOnly = sender.replace(/<[^>]{0,500}>/, ' ').toLowerCase()
        const linkHostsB = [...new Set([...html.matchAll(/<a\s[^>]{0,1000}?href\s*=\s*["']?(https?:\/\/+[^"'\s>]{1,2048})/gi)]
            .map(m => ((m[1].match(/^https?:\/\/+([^/"'?#:]{1,253})/i) || [])[1] || '').toLowerCase().replace(/^www\./, '')).filter(Boolean))]
            .filter(h => !w.trackingDomains.some(d => h === d || h.endsWith('.' + d)))
        for (const [brand, frags, brandRe] of brandList(w.brands)) {
            if (!brandRe.test(displayOnly)) continue
            if (linkHostsB.length > 0 && !linkHostsB.some(h => domainBelongsToBrand(h, brand, frags) || rootDomainsRelated(h, fromDomainLc))) {
                add(w.brandLinksForeign, `sender name "${brand}" but links go to "${linkHostsB[0]}"`)
            }
            break
        }
    }

    let claimedIdentity = false
    // brand claimed in copyright line or page title ("© 1999–2026 PayPal", "<title>Unbekanntes Gerät - PayPal</title>")
    if (fromDomainLc && w.brands && !isOfficial && !reasons.some(r => r.startsWith('sender name'))) {
        const claims = [...lowerText.matchAll(/(?:©|&copy;|\(c\)|copyright)\s{0,5}(?:\d{4}\s{0,3}[-–—]?\s{0,3}\d{0,4})?\s{0,5}([^\n<.,]{2,40})/g)].map(m => m[1])
        const title = ((html || '').match(/<title[^>]{0,200}>([^<]{1,300})<\/title>/i) || [])[1]
        // signature "Apple Support Team", "Ihr PayPal-Team"
        claims.push(...signatureClaims(lowerText))
        if (title) claims.push(...title.toLowerCase().split(/\s[-–—|:]\s/).slice(1))
        const linkHostsC = [...new Set([...(html || '').matchAll(/<a\s[^>]{0,1000}?href\s*=\s*["']?(https?:\/\/+[^"'\s>]{1,2048})/gi)]
            .map(m => ((m[1].match(/^https?:\/\/+([^/"'?#:]{1,253})/i) || [])[1] || '').toLowerCase().replace(/^www\./, '')).filter(Boolean))]
        outerBrand: for (const claim of claims) {
            for (const [brand, frags, brandRe] of brandList(w.brands)) {
                if (!brandRe.test(claim)) continue
                if (!domainBelongsToBrand(fromDomainLc, brand, frags) && !linkHostsC.some(h => domainBelongsToBrand(h, brand, frags))) {
                    add(w.brandBody, `mail claims to be "${brand}" but sender is "${fromDomainLc}"`)
                    if (w.freemailDomains.includes(fromDomainLc)) add(w.freemailBrand, `freemail sender "${fromDomainLc}" claims to be "${brand}"`)
                    claimedIdentity = true
                }
                break outerBrand
            }
        }
    }

    // generic: "Interactive Brokers Client Services <x@mail.tongrentangtea.com>"
    const CORP = /\b(client services?|customer (service|support|care)|kundendienst|kundenservice|support team|service desk|security (team|department|update)|system administrator|benachrichtigung(en)?|notifications?|alerts?|abrechnung(steam)?|billing( team)?|abrechnungsteam|mail (admin|support|team)|account (team|services))\b/i
    claimedIdentity = claimedIdentity || reasons.some(r => r.startsWith('sender name') || r.startsWith('sender claims'))
    if (sender && fromDomainLc && !isOfficial && !claimedIdentity) {
        const displayOnly = sender.replace(/<[^>]{0,500}>/, ' ').replace(/["']/g, '').trim().toLowerCase()
        if (CORP.test(displayOnly)) {
            const name = displayOnly.replace(CORP, ' ').replace(/[^a-z0-9äöü ]/g, ' ').trim()
            const words = name.split(/\s+/).filter(x => x.length >= 4)
            const domainLetters = fromDomainLc.replace(/[^a-z0-9]/g, '')
            if (words.length > 0 && !words.some(x => domainLetters.includes(x)) && !domainLetters.includes(words.join(''))) {
                add(w.genericBrandSender, `sender name "${name}" not in domain "${fromDomainLc}"`)
                claimedIdentity = true
            }
        }
    }

    if (html) {
        const hrefs = [...html.matchAll(/<a\s[^>]{0,1000}?href\s*=\s*["']?([^"'\s>]{0,2048})/gi)].map(m => m[1])
        const hostOf = (u) => ((u.match(/^https?:\/\/+([^/"'?#:]{1,253})/i) || [])[1] || '').toLowerCase().replace(/^www\./, '')

        const shortener = hrefs.map(hostOf).find(h => h && w.shortenerDomains.some(d => h === d || h.endsWith('.' + d)))
        if (shortener) add(w.urlShortener, `link via url shortener "${shortener}"`)
        const webHrefs = hrefs.filter(u => /^https?:/i.test(u))
        const isFreemail = fromDomainLc && w.freemailDomains.includes(fromDomainLc)
        if (shortener && !isFreemail && webHrefs.length > 0 && webHrefs.every(u => {
            const h = hostOf(u)
            return h && w.shortenerDomains.some(d => h === d || h.endsWith('.' + d))
        })) add(w.shortenerOnly, 'all links via url shortener')

        const imgHosts0 = [...html.matchAll(/<img\s[^>]{0,1000}?src\s*=\s*["']?(https?:\/\/[^"'\s>]{1,2048})/gi)].map(m => hostOf(m[1]))
        const freeImg = imgHosts0.find(h => h && w.freeImageHosts.some(d => h === d || h.endsWith('.' + d)))
        if (freeImg && !isFreemail) add(w.freeImageHost, `images from free image host "${freeImg}"`)

        if (hrefs.filter(h => h === '#').length >= 3) add(w.deadLinks, 'dead links (href="#")')

        const linkHosts = [...new Set(hrefs.map(hostOf).filter(Boolean))]
        const badTld = (cloakTarget ? [...linkHosts, cloakTarget] : linkHosts).find(h => w.suspiciousTlds.includes(h.split('.').pop()))
        if (badTld) add(w.suspiciousTld, `link to suspicious tld "${badTld}"`)

        // "go-chatgpt.one", "paypal-secure.xyz": brand name inside a host that doesn't belong to the brand
        // (only brands with explicit domains; for name-only brands every host containing the name counts as the brand)
        if (w.brands && !isOfficial) {
            outerLook: for (const h of (cloakTarget ? [...linkHosts, cloakTarget] : linkHosts)) {
                const label = secondLevelLabel(h) || ''
                for (const [brand, frags] of brandList(w.brands)) {
                    const name = brand.replace(/\s+/g, '')
                    if (name.length < 5 || !frags?.length || !label.includes(name) || domainBelongsToBrand(h, brand, frags)) continue
                    add(w.brandLookalike, `link host "${h}" imitates "${brand}"`)
                    break outerLook
                }
            }
        }

        // works without a list of brands: "Airbnb" <airbnb@articfactory.com> with a link to airbnb.unrelated.es
        // (not if the link host belongs to the service that sends the mail: "Example Jobs" <x@tool.com> -> example.tool.io)
        if (sender && fromDomainLc && !isOfficial && !ownServer) {
            const letters = (x) => x.toLowerCase().replace(/[^a-z0-9]/g, '')
            const display = sender.replace(/<[^>]{0,500}>/, ' ').replace(/\S{1,200}@\S{1,200}/g, ' ').toLowerCase()
            const fromLetters = letters(fromDomainLc), fromLabel = letters(secondLevelLabel(fromDomainLc) || '')
            const nameWords = [...new Set([...(display.match(/[a-z0-9]{4,40}/g) || []).slice(0, 10), letters(display).slice(0, 40)])]
                .filter(x => x.length >= 4 && !GENERIC_NAME.test(x) && !/^\d+$/.test(x) && !fromLetters.includes(x))
            if (nameWords.length) {
                const borrowed = linkHosts.slice(0, 200).find(h => {
                    if (rootDomainsRelated(h, fromDomainLc) || w.trackingDomains.some(d => h === d || h.endsWith('.' + d))) return false
                    const root = secondLevelLabel(h) || '', rootLetters = letters(root)
                    if (!rootLetters || (fromLabel && (rootLetters.includes(fromLabel) || fromLabel.includes(rootLetters)))) return false
                    const sub = h.split('.' + root + '.')[0]
                    return sub !== h && nameWords.some(x => !rootLetters.includes(x) && sub.split('.').some(l => l === x || l.split('-').includes(x)))
                })
                if (borrowed) add(w.nameInForeignHost, `sender name is only a subdomain of "${borrowed}"`)

                const logo = [...html.matchAll(/<img\s([^<>]{1,3000})>/gi)].slice(0, 200).map(m => (m[1].match(/src\s{0,5}=\s{0,5}["']?(https?:[^"'\s]{1,2048})/i) || [])[1])
                    .find(u => u && w.borrowedLogoHosts.some(d => hostOf(u) === d || (hostOf(u) || '').endsWith('.' + d)) && nameWords.some(x => letters(u).includes(x)))
                if (logo) add(w.borrowedLogo, `logo of the sender is loaded from "${hostOf(logo)}"`)
            }
        }

        const freeHost = linkHosts.find(h => w.freeHostDomains.some(d => h === d || h.endsWith('.' + d)))
        if (freeHost) add(w.freeHostLink, `link to free hosting domain "${freeHost}"`)

        // phishing pages hosted in public cloud storage buckets (https://x.storage.googleapis.com/abc.html);
        // only <a href>, images hosted on s3 etc. are normal for newsletters
        const isBucketHost = (h) => w.cloudStorageDomains.some(d => h === d || h.endsWith('.' + d)) &&
            (!h.endsWith('amazonaws.com') || /(^|\.)s3[.-]/.test(h))
        // only web pages (…/page.html, …/index, bucket root), shared pdfs/zips are common between colleagues.
        // Pages without extension: a plain word, no uuid / hash and no signed download (apps store files like that)
        const isForeignBucket = (u) => {
            const h = hostOf(u)
            return h && isBucketHost(h) && (!fromDomainLc || !rootDomainsRelated(h, fromDomainLc))
        }
        const bucketLink = hrefs.find(u => {
            const path = u.replace(/^https?:\/\/+[^/?#]+/i, '').split(/[?#]/)[0]
            return isForeignBucket(u) &&
                (path === '' || path.endsWith('/') || /\.(s?html?|xhtml|php|aspx?|svg)$/i.test(path) ||
                    (/\/[a-z][a-z_-]{1,30}$/i.test(path) && !/[?&](x-amz-|x-goog-|signature|sig|token|expires|alt)/i.test(u)))
        })
        if (bucketLink) add(w.cloudStorageLink, `link to cloud storage page "${hostOf(bucketLink)}"`)
        if (hrefs.some(isForeignBucket)) {
            // tag first, attribute second: stays linear for broken html
            const fakeOptOut = [...html.matchAll(/<a\s([^<>]{1,3000})>([^<]{0,200})/gi)].slice(0, 500)
                .map(([, attrs, label]) => [(attrs.match(/href\s{0,5}=\s{0,5}["']?(https?:[^"'\s]{1,2048})/i) || [])[1], label])
                .find(([u, label]) => u && isForeignBucket(u) && (/\/[^/?#]{0,40}(unsub|opt-?out|abmeld|austrag)/i.test(u.replace(/^https?:\/\/+[^/?#]+/i, '')) || UNSUBSCRIBE.test(label.toLowerCase())))
            if (fakeOptOut) add(w.cloudStorageUnsubscribe, `unsubscribe link to cloud storage "${hostOf(fakeOptOut[0])}"`)
        }

        // machine generated domains in links or images
        const imgHostsAll = [...html.matchAll(/<img\s[^>]{0,1000}?src\s*=\s*["']?(https?:\/\/[^"'\s>]{1,2048})/gi)].map(m => hostOf(m[1]))
        const randomHost = [...new Set([...linkHosts, ...imgHostsAll])].find(h => h && !w.trackingDomains.some(d => h === d || h.endsWith('.' + d)) &&
            !(fromDomainLc && rootDomainsRelated(h, fromDomainLc)) && looksRandomLabel(secondLevelLabel(h)))
        if (randomHost) add(w.randomDomain, `random looking domain "${randomHost}"`)

        allLinksForeign = !!fromDomainLc && linkHosts.length > 0 && linkHosts.every(h => !rootDomainsRelated(h, fromDomainLc) &&
            !w.trackingDomains.some(d => h === d || h.endsWith('.' + d)))

        if (allLinksForeign) {
            // plain, url encoded or base64
            const own = deliveredTo.slice(0, 20).map(r => String(r || '').toLowerCase()).filter(r => r.includes('@'))
            const own64 = own.map(r => Buffer.from(r).toString('base64').replace(/=+$/, ''))
            const prefilled = hrefs.slice(0, 200).find(u => /^https?:/i.test(u) && (own.some(r => u.toLowerCase().replace(/%40/g, '@').includes(r)) || own64.some(r => u.includes(r))))
            if (prefilled) add(w.recipientInLink, `link to "${hostOf(prefilled)}" contains the recipient address`)
            if (isSelfDomain && (prefilled || freeHost)) selfDomainPhish = true
        }

        // payment lure: subscription/payment problem + update payment method, while all links lead away from the sender
        if (allLinksForeign && PAYMENT_PROBLEM.test(foldedText) && PAYMENT_UPDATE.test(foldedText)) {
            add(w.paymentLure, `payment lure with links to "${linkHosts[0]}"`)
        }

        // "your domain expires" with links to a third party. Not if sender and links only differ in the tld (example.com / example.ch)
        if (allLinksForeign && !ownServer && !hasThreadRef && !isForward) {
            const senderName = secondLevelLabel(fromDomainLc)
            if (!linkHosts.some(h => secondLevelLabel(h) === senderName)) {
                const ownDomains = deliveredTo.slice(0, 20).map(r => String(r || '').toLowerCase().split('@')[1]).filter(Boolean)
                const expiring = ownDomains.length && [...foldedText.matchAll(DOMAIN_EXPIRY)].find(m => ownDomains.some(d => rootDomainsRelated(m[1], d)))
                if (expiring) add(w.domainExpiryLure, `domain expiry lure for "${expiring[1]}" with links to "${linkHosts[0]}"`)
            }
            const tokenLink = webHrefs.slice(0, 200).find(u => {
                const id = (hostOf(u).match(/[0-9a-f]{16,64}/) || [])[0]
                return id && u.replace(/^https?:\/\/+[^/?#]+/i, '').toLowerCase().includes(id)
            })
            if (tokenLink) add(w.tokenHost, `link host "${hostOf(tokenLink)}" contains the id of the path`)
        }

        // mailbox lure: generic credential phishing without a brand, all links lead away from the sender
        if (allLinksForeign) {
            // the display name belongs to the lure: "onyou.ch via Cpanel" <support@...>
            const lureHits = phraseHits(MAILBOX_LURE, foldedText + '\n' + foldUmlauts((sender || '').replace(/<[^>]{0,500}>/, ' ').toLowerCase()))
            if (lureHits.length >= 2) add(w.mailboxLure, `mailbox lure (${lureHits.slice(0, 3).join(', ')}) with links to "${linkHosts[0]}"`)
            if (isSelfDomain && lureHits.length >= 2) selfDomainPhish = true
            if (selfDomainPhish) add(w.selfDomainLinks, `own domain as sender but links go to "${linkHosts[0]}"`)
        }

        // IDN under local country tlds (xn--zrich-kva.ch) is normal, elsewhere often a lookalike
        const puny = linkHosts.find(h => h.split('.').some(l => l.startsWith('xn--')) && !w.idnTlds.includes(h.split('.').pop()))
        if (puny) add(w.punycodeLink, `punycode link "${puny}"`)

        // "© metanet.ch" from hofspook.nl with links to a third domain: works for every company, not only the brands above
        // (not for forwarded mails: customers forward phishing to ask about it)
        if (allLinksForeign && !isOfficial && !ownServer && !hasThreadRef && !isForward) {
            for (const [, claimed] of lowerText.matchAll(CLAIMED_DOMAIN)) {
                const label = secondLevelLabel(claimed)
                // the company may use several domains (example.ch, example-mail.com): compare the name
                if (!label || label.length < 4 || [fromDomainLc, ...linkHosts].some(h => h.includes(label) || rootDomainsRelated(h, claimed))) continue
                add(w.claimedDomain, `mail claims to be "${claimed}" but sender is "${fromDomainLc}" and links go to "${linkHosts[0]}"`)
                // skipped if the name is a known brand and already counted
                if (!claimedIdentity && sender.replace(/<[^>]{0,500}>/, ' ').toLowerCase().replace(/[^a-z0-9]/g, '').includes(label.replace(/-/g, ''))) {
                    add(w.claimedDomainSender, `sender name claims "${label}"`)
                }
                claimedIdentity = true
                break
            }
        }

        // claimed identity, but links lead elsewhere (trackers and well known orgs ignored)
        if (claimedIdentity && fromDomainLc) {
            const foreign = linkHosts.filter(h => !rootDomainsRelated(h, fromDomainLc) &&
                !w.trackingDomains.some(d => h === d || h.endsWith('.' + d)))
            if (foreign.length > 0 && foreign.length === linkHosts.length) {
                add(w.foreignLinks, `links point to "${foreign[0]}" unrelated to sender`)
            }
        }

        // brand images (e.g. swisspass.ch logo) while sender is unrelated
        if (fromDomainLc && !isOfficial && w.brands) {
            const imgHosts = [...new Set([...html.matchAll(/<img\s[^>]{0,1000}?src\s*=\s*["']?(https?:\/\/[^"'\s>]{1,2048})/gi)].map(m => hostOf(m[1])))]
            outer: for (const host of imgHosts) {
                const labels = host.split('.')
                for (const [brand, frags] of brandList(w.brands)) {
                    const list = frags && frags.length ? frags : [brand]
                    const isBrandHost = list.some(f => f.includes('.') ? rootDomainsRelated(host, f) : labels.includes(f.replace(/\s+/g, '')))
                    if (isBrandHost && !domainBelongsToBrand(fromDomainLc, brand, frags)) {
                        add(w.brandImages, `images from "${host}" (${brand}) but sender "${fromDomainLc}"`)
                        break outer
                    }
                }
            }
        }
    }

    const money = foldedText.match(BIG_MONEY)
    if (money) add(w.bigMoney, `big money amount "${money[0].trim()}"`)

    const scamHits = phraseHits(SCAM_PHRASES, foldedText)
    if (scamHits.length >= 2) add(w.scamPhrases, `advance fee phrases (${scamHits.slice(0, 4).join(', ')})`)

    const piiHits = PERSONAL_DATA.filter(re => re.test(foldedText)).length
    if (piiHits >= 3) add(w.personalDataRequest, `asks for personal data (${piiHits} kinds)`)

    if (fromDomainLc) {
        const contactDomains = [...new Set([...lowerText.matchAll(MAIL_DOMAIN)].map(x => x[1]))]
            .filter(d => !rootDomainsRelated(d, fromDomainLc))
        // imitated company: the signature shows the real domain, the mail comes from a nearly identical one.
        // Hyphens don't count (garten-meier.ch / gartenmeier.ch usually belong together)
        const senderLabel = (secondLevelLabel(fromDomainLc) || '').replace(/-/g, '')
        if (senderLabel.length >= 7 && !hasThreadRef && !isForward) {
            const hosts = new Set(contactDomains)
            for (const m of lowerText.matchAll(/https?:\/\/(?:www\.)?([a-z0-9.-]{4,253})/g)) hosts.add(m[1])
            const twin = [...hosts].slice(0, 100).find(h => isNearlyEqual((secondLevelLabel(h) || '').replace(/-/g, ''), senderLabel))
            if (twin) add(w.senderLookalike, `sender domain "${fromDomainLc}" imitates "${twin}"`)
        }
        const freemailContact = money && scamHits.length >= 2 && contactDomains.find(d => w.freemailDomains.includes(d))
        if (freemailContact) add(w.freemailContact, `contact address at freemail provider "${freemailContact}"`)
        if (contactDomains.length >= 2) add(w.foreignContacts, `contact addresses at ${contactDomains.slice(0, 3).join(', ')}`)
    }

    if (fromDomainLc && w.suspiciousTlds.includes(fromDomainLc.split('.').pop())) {
        add(w.suspiciousSenderTld, `sender on suspicious tld "${fromDomainLc}"`)
    }

    if (fromDomainLc && w.freemailDomains.includes(fromDomainLc)) {
        const title = foldedText.match(SCAM_TITLE)
        if (title) add(w.freemailTitle, `freemail sender claims to be "${title[0].trim()}"`)
    }

    // "Re: ..." without any reference to a previous message
    if (isReply && !hasThreadRef) {
        add(w.fakeReply, 'reply subject without In-Reply-To/References')
    }

    // invented thread: quoted "From: … Sent: …" block, but the mail references no previous message and isn't a forward
    if (!hasThreadRef && !isForward) {
        const quoteText = plainText ? foldUmlauts(String(plainText).slice(0, w.maxBodyScan).toLowerCase()) : foldedText.replace(/<[^>]{0,500}>/g, '')
        const quoted = quoteText.match(/(?:^|\n)[ \t>*]*(?:from|von|de)[ \t*]*:[ \t*]*([^\n]{2,80})\n[\s>*]{0,40}(?:sent|gesendet|date|datum|envoye)[ \t*]*:/)
        if (quoted) {
            add(w.fakeThread, 'quoted previous mail without In-Reply-To/References')
            // a real follow-up quotes the sender's own mail: compare names (>= 3 letters) with display name and address
            const quotedName = quoted[1].replace(/<[^>]{0,300}>|&nbsp;/g, ' ').replace(/\S+@\S+/g, ' ')
            const quotedWords = quotedName.match(/[a-z]{3,}/g) || []
            const own = foldUmlauts((sender || '').toLowerCase())
            if (quotedWords.length && !quoted[1].includes(fromAddress) && !quotedWords.some(x => own.includes(x.slice(0, 4)))) {
                add(w.quotedSenderMismatch, `quoted mail from "${quotedName.trim()}" but sender is "${fromAddress}"`)
            }
        }
    }

    const domainHits = phraseHits(DOMAIN_SCAM, foldedText)
    if (domainHits.length >= 2) add(w.domainScam + (domainHits.length >= 4 && !hasThreadRef && !isForward ? w.domainScamStrong : 0), `domain registration scam (${domainHits.slice(0, 4).join(', ')})`)

    const blackmailHits = phraseHits(SEXTORTION, foldedText)
    if (blackmailHits.length >= 3) add(w.sextortion + (blackmailHits.length >= 5 && !hasThreadRef && !isForward ? w.sextortionStrong : 0), `blackmail (${blackmailHits.slice(0, 4).join(', ')})`)

    const potencyHits = phraseHits(POTENCY, foldedText)
    if (potencyHits.length) add(w.potencySpam * (potencyHits.length >= 2 ? 2 : 1), `potency advertising (${potencyHits.join(', ')})`)

    const adultHits = phraseHits(ADULT_DATING, foldedText)
    if (adultHits.length >= 2) add(w.adultDating + (adultHits.length >= 4 ? w.adultDatingStrong : 0), `dating advertising (${adultHits.slice(0, 5).join(', ')})`)

    if (allLinksForeign && !ownServer) {
        const diet = foldedText.match(DIET_TOPIC), dietLure = diet ? phraseHits(DIET_LURE, foldedText) : []
        if (dietLure.length) add(w.dietSpam, `weight loss advertising (${[diet[0], ...dietLure].slice(0, 4).join(', ')})`)
        if (AFFILIATE.test(foldedText)) add(w.affiliateAd, 'affiliate advertising, links unrelated to sender')
    }

    // <style>/* ref3094 */</style> + <span style="display:none">ref 3094</span>
    const buster = html && (html.match(/<style[^>]{0,200}>\s{0,20}\/\*[^*<\d]{0,20}(\d{3,20})[^*<\d]{0,20}\*\/\s{0,20}<\/style>/i) || [])[1]
    if (buster && (html.match(new RegExp(`<!--[^<>\\d]{0,20}${buster}[^<>\\d]{0,20}-->|display\\s{0,5}:\\s{0,5}none[^<>]{0,300}>[^<>\\d]{0,20}${buster}[^<>\\d]{0,20}<`, 'i')))) {
        add(w.hashBuster, `hidden number "${buster}" to make each mail unique`)
    }

    if ((lowerText.match(/ã[¤¶¼\u009f\u0084\u0096\u009c]/g) || []).length >= 3) add(w.doubleEncoded, 'broken umlauts (encoded twice)')

    const hypeHits = phraseHits(HYPE, foldedText)
    if (hypeHits.length >= 2) add(w.hypePhrases, `hype phrases (${hypeHits.slice(0, 3).join(', ')})`)

    if (ENERGY_TOPIC.test(foldedText) && ENERGY_PROMISE.test(foldedText)) add(w.energyOffer, 'solar/heat pump subsidy offer')

    if (html && /<a\s[^>]{0,1000}?style\s*=\s*["'][^"']{0,500}?(left\s*:\s*-\d{3,}px|opacity\s*:\s*0(\.0+)?\s*[;"']|font-size\s*:\s*0(px)?\s*[;"']|display\s*:\s*none)/i.test(html)) {
        add(w.hiddenLink, 'hidden link')
    }

    // no bonus for replies: they quote our own offers, and not every mail program sets In-Reply-To
    const coldHits = phraseHits(COLD_OUTREACH, foldedText)
    if (coldHits.length >= 2) add(w.coldOutreach + (coldHits.length >= 4 && !hasThreadRef && !isReply ? w.coldOutreachStrong * (coldHits.length >= 6 ? 2 : 1) : 0), `cold outreach (${coldHits.slice(0, 5).join(', ')})`)

    const baitHits = phraseHits(TRADE_BAIT, foldedText)
    if (baitHits.length >= 2) add(w.tradeBait + (baitHits.length >= 4 && !hasThreadRef ? w.tradeBaitStrong : 0), `buyer bait (${baitHits.slice(0, 5).join(', ')})`)
    // text part preferred: in html, tags can separate label and number
    const phone = FAKE_PHONE.exec(plainText ? String(plainText).slice(0, w.maxBodyScan).toLowerCase() : foldedText)
    if (phone) add(w.fakePhone, `placeholder phone number "${phone[0].replace(/\s+/g, ' ')}"`)

    // sent by a script directly to this server. Not for printers and devices in the office (own domain, no phishing sign)
    if (head && !ownServer && (!isSelfDomain || selfDomainPhish)) {
        if (!/^message-id:/im.test(head)) add(w.missingMessageId, 'no message-id')
        if (!/^date:/im.test(head)) add(w.missingDate, 'no date')
        if (!String(subject || '').trim() && !/^(to|cc):[ \t]*[^\s]/im.test(head)) add(w.noRecipientNoSubject, 'neither recipient nor subject')
    }

    if (plainText && /(?:[ \t\u00a0]{0,20}\r?\n){60}/.test(String(plainText).slice(0, w.maxBodyScan))) add(w.blankLines, 'long run of blank lines')
    if (subject && /^\s*\*\*[^*].*[^*]\*\*\s*$/.test(subject)) add(w.markdownSubject, 'subject in markdown')

    if (plainText && (String(plainText).slice(0, w.maxBodyScan).match(/<(p|div|br|span|table|td|b|strong)[\s>\/]/gi) || []).length >= 3) {
        add(w.htmlInPlainText, 'html markup in text/plain part')
    }

    if (messageId) {
        const mid = String(messageId).trim().replace(/^<|>$/g, '').slice(0, 500)
        const midDomain = mid.includes('@') ? mid.split('@').pop().toLowerCase() : null
        if (/^\d{30,}(@|$)/.test(mid)) add(w.numericMessageId, 'message-id is one long number')
        const validDomain = midDomain === null || /^[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63}){0,10}\.[a-z]{2,24}$/.test(midDomain) || /^(localhost|localhost\.localdomain)$/.test(midDomain)
        if (!validDomain) {
            add(w.invalidMessageId, `invalid message-id domain "${midDomain || mid.slice(0, 40)}"`)
            // <...@idyqmyjvs>: wirrer String ganz ohne Punkt: >= 2 seltene Buchstaben (q, x, z, j) oder gar kein Vokal
            if (midDomain && /^[a-z0-9-]{5,30}$/.test(midDomain)) {
                const rare = (midDomain.match(/[qxzj]/g) || []).length
                if (rare >= 2 || !/[aeiou]/.test(midDomain)) add(w.randomMessageId, `random message-id domain "${midDomain}"`)
            }
        } else if (midDomain && midDomain.includes('.') && !(fromDomainLc && rootDomainsRelated(midDomain, fromDomainLc))) {
            // <x@xtgxi.mysxz>: gibberish label or gibberish tld
            const labels = midDomain.split('.')
            if (looksRandomLabel(secondLevelLabel(midDomain)) || (looksRandomLabel(labels[labels.length - 1]))) {
                add(w.randomMessageId, `random message-id domain "${midDomain}"`)
            }
        }
    }

    // "LXDQIEj@...": letters only, >= 3 upper case, some lower case, but no CamelCase / acronym+word pattern (SBBnews, HansMuster)
    const localPart = (extractAddressRaw(sender) || '').split('@')[0]
    if (looksRandomMixedCase(localPart)) {
        add(w.randomLocalPart, `random sender local part "${localPart}"`)
    }

    if (html) {
        const redirect = html.match(/href\s*=\s*["']?(https?:\/\/+(?:www\.)?(?:google\.[a-z.]{2,6}\/(?:url\?|share\.google|amp\/s\/|travel\/clk|search\?.{0,40}btnI)|share\.google\/|(?:[a-z0-9-]+\.)?doubleclick\.net\/(?:pcs\/)?click|(?:[a-z0-9-]+\.)?adsrvr\.org\/track\/clk\?|t\.co\/[^"'\s>]{0,40}\?|l\.facebook\.com\/l\.php|l\.instagram\.com\/\?u=|youtube\.com\/redirect\?|bing\.com\/ck\/a\?)[^"'\s>]{0,80})/i)
        if (redirect) add(w.openRedirect, `link via open redirect "${redirect[1].slice(0, 50)}"`)
    }

    // "Hello Info," / "Hi info@example.com," / "Hello www.example.com," – the generic mailbox name, address or domain used as a person name
    // (not for mails generated by this server itself, e.g. contact forms). One pattern for all recipients
    const greetingNames = new Set()
    for (const r of (ownServer ? [] : (recipients || []).slice(0, 20))) {
        const [local, domain] = String(r || '').toLowerCase().split('@')
        if (GENERIC_LOCAL_PARTS.includes(local)) greetingNames.add(`${local}(?:@[a-z0-9.-]{1,253})?`)
        if (domain) greetingNames.add(`(?:https?://)?(?:www\\.)?${escapeRe(domain)}/?(?: team)?`)
    }
    if (greetingNames.size) {
        const greeting = foldedText.match(new RegExp(`\\b(?:hello|hallo|hi|dear|liebe[rs]?|guten tag|sehr geehrte[rs]?(?: herr| frau)?|bonjour|ciao)\\s+(${[...greetingNames].join('|')})\\s*[,!:]`))
        if (greeting) add(w.recipientGreeting, `greeting uses mailbox or domain name "${greeting[1]}"`)
    }

    // display name of one person, firstname.lastname address of another
    {
        const display = sender ? sender.replace(/<[^>]{0,500}>/, ' ').replace(/["']/g, '').trim().toLowerCase() : ''
        const localWords = (fromAddress.split('@')[0] || '').match(/^([a-z]{3,})[._-]([a-z]{3,})\d{0,4}$/)
        const displayWords = display.match(/^([a-zäöüéèàç]{3,}) ([a-zäöüéèàç]{3,})$/)
        if (localWords && displayWords && fromDomainLc && w.freemailDomains.includes(fromDomainLc)) {
            const lw = [localWords[1], localWords[2]], dw = [foldUmlauts(displayWords[1]), foldUmlauts(displayWords[2])]
            const overlap = lw.some(a => dw.some(b => a.startsWith(b.slice(0, 3)) || b.startsWith(a.slice(0, 3))))
            if (!overlap) add(w.nameAddressMismatch, `display name "${display}" doesn't match address "${fromAddress}"`)
        }
    }

    const invest = foldedText.match(INVEST_SCAM)
    if (invest) add(w.investScam, `investment scam phrase "${invest[0]}"`)

    const office = foldedText.match(VIRTUAL_OFFICE)
    if (office) add(w.virtualOffice, `virtual office address "${office[0]}"`)

    if (fromDomainLc && fromDomainLc.includes('.') && !isOfficial && looksRandomLabel(secondLevelLabel(fromDomainLc))) {
        add(w.randomSenderDomain, `random looking sender domain "${fromDomainLc}"`)
    }

    // https://///host////path: obfuscated links (html href or plain text)
    const malformed = ((html || '') + ' ' + (plainText || '')).match(/https?:\/{3,}[a-z0-9.-]{1,253}/i) ||
        (html || '').match(/href\s*=\s*["']?https?:\/\/[^"'\s>]{1,253}?\/{4,}/i)
    if (malformed) add(w.malformedUrl, `malformed url "${malformed[0].slice(0, 60)}"`)

    if (date) {
        const t = new Date(date).getTime()
        if (!isNaN(t)) {
            const day = 24 * 3600 * 1000
            if (t - now > day) add(w.futureDate, `date in the future (${new Date(t).toISOString().slice(0, 10)})`)
            else if (now - t > 30 * day) add(w.pastDate, `date in the past (${new Date(t).toISOString().slice(0, 10)})`)
        }
    }

    const replyToHeader = ownServer ? null : (head.match(/^reply-to:\s*([^\r\n]{1,500})/im) || [])[1]
    const replyTo = extractAddress(replyToHeader)
    const replyToDomain = replyTo?.split('@')[1]
    if (money && scamHits.length >= 2 && replyToDomain && fromDomainLc && !w.freemailDomains.includes(replyToDomain) && !rootDomainsRelated(replyToDomain, fromDomainLc)) {
        add(w.foreignReplyTo, `answers go to "${replyTo}" unrelated to sender`)
    }
    if (replyTo && replyTo !== fromAddress && w.freemailDomains.includes(replyTo.split('@').pop())) {
        // the real contact of advance fee mails: answers go to a freemail address, the sender is a (often hacked) mailbox elsewhere.
        // Only together with >= 2 advance fee phrases: contact forms also set Reply-To to the freemail address of the visitor
        if (scamHits.length >= 2) add(w.freemailReplyTo, `answers go to freemail address "${replyTo}"`)

        // throwaway accounts: two freemail addresses without any common name (people with two addresses share one: anna.muster@gmx.ch, a.muster@gmail.com)
        const author = extractAddress(headerFrom)
        if (author && author !== replyTo && w.freemailDomains.includes(author.split('@').pop())) {
            const names = (x) => x.split('@')[0].match(/[a-z]{4,}/g) || []
            const a = headerFrom.toLowerCase(), b = replyToHeader.toLowerCase(), an = names(author), bn = names(replyTo)
            if (an.length && bn.length && !bn.some(x => a.includes(x)) && !an.some(x => b.includes(x))) {
                add(w.replyToStranger + (isList ? w.replyToStrangerList : 0), `from "${author}" but answers go to "${replyTo}"${isList ? ' (via mailing list)' : ''}`)
            }
        }
    }

    if (allLinksForeign && !ownServer && !w.freemailDomains.includes(fromDomainLc) && SALES_CTA.test(foldedText) &&
        !UNSUBSCRIBE.test(foldedText) && !/^list-unsubscribe:/im.test(head)) {
        add(w.foreignSalesLink, 'sales mail without unsubscribe, links unrelated to sender')
    }

    const receivedHosts = head ? [...head.matchAll(/^received:[^\r\n]{0,1000}/gim)].map(m => {
        const from = (m[0].match(/^received:\s*from\s+([a-z0-9.-]{1,253}\.[a-z]{2,24})\b/i) || [])[1]
        const by = (m[0].match(/\bby\s+([a-z0-9.-]{1,253}\.[a-z]{2,24})\b/i) || [])[1]
        return {from: from?.toLowerCase(), by: by?.toLowerCase()}
    }) : []

    if (receivedHosts.length && w.receivedSuspiciousTld && !(fromDomainLc && w.suspiciousTlds.includes(fromDomainLc.split('.').pop()))) {
        const relay = receivedHosts.flatMap(x => [x.from, x.by]).find(h => h && w.suspiciousTlds.includes(h.split('.').pop()))
        if (relay) add(w.receivedSuspiciousTld, `relayed via suspicious tld "${relay}"`)
    }

    // mail() from a (often hacked) website: X-PHP-Originating-Script, origin host unrelated to the claimed sender
    const phpScript = head && (head.match(/^x-php-originating-script:\s*\d*:?\s*([^\r\n]{1,200})/im) || [])[1]
    if (phpScript && fromDomainLc) {
        const byHosts = receivedHosts.map(x => x.by).filter(Boolean)
        const origin = byHosts.length ? byHosts[byHosts.length - 1] : null
        if (!origin || !rootDomainsRelated(origin, fromDomainLc)) {
            add(w.phpMail, `php script mail from "${origin || 'unknown host'}" for sender "${fromDomainLc}"`)
            const script = phpScript.trim().split(/[\\/]/).pop().replace(/\.php\d?$/i, '')
            if (looksRandomMixedCase(script)) add(w.phpRandomScript, `random php script name "${script}"`)
        }
    }

    if (head && w.brokenMime) {
        const bm = head.match(/content-type:\s*multipart\/[^\r\n]*?boundary\s*=\s*(?:"([^"]+)"|([^\s;]+))/i)
        const boundary = bm && (bm[1] || bm[2])
        if (boundary) {
            const esc = boundary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
            const close = rawMime.search(new RegExp('(^|\\n)--' + esc + '--'))
            const open = rawMime.search(new RegExp('(^|\\n)--' + esc + '[ \\t]*\\r?\\n'))
            if (close >= 0 && (open < 0 || close < open)) {
                add(w.brokenMime, 'multipart closed before its first part')
            } else if (close >= 0 && rawMime.includes('\n--' + boundary + '--', close + boundary.length)) {
                // note: the imap source view moves everything after the last boundary to the top
                add(w.brokenMime, 'multipart closed twice')
            }
        }
    }

    const localScript = !ownServer && fromDomainLc && (head.match(/^received:\s{0,5}by\s{1,5}([a-z0-9.-]{1,253})\s{1,5}\(postfix, from userid \d{1,10}\)/im) || [])[1]
    if (localScript && !rootDomainsRelated(localScript.toLowerCase(), fromDomainLc) && /\d{1,3}[.-]\d{1,3}[.-]\d{1,3}[.-]\d{1,3}/.test(localScript)) {
        add(w.unnamedServer, `sent by a script on "${localScript}"`)
    }

    const categories = Object.keys(PRESSURE).filter(k => PRESSURE[k].test(foldedText) || (allLinksForeign && !ownServer && PRESSURE_FOREIGN[k].test(foldedText)))
    if (categories.length >= 2) {
        add(w.pressurePhrases * categories.length, `pressure language (${categories.join(', ')})`)
    }

    return {score, reasons}
}

export const detectSpam = async (db, context, {text, sender, threshold, html, attachments, messageId, subject, inReplyTo, references, plainText, recipients, envelopeTo, ownServer, date, rawMime}) => {

    if(threshold===0 || threshold === null){
        return {isSpam:false, spamScore:-1, threshold, reason: 'spam filter disabled for this account'}
    }else if(isNaN(threshold)){
        threshold = 7
    }

    let spamFilter
    if(db && context){
        const values = await Util.keyValueGlobalMap(db, context, ['MailSpamFilter'])
        spamFilter = values.MailSpamFilter
    }

    if (!spamFilter) {
        console.warn('Spam filter is not configured in global store with Key MailSpamFilter')
        spamFilter = {
            senderBlacklist:[
                'coletolakervresort.com'
            ],
            keywords:{
                'bitcoingewinner':10,
                'potenz': 4,
                'hoehepunkt': 2,
                'liebesleben': 2,
                'arzneien': 2,
                'apotheke': 2,
                'free': 2,
                'winner': 3,
                'credit card': 5,
                'click here': 4,
                'unsubscribe': 1,
                'million dollars': 5
            }
        }
    }
    // trusted senders: exact address or domain (incl. subdomains), e.g. "uptimerobot.com"
    // Note: From is not verified (no SPF/DKIM/DMARC check here), so only whitelist low-risk senders
    if(sender && spamFilter.senderWhitelist){
        const address = extractAddress(sender)
        const domain = address.split('@').pop()
        const entry = spamFilter.senderWhitelist.find(w => {
            w = (w || '').toLowerCase().trim()
            return w && (address === w || domain === w || domain.endsWith('.' + w))
        })
        if(entry){
            return {spamScore: 0, isSpam: false, threshold, reason: `"${address}" is in senderWhitelist (${entry})`}
        }
    }

    if(sender && spamFilter.senderBlacklist){
        const senderLowerCase = sender.toLowerCase()

        const containsWord = spamFilter.senderBlacklist.some(word => word && senderLowerCase.includes(String(word).toLowerCase().trim()))
        if(containsWord){
            return {spamScore:threshold, isSpam: true, threshold, reason: `"${senderLowerCase}" is in senderBlacklist`}
        }
    }

    text = removeInlineData(text)
    html = removeInlineData(html)

    const attachmentNames = (attachments || []).map(a => a.filename || '').join(' ')
    const lowerCaseText = ClientUtil.removeControlChars((foldHomoglyphs(String(text || '').replace(INVISIBLE_CHARS, '')) + ' ' + attachmentNames).toLowerCase())

    let totalScore = 0
    const foundKeywords = []
    if(spamFilter.keywords) {
        for (const [keyword, score] of Object.entries(spamFilter.keywords)) {
            // keywords are matched case-insensitive (entries like "shipment from China" would never match otherwise)
            if (keyword && lowerCaseText.includes(keyword.toLowerCase())) {
                foundKeywords.push(keyword)
                totalScore += score
            }
        }
    }
    const parts = foundKeywords.length ? [`Found keywords: ${foundKeywords.join(', ')}`] : []
    if (!spamFilter.structural || spamFilter.structural.enabled !== false) {
        const structural = structuralScore({text, sender, html, attachments, messageId, subject, inReplyTo, references, plainText, recipients, envelopeTo, ownServer, date, rawMime}, spamFilter.structural)
        totalScore += structural.score
        if (structural.reasons.length > 0) {
            parts.push(`Structural: ${structural.reasons.join(', ')}`)
        }
    }
    return {spamScore:totalScore, isSpam: totalScore >= threshold, threshold, reason: parts.join('; ') || 'nothing found'}
}

// Example usage:
/*const message = "Congratulations! You are a winner! Click here to claim your million dollars now!";
const isSpamMessage =  detectSpam(null, null, message)*/

