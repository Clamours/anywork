import { createOfficeEnvironmentAtoms } from "@t3tools/client-runtime/state/office";

import { connectionAtomRuntime } from "../connection/runtime";

export const officeEnvironment = createOfficeEnvironmentAtoms(connectionAtomRuntime);
