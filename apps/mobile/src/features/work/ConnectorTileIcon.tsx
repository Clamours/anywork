import { isRasterImageUrl } from "@t3tools/client-runtime/mcp-registry";
import { Image } from "expo-image";
import { useState } from "react";
import { useColorScheme, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";

export function ConnectorTileIcon({
  iconUrl,
  darkIconUrl,
  transportKind = "http",
}: {
  readonly iconUrl?: string | undefined;
  readonly darkIconUrl?: string | undefined;
  readonly transportKind?: "http" | "stdio" | undefined;
}) {
  const colorScheme = useColorScheme();
  const [imageState, setImageState] = useState<{
    readonly uri: string;
    readonly status: "loaded" | "failed";
  } | null>(null);

  const preferredUri: string | null =
    colorScheme === "dark" && darkIconUrl && isRasterImageUrl(darkIconUrl)
      ? darkIconUrl
      : iconUrl && isRasterImageUrl(iconUrl)
        ? iconUrl
        : darkIconUrl && isRasterImageUrl(darkIconUrl)
          ? darkIconUrl
          : null;

  const status =
    preferredUri !== null && imageState !== null && imageState.uri === preferredUri
      ? imageState.status
      : "loading";
  const showImage = preferredUri !== null && status === "loaded";

  return (
    <View className="size-9 items-center justify-center overflow-hidden rounded-xl bg-subtle">
      {!showImage ? (
        <SymbolView
          name={transportKind === "stdio" ? "terminal" : "cable.connector"}
          size={17}
          tintColorClassName="accent-icon"
          type="monochrome"
        />
      ) : null}
      {preferredUri !== null && status !== "failed" ? (
        <Image
          source={{ uri: preferredUri }}
          cachePolicy="memory-disk"
          contentFit="contain"
          style={{
            width: 22,
            height: 22,
            borderRadius: 4,
            ...(showImage ? {} : { position: "absolute", opacity: 0 }),
          }}
          onLoad={() => setImageState({ uri: preferredUri, status: "loaded" })}
          onError={() => setImageState({ uri: preferredUri, status: "failed" })}
        />
      ) : null}
    </View>
  );
}
