/*
 * ACS Edge Agent
 * Edge Agent demo: tests on the Cell 4 plant model
 * Copyright 2026 University of Sheffield
 */

import {
    BATCH_MS, CYCLE_MS, METER_MS, ORIGIN, PlantEvent, RIPPLE_RAD,
    batch_s, cnc, cycle_s, energy_wh, hall_air, hall_climate, j6_ripple,
    joints_smooth, m1_sensors, meter_sample, oven, plc, power_w, robot,
    stream_sample,
} from "./model";

/* A batch start some way after ORIGIN, so a window is also whole
 * cycles. */
const T0 = ORIGIN + 3 * 24 * 3600_000 + 17 * BATCH_MS;

function seconds (from: number, to: number, step = 1000) {
    const out: number[] = [];
    for (let t = from; t < to; t += step) out.push(t);
    return out;
}

function rising (values: boolean[]) {
    let n = 0;
    for (let i = 1; i < values.length; i++)
        if (values[i] && !values[i - 1]) n++;
    return n;
}

describe("cycle alignment", () => {
    test("cycles and batches start on epoch multiples", () => {
        expect(ORIGIN % BATCH_MS).toBe(0);
        expect(cycle_s(T0)).toBe(0);
        expect(batch_s(T0)).toBe(0);
        expect(cycle_s(T0 + 90_500)).toBe(90.5);
        expect(batch_s(T0 + BATCH_MS + 1000)).toBe(1);
    });

    test("M1 cuts from 0 to 90 s and is idle to 120 s", () => {
        for (const t of seconds(T0, T0 + CYCLE_MS)) {
            const u = cycle_s(t);
            expect(cnc(t).mode).toBe(u < 90 ? 20 : 10);
        }
        expect(cnc(T0 + 1000).rpm).toBe(4000);
        expect(cnc(T0 + 2000).rpm).toBe(8000);
        expect(cnc(T0 + 95_000).rpm).toBe(0);
    });

    test("one part a cycle at 90 s, with a 2 s Cycle_Complete pulse", () => {
        const before = cnc(T0 + 89_999).parts;
        expect(cnc(T0 + 90_000).parts).toBe(before + 1);
        expect(cnc(T0 + 90_000 + CYCLE_MS).parts).toBe(before + 2);
        expect(cnc(T0 + 89_000).cycle_complete).toBe(false);
        expect(cnc(T0 + 90_000).cycle_complete).toBe(true);
        expect(cnc(T0 + 91_999).cycle_complete).toBe(true);
        expect(cnc(T0 + 92_000).cycle_complete).toBe(false);
    });

    test("the load at a part change is a cutting load", () => {
        for (let k = 0; k < 20; k++) {
            const load = cnc(T0 + k * CYCLE_MS + 90_000).load;
            expect(load).toBeGreaterThanOrEqual(40);
            expect(load).toBeLessThanOrEqual(70);
        }
        expect(cnc(T0 + 100_000).load).toBe(0);
    });

    test("parts never step backwards", () => {
        let last = -Infinity;
        for (const t of seconds(T0, T0 + 2 * BATCH_MS)) {
            const p = cnc(t).parts;
            expect(p).toBeGreaterThanOrEqual(last);
            last = p;
        }
    });

    test("the robot moves from 92 to 118 s and its gripper closes twice", () => {
        const running = seconds(T0, T0 + CYCLE_MS)
            .filter(t => robot(t).status & 1).map(cycle_s);
        expect(running[0]).toBe(92);
        expect(running.at(-1)).toBe(117);
        expect(running.length).toBe(26);
        expect(robot(T0).status).toBe(0x0302);
        expect(robot(T0 + 100_000).status).toBe(0x0303);
        const grip = seconds(T0, T0 + CYCLE_MS).map(t => robot(t).gripper);
        expect(rising(grip)).toBe(2);
    });

    test("every joint changes on every second of the move, and rests otherwise", () => {
        for (const t of seconds(T0 + 93_000, T0 + 119_000)) {
            const a = joints_smooth(t - 1000), b = joints_smooth(t);
            for (let n = 0; n < 6; n++) expect(b[n]).not.toBe(a[n]);
        }
        expect(joints_smooth(T0 + 10_000)).toEqual(joints_smooth(T0 + 80_000));
        for (const t of seconds(T0, T0 + CYCLE_MS, 250))
            for (const q of joints_smooth(t))
                expect(Math.abs(q)).toBeLessThanOrEqual(2.8);
    });

    test("the stack light is green while cutting and amber when idle", () => {
        expect(plc(T0 + 10_000).stack).toBe(1);
        expect(plc(T0 + 100_000).stack).toBe(2);
    });
});

describe("oven batch", () => {
    test("heats, soaks, cools and opens its door", () => {
        const at = (s: number) => oven(T0 + s * 1000);
        expect(at(0).zones[1]).toBeCloseTo(25, 0);
        expect(at(0).state_code).toBe(1);
        expect(at(300).state_code).toBe(2);
        expect(at(480).state_code).toBe(3);
        expect(at(560).state_code).toBe(0);
        expect(at(539).door_open).toBe(false);
        expect(at(540).door_open).toBe(true);
        for (let s = 180; s < 420; s++) {
            const z = at(s).zones;
            expect(Math.abs(z[1] - 180)).toBeLessThanOrEqual(1.7);
            expect(z[1] - z[0]).toBeCloseTo(2, 0);
            expect(z[2] - z[1]).toBeCloseTo(2, 0);
        }
        expect(at(539).zones[1]).toBeCloseTo(60, 0);
    });

    test("PM2.5 spikes for the 60 s after the door opens", () => {
        for (let s = 0; s < 600; s += 5) {
            const pm = hall_air(T0 + s * 1000).pm2_5;
            if (s >= 540) expect(pm).toBeGreaterThan(35);
            else {
                expect(pm).toBeGreaterThanOrEqual(6);
                expect(pm).toBeLessThanOrEqual(12);
            }
        }
    });

    test("hall climate stays in its ranges", () => {
        for (const t of seconds(T0, T0 + 4 * 3600_000, 60_000)) {
            const c = hall_climate(t);
            expect(c.temp_c).toBeGreaterThanOrEqual(19);
            expect(c.temp_c).toBeLessThanOrEqual(23);
            expect(c.rh_pct).toBeGreaterThanOrEqual(40);
            expect(c.rh_pct).toBeLessThanOrEqual(55);
            const a = hall_air(t);
            expect(a.co2_ppm).toBeGreaterThanOrEqual(450);
            expect(a.co2_ppm).toBeLessThanOrEqual(700);
        }
    });
});

describe("Parts_10min", () => {
    test("5 rising edges in every 600 s window, at 90, 210, 330, 450 and 570 s", () => {
        for (let w = 0; w < 12; w++) {
            const from = T0 + w * BATCH_MS;
            const ts = seconds(from, from + BATCH_MS);
            const pulses = ts.map(t => cnc(t).cycle_complete);
            expect(rising([false, ...pulses])).toBe(5);
            const at = ts.filter((t, i) => pulses[i] && !pulses[i - 1])
                .map(t => (t - from) / 1000);
            expect(at).toEqual([90, 210, 330, 450, 570]);
        }
    });
});

describe("energy", () => {
    test("e_wh is the integral of p", () => {
        /* The midpoint rule at 10 ms, which never samples a step in
         * the power, from a few starting points. */
        for (const from of [T0, T0 + 85_000, T0 + 170_000 + 3 * CYCLE_MS]) {
            const to = from + 300_000;
            const h = 10;
            let sum = 0;
            for (let t = from; t < to; t += h)
                sum += power_w(t + h / 2) * h;
            const want = sum / 3_600_000;
            expect(energy_wh(to) - energy_wh(from)).toBeCloseTo(want, 2);
        }
    });

    test("e_wh rises steadily and p stays in range", () => {
        let last = energy_wh(T0 - METER_MS);
        for (const t of seconds(T0, T0 + 2 * BATCH_MS, METER_MS)) {
            const m = meter_sample(t);
            expect(m.timestamp).toBe(t);
            expect(m.e_wh).toBeGreaterThan(last);
            last = m.e_wh;
            expect(m.p_w).toBeGreaterThanOrEqual(1480);
            expect(m.p_w).toBeLessThanOrEqual(1500 + 7000 + 9000 + 1500 + 20);
            expect(m.pf).toBeGreaterThan(0.85);
            expect(m.pf).toBeLessThan(0.97);
        }
    });

    test("p follows the spindle, the heater and the robot", () => {
        /* Batch second 300 is soaking; cycle second 300 % 120 = 60 is cutting. */
        const soak_cut = power_w(T0 + 300_000);
        expect(soak_cut).toBeGreaterThan(1500 + 3000 + 4000 - 20);
        /* Batch 560 idle with door open; cycle 80 cutting. */
        const idle_heater = power_w(T0 + 560_000);
        expect(idle_heater).toBeLessThan(1500 + 7000 + 20);
        /* Batch 460, cycle 100: robot moving, spindle stopped, heater off. */
        expect(power_w(T0 + 460_000)).toBeCloseTo(1500 + 1500, -2);
    });
});

describe("J6 ripple", () => {
    test("is 0 on whole seconds and about 0.1 rad peak to peak on 50 ms steps", () => {
        for (const t of seconds(T0 + 92_000, T0 + 118_000))
            expect(j6_ripple(t)).toBeCloseTo(0, 12);
        const r = seconds(T0 + 92_000, T0 + 118_000, 50).map(j6_ripple);
        expect(Math.max(...r) - Math.min(...r)).toBeGreaterThanOrEqual(0.08);
        expect(Math.max(...r.map(Math.abs))).toBeLessThanOrEqual(RIPPLE_RAD);
        expect(j6_ripple(T0 + 50_050)).toBe(0);
    });

    test("the stream is the controller's curve plus the ripple", () => {
        for (const t of seconds(T0 + 92_000, T0 + 118_000, 50)) {
            const s = stream_sample(t);
            const c = robot(t);
            expect(s.q.slice(0, 5)).toEqual(c.joints.slice(0, 5));
            expect(s.q[5]).toBeCloseTo(c.joints[5] + j6_ripple(t), 12);
            expect(s.timestamp).toBe(t);
        }
        for (const t of seconds(T0 + 92_000, T0 + 118_000))
            expect(stream_sample(t).q).toEqual(robot(t).joints);
    });
});

describe("events", () => {
    test("cnc_alarm holds mode 40 and suppresses the pulse inside it", () => {
        const ev: PlantEvent[] = [{ event: "cnc_alarm", start: T0 + 80_000, end: T0 + 100_000 }];
        expect(cnc(T0 + 79_000, ev).mode).toBe(20);
        expect(cnc(T0 + 80_000, ev).mode).toBe(40);
        expect(cnc(T0 + 99_000, ev).mode).toBe(40);
        expect(cnc(T0 + 100_000, ev).mode).toBe(10);
        expect(cnc(T0 + 90_000, ev).cycle_complete).toBe(false);
        expect(cnc(T0 + 90_000, ev).parts).toBe(cnc(T0 + 89_000, ev).parts);
        expect(cnc(T0 + 90_000 + CYCLE_MS, ev).parts).toBe(cnc(T0 + 90_000 + CYCLE_MS).parts - 1);
        expect(cnc(T0 + 90_000 + CYCLE_MS, ev).cycle_complete).toBe(true);
        expect(m1_sensors(T0 + 85_000, ev).vib_rms).toBeCloseTo(5.5, 0);
        expect(plc(T0 + 85_000, ev).stack).toBe(4);
        expect(plc(T0 + 100_000, ev).stack).toBe(2);
        const pulses = seconds(T0, T0 + BATCH_MS).map(t => cnc(t, ev).cycle_complete);
        expect(rising([false, ...pulses])).toBe(4);
    });

    test("an alarm that misses the pulse leaves it alone", () => {
        const ev: PlantEvent[] = [{ event: "cnc_alarm", start: T0 + 10_000, end: T0 + 30_000 }];
        expect(cnc(T0 + 90_000, ev).cycle_complete).toBe(true);
        expect(cnc(T0 + 90_000, ev).parts).toBe(cnc(T0 + 90_000).parts);
    });

    test("estop halts the robot, sets its fault bit and turns the stack red", () => {
        const ev: PlantEvent[] = [{ event: "estop", start: T0 + 100_000, end: T0 + 105_000 }];
        const held = robot(T0 + 100_000, ev);
        const later = robot(T0 + 104_000, ev);
        expect(later.joints).toEqual(joints_smooth(T0 + 100_000));
        expect(later.joints).toEqual(held.joints);
        expect(later.status & 1).toBe(0);
        expect(later.status & 8).toBe(8);
        expect(later.tcp_speed).toBe(0);
        expect(stream_sample(T0 + 104_050, ev).q).toEqual(held.joints);
        expect(plc(T0 + 104_000, ev)).toMatchObject({ estop_ok: false, stack: 4 });
        expect(robot(T0 + 105_000, ev).status & 1).toBe(1);
        expect(robot(T0 + 105_000, ev).status & 8).toBe(0);
    });

    test("guard_open opens the guard only", () => {
        const ev: PlantEvent[] = [{ event: "guard_open", start: T0, end: T0 + 10_000 }];
        expect(plc(T0 + 5000, ev)).toEqual({ ...plc(T0 + 5000), guard_closed: false });
        expect(plc(T0 + 10_000, ev).guard_closed).toBe(true);
    });

    test("oven_fault gives code 9 and leaves the zones alone", () => {
        const ev: PlantEvent[] = [{ event: "oven_fault", start: T0, end: T0 + 30_000 }];
        expect(oven(T0 + 20_000, ev).state_code).toBe(9);
        expect(oven(T0 + 20_000, ev).zones).toEqual(oven(T0 + 20_000).zones);
        expect(oven(T0 + 30_000, ev).state_code).toBe(1);
    });
});
