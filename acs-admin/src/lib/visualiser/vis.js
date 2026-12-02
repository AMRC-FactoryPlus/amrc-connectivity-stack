/*
 * ACS Admin
 * Visualiser: draws the graph on a canvas. Ported from acs-visualiser;
 * here the canvas follows the size of the box it sits in.
 * Copyright 2026 University of Sheffield AMRC
 */

import Packet from "./packet.js";
import Style from "./style.js";

const TURN = 2*Math.PI;
const HALF = Math.PI;
const QUARTER = Math.PI/2;
const FADEOUT = 15000;
const RESET_DELAY = 250;
/* A node with no BIRTH or DATA for IDLE_AFTER seconds starts to fade,
 * reaching IDLE_OPACITY after a further IDLE_FADE seconds. Edge Agents
 * only publish on change, so a faded node is quiet, not necessarily
 * broken. The chart can override these through config.json. */
const IDLE_AFTER = 120;
const IDLE_FADE = 600;
const IDLE_OPACITY = 0.4;

function fade (expires, now) {
    const rv = 0.2 + Math.min(0.8, Math.max(0, (expires - now)/FADEOUT));
    return rv;
}

export default class Vis {
    constructor (graph, canvas, icons, config) {
        this.graph = graph;
        this.canvas = canvas;
        this.icons = icons;

        this.idle_after = (config?.idle_after ?? IDLE_AFTER) * 1000;
        /* At least 1ms, so a fade of 0 is a step, not a division by 0. */
        this.idle_fade = Math.max(1, (config?.idle_fade ?? IDLE_FADE) * 1000);
        this.idle_opacity = config?.idle_opacity ?? IDLE_OPACITY;

        this.render = this.render.bind(this);
        this.circle = this.circle.bind(this);

        this.observer = new ResizeObserver(() => this.resize());
        this.observer.observe(this.canvas);
        this.resize();
    }

    idle (last_data, now) {
        if (!last_data) return this.idle_opacity;
        const by = (now - last_data - this.idle_after)/this.idle_fade;
        return 1 - (1 - this.idle_opacity)*Math.min(1, Math.max(0, by));
    }

    /* Nodes about to expire keep the faster fadeout. */
    alpha (node, now) {
        return node.expires ? fade(node.expires, now)
            : this.idle(node.last_data, now);
    }

    circle (x, y, r, fill_style, stroke) {
        const ctx = this.ctx;
        if (fill_style) ctx.fillStyle = Style[fill_style];
        ctx.beginPath();
        ctx.arc(x, y, r, 0, TURN, true);
        ctx.fill()
        if (stroke) ctx.stroke();
    }

    count_leaves (graph, depth) {
        graph.depth = depth;
        const nodes = graph.children;

        if (graph.path)
            this.paths.set(graph.path, graph);

        if (!nodes || !nodes.length) {
            this.leaves.push(graph);
            graph.leaves = 1;
            graph.maxdepth = 0;
            graph.too_many = null;
        }
        else {
            nodes.forEach(c => {
                this.count_leaves(c, depth + 1);
                c.parent = graph;
            });
            /* Expiry leaves an empty children array behind (e.g. once a
             * CMD sender times out), so test for length, not presence,
             * or the parent never collapses again. */
            if (nodes.every(n => !n.children?.length) && nodes.length > 5) {
                graph.leaves = 1;
                graph.maxdepth = 0;
                graph.too_many = nodes.length;
            }
            else {
                graph.too_many = null;
                graph.leaves = nodes
                    .map(c => c.leaves)
                    .reduce((a, b) => a + b, 0);
                graph.maxdepth = 1 + nodes
                    .map(c => c.maxdepth)
                    .reduce((a,b) => a > b ? a : b, 0);
            }
        }
    }

    pick_centres (graph, angle, radius, segment, ring) {
        const myangle = angle + segment * graph.leaves / 2;
        const jitter = (Math.random() - 0.5) * 0.6 * ring;
        const centre = graph.centre = [
            (radius + jitter) * Math.cos(myangle) * this.xscale, 
            (radius + jitter) * Math.sin(myangle)];
        const txtangle = myangle + 1;
        graph.radius = this.root_node/(graph.depth + 3);

        const name_w = this.ctx.measureText(graph.name).width;
        graph.label = [
            name_w/2,
            0,
            //graph.depth == 0 ? 0 :
            //    (txtangle > TURN/4 && txtangle < 3*TURN/4)
            //        ? txtangle - TURN/2 : txtangle,
        ];
        
        const nodes = graph.children;
        if (graph.too_many) {
            const o_cen = [
                (radius + ring) * Math.cos(myangle) * this.xscale, 
                (radius + ring) * Math.sin(myangle),
            ];
            graph.overflow = {
                parent: graph,
                centre: o_cen,
            };
        }
        if (graph.too_many || !nodes || nodes.length == 0)
             return;

        for (const child of nodes) {
            this.pick_centres(child, angle, radius + ring, segment, ring);
            angle += segment * child.leaves;
        }
    }

    render_nodes (graph, now) {
        const ctx = this.ctx;

        if (graph.children) {
            if (graph.too_many)
                this.render_too_many(graph, now);
            else
              this.render_children(graph, now);
        }

        const pos = graph.centre;
        const icon = this.icons.fetch_icon(graph.schema);

        ctx.save()
        /* Fill in the background solid first, or the line to the
         * node shows through it once it fades. */
        ctx.fillStyle = Style.background;
        if (icon) {
            const r = 0.3*this.root_node;
            graph.text_roff = r;
            ctx.strokeStyle = graph.online ? Style.circles : Style.offline;
            ctx.lineWidth = 4;
            ctx.translate(pos[0], pos[1]);
            this.circle(0, 0, r);
            ctx.globalAlpha = this.alpha(graph, now);
            ctx.stroke();

            ctx.fillStyle = Style.text;
            const scale = r * icon.scale;
            ctx.scale(scale, scale);
            ctx.translate(...icon.offset);
            ctx.fill(icon.path);
        }
        else {
            graph.text_roff = graph.radius;
            const style = graph.is_cmd ? "CMD" : graph.online ? "circles" : "offline";
            this.circle(pos[0], pos[1], graph.radius);
            ctx.globalAlpha = this.alpha(graph, now);
            this.circle(pos[0], pos[1], graph.radius, style);
        }
        ctx.restore();
    }

    render_children (graph, now) {
        const ctx = this.ctx;

        for (const n of graph.children) {
            /* Nodes added since the last re-layout have no position yet. */
            if (!n.centre)
                continue;
            if (n.is_cmd) 
                ctx.strokeStyle = Style.CMD;
            else 
                ctx.strokeStyle = Style.circles;
            ctx.save();
            ctx.globalAlpha = this.alpha(n, now);
            ctx.beginPath();
            ctx.moveTo(...graph.centre);
            ctx.lineTo(...n.centre);
            ctx.stroke();
            ctx.restore();
            this.render_nodes(n, now);
        }
    }

    render_too_many (graph, now) {
        const ctx = this.ctx;

        ctx.save()
        ctx.globalAlpha = this.alpha(graph, now);
        ctx.beginPath();
        ctx.moveTo(...graph.centre);
        ctx.lineTo(...graph.overflow.centre);
        ctx.strokeStyle = Style.circles;
        ctx.stroke();
        ctx.globalAlpha = 1;
        ctx.lineWidth = 3 * this.line_width;

        const [x, y] = graph.overflow.centre;
        const r = 0.35*this.root_node;
        ctx.strokeStyle = Style.background;
        ctx.fillStyle = Style.background;
        this.circle(x, y, r, null, false);

        const th = TURN / graph.too_many;
        for (let i = 0; i < graph.too_many; i++) {
            const kid = graph.children[i];
            if (!kid) continue;
            ctx.strokeStyle = kid.online ? Style.circles : Style.offline;
            ctx.globalAlpha = this.alpha(kid, now);
            const [st, en] = [th*i, th*(i + 1)];
            ctx.beginPath();
            ctx.arc(x, y, r, st, en, false);
            ctx.stroke();
        }

        ctx.restore();
    }

    render_text (graph, now) {
        const ctx = this.ctx;

        if (graph.label) {
            const [offset, angle] = graph.label;
            const print = (fill, size, centre, offset, text) => { 
                ctx.save();
                ctx.font = `${size}px ${Style.font}`;
                ctx.fillStyle = fill;
                ctx.globalAlpha = this.alpha(graph, now);
                ctx.translate(centre[0], centre[1]);
                //ctx.rotate(-0.5);
                if (offset) {
                    ctx.translate(...offset);
                }
                else {
                    const tsz = ctx.measureText(text);
                    ctx.translate(-(tsz.width / 2), (tsz.actualBoundingBoxAscent / 2));
                }
                ctx.fillText(text, 0, 0);
                ctx.restore();
            };

            const radius = graph.text_roff;
            print(Style.text, this.text_height, 
                graph.centre, [-offset, -radius - 2],
                graph.name);
			
            if (graph.too_many) {
                print(Style.text, (0.4*this.root_node),
                    graph.overflow.centre, null,
                    graph.too_many);
            }
        }

        if (graph.children && !graph.too_many) {
            for (const n of graph.children)
                this.render_text(n, now);
        }
    }
    
    run () {
        this.reset_graph();
        this.active = new Set();

        this.stopped = false;
        this.frame = window.requestAnimationFrame(this.render);

        return this;
    }

    /* Stops at once: a hidden tab runs no animation frames, so
     * waiting for the next one could wait for ever. */
    stop () {
        this.stopped = true;
        window.cancelAnimationFrame(this.frame);
        clearTimeout(this.reset_timer);
        this.observer.disconnect();
    }

    resize () {
        /* Draw at the screen's own resolution. */
        const dpr = window.devicePixelRatio || 1;
        this.canvas.width = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
        this.canvas.height = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
        this.ctx = this.canvas.getContext("2d");

        const margin = 10;
        this.width = this.canvas.width;
        this.height = this.canvas.height;
        this.radius = Math.min(this.width, this.height) / 2 - margin;
        this.xscale = (this.width - 2*margin) / (this.height - 2*margin);
        this.root_node = this.radius / 9;
        this.packet_size = this.radius / 90;
        this.line_width = this.radius / 600;
        this.text_height = this.height / 90;
        this.reset_graph();
    }

    reset_graph () {
        this.leaves = [];
        this.paths = new Map();
        this.count_leaves(this.graph, 0);

        const segment = TURN / this.graph.leaves;
        const ring = this.radius * 0.8 / this.graph.maxdepth;
        this.pick_centres(this.graph, 0, 0, segment, ring);

        const queued = this.queued ?? [];
        this.queued = [];
        for (const args of queued)
            this.make_active(...args);
    }

    /* A full re-layout per graph change is too expensive when a BIRTH
     * storm adds many nodes at once; coalesce the requests instead. */
    reset_soon () {
        if (this.reset_timer) return;
        this.reset_timer = setTimeout(() => {
            this.reset_timer = null;
            this.reset_graph();
        }, RESET_DELAY);
    }

    make_active (path, style, stopping) {
        let node = this.paths.get(path);
        if (!node) {
            /* A new node has no position until the pending re-layout
             * runs. Hold its packet until then, or a one-off message
             * such as a rebirth request is never shown. */
            if (this.reset_timer)
                this.queued.push([path, style, stopping]);
            return;
        }
        if (node.parent.too_many) {
            node = node.parent.overflow;
        }
        this.active.add(new Packet(this, node, style, stopping));
    }

    render (time) {
        if (this.stopped) return;

        const ctx = this.ctx;
        const now = Date.now();

        ctx.reset();
        ctx.save();
        ctx.fillStyle = Style.background;;
        ctx.fillRect(0, 0, this.width, this.height);

        ctx.fillStyle = Style.circles;
        ctx.strokeStyle = Style.lines;
        ctx.lineWidth = this.line_width;
        ctx.translate(this.width/2, this.height/2);

        this.render_nodes(this.graph, now);
        this.render_text(this.graph, now);

        for (const [_, p] of this.active.entries()) {
            if (!p.render(time, this.circle))
                this.active.delete(p);
        }

        /*
        ctx.save();
        ctx.font = Style.font;
        ctx.fillStyle = Style.text;
        ctx.fillText(`${this.canvas.width}x${this.canvas.height}`, 0, 0);
        ctx.restore();
        */

        ctx.restore();

        this.frame = window.requestAnimationFrame(this.render);
    }
};
