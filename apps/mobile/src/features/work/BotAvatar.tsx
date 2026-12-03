import {
  BotAvatarShape,
  BotAvatarTone,
  DEFAULT_BOT_AVATAR,
  type BotAvatar as BotAvatarModel,
} from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";
import Svg, { Circle, Path, Rect } from "react-native-svg";

import { cn } from "../../lib/cn";

const TONE_HEX: Record<BotAvatarTone, string> = {
  blue: "#3b82f6",
  emerald: "#10b981",
  amber: "#f59e0b",
  violet: "#8b5cf6",
  rose: "#f43f5e",
  cyan: "#06b6d4",
  orange: "#f97316",
  slate: "#64748b",
};

const SIZE_PX = {
  xs: 22,
  sm: 32,
  md: 40,
  lg: 52,
} as const;

export type MobileBotAvatarSize = keyof typeof SIZE_PX;
export type MobileBotAvatarStatusDot = "attention" | "running" | "unread" | "paused" | null;

const DOT_CLASS: Record<Exclude<MobileBotAvatarStatusDot, null>, string> = {
  attention: "bg-warning-foreground",
  running: "bg-adaptive-emerald-600-400",
  unread: "bg-adaptive-blue-500-400",
  paused: "bg-foreground-muted",
};

function AvatarShape({ shape, fill }: { readonly shape: BotAvatarShape; readonly fill: string }) {
  switch (shape) {
    case "circle":
      return <Circle cx={20} cy={20} r={18} fill={fill} />;
    case "squircle":
      return <Rect x={2.5} y={2.5} width={35} height={35} rx={11} fill={fill} />;
    case "blob":
      return (
        <Path
          d="M20 2.5C29.5 2.5 36.5 7 37.5 16.5C38.5 26 32.5 36.5 22.5 37.5C12.5 38.5 3.5 32 2.5 22C1.5 12 10.5 2.5 20 2.5Z"
          fill={fill}
        />
      );
    case "hex":
      return (
        <Path
          d="M17.2 3.2C18.9 2.2 21.1 2.2 22.8 3.2L33.8 9.5C35.5 10.5 36.6 12.3 36.6 14.3V25.7C36.6 27.7 35.5 29.5 33.8 30.5L22.8 36.8C21.1 37.8 18.9 37.8 17.2 36.8L6.2 30.5C4.5 29.5 3.4 27.7 3.4 25.7V14.3C3.4 12.3 4.5 10.5 6.2 9.5L17.2 3.2Z"
          fill={fill}
        />
      );
  }
}

export function MobileBotAvatar({
  avatar = DEFAULT_BOT_AVATAR,
  size = "md",
  statusDot = null,
  dimmed = false,
}: {
  readonly avatar?: BotAvatarModel | null | undefined;
  readonly size?: MobileBotAvatarSize;
  readonly statusDot?: MobileBotAvatarStatusDot;
  readonly dimmed?: boolean;
}) {
  const resolved = avatar ?? DEFAULT_BOT_AVATAR;
  const fill = TONE_HEX[resolved.tone] ?? TONE_HEX.blue;
  const px = SIZE_PX[size];
  const dotSize = size === "xs" ? 7 : size === "sm" ? 9 : 11;

  return (
    <View
      style={{ width: px, height: px, opacity: dimmed ? 0.5 : 1 }}
      className="relative items-center justify-center"
    >
      <Svg width={px} height={px} viewBox="0 0 40 40">
        <AvatarShape shape={resolved.shape} fill={fill} />
        <Circle cx={14.5} cy={18.5} r={2.5} fill="#ffffff" />
        <Circle cx={25.5} cy={18.5} r={2.5} fill="#ffffff" />
        <Path
          d="M16 25.2C17.3 26.5 22.7 26.5 24 25.2"
          fill="none"
          stroke="#ffffff"
          strokeOpacity={0.9}
          strokeWidth={2.1}
          strokeLinecap="round"
        />
      </Svg>
      {statusDot !== null ? (
        <View
          style={{
            width: dotSize,
            height: dotSize,
            borderRadius: dotSize / 2,
          }}
          className={cn(
            "absolute right-0 bottom-0 border-2 border-grouped-card",
            DOT_CLASS[statusDot],
          )}
        />
      ) : null}
    </View>
  );
}

export function MobileBotAvatarPicker({
  value,
  onChange,
}: {
  readonly value: BotAvatarModel;
  readonly onChange: (next: BotAvatarModel) => void;
}) {
  const gt = useGT();
  return (
    <View className="flex-row items-center gap-3.5">
      <MobileBotAvatar avatar={value} size="lg" />
      <View className="flex-1 gap-2">
        <View className="flex-row flex-wrap gap-1.5" accessibilityLabel={gt("Avatar shape")}>
          {BotAvatarShape.literals.map((shape) => {
            const active = value.shape === shape;
            return (
              <Pressable
                key={shape}
                accessibilityRole="radio"
                accessibilityState={{ checked: active }}
                hitSlop={4}
                onPress={() => onChange({ ...value, shape })}
                className={cn(
                  "h-9 w-9 items-center justify-center rounded-xl border active:opacity-70",
                  active ? "border-primary bg-subtle" : "border-border-subtle bg-grouped-card",
                )}
              >
                <MobileBotAvatar avatar={{ shape, tone: value.tone }} size="xs" />
              </Pressable>
            );
          })}
        </View>
        <View className="flex-row flex-wrap gap-2" accessibilityLabel={gt("Avatar color")}>
          {BotAvatarTone.literals.map((tone) => {
            const active = value.tone === tone;
            return (
              <Pressable
                key={tone}
                accessibilityRole="radio"
                accessibilityState={{ checked: active }}
                hitSlop={6}
                onPress={() => onChange({ ...value, tone })}
                className={cn(
                  "h-7 w-7 items-center justify-center rounded-full border active:opacity-70",
                  active ? "border-primary" : "border-transparent",
                )}
              >
                <View
                  style={{
                    width: 18,
                    height: 18,
                    borderRadius: 9,
                    backgroundColor: TONE_HEX[tone],
                  }}
                />
              </Pressable>
            );
          })}
        </View>
      </View>
    </View>
  );
}
