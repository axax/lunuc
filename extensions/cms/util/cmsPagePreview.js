// size of a generated page preview (rwidth / rheight)
export const PREVIEW_WIDTH = 240, PREVIEW_HEIGHT = 160

export const getImageFromCmsPageItem = (item) => {
    if (item.public) {
        return `/lunucapi/generate/png?url=/${item.slug}${encodeURI('?preview=true')}&width=1200&height=800&rwidth=${PREVIEW_WIDTH}&rheight=${PREVIEW_HEIGHT}&cache=true&cacheExpire=${new Date(item.modifiedAt).getTime()}`
    } else {
        return `/lunucapi/system/genimage?width=120&height=80&text=Kein Bild&fontsize=1em`
    }
}
