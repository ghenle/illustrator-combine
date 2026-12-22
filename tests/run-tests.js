// Runs without Illustrator, on the ES3 engine built into Windows:
//   cscript //nologo //E:JScript tests\run-tests.js [input.svg expected_combined.svg]
// With two files, the range in the expected file is rebuilt from the input and compared.
var COMBINE_RANGES_NO_UI = true;
var fso = new ActiveXObject("Scripting.FileSystemObject");
function read(path) { var f = fso.OpenTextFile(path, 1), t = f.ReadAll(); f.Close(); return t; }
eval(read(fso.BuildPath(fso.GetParentFolderName(WScript.ScriptFullName), "..\\CombineRanges.jsx")));

var failures = 0;
function check(label, ok, detail) {
    if (!ok) { failures++; }
    WScript.Echo((ok ? "ok    " : "FAIL  ") + label + (detail ? "  [" + detail + "]" : ""));
}
function indices(svg, geoids) {
    var out = [];
    for (var g = 0; g < geoids.length; g++) {
        for (var i = 0; i < svg.paths.length; i++) { if (svg.paths[i].geoid === geoids[g]) { out.push(i); } }
    }
    return out;
}
function measure(d) {
    var rings = CombineRanges.parseRings(d, "test"), area = 0, length = 0, points = 0;
    for (var r = 0; r < rings.length; r++) {
        var x = rings[r].x, y = rings[r].y;
        for (var i = 0; i < x.length; i++) {
            var j = (i + 1) % x.length;
            area += (x[i] - x[0]) * (y[j] - y[0]) - (x[j] - x[0]) * (y[i] - y[0]);
            length += Math.sqrt(Math.pow(x[j] - x[i], 2) + Math.pow(y[j] - y[i], 2));
            points++;
        }
    }
    return { rings: rings, area: Math.abs(area / 2), length: length, points: points };
}
function rangePaths(text) {
    var tags = text.match(/<path[^>]*>/g), out = [];
    for (var i = 0; i < tags.length; i++) {
        if (tags[i].indexOf("fme:GEOID=") < 0) {
            out.push({ tag: tags[i], name: /fme:NAMELSAD="([^"]*)"/.exec(tags[i])[1], d: /\sd="([^"]*)"/.exec(tags[i])[1] });
        }
    }
    return out;
}
function throws(fn) { try { fn(); } catch (e) { return true; } return false; }

// A 3x3 block of 100-unit squares numbered 01-09, plus 10 touching 09 only at a corner.
// Every square starts at a slightly different offset, as in the FME files.
function square(n, col, row) {
    var x = 500000 + col * 100 + (n % 3) * 0.7, y = 300000 + row * 100 - (n % 2) * 0.6, id = (n < 10 ? "0" : "") + n;
    return '<path fme:OBJECTID="' + n + '" fme:STATEFP="06" fme:CD120FP="' + id + '" fme:AFFGEOID="5002000US06' + id +
        '" fme:GEOID="06' + id + '" fme:NAMELSAD="Congressional District ' + n + '" fme:LSAD="C2" fme:CDSESSN="120" fme:ALAND="5" fme:AWATER="6" fme:Shape_Leng="7.5" fme:Shape_Area="8.5" d="M ' +
        x + ',' + y + ' l 0,100 100,0 0,-100 z "/>';
}
var body = [];
for (var n = 9; n >= 1; n--) { body.push(square(n, (n - 1) % 3, Math.floor((n - 1) / 3))); }
body.push(square(10, 3, 3));
var source = '<svg><g>\r\n<g id="T" >\r\n' + body.join("\r\n") + "\r\n</g></g></svg>";
var svg = CombineRanges.parseSvg(source), topo = CombineRanges.buildTopology(svg.paths);

check("range name", CombineRanges.rangeName(["0641", "0603", "0601", "0602", "0642", "0609"]) === "1-3, 9, 41-42");
check("edge neighbours are adjacent", CombineRanges.connectedSets(topo, indices(svg, ["0601", "0602", "0605"])).length === 1);
check("corner contact is not adjacent", CombineRanges.connectedSets(topo, indices(svg, ["0609", "0610"])).length === 2);
check("non-adjacent group is refused", throws(function () { CombineRanges.combine(svg, topo, [indices(svg, ["0601", "0603"])]); }));
check("overlapping groups are refused", throws(function () {
    CombineRanges.combine(svg, topo, [indices(svg, ["0601", "0602"]), indices(svg, ["0602", "0603"])]);
}));

var two = CombineRanges.combine(svg, topo, [indices(svg, ["0601", "0602", "0603"]), indices(svg, ["0608", "0607"])]);
var made = rangePaths(two);
check("two groups give two ranges", made.length === 2 && made[0].name === "7-8" && made[1].name === "1-3");
check("merged areas", Math.abs(measure(made[0].d).area - 20000) < 300 && Math.abs(measure(made[1].d).area - 30000) < 400);
check("original layer is untouched", two.indexOf(source.substring(0, source.lastIndexOf("</g></g>") + 4)) === 0);
check("attributes", made[0].tag.indexOf('<path fme:OBJECTID="7" fme:STATEFP="06" fme:CD120FP="99" fme:NAMELSAD="7-8" fme:CDSESSN="120" fme:ALAND="0" fme:AWATER="0" fme:Shape_Leng="0" fme:Shape_Area="0" d="M ') === 0);
check("rerun on its own output gives the same file", (function () {
    var s = CombineRanges.parseSvg(two), t = CombineRanges.buildTopology(s.paths);
    return CombineRanges.combine(s, t, [indices(s, ["0601", "0602", "0603"]), indices(s, ["0608", "0607"])]) === two;
}()));

var ringOf8 = measure(rangePaths(CombineRanges.combine(svg, topo, [indices(svg, ["0601", "0602", "0603", "0604", "0606", "0607", "0608", "0609"])]))[0].d);
check("enclosed path becomes a hole", ringOf8.rings.length === 2 && Math.abs(ringOf8.area - 80000) < 900, "area " + ringOf8.area);

if (WScript.Arguments.length >= 2) {
    var started = new Date().getTime();
    var input = read(WScript.Arguments(0)), expected = read(WScript.Arguments(1));
    svg = CombineRanges.parseSvg(input);
    topo = CombineRanges.buildTopology(svg.paths);
    var want = rangePaths(expected)[0], geoids = [], pieces = want.name.split(", ");
    for (var p = 0; p < pieces.length; p++) {
        var ends = pieces[p].split("-");
        for (var v = Number(ends[0]); v <= Number(ends[ends.length - 1]); v++) {
            geoids.push(svg.paths[0].geoid.slice(0, -2) + (v < 10 ? "0" : "") + v);
        }
    }
    var sets = CombineRanges.connectedSets(topo, indices(svg, geoids));
    check("sample group is adjacent", sets.length === 1, sets.length + " set(s)");
    var result = CombineRanges.combine(svg, topo, [indices(svg, geoids)]);
    var got = rangePaths(result)[0], a = measure(got.d), b = measure(want.d);
    WScript.Echo("      time " + (new Date().getTime() - started) + " ms");
    check("sample range tag", got.tag.split(' d="')[0] === want.tag.split(' d="')[0]);
    check("sample ring count", a.rings.length === b.rings.length, a.rings.length + " vs " + b.rings.length);
    check("sample point count", a.points === b.points, a.points + " vs " + b.points);
    check("sample area", Math.abs(a.area / b.area - 1) < 1e-4, a.area + " vs " + b.area);
    check("sample outline length", Math.abs(a.length / b.length - 1) < 1e-4, a.length + " vs " + b.length);
    function skeleton(t) { return t.split(want.d).join("*").split(got.d).join("*"); }
    check("everything else is byte-identical", skeleton(result) === skeleton(expected));
}
WScript.Echo(failures ? failures + " FAILED" : "All passed");
WScript.Quit(failures ? 1 : 0);
