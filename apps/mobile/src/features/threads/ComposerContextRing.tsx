import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { formatTokens } from "@t3tools/shared/usageFormat";
import { useGT } from "gt-react-native";
import { Pressable } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedCircle = withUniwind(Circle);

const RING_SIZE = 16;
const RING_STROKE = 2;
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

function ringTone(snapshot: ContextWindowSnapshot): "danger" | "warning" | null {
  if (snapshot.pressure === "blocked") return "danger";
  if (snapshot.pressure === "warning") return "warning";
  const pct = snapshot.usedPercentage;
  if (pct === null) return null;
  if (pct >= 90) return "danger";
  if (pct >= 75) return "warning";
  return null;
}

/** Minimal circular context-fill indicator placed beside the Mobile composer model picker. */
export function ComposerContextRing(props: {
  readonly contextWindow: ContextWindowSnapshot;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const { contextWindow } = props;

  const tone = ringTone(contextWindow);
  const percentage =
    contextWindow.usedPercentage !== null
      ? Math.max(0, Math.min(100, contextWindow.usedPercentage))
      : null;
  const roundedPercent = percentage !== null ? Math.round(percentage) : null;
  const fillFraction =
    percentage !== null ? Math.max(percentage > 0 ? 0.05 : 0, percentage / 100) : 0.25;
  const strokeDashoffset = RING_CIRCUMFERENCE * (1 - fillFraction);

  const activeColorClassName =
    tone === "danger"
      ? "accent-danger-foreground"
      : tone === "warning"
        ? "accent-warning-foreground"
        : "accent-foreground-secondary";

  const usedFormatted = formatTokens(contextWindow.usedTokens);
  const maxFormatted =
    contextWindow.maxTokens !== null && contextWindow.maxTokens > 0
      ? formatTokens(contextWindow.maxTokens)
      : null;

  const accessibilityLabel =
    roundedPercent !== null && maxFormatted !== null
      ? gt("Context window: {percent}% used ({used} of {max})", {
          percent: roundedPercent,
          used: usedFormatted,
          max: maxFormatted,
        })
      : roundedPercent !== null
        ? gt("Context window: {percent}% used", { percent: roundedPercent })
        : gt("Context window: {used} tokens used", { used: usedFormatted });

  return (
    <Pressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      disabled={props.disabled}
      hitSlop={6}
      onPress={props.onPress}
      className="h-[44px] items-center justify-center rounded-xl px-1.5 active:bg-subtle"
      style={{ opacity: props.disabled ? 0.45 : 1 }}
    >
      <Svg width={RING_SIZE} height={RING_SIZE} viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}>
        <ThemedCircle
          cx={RING_SIZE / 2}
          cy={RING_SIZE / 2}
          r={RING_RADIUS}
          fill="none"
          colorClassName="accent-foreground-muted"
          stroke="currentColor"
          strokeOpacity={0.24}
          strokeWidth={RING_STROKE}
        />
        <ThemedCircle
          cx={RING_SIZE / 2}
          cy={RING_SIZE / 2}
          r={RING_RADIUS}
          fill="none"
          colorClassName={activeColorClassName}
          stroke="currentColor"
          strokeWidth={RING_STROKE}
          strokeLinecap="round"
          strokeDasharray={`${RING_CIRCUMFERENCE} ${RING_CIRCUMFERENCE}`}
          strokeDashoffset={strokeDashoffset}
          rotation={-90}
          originX={RING_SIZE / 2}
          originY={RING_SIZE / 2}
        />
      </Svg>
    </Pressable>
  );
}
