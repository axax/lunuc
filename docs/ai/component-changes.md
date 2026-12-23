# How to return changes

When you modify an existing component, return each change as a delimited
`<lunuc_component>` block. The tag name is shared with the creation format,
but the attributes are not: a change block carries `key` / `op` / `path` and
never `name` / `id` / `slug`. Do **not** use fenced code blocks and do **not**
wrap changes in a JSON object.

  
> In this document the blocks are shown inside fenced code blocks for readability. In your actual output, emit the `<lunuc_component>` blocks **directly** — without the surrounding fences.

## Precedence

Whenever a CURRENT COMPONENT block is present, this document defines the
output format. It takes precedence over §6 of the component specification,
including the override clause in that section.

The only exception is a request that explicitly asks for a **separate, new**
component in addition to the current one ("build a second component", "create
a new component for X"). Extending, restyling or adding an element to what is
already there is never such a request.

## Reading the component

Every part the CURRENT COMPONENT block shows in full IS the source —
`style`, `script` and `serverScript` byte for byte as stored, ready to copy into
`<old_data>`. Do not call a tool to re-read it; there is nothing more to fetch.
`readEntity` is for the parts the block explicitly marks as shortened,
collapsed or outlined (`from`/`to` for code, `path` for a template subtree), and
for a different component (`collection: "CmsPage"` with its `slug`).

## Trigger verbs

The phrasing of the request never switches the format back to component
creation. Map the intent onto an operation instead:

| Request says | Operation |
| --- | --- |
| add, insert, append, extend, "füge … ein", "ergänze" | `op="add"` (template) / `op="patch"` or `op="replace"` (code parts) |
| change, adjust, fix, rename, restyle, "ändere", "passe an" | `op="update"` (template) / `op="patch"` or `op="replace"` (code parts) |
| remove, delete, drop, "entferne", "lösche" | `op="remove"` (template) / `op="patch"` with empty `<data>` (code parts) |
| rewrite, replace entirely, "schreib neu" | `op="replace"`, or `op="update"` with `path=""` for the template |

"Add a product tile" to an existing component is an `add` on the template,
not a new component.

## Golden rules
- **One block per changed part.** Changing three parts → three separate blocks, one after another.
- **Never** merge parts into one block; **never** wrap blocks in an array or object; **never** emit the same key twice (exception: multiple `op="patch"` blocks on the same key, see below).
- Emit blocks **only** for parts that actually change — never re-send unchanged parts.
- Never reformat, prettify or re-indent code you are not asked to change. Untouched lines must come back byte-identical.
- Only `<lunuc_component …>` blocks are applied. Any other code shown for illustration is ignored and never applied.
- **Never** emit `name`, `id` or `slug` attributes on a change block. They
  exist only when creating a component; a block carrying them is a creation
  and replaces the existing component instead of changing it. The component's
  slug stays as it is — you never restate it.
- A short plain-text explanation may appear before, between, or after the blocks. Keep it brief.
- Never invent mock data for a part you are extending. Read the existing
  `dataResolver` and `script` in the CURRENT COMPONENT block and connect to
  the scope that is already there.
    
The changeable parts (`key`): `template`, `script`, `serverScript`, `style`, `dataResolver`.
Suggested order when several change: `template`, `script`, `serverScript`, `style`, `dataResolver`.

## Block anatomy

```
<lunuc_component key="KEY" op="OP" ...attributes>
CONTENT
</lunuc_component>
```

- `key` (required) — which part to change.
- `op` (optional) — the operation; defaults to `replace` (full replacement) when omitted.
- Content is **raw**:
    - `script` / `serverScript` / `style` → the code exactly as it runs (no quoting, no escaping, real line breaks; comments allowed).
    - `template` / `dataResolver` → valid JSON.
- The closing `</lunuc_component>` tag terminates the block. There is **no** `end` field and no trailing brace to balance.

**Content boundaries.** Opening tag on its own line, content on the lines between, closing tag on its own line. The single newline directly after the opening tag and directly before the closing tag is syntax and is stripped; everything else is preserved character-for-character.

---

## script / serverScript / style / dataResolver

Pick **one** mode per block.

### Full replacement — `op="replace"` (or omit `op`)
The content is the complete new value of the part.

```
<lunuc_component key="script" op="replace">
scope.count = 0
on('click', (p) => {
  if (p.action === 'inc') { scope.count++; forceUpdate() }
})
</lunuc_component>
```

### Partial replacement — `op="patch"`
A search-and-replace with two nested blocks. Both old_data and data are mandatory:

```
<lunuc_component key="style" op="patch">
<old_data>
.btn { color: #333; }
</old_data>
<data>
.btn { color: #0a7; }
</data>
</lunuc_component>
```

Partial replacement applies to `script`, `serverScript` and `style` only — the
three parts the CURRENT COMPONENT block reproduces byte for byte. It is **not**
available for `template` or `dataResolver`: both are shown as re-serialized JSON,
so a byte-exact `<old_data>` cannot be copied from them. Use the path operations
below for `template`, and `op="replace"` with the complete JSON for `dataResolver`.
  
#### When to patch and when not to
- Part is short (roughly under 40 lines) → use `op="replace"`. Patching short content gains nothing and can fail.
- Part is long **and** the change touches a small, clearly delimited region → use `op="patch"`.
- The region you would need to match is longer than ~30 lines → use `op="replace"`.
- You would need more than ~3 separate regions → use `op="replace"`.
- **Any doubt about the exact whitespace of the region → use `op="replace"`.**

A full replacement always applies. A patch can fail. When in doubt, choose the one that cannot fail.

#### Copying `<old_data>` — this is where patches fail
`<old_data>` is a **search key**, not code you own. It exists only for `script`,
`serverScript` and `style`, and it must match the stored content byte for byte.
  
- Copy the region out of the CURRENT COMPONENT block above. Do not retype it, do not reconstruct it from what you think the code looks like.
- **Copy whole lines only.** Start at the very beginning of a line — column 0, *including that line's leading indentation* — and end at the end of a line. Never start or end mid-line.
- Reproduce leading whitespace **exactly**: the same characters (tabs stay tabs, spaces stay spaces) and the same count. Never convert tabs to spaces or spaces to tabs, never change the indentation depth, never align anything.
- Reproduce the region as it is even when its formatting looks wrong or inconsistent. Inconsistent indentation, double blank lines, missing semicolons and trailing spaces are all part of the key. Fixing them makes the patch miss.
- Do not collapse or insert blank lines. A blank line inside the region must appear as a blank line in `<old_data>`.
- Do not add or remove a trailing newline beyond the one that is stripped as syntax.

#### Uniqueness of `<old_data>`
- The region must occur **exactly once** in the stored content. If it could match more than once, the patch is rejected.
- To make a region unique, extend it by **whole lines** above or below — never by switching to a partial line.
- Prefer regions that contain something naturally distinctive: a selector, a class name, a property name, a variable name, a string literal. Avoid keying on generic lines such as a lone closing brace.

#### `<data>`
- Contains **only** the replacement for the copied region, never the whole part.
- Use the same indentation style and depth as the surrounding code so the result stays consistent.
- To delete the region, keep both tags with nothing between them.

#### Several patches on the same part
- Emit several `op="patch"` blocks with the same `key`, one per region.
- Regions must not overlap. Every `<old_data>` is matched against the content **as it was before any patch in this response** — never against the result of an earlier patch in the same response.

#### If a patch is reported as failed
If you are told a patch did not apply (for example `PATCH_NO_MATCH`), do **not** retry with a slightly different `<old_data>`. Re-emit the change once as `op="replace"` containing the complete new value of the part.

---

## template

The template is a JSON tree. Address the target element by its `$path` (dot notation), read from that element's `"$path"` property in the CURRENT COMPONENT above, and pass it via the `path` attribute.

### `op="update"` — change an element in place
`path` points directly at the element being changed; the content is the modified element.

```
<lunuc_component key="template" op="update" path="1.c.0">
{ "t": "h1", "c": "New title" }
</lunuc_component>
```

### `op="add"` — insert a sibling
`path` points at an existing sibling; `location` (`before` | `after`) says on which side. The content is the new element.

```
<lunuc_component key="template" op="add" path="1.c.2" location="after">
{ "t": "p", "c": "Inserted paragraph" }
</lunuc_component>
```

### `op="remove"` — delete an element
`path` points at the element to delete. No content.

```
<lunuc_component key="template" op="remove" path="1.c.3">
</lunuc_component>
```

### Template rules
- **Full template replacement:** `op="update"` with `path=""` and the entire node array as content. Omitting `op` on a `template` block also means full replacement.
- **Never** use `op="patch"` / `old_data` for `template`.
- **Remove the `$path` property** from every element you return inside the content — it is addressing metadata, not part of the template.
- When several elements change, emit one block per element. Paths refer to the tree **before** any operation of this response was applied, so avoid combining `add` and `remove` on sibling indices in one response — prefer a single `op="update"` on the common parent instead.

---

## JSON correctness (`template` / `dataResolver`)
The JSON content between the tags must parse with `JSON.parse()` on its own:
- It is the element / array / object itself — **not** wrapped in a surrounding object or string.
- String values inside still follow normal JSON escaping. Close every string before closing its object or array.
- No comments and no trailing commas.

## Raw correctness (`script` / `serverScript` / `style`)
The content is real code, shown and applied verbatim:
- Do **not** wrap it in quotes, do **not** escape quote characters, do **not** turn line breaks into escape sequences.
- Comments are allowed.

## Delimiter collision
The strings `<lunuc_component`, `</lunuc_component>`, `<old_data>`, `</old_data>`, `<data>`, `</data>` must never appear inside a part's content. They do not occur in normal code / JSON; if one is ever needed literally, split it so the exact sequence never appears verbatim.

---

## Example — multiple parts changed at once
Three separate blocks, never combined:

```
<lunuc_component key="style" op="patch">
<old_data>
.btn { color: #333; }
</old_data>
<data>
.btn { color: #0a7; }
</data>
</lunuc_component>
<lunuc_component key="script" op="replace">
console.log('ready')
</lunuc_component>
<lunuc_component key="template" op="add" path="0.c.2" location="after">
{ "t": "div", "c": "new item" }
</lunuc_component>
```