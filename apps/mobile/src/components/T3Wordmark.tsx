import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);

export function T3Wordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  return (
    <Svg
      accessibilityLabel="AnyWork"
      height={props.height}
      width={props.height}
      viewBox="19 19 90 90"
    >
      <ThemedPath
        d="M71.5 51L71.5 26Q71.5 22 75.5 22.75L83 24.5Q86.5 25.5 85.75 29.25L81 51.5Q80.25 54.5 77 54.5L74.5 54.5Q71.5 54.5 71.5 51ZM79.01 64L100.66 51.5Q104.12 49.5 105.47 53.33L107.71 60.7Q108.59 64.24 104.97 65.46L83.33 72.47Q80.35 73.32 78.73 70.51L77.48 68.34Q75.98 65.75 79.01 64ZM71.51 77L93.16 89.5Q96.62 91.5 93.97 94.58L88.71 100.2Q86.09 102.74 83.22 100.21L66.33 84.97Q64.1 82.82 65.73 80.01L66.98 77.84Q68.48 75.25 71.51 77ZM56.5 77L56.5 102Q56.5 106 52.5 105.25L45 103.5Q41.5 102.5 42.25 98.75L47 76.5Q47.75 73.5 51 73.5L53.5 73.5Q56.5 73.5 56.5 77ZM48.99 64L27.34 76.5Q23.88 78.5 22.53 74.67L20.29 67.3Q19.41 63.76 23.03 62.54L44.67 55.53Q47.65 54.68 49.27 57.49L50.52 59.66Q52.02 62.25 48.99 64ZM56.49 51L34.84 38.5Q31.38 36.5 34.03 33.42L39.29 27.8Q41.91 25.26 44.78 27.79L61.67 43.03Q63.9 45.18 62.27 47.99L61.02 50.16Q59.52 52.75 56.49 51Z"
        color={props.color}
        colorClassName={props.colorClassName}
        fill="currentColor"
      />
    </Svg>
  );
}
