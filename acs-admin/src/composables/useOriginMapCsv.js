/*
 * Copyright (c) University of Sheffield AMRC 2025.
 */

import Papa from 'papaparse';
import { ISA95_HIERARCHY_KEY } from '@/store/useISA95Store.js';
// No 'set' export from vue in Vue 3. Use plain assignment; reactivity is handled by the parent component's set helper if needed.

const RESERVED_KEYS = ['Schema_UUID', 'Instance_UUID', 'patternProperties', '$meta', 'required'];

/* Mint a v4 UUID without depending on a crypto global being present
 * (browser and node both provide one; some test sandboxes don't). */
function mintUuid() {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
        const r = Math.floor(Math.random() * 16);
        const v = c === 'x' ? r : (r % 4) + 8;
        return v.toString(16);
    });
}

/**
 * Read the value at a path of segments, without creating anything along the
 * way. Returns undefined if any segment is missing.
 */
function valueAt(obj, segments) {
    let current = obj;
    for (const segment of segments) {
        if (current == null || typeof current !== 'object') return undefined;
        current = current[segment];
    }
    return current;
}

/**
 * Determine the node type of a schema property.
 * @param {object} prop - A value from schema.properties
 * @returns {'metric'|'object'|'schemaArray'|'unknown'}
 */
function nodeType(prop) {
    if (!prop || typeof prop !== 'object') return 'unknown';
    if ('allOf' in prop) return 'metric';
    if ('properties' in prop) return 'object';
    if ('patternProperties' in prop) return 'schemaArray';
    return 'unknown';
}

/**
 * Recursively walk the schema tree and collect metric rows that have
 * values in the model.
 *
 * @param {object} schema - The current schema node (must have .properties)
 * @param {object} model  - The current model node
 * @param {string[]} pathSegments - Accumulated path segments for the tag path
 * @returns {Array<{tagPath: string, metricSchema: object, modelValues: object}>}
 */
function collectMetricRows(schema, model, pathSegments = [], inPlaceholder = false) {
    const rows = [];

    if (!schema?.properties) return rows;

    const keys = Object.keys(schema.properties).filter(
        k => !RESERVED_KEYS.includes(k),
    );

    for (const key of keys) {
        const prop = schema.properties[key];
        const type = nodeType(prop);
        const currentPath = [...pathSegments, key];

        if (type === 'metric') {
            // Include all metric leaf nodes from the schema.
            // Populate with current model values if they exist, empty otherwise.
            const metricSchema = {
                ...prop.allOf[0]?.properties,
                ...prop.allOf[1]?.properties,
            };
            const modelValue = model?.[key];
            rows.push({
                tagPath: currentPath.join('/'),
                metricSchema,
                modelValues: (modelValue && typeof modelValue === 'object') ? modelValue : {},
            });
        } else if (type === 'object') {
            // Recurse into the child object
            rows.push(...collectMetricRows(prop, model?.[key], currentPath, inPlaceholder));
        } else if (type === 'schemaArray' && prop.patternProperties) {
            // For arrays, walk each instance in the model if present, otherwise just walk the schema
            const regexKey = Object.keys(prop.patternProperties)[0];
            const schemaForArray = prop.patternProperties[regexKey];
            const modelArray = model?.[key] || {};
            // If there are instances in the model, walk them
            for (const instanceKey of Object.keys(modelArray)) {
                rows.push(...collectMetricRows(schemaForArray, modelArray[instanceKey], [...currentPath, instanceKey], false));
            }
            // Add a placeholder row for the pattern when no instances exist, but only if we are
            // not already generating placeholder rows — prevents infinite recursion when nested
            // schemaArray properties have no model data.
            if (Object.keys(modelArray).length === 0 && !inPlaceholder) {
                rows.push(...collectMetricRows(schemaForArray, undefined, [...currentPath, '<new>'], true));
            }
        }
    }

    return rows;
}

/**
 * Apply CSV rows to the model, using a set function for reactivity.
 * @param {Array} rows - CSV rows
 * @param {Object} model - The model to mutate
 * @param {Object} schema - The schema
 * @param {Function} setFn - (optional) function(path, value, obj, delimiter) to set nested properties reactively
 * @returns {{applied: number, skipped: number, ignored: number, placeholders: number}}
 *   skipped counts rows whose path is absent from the schema; ignored counts
 *   ISA-95 hierarchy rows whose value the CSV tried to change; placeholders
 *   counts '<new>' template rows that never represent a real instance.
 */
export function applyCsvToModel(rows, model, schema, setFn) {
    let applied = 0;
    let skipped = 0;
    let ignored = 0;
    let placeholders = 0;

    const setPath = (pathArr, value) => {
        if (typeof setFn === 'function') {
            setFn(pathArr.join('.'), value, model, '.');
        } else {
            let current = model;
            for (let i = 0; i < pathArr.length - 1; i++) {
                if (current[pathArr[i]] == null || typeof current[pathArr[i]] !== 'object')
                    current[pathArr[i]] = {};
                current = current[pathArr[i]];
            }
            current[pathArr[pathArr.length - 1]] = value;
        }
    };

    /* Property keys may themselves contain '/' (the export joins path
     * segments with '/', so a key like "Player/Load" is
     * indistinguishable from nesting in the CSV). Resolve by longest
     * prefix match against the schema's actual keys instead of
     * assuming one segment per key. */
    function matchProperty(props, segments, start) {
        const rest = segments.slice(start).join('/');
        let best = null;
        for (const key of Object.keys(props)) {
            if (RESERVED_KEYS.includes(key)) continue;
            if (rest === key || rest.startsWith(key + '/')) {
                if (!best || key.length > best.key.length)
                    best = { key, consumed: key.split('/').length };
            }
        }
        return best;
    }

    /* Every schema-instance level in the model needs its Schema_UUID
     * (from the schema) and a minted Instance_UUID, or the editor
     * cannot render it and the platform cannot type it. This mirrors
     * what the editor's own metric-set path stamps. Heals levels that
     * already exist without markers, too. */
    function ensureMarkers(node, nodeSchema, pathArr) {
        const su = nodeSchema?.properties?.Schema_UUID?.const;
        if (!su) return;
        if (node.Schema_UUID == null)
            setPath([...pathArr, 'Schema_UUID'], su);
        if (node.Instance_UUID == null)
            setPath([...pathArr, 'Instance_UUID'], mintUuid());
    }

    for (const { tagPath, fields } of rows) {
        const segments = tagPath.split('/');

        // The ISA-95 hierarchy comes from the device's placement, not the
        // origin map. Never let free-text CSV values write to it.
        // Skip before traversal so we don't create the parent objects either.
        if (segments.includes(ISA95_HIERARCHY_KEY)) {
            // Only report rows where the CSV would actually have changed the
            // value, so an unmodified round-trip stays quiet.
            const csvValue = String(fields.Value ?? '').trim();
            const modelValue = String(valueAt(model, segments)?.Value ?? '');
            if (csvValue !== modelValue) ignored++;
            continue;
        }

        // '<new>' is the export's placeholder for a schema array with no
        // instances. It is never a real instance name; importing it
        // creates a phantom device object.
        if (segments.includes('<new>')) {
            placeholders++;
            console.warn('applyCsvToModel: placeholder instance row skipped:', tagPath);
            continue;
        }

        /* Walk schema and model together. */
        let schemaNode = schema;
        const modelPath = [];
        let i = 0;
        let ok = true;
        let leaf = null;

        while (i < segments.length) {
            if (!schemaNode) { ok = false; break; }

            // Schema array: the next segment is an instance name.
            if (schemaNode.patternProperties) {
                const regexKey = Object.keys(schemaNode.patternProperties)[0];
                const itemSchema = schemaNode.patternProperties[regexKey];
                const name = segments[i];
                modelPath.push(name);
                let inst = valueAt(model, modelPath);
                if (inst == null || typeof inst !== 'object') {
                    setPath(modelPath, {});
                    inst = valueAt(model, modelPath);
                }
                ensureMarkers(inst, itemSchema, modelPath);
                schemaNode = itemSchema;
                i += 1;
                continue;
            }

            if (!schemaNode.properties) { ok = false; break; }
            const m = matchProperty(schemaNode.properties, segments, i);
            if (!m) {
                console.warn('applyCsvToModel: no schema property matches', segments.slice(i).join('/'), 'for', tagPath);
                ok = false;
                break;
            }
            const childSchema = schemaNode.properties[m.key];
            modelPath.push(m.key);
            const isLast = i + m.consumed >= segments.length;

            if (isLast) {
                // Leaf: must be a metric (allOf carries the metric schema).
                if (!childSchema.allOf) {
                    console.warn('applyCsvToModel: leaf is not a metric for', tagPath);
                    ok = false;
                    break;
                }
                let metric = valueAt(model, modelPath);
                if (metric == null || typeof metric !== 'object') {
                    const metricSchema = {
                        ...childSchema.allOf[0]?.properties,
                        ...childSchema.allOf[1]?.properties,
                    };
                    const newMetric = {};
                    Object.keys(metricSchema).forEach(key => {
                        if ('const' in metricSchema[key]) {
                            newMetric[key] = metricSchema[key].const;
                        } else if ('default' in metricSchema[key]) {
                            newMetric[key] = metricSchema[key].default;
                        } else if ('enum' in metricSchema[key]) {
                            newMetric[key] = metricSchema[key].enum[0];
                        }
                    });
                    setPath(modelPath, newMetric);
                    metric = valueAt(model, modelPath);
                }
                leaf = metric;
                i += m.consumed;
                break;
            }

            // Intermediate group: create if missing, stamp markers.
            let group = valueAt(model, modelPath);
            if (group == null || typeof group !== 'object') {
                setPath(modelPath, {});
                group = valueAt(model, modelPath);
            }
            ensureMarkers(group, childSchema, modelPath);
            schemaNode = childSchema;
            i += m.consumed;
        }

        if (!ok || leaf == null || typeof leaf !== 'object') {
            skipped++;
            console.warn('applyCsvToModel: skipped row for', tagPath, segments);
            continue;
        }

        /* Earlier imports wrote the file's Schema_Type column onto each
         * metric. It is not a metric key, so an import removes it. */
        delete leaf.Schema_Type;

        for (const [field, value] of Object.entries(fields)) {
            if (field === 'Schema_Type') continue;
            if (value === '' || value === null || value === undefined) {
                delete leaf[field];
            } else if (field === 'Record_To_Historian') {
                leaf[field] = value.toLowerCase() === 'true';
            } else if (field === 'Eng_Low' || field === 'Eng_High' || field === 'Deadband') {
                const num = Number(value);
                if (!isNaN(num)) {
                    leaf[field] = num;
                } else {
                    leaf[field] = value.trim();
                }
            } else {
                leaf[field] = value.trim();
            }
        }

        applied++;
    }

    return { applied, skipped, ignored, placeholders };
}

/* The address and path columns are headed Address and Path for every
 * driver, since one file can hold metrics of several connections. */
const HEADERS = [
    'Tag_Path',
    'Sparkplug_Type',
    'Allowed_Sparkplug_Types',
    'Connection',
    'Address',
    'Path',
    'Preferred_Connection',
    'Preferred_Address',
    'Preferred_Path',
    'Value',
    'Derived',
    'Eng_Unit',
    'Eng_Low',
    'Eng_High',
    'Deadband',
    'Record_To_Historian',
    'Schema_Type',
];

const DESCRIPTIONS = {
    'Tag_Path': 'Hierarchical path to the metric in the schema tree, using / as separator.',
    'Sparkplug_Type': 'The Sparkplug B data type for this metric.',
    'Allowed_Sparkplug_Types': 'Pipe-separated list of valid Sparkplug types for this metric (informational only, not used on import).',
    'Connection': 'The name of the connection the metric reads through. Empty for the device\'s first connection.',
    'Address': 'The address of the metric, in the form the driver of its connection takes.',
    'Path': 'The path to the value within what the address returns, in the form the driver of its connection takes.',
    'Preferred_Connection': 'The name of the connection of the metric\'s preferred source. Empty for a metric with none.',
    'Preferred_Address': 'The address of the metric\'s preferred source, in the form the driver of its connection takes.',
    'Preferred_Path': 'The path of the metric\'s preferred source, in the form the driver of its connection takes.',
    'Value': 'Static value for the metric (used instead of Address/Path when the metric has a fixed value).',
    'Derived': 'The rule of a derived metric, as JSON. A direct read in it names its connection by UUID, so a file with one loads only on the node it came from.',
    'Eng_Unit': 'Engineering unit: a symbol or alias from the Units page (e.g. kWh, °C). Leave empty for none.',
    'Eng_Low': 'Low engineering limit.',
    'Eng_High': 'High engineering limit.',
    'Deadband': 'Change threshold before a new value is reported.',
    'Record_To_Historian': 'Whether this metric should be recorded to the historian (true/false).',
    'Schema_Type': 'The type of the schema used for this origin map.',
};

/**
 * Convert a single metric row into a CSV data array in header order.
 *
 * @param {{tagPath: string, metricSchema: object, modelValues: object}} row
 * @param {function} connectionName From a metric's Connection to the
 *   text of its Connection cell.
 * @param {string} schemaType
 * @param {function} preferredName From a metric's Preferred_Connection
 *   to the text of its cell.
 * @returns {string[]}
 */
function metricToRow(row, connectionName, schemaType, preferredName) {
    const { tagPath, metricSchema, modelValues } = row;

    // Allowed Sparkplug types from the schema enum, pipe-separated
    const allowedTypesList = metricSchema?.Sparkplug_Type?.enum?.filter(t => t !== '') ?? [];
    const allowedTypes = allowedTypesList.join('|');

    // Default Sparkplug_Type to the first allowed type if not yet set
    const sparkplugType = modelValues.Sparkplug_Type || allowedTypesList[0] || '';

    return [
        tagPath,
        sparkplugType,
        allowedTypes,
        connectionName(modelValues.Connection),
        modelValues.Address ?? '',
        modelValues.Path ?? '',
        preferredName(modelValues.Preferred_Connection),
        modelValues.Preferred_Address ?? '',
        modelValues.Preferred_Path ?? '',
        modelValues.Value ?? '',
        modelValues.Derived ?? '',
        modelValues.Eng_Unit ?? '',
        modelValues.Eng_Low ?? '',
        modelValues.Eng_High ?? '',
        modelValues.Deadband ?? '',
        modelValues.Record_To_Historian ?? '',
        schemaType || '',
    ];
}

/* The help rows that appear after the --- delimiter. */
function buildHelpRows() {
    const width = HEADERS.length;
    const separatorRow = ['---', ...Array(width - 1).fill('')];
    const titleRow = ['Column Descriptions', ...Array(width - 1).fill('')];
    const descriptionRows = HEADERS.map(header => {
        const row = Array(width).fill('');
        row[0] = header;
        row[1] = DESCRIPTIONS[header] || '';
        return row;
    });
    return [separatorRow, titleRow, ...descriptionRows];
}

/**
 * Generate a CSV string from the origin map model and schema.
 *
 * @param {object} model - The origin map model
 * @param {object} schema - The dereferenced schema (after updateDynamicSchemaObjects)
 * @param {string} schemaType - The schema's name, for the Schema_Type column
 * @param {{uuid: string, name: string}[]} [connections] - The device's
 *   connections, first connection first. A metric on the first
 *   connection has an empty Connection cell. A metric naming a
 *   connection not in this list has its UUID.
 * @returns {string} CSV content
 */
export function generateCsv(model, schema, schemaType, connections = []) {
    const first = connections[0]?.uuid ?? null;
    const connectionName = uuid => {
        if (!uuid || uuid === first) return '';
        return connections.find(c => c.uuid === uuid)?.name ?? uuid;
    };
    /* A preferred source always names its connection, the first one
     * included. */
    const preferredName = uuid => {
        if (!uuid) return '';
        return connections.find(c => c.uuid === uuid)?.name ?? uuid;
    };
    const dataRows = collectMetricRows(schema, model)
        .map(row => metricToRow(row, connectionName, schemaType, preferredName));
    return Papa.unparse([HEADERS, ...dataRows, ...buildHelpRows()]);
}

/**
 * Trigger a browser download of a CSV string.
 *
 * @param {string} csvString - The CSV content
 * @param {string} filename - The filename for the download
 */
export function downloadCsv(csvString, filename) {
    const blob = new Blob([csvString], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);

    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.style.display = 'none';

    document.body.appendChild(link);
    link.click();

    document.body.removeChild(link);
    URL.revokeObjectURL(url);
}

/**
 * Build a reverse mapping from CSV column headers to canonical field names.
 * Address and Path are the headers this release writes. A driver's own
 * titles, and the old defaults, are accepted too, so a file exported
 * before a device could have several connections still loads.
 *
 * @param {string[]} headers - The CSV column headers
 * @param {object[]} presentations - Driver presentation configs
 * @returns {Object<string, string>} Map from CSV column name to canonical field name
 */
function buildHeaderMap(headers, presentations) {
    const address = new Set(['Address', 'Device Address']);
    const path = new Set(['Path', 'Metric Path']);
    for (const p of presentations) {
        if (p?.address?.title) address.add(p.address.title);
        if (p?.path?.title) path.add(p.path.title);
    }

    const map = {};
    for (const header of headers) {
        if (address.has(header)) map[header] = 'Address';
        else if (path.has(header)) map[header] = 'Path';
        else map[header] = header;
    }
    return map;
}

/**
 * Parse a CSV string and return structured rows with canonical field names.
 *
 * @param {string} csvString - The CSV content to parse
 * @param {object|object[]|null} driverPresentations - The presentation
 *   configs of the drivers of the device's connections, or one of them.
 * @returns {{ rows: Array<{ tagPath: string, fields: Object }>, schemaType: string }}
 *   `schemaType` is the first non-empty Schema_Type cell, or ''. It
 *   describes the whole file, so it is not one of a row's fields.
 */
export function parseCsv(csvString, driverPresentations) {
    const parsed = Papa.parse(csvString, { header: true, skipEmptyLines: true });
    const presentations = Array.isArray(driverPresentations)
        ? driverPresentations : [driverPresentations];
    const headerMap = buildHeaderMap(parsed.meta.fields || [], presentations);

    const rows = [];
    let schemaType = '';

    for (const row of parsed.data) {
        // Check if the first value starts with "---" (delimiter for help section)
        const firstValue = Object.values(row)[0];
        if (typeof firstValue === 'string' && firstValue.startsWith('---')) {
            break;
        }

        const tagPath = row['Tag_Path'];
        if (!tagPath || tagPath.trim() === '') {
            continue;
        }

        const fields = {};
        for (const [csvCol, value] of Object.entries(row)) {
            const canonicalName = headerMap[csvCol] || csvCol;

            // The schema's name describes the file, not the metric.
            if (canonicalName === 'Schema_Type') {
                if (!schemaType && typeof value === 'string') schemaType = value.trim();
                continue;
            }

            // Skip non-writable fields
            if (canonicalName === 'Tag_Path' || canonicalName === 'Allowed_Sparkplug_Types') {
                continue;
            }

            fields[canonicalName] = value;
        }

        rows.push({ tagPath, fields });
    }

    return { rows, schemaType };
}

