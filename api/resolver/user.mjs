import Util from '../util/index.mjs'
import {ObjectId} from 'mongodb'
import {auth, findUserForLogin, userDomainMatch} from '../auth.mjs'
import {ApiError, ValidationError} from '../error.mjs'
import GenericResolver from './generic/genericResolver.mjs'
import {
    CAPABILITY_MANAGE_USER_ROLE,
    CAPABILITY_MANAGE_OTHER_USERS,
    CAPABILITY_MANAGE_USER_GROUP,
    CAPABILITY_MANAGE_SAME_GROUP,
    CAPABILITY_SET_INITIAL_PASSWORD
} from '../../util/capabilities.mjs'
import {sendMail} from '../util/mail.mjs'
import crypto from 'crypto'
import {clientAddress, getHostFromHeaders} from '../../util/host.mjs'
import {setAuthCookies, removeAuthCookies} from '../util/sessionContext.mjs'
import {_t} from '../../util/i18nServer.mjs'
import Hook from '../../util/hook.cjs'
import {USE_COOKIES} from '../constants/index.mjs'
import {hasQueryField} from '../util/graphql.js'
import {generatePassword} from '../../util/password.mjs'
import {
    addInvalidLoginAttempt,
    clearInvalidLoginAttempt,
    hasTooManyInvalidLoginAttempts,
    ipBlockKey,
    releaseLoginAttempt,
    USERNAME_LOCKOUT_OPTIONS
} from '../util/loginBlocker.mjs'
import HookAsync from '../../util/hookAsync.mjs'
import {parseOrElse} from '../../client/util/json.mjs'
import {isOwnAddress, isOwnHost} from '../../util/networkGuard.mjs'
import {parseHostruleKeys} from '../util/hostruleAccess.mjs'
import {guardMailSender} from '../util/mailGuard.mjs'
import {isTemporarilyBlocked} from '../../server/util/requestBlocker.mjs'
import {applyUserMetaWhitelist, getUserMetaWhitelist} from '../util/userMetaWhitelist.mjs'

// leading/trailing spaces (mobile keyboards, copy & paste) never belong to a username
const normalizeUsername = (username) => typeof username === 'string' ? username.trim() : username

// true if the role has no capability the user himself does not have
const isRoleWithinOwn = async (db, context, roleEntry) => {
    const ownUser = await Util.userById(db, context.id)
    const ownRole = ownUser && await Util.getUserRoles(db, ownUser.role)
    return !!ownRole && (roleEntry.capabilities || []).every(c => ownRole.capabilities.includes(c))
}

/*
 Groups for a user without manage_other_users: he can assign and remove the groups he is in and the ones he
 created. All other groups the edited user already has (current) are kept, so nobody gets access to a group -
 or loses it - through somebody who has nothing to do with that group.
 */
const resolveGroupIds = async (db, context, group, current) => {
    const requestedIds = [...new Set((group || []).map(String))]
    const currentIds = (current || []).map(String)
    const ownUser = await Util.userById(db, context.id)
    const memberIds = ((ownUser && ownUser.group) || []).map(String)

    const allowed = new Set(memberIds)
    const otherIds = [...requestedIds, ...currentIds].filter(id => !allowed.has(id))
    if (otherIds.length > 0) {
        const created = await db.collection('UserGroup').find({
            _id: {$in: otherIds.map(id => new ObjectId(id))}, createdBy: new ObjectId(context.id)
        }, {projection: {_id: 1}}).toArray()
        created.forEach(g => allowed.add(String(g._id)))
    }

    if (requestedIds.some(id => !allowed.has(id) && !currentIds.includes(id))) {
        throw new ApiError('You can only assign groups you are a member of or have created')
    }
    const ids = [...new Set([...requestedIds, ...currentIds.filter(id => !allowed.has(id))])]
    return {ids, hasCommonGroup: memberIds.some(id => ids.includes(id))}
}

// domain with an own hostrule or an ip of this machine
const isInstallationHost = host => host === 'localhost' || isOwnAddress(host) || isOwnHost(host.toLowerCase())

// http(s) url of a host of this installation
const isOwnUrl = ({protocol, hostname}) => (protocol === 'https:' || protocol === 'http:') && isInstallationHost(hostname)

/*
 The host header comes from the client and the web server lets every ip through. Mails with a token must not be
 rendered for a foreign host: their links would lead there. No host = called by server code.
 */
const checkRequestHost = (req) => {
    const host = getHostFromHeaders(req.headers)
    if (host && !isInstallationHost(host)) {
        console.warn(`mail with a token refused: ${host} is not a host of this installation`)
        throw new ApiError('This is not possible on this host. Please use the domain of the website.', 'general.error')
    }
}

/*
 The reset link in the password mail must point to one of our own hosts.
 Otherwise anybody could trigger a reset mail for another user with a link to a
 foreign site and steal the reset token (password reset poisoning).
 Relative urls are resolved against the request host (see checkRequestHost).
 */
const sanitizeResetUrl = (url, req) => {
    const host = getHostFromHeaders(req.headers)
    const defaultUrl = `${(req.isHttps ? 'https://' : 'http://') + (host === 'localhost' ? host + ':8080' : host)}/admin/login`
    if (!url || url.constructor !== String) {
        return defaultUrl
    }
    try {
        const base = `${req.isHttps ? 'https://' : 'http://'}${host || 'localhost'}`
        const parsed = new URL(url, base)
        if (isOwnUrl(parsed)) {
            return parsed.toString()
        }
    } catch (e) {
        // invalid url -> default
    }
    console.warn(`forgotPassword: url "${url}" is not allowed for host ${host}`)
    return defaultUrl
}

/*
 Mail with the link to confirm the email address (signUp, sendConformationEmail). Sender and link come from the
 browser: sender like sendMail from the browser (mailGuard.mjs), the link only leads to one of our own hosts -
 otherwise its path on the host of the request is used.
 */
const sendConfirmationMail = async (db, req, {user, mailUrl, mailTemplate, mailSubject, fromEmail, fromName, replyTo}) => {
    const {context} = req, host = getHostFromHeaders(req.headers)
    let url = mailUrl
    // a path of the own site is fine
    if (url && !/^\/(?![\/\\])/.test(url)) {
        const base = `${req.isHttps ? 'https://' : 'http://'}${host || 'localhost'}/`
        try {
            const parsed = new URL(url, base)
            if (!isOwnUrl(parsed)) {
                console.warn(`${mailTemplate}: url "${url}" is not allowed for host ${host}`)
                url = base + parsed.pathname.replace(/^\/+/, '') + parsed.search
            }
        } catch (e) {
            url = base
        }
    }
    return sendMail(db, context, {
        replyTo,
        ...await guardMailSender(db, context, host, {from: fromEmail, fromName}),
        slug: mailTemplate,
        recipient: user.email,
        subject: mailSubject,
        // JSON.stringify: a quote in the url or the user name broke the json (or added fields)
        body: JSON.stringify({
            url: `${url}${url && url.indexOf('?') >= 0 ? '&' : '?'}token=${user.signupToken}`,
            name: user.username || user.email,
            meta: user.meta
        }),
        req
    })
}


export const createUser = async ({username, role, junior, group, setting, password, language, email, emailConfirmed, blocked, requestNewPassword, meta, domain, hostrule, picture, db, context}, opts) => {

    if (!opts) {
        opts = {override: false, skipCheck: false}
    }
    const errors = []

    // stored trimmed - login and password reset trim the entered username as well
    username = normalizeUsername(username) || ''

    // Validate Username
    if (username === '') {
        errors.push({key: 'usernameError', message: 'Username is missing'})
    }

    // Validate Password
    const err = Util.validatePassword(password, context)
    if (err.length > 0) {
        errors.push({key: 'passwordError', message: err.join('\n')})
    }

    // Validate Email Address
    if (!Util.validateEmail(email)) {
        errors.push({key: 'emailError', message: 'Email is not valid'})
    }

    if (errors.length > 0) {
        throw new ValidationError(errors)
    }

    const userCollection = db.collection('User')

    if(!domain && context.domain) {
        // set domain from current user as default
         domain = context.domain
    }

    const existingUser = await userCollection.findOne({
        domain: userDomainMatch(domain),
        $or: [{'email': email}, {'username': username}]
    })
    const userExists = existingUser != null

    // an account for all domains is never overwritten, also not with opts.override
    let userTaken = userExists && (!opts.override || existingUser.domain === '$ALL')

    if (!userExists && await userCollection.findOne({username}, {projection: {_id: 1}})) {
        // Emails are unique per domain, but usernames over all domains (unique index, userByName has no domain).
        // Sign up forms use the email as username: somebody with an account on another domain
        // gets a generated username here, the login works with the email. A chosen name is taken.
        if (username === email) {
            username = `${email.split('@')[0]}-${crypto.randomBytes(3).toString('hex')}`
        } else {
            userTaken = true
        }
    }

    if (userTaken) {
        errors.push({key: 'usernameError', message: _t('core.signup.usertaken', context.lang)})
        throw new ValidationError(errors)
    }

    if (meta !== undefined && meta !== null) {
        if (meta.constructor !== Object) {
            meta = JSON.parse(meta)
        }
    }


    const signupToken = crypto.randomBytes(16).toString("hex")
    const hashedPw = await Util.hashPasswordAsync(password)

    let roleId
    if(role){
        if (opts.skipCheck || await Util.userHasCapability(db, context, CAPABILITY_MANAGE_USER_ROLE)) {
            roleId = new ObjectId(role)
        }else{
            const roleEntry = await Util.getUserRoles(db, role)

            if(['subscriber',context.role].indexOf(roleEntry.name)>=0) {
                roleId = new ObjectId(role)
            }
        }
    }
    if(!roleId){
        const userRole = (await db.collection('UserRole').findOne({name: 'subscriber'}))
        roleId = userRole._id
    }

    const juniorIds = []
    if (junior && await Util.userHasCapability(db, context, CAPABILITY_MANAGE_USER_ROLE)) {
        junior.forEach(sup => {
            juniorIds.push(new ObjectId(sup))
        })
    }
    const groupIds = []
    if (group && (opts.skipCheck || await Util.userHasCapability(db, context, CAPABILITY_MANAGE_USER_GROUP))) {
        const ids = opts.skipCheck || await Util.userHasCapability(db, context, CAPABILITY_MANAGE_OTHER_USERS) ?
            group : (await resolveGroupIds(db, context, group)).ids
        ids.forEach(sup => {
            groupIds.push(new ObjectId(sup))
        })
    } else if (context.group && await Util.userHasCapability(db, context, CAPABILITY_MANAGE_SAME_GROUP)) {
        // copy group of current user
        context.group.forEach(g => {
            groupIds.push(new ObjectId(g))
        })
    }

    const settingsIds = []
    if (setting) {
        setting.forEach(s => {
            settingsIds.push(new ObjectId(s))
        })
    }

    const dataToInsert = {
        role: roleId,
        group: groupIds,
        setting: settingsIds,
        junior: juniorIds,
        emailConfirmed: !!emailConfirmed,
        blocked: !!blocked,
        requestNewPassword: !!requestNewPassword,
        email: email,
        username: username,
        password: hashedPw,
        picture,
        meta,
        language: language || context.lang,
        signupToken: signupToken,
        modifiedAt: Date.now()
    }

    if (domain) {
        dataToInsert.domain = domain
    }

    if (hostrule && await Util.userHasCapability(db, context, CAPABILITY_MANAGE_OTHER_USERS)) {
        // stored the way it is read (api/util/hostruleAccess.mjs): "a.ch,b.ch", trimmed, lower case
        dataToInsert.hostrule = parseHostruleKeys(hostrule).join(',')
    }

    let insertResult
    if (!opts.override || !userExists) {
        insertResult = await userCollection.insertOne(dataToInsert)
        dataToInsert._id = insertResult.insertedId
    } else {
        insertResult = await userCollection.updateOne(
            {_id: existingUser._id},
            {
                $set: dataToInsert
            }
        )
        dataToInsert._id = existingUser._id

    }
    insertResult.ops = [dataToInsert]

    Hook.call('NewUserCreated', {insertResult, meta, domain, email, db, language: dataToInsert.language})

    return insertResult

}


const validateAndHashPassword = async ({password, passwordConfirm, context}) => {
    if (passwordConfirm && password !== passwordConfirm) {
        throw new ApiError(`Make sure the passwords match`, 'password.match')
    }

    // Validate Password
    const err = Util.validatePassword(password, context)
    if (err.length > 0) {
        throw new ApiError(err.join('\n'), 'password.invalid')
    }


    return await Util.hashPasswordAsync(password)
}

/*
 After a password change the tokenVersion of the user is increased, which ends all existing
 logins of this user (see api/util/userSession.mjs). If the user changed his own password,
 the current session gets a new token so it stays logged in.
 */
const renewOwnLogin = async (db, req, userId) => {
    Util.clearUserCache(userId)
    if (!USE_COOKIES || !req || !req.res || !req.context || String(req.context.id) !== String(userId)) {
        return
    }
    const user = await Util.userById(db, userId)
    if (user) {
        // copy - signPayload replaces the role of the passed object
        const result = await auth.signPayload(db, {...user})
        setAuthCookies(result, req, req.res)
    }
}

const LAST_ACTIVE_WRITE_INTERVAL_MS = 60 * 1000

export const userResolver = (db) => ({
    Query: {
        users: async ({limit, page, offset, filter, sort}, {context, res}) => {
            Util.checkIfUserIsLoggedIn(context)
            const options = {
                limit,
                page,
                offset,
                filter,
                sort
            }
            if(filter && filter.indexOf('=')<0 && !sort){
                // free text search: hits in username and email first (the search also covers e.g. meta),
                // username before email, a match at the beginning before a match inside
                const term = filter.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
                const score = (field, points) => ({
                    $cond: {
                        if: {$regexMatch: {input: {$ifNull: ['$' + field, '']}, regex: '^' + term, options: 'i'}},
                        then: points * 2,
                        else: {
                            $cond: {
                                if: {$regexMatch: {input: {$ifNull: ['$' + field, '']}, regex: term, options: 'i'}},
                                then: points,
                                else: 0
                            }
                        }
                    }
                })
                const customOrder = {$add: [score('username', 20), score('email', 5)]}
                options.projectResult = res.req.body.query.indexOf('role{_id')<0
                // computed before sort and limit (otherwise only the entries of the first page are reordered)
                options.afterRootMatch = [{$addFields: {customOrder}}]
                // keep it through the grouping, so the page can be sorted by it again at the end
                options.group = {customOrder: {$first: '$customOrder'}}
                options.project = {
                    _id: 1,
                    customOrder: 1
                }
                options.sort = 'customOrder desc'
                options.afterProject = [{$sort:{customOrder: -1}}]
            }
            return await GenericResolver.entities(db, context, 'User', ['username', 'password', 'signupToken', 'language', 'picture', 'email', 'meta', 'domain', 'hostrule', 'emailConfirmed', 'blocked', 'requestNewPassword', 'role$UserRole', 'junior$[User]', 'group$[UserGroup]', 'setting$[UserSetting]', 'lastLogin', 'lastActive'], options)
        },
        userRoles: async ({limit, page, offset, filter, sort}, {context}) => {
            Util.checkIfUserIsLoggedIn(context)
            return await GenericResolver.entities(db, context, 'UserRole', ['name', 'prettyName', 'ownerGroup', 'capabilities', 'setting'], {
                limit,
                page,
                offset,
                filter,
                sort
            })
        },
        userSettings: async ({limit, page, offset, filter, sort}, {context}) => {
            Util.checkIfUserIsLoggedIn(context)
            return await GenericResolver.entities(db, context, 'UserSetting', ['name'], {
                limit,
                page,
                offset,
                filter,
                sort
            })
        },
        me: async (data, {context}, {fieldNodes}) => {
            if(!context.id){
                return
            }

            Util.checkIfUserIsLoggedIn(context)
            // read fresh from the db (not the cache) - the returned document is the one before
            // updating lastActive, same as with findOneAndUpdate before
            const user = await db.collection('User').findOne({_id: new ObjectId(context.id)})
            // me is called on every page load: write lastActive at most once per minute
            const now = Date.now()
            if (user && !(user.lastActive > now - LAST_ACTIVE_WRITE_INTERVAL_MS)) {
                db.collection('User').updateOne({_id: user._id}, {$set: {lastActive: now}})
                    .catch(e => console.warn('me: could not update lastActive', e.message))
            }
            if (!user) {
                throw new Error('User doesn\'t exist')
            }else if(user.blocked){
                throw new Error(_t('core.login.blocked', context.lang))
            } else {
                user.role = await Util.getUserRoles(db, user.role)

                if (user.meta) {
                    user.meta = JSON.stringify(user.meta)
                }
                if (user.group) {
                    user.group = user.group.map(m => ({_id: m}))
                }

                if (user.setting) {
                    user.setting = user.setting.map(m => ({_id: m}))
                }

                if( user.picture){
                    if(hasQueryField(fieldNodes,'me.picture.name')) {
                        // resolve whole picture
                        user.picture = await db.collection('Media').findOne({_id: new ObjectId(user.picture)})
                    }else{
                        user.picture = {_id: user.picture}
                    }
                }
            }
            return user
        },
        publicUsers: async ({limit, offset}, {context, query}) => {
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_MANAGE_OTHER_USERS)

            const userCollection = db.collection('User')


            let users = (await userCollection.aggregate([
                {
                    $skip: offset,
                },
                {
                    $limit: limit
                },
                {
                    $project: {
                        username: 1
                    }
                }

            ]).toArray())


            return users
        },
        login: async ({username, password, domain, meta}, req) => {
            const {context} = req
            // leading/trailing spaces never belong to a username or domain
            username = normalizeUsername(username)
            domain = domain ? String(domain).trim() : domain
            const ip = clientAddress(req)
            // per IP (IPv6 per /64) and per username - the second key catches guessing
            // that rotates the source IP (see loginBlocker.mjs)
            const ipKey = ipBlockKey(ip)
            const userKey = `login:${domain || ''}:${String(username || '').toLowerCase()}`

            if(hasTooManyInvalidLoginAttempts(ipKey) || hasTooManyInvalidLoginAttempts(userKey, USERNAME_LOCKOUT_OPTIONS)){
                return {error: _t('core.login.blocked.temporarily', context.lang), token: null, user: null}
            }

            // count the attempt before the (slow) password check, otherwise parallel requests all pass
            // the check above. Cleared after a successful login.
            addInvalidLoginAttempt(ipKey)
            addInvalidLoginAttempt(userKey)

            let result
            try {
                result = await auth.createToken({username, password, domain, db, context})
            } catch (e) {
                // e.g. db error, not a wrong password
                releaseLoginAttempt(ipKey)
                releaseLoginAttempt(userKey)
                throw e
            }
            const knownUser = result.knownUser
            delete result.knownUser

            /*if(!result.token && domain) {
                //try without domain
                result = await auth.createToken({username, password, db, context})
            }*/

            const metaObj = parseOrElse(meta, {})

            if (result.twoFactorToken) {
                // password is correct - the login is completed after the second factor
                clearInvalidLoginAttempt(ipKey)
                clearInvalidLoginAttempt(userKey)
            } else if (!result.token) {

                // only existing accounts - unknown usernames would just fill the map
                if (!knownUser) {
                    releaseLoginAttempt(userKey)
                }

                console.log(`Invalid login attempt from ${username}`)
                Hook.call('invalidLogin', {context, db, username, domain, ip})

                //invalid login
            } else {
                clearInvalidLoginAttempt(ipKey)
                clearInvalidLoginAttempt(userKey)

                await auth.completeLogin({db, req, result, metaObj})
            }
            return result
        },
        logout: async (props, req) => {
            removeAuthCookies(req, req.res)

            return {status: 'done'}
        },
        forgotPassword: async ({username, url, subject, fromEmail, fromName, domain, template}, req) => {

            const {context} = req
            username = normalizeUsername(username)
            const userCollection = db.collection('User')

            // prevent mail bombing - the response is the same as usual, so it tells nothing about the user
            const remoteAddress = clientAddress(req)
            if (isTemporarilyBlocked({requestTimeInMs: 60000, requestPerTime: 10, requestBlockForInMs: 300000, key: 'forgotPassword-' + remoteAddress}) ||
                isTemporarilyBlocked({requestTimeInMs: 900000, requestPerTime: 5, requestBlockForInMs: 900000, key: 'forgotPasswordUser-' + String(username).toLowerCase()})) {
                return {status: 'ok'}
            }

            const resetToken = crypto.randomBytes(16).toString("hex")

            // same lookup as the login (domain rules, case-insensitive email) - otherwise the reset
            // could pick an account with the same name on another domain
            domain = domain ? String(domain).trim() : domain

            checkRequestHost(req)
            url = sanitizeResetUrl(url, req)

            const user = await findUserForLogin(db, {username, domain})
            if (user) {
                await userCollection.updateOne({_id: user._id}, {
                    $set: {
                        passwordReset: new Date().getTime(),
                        resetToken
                    }
                })
            }

            if (user) {
                await sendMail(db, context, {
                    from: fromEmail,
                    fromName,
                    slug: 'core/forgot-password/mail',
                    recipient: user.email,
                    subject: subject || 'Password reset',
                    body: JSON.stringify({url: `${url}${url.indexOf('?') >= 0 ? '&' : '?'}token=${resetToken}`, name: user.username, template: template || ''}),
                    req
                })
            } else {
                const ip = clientAddress(req)

                await GenericResolver.createEntity(db, {context}, 'Log', {
                    location: 'forgotPassword',
                    type: 'invalidUser',
                    message: `User ${username} does not exist`,
                    // never log the domain value itself - users often type their password into the domain field
                    meta: {username, ip, hasDomain: !!domain}
                })
            }
            return {status: 'ok'}
        },
        newPassword: async ({token, password, passwordConfirm}, {context}) => {

            const hashedPassword = await validateAndHashPassword({password, passwordConfirm, context})
            const user = await  db.collection('User').findOneAndUpdate({$and: [{'resetToken': token}, {passwordReset: {$gte: (new Date().getTime()) - 3600000}}]}, {
                $set: {
                    password: hashedPassword,
                    requestNewPassword: false,
                    resetToken: null,
                    passwordReset:0
                },
                // ends all existing logins of this user
                $inc: {tokenVersion: 1}
            })
            if (!user) {
                // token unknown, already used or older than one hour
                throw new ApiError(_t('core.user.new.password.invalid.token', context.lang), 'core.user.new.password.invalid.token')
            }

            Util.clearUserCache(user._id)
            Hook.call('newPassword', {context, db, user})

            return {status: 'ok'}
        },
        confirmEmail: async ({token}, {context}) => {

            const userCollection = db.collection('User')
            const user = await userCollection.findOneAndUpdate({'signupToken': token}, {$set: {emailConfirmed: true}})
            if (user) {
                Hook.call('UserConfirmed', {context, db, user})
                return {status: 'ok'}
            } else {
                throw new ApiError('Something went wrong. Please try again!', 'general.error')
            }
        },
        sendConformationEmail: async ({mailTemplate, mailSubject, mailUrl, fromEmail, fromName, replyTo}, req) => {
            const {context} = req
            Util.checkIfUserIsLoggedIn(context)
            checkRequestHost(req)

            const user = await Util.userById(db, context.id)

            sendConfirmationMail(db, req, {user, mailUrl, mailTemplate, mailSubject, fromEmail, fromName, replyTo})

            return {status: 'ok'}
        }
    },
    Mutation: {
        createUser: async ({username, password, email, language, meta, domain, hostrule, picture, emailConfirmed, blocked, requestNewPassword, role, junior, group, setting}, req) => {
            const {context} = req

            // createUser is also the public sign-up entry (client SignUpContainer), so it stays callable
            // without login. But a caller without manage_other_users (incl. anonymous visitors) may only
            // create a plain account - the same guards as signUp: rate limited per ip, privileged flags
            // ignored and meta restricted to the whitelist. Server-side callers (e.g. oauth) use the
            // createUser helper directly and are not affected. role / junior / group / hostrule are
            // already capability-checked inside the helper.
            if (!await Util.userHasCapability(db, context, CAPABILITY_MANAGE_OTHER_USERS)) {
                if (isTemporarilyBlocked({requestTimeInMs: 600000, requestPerTime: 10, requestBlockForInMs: 600000, key: 'createUser-' + clientAddress(req)})) {
                    throw new ApiError('Too many requests. Please try again later.', 'general.error')
                }
                // these are only set by the server / admins, never from the browser
                emailConfirmed = undefined
                blocked = undefined
                requestNewPassword = undefined
                setting = undefined
                picture = undefined
                // only keys a user may set himself (e.g. not virtualId, mobileVerified, newsletterConsent)
                if (meta !== undefined && meta !== null) {
                    const metaObj = meta.constructor === Object ? meta : JSON.parse(meta)
                    meta = applyUserMetaWhitelist(metaObj, null, await getUserMetaWhitelist(db, domain)).meta
                }
            }

            if(!await Util.userHasAccessRights(db,context,{typeName:'User', access:'create'})){
                throw new Error('Benutzer hat keine Berechtigung um neue Benutzer zu erstellen')
            }

            if (email) {
                email = email.trim()
            }
            const insertResult = await createUser({
                db,
                context,
                username,
                picture,
                language,
                meta,
                domain,
                hostrule,
                email,
                emailConfirmed,
                blocked,
                requestNewPassword,
                password,
                role,
                junior,
                group,
                setting
            })

            if (insertResult.ops && insertResult.ops.length > 0) {
                const doc = insertResult.ops[0]
                return doc
            }
        },
        setInitalPassword: async ({ids, url, fromName},req) =>{
            const {context} = req
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_SET_INITIAL_PASSWORD)


            for (const id of ids) {
                const user = await Util.userById(db,id)
                if(user){


                    if (await Util.userHasCapability(db, context, CAPABILITY_MANAGE_OTHER_USERS) || (
                        await Util.userHasCapability(db, context, CAPABILITY_MANAGE_SAME_GROUP) &&
                            user.group && context.group && user.group.some(item => context.group.includes(item.toString())) &&
                            await isRoleWithinOwn(db, context, await Util.getUserRoles(db, user.role))
                    )) {
                        const password = generatePassword()
                        const hashedPw = await Util.hashPasswordAsync(password)
                        await db.collection('User').findOneAndUpdate({_id:new ObjectId(id)}, {$set: {requestNewPassword:true, password: hashedPw}, $inc: {tokenVersion: 1}}, {returnOriginal: false})
                        Util.clearUserCache(id)

                        sendMail(db, context, {
                            fromName,
                            slug: 'core/new-password/mail',
                            recipient: user.email,
                            subject: _t('core.user.new.password.subject'),
                            body: JSON.stringify({password, url, name: user.username, email:user.email, meta: user.meta, fromName}),
                            req
                        })
                    }
                }

            }
            return {status:'ok'}
        },
        signUp: async ({password, username, domain, email, mailTemplate, mailSubject, mailUrl, meta, fromEmail, fromName, replyTo}, req) => {

            const {context} = req

            // every sign up can send a mail to any address - limit sign ups per ip
            if (isTemporarilyBlocked({requestTimeInMs: 600000, requestPerTime: 10, requestBlockForInMs: 600000, key: 'signUp-' + clientAddress(req)})) {
                throw new ApiError('Too many requests. Please try again later.', 'general.error')
            }

            if (mailTemplate) {
                // before the user is created
                checkRequestHost(req)
            }

            if (email) {
                email = email.trim()
            }

            const options = {override: false}

            meta = meta && meta.constructor !== Object ? JSON.parse(meta) : {}
            // only keys a user may set himself (not e.g. virtualId or mobileVerified)
            meta = applyUserMetaWhitelist(meta, null, await getUserMetaWhitelist(db, domain)).meta

            const newUserData = {username, email, password, meta, domain}
            if (Hook.hooks['beforeSignUp'] && Hook.hooks['beforeSignUp'].length) {
                for (let i = 0; i < Hook.hooks['beforeSignUp'].length; ++i) {
                    await Hook.hooks['beforeSignUp'][i].callback({
                        context,
                        options,
                        mailTemplate,
                        mailSubject,
                        mailUrl,
                        db,
                        newUserData,
                        /* the following parameters are deprecated use newUserData object instead */
                        password,
                        username,
                        email,
                        meta,
                        domain
                    })
                }
            }

            const insertResult = await createUser({db, context, ...newUserData}, options)

            if (insertResult.ops && insertResult.ops.length > 0) {
                if (mailTemplate) {
                    sendConfirmationMail(db, req, {
                        user: {email, username, meta, signupToken: insertResult.ops[0].signupToken},
                        mailUrl, mailTemplate, mailSubject, fromEmail, fromName, replyTo
                    })
                }
                const result = await auth.createToken({username: email, password, domain, db, context})


                if (USE_COOKIES && result.token) {
                    setAuthCookies(result, req, req.res)

                    // delete token because it is handled by cookies
                    delete result.token
                }


                return result
            }
        },
        updateUser: async ({_id, username, email, password, picture, language, emailConfirmed, blocked, requestNewPassword, role, junior, meta, domain, hostrule, group, setting}, req) => {
            const {context} = req
            Util.checkIfUserIsLoggedIn(context)
            // an ObjectId if called by bulkEdit
            _id = String(_id)

            if(!await Util.userHasAccessRights(db,context,{typeName:'User', access:'update'})){
                throw new Error('Benutzer hat keine Berechtigung um Benutzer zu bearbeiten')
            }

            if (email) {
                email = email.trim()
            }
            username = normalizeUsername(username)

            const user = {}
            const errors = []
            const userCollection = db.collection('User')

            if (language !== undefined) {
                user.language = language
            }

            if (emailConfirmed !== undefined) {
                user.emailConfirmed = emailConfirmed
            }
            if (blocked !== undefined) {
                user.blocked = blocked
            }
            if (requestNewPassword !== undefined) {
                user.requestNewPassword = requestNewPassword
            }
            if (picture !== undefined) {
                user.picture = picture ? new ObjectId(picture) : null
            }

            if (username) {
                // Validate Username
                const existingUser = (await userCollection.findOne({
                    domain: domain ? domain : undefined,
                    $or: [{username}]
                }))
                if (existingUser != null && existingUser._id.toString() !== _id) {
                    //errors.push({key: 'usernameError', message: `Username ${username} already taken`, messageKey:'username.taken'})
                    throw new ApiError(`Username ${username} already taken`, 'username.taken')
                } else {
                    user.username = username
                }
            }

            if (email) {
                // Validate Email Address
                if (!Util.validateEmail(email)) {
                    errors.push({key: 'emailError', message: 'Email is not valid'})
                } else {
                    const existingUser = (await userCollection.findOne({
                        domain: domain ? domain : undefined,
                        $or: [{email}]
                    }))
                    if (existingUser != null && existingUser._id.toString() !== _id) {
                        throw new ApiError(`Email ${email} already taken`, 'email.taken')
                    } else {
                        user.email = email
                    }
                }
            }


            if (password) {
                // Validate Password
                const err = Util.validatePassword(password, context)
                if (err.length > 0) {
                    errors.push({key: 'passwordError', message: 'Invalid Password: \n' + err.join('\n')})
                } else {
                    user.password = await Util.hashPasswordAsync(password)
                    if(user.requestNewPassword===undefined) {
                        user.requestNewPassword = false
                    }
                }
            }

            if (errors.length > 0) {
                throw new ValidationError(errors)
            }

            if (role) {
                const roleEntry = await Util.getUserRoles(db, role)

                if(['subscriber',context.role].indexOf(roleEntry.name)<0 &&
                    !await Util.userHasCapability(db, context, CAPABILITY_MANAGE_USER_ROLE)) {
                    await Util.checkIfUserHasCapability(db, context, CAPABILITY_MANAGE_SAME_GROUP)
                    // nobody can assign more rights than he has himself
                    if (!await isRoleWithinOwn(db, context, roleEntry)) {
                        throw new ApiError('Role has more rights than your own role')
                    }
                }
                user.role = new ObjectId(role)
            }
            if (junior !== undefined) {
                await Util.checkIfUserHasCapability(db, context, CAPABILITY_MANAGE_USER_ROLE)
                user.junior = []
                if (junior) {
                    junior.forEach(sup => {
                        user.junior.push(new ObjectId(sup))
                    })
                }
            }
            if (setting !== undefined) {
                user.setting = []
                if (setting) {
                    setting.forEach(s => {
                        user.setting.push(new ObjectId(s))
                    })
                }
            }


            const userCanManageOthers = await Util.userHasCapability(db, context, CAPABILITY_MANAGE_OTHER_USERS)
            const match = {_id: new ObjectId(_id)}

            // values before the update for the checks below - users with manage_other_users need none of them
            const current = userCanManageOthers ? null :
                await userCollection.findOne(match, {projection: {role: 1, group: 1, meta: 1, domain: 1}})

            if (!userCanManageOthers && _id !== context.id) {

                const userCanManageSameGroup = await Util.userHasCapability(db, context, CAPABILITY_MANAGE_SAME_GROUP)

                if (userCanManageSameGroup) {
                    match.group = {$in: (context.group || []).map(f => new ObjectId(f))}
                    // otherwise the password of a user with more rights could be changed
                    if (current && !await isRoleWithinOwn(db, context, await Util.getUserRoles(db, current.role))) {
                        throw new ApiError('User has more rights than you')
                    }
                } else {
                    throw new ApiError('User can not change other users')
                }
            }

            if (group !== undefined) {
                await Util.checkIfUserHasCapability(db, context, CAPABILITY_MANAGE_USER_GROUP)

                let newGroupIds
                if (userCanManageOthers) {
                    newGroupIds = [...new Set((group || []).map(String))]
                } else {
                    const {ids, hasCommonGroup} = await resolveGroupIds(db, context, group, current && current.group)
                    // make sure edit user has at lease on common group
                    if (!hasCommonGroup) {
                        throw new ApiError('User must be in the same group to change other users group.')
                    }
                    newGroupIds = ids
                }

                user.group = newGroupIds.map(f => new ObjectId(f))
            }



            if( userCanManageOthers ) {
                if (domain !== undefined) {
                    user.domain = domain
                }

                if (hostrule !== undefined) {
                    // stored the way it is read (api/util/hostruleAccess.mjs), null stays null
                    user.hostrule = hostrule === null ? null : parseHostruleKeys(hostrule).join(',')
                }
            }


            if (meta !== undefined && meta !== null) {
                if (meta.constructor === Object) {
                    user.meta = meta
                } else {
                    user.meta = JSON.parse(meta)
                }
            }

            if (!userCanManageOthers && _id === context.id) {
                // own account: same limits as updateMe
                delete user.emailConfirmed
                delete user.blocked
                if (user.meta !== undefined) {
                    user.meta = applyUserMetaWhitelist(user.meta, current && current.meta,
                        await getUserMetaWhitelist(db, current && current.domain)).meta
                }
            }

            // e.g. for synchronisations of external systems (changed since)
            user.modifiedAt = Date.now()

            const payload = {}
            await HookAsync.call('typeBeforeUpdate', {type: 'User', params: match, data: user, db, context, payload})

            const update = {$set: user}
            if (user.password) {
                // ends all existing logins of this user
                update.$inc = {tokenVersion: 1}
            }
            // a hook (e.g. the history) can ask for the values before the update (payload.returnPrevious: projection)
            const result = await userCollection.findOneAndUpdate(match, update, payload.returnPrevious ?
                {returnDocument: 'before', projection: payload.returnPrevious, includeResultMetadata: true} :
                {returnOriginal: false, includeResultMetadata: true})
            if (result.ok !== 1) {
                throw new ApiError('User could not be changed')
            }
            if (payload.returnPrevious) {
                payload.previous = result.value
            }
            Hook.call('typeUpdated', {type: 'User', data:user, db, context, payload})


            // clear cache
            Util.clearUserCache(_id, username)

            if (user.password) {
                await renewOwnLogin(db, req, _id)
            }

            return result.value

        },
        createUserRole: async ({name, prettyName, ownerGroup, capabilities, setting}, req) => {
            await Util.checkIfUserHasCapability(db, req.context, CAPABILITY_MANAGE_USER_ROLE)

            return await GenericResolver.createEntity(db, req, 'UserRole', {
                name,
                prettyName,
                ownerGroup:(ownerGroup?ownerGroup.reduce((o,id)=>{o.push(new ObjectId(id));return o},[]):ownerGroup),
                capabilities,
                setting: (setting?setting.map(_id=>(new ObjectId(_id))):setting)
            })
        },
        createUserSetting: async ({name}, req) => {
            return await GenericResolver.createEntity(db, req, 'UserSetting', {
                name
            })
        },
        updateUserRole: async ({_id, name, prettyName, ownerGroup, capabilities,setting}, {context}) => {
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_MANAGE_USER_ROLE)
            return await GenericResolver.updateEnity(db, context, 'UserRole', {
                _id,
                name,
                prettyName,
                capabilities,
                ownerGroup:(ownerGroup?ownerGroup.reduce((o,id)=>{o.push(new ObjectId(id));return o},[]):ownerGroup),
                setting: (setting?setting.map(_id=>(new ObjectId(_id))):setting)
            })

        },
        updateUserSetting: async ({_id, name, createdBy}, {context}) => {
            return await GenericResolver.updateEnity(db, context, 'UserSetting', {
                _id,
                name,
                createdBy:(createdBy?new ObjectId(createdBy):createdBy)
            })

        },
        updateMe: async ({password, passwordConfirm, role, ...user}, req) => {
            const {context} = req
            Util.checkIfUserIsLoggedIn(context)

            // role is intentionally destructured out and never written: a user must not change
            // their own role here (that would be privilege escalation up to administrator).
            // Role changes go through updateUser, which checks the capability. See also the
            // removed `role` field in the updateMe schema (api/schema/user.mjs).

            if(!await Util.userHasAccessRights(db,context,{typeName:'User', access:'update'})){
                throw new Error('Benutzer hat keine Berechtigung um Benutzer zu beabeiten')
            }

            const userCollection = db.collection('User')
            if (user.username !== undefined) {
                user.username = normalizeUsername(user.username)
                if (!user.username) {
                    // never store an empty username
                    delete user.username
                }
            }

            // usernames are unique over all domains, emails only within the domain (same as in createUser)
            // only check what is changed, an empty $or would match any user (e.g. when only the language is changed)
            const takenQuery = []
            if (user.username !== undefined) takenQuery.push({'username': user.username})
            if (user.email !== undefined) takenQuery.push({'email': user.email, domain: userDomainMatch(context.domain)})
            const existingUser = takenQuery.length > 0 ?
                await userCollection.findOne({_id: {$ne: new ObjectId(context.id)}, $or: takenQuery}, {projection: {_id: 1}}) : null
            if (existingUser) {
                throw new ApiError(`Username or Email already taken`, 'username.taken')
            } else {


                if (user.picture !== undefined) {
                    user.picture = user.picture && ObjectId.isValid(user.picture) ? new ObjectId(user.picture) : null
                }


                if (user.meta !== undefined) {
                    // the browser sends the whole meta: only allowed keys are taken, all others keep
                    // the value from the db (written by the server, e.g. virtualId, mobileVerified)
                    const current = await userCollection.findOne({_id: new ObjectId(context.id)}, {projection: {meta: 1, domain: 1}})
                    const {meta, ignored} = applyUserMetaWhitelist(JSON.parse(user.meta), current && current.meta,
                        await getUserMetaWhitelist(db, current && current.domain))
                    if (ignored.length > 0) {
                        console.warn(`updateMe: meta keys not in UserMetaWhitelist ignored for ${context.username}: ${ignored.join(', ')}`)
                    }
                    user.meta = meta
                }

                if (password && passwordConfirm) {
                    user.password = await validateAndHashPassword({password, passwordConfirm, context})
                }

                // e.g. for synchronisations of external systems (changed since), same as updateUser
                user.modifiedAt = Date.now()

                const update = {$set: user}
                if (user.password) {
                    // ends all other logins of this user
                    update.$inc = {tokenVersion: 1}
                }
                const result = await userCollection.findOneAndUpdate({_id: new ObjectId(context.id)}, update, { includeResultMetadata: true })
                if (result.ok !== 1) {
                    throw new ApiError('User could not be changed')
                }

                // clear cache
                Util.clearUserCache(context.id)

                if (user.password) {
                    await renewOwnLogin(db, req, context.id)
                }

                return result.value
            }
        },
        updateNote: async ({_id, value}, {context}) => {
            Util.checkIfUserIsLoggedIn(context)

            if(!await Util.userHasAccessRights(db,context,{typeName:'User', access:'update'})){
                throw new Error('Benutzer hat keine Berechtigung um Benutzer zu bearbeiten')
            }

            const userCollection = db.collection('User')
            var result = null
            if (!_id) {
                throw new Error('Note id is missing')
            } else {
                result = (await userCollection.updateOne({
                    _id: new ObjectId(context.id),
                    'note._id': new ObjectId(_id)
                }, {$set: {'note.$.value': value}}))
                if (result.matchedCount === 1) {
                    if (result.modifiedCount !== 1) {
                        //throw new Error('Note was not modified')
                    }
                } else {
                    throw new Error('User or Note doesn\'t exist')
                }
            }

            return {value: value, _id: _id}
        },
        createNote: async ({value}, {context}) => {
            Util.checkIfUserIsLoggedIn(context)

            if(!await Util.userHasAccessRights(db,context,{typeName:'User', access:'update'})){
                throw new Error('Benutzer hat keine Berechtigung um Benutzer zu bearbeiten')
            }

            if (!value) value = ''

            const userCollection = db.collection('User')
            const _id = new ObjectId()
            let result = (await userCollection.updateOne({_id: new ObjectId(context.id)}, {
                $push: {
                    note: {
                        value: value,
                        _id: _id
                    }
                }
            }))

            if (result.modifiedCount !== 1) {
                throw new Error('Note was not inserted')
            }

            return {value: value, _id: _id}
        },
        deleteNote: async ({_id}, {context}) => {
            Util.checkIfUserIsLoggedIn(context)

            if(!await Util.userHasAccessRights(db,context,{typeName:'User', access:'update'})){
                throw new Error('Benutzer hat keine Berechtigung um Benutzer zu bearbeiten')
            }

            const userCollection = db.collection('User')

            var result = null
            if (!_id) {
                throw new Error('Note id is missing')
            } else {
                result = (await userCollection.updateOne({_id: new ObjectId(context.id)}, {$pull: {note: {_id: new ObjectId(_id)}}}))

                if (result.matchedCount === 1) {
                    if (result.modifiedCount !== 1) {
                        throw new Error('Note doesn\'t exist')
                    }
                } else {
                    throw new Error('User doesn\'t exist')
                }
            }

            return {value: '', _id: _id}
        },
        deleteUser: async ({_id}, {context}) => {
            const result = await GenericResolver.deleteEnity(db, context, 'User', {_id})
            // the cached user would otherwise keep the login alive (see userSession.mjs)
            Util.clearUserCache(_id)
            return result
        },
        deleteUsers: async ({_id}, {context}) => {
            const result = await GenericResolver.deleteEnities(db, context, 'User', {_id})
            ;(_id || []).forEach(id => Util.clearUserCache(id))
            return result
        },
        deleteUserRole: async ({_id}, {context}) => {
            return GenericResolver.deleteEnity(db, context, 'UserRole', {_id})
        },
        deleteUserRoles: async ({_id}, {context}) => {
            return GenericResolver.deleteEnities(db, context, 'UserRole', {_id})
        },
        deleteUserSetting: async ({_id}, {context}) => {
            return GenericResolver.deleteEnity(db, context, 'UserSetting', {_id})
        },
        deleteUserSettings: async ({_id}, {context}) => {
            return GenericResolver.deleteEnities(db, context, 'UserSetting', {_id})
        }
    }
})
