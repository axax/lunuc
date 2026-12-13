// queries only used in the admin ui (kept out of ./index.mjs, which is part of the main bundle)
export const COMMAND_QUERY = 'query run($command:String!,$sync:Boolean){run(command:$command,sync:$sync){response}}'
