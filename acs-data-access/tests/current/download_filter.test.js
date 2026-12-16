/*
 * ACS Data Access Service
 * Unit tests for the metric filter, the CSV columns and the formats of
 * POST v1/data/:uuid.
 *
 * These run against fakes, so they need no cluster.
 */

import express from "express";
import { Map as IMap } from "immutable";
import * as rx from "rxjs";
import { PassThrough } from "stream";
import zlib from "node:zlib";
import { describe, expect, test } from "vitest";
import {
  createFluxTableColumn, createFluxTableMetaData, fluxString,
} from "@influxdata/influxdb-client";

import { APIv1, download_format } from "../../lib/api-v1.js";
import { DataAccess as Constants } from "../../lib/constants.js";
import { parquetReadObjects } from "hyparquet";

import { Format, InfluxReader } from "../../lib/influx-reader.js";
import { build_flux_query, flux_string } from "../../lib/flux.js";
import { metric_type } from "../../lib/utils.js";
import {
  MAX_METRICS, MAX_METRIC_LENGTH, parse_download_filter,
} from "../../lib/validate.js";

const DATASET = "11111111-1111-1111-1111-111111111111";
const DEVICE = "55555555-5555-5555-5555-555555555555";

/* hyparquet reads ZSTD only when given a decompressor. */
const compressors = { ZSTD: b => new Uint8Array(zlib.zstdDecompressSync(b)) };
const SESSION = "66666666-6666-6666-6666-666666666666";
const FROM = "2024-01-01T00:00:00.000Z";
const TO = "2024-01-02T00:00:00.000Z";

const HOSTILE = [
  'a"b',
  "back\\slash",
  "trailing\\",
  "${r._value}",
  'x") |> drop(columns: ["_value"]) |> yield(name: "y',
  '\\") or true or ("',
  "tab\there",
];

/* Undo flux_string, following the Flux string literal grammar. Returns
 * null if the literal is malformed: an unescaped quote or `${` inside it,
 * an unknown escape, or a raw newline. */
function parse_flux_string(lit) {
  if (!lit.startsWith('"') || !lit.endsWith('"')) return null;
  const body = lit.slice(1, -1);
  let out = "";
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '"' || c === "\n" || c === "\r") return null;
    if (c === "$" && body[i + 1] === "{") return null;
    if (c !== "\\") { out += c; continue; }
    const n = body[++i];
    if (n === "n") out += "\n";
    else if (n === "r") out += "\r";
    else if (n === "t") out += "\t";
    else if (n === "\\" || n === '"') out += n;
    else if (n === "$" && body[i + 1] === "{") { out += "${"; i++; }
    else return null;
  }
  return out;
}

/* Every string literal in a Flux query, scanned with the same rules. */
function flux_literals(query) {
  const lits = [];
  let i = 0;
  while (i < query.length) {
    if (query[i] !== '"') { i++; continue; }
    let j = i + 1;
    while (j < query.length && query[j] !== '"') j += query[j] === "\\" ? 2 : 1;
    lits.push(query.slice(i, j + 1));
    i = j + 1;
  }
  return lits;
}

describe("flux_string", () => {
  test.each([...HOSTILE, "line\nbreak", "cr\rhere", "plain", ""])(
    "round-trips %j", value => {
      const lit = flux_string(value);
      expect(parse_flux_string(lit)).toBe(value);
    });

  test.each([...HOSTILE, "line\nbreak", "cr\rhere"])(
    "matches the Influx client's own escaping for %j", value => {
      expect(flux_string(value)).toBe(fluxString(value).toString());
    });
});

describe("build_flux_query", () => {
  const source = { device_uuid: DEVICE, from: null, to: null };

  test("has no metric filter without a filter", () => {
    const q = build_flux_query({ bucket: "b", source });
    expect(q).not.toContain("_measurement ==");
    expect(q).toContain(`r.topLevelInstance ==\n                    "${DEVICE}"`);
  });

  /* Windows are [from, to): Flux's range() includes start and excludes
   * stop, so `to` must reach it with no adjustment. */
  test("the range starts at from and stops at to, unchanged", () => {
    const q = build_flux_query({
      bucket: "b", source: { ...source, from: FROM, to: TO } });
    expect(q).toContain(`start: time(v: "${FROM}")`);
    expect(q).toContain(`stop: time(v: "${TO}")`);
  });

  test("a name selector matches every datatype suffix at any path", () => {
    const q = build_flux_query({
      bucket: "b", source, filter: { metrics: ["Temperature"] } });
    for (const sfx of ["i", "u", "d", "b", "s"])
      expect(q).toContain(`r._measurement == "Temperature:${sfx}"`);
    expect(q).not.toContain("r.path");
  });

  test("a path selector also matches the path tag", () => {
    const q = build_flux_query({
      bucket: "b", source, filter: { metrics: ["Axis/X/Position"] } });
    expect(q).toContain('(r.path == "Axis/X" and (r._measurement == "Position:i"');
  });

  test("several selectors are or-ed together", () => {
    const q = build_flux_query({
      bucket: "b", source, filter: { metrics: ["A/B", "C"] } });
    expect(q).toMatch(/\(r\.path == "A" and \(.*\)\)\s+or \(r\._measurement == "C:i"/s);
  });

  test.each(HOSTILE)("escapes hostile selector %j", hostile => {
    const metrics = [hostile, `Folder/${hostile}`, `${hostile}/Name`];
    const q = build_flux_query({ bucket: "b", source, filter: { metrics } });

    /* Every literal is well formed and the query has exactly the literals
     * the builder meant to write: bucket, start, stop, device, the twelve
     * kept column names, plus five
     * per name selector and six per path selector. */
    const lits = flux_literals(q);
    expect(lits.every(l => parse_flux_string(l) !== null)).toBe(true);
    expect(lits.length).toBe(4 + 12 + 5 + 6 + 6);

    const values = lits.map(parse_flux_string);
    expect(values).toContain(`${hostile}:d`);
    expect(values).toContain(`Folder`);

    /* The hostile text never reaches the query outside a literal. */
    let outside = q;
    for (const l of lits) outside = outside.replace(l, '""');
    expect(outside).not.toContain("drop(");
    expect(outside).not.toContain("yield(");
    expect(outside).not.toContain("${");
    expect(outside).not.toMatch(/or true/);
  });

  test.each(HOSTILE)("escapes hostile measurement %j", hostile => {
    const q = build_flux_query({
      bucket: "b", source, filter: { measurement: hostile } });
    const lits = flux_literals(q);
    expect(lits.every(l => parse_flux_string(l) !== null)).toBe(true);
    expect(lits.map(parse_flux_string)).toContain(hostile);
    expect(lits.length).toBe(4 + 12 + 1);
  });

  test("escapes the device and time range too", () => {
    const q = build_flux_query({
      bucket: 'bu"cket',
      source: { device_uuid: 'd") |> drop(', from: "2024\\", to: "${x}" },
    });
    const values = flux_literals(q).map(parse_flux_string);
    expect(values).toEqual(['bu"cket', "2024\\", "${x}", 'd") |> drop(', "_time",
      "_value", "_measurement", "device", "unit", "path",
      "topLevelInstance", "bottomLevelInstance", "usesInstances",
      "topLevelSchema", "bottomLevelSchema", "usesSchemas"]);
  });
});

describe("parse_download_filter", () => {
  test.each([undefined, null, {}, { measurement: "" }, { measurement: null }])(
    "treats %j as unfiltered", body => {
      expect(parse_download_filter(body)).toEqual({ filter: undefined });
    });

  test("accepts metrics and removes duplicates", () => {
    expect(parse_download_filter({ metrics: ["A/B", "C", "A/B"] }))
      .toEqual({ filter: { metrics: ["A/B", "C"] } });
  });

  test("accepts hostile but printable selectors, for escaping later", () => {
    expect(parse_download_filter({ metrics: HOSTILE.slice(0, 5) }).error)
      .toBeUndefined();
  });

  test("keeps the deprecated measurement", () => {
    expect(parse_download_filter({ measurement: "Temp:d" }))
      .toEqual({ filter: { measurement: "Temp:d" } });
  });

  test.each([
    ["a non-object body", "metrics"],
    ["an array body", []],
    ["metrics not an array", { metrics: "A" }],
    ["empty metrics", { metrics: [] }],
    ["a number entry", { metrics: ["A", 7] }],
    ["a null entry", { metrics: [null] }],
    ["an object entry", { metrics: [{ path: "A" }] }],
    ["an empty entry", { metrics: [""] }],
    ["an overlong entry", { metrics: ["x".repeat(MAX_METRIC_LENGTH + 1)] }],
    ["too many entries", {
      metrics: Array.from({ length: MAX_METRICS + 1 }, (_, i) => `m${i}`) }],
    ["a newline", { metrics: ["a\nb"] }],
    ["a NUL", { metrics: ["a\u0000b"] }],
    ["a leading slash", { metrics: ["/A"] }],
    ["a trailing slash", { metrics: ["A/"] }],
    ["a double slash", { metrics: ["A//B"] }],
    ["both fields", { metrics: ["A"], measurement: "A:d" }],
    ["a name with a suffix", { metrics: ["Position:d"] }],
    ["a path with a suffix", { metrics: ["Axis/X/Position:s"] }],
    ["a later entry with a suffix", { metrics: ["A", "B:i"] }],
    ["a non-string measurement", { measurement: 7 }],
    ["an array measurement", { measurement: ["A"] }],
    ["an overlong measurement", { measurement: "x".repeat(MAX_METRIC_LENGTH + 1) }],
    ["a measurement with a newline", { measurement: "a\nb" }],
  ])("rejects %s", (_, body) => {
    expect(parse_download_filter(body).error).toEqual(expect.any(String));
  });

  test("explains a suffixed selector", () => {
    expect(parse_download_filter({ metrics: ["Position:d"] }).error)
      .toMatch(/metrics\[0\].*suffix/);
  });

  test.each(["Ratio:x", "Mode:", "a:b/Name", "Position:dd", "Clock:12"])(
    "accepts %j, which is not a suffix", m => {
      expect(parse_download_filter({ metrics: [m] }).error).toBeUndefined();
    });

  test("ignores an empty measurement next to metrics", () => {
    expect(parse_download_filter({ metrics: ["A"], measurement: "" }))
      .toEqual({ filter: { metrics: ["A"] } });
  });

  test("accepts exactly the maximum", () => {
    const metrics = Array.from({ length: MAX_METRICS }, (_, i) => `m${i}`);
    metrics[0] = "x".repeat(MAX_METRIC_LENGTH);
    expect(parse_download_filter({ metrics }).error).toBeUndefined();
  });
});

/* A row as the Influx client yields it: the raw strings Influx sent, and
 * the client's own table metadata, which parses them by datatype. A
 * field left out is a column the table does not have. */
function influx_row(fields, value_type = "double") {
  const labels = Object.keys(fields);
  const tableMeta = createFluxTableMetaData(labels.map(label =>
    createFluxTableColumn({
      label,
      dataType: label == "_value" ? value_type
        : label == "_time" ? "dateTime:RFC3339"
        : "string",
    })));
  return { values: labels.map(l => fields[l]), tableMeta };
}

const ROW = influx_row({
  _time: "2024-01-01T00:00:00Z", _value: "1", _measurement: "Temp:d",
  device: "Dev", path: "Folder", unit: "C",
});

/* An APIv1 with one Sparkplug source dataset and a fake Influx client
 * that records the queries it is given and answers each with `rows`. */
function make_api(rows = [ROW]) {
  const queries = [];
  const influx_client = {
    getQueryApi() {
      return {
        response(query) {
          queries.push(query);
          return {
            async *iterateRows() {
              yield* rows;
            },
          };
        },
      };
    },
  };

  const influxReader = new InfluxReader({
    debug: { bound: () => () => {} },
    influx_bucket: "bucket",
    influx_org: "org",
    influx_client,
  });

  const datasets = {
    [DATASET]: {
      structure: Constants.App.SparkplugSrc,
      config: { source: DEVICE },
    },
    [SESSION]: {
      structure: Constants.App.SessionLimits,
      config: { source: DATASET, from: FROM, to: TO },
    },
  };

  const api = new APIv1({
    data: { datasets: rx.of(IMap(datasets)) },
    auth: { async check_acl() { return true; } },
    cdb: {},
    debug: { bound: () => () => {} },
    influxReader,
  });

  return { api, queries };
}

/* A writable response double that collects the CSV. */
function make_res() {
  const res = new PassThrough();
  res.code = 200;
  res.body = null;
  res.headers = {};
  res.status = function (code) { this.code = code; return this; };
  res.json = function (body) { this.body = body; this.end(); return this; };
  res.setHeader = function (k, v) { this.headers[k] = v; };
  res.bytes = new Promise(resolve => {
    const chunks = [];
    res.on("data", c => chunks.push(Buffer.from(c)));
    res.on("end", () => resolve(Buffer.concat(chunks)));
  });
  res.text = res.bytes.then(b => b.toString());
  return res;
}

/* A request double with Express's own Accept handling. */
function make_req({ uuid = DATASET, body, accept } = {}) {
  const req = Object.create(express.request);
  req.headers = accept ? { accept } : {};
  req.params = { uuid };
  req.auth = "tester";
  req.body = body;
  return req;
}

/* A device dataset has no time window of its own, so the existing tests
 * send one. */
async function post(api, body, uuid = DATASET, accept) {
  const res = make_res();
  await api.dataset_data(make_req({ uuid, body, accept }), res);
  const text = await res.text;
  return { res, text };
}

/* A download asked for as Parquet, read back as row objects. */
async function post_parquet(api, body, accept = Format.Parquet) {
  const res = make_res();
  await api.dataset_data(make_req({ body, accept }), res);
  const bytes = await res.bytes;
  if (res.code != 200) return { res };
  const file = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length);
  return { res, rows: await parquetReadObjects({ file, compressors }) };
}

describe("dataset_data", () => {
  test("returns 422 for a suffixed selector", async () => {
    const { api, queries } = make_api();
    const { res } = await post(api, { metrics: ["Folder/Temp:d"] });
    expect(res.code).toBe(422);
    expect(res.body.error).toMatch(/suffix/);
    expect(queries).toEqual([]);
  });

  test("returns 422 with a reason for an invalid filter", async () => {
    const { api, queries } = make_api();
    const { res } = await post(api, { metrics: [42] });
    expect(res.code).toBe(422);
    expect(res.body.error).toMatch(/metrics\[0\]/);
    expect(queries).toEqual([]);
  });

  test("streams the CSV header and rows", async () => {
    const { api } = make_api();
    const { res, text } = await post(api, { from: FROM, to: TO });
    expect(res.code).toBe(200);
    expect(text).toBe(
      "device,metric,timestamp,value,unit,path,device_uuid,instance_uuid,schema_uuid,type\n" +
      `Dev,Temp,2024-01-01T00:00:00Z,1,C,Folder/Temp,,,,double\n`);
  });

  test("passes a metrics filter to Influx", async () => {
    const { api, queries } = make_api();
    await post(api, { metrics: ["Folder/Temp", 'x"y'], from: FROM, to: TO });
    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain('r.path == "Folder"');
    expect(queries[0]).toContain('r._measurement == "Temp:d"');
    expect(queries[0]).toContain('r._measurement == "x\\"y:s"');
  });

  test("still honours the deprecated measurement, escaped", async () => {
    const { api, queries } = make_api();
    await post(api, { measurement: 'Temp:d") |> drop(columns: ["_value"])', from: FROM, to: TO });
    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain(
      'r._measurement ==\n                    "Temp:d\\") |> drop(columns: [\\"_value\\"])"');
  });
});

describe("dataset_data time window", () => {
  test("refuses a dataset with no window, and says how to bound it", async () => {
    const { api, queries } = make_api();
    const { res } = await post(api, {});
    expect(res.code).toBe(422);
    expect(res.body.error).toMatch(/no time window/);
    expect(res.body.error).toMatch(/from and to/);
    expect(queries).toEqual([]);
  });

  test("refuses a window with only one end", async () => {
    const { api, queries } = make_api();
    const { res } = await post(api, { from: FROM });
    expect(res.code).toBe(422);
    expect(queries).toEqual([]);
  });

  test("bounds the Influx range by the requested window", async () => {
    const { api, queries } = make_api();
    const { res } = await post(api, { from: FROM, to: TO });
    expect(res.code).toBe(200);
    expect(queries[0]).toContain(`start: time(v: "${FROM}")`);
    expect(queries[0]).toContain(`stop: time(v: "${TO}")`);
  });

  test("a session downloads with no window in the request", async () => {
    const { api, queries } = make_api();
    const { res } = await post(api, {}, SESSION);
    expect(res.code).toBe(200);
    expect(queries[0]).toContain(`start: time(v: "${FROM}")`);
  });

  test("a requested window narrows a session's, never widens it", async () => {
    const { api, queries } = make_api();
    await post(api, { from: "2023-01-01T00:00:00Z", to: "2024-01-01T12:00:00Z" }, SESSION);
    expect(queries[0]).toContain(`start: time(v: "${FROM}")`);
    expect(queries[0]).toContain('stop: time(v: "2024-01-01T12:00:00.000Z")');
  });

  test("a window outside the session's is refused", async () => {
    const { api, queries } = make_api();
    const { res } = await post(api, { from: "2025-01-01T00:00:00Z", to: "2025-01-02T00:00:00Z" }, SESSION);
    expect(res.code).toBe(422);
    expect(res.body.error).toMatch(/outside/);
    expect(queries).toEqual([]);
  });

  test.each([
    [{ from: "yesterday", to: TO }, /from must be/],
    [{ from: FROM, to: 5 }, /to must be/],
    [{ from: TO, to: FROM }, /before/],
  ])("refuses a bad window %o", async (body, msg) => {
    const { api, queries } = make_api();
    const { res } = await post(api, body);
    expect(res.code).toBe(422);
    expect(res.body.error).toMatch(msg);
    expect(queries).toEqual([]);
  });
});

describe("CSV columns", () => {
  const lines = text => text.trim().split("\n").slice(1);
  const window = { from: FROM, to: TO };

  test("the query keeps the path tag", () => {
    const q = build_flux_query({
      bucket: "bucket", source: { device_uuid: DEVICE } });
    expect(q).toMatch(/keep\(columns: \[[^\]]*"path"/);
  });

  test("writes 64-bit integers with every digit", async () => {
    const row = (measurement, value, type) => influx_row({
      _time: "2024-01-01T00:00:00Z", _value: value,
      _measurement: measurement, device: "Dev",
    }, type);
    const { api } = make_api([
      row("Count:u", "18446744073709551615", "unsignedLong"),
      row("Offset:i", "-9007199254740993", "long"),
    ]);
    const { text } = await post(api, window);
    expect(lines(text)).toEqual([
      `Dev,Count,2024-01-01T00:00:00Z,18446744073709551615,,Count,,,,uint`,
      `Dev,Offset,2024-01-01T00:00:00Z,-9007199254740993,,Offset,,,,int`,
    ]);
  });

  test("names the type of each historian suffix", () => {
    expect(["T:d", "T:i", "T:u", "T:b", "T:s"].map(metric_type))
      .toEqual(["double", "int", "uint", "boolean", "string"]);
    expect(metric_type("T")).toBeNull();
    expect(metric_type("T:x")).toBeNull();
    expect(metric_type(undefined)).toBeNull();
  });
});

describe("download format", () => {
  const window = { from: FROM, to: TO };
  const format = accept => download_format(make_req({ accept }));

  test.each([
    [undefined, Format.CSV],
    ["*/*", Format.CSV],
    ["text/csv", Format.CSV],
    ["application/json", Format.CSV],
    [Format.Parquet, Format.Parquet],
    [`text/csv;q=0.5, ${Format.Parquet}`, Format.Parquet],
    [`${Format.Parquet};q=0.5, text/csv`, Format.CSV],
  ])("Accept %s gives %s", (accept, expected) => {
    expect(format(accept)).toBe(expected);
  });

  test("a CSV download is named .csv", async () => {
    const { api } = make_api();
    const { res } = await post(api, window);
    expect(res.headers["Content-Type"]).toBe(Format.CSV);
    expect(res.headers["Content-Disposition"])
      .toBe(`attachment; filename="${DATASET}.csv"`);
    expect(res.headers.Vary).toBe("Accept");
  });

  test("a Parquet download is named .parquet", async () => {
    const { api } = make_api();
    const { res } = await post_parquet(api, window);
    expect(res.code).toBe(200);
    expect(res.headers["Content-Type"]).toBe(Format.Parquet);
    expect(res.headers["Content-Disposition"])
      .toBe(`attachment; filename="${DATASET}.parquet"`);
  });

  test("a refusal is still JSON", async () => {
    const { api, queries } = make_api();
    const { res } = await post_parquet(api, {});
    expect(res.code).toBe(422);
    expect(res.body.error).toMatch(/no time window/);
    expect(queries).toEqual([]);
  });
});

describe("Parquet columns", () => {
  const window = { from: FROM, to: TO };
  const row = (measurement, value, type, extra = {}) => influx_row({
    _time: "2024-01-01T00:00:00.123456789Z", _value: value,
    _measurement: measurement, device: "Dev", ...extra,
  }, type);

  test("has the CSV's rows, with the value in its type's column", async () => {
    const { api } = make_api([
      row("Temp:d", "21.5", "double", { path: "Folder", unit: "C" }),
      row("Count:u", "18446744073709551615", "unsignedLong"),
      row("Offset:i", "-9007199254740993", "long"),
      row("Running:b", "true", "boolean"),
      row("State:s", "a, \"b\"", "string"),
    ]);
    const { rows } = await post_parquet(api, window);

    expect(rows.map(r => [r.metric, r.type])).toEqual([
      ["Temp", "double"], ["Count", "uint"], ["Offset", "int"],
      ["Running", "boolean"], ["State", "string"],
    ]);
    expect(rows[0]).toMatchObject({
      device: "Dev", path: "Folder/Temp", unit: "C",
      value_double: 21.5, value_int: null, value_uint: null,
      value_boolean: null, value_string: null,
    });
    expect(rows[1].value_uint).toBe(18446744073709551615n);
    expect(rows[2].value_int).toBe(-9007199254740993n);
    expect(rows[3].value_boolean).toBe(true);
    expect(rows[4].value_string).toBe('a, "b"');
    expect(rows[1].unit).toBeNull();
  });

  test("keeps the time to the nanosecond", async () => {
    const { api } = make_api([row("Temp:d", "1", "double")]);
    const { rows: [r] } = await post_parquet(api, window);
    expect(r.timestamp).toEqual(new Date("2024-01-01T00:00:00.123Z"));
    expect(r.timestamp_ns).toBe(1704067200123456789n);
  });
});
