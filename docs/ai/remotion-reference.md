# Remotion videos (RemotionPlayer, renderRemotionVideo)

Animated videos as Remotion code. NOT for photorealistic footage or chart races.

## Where the video goes

**Default: an MP4 file.** Every video request - also "auf dieser Seite", "mit Controls" (the MP4 plays in a player with controls), "Lernvideo" - is rendered with renderRemotionVideo (factory source as `code`). NO CmsPage, NO component, NO page queries, do not ask.

**Only** if a CURRENT COMPONENT block is present, or the user explicitly asks to embed/show the video IN a web page/component: script registers the composition, template shows it (change format with CURRENT COMPONENT, else one new `<lunuc_component>` block, component §6 path A).

### The composition (factory)

For renderRemotionVideo, `code` is only the factory - the part after `_app_.remotionCompositions.Intro = ` below. In a page, the script registers it like this:

```js
_app_.remotionCompositions = _app_.remotionCompositions || {}

_app_.remotionCompositions.Intro = ({html, useCurrentFrame, useVideoConfig, interpolate, spring, AbsoluteFill, Sequence}) =>
    ({title, color}) => {
        const frame = useCurrentFrame()
        const {fps, durationInFrames} = useVideoConfig()
        const s = spring({frame, fps, config: {damping: 12}})
        return html`
            <${AbsoluteFill} style=${{background: color, color: '#fff', justifyContent: 'center', alignItems: 'center'}}>
                <h1 style=${{fontSize: 110, transform: `scale(${s})`}}>${title}</h1>
                <${Sequence} from=${fps} layout="none"><p style=${{fontSize: 44}}>Subtitle</p><//>
            <//>`
    }
```

- The outer function (factory) gets ONE argument: an object that contains every Remotion function and component as a direct property (`useCurrentFrame`, `useVideoConfig`, `interpolate`, `spring`, `Easing`, `interpolateColors`, `random`, `AbsoluteFill`, `Sequence`, `Series`, `Img`, `Audio`, `Video`) plus `React`, `html`, `h`, `fps`, `width`, `height`, `durationInFrames`. Destructure everything you use from this argument.
- There is NO global `remotion`, `Remotion` or `window.remotion` object, and no import. Code outside the factory cannot use any Remotion function.
- It returns a React component `(props) => element`. Its props are the `inputProps` of the template.
- The current frame comes ONLY from `useCurrentFrame()`, called at the top of that component. `h` is plain `React.createElement` and knows nothing about frames (`h.frame`, `h.getFrame()` do not exist).
- Always start with `_app_.remotionCompositions = _app_.remotionCompositions || {}`; never replace the object.
- Composition names are global: make them specific (`ThalIntro`, not `Intro`).

### template

```json
{"t": "RemotionPlayer", "p": {"composition": "Intro", "durationInFrames": 150, "fps": 30, "width": 1280, "height": 720,
  "autoPlay": true, "loop": true, "inputProps": {"title": "Hallo", "color": "#0b3d91"}}}
```

Props: `composition` (required, name in `_app_.remotionCompositions`), `inputProps` (texts, colors, numbers - not hard-coded), `durationInFrames`/`fps` (150/30; seconds = frames / fps), `width`/`height` (1280/720), `controls`/`loop`/`clickToPlay` (true), `autoPlay` (false, starts muted), `scrollSync` (frame follows scrolling), `scrollTarget` (css selector of the tall element driving it), `name` (`_app_.remotionPlayers[name]`), `style`/`className`.

Scroll story: `section` (`id`, height 300vh, position relative) > `div` (position sticky, top 0) > player with `scrollSync: true, scrollTarget: '#<id>'`.

## htm syntax (no JSX - there is no build step)

- Element: `html\`<div style=${{fontSize: 40}}>${text}</div>\``
- Component: `<${AbsoluteFill} ...>...<//>` - open with `<${Name}`, close with `<//>`.
- Attributes are React props: `className` (never `class`), `style` as object, numbers via `${}`: `from=${30}`.
- Lists: `${items.map((t, i) => html\`<li key=${i}>${t}</li>\`)}`
- One root per `html` call.

## Animation rules

- Everything depends ONLY on `frame` (from `useCurrentFrame()`) and props. No `setTimeout`, `setInterval`, CSS transitions/animations, `useState` timers or `Math.random()` - use `random('seed')` from the API.
- `interpolate(frame, [inStart, inEnd], [outStart, outEnd], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'})` - clamp unless the value should keep growing. Input ranges must be strictly increasing.
- `spring({frame, fps, config: {damping}})` goes 0 → 1; delay it with `frame - delay`.
- `Easing.inOut(Easing.cubic)` etc. as `easing` option of interpolate. Colors: `interpolateColors(frame, [0, 30], ['#000', '#f00'])`.
- Scenes: `<${Sequence} from=${30} durationInFrames=${60}>` (inside, useCurrentFrame starts at 0) or `<${Series}><${Series.Sequence} durationInFrames=${60}>...<//><//>`. Use `layout="none"` on a Sequence to keep normal flow inside a flex container.
- Media: `<${Img} src=${url}/>`, `<${Audio}>`, `<${Video}>` - only real URLs, never invented.
- Sizes in composition pixels, not vw/vh/%. Fonts ≥ 40px.
- `durationInFrames` in the template must cover the last scene.

## Narration (renderRemotionVideo)

A video with a voice: `narration` = the spoken text, ONE entry per scene in order (`{text}`; a scene without speech: `{seconds}`). Never generate_audio for it, never an audio element. The server speaks it, times every scene to its speech, sets the length and mixes the sound into the MP4. The component gets `props.narration`: `[{from, durationInFrames, speechFrom, text}]`.

Keep the code SHORT and data driven: the content of each scene goes into `inputProps.scenes` (same order as narration), ONE `Scene` component renders any scene. Never write markup per scene - long code costs minutes and small models start repeating themselves.

```js
({html, useCurrentFrame, interpolate, AbsoluteFill, Sequence}) => {
    const Scene = ({scene}) => {
        const frame = useCurrentFrame()
        const fade = interpolate(frame, [0, 15], [0, 1], {extrapolateRight: 'clamp'})
        return html`<${AbsoluteFill} style=${{padding: 80, color: '#fff', opacity: fade}}>
            <h1 style=${{fontSize: 64}}>${scene.title}</h1>
            ${(scene.points || []).map((p, i) => html`<p key=${i} style=${{fontSize: 40,
                opacity: interpolate(frame, [20 + i * 20, 35 + i * 20], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'})}}>${p}</p>`)}
        <//>`
    }
    return (props) => html`<${AbsoluteFill} style=${{background: '#111'}}>
        ${(props.narration || []).map((n, i) => html`
            <${Sequence} key=${i} from=${n.from} durationInFrames=${n.durationInFrames}>
                <${Scene} scene=${props.scenes[i] || {}}/>
            <//>`)}
    <//>`
}
```

Inside a Sequence `useCurrentFrame()` starts at 0: animations are relative to the scene start. `audioUrl` is only for music (quietly below the voice) or an existing sound file.

## Common mistakes

```js
// WRONG: there is no global remotion object
const {interpolate, spring} = remotion
// WRONG: invented frame access
const frame = h.getFrame ? h.getFrame() : h.frame
```

```js
// RIGHT
_app_.remotionCompositions.Intro = ({html, useCurrentFrame, interpolate, spring, AbsoluteFill}) =>
    ({title}) => {
        const frame = useCurrentFrame()
        ...
    }
```

## Checklist

- [ ] script registers the composition with exactly the name used in the template
- [ ] every Remotion function is destructured from the factory argument - no `remotion.` / `Remotion.` anywhere
- [ ] the frame comes from `useCurrentFrame()` inside the component
- [ ] factory returns a component, component returns ONE `html` root
- [ ] no `class=`, every `<${X}` closed with `<//>`
- [ ] values from `frame`, clamped interpolations, no timers / random
- [ ] texts and numbers in `inputProps`
