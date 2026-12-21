import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";

import { cn } from "~/lib/utils";

const cardVariants = cva(
  "relative rounded-xl border text-card-foreground [button&,a&]:cursor-pointer [button&]:text-left",
  {
    defaultVariants: {
      variant: "default",
      padding: "none",
      interactive: false,
    },
    compoundVariants: [
      {
        variant: "default",
        interactive: true,
        className:
          "transition-[border-color,background-color] hover:border-input hover:bg-accent/25 dark:hover:bg-accent/35",
      },
      {
        variant: "subtle",
        interactive: true,
        className:
          "transition-[border-color,background-color] hover:border-input hover:bg-muted/75 dark:hover:bg-card/85",
      },
      {
        variant: "ghost",
        interactive: true,
        className:
          "transition-[border-color,background-color] hover:border-border/75 hover:bg-accent/45",
      },
    ],
    variants: {
      variant: {
        default:
          "border-border bg-card not-dark:bg-clip-padding shadow-xs/5 before:pointer-events-none before:absolute before:inset-0 before:rounded-[calc(var(--radius-xl)-1px)] before:shadow-[0_1px_--theme(--color-black/4%)] dark:before:shadow-[0_-1px_--theme(--color-white/4%)]",
        subtle: "border-border/80 bg-muted/45 dark:bg-card/60",
        ghost: "border-transparent bg-transparent",
      },
      padding: {
        none: "",
        sm: "px-3 py-2.5",
        default: "px-3.5 py-3",
        lg: "p-4",
      },
      interactive: {
        true: "outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        false: "",
      },
    },
  },
);

type CardVariant = NonNullable<VariantProps<typeof cardVariants>["variant"]>;
type CardPadding = NonNullable<VariantProps<typeof cardVariants>["padding"]>;

interface CardProps extends useRender.ComponentProps<"div">, VariantProps<typeof cardVariants> {}

function Card({ className, variant, padding, interactive, render, ...props }: CardProps) {
  const defaultProps = {
    className: cn(cardVariants({ className, variant, padding, interactive })),
    "data-slot": "card",
    "data-variant": variant ?? "default",
  };

  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(defaultProps, props),
    render,
  });
}

function CardHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "grid auto-rows-min grid-rows-[auto_auto] items-start gap-1 px-3.5 pt-3.5 has-data-[slot=card-action]:grid-cols-[minmax(0,1fr)_auto]",
        className,
      )}
      data-slot="card-header"
      {...props}
    />
  );
}

function CardTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn("text-sm font-medium text-foreground", className)}
      data-slot="card-title"
      {...props}
    />
  );
}

function CardDescription({ className, ...props }: React.ComponentProps<"p">) {
  return (
    <p
      className={cn("text-xs text-muted-foreground", className)}
      data-slot="card-description"
      {...props}
    />
  );
}

function CardAction({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn("col-start-2 row-span-2 row-start-1 self-start justify-self-end", className)}
      data-slot="card-action"
      {...props}
    />
  );
}

function CardPanel({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("px-3.5 py-3", className)} data-slot="card-panel" {...props} />;
}

function CardFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn("flex items-center gap-2 px-3.5 pb-3.5", className)}
      data-slot="card-footer"
      {...props}
    />
  );
}

export {
  Card,
  CardAction,
  CardDescription,
  CardFooter,
  CardHeader,
  CardPanel,
  CardTitle,
  cardVariants,
  type CardPadding,
  type CardProps,
  type CardVariant,
};
