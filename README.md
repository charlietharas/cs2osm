# City OSM

A fast browser viewer for `.osm` exports of Cities: Skylines II maps: zoning, roads, rail, and transit lines with strip-map diagrams.

Drop a `.osm` file on the page (or use **Open .osm**). If an `export.osm` sits next to the page, it loads automatically.

## Develop

```sh
npm install
npm run dev
```

## Deploy

Pushing to `main` builds and publishes to GitHub Pages via `.github/workflows/pages.yml`.
