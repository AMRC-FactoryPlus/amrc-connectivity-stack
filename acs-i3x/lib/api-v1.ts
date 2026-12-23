/*
 * APIv1 — Express router for all i3X v1 endpoints.
 *
 * Wires ObjectTree, ValueCache, History, and SubscriptionManager
 * together behind HTTP endpoints with the i3X envelope middleware.
 */

import { createHash } from "node:crypto";
import { Router } from "express";
import type { Request, Response, NextFunction } from "express";

import { I3X_SPEC_VERSION } from "./constants.js";
import { GIT_VERSION } from "./git-version.js";
import { i3xEnvelope, i3xErrorHandler } from "./middleware/envelope.js";
import { responseDetail } from "./mapping.js";
import { Slicer } from "./slicer.js";
import { Prefetch } from "./prefetch.js";
import { InFlight } from "./share.js";
import { QueueFullError } from "./semaphore.js";
import type { ObjectTree, Visible } from "./object-tree.js";
import type { Grants } from "./access.js";
import type { ValueCache, LazyValue } from "./value-cache.js";
import type { History, HistoryPlan } from "./history.js";
import type { SubscriptionManager } from "./subscriptions.js";
import type { I3xObject, I3xResponseDetail, I3xVqt } from "./types/i3x.js";
import validator from 'validator';

/** What APIv1 needs from Access. */
export interface AccessLike {
    grants(principal: unknown): Promise<Grants>;
    visible(grants: Grants): Visible | undefined;
}

interface APIv1Opts {
    objectTree: ObjectTree;
    /** Decides what each caller may see. */
    access: AccessLike;
    valueCache: ValueCache;
    history: History;
    subscriptions: SubscriptionManager;
    /**
     * Server-imposed cap on composition `maxDepth`. 0 means no cap
     * (default). When set, requests for a deeper traversal are
     * clamped and the response is returned with HTTP 206.
     */
    maxDepthCap?: number;
    /**
     * Server-imposed cap on the time range of one history read, in ms.
     * 0 means no cap (default). A longer range is read from its start
     * for this long, and the response is returned with HTTP 206.
     */
    historyMaxRangeMs?: number;
    /**
     * Values of one history element read into memory ahead of the
     * client, so a slow client does not hold an InfluxDB query slot.
     * An element with more streams at the client's pace instead,
     * holding its slot. Default 20,000, twice the default
     * `historyMaxValues`.
     */
    historyBufferValues?: number;
    /**
     * The service-client Debug object. Used to build the module
     * logger; omitted in tests, where logging is silenced.
     */
    debug?: any;
}

/**
 * Wraps an async route handler so that thrown errors are forwarded to
 * the Express error-handling middleware via next(err).
 */
function asyncHandler(
    fn: (req: Request, res: Response, next: NextFunction) => Promise<void>,
) {
    return (req: Request, res: Response, next: NextFunction) => {
        fn(req, res, next).catch(next);
    };
}

/**
 * Creates an HTTP 404 error with a status property.
 */
function notFound(message: string): Error & { status: number } {
    const err = new Error(message) as Error & { status: number };
    err.status = 404;
    return err;
}

/**
 * Creates an HTTP 400 error with a status property.
 */
function badRequest(message: string): Error & { status: number } {
    const err = new Error(message) as Error & { status: number };
    err.status = 400;
    return err;
}

/**
 * The ACS release this service was built from, for `serverVersion` in
 * /info. The image build stamps the revision as "<release> (<commit>)",
 * for example "v6.22.0 (3f2a9c1)"; a build outside the release
 * pipeline says "dev".
 */
export function releaseOf(revision: string): string {
    return revision.replace(/\s*\([^()]*\)\s*$/, "").trim() || "dev";
}

/** A failed item of a bulk response, keyed as the endpoint keys it. */
function failedItem(key: "elementId" | "subscriptionId", id: string, status: number, detail: string) {
    return { success: false, [key]: id, responseDetail: responseDetail(status, detail) };
}

/**
 * The `elementIds` (or `subscriptionIds`) of a bulk request. A body
 * without the list, or with anything but strings in it, is malformed.
 */
function idsOf(req: Request, field: "elementIds" | "subscriptionIds" = "elementIds"): string[] {
    const ids = req.body?.[field];
    if (!Array.isArray(ids) || ids.some(id => typeof id !== "string"))
        throw badRequest(`${field} must be an array of strings`);
    return ids;
}

/** The value of an object that exists and has no data: i3X answers
 * with a null value of quality GoodNoData, not with an error. */
function noData(obj: I3xObject) {
    return {
        elementId: obj.elementId,
        isComposition: obj.isComposition,
        value: null,
        quality: "GoodNoData",
        timestamp: new Date().toISOString(),
    };
}

/**
 * The ETag for a GET /objects listing: the tree revision plus the
 * filters that shape the body. Weak, as the body is not compared byte
 * for byte.
 */
function objectsEtag(
    rev: string,
    opts: { typeElementId?: string; root: boolean; includeMetadata: boolean },
    scope: string,
): string {
    const q = JSON.stringify([opts.typeElementId ?? null, opts.root, opts.includeMetadata, scope]);
    const h = createHash("sha1").update(q).digest("base64url").slice(0, 16);
    return `W/"objects-${rev}-${h}"`;
}

/** Does an If-None-Match header match `etag`? Weak comparison. */
function etagMatches(header: string | string[] | undefined, etag: string): boolean {
    if (header === undefined) return false;
    const want = etag.replace(/^W\//, "");
    const tags = (Array.isArray(header) ? header.join(",") : header).split(",");
    return tags.some(t => {
        const tag = t.trim();
        return tag === "*" || tag.replace(/^W\//, "") === want;
    });
}

/** Longest wait for a slow client to take more of a streamed body,
 * in ms (I3X_STREAM_IDLE_MS, default 60,000). */
function streamIdleMs(): number {
    const n = Number(process.env.I3X_STREAM_IDLE_MS);
    return Number.isFinite(n) && n > 0 ? n : 60_000;
}

/** Bytes to gather before writing a chunk of a streamed response. */
const STREAM_CHUNK = 64 * 1024;

/**
 * Send `prefix`, the items of `items` as JSON separated by commas, then
 * `suffix`: byte for byte what res.json would send for the same array.
 */
function streamJsonArray(
    res: Response, prefix: string, items: Iterable<unknown>, suffix: string,
): Promise<void> {
    return streamText(res, (function* () {
        yield prefix;
        let first = true;
        for (const item of items) {
            yield (first ? "" : ",") + JSON.stringify(item);
            first = false;
        }
        yield suffix;
    })());
}

/**
 * The JSON of a cached value whose composition components are read as
 * they are written: exactly what JSON.stringify gives for the value
 * with its components built in memory.
 */
function* lazyValueJson(v: LazyValue): Generator<string> {
    if (!v.components) {
        yield JSON.stringify(v.head);
        return;
    }
    yield JSON.stringify(v.head).slice(0, -1) + ',"components":{';
    let first = true;
    for (const step of v.components()) {
        /* A tick: work done, nothing to send; lets streamText pause. */
        if (!step) { yield ""; continue; }
        const [id, vqt] = step;
        yield (first ? "" : ",") + JSON.stringify(id) + ":" + JSON.stringify(vqt);
        first = false;
    }
    yield "}}";
}

interface StreamTextOpts {
    /**
     * What to do when producing the parts fails after the response has
     * started. "destroy" (the default) closes the connection, so the
     * client sees a transfer error. "end" sends what has gathered and
     * ends the response normally: the JSON then has no closing
     * brackets, so a client's parser fails rather than reading a cut
     * off array as complete.
     */
    lateFailure?: "destroy" | "end";
}

/** Close an iterator of parts early, ignoring its errors. */
function closeParts(parts: Iterator<string> | AsyncIterator<string>): void {
    try {
        const r = parts.return?.();
        if (r instanceof Promise) r.catch(() => {});
    } catch {
        /* Already failing; the caller reports the first error. */
    }
}

/**
 * Send a JSON body made of `parts`, a chunk at a time, waiting for the
 * socket to drain when it is full and stopping (closing `parts`) when
 * the client goes away. `parts` may be async, for a body read from
 * InfluxDB as it is sent. Nothing is sent until STREAM_CHUNK bytes have
 * gathered, so a failure before then still goes to the error handler
 * as a proper response. A failure after that can no longer become an
 * error response: see StreamTextOpts.lateFailure.
 */
async function streamText(
    res: Response,
    parts: Iterator<string> | AsyncIterator<string>,
    opts: StreamTextOpts = {},
): Promise<void> {
    res.setHeader("Content-Type", "application/json; charset=utf-8");

    /* One 'drain' and one 'close' listener for the whole response.
     * compression() moves 'drain' listeners to its gzip stream but
     * does not move res.off() with them, so adding and removing a
     * listener per wait would leave one behind on the gzip stream
     * each time the client is slow. */
    let wake: (() => void) | null = null;
    const onWake = () => {
        const w = wake;
        wake = null;
        w?.();
    };
    res.on("drain", onWake);
    res.on("close", onWake);

    let buf = "";
    /* Producing the parts reads the database synchronously. Pause for
     * the event loop every SLICE_MS, even while the socket keeps up. */
    const slicer = new Slicer();
    try {
        for (;;) {
            /* Only an async iterator returns a promise: a sync one
             * pays nothing extra per part. */
            let next: IteratorResult<string> | Promise<IteratorResult<string>> = parts.next();
            if (next instanceof Promise) next = await next;
            if (next.done) break;
            buf += next.value;
            if (buf.length >= STREAM_CHUNK) {
                const first = !res.headersSent;
                const ok = res.write(buf);
                buf = "";
                /* With gzip, push the headers and the first bytes out
                 * now rather than when zlib's buffer fills, so the
                 * client knows the response has started. */
                if (first) (res as any).flush?.();
                if (!ok && !res.destroyed) {
                    /* A client that stops reading would hold the read
                     * snapshot open for ever, and a held snapshot stops
                     * WAL checkpoints. Give up after an idle deadline. */
                    let timer: ReturnType<typeof setTimeout> | undefined;
                    const drained = await new Promise<boolean>(resolve => {
                        wake = () => resolve(true);
                        timer = setTimeout(() => resolve(false), streamIdleMs());
                    });
                    clearTimeout(timer);
                    if (!drained) {
                        wake = null;
                        console.error("%s %s: client read nothing for %d ms; closing",
                            res.req?.method, res.req?.originalUrl, streamIdleMs());
                        closeParts(parts);
                        res.destroy();
                        return;
                    }
                }
            }
            if (slicer.due()) await slicer.pause();
            if (res.destroyed || res.writableEnded) {
                closeParts(parts);
                return;
            }
        }
        res.end(buf);
    } catch (err) {
        closeParts(parts);
        /* The client went away: nothing to answer or report. */
        if (res.destroyed) return;
        if (!res.headersSent) throw err;
        console.error("%s %s: failed while streaming:", res.req?.method, res.req?.originalUrl, err);
        if (opts.lateFailure === "end") res.end(buf);
        else res.destroy(err as Error);
    }
}

/** A signal that aborts when the response closes: when it has been
 * sent, or when the client has gone away. */
function closeSignal(res: Response): AbortSignal {
    const abort = new AbortController();
    res.once("close", () => abort.abort());
    return abort.signal;
}

/**
 * Later ids whose history is read while one id's history is sent, so a
 * request for many short histories does not wait for each query's
 * round trip in turn. Each is read into memory and frees its InfluxDB
 * slot when read, so a client that reads slowly holds no slot for it.
 */
const HISTORY_LOOKAHEAD = 2;

/**
 * History counts (History.planHistoryBatch) one request runs at once.
 * The counts of a request for many ids then queue on the request, not
 * on the process's InfluxDB slots, where they would crowd out every
 * other request and fill the bounded queue.
 */
const HISTORY_PLAN_CONCURRENCY = 2;

/** Default for APIv1Opts.historyBufferValues. */
const HISTORY_BUFFER_VALUES = 20_000;

/** Values sent in one piece of an element's JSON. */
const HISTORY_SEND_BATCH = 1000;

/** A length of time in ms in words, in the largest whole unit. */
function duration(ms: number): string {
    const units: Array<[string, number]> = [["day", 86_400_000], ["hour", 3_600_000],
        ["minute", 60_000], ["second", 1000]];
    for (const [name, size] of units) {
        if (ms % size === 0) return `${ms / size} ${name}${ms === size ? "" : "s"}`;
    }
    return `${ms} ms`;
}

/** An id's history plan, or why it could not be made. */
type PlanResult = { plan: HistoryPlan | null } | { error: any };

/**
 * The plans of one chunk of a request's ids, with one count query
 * (History.planHistoryBatch). If that fails, or times out, each id is
 * planned on its own instead, one after another, so each keeps its own
 * plan or error and the chunk still takes one place in the queue. A
 * QueueFullError rejects, as the request is then refused whole.
 */
async function planChunk(
    history: History,
    ids: string[],
    startTime: string,
    endTime: string,
    log: (msg: string, ...args: any[]) => void,
): Promise<PlanResult[]> {
    if (ids.length > 1) {
        try {
            const plans = await history.planHistoryBatch(ids, startTime, endTime);
            return ids.map(id => ({ plan: plans.get(id) ?? null }));
        } catch (err: any) {
            if (err instanceof QueueFullError) throw err;
            log("History plan for %d ids failed, planning each: %s", ids.length, err?.message ?? err);
        }
    }
    const out: PlanResult[] = [];
    for (const id of ids) {
        try {
            out.push({ plan: await history.planHistory(id, startTime, endTime) });
        } catch (error) {
            if (error instanceof QueueFullError) throw error;
            out.push({ error });
        }
    }
    return out;
}

/**
 * The plans of a history request's ids, a chunk of
 * `history.historyPlanChunk` ids at a time (see planChunk), at most
 * HISTORY_PLAN_CONCURRENCY chunks at once. Undefined for an id not
 * shown. A QueueFullError stops the planning and rejects, as the
 * request is then refused whole; any other failure is that id's.
 * `share` runs each chunk's planning, so an identical chunk planned at
 * the same time by an identical request shares its answer.
 */
async function planAll(
    history: History,
    ids: string[],
    shown: Array<I3xObject | undefined>,
    startTime: string,
    endTime: string,
    share: (ids: string[], work: () => Promise<PlanResult[]>) => Promise<PlanResult[]>,
    log: (msg: string, ...args: any[]) => void,
): Promise<Array<PlanResult | undefined>> {
    const plans: Array<PlanResult | undefined> = new Array(ids.length);
    const wanted = ids.map((_, i) => i).filter(i => shown[i]);
    const size = history.historyPlanChunk;
    const chunks: number[][] = [];
    for (let i = 0; i < wanted.length; i += size) chunks.push(wanted.slice(i, i + size));

    let next = 0;
    let busy: QueueFullError | undefined;
    const worker = async () => {
        while (next < chunks.length && !busy) {
            const chunk = chunks[next++];
            const chunkIds = chunk.map(i => ids[i]);
            try {
                const got = await share(chunkIds,
                    () => planChunk(history, chunkIds, startTime, endTime, log));
                chunk.forEach((i, k) => { plans[i] = got[k]; });
            } catch (error) {
                if (error instanceof QueueFullError) busy ??= error;
                else chunk.forEach(i => { plans[i] = { error }; });
            }
        }
    };
    await Promise.all(Array.from({ length: HISTORY_PLAN_CONCURRENCY }, worker));
    if (busy) throw busy;
    return plans;
}

/** How historyBulkJson starts an element's read. */
type OpenRead = (i: number, plan: HistoryPlan | null, ahead: boolean)
    => Pick<Prefetch<I3xVqt>, "take" | "close">;

/**
 * The JSON of a POST /objects/history response, with each id's values
 * read from InfluxDB just ahead of being sent (see Prefetch and
 * InFlight). An id whose read fails before any of its values are sent
 * gets an error item, as when the body was built in memory; a failure
 * after that throws, so streamText leaves the JSON visibly incomplete.
 * An id read into memory whole, as every id is unless it has more than
 * `bufferValues` values, has sent nothing when it fails. An id whose
 * plan failed gets an error item without a query. The top-level
 * `success` goes last, as it is only known once every query has run,
 * then `detail`, the responseDetail of a partial response.
 */
async function* historyBulkJson(
    history: History,
    ids: string[],
    shown: Array<I3xObject | undefined>,
    plans: Array<PlanResult | undefined>,
    open: OpenRead,
    signal: AbortSignal,
    bufferValues: number,
    detail?: I3xResponseDetail,
): AsyncGenerator<string> {
    const pending: Array<Pick<Prefetch<I3xVqt>, "take" | "close"> | undefined> = [];
    const read = (i: number, ahead: boolean) => {
        if (i >= ids.length || !shown[i] || pending[i]) return;
        const planned = plans[i];
        if (planned && "error" in planned) return;
        const plan = planned?.plan ?? null;
        /* Read ahead only what fits in memory: an id with more would
         * be closed and read again at its turn. */
        if (ahead && plan && Math.min(plan.count, history.historyMaxValues) > bufferValues) return;
        pending[i] = open(i, plan, ahead);
    };

    let allSuccess = true;
    try {
        yield '{"results":[';
        for (let i = 0; i < ids.length; i++) {
            read(i, false);
            for (let j = i + 1; j <= i + HISTORY_LOOKAHEAD; j++) read(j, true);
            if (i) yield ",";
            const id = ids[i];
            const obj = shown[i];
            if (!obj) {
                allSuccess = false;
                yield JSON.stringify(failedItem("elementId", id, 404, `Element not found: ${id}`));
                continue;
            }
            const planned = plans[i];
            if (planned && "error" in planned) {
                allSuccess = false;
                const err = planned.error;
                yield JSON.stringify(failedItem("elementId", id, err?.status ?? 500, err?.message ?? String(err)));
                continue;
            }
            /* Left in `pending` until it is done, so the finally below
             * closes it, and frees its InfluxDB slot, if we stop early. */
            const head = `{"success":true,"elementId":${JSON.stringify(id)},`
                + `"result":{"isComposition":${obj.isComposition},"values":[`;
            let started = false;
            try {
                for await (const batch of pending[i]!.take()) {
                    for (let k = 0; k < batch.length; k += HISTORY_SEND_BATCH) {
                        let out = started ? "" : head;
                        for (const v of batch.slice(k, k + HISTORY_SEND_BATCH)) {
                            out += (started ? "," : "") + JSON.stringify(v);
                            started = true;
                        }
                        yield out;
                    }
                }
            } catch (err: any) {
                if (started || signal.aborted) throw err;
                pending[i] = undefined;
                allSuccess = false;
                yield JSON.stringify(failedItem("elementId", id, err.status ?? 500, err.message));
                continue;
            }
            pending[i] = undefined;
            yield (started ? "" : head) + "]}}";
        }
        yield `],"success":${allSuccess}`
            + (detail ? `,"responseDetail":${JSON.stringify(detail)}` : "")
            + "}";
    } finally {
        for (const p of pending) p?.close().catch(() => {});
    }
}

/**
 * Returns the authenticated principal which owns any subscription
 * created or accessed by this request.
 *
 * `req.auth` is set by the shared FplusHttpAuth middleware in
 * @amrc-factoryplus/service-api. Every subscription route sits behind
 * it — only `/v1/info` is public, and that route never touches
 * subscriptions — so this should always be a principal. If it is not,
 * we return undefined and SubscriptionManager fails closed with 404,
 * rather than letting an unauthenticated request own or reach
 * anything.
 */
function subscription_owner(req: Request): string {
    return (req as any).auth;
}

/** What this caller may see: set by APIv1.load_grants on every
 * request. Undefined sees everything. */
function visibleTo(res: Response): Visible | undefined {
    return res.locals.visible;
}

/* The part of a history sharing key that says what the caller may
 * see, or null, so nothing is shared, when the grants are not known. */
function historyScope(grants: Grants | undefined): string | null {
    if (grants?.all) return "all";
    if (!(grants?.targets instanceof Set)) return null;
    return scopeKey(grants);
}

/* A key for what a set of grants sees, for ETags: two callers who see
 * different trees must not share a cached listing. */
const scopeKeys = new WeakMap<Grants, string>();
function scopeKey(grants: Grants): string {
    if (grants.all) return "all";
    let k = scopeKeys.get(grants);
    if (k === undefined) {
        k = createHash("sha1").update([...grants.targets].sort().join(",")).digest("base64url");
        scopeKeys.set(grants, k);
    }
    return k;
}

export class APIv1 {
    public routes: Router;
    public infoRoute: Router;

    private objectTree: ObjectTree;
    private access: AccessLike;
    private valueCache: ValueCache;
    private history: History;
    private subscriptions: SubscriptionManager;
    private maxDepthCap: number;
    private historyMaxRangeMs: number;
    private historyBufferValues: number;
    /** History work in flight, shared by identical requests. */
    private historyInFlight = new InFlight();
    private log: (msg: string, ...args: any[]) => void;

    /**
     * Stores the collaborator services and builds both routers.
     **/
    constructor(opts: APIv1Opts) {
        this.objectTree = opts.objectTree;
        this.access = opts.access;
        this.valueCache = opts.valueCache;
        this.history = opts.history;
        this.subscriptions = opts.subscriptions;
        this.maxDepthCap = opts.maxDepthCap ?? 0;
        this.historyMaxRangeMs = opts.historyMaxRangeMs ?? 0;
        this.historyBufferValues = opts.historyBufferValues ?? HISTORY_BUFFER_VALUES;
        this.log = opts.debug?.bound("api-v1") ?? (() => {});

        this.routes = Router();
        this.infoRoute = Router();

        this.setup_routes();
    }

    /**
     * An object as i3X sends it: a root has no parent (the tree keeps
     * "/" there), and the metadata is added when the client asks.
     */
    private wire(obj: I3xObject, includeMetadata: boolean, visible?: Visible) {
        const out = obj.parentId === "/" ? { ...obj, parentId: null } : obj;
        if (!includeMetadata) return out;
        return { ...out, metadata: this.objectTree.objectMetadata(obj, visible) };
    }

    /**
     * Applies the server-imposed `maxDepthCap` to a client's requested
     * depth. Returns the effective depth to use and whether the
     * request was clamped (caller should return HTTP 206 if so).
     */
    private clampDepth(requested: number): { effective: number; clamped: boolean } {
        /* 0 asks for the whole subtree, which is deeper than any cap. */
        if (this.maxDepthCap > 0 && (requested === 0 || requested > this.maxDepthCap)) {
            return { effective: this.maxDepthCap, clamped: true };
        }
        return { effective: requested, clamped: false };
    }

    /**
     * Builds the unauthenticated /info router and the authenticated
     * main router. The main router applies the i3X envelope, gates
     * requests on object-tree readiness, mounts every endpoint, and
     * terminates with the i3X error handler.
     */
    setup_routes() {
        /* ---- /info router (unauthenticated) ---- */

        /* The envelope goes on the route, not the router: both routers
         * mount on /v1, so infoRoute.use() would wrap the main router's
         * responses a second time. */
        this.infoRoute.get("/info", i3xEnvelope, this.get_info.bind(this));

        /* ---- Main router (authenticated) ---- */

        const api = this.routes;
        api.use(i3xEnvelope);
        api.use(this.check_ready.bind(this));
        api.use(asyncHandler(this.load_grants.bind(this)));

        /* ---- Explore: Namespaces ---- */
        api.get("/namespaces", this.get_namespaces.bind(this));

        /* ---- Explore: Object Types ---- */
        api.get("/objecttypes", this.get_object_types.bind(this));
        api.post("/objecttypes/query", this.query_object_types.bind(this));

        /* ---- Explore: Relationship Types ---- */
        api.get("/relationshiptypes", this.get_relationship_types.bind(this));
        api.post("/relationshiptypes/query", this.query_relationship_types.bind(this));

        /* ---- Explore: Objects ---- */
        api.get("/objects", asyncHandler(this.get_objects.bind(this)));

        /* i3X 1.0 reads objects, values, history and relationships in
         * bulk only: there are no routes for a single object. */
        api.post("/objects/list", this.list_objects.bind(this));
        api.post("/objects/value", asyncHandler(this.value_objects.bind(this)));
        api.post("/objects/history", asyncHandler(this.history_objects.bind(this)));
        api.post("/objects/related", asyncHandler(this.related_objects.bind(this)));

        /* ---- Subscriptions ---- */
        api.use("/subscriptions", this.check_client_id.bind(this));
        api.post("/subscriptions/list", this.list_subscriptions.bind(this));
        api.post("/subscriptions/delete", this.delete_subscriptions.bind(this));
        api.post("/subscriptions/register", this.register_subscriptions.bind(this));
        api.post("/subscriptions/unregister", this.unregister_subscriptions.bind(this));
        api.post("/subscriptions/stream", asyncHandler(this.stream_subscription.bind(this)));
        api.post("/subscriptions/sync", this.sync_subscription.bind(this));
        api.post("/subscriptions", this.create_subscription.bind(this));

        /* Anything else under /v1 is not an i3X endpoint: answer in
         * the i3X error shape, not with Express's HTML page. */
        api.use((req: Request, _res: Response, next: NextFunction) =>
            next(notFound(`No such endpoint: ${req.method} ${req.path}`)));

        /* ---- Error handler (must be last) ---- */
        api.use(i3xErrorHandler);
    }

    /**
     * Middleware that returns 503 until the object tree finishes its initial sync.
     **/
    check_ready(req: Request, res: Response, next: NextFunction): void {
        if (!this.objectTree.isReady()) {
            const err = new Error("Service not ready") as any;
            err.status = 503;
            return next(err);
        }
        next();
    }

    /**
     * Middleware for the subscription routes: i3X scopes a subscription
     * to the client's `clientId`, so a request without one is malformed.
     **/
    check_client_id(req: Request, _res: Response, next: NextFunction): void {
        const clientId = req.body?.clientId;
        if (typeof clientId !== "string" || clientId === "")
            return next(badRequest("clientId is required"));
        next();
    }

    /**
     * Middleware that reads the caller's grants and leaves what they
     * may see in res.locals for the handlers. Fails with 503 when the
     * Auth service cannot be reached.
     **/
    async load_grants(req: Request, res: Response, next: NextFunction): Promise<void> {
        const grants = await this.access.grants((req as any).auth);
        res.locals.grants = grants;
        res.locals.visible = this.access.visible(grants);
        next();
    }

    /**
     * GET /info — returns spec version, server name/version, and capability flags.
     * Beside the flags i3X 1.0 defines, `query` gives the server's own
     * limits, so a client that gets an HTTP 206 can tell what was cut:
     * `maxDepthCap` when set, `historyMaxValues` always (a history
     * element with that many values may have more) and
     * `historyMaxRangeMs` when set.
     **/
    get_info(_req: Request, res: Response): void {
        const query: Record<string, any> = { history: true };
        if (this.maxDepthCap > 0) {
            query.maxDepthCap = this.maxDepthCap;
        }
        query.historyMaxValues = this.history.historyMaxValues;
        if (this.historyMaxRangeMs > 0) {
            query.historyMaxRangeMs = this.historyMaxRangeMs;
        }
        res.json({
            specVersion: I3X_SPEC_VERSION,
            serverName: "AMRC Connectivity Stack",
            serverVersion: releaseOf(GIT_VERSION),
            capabilities: {
                query,
                update: { current: false, history: false },
                subscribe: { stream: true },
            },
        });
    }

    /**
     * GET /namespaces — returns every namespace known to the object tree.
     **/
    get_namespaces(_req: Request, res: Response): void {
        res.json(this.objectTree.getNamespaces());
    }

    /**
     * GET /objecttypes — returns object types, optionally filtered by `namespaceUri`.
     **/
    get_object_types(req: Request, res: Response): void {
        const ns = req.query.namespaceUri as string | undefined;
        res.json(this.objectTree.getObjectTypes(ns));
    }

    /**
     * POST /objecttypes/query — bulk lookup of object types by id list.
     * Returns a per-id success/error envelope; missing ids are reported
     * as failures rather than aborting the batch. Uses the
     * `_originalJson` escape hatch to avoid double-wrapping by the
     * envelope middleware (the response is already a complete envelope).
     */
    query_object_types(req: Request, res: Response): void {
        const results = idsOf(req).map(id => {
            const item = this.objectTree.getObjectType(id);
            if (item) {
                return { success: true, elementId: id, result: item };
            }
            return failedItem("elementId", id, 404, `Object type not found: ${id}`);
        });
        const allSuccess = results.every(r => r.success);
        ((res as any)._originalJson || res.json.bind(res))({ success: allSuccess, results });
    }

    /**
     * GET /relationshiptypes — returns relationship types, optionally filtered by `namespaceUri`.
     **/
    get_relationship_types(req: Request, res: Response): void {
        const ns = req.query.namespaceUri as string | undefined;
        res.json(this.objectTree.getRelationshipTypes(ns));
    }

    /**
     * POST /relationshiptypes/query — bulk lookup of relationship types
     * by id list, mirroring `query_object_types`: per-id success/error
     * envelope with the same `_originalJson` escape hatch.
     */
    query_relationship_types(req: Request, res: Response): void {
        const results = idsOf(req).map(id => {
            const item = this.objectTree.getRelationshipType(id);
            if (item) {
                return { success: true, elementId: id, result: item };
            }
            return failedItem("elementId", id, 404, `Relationship type not found: ${id}`);
        });
        const allSuccess = results.every(r => r.success);
        ((res as any)._originalJson || res.json.bind(res))({ success: allSuccess, results });
    }

    /**
     * GET /objects — lists objects with optional `typeElementId`, `root`, and `includeMetadata` filters.
     *
     * The whole tree is millions of objects at fleet scale, so this
     * does not build the array: it streams the same bytes res.json
     * would send, a chunk at a time, waiting while the client is slow.
     **/
    async get_objects(req: Request, res: Response): Promise<void> {
        const opts = {
            typeElementId: req.query.typeElementId as string | undefined,
            root: req.query.root === "true",
            includeMetadata: req.query.includeMetadata === "true",
        };

        /* The ETag comes from the tree's revision and the filters, so a
         * client can revalidate without us reading the tree. res.json
         * hashed the whole body for its ETag; we no longer build the
         * body in one piece, so this replaces it. */
        /* Metadata also depends on the unit vocabulary. */
        const rev = opts.includeMetadata
            ? this.objectTree.metadataRevision?.()
            : this.objectTree.revision?.();
        if (rev !== undefined) {
            const etag = objectsEtag(rev, opts, scopeKey(res.locals.grants));
            res.setHeader("ETag", etag);
            res.setHeader("Vary", "Authorization");
            if (etagMatches(req.headers["if-none-match"], etag)) {
                res.status(304).end();
                return;
            }
        }

        const visible = visibleTo(res);
        const tree = this.objectTree;
        const wire = this.wire.bind(this);
        const objects = (function* () {
            for (const o of tree.iterateObjects(opts, 1000, visible))
                yield wire(o, opts.includeMetadata, visible);
        })();
        await streamJsonArray(res, '{"success":true,"result":[', objects, "]}");
    }

    /**
     * POST /objects/list — bulk lookup of objects by id list. Returns
     * a per-id success/error envelope; missing ids are reported as
     * failures rather than aborting the batch.
     */
    list_objects(req: Request, res: Response): void {
        const includeMetadata = req.body.includeMetadata === true;
        const visible = visibleTo(res);
        const results = idsOf(req).map(id => {
            const item = this.objectTree.getObject(id, visible);
            if (item) {
                return { success: true, elementId: id, result: this.wire(item, includeMetadata, visible) };
            }
            return failedItem("elementId", id, 404, `Element not found: ${id}`);
        });
        const allSuccess = results.every(r => r.success);
        ((res as any)._originalJson || res.json.bind(res))({ success: allSuccess, results });
    }

    /**
     * POST /objects/value — bulk current-value lookup. For each id,
     * tries the real-time UNS `valueCache` first. Every id the cache
     * cannot answer is then read from InfluxDB in one batch via
     * `history.getValues`, which reads leaves and compositions with a
     * small, bounded number of Flux queries. `maxDepth` controls
     * composition recursion; defaults to 1 for compositions, and one
     * that is not a non-negative integer is refused with a 400. If the
     * server's `maxDepthCap` clamped any request, the response is
     * returned with HTTP 206 to indicate a partial result.
     */
    async value_objects(req: Request, res: Response, next: NextFunction): Promise<void> {
        const started = Date.now();
        const ids = idsOf(req);
        const { maxDepth } = req.body;
        if (maxDepth != null && !(Number.isInteger(maxDepth) && maxDepth >= 0)) {
            return next(badRequest("maxDepth must be a non-negative integer"));
        }
        const { effective, clamped } = this.clampDepth(maxDepth ?? 1);
        const visible = visibleTo(res);
        /* A hidden object answers as one that does not exist. */
        const shown = ids.map(id => this.objectTree.getObject(id, visible));

        // Try UNS cache first (real-time), fall back to InfluxDB last().
        // A cached composition's components are read as they are sent.
        const cached: Array<LazyValue | null> = [];
        for (let i = 0; i < ids.length; i++)
            cached.push(shown[i] ? await this.valueCache.getValueLazy(ids[i], effective, visible) : null);
        const misses = [...new Set(ids.filter((_, i) => shown[i] && !cached[i]))];
        const fromInflux = misses.length > 0
            ? await this.history.getValues(misses, effective, visible)
            : new Map();

        let influxHits = 0;
        let empty = 0;
        const results = ids.map((id, i) => {
            const obj = shown[i];
            if (!obj) return failedItem("elementId", id, 404, `Element not found: ${id}`);
            const hit = cached[i];
            if (hit) {
                return { success: true, elementId: id, hit };
            }
            const item = fromInflux.get(id);
            if (item) {
                influxHits++;
                return { success: true, elementId: id, result: item };
            }
            /* The object exists and nothing has a value for it. */
            empty++;
            return { success: true, elementId: id, result: noData(obj) };
        });
        this.log("POST /objects/value: %d ids, %d UNS cache hits, %d InfluxDB hits, %d no data, %d not found, %dms",
            ids.length, cached.filter(Boolean).length, influxHits, empty,
            results.length - results.filter(r => r.success).length,
            Date.now() - started);

        if (clamped) res.status(206);
        const allSuccess = results.every(r => r.success);
        const maxDepthCap = this.maxDepthCap;
        await streamText(res, (function* () {
            yield `{"success":${allSuccess},"results":[`;
            let first = true;
            for (const r of results) {
                if (!first) yield ",";
                first = false;
                if ("hit" in r && r.hit) {
                    yield `{"success":true,"elementId":${JSON.stringify(r.elementId)},"result":`;
                    yield* lazyValueJson(r.hit as LazyValue);
                    yield "}";
                } else {
                    yield JSON.stringify(r);
                }
            }
            yield "]";
            /* A partial response says what was left out. */
            if (clamped) {
                yield ',"responseDetail":' + JSON.stringify(responseDetail(206,
                    `Compositions were read to the server's depth limit of ${maxDepthCap}. `
                    + "Read the compositions below that by their own elementIds."));
            }
            yield "}";
        })());
    }

    /**
     * POST /objects/history — bulk history lookup over `[startTime,
     * endTime]`. Both bounds are required (400 otherwise). Per-id
     * errors are caught and reported in the envelope rather than
     * failing the whole batch.
     *
     * The body is not built in memory: each id's values are read just
     * before they are sent, and freed once sent (see historyBulkJson).
     * Everything that decides the status is checked before anything
     * is sent.
     *
     * Two server limits bound what one request can cost, as i3X 1.0
     * allows ("Implementations MAY require query limits or windows"):
     * each id returns at most `history.historyMaxValues` values, its
     * earliest, and with `historyMaxRangeMs` set a longer range is read
     * from its start for that long. A response either limit cut short
     * is HTTP 206 with a top-level `responseDetail`, never a silently
     * incomplete 200. Each id's values are counted first (see
     * History.planHistory) so the status is known before the body.
     * When too many counts already wait for InfluxDB the request is
     * refused with HTTP 503, a Retry-After header and the i3X error
     * envelope, before any of it is read.
     */
    async history_objects(req: Request, res: Response, next: NextFunction): Promise<void> {
        const { startTime, endTime } = req.body;
        if (!startTime || !endTime) {
            return next(badRequest("startTime and endTime are required"));
        }
        if (typeof startTime !== "string" || typeof endTime !== "string"
                || !validator.isRFC3339(startTime) || !validator.isRFC3339(endTime)) {
            return next(badRequest("startTime and endTime must be an RFC 3339 timestamp"));
        }
        const ids = idsOf(req);
        const visible = visibleTo(res);
        /* A hidden object answers as one that does not exist. */
        const shown = ids.map(id => this.objectTree.getObject(id, visible));

        let stop = endTime;
        const maxRange = this.historyMaxRangeMs;
        const from = Date.parse(startTime);
        const rangeCut = maxRange > 0 && Date.parse(endTime) - from > maxRange;
        if (rangeCut) stop = new Date(from + maxRange).toISOString();

        /* Identical requests running at the same time share their
         * InfluxDB work, but only between callers who see the same
         * things: the key starts with the caller's grants. */
        const scope = historyScope(res.locals.grants);
        const key = (...parts: string[]) => [scope, startTime, stop, ...parts].join("\u0000");
        const share = (chunkIds: string[], work: () => Promise<PlanResult[]>) => scope === null
            ? work()
            : this.historyInFlight.share(key("plan", ...chunkIds), work);

        /* Refused whole, with 503 and Retry-After, if too many history
         * counts already wait for InfluxDB. */
        const plans = await planAll(this.history, ids, shown, startTime, stop, share, this.log);
        const cut = plans.filter(p => p && "plan" in p && p.plan?.truncated).length;

        const notes: string[] = [];
        if (rangeCut) {
            notes.push(`The range was read to ${stop}, the server's limit of ${duration(maxRange)} `
                + "per request. Read the rest by asking again from that time.");
        }
        if (cut) {
            const max = this.history.historyMaxValues;
            notes.push(`${cut} of the elements had more than ${max} values in the range, `
                + `so each returned its first ${max}. Read the rest of an element by asking `
                + "again from the last timestamp it returned, which that read includes, "
                + "and leaving out the values already received at that timestamp.");
        }
        const detail = notes.length ? responseDetail(206, notes.join(" ")) : undefined;
        if (detail) res.status(206);
        this.log("POST /objects/history: %d ids, %d cut to %d values%s",
            ids.length, cut, this.history.historyMaxValues, rangeCut ? ", range cut" : "");

        const signal = closeSignal(res);
        const buffer = this.historyBufferValues;
        const history = this.history;
        /* A read that fits in memory is shared with identical requests
         * (see InFlight): it is read whole whatever its readers do, and
         * stops only when every reader has gone. A larger read is the
         * request's own, read at its client's pace. */
        const open: OpenRead = (i, plan, ahead) => {
            const id = ids[i];
            const fits = plan && Math.min(plan.count, history.historyMaxValues) <= buffer;
            if (scope !== null && fits) {
                const reader = this.historyInFlight.read(key("read", id, JSON.stringify(plan.series)),
                    s => history.streamHistory(id, startTime, stop, { signal: s, plan }));
                /* A client that goes away leaves at once: take() cannot
                 * while it waits for the read. */
                if (signal.aborted) void reader.close();
                else signal.addEventListener("abort", () => void reader.close(), { once: true });
                return reader;
            }
            return new Prefetch(
                () => history.streamHistory(id, startTime, stop, { signal, plan }),
                { limit: buffer, ahead });
        };

        await streamText(res,
            historyBulkJson(this.history, ids, shown, plans, open, signal, buffer, detail),
            { lateFailure: "end" });
    }

    /**
     * POST /objects/related — bulk related-object lookup, optionally
     * filtered by `relationshipType`. Each result is the object's
     * edges, as `{ sourceRelationship, object }`: the relationship type
     * that leads from the queried object to `object`. Per-id
     * success/error envelope: missing ids are reported as failures.
     */
    async related_objects(req: Request, res: Response): Promise<void> {
        const ids = idsOf(req);
        const relationshipType = req.body.relationshipType ?? undefined;
        if (relationshipType !== undefined && typeof relationshipType !== "string")
            throw badRequest("relationshipType must be a string");
        const includeMetadata = req.body.includeMetadata === true;
        const wire = this.wire.bind(this);
        /* Existence first, for the envelope's success flag; the related
         * objects themselves are read as they are sent. */
        const visible = visibleTo(res);
        const found = ids.map(id => !!this.objectTree.getObject(id, visible));
        const allSuccess = found.every(Boolean);
        const tree = this.objectTree;
        await streamText(res, (function* () {
            yield `{"success":${allSuccess},"results":[`;
            for (let i = 0; i < ids.length; i++) {
                const id = ids[i];
                if (i) yield ",";
                if (!found[i]) {
                    yield JSON.stringify(failedItem("elementId", id, 404, `Element not found: ${id}`));
                    continue;
                }
                yield `{"success":true,"elementId":${JSON.stringify(id)},"result":[`;
                let first = true;
                for (const e of tree.iterateEdges(id, relationshipType, 1000, visible)) {
                    yield (first ? "" : ",") + JSON.stringify({
                        sourceRelationship: e.sourceRelationship,
                        object: wire(e.object, includeMetadata, visible),
                    });
                    first = false;
                }
                yield "]}";
            }
            yield "]}";
        })());
    }

    /**
     * POST /subscriptions/list — looks up subscriptions by id for the
     * authenticated principal. Per-id success/error envelope: ids that
     * do not exist, and ids owned by another principal, both surface
     * as 404 rather than being silently dropped.  Each success entry
     * includes a `monitoredObjects: [{ elementId, maxDepth }]` array
     * built from the subscription's registered elements.
     */
    list_subscriptions(req: Request, res: Response): void {
        const owner = subscription_owner(req);
        const { clientId } = req.body;
        const results = idsOf(req, "subscriptionIds").map(id => {
            try {
                const sub = this.subscriptions.getOne(owner, clientId, id);
                return { success: true, subscriptionId: id, result: sub };
            } catch (err: any) {
                return failedItem("subscriptionId", id, err.status ?? 500, err.message);
            }
        });
        const allSuccess = results.every(r => r.success);
        ((res as any)._originalJson || res.json.bind(res))({ success: allSuccess, results });
    }

    /**
     * POST /subscriptions/delete — deletes the listed subscriptions for
     * the authenticated principal. Per-id success/error envelope: ids
     * which do not exist, or belong to another principal, are reported
     * as 404 failures rather than aborting the batch.
     */
    delete_subscriptions(req: Request, res: Response): void {
        const owner = subscription_owner(req);
        const { clientId } = req.body;
        const results = idsOf(req, "subscriptionIds").map(id => {
            try {
                this.subscriptions.deleteOne(owner, clientId, id);
                return { success: true, subscriptionId: id, result: null };
            } catch (err: any) {
                return failedItem("subscriptionId", id, err.status ?? 500, err.message);
            }
        });
        const allSuccess = results.every(r => r.success);
        ((res as any)._originalJson || res.json.bind(res))({ success: allSuccess, results });
    }

    /**
     * POST /subscriptions/register — adds element ids to an existing
     * subscription, with optional composition `maxDepth`. Per-id
     * success/error envelope: unknown ids are reported as 404, sub-level
     * errors (missing sub, or one owned by another principal) surface
     * from `registerOne` as 404 per-id rather than aborting the batch.
     */
    register_subscriptions(req: Request, res: Response): void {
        const owner = subscription_owner(req);
        const { clientId, subscriptionId, maxDepth } = req.body;
        if (maxDepth != null && !(Number.isInteger(maxDepth) && maxDepth >= 0))
            throw badRequest("maxDepth must be a non-negative integer");
        const visible = visibleTo(res);
        const results = idsOf(req).map(id => {
            if (!this.objectTree.getObject(id, visible)) {
                return failedItem("elementId", id, 404, `Element not found: ${id}`);
            }
            try {
                this.subscriptions.registerOne(owner, clientId, subscriptionId, id, maxDepth ?? undefined);
                return { success: true, elementId: id, result: null };
            } catch (err: any) {
                return failedItem("elementId", id, err.status ?? 500, err.message);
            }
        });
        const allSuccess = results.every(r => r.success);
        ((res as any)._originalJson || res.json.bind(res))({ success: allSuccess, results });
    }

    /**
     * POST /subscriptions/unregister — removes element ids from an
     * existing subscription. Per-id success/error envelope: unknown
     * ids are reported as 404, sub-level errors (missing sub, or one
     * owned by another principal) surface from `unregisterOne` as 404
     * per-id rather than aborting the batch.
     */
    unregister_subscriptions(req: Request, res: Response): void {
        const owner = subscription_owner(req);
        const { clientId, subscriptionId } = req.body;
        const visible = visibleTo(res);
        const results = idsOf(req).map(id => {
            if (!this.objectTree.getObject(id, visible)) {
                return failedItem("elementId", id, 404, `Element not found: ${id}`);
            }
            try {
                this.subscriptions.unregisterOne(owner, clientId, subscriptionId, id);
                return { success: true, elementId: id, result: null };
            } catch (err: any) {
                return failedItem("elementId", id, err.status ?? 500, err.message);
            }
        });
        const allSuccess = results.every(r => r.success);
        ((res as any)._originalJson || res.json.bind(res))({ success: allSuccess, results });
    }

    /**
     * POST /subscriptions/stream — opens a Server-Sent Events stream
     * for the subscription. Hands the response off to
     * `SubscriptionManager.stream`, which owns the response lifecycle;
     * do NOT call `res.json` here.
     */
    async stream_subscription(req: Request, res: Response, _next: NextFunction): Promise<void> {
        const { clientId, subscriptionId } = req.body;
        this.subscriptions.stream(subscription_owner(req), clientId, subscriptionId, res);
    }

    /**
     * POST /subscriptions/sync — acknowledges the batches up to
     * `lastSequenceNumber` and returns every batch still waiting, the
     * changes since the previous sync as a new one:
     * `[{ sequenceNumber, updates: [...] }]`. If the
     * queue overflowed since the previous sync, the response is HTTP
     * 206 with a `responseDetail` describing the loss; the client can
     * size the gap from the sequence numbers. Refused with 409 while
     * a stream is open.
     **/
    sync_subscription(req: Request, res: Response): void {
        const { clientId, subscriptionId, lastSequenceNumber } = req.body;
        const { batches, dropped } = this.subscriptions.sync(
            subscription_owner(req), clientId, subscriptionId, lastSequenceNumber);
        if (!dropped) {
            res.json(batches);
            return;
        }
        res.status(206);
        ((res as any)._originalJson || res.json.bind(res))({
            success: true,
            result: batches,
            responseDetail: {
                title: "Updates dropped due to queue overflow",
                status: 206,
                detail: `${dropped} updates were dropped from the subscription queue `
                    + "because it reached the server-imposed queue limit.",
            },
        });
    }

    /**
     * POST /subscriptions — creates a new subscription owned by the
     * authenticated principal and scoped to the client-supplied
     * `clientId`: later requests must come from the same principal and
     * give the same clientId.
     **/
    create_subscription(req: Request, res: Response): void {
        const { clientId, displayName } = req.body;
        res.json(this.subscriptions.create(
            subscription_owner(req), clientId, displayName));
    }
}
