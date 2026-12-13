import Constants from "expo-constants";

const configuredBotsFeature = Constants.expoConfig?.extra?.botsFeatureEnabled;

export const isBotsFeatureEnabled =
  typeof configuredBotsFeature === "boolean"
    ? configuredBotsFeature
    : typeof __DEV__ !== "undefined" && __DEV__;
