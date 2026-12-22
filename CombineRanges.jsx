/*
 * CombineRanges.jsx - merge adjacent district paths of an FME-exported SVG
 * into range outlines (Adobe Illustrator: File > Scripts > Other Script...).
 *
 * Illustrator discards the fme:* attributes when it opens an SVG, so the
 * script works on the SVG file itself: it reads the file, removes the borders
 * shared by the chosen paths, writes <name>_combined.svg and opens the result.
 *
 * Written in ES3, the language level of ExtendScript.
 */

var CombineRanges = (function () {
    var RANGE_SUFFIX = "_with_range";
    var RANGE_DISTRICT = "99";

    // ---- SVG text --------------------------------------------------------

    function getAttr(tag, name) {
        var m = new RegExp("\\s" + name + "=\"([^\"]*)\"").exec(tag);
        return m ? m[1] : null;
    }

    /** Splits the file into the text around the source group, and its paths. */
    function parseSvg(text) {
        var open = /<g id="([^"]*)"[^>]*>/.exec(text);
        if (!open) { throw new Error("No <g id=\"...\"> layer was found in this SVG."); }
        var bodyStart = open.index + open[0].length;
        var bodyEnd = text.indexOf("</g>", bodyStart);
        if (bodyEnd < 0) { throw new Error("The layer \"" + open[1] + "\" is not closed."); }

        var paths = [], seen = {}, pos = bodyStart;
        while (true) {
            var start = text.indexOf("<path", pos);
            if (start < 0 || start > bodyEnd) { break; }
            var end = text.indexOf(">", start) + 1;
            var tag = text.substring(start, end);
            var geoid = getAttr(tag, "fme:GEOID");
            if (geoid) {
                if (seen["g" + geoid]) { throw new Error("fme:GEOID " + geoid + " appears more than once."); }
                seen["g" + geoid] = true;
            }
            paths.push({ geoid: geoid, name: getAttr(tag, "fme:NAMELSAD"), tag: tag, d: getAttr(tag, "d") || "" });
            pos = end;
        }

        // A range layer left by an earlier run is replaced, not duplicated.
        var tail = text.substring(bodyEnd + 4);
        var oldStart = tail.indexOf("<g id=\"" + open[1] + RANGE_SUFFIX + "\"");
        if (oldStart >= 0) {
            tail = tail.substring(tail.indexOf("</g>", oldStart) + 4);
        }
        return {
            head: text.substring(0, bodyEnd + 4),
            tail: tail,
            layer: open[1],
            newline: text.indexOf("\r\n") >= 0 ? "\r\n" : "\n",
            paths: paths
        };
    }

    /** Path data -> array of rings, each { x: [], y: [] } without the closing point. */
    function parseRings(d, label) {
        if (/[CcSsQqTtAa]/.test(d)) { throw new Error("Path " + label + " contains curves; only straight segments are supported."); }
        var tok = d.match(/[MmLlHhVvZz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) || [];
        var rings = [], ring = null, cmd = "", x = 0, y = 0, sx = 0, sy = 0, i = 0;
        while (i < tok.length) {
            var t = tok[i];
            if (/^[A-Za-z]$/.test(t)) {
                cmd = t;
                i++;
                if (cmd === "z" || cmd === "Z") { x = sx; y = sy; ring = null; }
                continue;
            }
            switch (cmd) {
            case "M": x = Number(t); y = Number(tok[i + 1]); i += 2; break;
            case "L": x = Number(t); y = Number(tok[i + 1]); i += 2; break;
            case "m": x += Number(t); y += Number(tok[i + 1]); i += 2; break;
            case "l": x += Number(t); y += Number(tok[i + 1]); i += 2; break;
            case "H": x = Number(t); i++; break;
            case "h": x += Number(t); i++; break;
            case "V": y = Number(t); i++; break;
            case "v": y += Number(t); i++; break;
            default: throw new Error("Path " + label + " has malformed data.");
            }
            if (cmd === "M" || cmd === "m") {
                sx = x; sy = y;
                ring = null;
                cmd = cmd === "M" ? "L" : "l";
            }
            if (!ring) {
                ring = { x: [sx], y: [sy] };
                rings.push(ring);
                if (x === sx && y === sy) { continue; }
            }
            var n = ring.x.length;
            if (x !== ring.x[n - 1] || y !== ring.y[n - 1]) { ring.x.push(x); ring.y.push(y); }
        }
        var out = [];
        for (var r = 0; r < rings.length; r++) {
            ring = rings[r];
            var last = ring.x.length - 1;
            // FME repeats the start point at the end, a rounding error away from it.
            var near = 1e-6 * Math.max(1, Math.abs(ring.x[0]), Math.abs(ring.y[0]));
            if (last > 0 && Math.abs(ring.x[last] - ring.x[0]) <= near && Math.abs(ring.y[last] - ring.y[0]) <= near) {
                ring.x.pop(); ring.y.pop();
            }
            if (ring.x.length > 2) { out.push(ring); }
        }
        return out;
    }

    // ---- Topology --------------------------------------------------------

    /** Half the last digit of a number written with 6 significant digits. */
    function roundingError(v) {
        v = Math.abs(v);
        if (v < 1) { return 0.000005; }
        return 0.5 * Math.pow(10, Math.floor(Math.log(v) / Math.LN10 + 1e-9) - 5);
    }

    /**
     * Pairs every border segment with the same segment, drawn in the opposite
     * direction, in a neighbouring path.
     *
     * FME rounds each ring's start point to 6 digits, so neighbouring rings are
     * offset from each other by a few units, while the segments themselves stay
     * precise. Segments therefore match loosely on position, tightly on shape.
     */
    function buildTopology(paths) {
        var x = [], y = [], next = [], owner = [], partner = [], maxCoord = 0;
        var p, r, i, n;
        for (p = 0; p < paths.length; p++) {
            var rings = parseRings(paths[p].d, paths[p].geoid || String(p + 1));
            for (r = 0; r < rings.length; r++) {
                var first = x.length;
                n = rings[r].x.length;
                for (i = 0; i < n; i++) {
                    x.push(rings[r].x[i]);
                    y.push(rings[r].y[i]);
                    next.push(i === n - 1 ? first : first + i + 1);
                    owner.push(p);
                    partner.push(-1);
                    maxCoord = Math.max(maxCoord, Math.abs(rings[r].x[i]), Math.abs(rings[r].y[i]));
                }
            }
        }

        var tol = 5 * roundingError(maxCoord);
        var cell = 4 * tol;
        var grid = {};
        var neighbours = [];
        for (p = 0; p < paths.length; p++) { neighbours.push({}); }

        for (var a = 0; a < x.length; a++) {
            var a2 = next[a];
            var dx = x[a2] - x[a], dy = y[a2] - y[a];
            var mx = (x[a] + x[a2]) / 2, my = (y[a] + y[a2]) / 2;
            var shapeTol = 0.02 + 1e-4 * (Math.abs(dx) + Math.abs(dy));
            var best = -1, bestDist = tol;
            var cx0 = Math.floor((mx - tol) / cell), cx1 = Math.floor((mx + tol) / cell);
            var cy0 = Math.floor((my - tol) / cell), cy1 = Math.floor((my + tol) / cell);
            for (var cx = cx0; cx <= cx1; cx++) {
                for (var cy = cy0; cy <= cy1; cy++) {
                    var bucket = grid[cx + "_" + cy];
                    if (!bucket) { continue; }
                    for (i = 0; i < bucket.length; i++) {
                        var b = bucket[i];
                        if (partner[b] >= 0 || owner[b] === owner[a]) { continue; }
                        var b2 = next[b];
                        if (Math.abs(x[b2] - x[b] + dx) > shapeTol || Math.abs(y[b2] - y[b] + dy) > shapeTol) { continue; }
                        var dist = Math.max(Math.abs(x[b2] - x[a]), Math.abs(y[b2] - y[a]));
                        if (dist <= bestDist) { best = b; bestDist = dist; }
                    }
                }
            }
            if (best >= 0) {
                partner[a] = best;
                partner[best] = a;
                neighbours[owner[a]][owner[best]] = true;
                neighbours[owner[best]][owner[a]] = true;
            } else {
                var key = Math.floor(mx / cell) + "_" + Math.floor(my / cell);
                if (grid[key]) { grid[key].push(a); } else { grid[key] = [a]; }
            }
        }
        return { x: x, y: y, next: next, owner: owner, partner: partner, neighbours: neighbours };
    }

    /** Splits path indices into sets whose members are connected by shared borders. */
    function connectedSets(topo, members) {
        var left = {}, sets = [], i;
        for (i = 0; i < members.length; i++) { left[members[i]] = true; }
        for (i = 0; i < members.length; i++) {
            if (!left[members[i]]) { continue; }
            var set = [members[i]];
            left[members[i]] = false;
            for (var k = 0; k < set.length; k++) {
                for (var j = 0; j < members.length; j++) {
                    if (left[members[j]] && topo.neighbours[set[k]][members[j]]) {
                        left[members[j]] = false;
                        set.push(members[j]);
                    }
                }
            }
            sets.push(set);
        }
        return sets;
    }

    /** Outline of the union of the given paths, as rings of vertex indices. */
    function mergeOutline(topo, members) {
        var inGroup = {}, parent = {}, out = {}, edges = [], i, e;
        for (i = 0; i < members.length; i++) { inGroup[members[i]] = true; }

        function find(v) {
            var root = v;
            while (parent[root] !== undefined) { root = parent[root]; }
            while (v !== root) { var up = parent[v]; parent[v] = root; v = up; }
            return root;
        }
        function join(u, v) {
            u = find(u); v = find(v);
            if (u !== v) { parent[u] = v; }
        }

        for (e = 0; e < topo.x.length; e++) {
            if (!inGroup[topo.owner[e]]) { continue; }
            var q = topo.partner[e];
            if (q >= 0 && inGroup[topo.owner[q]]) {
                join(e, topo.next[q]);
                join(topo.next[e], q);
            } else {
                edges.push(e);
            }
        }
        for (i = 0; i < edges.length; i++) {
            var node = find(edges[i]);
            if (out[node]) { out[node].push(edges[i]); } else { out[node] = [edges[i]]; }
        }

        // Walk the surviving segments, cutting a ring whenever a point repeats.
        var rings = [], used = {};
        for (i = 0; i < edges.length; i++) {
            if (used[edges[i]]) { continue; }
            var walk = [], at = {}, cur = edges[i];
            while (cur !== undefined) {
                used[cur] = true;
                at[find(cur)] = walk.length;
                walk.push(cur);
                var end = find(topo.next[cur]);
                if (at[end] !== undefined) {
                    var ring = walk.splice(at[end], walk.length - at[end]);
                    for (var k = 0; k < ring.length; k++) { delete at[find(ring[k])]; }
                    if (ring.length > 2) { rings.push(ring); }
                }
                cur = undefined;
                var choices = out[end];
                for (var c = 0; choices && c < choices.length; c++) {
                    if (!used[choices[c]]) { cur = choices[c]; break; }
                }
            }
        }
        return rings;
    }

    // ---- Output ----------------------------------------------------------

    function formatNumber(v) {
        if (Math.abs(v) >= 999999.5) { return String(Math.round(v)); }
        return String(Number(v.toPrecision(6)));
    }

    function outlineData(topo, rings) {
        var parts = [];
        for (var r = 0; r < rings.length; r++) {
            var ring = rings[r];
            var sx = formatNumber(topo.x[ring[0]]), sy = formatNumber(topo.y[ring[0]]);
            // Offsets are taken from the position as written, so rounding never adds up.
            var px = Number(sx), py = Number(sy);
            parts.push("M " + sx + "," + sy + " l");
            for (var i = 1; i < ring.length; i++) {
                var dx = formatNumber(topo.x[ring[i]] - px), dy = formatNumber(topo.y[ring[i]] - py);
                px += Number(dx);
                py += Number(dy);
                parts.push(dx + "," + dy);
            }
            parts.push("z");
        }
        return parts.join(" ") + " ";
    }

    /** Last two digits of a GEOID without leading zeros. */
    function districtNumber(geoid) {
        return parseInt(geoid.slice(-2), 10);
    }

    /** ["0628","0629","0641"] -> "28-29, 41" */
    function rangeName(geoids) {
        var nums = [], parts = [], i;
        for (i = 0; i < geoids.length; i++) { nums.push(districtNumber(geoids[i])); }
        nums.sort(function (a, b) { return a - b; });
        i = 0;
        while (i < nums.length) {
            var j = i;
            while (j + 1 < nums.length && nums[j + 1] === nums[j] + 1) { j++; }
            parts.push(i === j ? String(nums[i]) : nums[i] + "-" + nums[j]);
            i = j + 1;
        }
        return parts.join(", ");
    }

    /** The lowest member's tag, with the attributes that describe one district changed. */
    function rangeTag(tag, name, data) {
        return tag
            .replace(/\sfme:(AFFGEOID|GEOID|LSAD)="[^"]*"/g, "")
            .replace(/(\sfme:CD\d+FP=")[^"]*"/, "$1" + RANGE_DISTRICT + "\"")
            .replace(/(\sfme:NAMELSAD=")[^"]*"/, "$1" + name + "\"")
            .replace(/(\sfme:(?:ALAND|AWATER|Shape_Leng|Shape_Area)=")[^"]*"/g, "$10\"")
            .replace(/(\sd=")[^"]*"/, "$1" + data + "\"");
    }

    /** groups: arrays of path indices. Returns the text of the combined SVG. */
    function combine(svg, topo, groups) {
        var replaced = {}, dropped = {}, g, i;
        for (g = 0; g < groups.length; g++) {
            var members = groups[g], lowest = members[0], geoids = [];
            if (members.length < 2 || connectedSets(topo, members).length !== 1) {
                throw new Error("Every group needs two or more adjacent paths.");
            }
            for (i = 0; i < members.length; i++) {
                if (dropped[members[i]]) { throw new Error("A path can only be in one group."); }
                dropped[members[i]] = true;
                geoids.push(svg.paths[members[i]].geoid);
                if (svg.paths[members[i]].geoid < svg.paths[lowest].geoid) { lowest = members[i]; }
            }
            var data = outlineData(topo, mergeOutline(topo, members));
            replaced[lowest] = rangeTag(svg.paths[lowest].tag, rangeName(geoids), data);
        }
        var lines = ["", "<g id=\"" + svg.layer + RANGE_SUFFIX + "\" >"];
        for (i = 0; i < svg.paths.length; i++) {
            if (replaced[i]) { lines.push(replaced[i]); }
            else if (!dropped[i]) { lines.push(svg.paths[i].tag); }
        }
        lines.push("</g>");
        return svg.head + lines.join(svg.newline) + svg.tail;
    }

    return {
        parseSvg: parseSvg,
        parseRings: parseRings,
        buildTopology: buildTopology,
        connectedSets: connectedSets,
        mergeOutline: mergeOutline,
        rangeName: rangeName,
        combine: combine
    };
}());

// ---- Illustrator user interface --------------------------------------------

var CombineRangesUI = (function () {
    var core = CombineRanges;

    // BINARY keeps every byte, including line endings, exactly as it was.
    function readFile(file) {
        file.encoding = "BINARY";
        if (!file.open("r")) { throw new Error("Cannot read " + file.fsName + ": " + file.error); }
        var text = file.read();
        file.close();
        return text;
    }

    function writeFile(file, text) {
        file.encoding = "BINARY";
        if (!file.open("w")) { throw new Error("Cannot write " + file.fsName + ": " + file.error); }
        var ok = file.write(text);
        ok = file.close() && ok;
        if (!ok) { throw new Error("Cannot write " + file.fsName + ": " + file.error); }
    }

    function activeSvgFile() {
        if (app.documents.length === 0) { return null; }
        try {
            var file = new File(app.activeDocument.fullName);
            return (file.exists && /\.svg$/i.test(file.name)) ? file : null;
        } catch (e) { // a document that was never saved has no file
            return null;
        }
    }

    function chooseFile() {
        return File.openDialog("Choose the SVG file to combine", function (f) {
            return (f instanceof Folder) || /\.svg$/i.test(f.name);
        });
    }

    /** Builds the dialog without showing it. dialog.answer and dialog.groups hold the result. */
    function buildDialog(file, svg, topo) {
        var order = [], boxes = {}, i;
        for (i = 0; i < svg.paths.length; i++) { if (svg.paths[i].geoid) { order.push(i); } }
        order.sort(function (a, b) {
            var ga = svg.paths[a].geoid, gb = svg.paths[b].geoid;
            return ga < gb ? -1 : (ga > gb ? 1 : 0);
        });

        var dlg = new Window("dialog", "Combine paths into ranges");
        dlg.orientation = "column";
        dlg.alignChildren = "fill";
        dlg.groups = [];
        dlg.answer = "cancel";

        var top = dlg.add("group");
        var source = top.add("statictext", undefined, "File: " + decodeURI(file.name));
        source.alignment = ["fill", "center"];
        var other = top.add("button", undefined, "Other file...");
        other.alignment = ["right", "center"];

        var list = dlg.add("panel", undefined, "Paths (fme:GEOID)");
        list.orientation = "row";
        list.alignChildren = ["left", "top"];
        list.margins = 16;
        list.spacing = 18;
        var rows = Math.max(10, Math.ceil(order.length / 6)), column = null;
        for (i = 0; i < order.length; i++) {
            if (i % rows === 0) {
                column = list.add("group");
                column.orientation = "column";
                column.alignChildren = "left";
                column.spacing = 4;
            }
            var box = column.add("checkbox", undefined, svg.paths[order[i]].geoid);
            box.helpTip = svg.paths[order[i]].name || "";
            box.onClick = refresh;
            boxes[order[i]] = box;
        }

        var status = dlg.add("statictext", undefined, "", { multiline: true });
        status.preferredSize = [480, 54];

        var actions = dlg.add("group");
        var addButton = actions.add("button", undefined, "Add group");
        var clearButton = actions.add("button", undefined, "Clear ticks");

        var groupPanel = dlg.add("panel", undefined, "Groups to merge");
        groupPanel.orientation = "row";
        groupPanel.alignChildren = ["fill", "top"];
        groupPanel.margins = 16;
        var groupList = groupPanel.add("listbox", undefined, []);
        groupList.preferredSize = [360, 90];
        var removeButton = groupPanel.add("button", undefined, "Remove group");
        removeButton.alignment = ["right", "top"];

        var buttons = dlg.add("group");
        buttons.alignment = "right";
        buttons.add("button", undefined, "Cancel", { name: "cancel" });
        var okButton = buttons.add("button", undefined, "Combine", { name: "ok" });

        function ticked() {
            var result = [];
            for (var k = 0; k < order.length; k++) {
                if (boxes[order[k]].enabled && boxes[order[k]].value) { result.push(order[k]); }
            }
            return result;
        }

        function geoidsOf(indices) {
            var result = [];
            for (var k = 0; k < indices.length; k++) { result.push(svg.paths[indices[k]].geoid); }
            return result.sort();
        }

        /** Ungrouped, unticked paths that touch the ticked ones. */
        function available(sel) {
            var result = [];
            for (var k = 0; k < order.length; k++) {
                var idx = order[k];
                if (!boxes[idx].enabled || boxes[idx].value) { continue; }
                for (var s = 0; s < sel.length; s++) {
                    if (topo.neighbours[idx][sel[s]]) { result.push(idx); break; }
                }
            }
            return result;
        }

        function refresh() {
            var sel = ticked(), sets = core.connectedSets(topo, sel), text = "";
            if (sel.length === 0) {
                text = dlg.groups.length ? "Tick paths to start another group, or click Combine." : "Tick two or more adjacent paths, then click Add group.";
            } else if (sets.length > 1) {
                var parts = [];
                for (var k = 0; k < sets.length; k++) { parts.push(geoidsOf(sets[k]).join(" ")); }
                text = "Not all adjacent. Separate pieces: " + parts.join("  |  ");
            } else {
                var next = geoidsOf(available(sel));
                text = (sel.length > 1 ? "Range: " + core.rangeName(geoidsOf(sel)) + ".  " : "") +
                    "Adjacent: " + (next.length ? next.join(" ") : "none");
            }
            status.text = text;
            addButton.enabled = sel.length > 1 && sets.length === 1;
            clearButton.enabled = sel.length > 0;
            removeButton.enabled = groupList.selection !== null;
            okButton.enabled = dlg.groups.length > 0 || addButton.enabled;
        }

        function addGroup() {
            var sel = ticked();
            for (var k = 0; k < sel.length; k++) { boxes[sel[k]].enabled = false; }
            dlg.groups.push(sel);
            groupList.add("item", core.rangeName(geoidsOf(sel)));
            refresh();
        }

        addButton.onClick = addGroup;
        clearButton.onClick = function () {
            var sel = ticked();
            for (var k = 0; k < sel.length; k++) { boxes[sel[k]].value = false; }
            refresh();
        };
        groupList.onChange = refresh;
        removeButton.onClick = function () {
            var at = groupList.selection.index;
            var members = dlg.groups.splice(at, 1)[0];
            for (var k = 0; k < members.length; k++) {
                boxes[members[k]].enabled = true;
                boxes[members[k]].value = false;
            }
            groupList.remove(at);
            refresh();
        };
        okButton.onClick = function () {
            var sel = ticked();
            if (sel.length > 0) {
                if (!addButton.enabled) {
                    alert("The ticked paths are not a complete group.\nTick adjacent paths and add them, or clear the ticks.");
                    return;
                }
                addGroup();
            }
            dlg.answer = "combine";
            dlg.close(1);
        };
        other.onClick = function () { dlg.answer = "other"; dlg.close(3); };

        // For automated checks of the dialog.
        dlg.controls = { boxes: boxes, order: order, status: status, add: addButton, clear: clearButton, list: groupList, remove: removeButton, ok: okButton };
        refresh();
        return dlg;
    }

    /** Opens the result; an already open, unmodified copy is reloaded. */
    function openResult(file) {
        for (var i = 0; i < app.documents.length; i++) {
            var doc = app.documents[i], path = "";
            try { path = new File(doc.fullName).fsName; } catch (e) { path = ""; }
            if (path.toLowerCase() !== file.fsName.toLowerCase()) { continue; }
            if (!doc.saved) {
                alert("Saved " + file.fsName + "\n\nAn older version is open with unsaved changes, so it was left alone. Close it and open the file again to see the result.");
                return;
            }
            doc.close(SaveOptions.DONOTSAVECHANGES);
            break;
        }
        app.open(file);
    }

    function main() {
        var file = activeSvgFile() || chooseFile();
        while (file) {
            var svg = core.parseSvg(readFile(file)), count = 0;
            for (var i = 0; i < svg.paths.length; i++) { if (svg.paths[i].geoid) { count++; } }
            if (count < 2) {
                alert(decodeURI(file.name) + " does not contain paths with an fme:GEOID attribute.\nChoose the original exported SVG.");
                file = chooseFile();
                continue;
            }
            var topo = core.buildTopology(svg.paths);
            var dlg = buildDialog(file, svg, topo);
            dlg.show();
            if (dlg.answer === "other") {
                file = chooseFile() || file;
                continue;
            }
            if (dlg.answer !== "combine") { return; }

            var base = file.fsName.replace(/(_combined)?\.svg$/i, "");
            var target = new File(base + "_combined.svg").saveDlg("Save the combined SVG", "SVG:*.svg");
            if (!target) { return; }
            if (!/\.svg$/i.test(target.name)) { target = new File(target.fsName + ".svg"); }
            if (target.fsName.toLowerCase() === file.fsName.toLowerCase() && !/_combined\.svg$/i.test(file.name)) {
                alert("Choose a different name so the original file is kept.");
                return;
            }
            writeFile(target, core.combine(svg, topo, dlg.groups));
            openResult(target);
            return;
        }
    }

    return { main: main, buildDialog: buildDialog, readFile: readFile, writeFile: writeFile };
}());

// The tests load this file with COMBINE_RANGES_NO_UI defined.
if (typeof app !== "undefined" && typeof COMBINE_RANGES_NO_UI === "undefined") {
    try {
        CombineRangesUI.main();
    } catch (err) {
        alert("Combine ranges stopped:\n" + err.message);
    }
}
