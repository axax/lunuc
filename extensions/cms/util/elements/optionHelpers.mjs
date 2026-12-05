import {
    CAPABILITY_MANAGE_CMS_PAGES
} from '../../constants/index.mjs'
import {_t} from '../../../../util/i18n.mjs'
import {COL_BREAKPOINTS} from '../columnLayout.mjs'

export const DEFAULT_TAB = 'elements.generalTab'
export const IMAGE_OPTIMIZATION_TAB = 'elements.imageTab'
export const MARGIN_TAB = 'elements.marginTab'
export const TRANSLATION_TAB = 'elements.translationTab'
export const MISC_TAB = 'elements.miscTab'
export const VISIBILITY_TAB = 'elements.visibilityTab'
export const EVENT_TAB = 'elements.eventTab'
export const EXTENDED_TAB = 'elements.extendedTab'
export const VIDEO_TAB = 'elements.videoTab'
export const SCREENSHOT_TAB = 'elements.screenshotTab'
export const SLIDES_TAB = 'elements.slidesTab'
export const ENTRIES_TAB = 'elements.entriesTab'
export const DATA_TAB = 'elements.dataTab'
export const TEMPLATE_TAB = 'elements.templateTab'
export const HTML_TAB = 'elements.htmlTab'
export const RESPONSIVE_TAB = 'elements.responsiveTab'
export const DIVIDER_TAB = 'elements.dividerTab'

// frozen: the projection is exported and shared across all element definitions,
// a consumer mutating it would corrupt every picker at once
export const MEDIA_PROJECTION = Object.freeze([
    // alt: alt text of the media library, copied when the image is picked (SmartImage uses it as alt)
    '_id', 'size', 'name', 'alt', 'group', 'src', 'mimeType',
    Object.freeze({'info': Object.freeze(['width', 'height'])})
])

/**
 * Spread into the image picker field: after an image was picked the size
 * (original width, max 1600px, same ratio), quality 90 and WebP are preset, unless an
 * option is already set or the image is an SVG.
 */
export const imagePickDefaults = (key) => ({
    imageDefaults: {
        widthKey: `${key}options_resize_width`,
        heightKey: `${key}options_resize_height`,
        webpKey: `${key}options_webp`,
        qualityKey: `${key}options_quality`
    }
})

export const imageOptions = (key, {srcKey} = {}) => {
    const options = imageOptionsAll(key, {srcKey})
    // several pictures (gallery, slider: the key points into a loop): one image section for all of them
    // makes no sense, the section is chosen per picture
    if (/\$(loop|for)_/.test(key)) {
        delete options[`${key}options_crop`]
    }
    return options
}

// width and height keep the aspect ratio while the lock button in the fields is closed (default): changing one of them
// calculates the other one (GenericForm.applyKeepRatio). Without values the ratio of the original image is used
const keepRatioOptions = (key, srcKey, dimension) => ({
    dimension,
    otherKey: `${key}options_resize_${dimension === 'width' ? 'height' : 'width'}`,
    lockKey: `${key}options_resize_keepratio`,
    srcKey: srcKey || `${key}src`
})

const imageOptionsAll = (key, {srcKey} = {}) => ({
    [`${key}options_resize_width`]: {
        label: _t('elements.image.resizeWidth'),
        thirdWidth: true,
        keepRatio: keepRatioOptions(key, srcKey, 'width'),
        tab: IMAGE_OPTIMIZATION_TAB
    },
    [`${key}options_resize_height`]: {
        label: _t('elements.image.resizeHeight'),
        thirdWidth: true,
        keepRatio: keepRatioOptions(key, srcKey, 'height'),
        tab: IMAGE_OPTIMIZATION_TAB
    },
    [`${key}options_quality`]: {
        type: 'number',
        uitype: 'slider',
        min: 1,
        max: 100,
        defaultValue: 90,
        label: _t('elements.image.quality'),
        thirdWidth: true,
        tab: IMAGE_OPTIMIZATION_TAB
    },
    [`${key}options_hint`]: {
        uitype: 'htmlParser',
        html: `<i style="display:block;margin:0.25rem 0 0.75rem;font-size:0.75rem;opacity:0.6;">${
            _t('elements.image.hint', {tab: _t(MARGIN_TAB)})
        }</i>`,
        tab: IMAGE_OPTIMIZATION_TAB
    },
    [`${key}options_webp`]: {
        type: 'Boolean',
        label: 'WebP',
        thirdWidth: true,
        tab: IMAGE_OPTIMIZATION_TAB
    },
    [`${key}options_resize_responsive`]: {
        type: 'Boolean',
        label: _t('elements.image.autoResponsive'),
        thirdWidth: true,
        tab: IMAGE_OPTIMIZATION_TAB
    },
    // state of the lock button in the width/height fields (GenericForm), locked unless set to false
    [`${key}options_resize_keepratio`]: {
        type: 'Boolean',
        invisible: true,
        tab: IMAGE_OPTIMIZATION_TAB
    },
    [`${key}options_crop`]: {
        uitype: 'imageCrop',
        advanced: true,
        label: _t('elements.image.crop'),
        resetLabel: _t('elements.image.cropReset'),
        srcKey: srcKey || `${key}src`,
        widthKey: `${key}options_resize_width`,
        heightKey: `${key}options_resize_height`,
        fullWidth: true,
        // re-render when the image or the target size changes
        dependsOnForm: true,
        tab: IMAGE_OPTIMIZATION_TAB
    },
    [`${key}options_position`]: {
        advanced: true,
        label: _t('elements.image.position'),
        thirdWidth: true,
        tab: IMAGE_OPTIMIZATION_TAB,
        enum: [
            {value: '', name: _t('elements.none')},
            'center',
            'north',
            'northeast',
            'east',
            'southeast',
            'south',
            'southwest',
            'west',
            'northwest',
            'entropy'
        ]
    },
    [`${key}options_format`]: {
        advanced: true,
        enum: [
            {value: '', name: _t('elements.image.noConversion')},
            'png', 'gif', 'jpeg'
        ],
        label: _t('elements.image.convertTo'),
        thirdWidth: true,
        tab: IMAGE_OPTIMIZATION_TAB
    },
    [`${key}options_removebg_tolerance`]: {
        advanced: true,
        type: 'number',
        uitype: 'slider',
        max: 300,
        min: 0,
        defaultValue: 0,
        label: _t('elements.image.removebg'),
        thirdWidth: true,
        tab: IMAGE_OPTIMIZATION_TAB
    },
    [`${key}options_flip`]: {
        advanced: true,
        type: 'Boolean',
        label: 'Flip (Vertical Y)',
        thirdWidth: true,
        tab: IMAGE_OPTIMIZATION_TAB
    },
    [`${key}options_flop`]: {
        advanced: true,
        type: 'Boolean',
        label: 'Flop (Horizontal X)',
        thirdWidth: true,
        tab: IMAGE_OPTIMIZATION_TAB
    },
    [`${key}options_noenlarge`]: {
        advanced: true,
        type: 'Boolean',
        label: _t('elements.image.noEnlarge'),
        thirdWidth: true,
        tab: IMAGE_OPTIMIZATION_TAB
    }
})

// load priority of a single image (prop fetchpriority). "high" for the main image at the top of the page
// (LCP): rendered without lazy loading and preloaded by the server in the html head (preloadLinks.mjs).
// Not for all images of a loop (gallery) - high priority for all of them would be wrong. Slider: only
// 'high' for its first image (data-fetchpriority, preloadLinks.mjs), the others are loaded later anyway
export const priorityOptions = (key, withLow = true) => ({
    [`${key}fetchpriority`]: {
        label: _t('elements.image.priority'),
        thirdWidth: true,
        tab: IMAGE_OPTIMIZATION_TAB,
        enum: [
            {value: '', name: _t('elements.image.priorityAuto')},
            {value: 'high', name: _t('elements.image.priorityHigh')},
            ...(withLow ? [{value: 'low', name: _t('elements.image.priorityLow')}] : [])
        ]
    }
})

export const lazyImageOptions = key => ({
    [`${key}lazyImage_width`]: {
        advanced: true,
        label: _t('elements.lazyImage.width'),
        tab: IMAGE_OPTIMIZATION_TAB
    },
    [`${key}lazyImage_height`]: {
        advanced: true,
        label: _t('elements.lazyImage.height'),
        tab: IMAGE_OPTIMIZATION_TAB
    }
})

export const trOptions = key => ({
    [`${key}tr`]: {
        label: _t('elements.languageDependent'),
        type: 'Boolean',
        tab: TRANSLATION_TAB,
        defaultValue: !!(_app_.languages && _app_.languages.length > 1),
        role: CAPABILITY_MANAGE_CMS_PAGES
    },
    [`${key}trGlobal`]: {
        label: _t('elements.tr.global'),
        type: 'Boolean',
        tab: TRANSLATION_TAB,
        role: CAPABILITY_MANAGE_CMS_PAGES
    },
    [`${key}trKey`]: {
        label: _t('elements.tr.key'),
        value: '__uid__',
        tab: TRANSLATION_TAB,
        role: CAPABILITY_MANAGE_CMS_PAGES
    },
    [`${key}trContext`]: {
        // typo fixed: "Plazhalter" -> "Platzhalter"
        label: _t('elements.tr.context'),
        value: '',
        tab: TRANSLATION_TAB,
        role: CAPABILITY_MANAGE_CMS_PAGES
    }
})

// technical options, shown in the tab "Erweitert"
export const classOptions = (key, tab) => ({
    [`${key}id`]: {
        label: 'ID',
        tab: tab || EXTENDED_TAB
    },
    [`${key}className`]: {
        label: _t('elements.cssClass'),
        tab: tab || EXTENDED_TAB,
        uitype: 'autosuggest',
        multipleSeparator: ' ',
        autosuggestUrl: '/lunucapi/autosuggest/classnames?slug=${props.slug}&s=%search%'
    },
    [`${key}style@custom`]: {
        label: 'CSS Style',
        fullWidth: true,
        tab: tab || EXTENDED_TAB
    }
})

export const invisibleOptions = key => ({
    [`${key}data-is-invisible`]: {
        fullWidth: true,
        type: 'Boolean',
        value: false,
        placeholder: _t('elements.hideElement'),
        label: _t('elements.hideElement'),
        tab: VISIBILITY_TAB
    }
})

/**
 * @param defaultValue  initial $observe value of the element
 * @param key           option key prefix, allows attaching observe options to a
 *                      nested child (e.g. 'c_0_$observe_') instead of the root.
 *                      NOTE: changing this on an existing element changes where
 *                      the value is persisted -> needs a content migration.
 */
export const observeOptions = (defaultValue = {}, key = '$observe_') => {
    const visibleWhenEnabled = {visible: `${key}if==true`}
    const base = {
        fullWidth: true,
        tab: VISIBILITY_TAB,
        role: CAPABILITY_MANAGE_CMS_PAGES
    }
    return {
        [`${key}if`]: {
            ...base,
            divider: true,
            type: 'Boolean',
            defaultValue: !!defaultValue.if,
            label: _t('elements.observe.enable')
        },
        [`${key}waitVisible`]: {
            ...base,
            type: 'Boolean',
            value: false,
            label: _t('elements.observe.waitVisible'),
            uistate: visibleWhenEnabled
        },
        [`${key}initialClass`]: {
            ...base,
            label: _t('elements.observe.initialClass'),
            uistate: visibleWhenEnabled
        },
        [`${key}visibleClass`]: {
            ...base,
            label: _t('elements.observe.visibleClass'),
            uistate: visibleWhenEnabled
        },
        [`${key}threshold`]: {
            ...base,
            label: 'Threshold',
            type: 'Float',
            uistate: visibleWhenEnabled
        },
        [`${key}delay`]: {
            ...base,
            label: _t('elements.observe.delay'),
            type: 'Float',
            uistate: visibleWhenEnabled
        },
        [`${key}backgroundImage`]: {
            ...base,
            type: 'Boolean',
            value: false,
            label: _t('elements.observe.backgroundImage'),
            uistate: visibleWhenEnabled
        },
        [`${key}passProps`]: {
            ...base,
            type: 'Boolean',
            value: false,
            label: _t('elements.observe.passProps'),
            uistate: visibleWhenEnabled
        },
        [`${key}flipMode`]: {
            ...base,
            type: 'Boolean',
            value: false,
            label: _t('elements.observe.filpFlop')
        }
    }
}

export const classLinkStylingOptions = key => ({
    [`${key}className@linkstyling`]: {
        label: _t('elements.linkStyling'),
        tab: DEFAULT_TAB,
        enum: [
            {value: '', name: _t('elements.none')},
            {value: ' underlined-link ', name: _t('elements.linkAnimation')}
        ]
    }
})

const colClasses = COL_BREAKPOINTS

// the 1..12 enum is constant per breakpoint - build it once instead of
// re-allocating 12 objects per column per breakpoint on every call
const COL_ENUMS = colClasses.reduce((acc, col) => {
    acc[col.short] = Object.freeze(
        Array.from({length: 12}, (_, i) => Object.freeze({
            value: ` col-${col.short}-${i + 1} `,
            name: i + 1
        }))
    )
    return acc
}, {})

const columnClassKey = (i, bp) => `c_${i}_p_className@${bp}`

export const classLayoutColumnOptions = (count, options = {}) => {
    const keys = {}
    for (const col of colClasses) {
        keys[col.short] = Array.from({length: count}, (_, i) => columnClassKey(i, col.short))
    }
    // visual editor (drag the dividers) - it edits the fields below, has no value of its own
    const obj = {
        columnLayout: {
            uitype: 'columnLayout',
            fullWidth: true,
            keys,
            breakpoints: colClasses,
            tab: RESPONSIVE_TAB,
            tabPosition: 0
        }
    }
    for (let i = 0; i < count; i++) {
        for (const col of colClasses) {
            obj[columnClassKey(i, col.short)] = {
                // the same values as dropdowns, behind "advanced options"
                advanced: true,
                fourthWidth: true,
                forceOverride: true,
                label: `${_t('elements.column')} ${i + 1}: ${col.long}`,
                value: options[col.short] ? ` col-${col.short}-${options[col.short]} ` : ' ',
                tab: RESPONSIVE_TAB,
                tabPosition: 0,
                enum: COL_ENUMS[col.short]
            }
        }
        obj[`c_${i}_p_className`] = {
            fullWidth: true,
            label: `${_t('elements.classOfColumn')} ${i + 1}`,
            value: '',
            tab: EXTENDED_TAB
        }
    }
    return obj
}

export const classIconListOptions = key => ({
    [`${key}className@icons`]: {
        label: 'Icon',
        tab: DEFAULT_TAB,
        enum: [
            {value: '', name: _t('elements.none')},
            {value: ' icon-phone ', name: _t('elements.icon.phone')},
            {value: ' icon-email ', name: 'Email'},
            {value: ' icon-pdf ', name: 'PDF'},
            {value: ' icon-click ', name: 'Click'},
            {value: ' icon-home ', name: 'Home'},
            {value: ' icon-pdf black-icon black ', name: _t('elements.icon.pdfBlack')},
            {value: ' icon-pdf push-icon-left black-icon black ', name: _t('elements.icon.pdfRightBlack')},
            {value: ' icon-right black-icon black ', name: _t('elements.icon.arrowBlack')},
            {value: ' icon-right push-icon-left black-icon black ', name: _t('elements.icon.arrowRightBlack')}
        ]
    }
})

export const classTextOptions = key => ({
    [`${key}className@text`]: {
        label: _t('elements.styling'),
        tab: DEFAULT_TAB,
        enum: [
            {value: '', name: _t('elements.none')},
            ...Array.from({length: 6}, (_, i) => ({
                value: ` h${i + 1} `,
                name: `${_t('elements.headline')} ${i + 1}`
            })),
            {value: ' strong ', name: _t('elements.bold')},
            {value: ' small ', name: _t('elements.small')},
            {value: ' blockquote ', name: 'Blockquote'}
        ]
    }
})

export const classLayoutOptions = (key, {tabPosition = 0} = {}) => ({
    [`${key}className@space`]: {
        label: _t('elements.columnSpacing'),
        thirdWidth: true,
        tab: DEFAULT_TAB,
        tabPosition,
        enum: [
            {value: ' row-space-2 ', name: _t('elements.small')},
            {value: ' row-space-4 ', name: _t('elements.medium')},
            {value: ' row-space-6 ', name: _t('elements.large')}
        ]
    },
    [`${key}className@align`]: {
        label: _t('elements.alignment'),
        thirdWidth: true,
        tab: DEFAULT_TAB,
        enum: [
            {value: '', name: _t('elements.without')},
            {value: ' vcenter ', name: _t('elements.vcenter')},
            {value: ' vend ', name: _t('elements.vend')}
        ]
    },
    [`${key}className@order`]: {
        label: _t('elements.order'),
        thirdWidth: true,
        tab: DEFAULT_TAB,
        enum: [
            {value: '', name: _t('elements.without')},
            {value: ' row-sm-reverse ', name: _t('elements.reverseOnMobile')}
        ]
    }
})

// predefined values for margins / padding (buttons in the field, a custom css value can still be typed in)
const spacingPresets = () => [
    {short: '0', name: _t('elements.spacing.none'), value: '0'},
    {short: 'S', name: _t('elements.spacing.small'), value: '1rem'},
    {short: 'M', name: _t('elements.spacing.medium'), value: '2rem'},
    {short: 'L', name: _t('elements.spacing.large'), value: '4rem'},
    {short: 'XL', name: _t('elements.spacing.xlarge'), value: '8rem'}
]

// one row with the four margins, padding below (css values, e.g. 2rem)
export const marginOptions = key => {
    const presets = spacingPresets()
    return {
        [`${key}style_marginTop`]: {label: _t('elements.marginTop'), fourthWidth: true, tab: MARGIN_TAB, presets},
        [`${key}style_marginBottom`]: {label: _t('elements.marginBottom'), fourthWidth: true, tab: MARGIN_TAB, presets},
        [`${key}style_marginLeft`]: {label: _t('elements.marginLeft'), fourthWidth: true, tab: MARGIN_TAB, presets},
        [`${key}style_marginRight`]: {label: _t('elements.marginRight'), fourthWidth: true, tab: MARGIN_TAB, presets},
        [`${key}style_padding`]: {label: _t('elements.padding'), tab: MARGIN_TAB, presets}
    }
}

export const alignmentOptions = key => ({
    [`${key}style_textAlign`]: {
        label: _t('elements.alignment'),
        enum: [
            {name: _t('elements.left'), value: 'left'},
            {name: _t('elements.right'), value: 'right'},
            {name: _t('elements.center'), value: 'center'}
        ],
        tab: DEFAULT_TAB
    }
})

export const eventOptions = key => ({
    [`${key}onClick`]: {
        fullWidth: true,
        uitype: 'json',
        height: '10rem',
        type: 'Object',
        label: 'onClick',
        tab: EXTENDED_TAB
    },
    [`${key}onChange`]: {
        fullWidth: true,
        uitype: 'json',
        height: '10rem',
        type: 'Object',
        label: 'onChange',
        tab: EXTENDED_TAB
    }
})

export const condition = () => ({
    $is: {
        label: _t('elements.condition'),
        tab: VISIBILITY_TAB,
        fullWidth: true
    }
})

export const styleIndented = () => ({
    'p_className@style': {
        label: _t('elements.indentation'),
        tab: DEFAULT_TAB,
        enum: [
            {value: '', name: _t('elements.none')},
            {value: ' indented ', name: _t('elements.indentedMedium')},
            {value: ' indented-small ', name: _t('elements.indentedSmall')},
            {value: ' indented-large ', name: _t('elements.indentedLarge')}
        ]
    }
})

/**
 * Builds the aspect ratio helper text for a width/height field.
 * FIX: the key is now respected - the old version hardcoded `c_0_p_*`, so the
 * hint never resolved for elements using another prefix (e.g. SmartImage `p_`).
 * Optional chaining prevents an exception when no image is selected.
 */
const aspectRatioHint = (key, srcKey, field) => {
    const other = field === 'width' ? 'height' : 'width'
    const info = `${srcKey}?.[_app_.lang]?.[0]?.info`
    return '${this.' + key + other + ' && ' + info + '?.' + field +
        '?_t("elements.aspectRatio",{' + other + ':' + key + other + ',' +
        field + ':(' + info + '.' + field + '/' + info + '.' + other + '*' +
        key + other + ').toFixed(2)}):""}'
}

/**
 * @param key     option key prefix (e.g. 'p_', 'c_0_p_', 'p_style_')
 * @param srcKey  optional key of the corresponding image field. Only when given
 *                the aspect ratio helper text is rendered (a <hr> has no src).
 */
export const sizeOptions = (key, {srcKey} = {}) => ({
    [`${key}width`]: {
        label: _t('elements.width'),
        tab: MARGIN_TAB,
        ...(srcKey ? {helperText: aspectRatioHint(key, srcKey, 'width')} : {})
    },
    [`${key}height`]: {
        label: _t('elements.height'),
        tab: MARGIN_TAB,
        ...(srcKey ? {helperText: aspectRatioHint(key, srcKey, 'height')} : {})
    }
})

// divider (<hr>): line height with presets S / M / L
const dividerHeightPresets = () => [
    {short: 'S', name: _t('elements.divider.thin'), value: '1px'},
    {short: 'M', name: _t('elements.divider.medium'), value: '3px'},
    {short: 'L', name: _t('elements.divider.thick'), value: '6px'}
]

// predefined line colors: text color of the page first (follows the design), then neutral and some accent colors
const dividerColorPresets = () => [
    {value: 'currentColor', name: _t('elements.divider.textColor')},
    '#ffffff', '#f2f2f2', '#d9d9d9', '#a6a6a6', '#7f7f7f', '#4a4a4a', '#262626', '#000000',
    '#c0392b', '#e67e22', '#f1c40f', '#27ae60', '#16a085', '#2980b9', '#8e44ad'
]

// a line with own color or height is drawn as filled bar (background = color) without the border of the browser /
// site hr style, otherwise an hr with height shows a box with inset border. Without color and height the <hr>
// keeps the style of the site (the derived values are empty)
const DIVIDER_ACTIVE = '_comp.p&&_comp.p.style&&(_comp.p.style.color||_comp.p.style.height)'
const dividerDerived = value => ({
    invisible: true,
    tab: DIVIDER_TAB,
    template: '${' + DIVIDER_ACTIVE + '?"' + value + '":""}'
})

/**
 * Options of the divider (<hr>): width, height (presets S / M / L) and color in an own tab.
 * Keys as before (p_style_width / p_style_height), existing dividers keep their values.
 */
export const dividerOptions = () => ({
    p_style_width: {
        label: _t('elements.width'),
        tab: DIVIDER_TAB
    },
    p_style_height: {
        label: _t('elements.height'),
        tab: DIVIDER_TAB,
        presets: dividerHeightPresets()
    },
    p_style_color: {
        label: _t('elements.divider.color'),
        uitype: 'color_picker',
        fullWidth: true,
        tab: DIVIDER_TAB,
        themeColors: true,
        presets: dividerColorPresets()
    },
    'p_style_border': dividerDerived('none'),
    'p_style_backgroundColor': dividerDerived('currentColor'),
    // without height a 1px line, so a line with only a color is visible
    'p_style_minHeight': dividerDerived('1px')
})

// image caption: in the general tab with the image, the caption field is only shown when enabled
export const imgFigureOptions = key => ({
    [`${key}wrapper`]: {
        label: _t('elements.imageWithCaption'),
        type: 'Boolean',
        defaultValue: false,
        fullWidth: true,
        tab: DEFAULT_TAB
    },
    [`${key}caption`]: {
        label: _t('elements.description'),
        uitype: 'html',
        fullWidth: true,
        localized: true,
        tab: DEFAULT_TAB,
        uistate: {visible: `${key}wrapper==true`}
    },
    [`${key}figureClassName`]: {
        label: _t('elements.figureClassName'),
        tab: EXTENDED_TAB
    }
})
