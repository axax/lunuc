// Parts of the admin with a chunk of their own.
// This file is in the admin chunk itself (loaded by loadAdminContainer in Routes.js): that way webpack knows that the
// admin chunk is always there already, and does not split or duplicate the modules that they have in common.
export const loadSystem = () => import(/* webpackChunkName: "adminSystem" */ '../../containers/SystemContainer')
export const loadFiles = () => import(/* webpackChunkName: "adminFiles" */ '../../containers/FilesContainer')
export const loadStaging = () => import(/* webpackChunkName: "adminStaging" */ '../../containers/StagingContainer')
