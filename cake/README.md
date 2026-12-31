# The auth layer cake

Sponge is your stack. Jam is auth: it fills every seam and runs down the middle.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../docs/%5Bimages%5D/cake-dark.svg">
  <img src="../docs/%5Bimages%5D/cake-light.svg" width="560" alt="A layer cake cut in half. Layers from the top: Page, Routes, Ways in, Sessions, Database. Jam labelled Auth runs through all of them. A key goes down, a cookie comes back up.">
</picture>

| File | What it is |
| --- | --- |
| `art.ts` | The drawing. Plain functions that return SVG, no dependencies |
| `AuthCake.tsx` | The web version, for SolidJS. Needs only `art.ts` |
| `stills.ts` | Writes the two SVGs above into `docs/[images]` |

```sh
bun install
bun dev      # the web version
bun stills   # after changing art.ts
```
