# Lunuc Types Reference

*Reference for generic (dynamic) data type definitions. Load this before creating or modifying a type definition. Type definitions are **not** components and are NOT returned in a `<lunuc_component>` block — use the output format defined below. All other rules of the Lunuc Components Specification remain in force.*

## Generic (Dynamic) Datatypes

Generic types are not part of a specific Lunuc component. Instead, they define standalone, reusable data structures. Entries of a generic type can be queried via the `dataResolver`.

When asked to **create a new type** definition, always return the result using the following structure:

```json
{
  "type": "GenericDataDefinition",
  "data": {
    "name": "<name of type>",
    "structure": {}
  }
}
```

`structure` holds the generated definition. It **must** contain a `title` property — it is mandatory for every generic type definition and serves as the human-readable name of the type in the CMS. All other root-level properties (`access`, `pickerField`, `fields`, …) are optional.

### Subfields

SubFields define the fields **inside a repeatable array object**. They are used when a field is of type `Object` with `"multi": true` and `"uitype": "wrapper"`. Each entry in the array becomes an object whose keys are the defined subfield names.

#### Resulting Data Structure

A wrapper field named `entries` with the subfields below produces:

```json
{
  "entries": [
    { "nr": "1001", "name": "Screw", "quantity": 10, "price": "2.50" },
    { "nr": "1002", "name": "Nut",   "quantity":  5, "price": "1.20" }
  ]
}
```

#### Schema Definition

```json
{
  "label": "Produkte",
  "name": "entries",
  "type": "Object",
  "uitype": "wrapper",
  "multi": true,
  "addButton": "Produkt hinzufügen",
  "titleTemplate": "Produkt: ${this.context.nr || ''}${this.context.price ? this.context.price + ' CHF' : ''}",
  "subFields": {
    "nr": {
      "label": "Artikel Nummer",
      "fullWidth": true
    },
    "name": {
      "label": "Bezeichnung",
      "fullWidth": true
    },
    "quantity": {
      "label": "Menge",
      "uitype": "number",
      "fullWidth": false,
      "defaultValue": 1
    },
    "price": {
      "label": "Preis",
      "fullWidth": true
    }
  },
  "required": false,
  "fullWidth": true,
  "tab": "Allgemein"
}
```

#### Wrapper Field Properties

| Property        | Type    | Description                                             |
|-----------------|---------|---------------------------------------------------------|
| `type`          | String  | Must be `Object` for a subfield wrapper                 |
| `uitype`        | String  | Must be `wrapper` to render repeatable entries          |
| `multi`         | Boolean | Allows multiple array entries                           |
| `addButton`     | String  | Label of the "add entry" button                         |
| `titleTemplate` | String  | Template for the collapsed title of each array entry    |
| `subFields`     | Object  | Key-value map defining the fields of each array entry   |

#### SubField Properties

Each entry in `subFields` supports the same properties as a top-level field. The most common ones:

| Property       | Type          | Description                                          |
|----------------|---------------|------------------------------------------------------|
| `label`        | String        | Display label in the CMS editor                      |
| `type`         | String        | Data type, e.g. `Boolean`, `GenericData`, `Media`    |
| `uitype`       | String        | UI renderer: `number`, `html`, `datetime`, `type_picker`, … |
| `defaultValue` | any           | Value applied when a new entry is created            |
| `enum`         | Array         | Selection list with `{ name, value }` objects        |
| `fullWidth`    | Boolean       | Whether the field spans the full width               |
| `newLine`      | Boolean       | Forces a line break before the field                 |
| `localized`    | Boolean       | Enables multilingual content                         |
| `multi`        | Boolean       | Multiple selection (e.g. for `type_picker`)          |
| `filter`       | String        | Filter for `type_picker`, e.g. `"mimeType=image"`    |
| `genericType`  | String        | Referenced generic type when `type: "GenericData"`   |

#### Referenced Entries on Public Pages

A top-level field with `"lookup": true` loads the referenced entries without the access rules of their type. So it needs a list of the fields everybody may see, above all for `"type": "User"`:

```json
{
  "name": "participants",
  "type": "User",
  "lookup": true,
  "multi": true,
  "uitype": "type_picker",
  "publicProjection": ["username", "picture", "meta.hideName", "meta.addresses.lastname"],
  "publicHidden": { "meta.hideName": ["meta.addresses"] }
}
```

* `publicProjection`: only the owner, the groups of the referenced entry and administrators get more than these fields.
* `publicHidden`: removes fields again if the referenced entry has set the flag.
* Not available for `subFields`: don't reference users there.

#### `titleTemplate`

The wrapper field can use `titleTemplate` to render a dynamic title for each array entry in the CMS UI. `this.context` holds the current values of the respective entry:

```js
"titleTemplate": "Product: ${this.context.nr || ''}${this.context.price ? this.context.price + ' CHF' : ''}"
```

### Example: Dynamic Type for "Blog"

This example defines a `Blog` type referencing another generic type `ProflightBlogTag`, and uses a nested subfield wrapper for repeatable content blocks.

```json
{
  "title": "Blog",
  "access": {
    "read": {
      "type": "role",
      "role": "anonymous"
    }
  },
  "pickerField": [
    "title"
  ],
  "fields": [
    {
      "label": "Public",
      "name": "public",
      "type": "Boolean",
      "tab": "Allgemein"
    },
    {
      "label": "Datum und Uhrzeit",
      "name": "datetimeFrom",
      "required": true,
      "uitype": "datetime",
      "defaultValue": "new Date().toISOString().slice(0,16)",
      "fullWidth": true,
      "tab": "Allgemein"
    },
    {
      "label": "Title",
      "name": "title",
      "fullWidth": true,
      "localized": true,
      "tab": "Allgemein"
    },
    {
      "label": "Tags",
      "name": "tags",
      "type": "GenericData",
      "genericType": "ProflightBlogTag",
      "uitype": "type_picker",
      "fullWidth": true,
      "multi": true,
      "simpleLookup": false
    },
    {
      "newLine": true,
      "label": "Bilder für Übersicht",
      "multi": true,
      "name": "image",
      "uitype": "type_picker",
      "filter": "mimeType=image",
      "type": "Media",
      "fields": [
        "name",
        "src",
        "mimeType"
      ],
      "tab": "Allgemein"
    },
    {
      "label": "Beitrag verknüpfen",
      "name": "blog",
      "type": "GenericData",
      "genericType": "ProflightBlog",
      "uitype": "type_picker",
      "fullWidth": true,
      "multi": true,
      "tab": "Allgemein",
      "simpleLookup": false,
      "pickerField": [
        "title"
      ]
    },
    {
      "label": "Inhaltblock",
      "tab": "Inhalte",
      "name": "content",
      "type": "Object",
      "uitype": "wrapper",
      "multi": true,
      "addButton": "Inhaltblock hinzufügen",
      "titleTemplate": "Inhaltblock: ${this.context.text ? Util.escapeForJson(_t(this.context.text),{removeHtmlTags:true}).substring(0,50)+'...':''}",
      "subFields": {
        "layout": {
          "label": "Layout",
          "name": "layout",
          "fullWidth": true,
          "enum": [
            { "name": "Text links / Bild rechts", "value": "textImage" },
            { "name": "Bild links / Text rechts", "value": "imageText" },
            { "name": "Text auf zwei Spalten",     "value": "two-columns" }
          ]
        },
        "text": {
          "label": "Text",
          "name": "text",
          "uitype": "html",
          "localized": true,
          "maxlength": "5000",
          "fullWidth": true,
          "multiline": true
        },
        "image": {
          "newLine": true,
          "label": "Bilder",
          "multi": true,
          "name": "image",
          "uitype": "type_picker",
          "filter": "mimeType=image",
          "type": "Media",
          "fields": [
            "name",
            "src",
            "mimeType"
          ]
        },
        "imageAsSlider": {
          "label": "Bilder als Slider",
          "name": "imageAsSlider",
          "type": "Boolean"
        },
        "video": {
          "fullWidth": true,
          "newLine": true,
          "label": "Video",
          "name": "video"
        }
      },
      "required": false,
      "fullWidth": true
    }
  ]
}
```