import {processById} from '../preprocessor.mjs'
import Util from '../../../api/util/index.mjs'
import {CAPABILITY_ADMIN_OPTIONS} from '../../../util/capabilities.mjs'

export default db => ({
    Query: {
        runPreProcessor: async ({_id, code}, {context}) => {
            // runs a script on the server: same capability as creating a PreProcessor (build.json)
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_ADMIN_OPTIONS)

            const result = await processById(_id, code, {db})
console.log(result)
            return {status: result.error?'error':'success', result: result.data, error: result.error?result.error.message:''}
        }
    }
})
