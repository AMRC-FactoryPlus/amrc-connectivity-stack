/*
 * Copyright (c) University of Sheffield AMRC 2025.
 */

import type {ColumnDef} from '@tanstack/vue-table'
import {h} from 'vue'

import DataTableColumnHeader from '@/components/ui/data-table/DataTableColumnHeader.vue'
import {HOST_STATUS} from '@/lib/cluster-online.js'

export interface Host {
    arch: string,
    hostname: string,
    k8s_version: string,
    control_plane: boolean,
    os_version: string,
    ready: boolean,
    specialised: string,
    /* 'online', 'offline' or 'unknown', from host_status */
    status?: string,
}

export const hostColumns: ColumnDef<Host>[] = [
    {
        accessorKey: 'hostname',
        accessorFn: (row) => row.hostname,
        header: ({column}) => h(DataTableColumnHeader, {
            column,
            title: 'Hostname'
        }),
        cell: ({row}) => {
            return h('div', {class: 'max-w-[500px] truncate'}, [
                h('div', {class: 'max-w-[500px] truncate font-medium'}, row.getValue('hostname')),
                row.original.control_plane ? h('div', {class: 'max-w-[500px] truncate text-gray-400'}, "Control Plane") : null
            ])
        },
        filterFn: (row, id, value) => {
            return value.includes(row.getValue(id))
        },
    },
    {
        accessorKey: 'os_version',
        accessorFn: (row) => row.os_version,
        header: ({column}) => h(DataTableColumnHeader, {
            column,
            title: 'OS Version'
        }),

        cell: ({row}) => {
            return h('div', {class: 'max-w-[500px] truncate'}, row.getValue('os_version'))
        },
        filterFn: (row, id, value) => {
            return value.includes(row.getValue(id))
        },
    },
    {
        accessorKey: 'arch',
        accessorFn: (row) => row.arch,
        header: ({column}) => h(DataTableColumnHeader, {
            column,
            title: 'Architecture'
        }),
        cell: ({row}) => {
            return h('div', {class: 'max-w-[500px] truncate'}, row.getValue('arch'))
        },
        filterFn: (row, id, value) => {
            return value.includes(row.getValue(id))
        },
    },
    {
        accessorKey: 'k8s_version',
        accessorFn: (row) => row.k8s_version,
        header: ({column}) => h(DataTableColumnHeader, {
            column,
            title: 'k8s Version'
        }),
        cell: ({row}) => {
            return h('div', {class: 'max-w-[500px] truncate'}, row.getValue('k8s_version'))
        },
        filterFn: (row, id, value) => {
            return value.includes(row.getValue(id))
        },
    },
    {
        accessorKey: 'specialised',
        accessorFn: (row) => row.specialised,
        header: ({column}) => h(DataTableColumnHeader, {
            column,
            title: 'Taint'
        }),
        cell: ({row}) => {
            return h('div', {class: 'max-w-[500px] truncate'}, row.getValue('specialised'))
        },
        filterFn: (row, id, value) => {
            return value.includes(row.getValue(id))
        },
    },
    {
        accessorKey: 'status',
        accessorFn: (row) => row.status ?? (row.ready ? 'online' : 'offline'),
        header: ({column}) => h(DataTableColumnHeader, {
            column,
            title: 'Status'
        }),

        cell: ({row}) => {
            const status = HOST_STATUS[row.getValue('status') as string] ?? HOST_STATUS.unknown
            return h('div', {class: 'flex max-w-[500px] truncate'}, [
                h('div', {class: `max-w-[500px] truncate px-1.5 py-0.5 rounded-md text-sm font-bold uppercase tracking-wide text-white ${status.colour}`}, status.label),
            ])
        },
        filterFn: (row, id, value) => {
            return value.includes(row.getValue(id))
        },
    }]

/* The Platform tab's nodes: the host columns, with the pull test for
 * the next k3s step and each node's part in the step under way. The
 * rows come from node_rows() in lib/platform-manager/model.js. */
export interface PlatformHost extends Host {
    version: string | null,
    target: string | null,
    pull: { state: string, reason: string | null, checked: string | null },
    part: { label: string, tone: string, detail?: string | null } | null,
}

const PULL: Record<string, { label: string, icon: string, colour: string }> = {
    passed: {label: 'Passed', icon: 'circle-check', colour: 'text-green-600'},
    failed: {label: 'Failed', icon: 'triangle-exclamation', colour: 'text-red-500'},
    running: {label: 'Testing', icon: 'circle-notch fa-spin', colour: 'text-slate-700'},
    none: {label: 'Not tested', icon: 'circle-minus', colour: 'text-slate-400'},
}

const PART: Record<string, { icon: string, colour: string }> = {
    ok: {icon: 'circle-check', colour: 'text-green-600'},
    busy: {icon: 'circle-notch fa-spin', colour: 'text-slate-700'},
    bad: {icon: 'triangle-exclamation', colour: 'text-red-500'},
}

const iconLabel = (icon: string, colour: string, label: string) =>
    h('span', {class: 'inline-flex items-center gap-1.5 font-medium whitespace-nowrap'}, [
        h('i', {class: `fa-solid fa-fw fa-${icon} ${colour}`, 'aria-hidden': 'true'}),
        label,
    ])

export function platformHostColumns (target: string | null,
    when: (t: string) => string): ColumnDef<PlatformHost>[] {
    const [hostname] = hostColumns
    const status = hostColumns[hostColumns.length - 1]
    return [
        hostname as ColumnDef<PlatformHost>,
        {
            accessorKey: 'version',
            header: ({column}) => h(DataTableColumnHeader, {column, title: 'k3s version'}),
            cell: ({row}) => h('div', {class: 'whitespace-nowrap'}, [
                row.original.version ?? '-',
                row.original.target ? h('span', {class: 'ml-1 text-slate-500'}, `to ${row.original.target}`) : null,
            ]),
        },
        {
            id: 'pull',
            accessorFn: (row) => row.pull?.state,
            header: ({column}) => h(DataTableColumnHeader, {
                column, title: target ? `Pull test for k3s ${target}` : 'Pull test',
            }),
            cell: ({row}) => {
                const p = row.original.pull ?? {state: 'none', reason: null, checked: null}
                const v = PULL[p.state] ?? PULL.none
                return h('div', {class: 'max-w-[420px]'}, [
                    iconLabel(v.icon, v.colour, v.label),
                    p.checked && p.state !== 'none' ? h('div', {class: 'text-slate-500 text-xs'}, when(p.checked)) : null,
                    p.reason ? h('div', {class: 'font-mono text-xs text-slate-500 [overflow-wrap:anywhere]'}, p.reason) : null,
                ])
            },
        },
        {
            id: 'part',
            accessorFn: (row) => row.part?.label ?? '',
            header: ({column}) => h(DataTableColumnHeader, {column, title: 'This step'}),
            cell: ({row}) => {
                const part = row.original.part
                if (!part) return h('span', {class: 'text-slate-500'}, '-')
                const look = PART[part.tone]
                return h('div', [
                    look ? iconLabel(look.icon, look.colour, part.label)
                        : h('span', {class: 'text-slate-500'}, part.label),
                    part.detail ? h('div', {class: 'text-slate-500 text-xs'}, part.detail) : null,
                ])
            },
        },
        status as ColumnDef<PlatformHost>,
    ]
}
