import { cva } from "class-variance-authority";

export { default as Badge } from "./Badge.vue";

export const badgeVariants = cva(
  "inline-flex rounded items-center border border-slate-200 px-2.5 py-0.5 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-slate-950 focus:ring-offset-2 dark:border-graphite-800 dark:focus:ring-graphite-300",
  {
    variants: {
      variant: {
        default:
          "border-transparent bg-slate-900 text-slate-50 hover:bg-slate-900/80 dark:bg-graphite-50 dark:text-graphite-900 dark:hover:bg-graphite-50/80",
        secondary:
          "border-transparent bg-slate-100 text-slate-900 hover:bg-slate-100/80 dark:bg-graphite-800 dark:text-graphite-50 dark:hover:bg-graphite-800/80",
        destructive:
          "border-transparent bg-red-500 text-slate-50 hover:bg-red-500/80 dark:bg-red-900 dark:text-graphite-50 dark:hover:bg-red-900/80",
        outline: "text-slate-950 dark:text-graphite-50",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
);
