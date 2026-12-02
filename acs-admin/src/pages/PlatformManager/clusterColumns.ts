/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

import type {ColumnDef} from '@tanstack/vue-table'
import {h} from 'vue'
import {RouterLink} from 'vue-router'

import DataTableColumnHeader from '@/components/ui/data-table/DataTableColumnHeader.vue'
import PlatformStatus from '@/components/PlatformManager/PlatformStatus.vue'
import PathSegments from '@/components/PlatformManager/PathSegments.vue'
import {STATUS} from '@/lib/platform-manager/model.js'

/* One row of the All edge clusters table, as row_of() in
 * lib/platform-manager/model.js makes it. */
export interface ClusterRow {
    uuid: string,
    name: string,
    nodes: number,
    status: string,
    label: string,
    flux: string,
    k3s: string,
    stale: boolean,
    segments: string[],
    path: string,
    ring: string,
    mode: string,
    window: string,
    rank: number,
}

const header = (title: string) => ({column}: any) =>
    h(DataTableColumnHeader, {column, title})

const lastKnown = (value: string, stale: boolean) =>
    h('div', {class: 'whitespace-nowrap'}, [
        value,
        stale ? h('span', {class: 'ml-1 text-slate-500'}, 'last known') : null,
    ])

export const clusterColumns: ColumnDef<ClusterRow>[] = [
    {
        accessorKey: 'name',
        header: header('Cluster'),
        cell: ({row}) => {
            const r = row.original
            return h('div', {class: 'min-w-0'}, [
                h(RouterLink, {
                    to: {name: 'Cluster', params: {clusteruuid: r.uuid}, query: {tab: 'platform'}},
                    class: 'font-medium break-words hover:underline',
                    onClick: (e: Event) => e.stopPropagation(),
                }, () => r.name),
                h('div', {class: 'text-slate-500 text-xs'},
                    `${r.nodes} node${r.nodes === 1 ? '' : 's'}`),
            ])
        },
    },
    {
        accessorKey: 'rank',
        header: header('Status'),
        cell: ({row}) => h(PlatformStatus, {
            view: {key: row.original.status, ...(STATUS as any)[row.original.status]},
        }),
    },
    {
        accessorKey: 'flux',
        header: header('Flux'),
        cell: ({row}) => lastKnown(row.original.flux, row.original.stale),
    },
    {
        accessorKey: 'k3s',
        header: header('k3s'),
        cell: ({row}) => lastKnown(row.original.k3s, row.original.stale),
    },
    {
        accessorKey: 'path',
        header: header('Path to the pin'),
        enableSorting: false,
        cell: ({row}) => h(PathSegments, {segments: row.original.segments, text: row.original.path}),
    },
    {
        accessorKey: 'ring',
        header: header('Ring'),
    },
    {
        accessorKey: 'mode',
        header: header('Mode'),
        cell: ({row}) => h('div', {class: 'whitespace-nowrap'}, row.original.mode),
    },
    {
        accessorKey: 'window',
        header: header('Window'),
        cell: ({row}) => h('div', {class: 'whitespace-nowrap'}, row.original.window),
    },
]
