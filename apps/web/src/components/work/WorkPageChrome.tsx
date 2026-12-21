import { ChevronDownIcon, SearchIcon, XIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { isElectron } from "../../env";
import { cn } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { SettingsGroup } from "../settings/SettingsGroup";
import { Button } from "../ui/button";
import { Card, type CardVariant } from "../ui/card";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { SidebarInset } from "../ui/sidebar";
import { WorkspacePageContainer, type WorkspacePageWidth } from "../WorkspacePageContainer";
import { WorkspacePageHeader } from "../WorkspacePageHeader";

export function WorkPageShell(props: {
  readonly label: string;
  readonly headerLeft?: ReactNode;
  readonly headerRight?: ReactNode;
  readonly headerBorder?: boolean;
  readonly hideHeader?: boolean;
  readonly width?: WorkspacePageWidth;
  readonly body?: "scroll" | "fill";
  readonly containerClassName?: string;
  readonly extra?: ReactNode;
  readonly children: ReactNode;
}) {
  const { body = "scroll", width = "wide", headerBorder = false, hideHeader = false } = props;
  const hasHeaderContent = Boolean(props.headerLeft || props.headerRight);
  const showHeader = !hideHeader && (isElectron || hasHeaderContent);
  return (
    <SidebarInset
      {...workspaceAreaProps("home", 1, props.label)}
      role="main"
      className="h-svh min-h-0 overflow-hidden overscroll-y-none md:h-dvh"
    >
      {props.extra}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        {showHeader ? (
          <WorkspacePageHeader
            electron={isElectron}
            className={cn("justify-between", headerBorder && "border-b border-border/50")}
          >
            <div className="flex min-w-0 items-center gap-2.5">{props.headerLeft}</div>
            {props.headerRight ? (
              <div className="flex shrink-0 items-center gap-1.5">{props.headerRight}</div>
            ) : null}
          </WorkspacePageHeader>
        ) : null}

        {body === "fill" ? (
          <div className="flex min-h-0 flex-1 overflow-hidden">{props.children}</div>
        ) : (
          <div className="topbar-scroll-fade scrollbar-gutter-both flex-1 overflow-y-auto">
            <WorkspacePageContainer width={width} className={props.containerClassName}>
              {props.children}
            </WorkspacePageContainer>
          </div>
        )}
      </div>
    </SidebarInset>
  );
}

/** Editorial page intro header matching Claude Cowork and ChatGPT Work top-level pages. */
export function WorkPageIntro(props: {
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly actions?: ReactNode;
  readonly className?: string;
}) {
  return (
    <div className={cn("flex flex-wrap items-start justify-between gap-4", props.className)}>
      <div className="min-w-0 space-y-1">
        <h1 className="text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
          {props.title}
        </h1>
        {props.description ? (
          <p className="max-w-2xl text-sm text-muted-foreground">{props.description}</p>
        ) : null}
      </div>
      {props.actions ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2">{props.actions}</div>
      ) : null}
    </div>
  );
}

export interface WorkBreadcrumbFilterOption {
  readonly value: string;
  readonly label: string;
}

/** Inline dropdown menu for space/assistant filtering on Work pages. */
export function WorkBreadcrumbFilter(props: {
  readonly value: string;
  readonly label: string;
  readonly ariaLabel: string;
  readonly options: ReadonlyArray<WorkBreadcrumbFilterOption>;
  readonly separateFirst?: boolean;
  readonly onValueChange: (value: string) => void;
}) {
  return (
    <Menu>
      <MenuTrigger
        aria-label={`${props.ariaLabel}: ${props.label}`}
        render={<Button size="sm" variant="ghost-muted" />}
        className="group/breadcrumb-filter min-w-0 max-w-48"
      >
        <span className="min-w-0 truncate">{props.label}</span>
        <ChevronDownIcon
          className="size-3.5 shrink-0 text-muted-foreground opacity-65 transition-opacity group-hover/breadcrumb-filter:opacity-100 group-focus-visible/breadcrumb-filter:opacity-100 group-data-popup-open/breadcrumb-filter:opacity-100"
          aria-hidden
        />
      </MenuTrigger>
      <MenuPopup align="start">
        <MenuRadioGroup
          value={props.value}
          onValueChange={(next) => {
            if (typeof next === "string") props.onValueChange(next);
          }}
        >
          {props.options.map((option, index) => (
            <div key={option.value} className="contents">
              <MenuRadioItem value={option.value} closeOnClick>
                <span className="flex min-w-0 flex-1 items-center justify-between gap-3">
                  <span className="truncate">{option.label}</span>
                  <MenuRadioItemIndicator />
                </span>
              </MenuRadioItem>
              {props.separateFirst && index === 0 && props.options.length > 1 ? (
                <MenuSeparator />
              ) : null}
            </div>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

export function WorkSearchInput(props: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly placeholder: string;
  readonly ariaLabel: string;
  readonly clearLabel: string;
  readonly className?: string;
  readonly autoFocus?: boolean;
  readonly onBlurEmpty?: () => void;
}) {
  return (
    <InputGroup className={cn("w-56 sm:w-64", props.className)}>
      <InputGroupAddon align="inline-start">
        <SearchIcon className="size-3.5" aria-hidden />
      </InputGroupAddon>
      <InputGroupInput
        type="search"
        autoFocus={props.autoFocus}
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
        onBlur={() => {
          if (props.value.length === 0) props.onBlurEmpty?.();
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            props.onChange("");
            props.onBlurEmpty?.();
          }
        }}
        placeholder={props.placeholder}
        aria-label={props.ariaLabel}
      />
      {props.value.length > 0 ? (
        <InputGroupAddon align="inline-end">
          <Button
            size="icon-micro"
            variant="ghost-muted"
            aria-label={props.clearLabel}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => props.onChange("")}
          >
            <XIcon className="size-3" aria-hidden />
          </Button>
        </InputGroupAddon>
      ) : null}
    </InputGroup>
  );
}

export function WorkExpandableSearch(props: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly placeholder: string;
  readonly ariaLabel: string;
  readonly clearLabel: string;
  readonly className?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const isOpen = expanded || props.value.length > 0;

  if (!isOpen) {
    return (
      <Button
        ref={triggerRef}
        size="icon-sm"
        variant="ghost-muted"
        aria-label={props.ariaLabel}
        onClick={() => setExpanded(true)}
      >
        <SearchIcon className="size-4" aria-hidden />
      </Button>
    );
  }

  return (
    <WorkSearchInput
      value={props.value}
      onChange={props.onChange}
      placeholder={props.placeholder}
      ariaLabel={props.ariaLabel}
      clearLabel={props.clearLabel}
      className={cn("w-48 sm:w-56", props.className)}
      autoFocus
      onBlurEmpty={() => setExpanded(false)}
    />
  );
}

export function WorkSection(props: {
  readonly title: ReactNode;
  readonly titleAction?: ReactNode;
  readonly headerAction?: ReactNode;
  readonly surface?: "grouped" | "plain";
  readonly divided?: boolean;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  const { surface = "grouped", divided = true } = props;
  return (
    <section className={cn("space-y-3", props.className)}>
      <div
        className={cn(
          "flex min-h-7 flex-wrap items-center justify-between gap-x-4 gap-y-1",
          surface === "grouped" ? "px-3 sm:px-4" : "px-0.5",
        )}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <h2 className="flex min-h-7 items-center gap-2 text-sm font-semibold text-foreground">
            {props.title}
          </h2>
          {props.titleAction}
        </div>
        {props.headerAction ? (
          <div className="-me-1.5 flex min-h-7 min-w-7 items-center justify-end gap-1.5">
            {props.headerAction}
          </div>
        ) : null}
      </div>
      {surface === "grouped" ? (
        <SettingsGroup divided={divided}>{props.children}</SettingsGroup>
      ) : (
        props.children
      )}
    </section>
  );
}

/** Full-width bottom-bordered bar hosting underline page Tabs on the left and filters on the right. */
export function WorkTabsBar(props: {
  readonly tabs: ReactNode;
  readonly actions?: ReactNode;
  readonly className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-end justify-between gap-3 border-b border-border/70",
        props.className,
      )}
    >
      <div className="-mb-px flex min-w-0 items-center">{props.tabs}</div>
      {props.actions ? (
        <div className="flex flex-wrap items-center gap-2 pb-2">{props.actions}</div>
      ) : null}
    </div>
  );
}

/** Compact recessed strip for section-level policy toggles, visually distinct from resource cards. */
export function WorkSettingStrip(props: {
  readonly icon?: ReactNode;
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly control: ReactNode;
  readonly className?: string;
}) {
  return (
    <Card variant="subtle" padding="sm" className={props.className}>
      <div className="flex items-center justify-between gap-4">
        <div className="flex min-w-0 items-start gap-2.5">
          {props.icon ? (
            <span
              aria-hidden
              className="mt-0.5 flex size-4 shrink-0 items-center justify-center text-muted-foreground"
            >
              {props.icon}
            </span>
          ) : null}
          <div className="min-w-0 space-y-0.5">
            <div className="text-xs font-medium text-foreground">{props.title}</div>
            {props.description ? (
              <p className="text-xs text-muted-foreground">{props.description}</p>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">{props.control}</div>
      </div>
    </Card>
  );
}

/** Shared horizontal card/row anatomy for Connectors, Marketplace entries, and Skills. */
export function WorkResourceCard(props: {
  readonly variant?: CardVariant;
  readonly icon: ReactNode;
  readonly title: ReactNode;
  readonly badges?: ReactNode;
  readonly description?: ReactNode;
  readonly secondaryDescription?: ReactNode;
  readonly trailing?: ReactNode;
  readonly actions?: ReactNode;
  readonly onSelect?: () => void;
  readonly className?: string;
}) {
  const { variant = "default" } = props;
  const content = (
    <>
      {props.icon}
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="truncate text-sm font-medium text-foreground">{props.title}</span>
          {props.badges}
        </div>
        {props.description ? (
          <p className="truncate text-xs text-muted-foreground">{props.description}</p>
        ) : null}
        {props.secondaryDescription ? (
          <p className="truncate font-mono text-2xs text-muted-foreground/75">
            {props.secondaryDescription}
          </p>
        ) : null}
      </div>
      {props.trailing}
    </>
  );

  if (props.onSelect && !props.actions) {
    return (
      <Card
        variant={variant}
        padding="sm"
        interactive
        render={<button type="button" onClick={props.onSelect} />}
        className={cn("group min-w-0", props.className)}
      >
        <div className="flex min-w-0 items-center gap-3">{content}</div>
      </Card>
    );
  }

  if (props.onSelect) {
    return (
      <Card
        variant={variant}
        padding="none"
        interactive
        className={cn("group min-w-0", props.className)}
      >
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={props.onSelect}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-xl py-2.5 ps-3 pe-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            {content}
          </button>
          <div className="flex shrink-0 items-center gap-1.5 pe-3">{props.actions}</div>
        </div>
      </Card>
    );
  }

  return (
    <Card
      variant={variant}
      padding="sm"
      interactive
      className={cn("group min-w-0", props.className)}
    >
      <div className="flex min-w-0 items-center gap-3">
        {content}
        {props.actions ? (
          <div className="flex shrink-0 items-center gap-1.5">{props.actions}</div>
        ) : null}
      </div>
    </Card>
  );
}
