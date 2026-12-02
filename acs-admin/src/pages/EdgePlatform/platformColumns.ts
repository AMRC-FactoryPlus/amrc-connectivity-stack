/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

import type {ColumnDef} from '@tanstack/vue-table'
import {h} from 'vue'
import {RouterLink} from 'vue-router'

import DataTableColumnHeader from '@/components/ui/data-table/DataTableColumnHeader.vue'
import StatePill from '@/components/GatewayDepot/StatePill.vue'

/* One row of the estate table, as row_of() in lib/edge-platform.js
 * makes it. */
export interface PlatformRow {
    uuid: string,
    name: string,
    version: string | null,
    mixed: boolean,
    hosts: number,
    pin: string | null,
    target: string | null,
    state: string | null,
    label: string,
    tone: string,
    reason: string | null,
    follow: boolean,
    hold: boolean,
    ring: number,
    window: string,
}

const header = (title: string) => ({column}: any) =>
    h(DataTableColumnHeader, {column, title})

export const platformColumns: ColumnDef<PlatformRow>[] = [
    {
        accessorKey: 'name',
        header: header('Cluster'),
        cell: ({row}) => {
            const r = row.original
            return h('div', {class: 'min-w-0'}, [
                h(RouterLink, {
                    to: {name: 'Cluster', params: {clusteruuid: r.uuid}},
                    class: 'font-medium break-words hover:underline',
                    onClick: (e: Event) => e.stopPropagation(),
                }, () => r.name),
                h('div', {class: 'text-gray-400 text-xs'},
                    `${r.hosts} host${r.hosts === 1 ? '' : 's'}`),
            ])
        },
    },
    {
        accessorKey: 'version',
        header: header('k3s'),
        cell: ({row}) => {
            const r = row.original
            return h('div', {class: 'font-mono text-xs'}, [
                h('div', r.version ?? '-'),
                r.mixed ? h('div', {class: 'font-sans text-gray-400'}, 'oldest host') : null,
                r.target ? h('div', {class: 'font-sans text-gray-500'}, `to ${r.target}`) : null,
            ])
        },
    },
    {
        accessorKey: 'label',
        header: header('Upgrades'),
        cell: ({row}) => {
            const r = row.original
            return h('div', {class: 'flex flex-col items-start gap-1 max-w-[420px]'}, [
                h(StatePill, {label: r.label, tone: r.tone}),
                r.reason && r.state !== 'off' && r.state !== 'done'
                    ? h('div', {class: 'text-xs text-gray-600'}, r.reason) : null,
            ])
        },
    },
    {
        accessorKey: 'ring',
        header: header('Ring'),
        cell: ({row}) => {
            const r = row.original
            return h('div', {class: 'tabular-nums'},
                r.follow ? `${r.ring}${r.hold ? ', held' : ''}` : '-')
        },
    },
    {
        accessorKey: 'window',
        header: header('Window'),
        cell: ({row}) => h('div', {class: 'text-sm'},
            row.original.follow ? row.original.window : '-'),
    },
]
