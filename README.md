# MapRoulette Tag Challenge Generator

A single web page that turns an Overpass query plus a tag change into the file
MapRoulette needs for a [tag fix challenge](https://learn.maproulette.org/en-US/documentation/tag-fix-challenges/).
No CLI, no `.osm` change files, no install.

1. Paste an Overpass query, written the way you would in Overpass Turbo:

   ```
   [out:json][timeout:25];
   {{geocodeArea:Washington State, United States}}->.searchArea;
   nwr["amenity"="fast_food"][!"drive_through"](area.searchArea);
   out geom;
   ```

2. Say which tags to set or remove, for example `drive_through=yes`.
3. Download the challenge file and upload it when creating a MapRoulette challenge.

The tag value is only the proposal. MapRoulette lets mappers edit the tags before
approving, so for a yes/no question, propose the likelier answer and tell mappers
in the challenge instructions to change it when it's wrong.

## How it works

Everything happens in the browser:

- Overpass Turbo shortcuts are expanded first, because plain Overpass servers don't
  know them. `{{geocodeArea:…}}`, `{{geocodeId:…}}`, `{{geocodeBbox:…}}` and
  `{{geocodeCoords:…}}` are resolved with Nominatim; `{{date:…}}` and `{{name=value}}`
  constants also work. `{{bbox}}` and `{{center}}` are rejected since there is no map.
- The query is sent to an Overpass server, with `[out:json]` forced. The server is
  configurable under "Overpass server" and is remembered in that browser's
  `localStorage` only. It has to allow cross-origin requests.
- Every element that came back with tags becomes one task: a line containing a
  `FeatureCollection` with the element's geometry, its tags, an `@id`, and a
  `cooperativeWork` section holding the `setTags` / `unsetTags` operations. This is
  the same output as `mr cooperative tag` from
  [mr-cli](https://github.com/maproulette/mr-cli), in
  [line-by-line GeoJSON](https://learn.maproulette.org/en-US/documentation/line-by-line-geojson/).
- Elements whose tags already match are left out, as are elements Overpass returned
  without geometry (use `out geom;` or `out center;`).

## Development

There is no build step. Serve the folder and open it:

```
npm start        # python3 -m http.server 8000
npm test         # node --test
```

`js/turbo.js`, `js/overpass.js` and `js/challenge.js` hold the logic and are covered by
the tests; `js/app.js` wires them to the page. `vendor/osmtogeojson.js` is
[osmtogeojson](https://github.com/tyrasd/osmtogeojson) 3.0.0-beta.5 (MIT), which
handles geometry, including multipolygons.

Any static host works, such as GitHub Pages serving the repository root.

## License

[MIT](LICENSE). The bundled osmtogeojson is also MIT, with its own
[licence text](vendor/osmtogeojson.LICENSE).
