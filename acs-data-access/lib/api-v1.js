/*
* ACS Data Access Service
* APIv1
*/

import express from "express";
import { Map as IMap, Seq as ISeq, merge } from "immutable";
import * as rx from "rxjs";

import { UUIDs } from "@amrc-factoryplus/rx-client";
import { json_equal } from "@amrc-factoryplus/service-api";
import { ServiceError } from "@amrc-factoryplus/service-client";
import { DataAccess as Constants } from "./constants.js";
import {
  valid_uuid, valid_datetime, parse_download_filter, parse_download_window,
} from "./validate.js";
import { fail, maxDate, minDate, Refusal, refuse } from './utils.js';

import { SparkplugSourcesHandler } from "./sparkplug-sources-handler.js";
import { SparkplugSubsetHandler } from "./sparkplug-subset-handler.js";
import { UNSDeviceHandler } from "./uns-device-handler.js";
import { UNSDeviceMetricsHandler } from "./uns-device-metrics-handler.js";
import { SessionLimitsHandler } from "./session-limits-handler.js";
import { UnionComponentsHandler } from "./unions-components-handler.js";
import { walk_origin_map } from "./origin-map.js";
import {
  default_dataset_device, default_dataset_uuid, DEVICE_PERMS, READ_STRUCTURE,
} from "./default-datasets.js";
import {
  SeriesError, parse_request, merge_windows, group_by_windows, cache_control,
  check_coverage, LIMITS as SeriesLimits,
} from "./series.js";
import { SeriesAbort, SeriesQueryError } from "./series-reader.js";


/** Settles with `promise`, or rejects with the signal's reason if the
 * signal aborts first. The work behind `promise` is not cancelled. */
function abortable(promise, signal) {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const on_abort = () => reject(signal.reason);
    signal.addEventListener("abort", on_abort, { once: true });
    const done = () => signal.removeEventListener("abort", on_abort);
    promise.then(
      v => { done(); resolve(v); },
      e => { done(); reject(e); });
  });
}

/** Narrows each resolved source to the requested window.
 *
 * Every source must end up with both a start and an end: a dataset with
 * no time window of its own needs `from` and `to` in the request.
 * Sources the window leaves empty are dropped.
 *
 * @returns {{sources: Array} | {error: string}}
 */
export function bound_sources(resolved, window) {
  const bounded = resolved.map(s => ({
    ...s,
    from: maxDate(s.from, window.from),
    to: minDate(s.to, window.to),
  }));

  if (bounded.some(s => !s.from || !s.to))
    return { error: "This dataset has no time window, so downloading it "
      + "would return its whole history. Add from and to to the request, "
      + "or download a session dataset over the time you need." };

  const sources = bounded.filter(s => new Date(s.from) < new Date(s.to));
  if (resolved.length && !sources.length)
    return { error: "The requested from and to fall outside this dataset's time window." };

  return { sources };
}

/* The fields GET /metadata?include= can add to each dataset. Each is
 * the key of the same name in the answer of GET /metadata/:uuid. The
 * kind the Admin UI sets is one of the classes in `function`.
 * `device_deleted` is true for the default dataset of a deleted
 * device, and absent otherwise. `parts` is left out: following a
 * dataset's parts costs a ConfigDB WATCH for each dataset, so a list
 * of every dataset cannot give it cheaply. */
export const METADATA_FIELDS = [
  "name", "from", "to", "function", "metadata", "device_deleted",
];

/** The metadata of one dataset, with the keys GET /metadata/:uuid
 * answers except `parts`, in the same order. A key whose value is
 * undefined is left out of the JSON.
 * @param maps The held maps, as APIv1#metadata_maps returns them. */
export function metadata_entry(uuid, dataset, maps) {
  const info = maps.infos.get(uuid);
  return {
    uuid,
    name: info?.name ? info.name : "UNKNOWN",
    from: dataset.from ? dataset.from : undefined,
    to: dataset.to ? dataset.to : undefined,
    function: maps.functional.get(uuid),
    metadata: maps.metadata.get(uuid),
    device_deleted: maps.orphans?.has(uuid) || undefined,
  };
}

/** Parses the `include` query parameter of GET /metadata.
 *
 * It is a comma-separated list of METADATA_FIELDS, and may be given
 * more than once. `uuid` is accepted and changes nothing, since every
 * entry has it. An empty list asks for entries of `uuid` alone.
 *
 * @returns null when the parameter is absent, or a Set of fields.
 * Throws a 422 Refusal for anything else. */
export function parse_include(log, value) {
  if (value === undefined) return null;

  const values = Array.isArray(value) ? value : [value];
  if (values.some(v => typeof v != "string"))
    refuse(log, 422, "invalid_include",
      "include must be a comma-separated list of field names.",
      { fields: METADATA_FIELDS });

  const asked = values.flatMap(v => v.split(","))
    .map(f => f.trim())
    .filter(f => f != "" && f != "uuid");

  const unknown = [...new Set(asked.filter(f => !METADATA_FIELDS.includes(f)))];
  if (unknown.length)
    refuse(log, 422, "invalid_include",
      `Unknown include field${unknown.length > 1 ? "s" : ""} `
      + `${unknown.join(", ")}. The fields are ${METADATA_FIELDS.join(", ")}.`
      + (unknown.includes("parts")
        ? " A dataset's parts come only from GET /metadata/:uuid." : ""),
      { unknown, fields: METADATA_FIELDS });

  return new Set(asked);
}

/** Keeps `uuid` and the included fields of a metadata entry, in the
 * entry's own key order. */
function pick_fields(entry, include) {
  return Object.fromEntries(Object.entries(entry)
    .filter(([key]) => key == "uuid" || include.has(key)));
}

export class APIv1 {
  constructor(opts) {
    this.data = opts.data;
    this.auth = opts.auth;
    this.cdb = opts.cdb;
    this.log = opts.debug.bound("apiv1");
    this.influxReader = opts.influxReader;
    this.seriesReader = opts.seriesReader;
    /* The InfluxDB bucket of each store, { sparkplug, uns }. A site
     * without the UNS historian has no `uns` bucket. */
    this.buckets = opts.buckets ?? {};
    /* The DefaultDatasets maker, to make a device's default dataset
     * before pointing a caller at it. */
    this.defaults = opts.defaults;
    this.routes = this.setup_routes();
    this.handlers = {
      [Constants.App.SparkplugSrc]:
        new SparkplugSourcesHandler(this),

      [Constants.App.SparkplugSubset]:
        new SparkplugSubsetHandler(this),

      [Constants.App.UNSDevice]:
        new UNSDeviceHandler(this),

      [Constants.App.UNSDeviceMetrics]:
        new UNSDeviceMetricsHandler(this),

      [Constants.App.SessionLimits]:
        new SessionLimitsHandler(this),

      [Constants.App.UnionComponents]:
        new UnionComponentsHandler(this),
    };
  }

  setup_routes() {
    let api = express.Router();

    api.route("/metadata")
      .get(this.refusable(this.metadata_list));

    api.route("/metadata/:uuid")
      .get(this.metadata_uuid.bind(this));

    api.route("/metadata/:uuid/contents")
      .get(this.metadata_contents.bind(this));

    api.route("/metadata/:uuid/name")
      .put(this.refusable(this.metadata_put_name));

    api.route("/metadata/:uuid/tags")
      .put(this.refusable(this.metadata_put_tags));

    api.route("/metadata/:uuid/labels")
      .put(this.refusable(this.metadata_put_labels));

    api.route("/metadata/:uuid/kind")
      .put(this.refusable(this.metadata_put_kind));

    api.route("/metadata/:uuid/run")
      .put(this.refusable(this.metadata_put_run))
      .patch(this.refusable(this.metadata_patch_run));

    api.route("/data/:uuid")
      .post(this.dataset_data.bind(this));

    api.route("/series")
      .post(this.series.bind(this));

    api.route("/coverage/status")
      .get(this.coverage_status.bind(this));
    api.route("/rollup/status")
      .get(this.rollup_status.bind(this));

    api.route("/structure")
      .get(this.structure_list.bind(this))
      .post(this.structure_create.bind(this));

    api.route("/structure/:uuid")
      .get(this.structure_uuid.bind(this))
      .put(this.structure_update.bind(this));

    api.route("/union-sources")
      .get(this.union_sources_list.bind(this));

    api.route("/session-sources")
      .get(this.session_sources_list.bind(this));

    api.route("/sparkplug-sources/:uuid/metrics")
      .get(this.sparkplug_source_metrics.bind(this));

    api.route("/delete/:uuid")
      .get(this.delete_dataset.bind(this));

    return api;
  }


  _getHandler(structure) {
    const handler = this.handlers[structure];

    if (!handler)
      fail(this.log, 422, `Unknown structure ${structure}`);

    return handler;
  }

  /** Wraps a route handler so a Refusal it throws is sent as JSON. */
  refusable(handler) {
    return async (req, res) => {
      try {
        return await handler.call(this, req, res);
      }
      catch (err) {
        return this.send_refusal(err, res);
      }
    };
  }

  /** Sends a Refusal as its JSON body. Anything else is rethrown, for
   * WebAPI to answer as before. */
  send_refusal(err, res) {
    if (!(err instanceof Refusal)) throw err;
    return res.status(err.status).json(err.body);
  }

  /** The device a dataset is the default dataset of, or null.
   * Asks ConfigDB rather than the dataset map, which lags a write. */
  async default_device_of(dataset) {
    const config = await this.cdb.get_config(Constants.App.UNSDevice, dataset);
    return default_dataset_device(dataset,
      { structure: Constants.App.UNSDevice, config });
  }

  /** Whether the principal holds a permission on a dataset.
   *
   * A grant on the dataset allows it. So does UseDevice on a device,
   * for the device's default dataset and the permissions in
   * DEVICE_PERMS (see default-datasets.js). Every Read, IncludeInUnion
   * and UseForSession check on a dataset goes through here, and
   * DataFlow.watch_allowed gives the lists the same answer.
   *
   * READ_STRUCTURE stands for "may read the structure": EditDataset on
   * the dataset, or UseDevice on the device of a default dataset. */
  async check_dataset_acl(principal, permission, dataset) {
    const structure = permission == READ_STRUCTURE;
    const granted = structure ? Constants.Perm.EditDataset : permission;
    if (await this.auth.check_acl(principal, granted, dataset, true))
      return true;
    if (!structure && !DEVICE_PERMS.has(permission)) return false;

    const device = await this.default_device_of(dataset);
    if (!device) return false;

    return this.auth.check_acl(
      principal, Constants.Perm.UseDevice, device, true);
  }

  /** Refuses a change to a default dataset. Nobody may edit, rename or
   * delete one: Data Access keeps it. Call this after the permission
   * check, so a caller without permission learns nothing. */
  async check_not_default(dataset, action) {
    const device = await this.default_device_of(dataset);
    if (device)
      refuse(this.log, 409, "default_dataset",
        `Dataset ${dataset} is the default dataset of device ${device}. `
        + `Data Access keeps it, so nobody can ${action} it.`,
        { device, dataset });
  }

  /** Refuses a new UNS device dataset. A placed device has a default
   * dataset, which is the only whole-device dataset it needs; the
   * refusal names it. UNS device datasets made before this still work.
   * Call this after the source checks, so the device is known to be a
   * placed device the caller may use. */
  async refuse_device_dataset(device) {
    const dataset = this.defaults
      ? await this.defaults.ensure(device)
      : default_dataset_uuid(device);
    refuse(this.log, 409, "use_default_dataset",
      `Device ${device} already has a dataset, ${dataset}. `
      + `Use that one: a device needs only one.`,
      { device, dataset });
  }

  /** Whether this site has a UNS bucket for the new device kinds. */
  uns_available() {
    return !!this.buckets[Constants.Store.UNS];
  }

  /** Refuses with 503 when a source reads the UNS on a site without a
   * UNS bucket. */
  check_stores(sources) {
    if (!this.uns_available() && sources.some(s => s.store == Constants.Store.UNS))
      refuse(this.log, 503, "uns_unavailable",
        "This dataset reads the UNS, and this site has no UNS bucket configured.");
  }

  /** Refuses a structure that can no longer be created. Existing
   * datasets of it still work. */
  check_creatable(structure) {
    const handler = this._getHandler(structure);
    if (handler.replaced_by)
      refuse(this.log, 422, "structure_retired",
        `New datasets of structure ${structure} can no longer be created. `
        + `Use UNS device or UNS device metrics, which read the UNS.`,
        { use: handler.replaced_by });
  }

  /** Whether a device has an ISA-95 placement.
   *
   * This is the one place Data Access depends on the ISA-95 placement
   * work: it reads the device's entry in the ISA-95 Placement app,
   * `{ node }`. A placed device is on the UNS. */
  async has_placement(device) {
    const placement = await this.cdb.get_config(
      Constants.External.ISA95Placement, device);
    return typeof placement?.node == "string" && placement.node != "";
  }

  /** Checks the source of a new or changed UNS device dataset.
   * Call this after the source permission check: a caller without
   * permission must learn nothing about the source. A root or wildcard
   * grant passes the permission check for any UUID, so the source is
   * checked to be a Device here. */
  async check_uns_source(device) {
    if (!this.uns_available())
      refuse(this.log, 503, "uns_unavailable",
        "This site has no UNS bucket configured, so it cannot make datasets that read the UNS.");

    if (!await this.cdb.class_has_member(UUIDs.Class.Device, device))
      refuse(this.log, 422, "device_required",
        `${device} is not a device. A UNS device dataset needs a device.`,
        { device });

    if (!await this.has_placement(device))
      refuse(this.log, 422, "placement_required",
        `Device ${device} has no ISA-95 placement, so it is not on the UNS. `
        + `Place it in the ISA-95 hierarchy first.`,
        { device });
  }


  /** Finds every dataset whose stored config points at the given dataset.
   *
   * Reads the structure apps straight from ConfigDB rather than using the
   * derived dataset map, so datasets that are currently invalid are still
   * checked. An invalid dataset keeps its config document, so it can still
   * be left holding a dangling reference.
   *
   * @param dataset_uuid The dataset that is about to be deleted.
   * @returns {Promise<Array<{dataset: string, structure: string}>>}
   */
  async find_referrers(dataset_uuid) {
    const referrers = [];

    for (const [structure, handler] of Object.entries(this.handlers)) {
      const configs = await rx.firstValueFrom(this.cdb.search_app(structure));
      if (!configs) continue;

      for (const [uuid, config] of configs) {
        if (uuid === dataset_uuid) continue;

        if (handler.references(config, dataset_uuid))
          referrers.push({ dataset: uuid, structure });
      }
    }

    return referrers;
  }

  /** GET. Deletes a dataset.
   *
   * Refuses with 409 while another dataset still references this one, and
   * returns the list of referrers so the caller can deal with them. See the
   * comment below for why we refuse rather than rewrite the referrers.
   */
  async delete_dataset(req, res){
    try {
      return await this._delete_dataset(req, res);
    }
    catch (err) {
      return this.send_refusal(err, res);
    }
  }

  async _delete_dataset(req, res){
    const dataset_uuid = req.params.uuid;
    if(!dataset_uuid) return fail(this.log, 422, `No req.params.uuid`);
    if(!valid_uuid(dataset_uuid)) return fail(this.log, 422, `Invalid uuid ${dataset_uuid}`);

    const ok = await this.auth.check_acl(
      req.auth,
      Constants.Perm.DeleteDataset,
      dataset_uuid,
      true,
    );

    if (!ok) return fail(this.log, 403, `You don't have DELETE permissions for ${dataset_uuid}`);

    await this.check_not_default(dataset_uuid, "delete");

    this.log(`Delete dataset called by ${req.auth} for ${dataset_uuid}`);

    /* Refuse the delete while anything still points here.
     *
     * The alternative is to edit the referrers. We do not, for three
     * reasons. The caller holds DeleteDataset on this dataset only, so
     * editing other datasets would change data they may have no permission
     * to touch. A UnionComponents list can lose one entry and still mean
     * something, but a SessionLimits dataset is a time window over its
     * source, so removing the source leaves a window over nothing and there
     * is no sensible repair. And refusing writes nothing at all, so a failed
     * delete cannot leave the graph half updated.
     *
     * Callers delete from the top down: remove the union or session first,
     * then its components. */
    const referrers = await this.find_referrers(dataset_uuid);

    if (referrers.length > 0) {
      this.log(`Refusing to delete ${dataset_uuid}: referenced by %o`, referrers);

      return res.status(409).json({
        error: "dataset_in_use",
        dataset: dataset_uuid,
        message: `Dataset ${dataset_uuid} is still referenced by ${referrers.length} other dataset(s). Delete or update them first.`,
        referrers,
      });
    }

    /* Remove the links this dataset owns. The handler knows which way round
     * its links point: a union is the superclass of its components, a
     * session is a subclass of its source. */
    const datasets = await rx.firstValueFrom(this.data.datasets);
    const dataset = datasets.get(dataset_uuid);

    if (dataset?.config && this.handlers[dataset.structure]) {
      await this.handlers[dataset.structure]
        .remove_subclass_relationships(dataset_uuid, dataset.config);
    }

    // remove any remaining subclass relationships before deleting
    const subclasses = await this.cdb.class_direct_subclasses(dataset_uuid);
    if(subclasses){
      for(let s of subclasses){
        await this.cdb.class_remove_subclass(dataset_uuid, s);
      }
    }

    await this.cdb.delete_object(dataset_uuid);

    /* So a read that follows no longer finds the dataset. */
    await this.data.caught_up("definitions", dataset_uuid,
      defs => defs == null);

    return res.status(200).json(dataset_uuid);
  }

  /** GET. Returns a list of Dataset UUIDs that the client has READ_DATASET access to.
   * The dataset can be optionally restricted by from and to dates (this is not implemented yet).
   * Dates must be in the format ISO date-time string in UTC 2025-11-13T09:33:18.000Z
   * @param from {date} (optional, start-inclusive) query param
   * @param to {date} (optional, end-exclusive) query param
   * @param include {string} (optional) query param: a comma-separated
   *   list of METADATA_FIELDS. With it the list holds an object per
   *   dataset instead of a UUID: `uuid` and each field asked for, as
   *   GET /metadata/:uuid gives them. An unknown field is a 422.
   * Don't return invalid datasets
  */
  async metadata_list(req, res) {
    const include = parse_include(this.log, req.query?.include);
    if (!include) {
      const uuids = await rx.firstValueFrom(this.data.allowed_valid_dataset_uuids(req.auth, Constants.Perm.ReadDataset));
      return res.status(200).json(uuids);
    }

    /* The same maps GET /metadata/:uuid reads, so each entry is what
     * that route would answer for the dataset. They are held in memory
     * (DataFlow.run), so this costs no call per dataset. */
    const [datasets, maps] = await Promise.all([
      rx.firstValueFrom(this.data.allowed_valid_datasets(req.auth, Constants.Perm.ReadDataset)),
      this.metadata_maps(),
    ]);

    const list = datasets.entrySeq()
      .map(([uuid, dataset]) =>
        pick_fields(metadata_entry(uuid, dataset, maps), include))
      .toArray();
    return res.status(200).json(list);
  }

  /** The held maps a metadata answer is built from. */
  async metadata_maps() {
    const [infos, functional, metadata, orphans] = await Promise.all([
      rx.firstValueFrom(this.data.general_infos),
      rx.firstValueFrom(this.data.functional_types),
      rx.firstValueFrom(this.data.metadata),
      rx.firstValueFrom(this.data.orphans),
    ]);
    return { infos, functional, metadata, orphans };
  }

  /** GET. Accepts Dataset UUID and returns metadata about a Published dataset.
   * @param uuid {request param}
   * @param 
   * @returns metadata - JSON object with properties:
                    * uuid {UUID} - Dataset UUID 
                    * name {string} - Dataset name from General Information 
                    * from {date} - Dataset starting bound - derived from bounds of dataset Sessions (if any) 
                    * to {date} - Dataset finishing bound - derived from bounds of dataset Sessions (if any)
                    * function {array} - Array of Functional classes - UUIDs of classes dataset belongs to (only members of Functional dataset type)
                    * metadata {object} - Map of metadata configs keyed by Application UUID - contains all config entries for dataset which use applications in the Dataset metadata class
                    * parts {array} - Subset datasets - contains UUIDs of all subclasses of dataset the client has READ access to.
                    * device_deleted {boolean} - true for the default dataset of a device that has been deleted; absent otherwise
    * Returns 404 if dataset is invalid.
   */
  async metadata_uuid(req, res){    
    const dataset_uuid  = req.params.uuid;
    if (!valid_uuid(dataset_uuid)) fail(this.log, 422, `${dataset_uuid} is invalid uuid.`);

    const ok = await this.check_dataset_acl(
      req.auth, Constants.Perm.ReadDataset, dataset_uuid);
    
    if (!ok) return fail(this.log, 403, `You don't have READ permissions for ${dataset_uuid}`);


    const [datasets, maps, parts] = await Promise.all([
      rx.firstValueFrom(this.data.allowed_valid_datasets(req.auth, Constants.Perm.ReadDataset)),
      this.metadata_maps(),
      rx.firstValueFrom(
        this.data.allowed_dataset_parts(dataset_uuid, req.auth, Constants.Perm.ReadDataset)
      )
    ]);

    const dataset = datasets.get(dataset_uuid);
    if(!dataset) return fail(this.log, 404, `Dataset ${dataset_uuid} is not found or invalid.`);

    /* device_deleted goes after parts, as in the notify answer. */
    const { device_deleted, ...entry } = metadata_entry(dataset_uuid, dataset, maps);
    const meta = { ...entry, parts, device_deleted };
    return res.status(200).json(meta);
  }

  /** GET. Lists the devices and metrics a download of the dataset draws
   * from. Requires READ_DATASET on the dataset, with the same checks as
   * GET /metadata/:uuid: reading a dataset includes seeing what is in it.
   * Data Access reads the device configs with its own rights, as it does
   * for a download, so the caller needs no permission on the devices.
   * @param uuid {request param}
   * @returns object:
              * uuid {UUID} - Dataset UUID
              * from {date} - Dataset starting bound (if any)
              * to {date} - Dataset finishing bound (if any)
              * devices {array} - one entry per device and store, in the
                order the dataset first reaches them:
                  * uuid {UUID} - Device UUID
                  * name {string|null} - Device name from General
                    Information, which is the Sparkplug device ID the
                    download's `device` column shows
                  * store {string} - where the download reads the device:
                    `sparkplug` (the default bucket) or `uns`. A device
                    reached through both has an entry for each.
                  * metrics {array} - the metrics the download reads, in
                    the shape GET /sparkplug-sources/:uuid/metrics returns.
                    A whole-device source gives every metric recorded to
                    the historian; a metrics source gives only its
                    selected metrics.
   * Returns 404 if dataset is invalid.
   */
  async metadata_contents(req, res) {
    const dataset_uuid = req.params.uuid;
    if (!valid_uuid(dataset_uuid)) return fail(this.log, 422, `${dataset_uuid} is invalid uuid.`);

    const ok = await this.check_dataset_acl(
      req.auth, Constants.Perm.ReadDataset, dataset_uuid);

    if (!ok) return fail(this.log, 403, `You don't have READ permissions for ${dataset_uuid}`);

    const [datasets, infos] = await Promise.all([
      rx.firstValueFrom(this.data.allowed_valid_datasets(req.auth, Constants.Perm.ReadDataset)),
      rx.firstValueFrom(this.data.general_infos),
    ]);

    const dataset = datasets.get(dataset_uuid);
    if (!dataset) return fail(this.log, 404, `Dataset ${dataset_uuid} is not found or invalid.`);

    /* The same resolution a download uses, so this lists exactly what
     * a download would read. */
    const sources = await this.resolve_dataset(dataset_uuid);

    return res.status(200).json({
      uuid: dataset_uuid,
      from: dataset.from ? dataset.from : undefined,
      to: dataset.to ? dataset.to : undefined,
      devices: await this.source_devices(sources, infos),
    });
  }

  /** Merges resolved sources into one entry per device and store.
   *
   * A device can be reached through several components. A whole-device
   * source (no `metrics`) gives every metric recorded to the
   * historian. Otherwise the device gives the union of the metrics its
   * metrics sources select. Metric paths are relative to the device in
   * both stores, so one store's list reads like the other's.
   *
   * @param sources Resolved sources, as resolve_dataset returns them.
   * @param infos The General Information entries, by object UUID.
   * @returns {Promise<Array<{uuid, name, store, metrics}>>}
   */
  async source_devices(sources, infos) {
    const by_device = new Map();
    for (const s of sources) {
      const store = s.store ?? Constants.Store.Sparkplug;
      const key = `${s.device_uuid} ${store}`;
      const entry = by_device.get(key)
        ?? { device: s.device_uuid, store, whole: false, paths: new Set() };
      if (!s.metrics)
        entry.whole = true;
      else
        for (const m of s.metrics)
          entry.paths.add(m.path ? `${m.path}/${m.name}` : m.name);
      by_device.set(key, entry);
    }

    return Promise.all([...by_device.values()].map(async entry => {
      const { device } = entry;
      const info = await this.cdb.get_config(UUIDs.App.DeviceInformation, device);
      const { metrics } = walk_origin_map(info?.originMap, device);

      return {
        uuid: device,
        name: infos?.get(device)?.name ?? null,
        store: entry.store,
        metrics: entry.whole
          ? metrics
          : metrics.filter(m => entry.paths.has(m.path)),
      };
    }));
  }


  /* Metadata writes.
   *
   * These routes write a dataset's name, tags, equipment labels, kind and
   * run details with Data Access's own rights. ConfigDB checks writes to
   * an app for every object at once, so a caller who could write these
   * apps directly could write them for any dataset, and through Info
   * rename any object at all. Here the caller needs EditDataset on the
   * dataset, which an owner-scoped grant can give, and the object must
   * be a dataset. */

  /** Checks that the caller may edit the metadata of a dataset.
   * Throws a 422, 403 or 404 APIError if not, or a Refusal for a
   * default dataset, which nobody may change.
   * @returns The dataset UUID.
   */
  async _check_metadata_edit(req) {
    const dataset_uuid = req.params.uuid;
    if (!valid_uuid(dataset_uuid)) return fail(this.log, 422, `Invalid uuid ${dataset_uuid}`);

    const ok = await this.auth.check_acl(
      req.auth,
      Constants.Perm.EditDataset,
      dataset_uuid,
      true,
    );
    if (!ok) return fail(this.log, 403, `You don't have Edit permission for dataset ${dataset_uuid}`);

    /* Ask ConfigDB rather than the dataset map: the Admin UI names a
     * dataset straight after creating it, before the map has caught up.
     * An invalid dataset is still a dataset, and can still be edited. */
    if (!await this.cdb.class_has_member(Constants.Class.Dataset, dataset_uuid))
      return fail(this.log, 404, `Dataset ${dataset_uuid} not found.`);

    /* Data Access keeps a default dataset, name and all. */
    await this.check_not_default(dataset_uuid, "change");

    return dataset_uuid;
  }

  /** PUT. Sets a dataset's name, keeping any other fields in its
   * General information entry.
   * Body: { name: string }
   */
  async metadata_put_name(req, res) {
    const name = req.body?.name;
    if (typeof name != "string" || !name.trim())
      return fail(this.log, 422, `Name must be a non-empty string`);

    const uuid = await this._check_metadata_edit(req);

    const current = await this.cdb.get_config(UUIDs.App.Info, uuid) ?? {};
    if (current.name !== name.trim())
      await this.cdb.put_config(UUIDs.App.Info, uuid, { ...current, name: name.trim() });
    await this.data.caught_up("names", uuid,
      info => info?.name === name.trim());

    return res.status(204).end();
  }

  /** PUT. Sets a dataset's tags. An empty list removes them.
   * Body: { tags: [string] }
   */
  async metadata_put_tags(req, res) {
    const tags = req.body?.tags;
    if (!Array.isArray(tags) || !tags.every(t => typeof t == "string"))
      return fail(this.log, 422, `Tags must be a list of strings`);

    const uuid = await this._check_metadata_edit(req);
    await this._write_metadata(Constants.Metadata.Tags, uuid,
      tags.length ? { tags } : null);

    return res.status(204).end();
  }

  /** PUT. Sets an equipment dataset's device labels. An empty object
   * removes them.
   * Body: { labels: { [device dataset]: string } }
   */
  async metadata_put_labels(req, res) {
    const labels = req.body?.labels;
    if (!labels || typeof labels != "object" || Array.isArray(labels)
        || !Object.values(labels).every(l => typeof l == "string"))
      return fail(this.log, 422, `Labels must be an object of strings`);

    const uuid = await this._check_metadata_edit(req);
    await this._write_metadata(Constants.Metadata.EquipmentLabels, uuid,
      Object.keys(labels).length ? { labels } : null);

    return res.status(204).end();
  }

  /** PUT. Sets a dataset's kind: the one kind class it is a direct
   * member of. A null kind removes it from all of them.
   * Body: { kind: UUID | null }
   */
  async metadata_put_kind(req, res) {
    const kind = req.body?.kind;
    const kinds = Object.values(Constants.Kind);
    if (kind !== null && !kinds.includes(kind))
      return fail(this.log, 422, `Kind must be one of ${kinds.join(", ")} or null`);

    const uuid = await this._check_metadata_edit(req);

    for (const klass of kinds) {
      if (klass == kind) continue;
      if (await this.cdb.class_has_direct_member(klass, uuid))
        await this.cdb.class_remove_member(klass, uuid);
    }
    if (kind && !await this.cdb.class_has_direct_member(kind, uuid))
      await this.cdb.class_add_member(kind, uuid);

    /* `function` lists every functional group of the dataset. Only
     * the kinds are checked: the dataset must be in the one written
     * and in no other. */
    await this.data.caught_up("functions", uuid, groups =>
      kinds.every(klass => (groups?.includes(klass) ?? false) == (klass == kind)));

    return res.status(204).end();
  }

  /** PUT. Replaces a run's details.
   * Body: the Run metadata entry, an object.
   */
  async metadata_put_run(req, res) {
    if (!this._is_object(req.body))
      return fail(this.log, 422, `Run details must be an object`);

    const uuid = await this._check_metadata_edit(req);
    await this._write_metadata(Constants.Metadata.RunMetadata, uuid, req.body);

    return res.status(204).end();
  }

  /** PATCH. Changes a run's details with a JSON merge patch, so two
   * edits to different fields both stick.
   * Body: a merge patch, an object.
   */
  async metadata_patch_run(req, res) {
    if (!this._is_object(req.body))
      return fail(this.log, 422, `The patch must be an object`);

    const uuid = await this._check_metadata_edit(req);
    await this.cdb.patch_config(Constants.Metadata.RunMetadata, uuid, "merge", req.body);

    /* Only ConfigDB knows what the patch left, so ask it. */
    const run = await this.cdb.get_config(Constants.Metadata.RunMetadata, uuid);
    await this._metadata_caught_up(Constants.Metadata.RunMetadata, uuid, run);

    return res.status(204).end();
  }

  _is_object(v) {
    return v != null && typeof v == "object" && !Array.isArray(v);
  }

  /** Writes a metadata entry, or removes it when `config` is null,
   * and waits until a read returns it. */
  async _write_metadata(app, uuid, config) {
    await this._put_or_remove(app, uuid, config);
    await this._metadata_caught_up(app, uuid, config);
  }

  /** Waits until the metadata map shows `config` as a dataset's entry
   * for one application, or no entry when `config` is null or
   * undefined. See DataFlow.caught_up: this gives up after its time
   * limit and never fails, so the write answers as it always has. */
  _metadata_caught_up(app, uuid, config) {
    return this.data.caught_up("metadata", uuid,
      apps => config == null
        ? !apps?.has(app)
        : json_equal(apps?.get(app), config),
      app);
  }

  /** Waits until the dataset map is worked out from `config` as a
   * dataset's entry for one structure. See DataFlow.caught_up. */
  _structure_caught_up(structure, uuid, config) {
    return this.data.caught_up("definitions", uuid,
      defs => json_equal(defs?.get(structure), config));
  }

  /** Writes a config entry, or removes it when `config` is null. */
  async _put_or_remove(app, uuid, config) {
    if (config)
      await this.cdb.put_config(app, uuid, config);
    else
      await this.cdb.delete_config(app, uuid)
        .catch(ServiceError.check(404));
  }


  async resolve_dataset( dataset_uuid, inherited_range = {from: null, to: null}, visited = new Set()){
    // prevent circular references
    if(visited.has(dataset_uuid)) return fail(this.log, 404, `Circular dataset reference detected ${dataset_uuid}`);

    visited.add(dataset_uuid);

    const datasets = await rx.firstValueFrom(this.data.datasets);
    const dataset = datasets.get(dataset_uuid);

    if(!dataset) return fail(this.log, 404, `Dataset not found ${dataset_uuid}`);

    const {structure, config} = dataset;
    
    if(!structure) return fail(this.log, 404, `Structure not found for dataset ${dataset_uuid}`);
    if(!valid_uuid(structure)) return fail(this.log, 404, `Structure uuid is invalid ${structure}`);
    if(structure === Constants.Special.InvalidDataset) return fail(this.log, 404, `Invalid dataset ${dataset_uuid}`);
    if(!config) return fail(this.log, 404, `Config not found for ${dataset_uuid}`);
    
    const handler = this._getHandler(structure);
    handler.validate_config(config);

    return await handler.resolve({
      dataset_uuid,
      dataset,
      config,
      inherited_range,
      visited,
    });
  }

  /** Intersects two `[from, to)` windows: the later start and the
   * earlier stop. The result is still start-inclusive and end-exclusive. */
  intersectRanges(parent, child){
    const from = maxDate(parent.from, child.from);
    const to = minDate(parent.to, child.to);

    if(from && to && new Date(from) > new Date(to)){
      return fail(this.log, 404, `Invalid intersected range. From: ${from} > to: ${to}`);
    }

    return {from, to};
  }


  /** POST. Queries all possible Influx suffixes, combines the measurements and returns actual data from a dataset.
   * Empty POST body requests all dataset measurements.
   *
   * Optional body fields (see docs/services/data-access.md):
   *   metrics - array of metric selectors. A selector containing `/` is a
   *     full Sparkplug metric path (`Folder/Sub/Name`) and matches only
   *     that metric at that path. A selector without `/` matches that
   *     metric name at any path. Names never include the Influx :x suffix.
   *   measurement - deprecated; a single exact Influx _measurement
   *     (including its :x suffix). Use metrics instead.
   * Invalid filters get a 422 with a JSON `{ error }` body.
   * @param {*} req 
   * @param {*} res 
   * @returns CSV with columns:
              * device - Device this data point comes from
              * metric - metric name (don't include Influx :x suffix)
              * timestamp - ISO string
              * value - actual data value, exactly as Influx stores it
              * unit - Engineering unit (if available)
              * path - full Sparkplug metric name (`Folder/Sub/Name`, or
                just the name at the device root); a valid metrics selector
              * device_uuid, instance_uuid, schema_uuid - the device, the
                instance that owns the metric's folder, and its schema
              * type - double, int, uint, boolean or string
    * Don't return valid response if dataset is invalid
   */
  async dataset_data(req, res) {
    const dataset_uuid = req.params.uuid;

    if (!valid_uuid(dataset_uuid)) return fail(this.log, 422, `Invalid dataset uuid`);

    const { filter: meta, error } = parse_download_filter(req.body);
    const { window, error: window_error } = parse_download_window(req.body);
    if (error || window_error) {
      this.log(`Rejecting download of ${dataset_uuid}: ${error ?? window_error}`);
      return res.status(422).json({ error: error ?? window_error });
    }

    const ok = await this.check_dataset_acl(
      req.auth, Constants.Perm.ReadDataset, dataset_uuid);

    if (!ok) return fail(this.log, 403, `Unauthorised to read ${dataset_uuid}`);

    try {
        // Resolve dataset tree
        const resolved_sources = await this.resolve_dataset(dataset_uuid);
        this.check_stores(resolved_sources);

        /* A download with no end in time would read the whole history
         * of every device in the dataset: for a machine dataset that is
         * months of data. Refuse it, and say how to bound it. */
        const { sources, error: bound_error } = bound_sources(resolved_sources, window);
        if (bound_error) {
          this.log(`Rejecting download of ${dataset_uuid}: ${bound_error}`);
          return res.status(422).json({ error: bound_error });
        }

        res.setHeader("Content-Type", "text/csv");
        res.setHeader(
            "Content-Disposition",
            `attachment; filename="${dataset_uuid}.csv"`
        );

        const csvStream = this.influxReader.exportDevices(sources, meta);

        csvStream.on("error", err => {
            this.log(err);
            res.destroy(err);
        });

        csvStream.pipe(res);

       }catch (err) {
        if (err instanceof Refusal) return this.send_refusal(err, res);
        this.log(err);
        return fail(this.log, 500);
    }
  }


  /** POST. Bucketed data counts, metric means and last-data times for a
   * set of devices or one dataset, for timelines and charts.
   * See docs/services/data-access.md for the request and response.
   *
   * A dataset request needs ReadDataset on the dataset. A device request
   * needs UseDevice on each device: devices without it are listed in
   * `denied` and left out, and the request fails with 403 only when
   * every device is denied.
   *
   * Each source reads its own store. A dataset reaching devices in both
   * stores runs once per store, and the results merge by device.
   */
  async series(req, res) {
    /* One time limit covers the whole request: the permission lookups
     * as well as the queries. */
    const ctl = this.seriesReader.controller();
    const on_close = () => {
      if (!res.writableEnded) ctl.abort(new SeriesAbort("client closed"));
    };
    res.on("close", on_close);

    try {
      const as_of = Date.now();
      /* Read the coverage states once, so validation and the queries
       * agree on them. A dataset's stores are known only once it
       * resolves, so its check waits until then. */
      const coverage = this.seriesReader.coverage_states();
      const ready = store => coverage[store] != null;
      const parsed = parse_request(req.body, as_of,
        { coverage: store => store == null || ready(store) });

      const scope = await abortable(parsed.dataset
        ? this.series_dataset_scope(req.auth, parsed, as_of)
        : this.series_device_scope(req.auth, parsed), ctl.signal);

      const stores = [...scope.by_store.keys()];
      if (stores.some(s => !this.seriesReader.has_store(s)))
        throw new SeriesError(503, "uns_unavailable",
          "This request reads the UNS, and this site has no UNS bucket configured.");
      check_coverage(parsed, ready, stores);

      /* Each distinct window set of each store is its own set of
       * queries. */
      let groups = 0;
      for (const { windows, last_windows } of scope.by_store.values())
        groups += Math.max(
          group_by_windows(windows).length,
          group_by_windows(last_windows).length);
      if (groups > SeriesLimits.groups)
        throw new SeriesError(422, "invalid_request",
          `The dataset's devices have more than ${SeriesLimits.groups} distinct window sets.`,
          { limit: SeriesLimits.groups });

      /* `mean` and `last` entries inherit the check of their device.
       * `datasets` tags cached answers, so a change to the dataset
       * drops them. */
      const run = {
        ...parsed,
        mean: parsed.mean.filter(m => scope.windows.has(m.device)),
        datasets: parsed.dataset ? [parsed.dataset] : [],
      };

      /* The queries wait in the caller's own line of the queue, and
       * are refused at once if they could not finish before the
       * request's deadline. */
      const result = await this.seriesReader.run_stores(
        run, scope.by_store, as_of, ctl.signal, coverage,
        { caller: req.auth, deadline: ctl.deadline });

      const iso = t => new Date(t).toISOString();
      const devices = {};
      for (const [device, windows] of scope.windows) {
        const out = {};
        if (parsed.dataset)
          out.windows = windows.map(([a, b]) => [iso(a), iso(b)]);
        if (parsed.count)
          out.count = result.counts.get(device) ?? [];
        if (parsed.last)
          out.last = result.last.get(device) ?? null;
        devices[device] = out;
      }

      /* Pending ranges fill in as the backfill runs: do not cache them. */
      const pending = result.pending.map(([a, b]) => [iso(a), iso(b)]);
      res.set("Cache-Control", pending.length ? "no-store" : cache_control(parsed, as_of));
      return res.status(200).json({
        from: iso(parsed.from),
        to: iso(parsed.to),
        every: parsed.every,
        asOf: iso(as_of),
        source: result.source,
        ...(pending.length ? { pending } : {}),
        devices,
        metrics: result.metrics,
        denied: scope.denied,
      });
    }
    catch (err) {
      if (err instanceof SeriesError) {
        this.log(`Series request refused: ${err.message}`);
        return res.status(err.status).json(err.body());
      }
      return this.series_failed(err, ctl, res);
    }
    finally {
      ctl.done();
      res.off("close", on_close);
    }
  }

  /** Turns a failed series request into a response, or rethrows.
   * Returns undefined if the client has gone. */
  series_failed(err, ctl, res) {
    const reason = err instanceof SeriesAbort ? err.reason
      : ctl.signal.aborted ? ctl.signal.reason?.reason : null;

    /* Cancel the sibling queries of the one that failed. */
    ctl.abort(new SeriesAbort("failed"));

    if (reason == "client closed") {
      this.log(`Series client went away; queries cancelled`);
      return;
    }
    if (reason == "timeout")
      return fail(this.log, 504, `Series query timed out`);
    if (reason == "busy") {
      res.set("Retry-After", "5");
      return fail(this.log, 503, `Too many series queries waiting`);
    }
    /* The queries ahead would take longer than the request has left:
     * say so now, rather than with 504 when the time runs out. */
    if (reason == "overloaded") {
      res.set("Retry-After", String(err.retry_after ?? 5));
      return fail(this.log, 503, `Series queries would not finish in time`);
    }

    /* The InfluxDB client's own timeout. The query was slow, not the
     * historian down: say so. */
    if (err?.name == "RequestTimedOutError") {
      this.log("Series query timed out in the InfluxDB client");
      return fail(this.log, 504, `Series query timed out`);
    }

    /* InfluxDB gave up on a query after it began to answer. Never
     * report that as a result with no data. */
    if (err instanceof SeriesQueryError) {
      this.log("%s", err.message);
      return err.timeout
        ? fail(this.log, 504, `Series query timed out`)
        : fail(this.log, 500, `Series query failed`);
    }

    /* A 4xx from InfluxDB means we sent a bad query: that is our bug. */
    if (err?.name == "HttpError" && err.statusCode < 500) {
      this.log("Series query rejected by InfluxDB: %s", err.message);
      return fail(this.log, 500, `Series query failed`);
    }
    if (err?.name == "HttpError" || typeof err?.code == "string") {
      this.log("InfluxDB unavailable: %s", err.message);
      return fail(this.log, 503, `InfluxDB unavailable`);
    }
    throw err;
  }

  /** GET. The state of the coverage summary. Any authenticated client
   * may read whether it is ready, stale or failing, as an error code;
   * the log has the detail. The bucket bounds and the task describe
   * data across all devices, so only a caller with UseDevice on
   * every device (a wildcard grant) sees them.
   *
   * The top level is the default bucket's summary. When the UNS bucket
   * has its own summary, `uns` holds its state in the same shape. */
  async coverage_status(req, res) {
    const coverage = this.seriesReader?.coverage;
    if (!coverage)
      return res.status(200).json({ enabled: false });
    const detail = await this.may_read_all_devices(req.auth);
    const uns = this.seriesReader.coverages?.[Constants.Store.UNS];
    return res.status(200).json({
      ...coverage.status({ detail }),
      ...(uns ? { uns: uns.status({ detail }) } : {}),
    });
  }

  /** GET. The state of the minute rollups, in the same way as
   * coverage_status: the top level is the default bucket's rollups,
   * and `uns` the UNS bucket's. */
  async rollup_status(req, res) {
    const rollups = this.seriesReader?.rollups ?? {};
    const main = rollups[Constants.Store.Sparkplug];
    if (!main)
      return res.status(200).json({ enabled: false });
    const detail = await this.may_read_all_devices(req.auth);
    const uns = rollups[Constants.Store.UNS];
    return res.status(200).json({
      ...main.status({ detail }),
      ...(uns ? { uns: uns.status({ detail }) } : {}),
    });
  }

  /** Whether the principal has UseDevice on every device. Gives up
   * (false) after 5 s, or if the ACL cannot be read. */
  async may_read_all_devices(principal) {
    let timer;
    const timeout = new Promise(resolve => {
      timer = setTimeout(() => resolve(false), 5000);
    });
    const check = this.auth.check_acl(
      principal, Constants.Perm.UseDevice, UUIDs.Special.Null, true)
      .catch(err => {
        this.log("Can't read the ACL for %s: %s", principal, err.message);
        return false;
      });
    try {
      return await Promise.race([check, timeout]);
    }
    finally {
      clearTimeout(timer);
    }
  }

  /** Permission and windows for a dataset request. Reading a dataset
   * grants reading its devices within the dataset's windows.
   *
   * `windows` are clipped to the request, for counts and means.
   * `last_windows` are not: they end at their source's end, or at
   * `as_of` for an open source, so `last` shows the newest data the
   * dataset grants even when the request ends earlier.
   *
   * `by_store` holds the same two maps for each store the sources
   * read, for the queries; `windows` merges the stores. */
  async series_dataset_scope(principal, parsed, as_of) {
    const ok = await this.check_dataset_acl(
      principal, Constants.Perm.ReadDataset, parsed.dataset);
    if (!ok) return fail(this.log, 403, `Unauthorised to read ${parsed.dataset}`);

    const sources = await this.resolve_dataset(parsed.dataset);

    const by_device = new Map();
    for (const s of sources) {
      if (!by_device.has(s.device_uuid)) by_device.set(s.device_uuid, []);
      by_device.get(s.device_uuid).push(s);
    }

    if (by_device.size > SeriesLimits.devices)
      throw new SeriesError(413, "too_many_devices",
        `The dataset has more than ${SeriesLimits.devices} devices.`,
        { limit: SeriesLimits.devices });

    const stray = parsed.mean.find(m => !by_device.has(m.device));
    if (stray)
      throw new SeriesError(422, "invalid_request",
        `"mean" device ${stray.device} is not in the dataset.`);

    const windows = new Map();
    const last_windows = new Map();
    const by_store = new Map();
    for (const [device, list] of by_device) {
      windows.set(device, merge_windows(list, parsed.from, parsed.to));
      last_windows.set(device, merge_windows(list, -Infinity, as_of));

      for (const store of new Set(list.map(s => s.store ?? Constants.Store.Sparkplug))) {
        if (!by_store.has(store))
          by_store.set(store, { windows: new Map(), last_windows: new Map() });
        const in_store = list.filter(s => (s.store ?? Constants.Store.Sparkplug) == store);
        const scope = by_store.get(store);
        scope.windows.set(device, merge_windows(in_store, parsed.from, parsed.to));
        scope.last_windows.set(device, merge_windows(in_store, -Infinity, as_of));
      }
    }

    /* A sub-device source grants only its own metrics. Means are read
     * over the device's windows, so the sources that grant a `mean`
     * metric must cover all of them. Counts and last times are per
     * device, so they cover the whole device. */
    const grants = (s, m) => !s.metrics
      || s.metrics.some(g => (g.path ?? "") == m.path && g.name == m.name);
    const outside = parsed.mean.find(m => {
      const granting = by_device.get(m.device).filter(s => grants(s, m));
      const covered = merge_windows(granting, parsed.from, parsed.to);
      return JSON.stringify(covered) != JSON.stringify(windows.get(m.device));
    });
    if (outside)
      throw new SeriesError(422, "invalid_request",
        `"mean" metric ${outside.metric} of device ${outside.device} is not in the dataset.`);

    return { windows, last_windows, by_store, denied: [] };
  }

  /** Permission and windows for a device request. One ACL fetch gives
   * a check that honours root and wildcard grants. `fetch_acl` takes a
   * Kerberos UPN or a principal UUID (from a JWT). An ACL the Auth
   * service refuses (an unknown principal) denies every device. */
  async series_device_scope(principal, parsed) {
    let acl;
    try {
      acl = await this.auth.fetch_acl(principal);
    }
    catch (err) {
      /* A ServiceError carries the Auth status; 0 means unreachable. */
      const st = err?.status;
      if (!(Number.isInteger(st) && st >= 400 && st < 500)) {
        this.log("Can't read the ACL for %s: %s", principal, err.message);
        return fail(this.log, 503, `Auth service unavailable`);
      }
      this.log("Auth refused the ACL for %s: %s", principal, err.status);
      acl = () => false;
    }

    const windows = new Map();
    const denied = [];
    for (const device of parsed.devices) {
      if (acl(Constants.Perm.UseDevice, device, true))
        windows.set(device, [[parsed.from, parsed.to]]);
      else
        denied.push(device);
    }

    if (!windows.size)
      return fail(this.log, 403, `No UseDevice permission on any requested device`);

    const by_store = new Map([[parsed.store, { windows, last_windows: windows }]]);
    return { windows, last_windows: windows, by_store, denied };
  }

  /** GET. 
   * 
   * @param {*} req 
   * @param {*} res 
   * @returns list of dataset UUIDs the client has permission to EDIT
   * the response includes invalid datasets 
   */
  async structure_list(req, res){
    const uuids = await rx.firstValueFrom(this.data.allowed_all_dataset_uuids(req.auth, READ_STRUCTURE));
    return res.status(200).json(uuids);
  }

  /** GET. Returns a list of valid Dataset UUIDs the client has INCLUDE_IN_UNION
   * access to, i.e. those datasets the client is permitted to embed as a
   * component of a Union dataset. This is a distinct permission from
   * READ_DATASET/EDIT_DATASET visibility.
   */
  async union_sources_list(req, res){
    const uuids = await rx.firstValueFrom(this.data.allowed_valid_dataset_uuids(req.auth, Constants.Perm.IncludeInUnion));
    return res.status(200).json(uuids);
  }

  /** GET. Returns a list of valid Dataset UUIDs the client has USE_FOR_SESSION
   * access to, i.e. those datasets the client is permitted to use as the
   * source of a Session dataset. This is a distinct permission from
   * READ_DATASET/EDIT_DATASET visibility.
   */
  async session_sources_list(req, res){
    const uuids = await rx.firstValueFrom(this.data.allowed_valid_dataset_uuids(req.auth, Constants.Perm.UseForSession));
    return res.status(200).json(uuids);
  }

  /** GET. Lists the metrics of a device that a device metrics dataset
   * (UNS device metrics or Sub-device) can select. Requires UseDevice
   * ("Build datasets from device") on the device.
   * Only metrics recorded to the historian are listed, as nothing else
   * can be read back. A device with no origin map has an empty list.
   * @returns array of objects:
              * instance {UUID} - Instance_UUID of the nearest enclosing object
              * metric {string} - path from that object to the metric
              * path {string} - full Sparkplug metric name, for display
              * type {string} - Sparkplug type
              * unit {string} - engineering unit (if any)
              * documentation {string} - description (if any)
   */
  async sparkplug_source_metrics(req, res){
    const device = req.params.uuid;
    if (!valid_uuid(device)) return fail(this.log, 422, `Device uuid ${device} is invalid.`);

    const ok = await this.auth.check_acl(
      req.auth,
      Constants.Perm.UseDevice,
      device,
      true,
    );
    if (!ok) return fail(this.log, 403, `You don't have permission to build datasets from ${device}.`);

    const info = await this.cdb.get_config(UUIDs.App.DeviceInformation, device);
    const { metrics } = walk_origin_map(info?.originMap, device);

    return res.status(200).json(metrics);
  }

  /** GET. Fetches structural definition of dataset
   * Requires EDIT permission on the dataset
   * READONLY clients can't see this structure
   * If dataset is structurally INVALID -> Special UUID (structurally invalid dataset) and absent config
   * @param {*} req 
   * @param {*} res 
   * @returns object:
      * uuid {UUID} - Dataset UUID
      * class {UUID} - Structural class: Sparkplug device, Union Dataset, Session
      * config {any} - Structural definition: "not visible", Union components, Session limits
  * the response includes invalid datasets but their structure field references Invalid Dataset uuid
   */
  async structure_uuid(req, res) {
    const dataset_uuid = req.params.uuid;
    if (!valid_uuid(dataset_uuid)) return fail(this.log, 422, `Dataset uuid ${dataset_uuid} is invalid.`);

    const ok = await this.check_dataset_acl(
      req.auth, READ_STRUCTURE, dataset_uuid);

    if (!ok) return fail(this.log, 403, `You don't have permission to Edit dataset ${dataset_uuid}.`);

    const dataset = await rx.firstValueFrom(
      this.data.allowed_all_datasets(req.auth, READ_STRUCTURE).pipe(
        rx.map(datasets => datasets.get(dataset_uuid))
      )
    );

    if (!dataset) return fail(this.log, 404, `Dataset not found for ${dataset_uuid}.`);
    const {from, to, ...def} = dataset;
    return res.status(200).json(def);
  } 
  

  /** Checks a proposed config without writing anything.
   *
   * Runs the structure's own validation and the source permission
   * checks, then the structure's own source checks (a UNS device must
   * be a placed device), then converts the config to the form that is
   * stored. Throws a 422 or 403 APIError, or a Refusal, if the config
   * is not acceptable. Call this before removing or changing any
   * existing state, so that a rejected request leaves the dataset
   * exactly as it was.
   *
   * @returns {{handler, config}} The handler for the structure, and the
   *   config to store.
   */
  async _check_dataset_config(principal, structure, config) {
    const handler = this._getHandler(structure);
    handler.validate_config(config);

    const ok = await handler.check_sources_permissions(principal, config);
    if(!ok) return fail(this.log, 403, `You don't have permission for source(s) in config.`);

    /* After the permission check, like normalising below, so a caller
     * without permission learns nothing about the source. */
    await handler.check_source(config);

    /* After the permission check: normalising can report what a source
     * contains, which only a principal allowed to use it may learn. */
    const stored = await handler.normalise_config(config);

    return { handler, config: stored };
  }

  /** Returns the principal UUID to own a dataset the caller creates.
   *
   * Data Access holds GiveTo on every principal, so the owner must only
   * ever come from the authenticated caller, never from the request.
   * Root gets `undefined`, which leaves Data Access as the owner.
   */
  async _resolve_owner(principal) {
    if (this.auth.root_principal && principal == this.auth.root_principal)
      return undefined;

    const owner = await this.auth.resolve_principal(principal)
      .catch(e => {
        this.log(`Owner lookup for ${principal} failed: ${e}`);
        return null;
      });
    if (!owner)
      return fail(this.log, 503, `Can't resolve the owner for ${principal}`);
    return owner;
  }

  /** Creates a Dataset object owned by `owner`, mapping ConfigDB's
   * refusals to clear statuses instead of a generic 503. */
  async _create_dataset_object(owner) {
    try {
      return await this.cdb.create_object(
        Constants.Class.Dataset, undefined, false, owner);
    }
    catch (e) {
      if (e instanceof ServiceError && (e.status == 403 || e.status == 409))
        return fail(this.log, e.status,
          `ConfigDB refused a dataset owned by ${owner}: ${e.status}`);
      throw e;
    }
  }

  /** Writes a dataset config and its subclass relationships.
   *
   * This only writes. The caller must have checked the config with
   * `_check_dataset_config` first, and pass the config it returned.
   */
  async _write_dataset_config(structure, config, dataset_uuid, owner){
    const handler = this._getHandler(structure);

    // Create new Dataset object
    if(!dataset_uuid){
      dataset_uuid = await this._create_dataset_object(owner);
      this.log("Created new dataset object in ConfigDB", dataset_uuid);
    }

    // Create config entry for the dataset object
    await this.cdb.put_config(structure, dataset_uuid, config);
    this.log(`Added config for ${dataset_uuid}`);

    await handler.create_subclass_relationships(dataset_uuid, config);
    this.log(`Created subclass relationship for ${dataset_uuid}`);
    
    return dataset_uuid;
  }

  
  /** POST. Creates a new dataset. 
   * 
   * @param {*} req.body must be object (structure, config) without uuid.
   * @param {*} res 
   * @returns new dataset's UUID - JSON string 
   *
   * Refusals the client can act on are JSON `{ error, message }`:
   * 422 `structure_retired` for Sparkplug source and Sub-device (with
   * `use`, the structures to use instead), 422 `device_required` and
   * `placement_required` for a UNS device that is not a placed device,
   * and 503 `uns_unavailable` on a site with no UNS bucket.
   */

  async structure_create(req, res){
    try {
      return await this._structure_create(req, res);
    }
    catch (err) {
      return this.send_refusal(err, res);
    }
  }

  async _structure_create(req, res){
    const {structure, config} = req.body;

    if(!structure) return fail(this.log, 422, `Structure not provided in request body.`);
    if(!valid_uuid(structure)) return fail(this.log, 422, `Structure uuid ${structure} is invalid.`);
    this.check_creatable(structure);

    if(!config) return fail(this.log, 422, `Config not provided in request body.`);
    this._getHandler(structure).validate_config(config);

    /* Holding the source permission on everything a dataset reads is
     * enough to make it: Build datasets from device on a device,
     * Include in union on a union's parts, Use for session on a
     * session's source. _check_dataset_config checks those. A config
     * that names no source (an empty union) checks nothing, so it
     * needs CreateDataset on the structure, which still allows any
     * create on its own. */
    if (!this._getHandler(structure).names_a_source(config)) {
      const ok = await this.auth.check_acl(
        req.auth,
        Constants.Perm.CreateDataset,
        structure,
        true
      );
      if (!ok) return fail(this.log, 403, `You don't have Create permission for structure ${structure}`);
    }

    const checked = await this._check_dataset_config(req.auth, structure, config);
    if (structure == Constants.App.UNSDevice)
      await this.refuse_device_dataset(checked.config.source);
    const owner = await this._resolve_owner(req.auth);
    const dataset_uuid = await this._write_dataset_config(
      structure,
      checked.config,
      null,
      owner
    );
    await this._structure_caught_up(structure, dataset_uuid, checked.config);

    return res.status(200).json(dataset_uuid);
  }


  /** PUT. Updates dataset definition. Needs EditDataset on the dataset,
   * and the source permission on everything the new config reads.
   * 
   * @param {*} req.body must be object (structure, config) and UUID (optional)
   * @param {*} res 
   */
  /*
    For VALID dataset:
    Don't let changing the structure type only config. So, if request.body.structure != dataset.structure then return 409. 
    Remove all subclass relationships between dataset and its current config sources
    Add subclass relationships between datasets and its new config sources

    For INVALID dataset:
    Remove config entries for this dataset from all structure apps and ignore 404
    Don't remove any existing subclass relationships -> Completely ignore existing subclass relationships for Invalid ones.
    Add subclass relationship between dataset and its new config source
  */

  async structure_update(req, res){
    try {
      return await this._structure_update(req, res);
    }
    catch (err) {
      return this.send_refusal(err, res);
    }
  }

  async _structure_update(req, res){
    const dataset_uuid = req.params.uuid;
    if(!dataset_uuid) return fail(this.log, 422, `Dataset uuid not provided`);
    if(!valid_uuid(dataset_uuid)) return fail(this.log, 422, `Invalid uuid ${dataset_uuid}`);

    const structure = req.body.structure;
    if(!structure) return fail(this.log, 422, `Structure not provided`);
    if(!valid_uuid(structure)) return fail(this.log, 422, `Structure uuid is invalid`);

    const new_config = req.body.config;
    if(!new_config) return fail(this.log, 422, `Config not provided`);

    this._getHandler(structure).validate_config(new_config);

    const ok = await this.auth.check_acl(
      req.auth,
      Constants.Perm.EditDataset,
      dataset_uuid,
      true
    );
    if (!ok) return fail(this.log, 403, `You don't have Edit permission for dataset ${dataset_uuid}`);

    await this.check_not_default(dataset_uuid, "edit");

    const datasets = await rx.firstValueFrom(this.data.allowed_all_datasets(req.auth, Constants.Perm.EditDataset));
    const dataset = datasets.get(dataset_uuid);
    if(!dataset) return fail(this.log, 404, `Dataset ${dataset_uuid} not found.`);

    const current_structure = dataset.structure;
    const current_config = dataset.config; 
    const is_valid = current_structure !== Constants.Special.InvalidDataset;

    if(is_valid && current_structure != structure)
      return fail(this.log, 409, `Changing structure type is not allowed (current: ${current_structure}, new: ${structure})`); 

    /* Rewriting an invalid dataset makes it anew, so it must use a
     * structure that can still be created. A valid dataset keeps its
     * structure, and may still be edited. */
    if(!is_valid)
      this.check_creatable(structure);

    /* Check the new config completely before removing anything. Every
     * rejection (422, 403) must happen here, so a rejected update leaves
     * the old config and subclass relationships in place. */
    const { handler, config: stored_config } =
      await this._check_dataset_config(req.auth, structure, new_config);

    /* A device has one device dataset, its default one. An invalid
     * dataset rewritten as a UNS device would be a second, and so would
     * an older UNS device dataset pointed at another device: the checks
     * above have shown that device is placed, so it has its own. */
    if(structure == Constants.App.UNSDevice
      && (!is_valid || stored_config.source != current_config?.source))
      await this.refuse_device_dataset(stored_config.source);

    // for currently VALID dataset
    if(is_valid){
      // remove all subclass relationships with current config sources
      await handler.remove_subclass_relationships(dataset_uuid, current_config)
    }
    // For currently INVALID dataset
    else{
      // delete configs for all other structures; a 404 means that
      // structure had no entry, and any other error stops the update
      const all_structure_apps = Object.values(Constants.App);

      for(const s of all_structure_apps){
        await this.cdb.delete_config(s, dataset_uuid)
          .catch(ServiceError.check(404));
      }
    } 

    const objectUuid = await this._write_dataset_config(
      structure,
      stored_config,
      dataset_uuid,
    );

    if(!objectUuid){
      return fail(this.log, 500, `Failed to update dataset ${dataset_uuid}`);
    }
    await this._structure_caught_up(structure, dataset_uuid, stored_config);
 
    return res.status(200).json(objectUuid);
  }
}
