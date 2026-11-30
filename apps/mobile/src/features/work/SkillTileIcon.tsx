import { useAtomValue } from "@effect/atom-react";
import {
  resolveSkillIcon,
  type ResolvedSkillIconGraphic,
  type SkillIconInput,
  type SkillTilePalette,
} from "@t3tools/client-runtime/skill-icons";
import type { EnvironmentId } from "@t3tools/contracts";
import { Image } from "expo-image";
import { useState } from "react";
import { View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { skillIconUrlAtom } from "../../state/assets";

function SkillGraphicContent({ graphic }: { readonly graphic: ResolvedSkillIconGraphic }) {
  switch (graphic.kind) {
    case "emoji":
      return <Text style={{ fontSize: 18, lineHeight: 22 }}>{graphic.emoji}</Text>;
    case "lucide":
      return (
        <SymbolView
          name="wrench.and.screwdriver"
          size={17}
          tintColor={graphic.palette.fg}
          type="monochrome"
        />
      );
    case "monogram":
      return (
        <Text
          className="font-t3-bold"
          style={{
            color: graphic.palette.fg,
            fontSize: 12,
            letterSpacing: -0.2,
          }}
        >
          {graphic.letters}
        </Text>
      );
  }
}

function SkillTileFrame({
  palette,
  neutral,
  children,
}: {
  readonly palette: SkillTilePalette;
  readonly neutral?: boolean;
  readonly children: React.ReactNode;
}) {
  return (
    <View
      className="h-9 w-9 items-center justify-center overflow-hidden rounded-xl"
      style={
        neutral
          ? {
              backgroundColor: "#E4E4E7",
              borderWidth: 1,
              borderColor: "rgba(24,24,27,0.12)",
            }
          : {
              backgroundColor: palette.bg,
              borderWidth: 1,
              borderColor: palette.border,
            }
      }
    >
      {children}
    </View>
  );
}

function SkillImageTile({
  uri,
  fallback,
}: {
  readonly uri: string | null;
  readonly fallback: ResolvedSkillIconGraphic;
}) {
  const [state, setState] = useState<{
    readonly uri: string;
    readonly status: "loaded" | "failed";
  } | null>(null);
  const currentStatus = uri !== null && state?.uri === uri ? state.status : "loading";
  const showImage = uri !== null && currentStatus === "loaded";

  return (
    <SkillTileFrame palette={fallback.palette} neutral={showImage}>
      {!showImage ? <SkillGraphicContent graphic={fallback} /> : null}
      {uri !== null && currentStatus !== "failed" ? (
        <Image
          source={{ uri }}
          cachePolicy="memory-disk"
          contentFit="contain"
          style={{
            width: 24,
            height: 24,
            ...(showImage ? {} : { position: "absolute", opacity: 0 }),
          }}
          onLoad={() => setState({ uri, status: "loaded" })}
          onError={() => setState({ uri, status: "failed" })}
        />
      ) : null}
    </SkillTileFrame>
  );
}

function LocalSkillImageTile({
  environmentId,
  skillPath,
  iconPath,
  fallback,
}: {
  readonly environmentId: EnvironmentId;
  readonly skillPath: string;
  readonly iconPath?: string | undefined;
  readonly fallback: ResolvedSkillIconGraphic;
}) {
  const uri = useAtomValue(skillIconUrlAtom({ environmentId, skillPath, iconPath }));
  return <SkillImageTile uri={uri} fallback={fallback} />;
}

export function SkillTileIcon({
  skill,
  environmentId,
}: {
  readonly skill: SkillIconInput;
  readonly environmentId?: EnvironmentId | null | undefined;
}) {
  const resolved = resolveSkillIcon(skill);

  if (resolved.kind === "image") {
    if (resolved.source === "local" && environmentId && resolved.skillPath) {
      return (
        <LocalSkillImageTile
          environmentId={environmentId}
          skillPath={resolved.skillPath}
          iconPath={resolved.iconPath}
          fallback={resolved.fallback}
        />
      );
    }
    if (resolved.source === "remote" && resolved.iconUrl) {
      return <SkillImageTile uri={resolved.iconUrl} fallback={resolved.fallback} />;
    }
    return (
      <SkillTileFrame palette={resolved.fallback.palette}>
        <SkillGraphicContent graphic={resolved.fallback} />
      </SkillTileFrame>
    );
  }

  return (
    <SkillTileFrame palette={resolved.palette}>
      <SkillGraphicContent graphic={resolved} />
    </SkillTileFrame>
  );
}
