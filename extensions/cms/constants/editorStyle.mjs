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
 *   --editor-invisible-outline color of the outline and the label of invisible elements
 *   --editor-invisible-label   text of the label on invisible elements (default 'Versteckt'; to hide the label:
 *                              [data-is-invisible="true"]::before{ display:none })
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
/* label "Versteckt" (eye-off icon + element key) in the top right corner (text starts mostly left) of invisible elements. Absolute, so it takes
   no space. The element needs a positioning context: in :where() (no specificity), so a position of the page
   (absolute, sticky ...) wins. Void elements (img, hr, input) have no pseudo elements and keep only the outline */
:where([_inlineeditor=true][data-is-invisible="true"]){
  position:relative;
}
[_inlineeditor=true][data-is-invisible="true"]::before{
  content:var(--editor-invisible-label, 'Versteckt');
  position:absolute;
  top:0;
  right:0;
  z-index:2;
  display:block;
  box-sizing:border-box;
  max-width:100%;
  overflow:hidden;
  text-overflow:ellipsis;
  white-space:nowrap;
  padding:1px 6px 1px 19px;
  border-radius:0 0 0 4px;
  font:600 10px/14px system-ui,-apple-system,sans-serif;
  letter-spacing:0.02em;
  text-transform:none;
  text-align:left;
  color:#000;
  background:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M9.9 4.2A10 10 0 0 1 12 4c5 0 9 4.5 10 8a13 13 0 0 1-2.2 3.6M6.6 6.6C4.3 8 2.7 10.2 2 12c1 3.5 5 8 10 8a10 10 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2M2 2l20 20'/%3E%3C/svg%3E") no-repeat 5px center / 11px 11px,var(--editor-invisible-outline, rgb(234,179,8));
  pointer-events:none;
}
[_inlineeditor=true][data-is-invisible="true"][data-element-key]::before{
  content:var(--editor-invisible-label, 'Versteckt') ' · ' attr(data-element-key);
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
/* empty elements directly in a row that are no col (e.g. an empty link next to the cols): in the flex row the
   min-width / label would take a column slot and push the cols to the next line (on the live page they have
   no width). In the editor they get an own line over the full width, the cols stay as on the live page */
.row > [_inlineeditor=true][data-isempty=true]:not(.col){
  display:block;
  flex:0 0 100%;
  width:100%;
  max-width:100%;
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
