/**
 * Styles of the inline editor (outlines of rows / cols, empty elements, invisible elements ...).
 * The background / text color of the preview area are in PREVIEW_STYLE: they apply in the admin layout of a page
 * also with the inline editor switched off (otherwise a page without own text color inherits the light text of
 * the dark admin theme and the text changes its color when the edit mode is switched).
 * They are no longer part of the style of a page: they are added as first <style> of the document while
 * at least one JsonDomHelper is mounted (util/editorStyle.js), so only pages that can be edited get them.
 *
 * Goal: the page looks in the editor like the live page, the markers take no space (outline instead of border),
 * do not change the display of the elements and never replace a background of the page (outline / inset shadow).
 * A page can overwrite the rules in its own style (same specificity is enough, the page style comes later),
 * so avoid !important here. Exception: the gap around containers is forced.
 * Pages adjust the editor styles with variables (e.g. for a dark design):
 *   --editor-content-bg        background of the preview area in the admin (default #fff),
 *                              e.g. html[data-theme="dark"]{ --editor-content-bg:#262624 }; a page with its own
 *                              background on body sets main[data-layout-content=true]{ --editor-content-bg:transparent }
 *   --editor-content-color     text color of the preview area (default #000), to set together with the background
 *   --editor-container-padding gap around rows / containers (default 0.5rem), e.g. 0 for none
 *   --editor-container-bg      tint of rows / containers (inset shadow over the background of the page)
 *   --editor-outline           color of the dashed outline of the cols
 *   --editor-empty-bg          tint of empty elements
 *   --editor-custom-outline    outline of custom elements
 *   --editor-query-outline     outline of query elements
 *   --editor-empty-label       text in empty elements (default 'leer', none: '')
 *   --editor-invisible-outline color of the outline of invisible elements
 */
/* preview area of the page in the admin, in the document while the admin layout of a page (CmsViewEditorContainer)
   is mounted, with and without inline editor (util/editorStyle.js) */
export const PREVIEW_STYLE = `main[data-layout-content=true]{
  background-color:var(--editor-content-bg, #fff);
  /* text color to the background: otherwise a page without own text color inherits the light text of the
     dark admin theme and is not readable on the white background */
  color:var(--editor-content-color, #000);
}
`

export const EDITOR_STYLE = `[data-force-inline-editor=true]{
  padding:0.75rem;
}
[_inlineeditor=true]{
  &[contenteditable=true]{
    outline:none;
  }
  &.row,
  &[data-element-key="container"],
  &[data-element-key="background"],
  &[data-element-key="query"],
  &[data-element-key="grid"],
  &[data-element-key="gallery"],
  &[data-element-key="custom"]{
    /* always a gap around containers in the editor (!important), changed with the variable */
    padding:var(--editor-container-padding, 0.5rem) !important;
    /* tint as inset shadow: it lies over the background (color, image) of the page instead of replacing it */
    box-shadow:inset 0 0 0 100vmax var(--editor-container-bg, rgba(128,128,128,0.06));
    > .col[_inlineeditor=true]{
      /* outline instead of border: no space, the cols break like on the live page */
      outline:1px dashed var(--editor-outline, rgba(128,128,128,0.45));
      outline-offset:-1px;
    }
  }
  /* markers as outline, never as background: the background (image) of the page must stay visible */
  &[data-element-key="customElement"],
  &[data-element-key="custom"]{
    outline:1px dashed var(--editor-custom-outline, rgba(220,38,38,0.6));
    outline-offset:-1px;
  }
  &[data-element-key="query"]{
    outline:1px dotted var(--editor-query-outline, rgba(128,128,128,0.8));
    outline-offset:-1px;
  }
  &[data-element-key="richText"]{
    padding-left:1px;
  }
  /* invisible elements (hidden for visitors): faded with an outline, background and content stay visible */
  &[data-is-invisible="true"]{
    opacity:0.55;
    outline:2px dashed var(--editor-invisible-outline, rgb(234,179,8));
    outline-offset:-2px;
  }
}
/* empty elements: a minimal size so they can be selected, the display stays the same. Only block / text
   elements: empty inline elements (i, span ...) are mostly icons (content in ::before), void elements (img,
   input, hr) have no content anyway. Not nested: the css preprocessor splits the commas in :is() */
[_inlineeditor=true][data-isempty=true]:is(h1,h2,h3,h4,h5,h6,p,div,section,article,header,footer,nav,aside,ul,ol,li,blockquote,figure,figcaption,td,th,a){
  min-height:1rem;
  min-width:1rem;
  box-shadow:inset 0 0 0 100vmax var(--editor-empty-bg, rgba(255,0,0,0.12));
}
/* inline elements ignore min-width / min-height */
[_inlineeditor=true][data-isempty=true]:is(a){
  display:inline-block;
}
/* label only for empty text elements without class (not for e.g. empty cols / spacers; elements with a class
   may use their pseudo elements themselves, e.g. icons). ::after and :empty, which is updated while typing
   (data-isempty only after the next render) */
[_inlineeditor=true][data-isempty=true]:empty:not([class]):is(h1,h2,h3,h4,h5,h6,p,li,a,td,th,blockquote,figcaption)::after{
  content:var(--editor-empty-label, 'leer');
  font-size:0.7rem;
  opacity:0.5;
  pointer-events:none;
}
/* images without source: a minimal size so they can be selected, other images stay as on the live page */
img[_inlineeditor=true]:is(:not([src]),[src=""]){
  min-width:1rem;
  min-height:1rem;
  background-color:var(--editor-empty-bg, rgba(255,0,0,0.12));
}
[data-element-key="screenshot"]:has(img[data-loading="true"]){
  position:relative;
  &::before{
    content:'';
    position:absolute;
    top:50%;
    left:50%;
    width:48px;
    height:48px;
    margin:-24px 0 0 -24px;
    box-sizing:border-box;
    border:5px solid #fff;
    border-bottom-color:#ff3d00;
    border-radius:50%;
    animation:lunuc-editor-spin 1s linear infinite;
  }
}
@keyframes lunuc-editor-spin{
  to{
    transform:rotate(360deg);
  }
}
`
