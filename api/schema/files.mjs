// file browser of the admin (/admin/files, client/containers/FilesContainer.js), impl. api/resolver/files.mjs and api/resolver/git.mjs
export const filesSchemaRaw = `

    # details of a file / folder (context menu "Info"), git: only in spaces that are a repository
    type FileGitInfo {
        tracked: Boolean
        ignored: Boolean
        status: String
        commits: Int
        lastCommit: SystemUpdateCommit
    }

    type FileInfo {
        path: String!
        absPath: String
        name: String
        type: String
        size: Float
        mode: String
        permissions: String
        owner: String
        created: Float
        modified: Float
        accessed: Float
        changed: Float
        target: String
        targetType: String
        entries: Int
        dirSize: Float
        mime: String
        lines: Int
        lineEnding: String
        encoding: String
        width: Int
        height: Int
        git: FileGitInfo
    }

    type FileTokenLink {
        token: String
    }

    # all files of a space (quick open), paths relative to the space
    type FileIndex {
        paths: [String]
        truncated: Boolean
    }

    type FileSpace {
        value: String!
        name: String!
        root: String!
        system: Boolean
        project: Boolean
        # project added in the admin (can be removed from the list again)
        removable: Boolean
        # repository: git: true, vcs: 'git' or 'hg'
        git: Boolean
        vcs: String
    }

    type FileDir {
        name: String!
        path: String!
        vcs: String
    }

    type FileDirList {
        path: String!
        parent: String
        home: String
        vcs: String
        dirs: [FileDir]
    }

    type FileEntry {
        name: String!
        type: String!
        size: Float
        mtime: Float
        mode: String
        target: String
        targetType: String
    }

    type FileList {
        dir: String!
        entries: [FileEntry]
        truncated: Boolean
    }

    type FileContent {
        path: String!
        content: String
        size: Float
        mtime: Float
        mode: String
        owner: String
        writable: Boolean
        binary: Boolean
        tooLarge: Boolean
        hasBackup: Boolean
    }

    type FileSearchHit {
        path: String!
        line: Int
        text: String
        count: Int
    }

    type FileSearchResult {
        hits: [FileSearchHit]
        truncated: Boolean
        timedOut: Boolean
    }

    type FileWriteResult {
        path: String!
        mtime: Float
        size: Float
        backup: Boolean
    }

    type FileOperationResult {
        status: String
        path: String
    }

    # git panel of the file browser (api/resolver/git.mjs); commits use SystemUpdateCommit (api/schema/system.mjs)
    type GitFileStatus {
        path: String!
        index: String
        worktree: String
        origPath: String
    }

    type GitStatus {
        branch: String
        upstream: String
        ahead: Int
        behind: Int
        initial: Boolean
        detached: Boolean
        files: [GitFileStatus]
        truncated: Boolean
        fetchError: String
        vcs: String
    }

    # label of a commit in the history: branch (head of it), remote branch, tag, bookmark (hg)
    type GitRef {
        name: String!
        type: String
        current: Boolean
        closed: Boolean
    }

    type GitGraphCommit {
        hash: String!
        shortHash: String
        parents: [String]
        author: String
        date: String
        subject: String
        # named branch (hg), revision number (hg), commit closes its branch (hg)
        branch: String
        rev: Int
        closes: Boolean
        refs: [GitRef]
    }

    type GitGraph {
        commits: [GitGraphCommit]
        # commit of the working directory
        head: String
        vcs: String
    }

    type GitFileBase {
        path: String!
        content: String
        exists: Boolean
        binary: Boolean
        tooLarge: Boolean
    }

    type GitCommitResult {
        commit: SystemUpdateCommit
        pushed: Boolean
        pushError: String
    }

    # copy of a file before it was discarded: hash of a blob written with git hash-object (removed by git gc
    # after about two weeks), no hash = the file did not exist (it was deleted in the working tree)
    type GitBackupFile {
        path: String!
        hash: String
        mode: String
    }

    input GitBackupFileInput {
        path: String!
        hash: String
        mode: String
    }

    type GitBranch {
        name: String!
        upstream: String
        current: Boolean
        remote: Boolean
        closed: Boolean
        head: String
    }

    type GitLog {
        commits: [SystemUpdateCommit]
        # full message of HEAD (amend)
        headMessage: String
    }

    type GitCommitFile {
        path: String!
        status: String
        origPath: String
    }

    type GitDiscardResult {
        restored: [String]
        removed: [String]
        backup: [GitBackupFile]
    }

    type GitRestoreResult {
        restored: [String]
        failed: [String]
    }

    type GitResult {
        status: String
        output: String
    }

    # access token of the https remote (api/util/vcs/credentials.mjs), the token itself is never returned
    type GitCredential {
        remote: String
        host: String
        # https remote without credentials in the url
        supported: Boolean
        tokenSet: Boolean
        username: String
        masked: String
    }

    type Query {
        gitStatus(space: String!, fetch: Boolean): GitStatus
        gitFileBase(space: String!, path: String!, ref: String): GitFileBase
        gitLog(space: String!, limit: Int, skip: Int): GitLog
        gitGraph(space: String!, branch: String, limit: Int, skip: Int): GitGraph
        gitCommitFiles(space: String!, hash: String!): [GitCommitFile]
        gitBranches(space: String!): [GitBranch]
        gitDiffText(space: String!, paths: [String]!): String
        gitCredential(space: String!): GitCredential
        fileIndex(space: String!): FileIndex
        fileInfo(space: String!, path: String!, dirSize: Boolean): FileInfo
        fileTokenLink(space: String!, path: String!): FileTokenLink
        fileSpaces: [FileSpace]
        fileDirs(path: String): FileDirList
        listFiles(space: String!, dir: String): FileList
        readFile(space: String!, path: String!, backup: Boolean): FileContent
        searchFiles(space: String!, dir: String, text: String!): FileSearchResult
    }

    type Mutation {
        gitCommit(space: String!, paths: [String]!, message: String!, push: Boolean, amend: Boolean): GitCommitResult
        gitCheckout(space: String!, branch: String!, create: Boolean): GitResult
        gitDiscard(space: String!, paths: [String]!): GitDiscardResult
        gitRestoreBackup(space: String!, files: [GitBackupFileInput]!): GitRestoreResult
        gitIgnore(space: String!, pattern: String!): GitResult
        gitPush(space: String!): GitResult
        gitPull(space: String!): GitResult
        gitRepairAmended(space: String!): GitResult
        gitSetCredential(space: String!, username: String, token: String): GitCredential
        fileProjectAdd(path: String!): FileOperationResult
        fileProjectRemove(path: String!): FileOperationResult
        writeFile(space: String!, path: String!, content: String!, expectedMtime: Float, backup: Boolean, force: Boolean): FileWriteResult
        fileOperation(space: String!, path: String!, operation: String!, newName: String, target: String): FileOperationResult
        deleteFiles(space: String!, paths: [String]!): FileOperationResult
    }
`
