/*
 * Copyright (c) University of Sheffield AMRC 2025.
 */

import type {ColumnDef} from '@tanstack/vue-table'
import {h} from 'vue'

import DataTableColumnHeader from '@/components/ui/data-table/DataTableColumnHeader.vue'
import RebirthButton from '@/components/EdgeManager/RebirthButton.vue'
import MoveHostButton from '@/components/EdgeManager/Nodes/MoveHostButton.vue'
import StaleHostPill from '@/components/EdgeManager/Nodes/StaleHostPill.vue'

export interface Host {
    uuid: string,
    name: string,
    deployment: {
        chart: string,
        cluster: string,
        hostname: string,
        name: string,
        createdAt: string,
    }
}

export const nodeColumns: ColumnDef<Host>[] = [
    {
        accessorKey: 'name',
        accessorFn: (row) => row.name,
        header: ({column}) => h(DataTableColumnHeader, {
            column,
            title: 'Name'
        }),

        cell: ({row}) => {
            return h('div', {class: 'max-w-[500px] truncate'}, [
                h('div', {class: 'max-w-[500px] truncate font-medium'}, row.getValue('name')),
                h('div', {class: 'max-w-[500px] truncate text-muted-foreground'}, row.original.uuid)
            ])
        },
        filterFn: (row, id, value) => {
            return value.includes(row.getValue(id))
        },
    },
    {
        accessorKey: 'hostname',
        accessorFn: (row) => row.deployment.hostname,
        header: ({column}) => h(DataTableColumnHeader, {
            column,
            title: 'Host'
        }),

        cell: ({row}) => {
            const hostname = row.getValue('hostname') as string
            const floating = hostname == null || hostname === 'Floating'
            return h('div', {class: 'flex items-center gap-2 max-w-[500px]'}, [
                h('div', {class: `truncate font-mono ${floating ? 'text-muted-foreground' : ''}`}, hostname ?? "Floating"),
                row.original._hostStale ? h(StaleHostPill, {tooltip: true}) : null,
            ])
        },
        filterFn: (row, id, value) => {
            return value.includes(row.getValue(id))
        },
    },
    {
        id: 'actions',
        header: () => null,
        cell: ({row}) => {
            const addr = row.original.sparkplugAddress
            return h('div', {class: 'flex items-center justify-end gap-1.5'}, [
                h(MoveHostButton, {
                    uuid: row.original.uuid,
                    name: row.original.name,
                    kind: 'node',
                    deployment: row.original.deployment,
                }),
                addr
                    ? h(RebirthButton, {
                        address: `${addr.group_id}/${addr.node_id}`,
                        name: row.original.name,
                        canRebirth: row.original._canRebirth ?? false,
                    })
                    : null,
            ])
        },
        enableSorting: false,
        enableHiding: false,
    }
]
