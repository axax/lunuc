# Browser support (IE11 must keep working)

The public site runs on old browsers, including Internet Explorer 11. `main.bundle.js` and all lazy chunks stay ES5. Browsers that can't run the bundle get the server side rendered page (`util/browserSupport.mjs`).

**Build**
- `webpack.config.js`: `target: ['web', 'es5']`. With `es6` / `es2017` the webpack runtime starts with `(()=>{`, a syntax error in IE11.
- `babel.config.json`: the top level `targets` must contain `"ie 11"` explicitly, `">0.25%"` alone no longer includes it. Keep `@babel/plugin-transform-runtime`, it provides helpers and regenerator.
- Check after a build: every `build/*.bundle.js` parses as ES5 (e.g. `acorn` with `ecmaVersion: 5`). Exempt: `serviceworker.js`, IE11 doesn't load it.

**Client code**
- Main bundle: plain promises instead of `async/await` (saves the regenerator runtime, ~7 KB).
- Main bundle: no array destructuring (`const [a, b] = useState()`), no spread of anything but rest parameters (`push(...list)`) and no getters / setters in classes. A single use pulls the babel helpers for it into `main.bundle.js` (~2 KB). Use `state[0]`, `push.apply()`, `concat()` and normal methods.
- Modern APIs (`Object.assign`, `Promise`, `Map`, `fetch`, …) are polyfilled (`BASE_POLYFILL` in `index.html`, `/polyfill/more.js` in `client/index.js`). Use no API without a polyfill or a feature check.
- Fallbacks are no dead code. Example: IE11 has no `location.origin`; without the fallback in `client/index.js` the page redirects to `/undefined/<lang>`. The same goes for guards like `typeof window.CustomEvent === 'function'` and `navigator.serviceWorker`.
- Even older browsers (e.g. Safari 5.1) lack `window.performance`, `requestAnimationFrame`, `MutationObserver` and the `Event` / `CustomEvent` constructors. Guard them, see `now()` in `client/middleware/graphql.js` and `nextFrame` in `extensions/cms/util/urlUtil.js`. An unguarded `performance.now()` once made every request fail.

**Scripts of cms pages** are converted at runtime (`legacyjs.js`, `DomUtil.toES5`), not by the build. `transpileAsync` turns `async/await` into promise chains. Not supported there: `await` in switch cases, labeled blocks, `for await`, and loop conditions with `&&` / `||` / `?:`. Avoid these in scripts for old browsers.
