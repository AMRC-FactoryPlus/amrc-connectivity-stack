/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

import type { ColumnDef } from '@tanstack/vue-table'
import { h } from 'vue'

import DataTableColumnHeader from '@/components/ui/data-table/DataTableColumnHeader.vue'

export interface SchemaRow {
    uuid: string,
    schemaUuid: string,
    name: string,
    version: number,
    origin: string,          // 'AMRC library' | 'Local'
    isLibrary: boolean,
    isDraft: boolean,
    usedBy: number,
    referencedBy: number,
    supersededBy: string | null,
    derivedFrom: string | null,
}

const badge = (text: string, classes: string) =>
    h('span', {
        class: 'ml-2.5 inline-flex items-center rounded-md px-2 py-0.5 text-xs '
            + 'font-normal whitespace-nowrap ' + classes,
    }, text)

const draftBadge = () =>
    h('span', {
        class: 'ml-2.5 inline-flex items-center gap-1.5 rounded-md border border-dashed '
            + 'border-border px-2 py-0.5 text-xs font-normal whitespace-nowrap',
    }, [h('i', { class: 'fa-solid fa-pen text-[8px]' }), 'Draft'])

/* Left aligned, to sit under the column header. Grey is for absence,
 * not for small numbers. */
const count = (n: number, isDraft: boolean) =>
    h('div', { class: `font-medium ${n && !isDraft ? '' : 'text-muted-foreground'}` },
        isDraft ? '-' : String(n))

export const schemaColumns: ColumnDef<SchemaRow>[] = [
    {
        accessorKey: 'name',
        accessorFn: (row) => row.name,
        header: ({ column }) => h(DataTableColumnHeader, { column, title: 'Name' }),
        /* Name over version, the same stacked cell the other tables use
         * for name over UUID. The version has no column of its own; two
         * versions of one schema sort next to each other and the subline
         * says which is which. */
        cell: ({ row }) => h('div', { class: 'max-w-[500px] truncate' }, [
            h('div', { class: 'flex items-center' }, [
                h('span', { class: 'max-w-[500px] truncate font-medium' },
                    row.original.name),
                row.original.isDraft
                    ? draftBadge()
                    : row.original.supersededBy
                        ? badge('Superseded', 'bg-muted text-muted-foreground')
                        : null,
            ]),
            h('div', { class: 'max-w-[500px] truncate text-muted-foreground' },
                row.original.isDraft
                    ? 'Not published'
                    : `Version ${row.original.version}`),
        ]),
        filterFn: (row, id, value) => value.includes(row.getValue(id)),
    },
    {
        accessorKey: 'origin',
        accessorFn: (row) => row.origin,
        header: ({ column }) => h(DataTableColumnHeader, { column, title: 'Origin' }),
        cell: ({ row }) => h('div', { class: 'truncate font-medium' }, row.original.origin),
        filterFn: (row, id, value) => value.includes(row.getValue(id)),
    },
    {
        accessorKey: 'usedBy',
        accessorFn: (row) => row.usedBy,
        header: ({ column }) => h(DataTableColumnHeader, { column, title: 'Devices' }),
        cell: ({ row }) => count(row.original.usedBy, row.original.isDraft),
    },
    {
        accessorKey: 'referencedBy',
        accessorFn: (row) => row.referencedBy,
        header: ({ column }) => h(DataTableColumnHeader, { column, title: 'Used by' }),
        cell: ({ row }) => count(row.original.referencedBy, row.original.isDraft),
    },
]
