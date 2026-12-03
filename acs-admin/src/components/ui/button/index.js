/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

import { cva } from 'class-variance-authority'

export { default as Button } from "./Button.vue";

export const buttonVariants = cva(
  "inline-flex items-center justify-center whitespace-nowrap rounded-md text-sm font-medium ring-offset-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-950 focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 dark:ring-offset-graphite-950 dark:focus-visible:ring-graphite-300",
  {
    variants: {
      variant: {
        default:
          "bg-slate-900 text-slate-50 hover:bg-slate-900/90 dark:bg-graphite-50 dark:text-graphite-900 dark:hover:bg-graphite-50/90",
        destructive:
          "bg-red-500 text-white hover:bg-red-500/90 dark:bg-red-900 dark:text-white dark:hover:bg-red-900/90",
        outline: "ring-1 ring-slate-200 bg-white hover:bg-slate-100 hover:text-slate-900 dark:ring-graphite-800 dark:bg-graphite-950 dark:text-graphite-100 dark:hover:bg-graphite-800 dark:hover:text-graphite-50",
        destructiveOutline:
          "border border-red-500 bg-white text-red-600 hover:bg-red-500 hover:text-white dark:border-red-900 dark:bg-graphite-950 dark:text-red-400 dark:hover:bg-red-900 dark:hover:text-white",
        destructiveGhost:
          "text-red-500 hover:bg-red-500 hover:text-white",
        secondary:
          "bg-slate-100 text-slate-900 hover:bg-slate-100/80 dark:bg-graphite-800 dark:text-graphite-50 dark:hover:bg-graphite-800/80",
        ghost: "hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-graphite-800 dark:hover:text-graphite-50",
        link: "text-slate-900 underline-offset-4 hover:underline dark:text-graphite-50",
      },
      size: {
        plain: "",
        default: "h-10 px-4 py-2",
        xs: "h-8 rounded-md px-3",
        sm: "h-9 rounded-md px-3",
        lg: "h-11 rounded-md px-8",
        icon: "h-10 w-10",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
);
