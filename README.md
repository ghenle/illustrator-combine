# illustrator-combine

An Adobe Illustrator script that merges adjacent district paths of an
FME-exported SVG into single range outlines.

## Use

1. In Illustrator, choose **File > Scripts > Other Script...** and pick
   `CombineRanges.jsx`. To list it in the Scripts menu, copy it to
   `Presets\<language>\Scripts` in the Illustrator folder and restart.
2. The script uses the active document if it is an SVG file, otherwise it asks
   for one. It reads the file on disk, so unsaved edits are not included.
3. Tick the paths (`fme:GEOID`) that form a range and click **Add group**. The
   line under the list shows which paths are adjacent to the ticked ones. The
   button stays disabled until all ticked paths are connected.
4. Repeat for more groups, then click **Combine** and choose where to save.
   The suggested name is `<input>_combined.svg`. The result opens in Illustrator.

Paths are adjacent when they share a border. Touching at a single point does
not count, and neither does facing each other across water.

## Output

The original layer is kept unchanged. A second layer, `<layer>_with_range`,
holds the ungrouped paths and one path per group:

| Attribute | Value in a merged path |
| --- | --- |
| `fme:NAMELSAD` | the range, e.g. `28-39, 41-47` (last two GEOID digits, no leading zeros) |
| `fme:CD…FP` | `99` |
| `fme:ALAND`, `fme:AWATER`, `fme:Shape_Leng`, `fme:Shape_Area` | `0` |
| `fme:GEOID`, `fme:AFFGEOID`, `fme:LSAD` | removed |
| others, and the position in the layer | taken from the lowest-numbered member |

Running the script on a combined file replaces its `_with_range` layer.

## Limits

- Paths need an `fme:GEOID` attribute, as in the `*_clipped_5m.svg` and
  `*_unclipped_5m.svg` exports. The `*_detailed.svg` exports do not have one.
- Only straight segments are supported, which is what FME writes.

## Tests

No Illustrator needed; this uses the script engine built into Windows:

```powershell
cscript //nologo //E:JScript tests\run-tests.js
```

Add an input file and a finished `_combined.svg` as arguments to rebuild that
file's range and compare the two.
