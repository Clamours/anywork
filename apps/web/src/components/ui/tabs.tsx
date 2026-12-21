import { Tabs as TabsPrimitive } from "@base-ui/react/tabs";
import { cva, type VariantProps } from "class-variance-authority";
import * as React from "react";

import { cn } from "~/lib/utils";

const tabsListVariants = cva("relative z-0 inline-flex w-fit items-center text-muted-foreground", {
  defaultVariants: {
    variant: "default",
    size: "default",
  },
  variants: {
    variant: {
      default:
        "justify-center gap-0.5 rounded-[var(--control-radius)] bg-muted p-0.5 ring-1 ring-inset ring-border/60",
      underline: "gap-5",
    },
    size: {
      default: "",
      sm: "",
    },
  },
});

const tabsTabVariants = cva(
  "relative inline-flex shrink-0 cursor-pointer select-none items-center justify-center gap-1.5 whitespace-nowrap font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-64 data-active:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5",
  {
    defaultVariants: {
      variant: "default",
      size: "default",
    },
    compoundVariants: [
      {
        variant: "default",
        size: "default",
        className: "h-7 rounded-[calc(var(--control-radius)-2px)] px-2.5 text-xs",
      },
      {
        variant: "default",
        size: "sm",
        className: "h-6.5 rounded-[calc(var(--control-radius)-2px)] px-2.5 text-xs",
      },
      {
        variant: "underline",
        size: "default",
        className: "rounded-sm pt-1 pb-2.5 text-sm",
      },
      {
        variant: "underline",
        size: "sm",
        className: "rounded-sm pt-0.5 pb-2 text-xs",
      },
    ],
    variants: {
      variant: {
        default: "",
        underline: "",
      },
      size: {
        default: "",
        sm: "",
      },
    },
  },
);

const tabsIndicatorVariants = cva(
  "pointer-events-none absolute left-0 transition-[width,translate] duration-200 ease-out",
  {
    defaultVariants: {
      variant: "default",
    },
    variants: {
      variant: {
        default:
          "top-0 -z-1 h-(--active-tab-height) w-(--active-tab-width) translate-x-(--active-tab-left) translate-y-(--active-tab-top) rounded-[calc(var(--control-radius)-2px)] border border-border/70 bg-popover not-dark:bg-clip-padding shadow-xs/5 before:pointer-events-none before:absolute before:inset-0 before:rounded-[calc(var(--control-radius)-3px)] before:shadow-[0_1px_--theme(--color-black/4%)] dark:border-border/60 dark:bg-accent dark:before:shadow-[0_-1px_--theme(--color-white/6%)]",
        underline:
          "bottom-0 h-0.5 w-(--active-tab-width) translate-x-(--active-tab-left) rounded-full bg-foreground",
      },
    },
  },
);

type TabsVariant = NonNullable<VariantProps<typeof tabsListVariants>["variant"]>;
type TabsSize = NonNullable<VariantProps<typeof tabsListVariants>["size"]>;

const TabsListContext = React.createContext<{
  readonly variant: TabsVariant;
  readonly size: TabsSize;
}>({
  variant: "default",
  size: "default",
});

const tabsRootVariants = cva("flex flex-col data-[orientation=vertical]:flex-row", {
  defaultVariants: {
    spacing: "default",
  },
  variants: {
    spacing: {
      default: "gap-2",
      lg: "gap-6",
    },
  },
});

function Tabs({
  className,
  spacing = "default",
  ...props
}: TabsPrimitive.Root.Props & VariantProps<typeof tabsRootVariants>) {
  return (
    <TabsPrimitive.Root
      className={cn(tabsRootVariants({ spacing }), className)}
      data-slot="tabs"
      {...props}
    />
  );
}

function TabsList({
  className,
  variant = "default",
  size = "default",
  divider,
  children,
  ...props
}: TabsPrimitive.List.Props &
  VariantProps<typeof tabsListVariants> & {
    readonly divider?: boolean;
  }) {
  const resolvedVariant: TabsVariant = variant ?? "default";
  const resolvedSize: TabsSize = size ?? "default";
  const showDivider = divider ?? resolvedVariant === "underline";
  const contextValue = { variant: resolvedVariant, size: resolvedSize };

  return (
    <TabsPrimitive.List
      className={cn(
        tabsListVariants({ variant: resolvedVariant, size: resolvedSize }),
        showDivider && "border-b border-border/70",
        className,
      )}
      data-size={resolvedSize}
      data-slot="tabs-list"
      data-variant={resolvedVariant}
      {...props}
    >
      <TabsListContext value={contextValue}>
        {children}
        <TabsPrimitive.Indicator
          className={tabsIndicatorVariants({ variant: resolvedVariant })}
          data-slot="tabs-indicator"
        />
      </TabsListContext>
    </TabsPrimitive.List>
  );
}

function TabsTab({
  className,
  variant,
  size,
  ...props
}: TabsPrimitive.Tab.Props & VariantProps<typeof tabsTabVariants>) {
  const context = React.use(TabsListContext);
  const resolvedVariant = variant ?? context.variant;
  const resolvedSize = size ?? context.size;

  return (
    <TabsPrimitive.Tab
      className={cn(tabsTabVariants({ variant: resolvedVariant, size: resolvedSize }), className)}
      data-size={resolvedSize}
      data-slot="tabs-tab"
      data-variant={resolvedVariant}
      {...props}
    />
  );
}

function TabsPanel({ className, ...props }: TabsPrimitive.Panel.Props) {
  return (
    <TabsPrimitive.Panel
      className={cn("flex-1 outline-none", className)}
      data-slot="tabs-panel"
      {...props}
    />
  );
}

export {
  Tabs,
  TabsList,
  TabsPanel,
  TabsTab,
  tabsIndicatorVariants,
  tabsListVariants,
  tabsTabVariants,
  type TabsSize,
  type TabsVariant,
};
