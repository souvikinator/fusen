# Vendored browser code

`htm-preact.js` is `preact/standalone.module.js` from [htm](https://github.com/developit/htm)
3.1.1, unchanged. It bundles htm (Apache-2.0, see `htm-LICENSE`) and Preact with its hooks (MIT, see
`preact-LICENSE`). It is vendored so the fusen binary serves
the overlay with no `node_modules` and no network.

To update: `npm pack htm@<version>`, copy `package/preact/standalone.module.js` here, and change
the version above.

`snapdom.js` is `dist/snapdom.mjs` from [@zumer/snapdom](https://github.com/zumerlab/snapdom) 3.12.0, unchanged (MIT,
see `snapdom-LICENSE`). The probe loads it when it draws a photo of the page.

To update: `npm pack @zumer/snapdom@<version>`, copy `package/dist/snapdom.mjs` here as `snapdom.js`, and change the
version above.
