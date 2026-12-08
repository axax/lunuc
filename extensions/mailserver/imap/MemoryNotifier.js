'use strict';

let EventEmitter = require('events').EventEmitter;

// Expects that the folder listing is a Map

// max entries kept per folder journal
const MAX_JOURNAL_LENGTH = 2000

class MemoryNotifier extends EventEmitter {
    constructor(options) {
        super()

        let logfunc = (...args) => {
            let level = args.shift() || 'DEBUG';
            let message = args.shift() || '';

            console.log([level].concat(message || '').join(' '), ...args); // eslint-disable-line no-console
        };

        this.logger = options.logger || {
            info: logfunc.bind(null, 'INFO'),
            debug: logfunc.bind(null, 'DEBUG'),
            error: logfunc.bind(null, 'ERROR')
        };

        this._listeners = new EventEmitter();
        this._listeners.setMaxListeners(50);

        this._sessionFolders = {}

        EventEmitter.call(this);
    }

    /**
     * Registers an event handler for mailbox:username events
     *
     * @param {String} username
     * @param {String} mailbox
     * @param {Function} handler Function to run once there are new entries in the journal
     */
    addListener(session, handler) {
        this._listeners.addListener(session.user.id.toString(), handler);
    }

    /**
     * Unregisters an event handler for mailbox:username events
     *
     * @param {String} username
     * @param {String} mailbox
     * @param {Function} handler Function to run once there are new entries in the journal
     */
    removeListener(session, handler) {
        // the journal belongs to the folder, not to a session: it must survive
        // when the session that happened to create it logs out
        this._listeners.removeListener(session.user.id.toString(), handler);
    }

    /**
     * Adds entries to the journal of a folder.
     *
     * Every entry should carry the modseq that was assigned in the database
     * (message modseq or a value reserved via incrementFolderCounters). Sessions
     * start with the db modifyIndex on SELECT and compare against these values,
     * so journal modseqs and db modseqs must come from the same counter.
     */
    addEntries(session, folder, entries, callback) {
        if (!folder) {
            return callback(null, new Error('Selected mailbox does not exist'));
        }

        if (entries && !Array.isArray(entries)) {
            entries = [entries]
        } else if (!entries || !entries.length) {
            return callback(null, false)
        }

        const folderId = folder._id.toString()
        if (!this._sessionFolders[folderId]) {
            this._sessionFolders[folderId] = {journal: []}
        }
        const journal = this._sessionFolders[folderId].journal

        entries.forEach(entry => {
            if (typeof entry.modseq !== 'number') {
                // fallback only, callers are expected to pass the db modseq
                const last = journal.length ? journal[journal.length - 1].modseq : 0
                entry.modseq = Math.max(last, Number(folder.modifyIndex) || 0) + 1
                this.logger.error('MemoryNotifier: entry without modseq for folder %s, using %s', folderId, entry.modseq)
            }
            journal.push(entry)
        });

        // keep memory bounded
        if (journal.length > MAX_JOURNAL_LENGTH) {
            journal.splice(0, journal.length - MAX_JOURNAL_LENGTH)
        }

        setImmediate(callback)
    }

    /**
     * Sends a notification that there are new updates in the selected mailbox
     *
     * @param {String} username
     * @param {Object} payload
     */
    fire(username, payload) {
        setImmediate(() => {
            this._listeners.emit(username, payload)
        })
    }


    getUpdates(folderObjectId, modifyIndex, callback) {
        modifyIndex = Number(modifyIndex) || 0;

        if (!folderObjectId) {
            return callback(null, 'NONEXISTENT');
        }
        const folderId = folderObjectId.toString()
        const sessionFolder = this._sessionFolders[folderId] || {journal: []}

        // filter instead of walking back and stopping at the first older entry:
        // entries of parallel connections can be journaled slightly out of order
        return callback(null, sessionFolder.journal.filter(entry => entry.modseq > modifyIndex))
    }
}

module.exports = MemoryNotifier;